/**
 * 波形数据总线：把来源（串口 / RTT）的字节喂进各自的 Hub，并给 SSE 提供增量帧。
 *
 * 每个来源一份桶（S357）：切来源时旧桶原样留着，切回来数据与视图都还在。
 * 串口桥把每次读到的字节以 base64 追加到 rx.raw.ndjson；这里按偏移增量读。
 */
import { readSerialRaw } from "./serial.js";
import { readWifiRaw } from "./wifi.js";
import { readBtRaw } from "./bluetooth-ble-client.js";
import { readRttRaw } from "./rtt.js";
import { createWaveHub, type WaveFrame, type WaveProtocol, type WaveRingSnapshot } from "./wave/index.js";

export type { WaveFrame, WaveProtocol, WaveRingSnapshot };

/** 波形来源。 */
export type WaveSource = "serial" | "rtt" | "wifi" | "bt";

/** 默认环形缓冲容量（帧）。 */
const DEFAULT_CAPACITY = 50_000;
/** 轮询间隔：40ms 比最小 Δt（50ms）略快，避免客户端的抽稀看到空洞。 */
const PUMP_MS = 40;
/** 控制台文本环上限。 */
const LINES_LIMIT = 400;

export interface WaveStatus {
  source: WaveSource;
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
  buckets: Record<WaveSource, { frames: number; channels: number; lines: number }>;
}

interface Bucket {
  hub: ReturnType<typeof createWaveHub>;
  protocol: WaveProtocol;
  capacity: number;
  offset: number;
  pending: WaveFrame[];
  error: string;
  lines: { seq: number; text: string }[];
  lineSeq: number;
  textCarry: string;
}

function makeBucket(): Bucket {
  return {
    hub: createWaveHub({ protocol: "text", capacity: DEFAULT_CAPACITY }),
    protocol: "text",
    capacity: DEFAULT_CAPACITY,
    offset: 0,
    pending: [],
    error: "",
    lines: [],
    lineSeq: 0,
    textCarry: "",
  };
}

const buckets: Record<WaveSource, Bucket> = { serial: makeBucket(), rtt: makeBucket(), wifi: makeBucket(), bt: makeBucket() };
let activeSource: WaveSource = "serial";
let timer: ReturnType<typeof setInterval> | undefined;

function bucketOf(source: WaveSource = activeSource): Bucket {
  return buckets[source];
}

export function setActiveSource(source: WaveSource): void {
  activeSource = source === "rtt" ? "rtt" : source === "wifi" ? "wifi" : source === "bt" ? "bt" : "serial";
}

export function activeSourceOf(): WaveSource {
  return activeSource;
}

const listeners = new Set<{ source: WaveSource; listener: (frames: WaveFrame[]) => void }>();

