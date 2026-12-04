/**
 * 波形数据通路的类型契约。
 *
 * 四个协议共用同一套接口：喂原始字节（Uint8Array），吐离散帧（WaveFrame）。
 * 帧里的 t 是这一帧到达时的毫秒时间戳，由调用方在 push 时给出——解码器不读时钟，
 * 这样单测可以把时间写死，也能让 Hub 把同一批字节的多个帧对齐到同一次 push。
 */
/** 协议字面量的运行时清单；校验与 UI 下拉都从这里取，避免第二份定义。 */
export const WAVE_PROTOCOLS = ["text", "binary", "frame", "raw"];
