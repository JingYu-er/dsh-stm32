/**
 * Monitor 层的公共契约。
 *
 * 监视页只依赖这里的接口，不直接绑定 STM32 或 OpenOCD：
 * - `MonitorSymbolProvider` 负责把可执行文件变成变量表（当前实现 ELF/DWARF，后续可接 map/其它目标格式）；
 * - `MonitorBackend` 负责打开一次目标连接并读写内存（当前实现 OpenOCD Tcl，后续可接 probe-rs 或其它调试器）；
 * - 值解码只依赖符号里的标量类型与 ELF 字节序，因此换芯片时不需要改采样与界面层。
 */

import type { SubprocessService } from "../../types.js";
import type { MonitorErrorCode } from "./errors.js";

export type MonitorScalarKind = "u8" | "i8" | "u16" | "i16" | "u32" | "i32" | "u64" | "i64" | "f32" | "f64" | "bool";

export type MonitorSymbolKind = "scalar" | "pointer" | "array" | "struct" | "unknown";

export type MonitorAcquisitionMode = "direct" | "snapshot";

export type MonitorTriggerMode = "rising" | "falling" | "high" | "low";

export interface MonitorTrigger {
  /** 触发变量的符号 id。 */
  variable: string;
  /** 上升沿：前值 < 阈值且当前值 >= 阈值；下降沿：前值 > 阈值且当前值 <= 阈值；高/低电平：当前值 >=/<= 阈值。 */
  mode: MonitorTriggerMode;
  threshold: number;
  /** 单次触发（默认）或条件复位后自动重新等待的连续触发。 */
  repeat?: "single" | "continuous";
  /** 电平触发需要连续满足条件的保持时间（毫秒）；边沿触发忽略。 */
  holdMs?: number;
  /** 等待触发超时（毫秒）；0 或省略表示不超时，超时后停止采集。 */
  timeoutMs?: number;
  /** 触发命中时保留触发前最近 N 个样本。 */
  preTriggerSamples?: number;
}

export interface MonitorTriggerStatus extends MonitorTrigger {
  armed: boolean;
  triggeredAt: number;
  /** 触发时刻在逻辑时间轴上的位置（与 sample.t 同坐标系，暂停不计时）。 */
  triggeredT?: number;
  triggerCount: number;
  currentValue: number | null;
  timedOut: boolean;
}

export interface MonitorSymbol {
  /** 变量在 ELF 内的唯一展示 id；普通变量就是变量名，重名时追加 @地址。 */
  id: string;
  name: string;
  address: number;
  addressHex: string;
  size: number;
  typeName: string;
  kind: MonitorSymbolKind;
  scalarKind?: MonitorScalarKind;
  /** 位域在存储单元内的起始位（最低位为 0，按 ELF 字节序换算）。 */
  bitOffset?: number;
  /** 位域宽度（位）；缺省表示普通标量。 */
  bitSize?: number;
  /** 标量与指针可直接采样；数组/结构体容器保留展示，成员会展开为独立标量符号。 */
  selectable: boolean;
  declLine?: number;
}

export interface MonitorSymbolImage {
  provider: string;
  elfPath: string;
  elfMtimeMs: number;
  elfSize: number;
  pointerSize: 4 | 8;
  endian: "little" | "big";
  symbols: MonitorSymbol[];
}

export interface MonitorSymbolContext {
  subprocess: SubprocessService;
  binDirs: readonly string[];
  signal?: AbortSignal;
}

export interface MonitorSymbolProvider {
  id: string;
  label: string;
  /** 可选：从工程解析符号文件路径。缺省按 ELF 构建目录约定查找；非 ELF 工具链可自行实现。 */
  locate?(projectDir: string, context: MonitorSymbolContext): Promise<string | null>;
  load(elfPath: string, context: MonitorSymbolContext): Promise<MonitorSymbolImage>;
}

export interface MonitorMemoryRegion {
  name: string;
  address: number;
  size: number;
}

export interface MonitorConnection {
  backend: string;
  target: string;
  readMemory(address: number, size: number, signal?: AbortSignal): Promise<Buffer>;
  readRegions(regions: readonly MonitorMemoryRegion[], signal?: AbortSignal): Promise<Map<string, Buffer>>;
  /** 可选：快照读取（OpenOCD 后端会短暂 halt 目标、读取后 resume）。缺省回退到 readRegions。 */
  readSnapshotRegions?(regions: readonly MonitorMemoryRegion[], signal?: AbortSignal): Promise<Map<string, Buffer>>;
  writeMemory?(address: number, data: Buffer, signal?: AbortSignal): Promise<void>;
  /** 可选：列出后端可用目标核（多核/多 AP 选择用）。 */
  listTargets?(): Promise<MonitorTargetInfo[]>;
  isAlive(): boolean;
  close(): Promise<void>;
}

export interface MonitorTargetInfo {
  name: string;
  /** 目标核的 -ap-num；无法获取时为 null。 */
  accessPort: number | null;
  current: boolean;
}

