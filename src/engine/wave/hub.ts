/**
 * 波形 Hub：把解码器的输出攒进每通道一个环形缓冲，并给 SSE 推增量留一个取件口。
 *
 * 两个读口分工明确：
 *   - take()     —— 自上次 take 以来新解出的帧，取走并清空。SSE 每 50 ms 推一次增量用这个，
 *                   不能每次推整个窗口（通道多的时候整窗口是几十万个点）。
 *   - snapshot() —— 整段窗口（最旧 → 最新），给重连/回放一次性补齐用。
 *
 * 环形缓冲只保留最近 capacity 帧；通道数随帧长大（后出现的通道，历史样本补 NaN）。
 */

import { createBinaryDecoder } from "./binary.js";
import { createFrameDecoder } from "./frame.js";
import { createRawDecoder } from "./raw.js";
import { createTextDecoder } from "./text.js";
import type {
  WaveDecoderWithStats,
  WaveFrame,
  WaveProtocol,
  WaveRingSnapshot,
  WaveSegment,
} from "./types.js";

/** 默认保留 50000 帧。 */
export const WAVE_HUB_DEFAULT_CAPACITY = 50_000;
/** 容量上下限：1 帧（只留最新）到 200 万帧（约 8 MB/通道的 float32）。 */
export const WAVE_HUB_MIN_CAPACITY = 1;
export const WAVE_HUB_MAX_CAPACITY = 2_000_000;

export interface WaveHubOptions {
  protocol: WaveProtocol;
  capacity?: number;
}

export interface WaveHubStats {
  /** 累计喂进来的字节数。 */
  bytes: number;
  /** 累计解出的帧数。 */
  frames: number;
  /** 解码器丢掉的帧数。 */
  dropped: number;
  /** 当前环形缓冲里的通道数。 */
  channels: number;
  /** 最近 1 秒内的帧数（近似帧率）。 */
  rate: number;
}

export interface WaveHub {
  /** 换协议：重建解码器，环形缓冲里的数据保留（切协议等于换一条流，旧数据仍可回放）。 */
  setProtocol(protocol: WaveProtocol): void;
  getProtocol(): WaveProtocol;
  /** 改容量：保留最近 min(已有帧数, capacity) 帧。 */
  setCapacity(capacity: number): void;
  getCapacity(): number;
  pushBytes(bytes: Uint8Array, atMs: number): void;
  /** 取走自上次 take 以来新解出的帧（并清空内部待取队列）。 */
  take(): WaveFrame[];
  /** 整段窗口快照。 */
  snapshot(): WaveRingSnapshot;
  /** 清空解码器状态、环形缓冲与待取队列（计数器归零）。 */
  reset(): void;
  stats(): WaveHubStats;
}

function createDecoder(protocol: WaveProtocol): WaveDecoderWithStats {
  switch (protocol) {
    case "text":
      return createTextDecoder();
    case "binary":
      return createBinaryDecoder();
    case "frame":
      return createFrameDecoder();
    case "raw":
      return createRawDecoder();
    default: {
      const impossible: never = protocol;
      throw new Error("不认识的波形协议：" + String(impossible));
    }
  }
}

function clampCapacity(capacity: number): number {
  if (!Number.isFinite(capacity)) return WAVE_HUB_DEFAULT_CAPACITY;
  const rounded = Math.floor(capacity);
  if (rounded < WAVE_HUB_MIN_CAPACITY) return WAVE_HUB_MIN_CAPACITY;
  if (rounded > WAVE_HUB_MAX_CAPACITY) return WAVE_HUB_MAX_CAPACITY;
  return rounded;
}

/** 按容量变化重建环形缓冲，保留最近 keep 帧（按时间从旧到新）。 */
interface RingStore {
  capacity: number;
  head: number;
  count: number;
  times: Float64Array;
  columns: Float32Array[];
  /** 每格属于哪种协议，按 WAVE_PROTOCOLS 下标存（S339）。 */
  protocols: Uint8Array;
}

function makeStore(capacity: number): RingStore {
  return {
    capacity,
    head: 0,
    count: 0,
    times: new Float64Array(capacity),
    columns: [],
    protocols: new Uint8Array(capacity),
  };
}

/** 升序取出环形缓冲里的 [时刻, 各通道值]。 */
function drainStore(store: RingStore): { t: number; ch: number[] }[] {
  const out: { t: number; ch: number[] }[] = [];
  if (store.count === 0) return out;
  const start = (store.head - store.count + store.capacity) % store.capacity;
  for (let i = 0; i < store.count; i += 1) {
    const index = (start + i) % store.capacity;
    const ch: number[] = [];
    for (const column of store.columns) ch.push(column[index] ?? Number.NaN);
    out.push({ t: store.times[index] ?? 0, ch });
  }
  return out;
}

function protocolCode(protocol: WaveProtocol): number {
  const index = WAVE_PROTOCOLS_ORDER.indexOf(protocol);
  return index < 0 ? 0 : index;
}

const WAVE_PROTOCOLS_ORDER: readonly WaveProtocol[] = ["text", "binary", "frame", "raw"];