/** 把字节按 UTF-8 切成整行；不是整行的尾巴留到下次。 */
function feedLines(target: Bucket, bytes: Uint8Array): void {
  target.textCarry += Buffer.from(bytes).toString("utf8");
  const parts = target.textCarry.split(/\r?\n/u);
  target.textCarry = parts.pop() ?? "";
  for (const part of parts) {
    const text = part.replace(/\s+$/u, "");
    if (text === "") continue;
    target.lineSeq += 1;
    target.lines.push({ seq: target.lineSeq, text });
  }
  if (target.lines.length > LINES_LIMIT) target.lines.splice(0, target.lines.length - LINES_LIMIT);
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

function emit(source: WaveSource, frames: WaveFrame[]): void {
  if (frames.length === 0) return;
  for (const entry of listeners) {
    if (entry.source !== source) continue;
    try {
      entry.listener(frames);
    } catch {
      // 单个订阅者出错不影响其他订阅者。
    }
  }
}

function feedBucket(target: Bucket, read: { chunks: { offset: number; bytes: Uint8Array }[]; nextOffset: number; reset: boolean }, source: WaveSource): void {
  if (read.reset === true) target.offset = 0;
  target.offset = read.nextOffset;
  if (read.chunks.length === 0) return;
  const merged = concatChunks(read.chunks);
  feedLines(target, merged);
  target.hub.pushBytes(merged, Date.now());
  const frames = target.hub.take();
  if (frames.length > 0) target.pending.push(...frames);
  emit(source, frames);
}

async function pump(env: Record<string, string | undefined>): Promise<void> {
  const serialTarget = buckets.serial;
  const serialRead = await readSerialRaw({ fromOffset: serialTarget.offset, env });
  if (serialRead.ok !== true) serialTarget.error = serialRead.error ?? "读取串口字节失败";
  else {
    serialTarget.error = "";
    feedBucket(serialTarget, serialRead, "serial");
  }
  /* WiFi 是进程内 socket，读失败只影响 wifi 桶。 */
  try {
    const rttRead = readRttRaw({ fromOffset: buckets.rtt.offset });
    buckets.rtt.error = "";
    feedBucket(buckets.rtt, rttRead, "rtt");
    const btRead = readBtRaw({ fromOffset: buckets.bt.offset });
    buckets.bt.error = "";
    feedBucket(buckets.bt, btRead, "bt");
    const wifiRead = readWifiRaw({ fromOffset: buckets.wifi.offset });
    buckets.wifi.error = "";
    feedBucket(buckets.wifi, wifiRead, "wifi");
  } catch (error) {
    buckets.wifi.error = error instanceof Error ? error.message : String(error);
  }
}

/* 泵的生命周期跟「串口是否打开」，不跟「有没有人看」（S328）：
   面板一切走就没人订阅，但采集不该停——否则回来时中间那段数据永远是空的。 */
export function ensureWavePump(env: Record<string, string | undefined> = process.env): void {
  if (timer !== undefined) return;
  timer = setInterval(() => {
    void pump(env).catch((error: unknown) => {
      buckets.serial.error = error instanceof Error ? error.message : String(error);
    });
  }, PUMP_MS);
  timer.unref?.();
}

/** 串口关掉时停泵。 */
export function stopWavePump(): void {
  if (timer !== undefined) {
    clearInterval(timer);
    timer = undefined;
  }
}

/** 兜底入口：老代码里按订阅计数调用，这里退化成幂等启动。 */
export function startWavePump(env: Record<string, string | undefined> = process.env): () => void {
  ensureWavePump(env);
  return () => {};
}

/** 从某个来源的环形缓冲里取一段，返回「一行一帧」：`[t, ch0, ch1, …]`。 */
export function waveSnapshotSince(
  since: number,
  limit: number,
  source: WaveSource = activeSource,
): { t0: number; dt: number; channels: number; protocol: WaveProtocol; series: number[][] } {
  const target = bucketOf(source);
  const snapshot = target.hub.snapshot();
  const channels = snapshot.channels;
  const first = snapshot.series[0];
  const count = first === undefined ? 0 : first.length;
  const rows: number[][] = [];
  for (let index = 0; index < count; index += 1) {
    const t = snapshot.t0 + index * snapshot.dt;
    /* since 是「已经拿到的最后一帧时刻」：用闭区间会把这一帧再发一次，用开区间只补它之后的。 */
    if (since > 0 && t <= since) continue;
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
  return { t0, dt: snapshot.dt, channels, protocol: target.protocol, series: kept };
}

/** 订阅某个来源的增量帧；返回取消函数。每个来源只收到自己桶里的帧。 */
export function subscribeWave(source: WaveSource, listener: (frames: WaveFrame[]) => void): () => void {
  const entry = { source: source, listener: listener };
  listeners.add(entry);
  return () => {
    listeners.delete(entry);
  };
}

export function setWaveProtocol(protocol: WaveProtocol, source: WaveSource = activeSource): void {
  const target = bucketOf(source);
  target.protocol = protocol;
  target.hub.setProtocol(protocol);
  /* 换协议要把「还没被任何订阅者取走」的旧帧丢掉（S346）：否则第一次连上时会把
     十几分钟的文本帧当成新协议的数据一次性倒出去，几百 KB 的 JSON 直接把面板卡死。 */
  target.pending = [];
  /* 偏移不动（S336）：回退到 0 会把整段旧字节按新协议重解一遍，画出假的密集线。 */
}

export function setWaveCapacity(capacity: number, source: WaveSource = activeSource): void {
  const target = bucketOf(source);
  target.capacity = capacity;
  target.hub.setCapacity(capacity);
}

export function resetWave(source: WaveSource = activeSource): void {
  const target = bucketOf(source);
  target.hub.reset();
  target.pending = [];
  target.offset = 0;
  target.lines.length = 0;
  target.textCarry = "";
}

/** 一段文本直接进总线：RTT 这类不是串口字节流的来源走这里（行环 + 解码器都要）。 */
export function pushWaveText(text: string, source: WaveSource = activeSource): void {
  const body = String(text);
  if (body === "") return;
  const target = bucketOf(source);
  const bytes = Buffer.from(body, "utf8");
  feedLines(target, bytes);
  target.hub.pushBytes(bytes, Date.now());
  const frames = target.hub.take();
  if (frames.length > 0) target.pending.push(...frames);
  emit(source, frames);
}

export function waveLines(after: number, source: WaveSource = activeSource): { lines: string[]; next: number } {
  const target = bucketOf(source);
  const next = target.lineSeq;
  const picked = target.lines.filter((item) => item.seq > after).map((item) => item.text);
  return { lines: picked, next };
}

export function waveSnapshot(source: WaveSource = activeSource): WaveRingSnapshot {
  return bucketOf(source).hub.snapshot();
}

export function wavePending(source: WaveSource = activeSource): WaveFrame[] {
  const target = bucketOf(source);
  const frames = target.pending;
  target.pending = [];
  return frames;
}

export function waveStatus(source: WaveSource = activeSource): WaveStatus {
  const target = bucketOf(source);
  const stats = target.hub.stats();
  const summary = (item: Bucket): { frames: number; channels: number; lines: number } => {
    const own = item.hub.stats();
    return { frames: own.frames, channels: own.channels ?? 0, lines: item.lines.length };
  };
  return {
    source,
    protocol: target.protocol,
    capacity: target.capacity,
    channels: stats.channels ?? 0,
    frames: stats.frames,
    dropped: stats.dropped,
    bytes: stats.bytes,
    rate: stats.rate,
    pumping: timer !== undefined,
    offset: target.offset,
    error: target.error,
    buckets: { serial: summary(buckets.serial), rtt: summary(buckets.rtt), wifi: summary(buckets.wifi), bt: summary(buckets.bt) },
  };
}
