import { deflateSync } from "node:zlib";

import { readWaveRange, type WaveRangeResult } from "./range.js";
import { activeSourceOf, type WaveSource } from "../wave-bridge.js";

/**
 * 极简光栅渲染器（S339）：只画「网格 + 坐标轴 + 折线 + ASCII 刻度」。
 *
 * 为什么自己写：要让 agent 在**不打开面板**的情况下也能看到波形图。
 * 依赖只有 node:zlib（PNG 需要 deflate），不引入 canvas，也不受 Elecron 环境影响。
 * 字体只有 5×7 的 ASCII 子集，中文一律由调用方放 caption。
 */

export interface WaveRenderOptions {
  source?: WaveSource;
  from?: number;
  to?: number;
  channels?: number[];
  width?: number;
  height?: number;
  maxPoints?: number;
  maxTotalPoints?: number;
  title?: string;
}

export interface WaveRenderResult {
  png: Buffer;
  width: number;
  height: number;
  range: WaveRangeResult;
}

const COLORS: readonly [number, number, number][] = [
  [86, 182, 255],
  [255, 184, 76],
  [110, 214, 138],
  [255, 120, 140],
  [186, 132, 255],
  [96, 214, 214],
  [255, 210, 90],
  [160, 200, 120],
];

/** 5×7 点阵，列优先（每字符 5 列，每列 7 位，最低位在上）。 */
const GLYPHS: Record<string, number[]> = {
  "0": [0x3e, 0x51, 0x49, 0x45, 0x3e],
  "1": [0x00, 0x42, 0x7f, 0x40, 0x00],
  "2": [0x42, 0x61, 0x51, 0x49, 0x46],
  "3": [0x21, 0x41, 0x45, 0x4b, 0x31],
  "4": [0x18, 0x14, 0x12, 0x7f, 0x10],
  "5": [0x27, 0x45, 0x45, 0x45, 0x39],
  "6": [0x3c, 0x4a, 0x49, 0x49, 0x30],
  "7": [0x01, 0x71, 0x09, 0x05, 0x03],
  "8": [0x36, 0x49, 0x49, 0x49, 0x36],
  "9": [0x06, 0x49, 0x49, 0x29, 0x1e],
  ".": [0x00, 0x60, 0x60, 0x00, 0x00],
  "-": [0x08, 0x08, 0x08, 0x08, 0x08],
  "+": [0x08, 0x08, 0x3e, 0x08, 0x08],
  s: [0x00, 0x24, 0x2a, 0x2a, 0x10],
  m: [0x7c, 0x04, 0x18, 0x04, 0x78],
  C: [0x3e, 0x41, 0x41, 0x41, 0x22],
  H: [0x7f, 0x08, 0x08, 0x08, 0x7f],
  A: [0x7e, 0x11, 0x11, 0x11, 0x7e],
  B: [0x7f, 0x49, 0x49, 0x49, 0x36],
  " ": [0x00, 0x00, 0x00, 0x00, 0x00],
};

const SIZE = 2; // 点阵放大倍数

interface Image {
  width: number;
  height: number;
  data: Buffer;
}

function makeImage(width: number, height: number, background: [number, number, number]): Image {
  const data = Buffer.alloc(width * height * 3);
  for (let i = 0; i < width * height; i += 1) {
    data[i * 3] = background[0];
    data[i * 3 + 1] = background[1];
    data[i * 3 + 2] = background[2];
  }
  return { width, height, data };
}

function putPixel(image: Image, x: number, y: number, rgb: [number, number, number]): void {
  if (x < 0 || y < 0 || x >= image.width || y >= image.height) return;
  const offset = (y * image.width + x) * 3;
  image.data[offset] = rgb[0];
  image.data[offset + 1] = rgb[1];
  image.data[offset + 2] = rgb[2];
}

function line(
  image: Image,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  rgb: [number, number, number],
): void {
  let x = Math.round(x0);
  let y = Math.round(y0);
  const dx = Math.abs(Math.round(x1) - x);
  const dy = Math.abs(Math.round(y1) - y);
  const sx = x < x1 ? 1 : -1;
  const sy = y < y1 ? 1 : -1;
  let error = dx - dy;
  for (let guard = 0; guard < 100000; guard += 1) {
    putPixel(image, x, y, rgb);
    if (x === Math.round(x1) && y === Math.round(y1)) break;
    const doubled = error * 2;
    if (doubled > -dy) {
      error -= dy;
      x += sx;
    }
    if (doubled < dx) {
      error += dx;
      y += sy;
    }
  }
}

function text(image: Image, x: number, y: number, value: string, rgb: [number, number, number]): void {
  let cursor = x;
  for (const character of value) {
    const glyph = GLYPHS[character] ?? GLYPHS[" "];
    if (glyph === undefined) continue;
    for (let column = 0; column < 5; column += 1) {
      const bits = glyph[column] ?? 0;
      for (let row = 0; row < 7; row += 1) {
        if ((bits & (1 << row)) === 0) continue;
        for (let sy = 0; sy < SIZE; sy += 1) {
          for (let sx = 0; sx < SIZE; sx += 1) {
            putPixel(image, cursor + column * SIZE + sx, y + row * SIZE + sy, rgb);
          }
        }
      }
    }
    cursor += 6 * SIZE;
  }
}

