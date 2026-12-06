/**
 * 波形数据通路的类型契约。
 *
 * 四个协议共用同一套接口：喂原始字节（Uint8Array），吐离散帧（WaveFrame）。
 * 帧里的 t 是这一帧到达时的毫秒时间戳，由调用方在 push 时给出——解码器不读时钟，
 * 这样单测可以把时间写死，也能让 Hub 把同一批字节的多个帧对齐到同一次 push。
 */

/** 线格式：文本行 / 二进制 float32 流 / 带 CRC 的自定义帧 / 原始字节（只计数）。 */
export type WaveProtocol = "text" | "binary" | "frame" | "raw";

/** 协议字面量的运行时清单；校验与 UI 下拉都从这里取，避免第二份定义。 */
export const WAVE_PROTOCOLS: readonly WaveProtocol[] = ["text", "binary", "frame", "raw"];

/** 一个采样点：t 毫秒时间戳，ch 为各通道值（通道数由帧自身决定）。 */
export interface WaveFrame {
  t: number;
  ch: number[];
  /** 这一帧是按哪种协议解出来的（S339：切换协议后旧帧仍按旧协议解释）。 */
  protocol?: WaveProtocol;
}

/** 解码器契约。 */
export interface WaveDecoder {
  /** 清空半包/半行状态与计数器。 */
  reset(): void;
  /** 喂一段字节，返回本次新解出的帧。 */
  push(chunk: Uint8Array, atMs: number): WaveFrame[];
}

/** 解码器计数器（Hub 的 stats 从这里汇总）。 */
export interface WaveDecoderStats {
  bytes: number;
  dropped: number;
}

/**
 * create*Decoder 的实际返回类型：在 WaveDecoder 之上加一个计数器读取口。
 * 单独拆出来是为了 Hub 能拿到 dropped，而共享的 WaveDecoder 契约保持最小。
 */
export interface WaveDecoderWithStats extends WaveDecoder {
  stats(): WaveDecoderStats;
}

/**
 * 环形缓冲快照：整段窗口，供重连/回放。
 * t0 = 最旧样本的时刻（ms，没有样本时为 0）；dt = 平均采样间隔（ms，不足两帧时为 0）；
 * series[ch] 按时间从旧到新排列，长度一致（后出现的通道以 NaN 补齐）。
 */
/** 一段连续使用同一协议的帧区间，时间以毫秒表示。 */
export interface WaveSegment {
  from: number;
  to: number;
  protocol: WaveProtocol;
  channels: number;
}

export interface WaveRingSnapshot {
  t0: number;
  dt: number;
  channels: number;
  series: number[][];
  /** 按协议切分的连续区间（S339）。 */
  segments?: WaveSegment[];
}
