/**
 * 波形行的纯函数：按协议筛行 + 压缩时间空洞。
 *
 * 为什么要「压缩」：切到别的协议那一段，行不属于当前协议，被整段跳过；但墙钟时间仍在走，
 * 于是画布上会留下一条空白时间轴。这里把「被跳过的时间」从 x 里扣掉，轴就连续了。
 *
 * 行是 `[t, ch0, ch1, …]`，可带 `proto` 字段（服务端 SSE 里并行走 `protocols`）。
 */

export type WaveRow = number[] & { proto?: string };

export interface CompactResult {
  rows: WaveRow[];
  removed: number;
  gaps: number;
  shiftedTo: number;
}

function median(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = sorted[Math.floor(sorted.length / 2)];
  return typeof mid === "number" ? mid : 0;
}

/** 采样间隔的中位数：只取前 200 个差值，够用且便宜。 */
export function stepOf(rows: WaveRow[]): number {
  const diffs: number[] = [];
  for (let i = 1; i < rows.length && diffs.length < 200; i += 1) {
    const now = Number(rows[i]?.[0]);
    const before = Number(rows[i - 1]?.[0]);
    const delta = now - before;
    if (Number.isFinite(delta) && delta > 0) diffs.push(delta);
  }
  return median(diffs);
}

/**
 * @param rows      原始行（可含多种协议）
 * @param protocol  当前协议；行没有 proto 字段时视为当前协议
 * @param gapFactor 超过 step*gapFactor 视为「空洞」
 */
export function compactRows(rows: WaveRow[], protocol: string, gapFactor = 6): CompactResult {
  const kept: WaveRow[] = [];
  let removed = 0;
  for (const row of rows) {
    const proto = typeof row.proto === "string" ? row.proto : protocol;
    if (proto === protocol) kept.push(row);
    else removed += 1;
  }
  const first = kept[0];
  if (first === undefined) return { rows: [], removed, gaps: 0, shiftedTo: 0 };
  const step = stepOf(kept);
  if (!(step > 0)) return { rows: kept, removed, gaps: 0, shiftedTo: 0 };
  const limit = step * gapFactor;
  const out: WaveRow[] = [];
  let shift = 0;
  let gaps = 0;
  let previous = Number(first[0]);
  out.push(first);
  for (let i = 1; i < kept.length; i += 1) {
    const row = kept[i];
    if (row === undefined) continue;
    const raw = Number(row[0]);
    if (raw - previous > limit) {
      shift += raw - previous - step;
      gaps += 1;
    }
    previous = raw;
    if (shift === 0) {
      out.push(row);
      continue;
    }
    const moved = [raw - shift] as WaveRow;
    for (let c = 1; c < row.length; c += 1) {
      moved[c] = Number(row[c]);
    }
    moved.proto = row.proto;
    out.push(moved);
  }
  return { rows: out, removed, gaps, shiftedTo: shift };
}
