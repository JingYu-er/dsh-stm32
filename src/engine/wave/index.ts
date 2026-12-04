/**
 * 波形数据通路的后端入口。
 *
 * 对外只暴露两件事：
 *   createDecoder(protocol) —— 单一协议的解码器（字节 → 帧）；
 *   createWaveHub(options)  —— 解码 + 每通道环形缓冲 + 增量取件（SSE / 快照）。
 *
 * 上层（web-api / 串口桥）只依赖这个入口与 types.ts 里的契约，不直接摸各协议的实现。
 */

export type {
  WaveDecoder,
  WaveDecoderStats,
  WaveDecoderWithStats,
  WaveFrame,
  WaveProtocol,
  WaveRingSnapshot,
} from "./types.js";
export { WAVE_PROTOCOLS } from "./types.js";

export { createTextDecoder, TEXT_MAX_LINE_CHARS } from "./text.js";
export { createBinaryDecoder, BINARY_TAIL } from "./binary.js";
export { createFrameDecoder, crc16CcittFalse } from "./frame.js";
export { createRawDecoder } from "./raw.js";
export {
  createWaveHub,
  WAVE_HUB_DEFAULT_CAPACITY,
  WAVE_HUB_MAX_CAPACITY,
  WAVE_HUB_MIN_CAPACITY,
} from "./hub.js";
export type { WaveHub, WaveHubOptions, WaveHubStats } from "./hub.js";

import { createBinaryDecoder } from "./binary.js";
import { createFrameDecoder } from "./frame.js";
import { createRawDecoder } from "./raw.js";
import { createTextDecoder } from "./text.js";
import type { WaveDecoderWithStats, WaveProtocol } from "./types.js";

/** 按协议建解码器。协议名是四个字面量，传错在编译期就挡下。 */
export function createDecoder(protocol: WaveProtocol): WaveDecoderWithStats {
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
