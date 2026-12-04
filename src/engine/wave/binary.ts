/**
 * 二进制解码器：小端 float32 流，帧之间用固定尾标分隔。
 *
 * 尾标 = 00 00 80 7F（小端 0x7F800000，即 +Inf；正常采样不会是 Inf，所以能当哨兵）。
 * 一个帧是「若干 float32 + 尾标」；帧内长度必须是 4 的倍数且至少 4 字节，否则整帧丢弃。
 *
 * 跨 chunk：没扫到尾标时把整段剩余字节留到下一次 push（包括那 3 个可能是半个尾标的字节）。
 * 只保留「最后 3 字节」会丢掉前面尚未遇到尾标的 payload，因此这里保留全部剩余。
 */

import type { WaveDecoderStats, WaveDecoderWithStats, WaveFrame } from "./types.js";

/** 帧尾标记（小端 0x7F800000）。 */
export const BINARY_TAIL = Uint8Array.of(0x00, 0x00, 0x80, 0x7f);

function concat(left: Uint8Array, right: Uint8Array): Uint8Array {
  if (left.length === 0) return right.slice();
  const out = new Uint8Array(left.length + right.length);
  out.set(left, 0);
  out.set(right, left.length);
  return out;
}

function indexOfTail(data: Uint8Array, from: number): number {
  const limit = data.length - BINARY_TAIL.length;
  for (let i = from; i <= limit; i += 1) {
    if (
      data[i] === 0x00 &&
      data[i + 1] === 0x00 &&
      data[i + 2] === 0x80 &&
      data[i + 3] === 0x7f
    ) {
      return i;
    }
  }
  return -1;
}

function decodeFloats(data: Uint8Array, start: number, length: number): number[] {
  const view = new DataView(data.buffer, data.byteOffset + start, length);
  const out: number[] = [];
  for (let offset = 0; offset < length; offset += 4) out.push(view.getFloat32(offset, true));
  return out;
}

export function createBinaryDecoder(): WaveDecoderWithStats {
  let carry = new Uint8Array(0);
  let bytes = 0;
  let dropped = 0;

  return {
    reset(): void {
      carry = new Uint8Array(0);
      bytes = 0;
      dropped = 0;
    },

    push(chunk: Uint8Array, atMs: number): WaveFrame[] {
      bytes += chunk.length;
      const data = concat(carry, chunk);
      const frames: WaveFrame[] = [];
      let start = 0;
      for (;;) {
        const tail = indexOfTail(data, start);
        if (tail < 0) break;
        const length = tail - start;
        if (length >= 4 && length % 4 === 0) {
          frames.push({ t: atMs, ch: decodeFloats(data, start, length) });
        } else {
          dropped += 1;
        }
        start = tail + BINARY_TAIL.length;
      }
      carry = data.slice(start);
      return frames;
    },

    stats(): WaveDecoderStats {
      return { bytes, dropped };
    },
  };
}
