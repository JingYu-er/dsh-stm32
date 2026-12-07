/**
 * 波形数据总线：把串口原始字节喂进 Hub，并给 SSE 提供增量帧。
 *
 * 串口桥把每次读到的字节以 base64 追加到 rx.raw.ndjson；这里按偏移增量读，
 * 解码、入环形缓冲、推给订阅者。只有打开了波形流才轮询——没人看时不占 CPU。
 */
import { readSerialRaw } from "./serial.js";
import { createWaveHub, type WaveFrame, type WaveProtocol, type WaveRingSnapshot } from "./wave/index.js";

export type { WaveFrame, WaveProtocol, WaveRingSnapshot };

/** 默认环形缓冲容量（帧）。 */
const DEFAULT_CAPACITY = 50_000;
/** 轮询间隔：40ms 比最小 Δt（50ms）略快，避免客户端的抽稀看到空洞。 */
const PUMP_MS = 40;

export interface WaveStatus {
  protocol: WaveProtocol;
  capacity: number;
  channels: number;
  frames: number;
  dropped: number;
  bytes: number;
  rate: number;
  pumping: boolean;
  offset: number;
  error: string;
}

interface WaveState {
  hub: ReturnType<typeof createWaveHub>;
  protocol: WaveProtocol;
  capacity: number;
  offset: number;
  timer: ReturnType<typeof setInterval> | undefined;
  subscribers: number;
  error: string;
  pending: WaveFrame[];
}

const state: WaveState = {
  hub: createWaveHub({ protocol: "text", capacity: DEFAULT_CAPACITY }),
  protocol: "text",
  capacity: DEFAULT_CAPACITY,
  offset: 0,
  timer: undefined,
  subscribers: 0,
  error: "",
  pending: [],
};

const listeners = new Set<(frames: WaveFrame[]) => void>();

/** 最近收到的文本行（S298）：控制台不再依赖事件流，直接读这里。 */
const LINES_LIMIT = 400;
const lines: { seq: number; text: string }[] = [];
let lineSeq = 0;
let textCarry = "";

/** 把字节按 UTF-8 切成整行；不是整行的尾巴留到下次。 */
function feedLines(bytes: Uint8Array): void {
  textCarry += Buffer.from(bytes).toString("utf8");
  const parts = textCarry.split(/\r?\n/u);
  textCarry = parts.pop() ?? "";
  for (const part of parts) {
    const text = part.replace(/\s+$/u, "");
    if (text === "") continue;
    lineSeq += 1;
    lines.push({ seq: lineSeq, text });
  }
  if (lines.length > LINES_LIMIT) lines.splice(0, lines.length - LINES_LIMIT);
}

function concatChunks(chunks: { bytes: Uint8Array }[]): Uint8Array {
  let total = 0;
  for (const chunk of chunks) total += chunk.bytes.length;
  const merged = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    merged.set(chunk.bytes, at);
    at += chunk.bytes.length;
  }
  return merged;
}

function emit(frames: WaveFrame[]): void {
  if (frames.length === 0) return;
  for (const listener of listeners) {
    try {
      listener(frames);
    } catch {
      // 单个订阅者出错不影响其他订阅者。
    }
  }
}

async function pump(env: Record<string, string | undefined>): Promise<void> {
  const read = await readSerialRaw({ fromOffset: state.offset, env });
  if (read.ok !== true) {
    state.error = read.error ?? "读取串口字节失败";
    return;
  }
  state.error = "";
  if (read.reset === true) state.offset = 0;
  state.offset = read.nextOffset;
  if (read.chunks.length === 0) return;
  const merged = concatChunks(read.chunks);
  feedLines(merged);
  state.hub.pushBytes(merged, Date.now());
  const frames = state.hub.take();
  if (frames.length > 0) state.pending.push(...frames);
  emit(frames);
}

/** 打开泵：引用计数，最后一个订阅者断开后停。 */
/* 泵的生命周期跟「串口是否打开」，不跟「有没有人看」（S328）：
   面板一切走就没人订阅，但采集不该停——否则回来时中间那段数据永远是空的。 */
