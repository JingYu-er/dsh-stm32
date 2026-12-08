/**
 * 调试后端抽象（P0，S376）：先只落「接口 + 能力表 + 注册表」，不动任何现有调用路径。
 *
 * 为什么需要它：现在 openocd 的**进程生命周期、Tcl 快路径、RTT server、烧录命令**四处散落在
 * `probe-session.ts` / `debug-session.ts` / `rtt.ts` / `flash.ts` 里；要接 probe-rs（以及将来的
 * ESP32 后端）就必须先有一条明确的边界，否则「主/副后端」会变成在每个 if 里打补丁。
 *
 * 边界只在**会话**这一层：探针同一时刻只能被一个后端独占，换后端等于换会话。
 */

/** 后端标识：新增后端时在这里加一项，并在 registry 里登记能力。 */
export type ProbeBackendId = "openocd" | "probe-rs" | "esp";

/**
 * 能力表。`false` 的含义是「明确不支持」，调用方必须显式报错或改选后端，**不得静默降级**。
 */
export interface BackendCapabilities {
  /** 能烧录（写 flash 并校验）。 */
  flash: boolean;
  /** 能读 RTT（SEGGER Real Time Transfer）。 */
  rtt: boolean;
  /** 能做 SWO/ETM 跟踪。 */
  trace: boolean;
  /** 有 OpenOCD 的 Tcl RPC 快路径（毫秒级寄存器读）。 */
  fastRegisters: boolean;
  /** 支持 `monitor` 扩展命令（halt/resume/reset 等）。 */
  monitor: boolean;
  /** 能作为 gdb server 给标准 MI 客户端连。 */
  gdbServer: boolean;
}

/** 会话句柄：只放「跨后端通用」的字段；后端私有字段各自扩展。 */
export interface ProbeSessionHandle {
  backend: ProbeBackendId;
  /** gdb server 端口（0 = 该后端不提供）。 */
  gdbPort: number;
  /** 后端私有端口（OpenOCD 是 Tcl RPC；probe-rs 无）。 */
  auxPort: number;
  projectDir: string;
  startedAt: number;
}

/** 一次烧录的输入。 */
export interface FlashRequest {
  projectDir: string;
  elfPath: string;
  /** 只校验不写（dry-run 用）。 */
  verifyOnly?: boolean;
}

/** RTT 读取结果：与 `rtt.ts` 的 `readRttRaw` 对齐，便于后续直接替换。 */
export interface RttChunk {
  text: string;
  bytes: number;
  /** true 表示调用方需要把游标归零（缓冲被清、后端重连）。 */
  reset: boolean;
}

/**
 * 后端接口：只描述「会话级」能力。halt/step/read 这些命令在会话内部，不在这里各写一遍。
 */
export interface ProbeBackend {
  id: ProbeBackendId;
  label: string;
  capabilities: BackendCapabilities;
  /** 该后端当前是否可用（工具是否安装、版本是否满足）；不可用时 `reason` 要给可执行的说明。 */
  availability(): Promise<{ ok: boolean; reason: string }>;
  start(options: { projectDir: string; chip?: string; idleTtlMs?: number }): Promise<ProbeSessionHandle>;
  stop(handle: ProbeSessionHandle, reason: string): Promise<{ ok: boolean; message: string }>;
  flash?(request: FlashRequest): Promise<{ ok: boolean; message: string; durationMs: number }>;
  rttStart?(handle: ProbeSessionHandle, options?: { scanRegion?: string }): Promise<{ ok: boolean; message: string }>;
  readRtt?(handle: ProbeSessionHandle, fromOffset: number): Promise<RttChunk>;
  stopRtt?(handle: ProbeSessionHandle): Promise<{ ok: boolean; message: string }>;
}