function writeStore(store: RingStore, frame: WaveFrame): void {
  while (store.columns.length < frame.ch.length) {
    const column = new Float32Array(store.capacity);
    column.fill(Number.NaN);
    store.columns.push(column);
  }
  const index = store.head;
  store.times[index] = frame.t;
  store.protocols[index] = protocolCode(frame.protocol ?? "text");
  for (let i = 0; i < store.columns.length; i += 1) {
    const column = store.columns[i];
    if (column === undefined) continue;
    column[index] = frame.ch[i] ?? Number.NaN;
  }
  store.head = (store.head + 1) % store.capacity;
  if (store.count < store.capacity) store.count += 1;
}

/** 把环形缓冲按协议切成连续区间（S339）。 */
function segmentsOf(store: RingStore): WaveSegment[] {
  const out: WaveSegment[] = [];
  if (store.count === 0) return out;
  const start = (store.head - store.count + store.capacity) % store.capacity;
  let current: WaveSegment | null = null;
  for (let i = 0; i < store.count; i += 1) {
    const index = (start + i) % store.capacity;
    const protocol = WAVE_PROTOCOLS_ORDER[store.protocols[index] ?? 0] ?? "text";
    const t = store.times[index] ?? 0;
    const channels = store.columns.length;
    if (current !== null && current.protocol === protocol && current.channels === channels) {
      current.to = t;
      continue;
    }
    current = { from: t, to: t, protocol, channels };
    out.push(current);
  }
  return out;
}

export function createWaveHub(options: WaveHubOptions): WaveHub {
  let protocol: WaveProtocol = options.protocol;
  let decoder = createDecoder(protocol);
  let store = makeStore(clampCapacity(options.capacity ?? WAVE_HUB_DEFAULT_CAPACITY));
  let pending: WaveFrame[] = [];
  let bytes = 0;
  let frames = 0;
  let dropped = 0;
  let recent: number[] = [];
  let lastPushAt = 0;

  /**
   * 同一块字节里解出的多帧其实来自不同时刻：泵每 40 ms 读一次，一块里常有 8–10 帧。
   * 若整块共用一个时间戳，画布会把它们堆在同一个 x 上，看起来像竖直锯齿。
   * 这里按「距上次读数的间隔」均分到每一帧，间隔异常时退回按 200 fps 估。
   */
  function spreadFrames(decoded: WaveFrame[], atMs: number): WaveFrame[] {
    if (decoded.length <= 1 || lastPushAt <= 0) return decoded;
    const span = atMs - lastPushAt;
    if (!(span > 0) || span > 5000) return decoded;
    const step = span / decoded.length;
    return decoded.map((frame, index) => ({
      t: atMs - (decoded.length - 1 - index) * step,
      ch: frame.ch,
    }));
  }

  function append(frame: WaveFrame, protocolOfFrame: WaveProtocol): void {
    const tagged: WaveFrame = { t: frame.t, ch: frame.ch, protocol: protocolOfFrame };
    writeStore(store, tagged);
    pending.push(tagged);
    frames += 1;
    recent.push(tagged.t);
  }

  return {
    setProtocol(next: WaveProtocol): void {
      if (next === protocol) return;
      protocol = next;
      decoder = createDecoder(protocol);
      /* S339：切协议**不清缓存**。每帧在写入时记下自己的协议，绘制按段分组；
         旧段与新段通道数不一致时由绘制侧跳过，不再用「清空」来掩盖错配。 */
    },

    getProtocol(): WaveProtocol {
      return protocol;
    },

    setCapacity(next: number): void {
      const capacity = clampCapacity(next);
      if (capacity === store.capacity) return;
      const kept = drainStore(store);
      const keep = kept.slice(Math.max(0, kept.length - capacity));
      store = makeStore(capacity);
      for (const frame of keep) writeStore(store, frame);
    },

    getCapacity(): number {
      return store.capacity;
    },

    pushBytes(chunk: Uint8Array, atMs: number): void {
      bytes += chunk.length;
      const decoded = spreadFrames(decoder.push(chunk, atMs), atMs);
      lastPushAt = atMs;
      dropped = decoder.stats().dropped;
      for (const frame of decoded) append(frame, protocol);
      const floor = atMs - 1000;
      recent = recent.filter((t) => t > floor);
    },

    take(): WaveFrame[] {
      const taken = pending;
      pending = [];
      return taken;
    },

    snapshot(): WaveRingSnapshot {
      const frames = drainStore(store);
      const channels = store.columns.length;
      const series: number[][] = [];
      for (let i = 0; i < channels; i += 1) series.push([]);
      for (const frame of frames) {
        for (let i = 0; i < channels; i += 1) series[i]?.push(frame.ch[i] ?? Number.NaN);
      }
      const t0 = frames.length > 0 ? (frames[0]?.t ?? 0) : 0;
      let dt = 0;
      if (frames.length >= 2) {
        const first = frames[0]?.t ?? 0;
        const last = frames[frames.length - 1]?.t ?? 0;
        dt = (last - first) / (frames.length - 1);
      }
      return { t0, dt, channels, series, segments: segmentsOf(store) };
    },

    reset(): void {
      decoder.reset();
      store = makeStore(store.capacity);
      pending = [];
      bytes = 0;
      frames = 0;
      dropped = 0;
      recent = [];
    },

    stats(): WaveHubStats {
      return {
        bytes,
        frames,
        dropped,
        channels: store.columns.length,
        rate: recent.length,
      };
    },
  };
}