export interface MonitorOpenContext {
  projectDir: string;
  elfPath: string;
  subprocess: SubprocessService;
  binDirs: readonly string[];
  /** 可选：显式 OpenOCD 配置路径（相对工程目录或绝对路径）；缺省按工程约定查找。 */
  configFile?: string;
  /** 可选：覆盖适配器时钟（kHz）；缺省沿用 OpenOCD 配置。 */
  adapterSpeed?: number;
  /** 可选：多核目标的访问端口/AP 编号；0 表示 AP0，按 OpenOCD target 的 -ap-num 匹配。 */
  accessPort?: number;
  /** 可选：直接指定 OpenOCD target 名称（例如 stm32h7x.cpu1），优先于 accessPort。 */
  targetName?: string;
  signal?: AbortSignal;
}

export interface MonitorBackend {
  id: string;
  label: string;
  open(context: MonitorOpenContext): Promise<MonitorConnection>;
}

export interface MonitorSampleValue {
  ok: boolean;
  /** 供折线图使用的数值；64 位整数超过安全整数范围时可能损失精度，精确文本看 text。 */
  value?: number;
  text: string;
  raw: string;
  error?: string;
}

export interface MonitorSample {
  seq: number;
  /** 相对本次开始采集的逻辑毫秒数；暂停期间时间不累计。 */
  t: number;
  /** 采样时刻的 Unix 毫秒时间戳。 */
  at: number;
  values: Record<string, MonitorSampleValue>;
}

export interface MonitorStatus {
  active: boolean;
  running: boolean;
  paused: boolean;
  state: "idle" | "running" | "paused";
  mode: MonitorAcquisitionMode;
  provider: string;
  backend: string;
  target: string;
  projectDir: string;
  elfPath: string;
  elfMtimeMs: number;
  elfSize: number;
  pointerSize: number;
  endian: string;
  selected: string[];
  intervalMs: number;
  startedAt: number;
  seq: number;
  sampleCount: number;
  totalSamples: number;
  dropped: number;
  lastSampleAt: number;
  lastReadMs: number;
  actualIntervalMs: number;
  /** 最近一次采集会话的平均读取耗时（毫秒）。 */
  avgReadMs?: number;
  /** 最近一次采集会话的最大读取耗时（毫秒）。 */
  maxReadMs?: number;
  /** 最近一次采集会话的最短/最长实际采样间隔（毫秒）与抖动差值。 */
  minIntervalMs?: number;
  maxIntervalMs?: number;
  jitterMs?: number;
  lastError: string;
  /** 最近一次错误的分类与用户可操作建议；正常时为 unknown/空。 */
  errorCode?: MonitorErrorCode | "";
  errorLabel?: string;
  errorAdvice?: string;
  /** 运行期间 ELF 文件被重新编译/替换；需要刷新变量后重新运行。 */
  elfStale?: boolean;
  /** 是否正在自动重连探针会话。 */
  reconnecting?: boolean;
  /** 当前连续重连尝试次数。 */
  reconnectAttempts?: number;
  writeCount?: number;
  lastWrite?: MonitorWriteRecord | null;
  note: string;
  /** 是否正在等待触发条件（仅在配置了触发时可能为 true）。 */
  armed: boolean;
  /** 当前触发配置与状态；未配置触发时为 null。 */
  trigger: MonitorTriggerStatus | null;
  accessPort: number | null;
  targetName: string;
  capabilities: {
    nonIntrusive: boolean;
    write: boolean;
    trigger: boolean;
    snapshot: boolean;
    multiCore: boolean;
  };
}

export interface MonitorStartRequest {
  projectDir: string;
  variables: string[];
  intervalMs?: number;
  /** 可选：显式 ELF 路径（相对工程目录或绝对路径）；缺省自动查找构建产物。 */
  elfPath?: string;
  /** 可选：显式 OpenOCD 配置路径。 */
  configFile?: string;
  /** 可选：适配器时钟（kHz）。 */
  adapterSpeed?: number;
  /** 采集模式：direct 非侵入普通读取；snapshot 快照读取（OpenOCD 下会短暂 halt 后 resume）。缺省 direct。 */
  mode?: MonitorAcquisitionMode;
  /** 可选：触发开始采集。 */
  trigger?: MonitorTrigger;
  /** 可选：多核访问端口（AP 编号）。 */
  accessPort?: number;
  /** 可选：OpenOCD target 名称。 */
  targetName?: string;
  /** 可选：指定变量提供器/内存后端，缺省使用当前默认 ELF/DWARF 与 OpenOCD Tcl。 */
  provider?: string;
  backend?: string;
}

export interface MonitorStartResult {
  ok: boolean;
  status: MonitorStatus;
  error: string;
}

export interface MonitorWriteRequest {
  variable: string;
  value: string | number | boolean;
}

export interface MonitorWriteRecord {
  at: number;
  variable: string;
  address: string;
  value: string;
  raw: string;
  ok: boolean;
  message: string;
  /** 写入后是否已从目标地址读回并逐字节确认。 */
  verified: boolean;
  /** 目标地址读回的实际字节。 */
  readRaw: string;
}

export interface MonitorWriteResult {
  ok: boolean;
  message: string;
  record: MonitorWriteRecord;
}