export function ensureWavePump(env: Record<string, string | undefined> = process.env): void {
  if (state.timer !== undefined) return;
    state.timer = setInterval(() => {
      void pump(env).catch((error: unknown) => {
        state.error = error instanceof Error ? error.message : String(error);
      });
    }, PUMP_MS);
    state.timer.unref?.();
}

/** 串口关掉时停泵。 */
export function stopWavePump(): void {
  if (state.timer !== undefined) {
    clearInterval(state.timer);
    state.timer = undefined;
  }
}

/** 兜底入口：老代码里按订阅计数调用，这里退化成幂等启动。 */
export function startWavePump(env: Record<string, string | undefined> = process.env): () => void {
  ensureWavePump(env);
  return () => {};
}
/** 从环形缓冲里取一段给刚回来的面板（S328）。 */
/** 从环形缓冲里取一段给刚回来的面板（S328）。返回的是「一行一帧」：`[t, ch0, ch1, …]`。 */
export function waveSnapshotSince(since: number, limit: number): { t0: number; dt: number; channels: number; series: number[][] } {
  const snapshot = state.hub.snapshot();
  const channels = snapshot.channels;
  const first = snapshot.series[0];
  const count = first === undefined ? 0 : first.length;
  const rows: number[][] = [];
  for (let index = 0; index < count; index += 1) {
    const t = snapshot.t0 + index * snapshot.dt;
    if (since > 0 && t < since) continue;
    const row: number[] = [t];
    for (let channel = 0; channel < channels; channel += 1) {
      const column = snapshot.series[channel];
      row.push(column === undefined ? Number.NaN : (column[index] ?? Number.NaN));
    }
    rows.push(row);
  }
  const cap = Math.max(1, Math.round(limit));
  const kept = rows.length > cap ? rows.slice(rows.length - cap) : rows;
  const t0 = kept.length > 0 ? (kept[0]?.[0] ?? 0) : 0;
  return { t0, dt: snapshot.dt, channels, series: kept };
}

/** 订阅增量帧；返回取消函数。 */
export function subscribeWave(listener: (frames: WaveFrame[]) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setWaveProtocol(protocol: WaveProtocol): void {
  state.protocol = protocol;
  state.hub.setProtocol(protocol);
  /* 换协议要把「还没被任何订阅者取走」的旧帧丢掉（S346）：否则第一次连上时会把
     十几分钟的文本帧当成新协议的数据一次性倒出去，几百 KB 的 JSON 直接把面板卡死。 */
  state.pending = [];
  /* 偏移不动（S336）：回退到 0 会把整段旧字节按新协议重解一遍，画出假的密集线。 */
}

export function setWaveCapacity(capacity: number): void {
  state.capacity = capacity;
  state.hub.setCapacity(capacity);
}

export function resetWave(): void {
  state.hub.reset();
  state.pending = [];
  state.offset = 0;
  lines.length = 0;
  textCarry = "";
}

/** 取 seq 之后的新行（S298）。 */
/** 一段文本直接进总线：RTT 这类不是串口字节流的来源走这里（行环 + 解码器都要）。 */
export function pushWaveText(text: string): void {
  const body = String(text);
  if (body === "") return;
  const bytes = Buffer.from(body, "utf8");
  feedLines(bytes);
  state.hub.pushBytes(bytes, Date.now());
  const frames = state.hub.take();
  if (frames.length > 0) state.pending.push(...frames);
  emit(frames);
}

export function waveLines(after: number): { lines: string[]; next: number } {
  const next = lineSeq;
  const picked = lines.filter((item) => item.seq > after).map((item) => item.text);
  return { lines: picked, next };
}

export function waveSnapshot(): WaveRingSnapshot {
  return state.hub.snapshot();
}

export function wavePending(): WaveFrame[] {
  const frames = state.pending;
  state.pending = [];
  return frames;
}

export function waveStatus(): WaveStatus {
  const stats = state.hub.stats();
  return {
    protocol: state.protocol,
    capacity: state.capacity,
    channels: stats.channels ?? 0,
    frames: stats.frames,
    dropped: stats.dropped,
    bytes: stats.bytes,
    rate: stats.rate,
    pumping: state.timer !== undefined,
    offset: state.offset,
    error: state.error,
  };
}
