/**
 * 原始字节解码器：不做任何解析，只数字节。
 *
 * 用途：用户只想拿到串口全量字节（hex dump / 转发给别的工具），不关心怎么切帧。
 * 与其它三个协议保持同一接口，Hub 仍然能给出 bytes / rate。
 */

import type { WaveDecoderStats, WaveDecoderWithStats, WaveFrame } from "./types.js";

export function createRawDecoder(): WaveDecoderWithStats {
  let bytes = 0;

  return {
    reset(): void {
      bytes = 0;
    },

    push(chunk: Uint8Array, _atMs: number): WaveFrame[] {
      bytes += chunk.length;
      return [];
    },

    stats(): WaveDecoderStats {
      return { bytes, dropped: 0 };
    },
  };
}