const CRC_TABLE: number[] = (() => {
  const table: number[] = [];
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table.push(c >>> 0);
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function chunk(type: string, payload: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(payload.length, 0);
  const body = Buffer.concat([Buffer.from(type, "ascii"), payload]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([length, body, crc]);
}

/** RGB → PNG（8 位真彩，逐行 filter=0）。 */
export function encodePng(image: Image): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(image.width, 0);
  header.writeUInt32BE(image.height, 4);
  header[8] = 8;
  header[9] = 2;
  header[10] = 0;
  header[11] = 0;
  header[12] = 0;
  const stride = image.width * 3;
  const raw = Buffer.alloc((stride + 1) * image.height);
  for (let y = 0; y < image.height; y += 1) {
    raw[y * (stride + 1)] = 0;
    image.data.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 6 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

function fmt(value: number): string {
  if (!Number.isFinite(value)) return "-";
  const abs = Math.abs(value);
  if (abs >= 1000) return String(Math.round(value));
  if (abs >= 10) return value.toFixed(1);
  return value.toFixed(2);
}

export function renderWavePng(options: WaveRenderOptions = {}): WaveRenderResult {
  const width = Math.max(320, Math.min(2400, Math.round(Number(options.width) || 900)));
  const height = Math.max(200, Math.min(1600, Math.round(Number(options.height) || 520)));
  const source = options.source ?? activeSourceOf();
  const range = readWaveRange({
    source,
    from: options.from,
    to: options.to,
    channels: options.channels,
    maxPoints: options.maxPoints ?? Math.max(200, width * 2),
    maxTotalPoints: options.maxTotalPoints ?? Math.max(2000, width * 8),
    stats: true,
  });

  const image = makeImage(width, height, [20, 23, 28]);
  const marginLeft = 52;
  const marginRight = 58;
  const marginTop = 30;
  const marginBottom = 26;
  const plotWidth = width - marginLeft - marginRight;
  const plotHeight = height - marginTop - marginBottom;
  const grid: [number, number, number] = [44, 49, 58];
  const axis: [number, number, number] = [90, 98, 110];
  const ink: [number, number, number] = [176, 184, 196];

  // 网格
  for (let i = 0; i <= 4; i += 1) {
    const y = marginTop + Math.round((plotHeight * i) / 4);
    line(image, marginLeft, y, marginLeft + plotWidth, y, grid);
  }
  for (let i = 0; i <= 4; i += 1) {
    const x = marginLeft + Math.round((plotWidth * i) / 4);
    line(image, x, marginTop, x, marginTop + plotHeight, grid);
  }
  line(image, marginLeft, marginTop, marginLeft, marginTop + plotHeight, axis);
  line(image, marginLeft, marginTop + plotHeight, marginLeft + plotWidth, marginTop + plotHeight, axis);

  if (options.title !== undefined && options.title !== "") {
    text(image, marginLeft, 8, options.title.slice(0, 28), ink);
  }

  if (range.channels.length === 0 || range.points === 0) {
    text(image, marginLeft + 12, marginTop + 12, "no data in window", ink);
    return { png: encodePng(image), width, height, range };
  }

  // Y 范围：所有通道取公共上下界，留 8% 余量
  let lo = Infinity;
  let hi = -Infinity;
  for (const channel of range.channels) {
    for (const point of channel.points) {
      if (!Number.isFinite(point.v)) continue;
      if (point.v < lo) lo = point.v;
      if (point.v > hi) hi = point.v;
    }
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) {
    lo = -1;
    hi = 1;
  }
  if (hi - lo < 1e-9) {
    lo -= 0.5;
    hi += 0.5;
  }
  const pad = (hi - lo) * 0.08;
  lo -= pad;
  hi += pad;

  const span = Math.max(1e-9, range.to - range.from);
  const xOf = (t: number): number => marginLeft + ((t - range.from) / span) * plotWidth;
  const yOf = (v: number): number => marginTop + plotHeight - ((v - lo) / (hi - lo)) * plotHeight;

  // Y 刻度
  for (let i = 0; i <= 4; i += 1) {
    const value = lo + ((hi - lo) * i) / 4;
    const y = marginTop + Math.round((plotHeight * (4 - i)) / 4);
    text(image, 4, y - 6, fmt(value), ink);
    text(image, marginLeft + plotWidth + 6, y - 6, fmt(value), ink);
  }
  // X 刻度（相对秒）
  for (let i = 0; i <= 4; i += 1) {
    const t = range.from + (span * i) / 4;
    const x = marginLeft + Math.round((plotWidth * i) / 4);
    const label = ((t - range.from) / 1000).toFixed(2) + "s";
    text(image, Math.max(2, x - 8), marginTop + plotHeight + 8, label, ink);
  }

  // 折线
  range.channels.forEach((channel, index) => {
    const color = COLORS[index % COLORS.length] ?? COLORS[0] ?? [255, 255, 255];
    let previous: { x: number; y: number } | null = null;
    for (const point of channel.points) {
      if (!Number.isFinite(point.v)) {
        previous = null;
        continue;
      }
      const current = { x: xOf(point.t), y: yOf(point.v) };
      if (previous !== null) line(image, previous.x, previous.y, current.x, current.y, color);
      previous = current;
    }
    // 图例：左上角一行一个通道名
    const legendX = marginLeft + 8;
    const legendY = marginTop + 6 + index * 12;
    if (legendY < marginTop + plotHeight - 10) text(image, legendX, legendY, channel.name, color);
  });

  return { png: encodePng(image), width, height, range };
}
