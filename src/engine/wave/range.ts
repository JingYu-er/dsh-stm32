import { deflateSync } from "node:zlib";

import { activeSourceOf, waveSnapshot, waveStatus, type WaveSource } from "../wave-bridge.js";

export interface WaveChannelStats {
  min: number;
  max: number;
  mean: number;
  rms: number;
  p2p: number;
  zcr: number;
}

export interface WaveRangePoint {
  t: number;
  v: number;
}

export interface WaveRangeChannel {
  name: string;
  points: WaveRangePoint[];
  stats: WaveChannelStats;
}

export interface WaveRangeResult {
  from: number;
  to: number;
  clamped: boolean;
  points: number;
  rawPoints: number;
  channels: WaveRangeChannel[];
  notes: string[];
}

export interface WaveRangeOptions {
  source?: WaveSource;
  from?: number;
  to?: number;
  channels?: number[];
  maxPoints?: number;
  maxTotalPoints?: number;
  stats?: boolean;
}

const MAX_POINTS_HARD = 4000;
const MAX_TOTAL_HARD = 20000;
const MAX_POINTS_DEFAULT = 2000;
const MAX_TOTAL_DEFAULT = 6000;

export function statsOf(values: number[]): WaveChannelStats {
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let square = 0;
  let count = 0;
  let crossings = 0;
  let previous = 0;
  let hasPrevious = false;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    if (value < min) min = value;
    if (value > max) max = value;
    sum += value;
    square += value * value;
    count += 1;
    if (hasPrevious && ((previous < 0 && value >= 0) || (previous >= 0 && value < 0))) crossings += 1;
    previous = value;
    hasPrevious = true;
  }
  if (count === 0) return { min: 0, max: 0, mean: 0, rms: 0, p2p: 0, zcr: 0 };
  const mean = sum / count;
  const rms = Math.sqrt(square / count);
  return {
    min: Math.round(min * 1e6) / 1e6,
    max: Math.round(max * 1e6) / 1e6,
    mean: Math.round(mean * 1e6) / 1e6,
    rms: Math.round(rms * 1e6) / 1e6,
    p2p: Math.round((max - min) * 1e6) / 1e6,
    zcr: count > 1 ? Math.round((crossings / (count - 1)) * 1e6) / 1e6 : 0,
  };
}

/** 按桶取 min/max，保住峰值；返回压缩后的值序列（时间回退到桶内位置）。 */
export function decimate(times: number[], values: number[], budget: number): WaveRangePoint[] {
  const count = Math.min(times.length, values.length);
  if (count <= budget || budget < 4) {
    const out: WaveRangePoint[] = [];
    for (let i = 0; i < count; i += 1) out.push({ t: times[i] ?? 0, v: values[i] ?? Number.NaN });
    return out;
  }
  const buckets = Math.max(2, Math.floor(budget / 2));
  const step = count / buckets;
  const out: WaveRangePoint[] = [];
  for (let b = 0; b < buckets; b += 1) {
    const from = Math.floor(b * step);
    const to = Math.min(count, Math.floor((b + 1) * step));
    if (to <= from) continue;
    let lo = Infinity;
    let hi = -Infinity;
    let loIndex = -1;
    let hiIndex = -1;
    for (let i = from; i < to; i += 1) {
      const value = values[i] ?? Number.NaN;
      if (!Number.isFinite(value)) continue;
      if (value < lo) {
        lo = value;
        loIndex = i;
      }
      if (value > hi) {
        hi = value;
        hiIndex = i;
      }
    }
    if (loIndex < 0) {
      out.push({ t: times[from] ?? 0, v: Number.NaN });
      continue;
    }
    const first = Math.min(loIndex, hiIndex);
    const second = Math.max(loIndex, hiIndex);
    out.push({ t: times[first] ?? 0, v: values[first] ?? Number.NaN });
    if (second !== first) out.push({ t: times[second] ?? 0, v: values[second] ?? Number.NaN });
  }
  return out;
}

/**
 * 从缓冲里按时间窗取数（S339）。数据不出服务端，只把窗口内的点回给调用方；
 * 想看更细就缩窗口，这是唯一的「全量」途径。
 */
