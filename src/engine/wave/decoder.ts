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