export function readWaveRange(options: WaveRangeOptions = {}): WaveRangeResult {
  /* 快照与统计必须锁在同一个来源上；不要把两次默认参数分别交给 activeSource。 */
  const source = options.source ?? activeSourceOf();
  const snapshot = waveSnapshot(source);
  const status = waveStatus(source);
  const notes: string[] = [];
  const channels = Math.max(0, snapshot.channels);
  if (channels === 0) {
    return { from: 0, to: 0, clamped: false, points: 0, rawPoints: 0, channels: [], notes: ["缓冲里还没有任何帧"] };
  }
  const series = snapshot.series;
  const first = series[0] ?? [];
  const rawTimes: number[] = [];
  const total = first.length;
  const dt = snapshot.dt > 0 ? snapshot.dt : 0;
  for (let i = 0; i < total; i += 1) rawTimes.push(snapshot.t0 + i * dt);
  const bufferFrom = rawTimes[0] ?? 0;
  const bufferTo = rawTimes[total - 1] ?? 0;

  let from = Number.isFinite(options.from) ? Number(options.from) : bufferFrom;
  let to = Number.isFinite(options.to) ? Number(options.to) : bufferTo;
  if (to < from) {
    const swap = from;
    from = to;
    to = swap;
    notes.push("from/to 反了，已交换");
  }
  let clamped = false;
  if (from < bufferFrom) {
    from = bufferFrom;
    clamped = true;
  }
  if (to > bufferTo) {
    to = bufferTo;
    clamped = true;
  }
  if (clamped) notes.push("窗口超出缓冲范围，已夹到 [" + Math.round(bufferFrom) + ", " + Math.round(bufferTo) + "] ms");

  const wanted = Array.isArray(options.channels) && options.channels.length > 0 ? options.channels : null;
  const indexes: number[] = [];
  for (let i = 0; i < channels; i += 1) {
    if (wanted === null || wanted.indexOf(i + 1) >= 0) indexes.push(i);
  }
  if (indexes.length === 0) {
    return { from, to, clamped, points: 0, rawPoints: 0, channels: [], notes: notes.concat(["指定的通道在当前缓冲里不存在"]) };
  }

  const maxPoints = Math.max(
    4,
    Math.min(MAX_POINTS_HARD, Math.round(Number(options.maxPoints) || MAX_POINTS_DEFAULT)),
  );
  const maxTotal = Math.max(
    16,
    Math.min(MAX_TOTAL_HARD, Math.round(Number(options.maxTotalPoints) || MAX_TOTAL_DEFAULT)),
  );
  const perChannel = Math.max(4, Math.min(maxPoints, Math.floor(maxTotal / indexes.length)));
  if (perChannel < maxPoints) {
    notes.push(indexes.length + " 通道按总量 " + maxTotal + " 均分，每通道 " + perChannel + " 点");
  }

  const startIndex = Math.max(0, Math.min(total - 1, Math.round((from - bufferFrom) / Math.max(dt, 1e-9))));
  const endIndex = Math.max(startIndex, Math.min(total - 1, Math.round((to - bufferFrom) / Math.max(dt, 1e-9))));
  const windowTimes = rawTimes.slice(startIndex, endIndex + 1);
  const rawPoints = windowTimes.length;

  const outChannels: WaveRangeChannel[] = [];
  const wantStats = options.stats !== false;
  for (const index of indexes) {
    const column = series[index] ?? [];
    const values = column.slice(startIndex, endIndex + 1);
    const points = decimate(windowTimes, values, perChannel);
    if (points.length < values.length) {
      notes.push("CH" + String(index + 1) + " 原始 " + values.length + " 点已 min/max 抽稀到 " + points.length);
    }
    outChannels.push({
      name: "CH" + String(index + 1),
      points,
      stats: wantStats ? statsOf(values) : { min: 0, max: 0, mean: 0, rms: 0, p2p: 0, zcr: 0 },
    });
  }

  const points = outChannels.reduce((sum, channel) => sum + channel.points.length, 0);
  return {
    from,
    to,
    clamped,
    points,
    rawPoints,
    channels: outChannels,
    notes: notes.concat([
      "缓冲共 " + String(status.frames) + " 帧 / 协议 " + status.protocol + " / 丢弃 " + String(status.dropped),
    ]),
  };
}
