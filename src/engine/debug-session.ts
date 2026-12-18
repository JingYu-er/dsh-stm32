/**
 * L2：租约式调试会话（规格 §6）。
 *
 * 三种形态里最危险的是"常驻 gdb"——会挡住用户在 VS Code 里按 F5。这里的做法：
 * - 常驻的**只有 openocd**（gdb server 占着探针，但这是唯一的占用者）；
 * - 每次 stm32_debug_eval 临时起一个 `gdb -batch` 连上去，跑完命令 → `monitor resume` → detach 退出，
 *   不在插件进程里留 gdb；
 * - 租约：空闲 90 s 自动关闭、总时长上限 10 min；`turn/end`（agent 输出结束、等待用户回复）立即关闭；
 * - `build` / `flash` / `generate` 动手前先让会话让出探针（`releaseProbe`）。
 *
 * 探针只有一块：任何时刻只允许一个会话，重复 start 会先把旧的关掉。
 */

import { existsSync } from "node:fs";
import net from "node:net";

import { resolveSearchConfig } from "../data/search-roots.js";
import type { SearchConfig } from "../data/search-roots.js";
import type { ProcessHandle, SubprocessService } from "../types.js";
import { F1_BREAKPOINT_BUDGET, collectBreakpointRequests, planBreakpoints, quotaOf, resolveBreakpointBudget } from "./breakpoints.js";
import type { BreakpointQuota } from "./breakpoints.js";
import { HitHistory, type BreakpointHit } from "./breakpoint-hits.js";
import { isPortBusy, pickPort, resolveElfPath } from "./debug.js";
import { normalizeHexAddress } from "./hex-address.js";
import { MiSession, formatStopLocation, steppingCommandFor } from "./gdb-mi.js";
import type { MiStopState } from "./gdb-mi.js";
import type { MiRecord } from "./gdb-mi.js";
import {
  WATCH_KIND_LABELS,
  formatWatchDelta,
  formatWatchSampleNote,
  hardwareWatchpoints,
  isHardwareWatchpoint,
  markWatchpointsStale,
  normalizeWatchExpression,
  parseWatchMarkers,
  parseWatchpointNumber,
  recordWatchSample,
  registerWatch,
  removeWatchByIds,
  resetWatchState,
  sampledWatches,
  watchState,
} from "./watch.js";
import type { WatchEntry, WatchKind } from "./watch.js";
import { chooseOpenocdTarget, readProjectFamily } from "../data/family.js";
import { findProjectConfig, toOpenOcdPath } from "./flash.js";
import { liveProbeChoice, openocdTransportArgs, probeSelectorFor } from "./doctor.js";
import { adapterSerialArgs, prepareProjectOpenOcdConfig } from "./openocd-config.js";
import { resolveToolIn } from "./probe.js";
import { buildProbeRsGdbArgs, probeRsPreflight, resolveProbeRsBinary } from "./probe-rs.js";
import type { ProbeRsPreflight } from "./probe-rs.js";
import { runCapture } from "./subprocess-runner.js";
import { waitForListening } from "./debug.js";

export interface SessionStartRequest {
  projectDir: string;
  /** 调试符号来源；缺省用 build/<preset>/*.elf（与 debug_run 一致）。 */
  elfPath?: string;
  port?: number;
  adapterSpeed?: number;
  configFile?: string;
  /** 空闲多久自动关（默认 90 s）。 */
  idleTtlMs?: number;
  /** 总时长硬上限（默认 10 min）。 */
  hardTtlMs?: number;
  /** 起会话时对目标做什么：none=不动、halt=复位并停住、run=复位并运行。 */
  reset?: "none" | "halt" | "run";
  /** 后端偏好：auto=probe-rs（仅 CMSIS-DAP/DAPLink）优先、openocd、probe-rs。 */
  backend?: "auto" | "openocd" | "probe-rs";
  /**
   * B4：这次会话打算用的断点（"main" / "watch:g_count"）。
   * 会话本身不跨 gdb 进程保存断点，但预算要在起会话之前校验——超限直接不占探针。
   */
  breakpoints?: string[];
  binDirs?: string[];
  /** 起会话的调用方标识（工具层传 exec.agent?.id）：turn 结束时只关自己的会话（审计 A9）。 */
  owner?: string;
  onProgress?: (line: string) => void;
}

export interface SessionReport {
  ok: boolean;
  active: boolean;
  sessionId: string;
  port: number;
  /** openocd 的 Tcl RPC 端口（读寄存器快路径使用该端口；老版本 openocd 未打印时为 0）。 */
  tclPort: number;
  projectDir: string;
  /** 起会话时用的 openocd 配置（找不到就是空串）：工具层要如实回报，别让用户以为读了别的配置。 */
  configFile: string;
  elfPath: string;
  startedAt: number;
  idleTtlMs: number;
  hardTtlMs: number;
  remainingMs: number;
  /** B4：硬件断点预算（本会话登记的数量 / 芯片上限 / 还能加几个）。 */
  breakpoints: BreakpointQuota;
  /** B4：数据观察点预算。 */
  watchpoints: BreakpointQuota;
  /** 启动这条会话的 agent id（S91）：Web 面板据此判断这条会话能不能看到它。空串表示未知。 */
  owner: string;
  /** 实际使用的后端；P0 报告没有该字段时按 openocd 理解。 */
  backend?: "openocd" | "probe-rs";
  /** 选择后端的真实原因（auto 回退时尤其要显示）。 */
  backendNote?: string;
  errors: string[];
  message: string;
}

export interface EvalRequest {
  commands?: string[];
  /** gdb 表达式，等价于 commands: ["print <expression>"]。 */
  expression?: string;
  /** 结束时不要把目标 resume（默认会 resume，保持"看一眼就走"）。 */
  keepHalted?: boolean;
  timeoutMs?: number;
  signal?: AbortSignal;
}

/** 一次 eval 的轨迹：面板「最近 gdb 输出」用。 */
export interface EvalTrace {
  at: number;
  command: string;
  ok: boolean;
  output: string;
}

/** 轨迹保留条数；面板只要最近几次。 */
const TRACE_LIMIT = 20;
/** 单条轨迹保留的输出字符数（从尾部截）。 */
const TRACE_TEXT_LIMIT = 2000;

export interface EvalReport {
  ok: boolean;
  output: string;
  command: string;
  durationMs: number;
  remainingMs: number;
  errors: string[];
  message: string;
}

export interface SessionWordSample {
  address: string;
  value: string;
  ok: boolean;
}

export interface SessionWordsRequest {
  addresses: string[];
  timeoutMs?: number;
  signal?: AbortSignal;
}

export interface SessionWordsReport {
  ok: boolean;
  sessionId: string;
  port: number;
  projectDir: string;
  command: string;
  pc: string;
  samples: SessionWordSample[];
  durationMs: number;
  output: string;
  errors: string[];
  message: string;
}

/** P3：一次值采样的结果（stm32_watch action=sample 的每一项）。 */
export interface WatchSample {
  id: number;
  expression: string;
  kind: WatchKind;
  /** 这次采到的值（gdb 打印原文）。 */
  value: string;
  /** 上次采到的值（空串＝第一次采）。 */
  previous: string;
  /** 与上次的差：数字给带符号差值，非数字给"变化"。 */
  delta: string;
  ok: boolean;
  error: string;
  lastAt: number;
}

export interface WatchSampleRequest {
  timeoutMs?: number;
  signal?: AbortSignal;
  /** 默认 true：采样前目标正在运行则先中断，采样后恢复运行。 */
  resume?: boolean;
}

export interface WatchSampleReport {
  ok: boolean;
  /** 采样期间是否真的把目标拦停过（原本就停着也算 true，因为没有 resume）。 */
  halted: boolean;
  /** 采完是否把目标放回去了。 */
  resumed: boolean;
  samples: WatchSample[];
  durationMs: number;
  errors: string[];
  message: string;
}

export interface WatchAddRequest {
  expression: string;
  kind: WatchKind;
}

export interface WatchAddReport {
  ok: boolean;
  /** 这次真装上/登记上的项。 */
  added: WatchEntry[];
  /** 有没有把目标放回去（装观察点要求目标先停）。 */
  resumed: boolean;
  /** 硬件观察点预算（用/上限/还剩），口径与 stm32_debug_session 的 watchpoints 一致。 */
  budget: { used: number; limit: number; remaining: number };
  durationMs: number;
  errors: string[];
  /** 软件观察点等补充说明（gdb 无法创建硬件观察点时退化为单步执行）。 */
  notes: string[];
  message: string;
}

export interface WatchRemoveReport {
  ok: boolean;
  removed: WatchEntry[];
  resumed: boolean;
  budget: { used: number; limit: number; remaining: number };
  durationMs: number;
  errors: string[];
  message: string;
}

interface InternalSession {
  id: string;
  projectDir: string;
  elfPath: string;
  port: number;
  backend: "openocd" | "probe-rs";
  chip: string;
  backendNote: string;
  /** openocd 的 Tcl RPC 端口（从启动日志里解析；0＝没解析到，快路径回退 gdb）。 */
  tclPort: number;
  /** 起会话时用的 openocd 配置（空串＝回退默认 interface/target）。 */
  configFile: string;
  handle: ProcessHandle;
  startedAt: number;
  lastUsedAt: number;
  idleTtlMs: number;
  hardTtlMs: number;
  logText: string;
  /** 起会话时解析出的工具链目录：eval 必须用同一份，否则换机器/换目录时会"找得到 openocd、找不到 gdb"。 */
  binDirs: string[];
  /** 起会话的调用方（空串=不知道）：turn/end 只关自己开的那个（审计 A9）。 */
  owner: string;
  /** B4：起会话时按预算登记的断点数量（状态查询要如实回报）。 */
  breakpoints: BreakpointQuota;
  watchpoints: BreakpointQuota;
  /**
   * P3：常驻的 gdb MI 会话。存在该会话时 eval 走 MI（断点/变量/栈跨调用保留），不存在则回退
   * 每次 gdb -batch 的老路径。懒启动：第一次 eval 才连，连不上不影响会话本身。
   */
  mi: MiSession | null;
}

const DEFAULT_IDLE_TTL_MS = 90_000;
const DEFAULT_HARD_TTL_MS = 10 * 60_000;
const SWEEP_MS = 5_000;
/**
 * 等 tcl 端口那行日志的宽限期。
 *
 * openocd 的三行 "Listening on port N for <svc> connections" 是分别打印的，而 waitForListening
 * 一见到第一行就返回；多等 120 ms 再把 collected 缓冲从头读一遍，才不会把 tcl 端口读丢
 * （读丢只是慢一点：快路径会回退到 gdb）。
 */
const TCL_PORT_SETTLE_MS = 120;
/** continue/step 之后等 *stopped 的窗口：命中断点就报停点，纯主循环跑就最多等这么久。 */
const MI_STOP_WAIT_MS = 3_000;

const sleep = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

/** 等 probe-rs 的 gdb server 监听 TCP；不依赖 openocd 的日志格式。 */
async function waitForProbeRsGdb(
  handle: ProcessHandle,
  timeoutMs: number,
  onText?: (text: string) => void,
): Promise<{ ok: boolean; text: string }> {
  const startedAt = Date.now();
  let outOffset = 0;
  let errOffset = 0;
  let text = "";
  const drain = (): void => {
    for (const [reader, key] of [[handle.collected.stdout, "out"], [handle.collected.stderr, "err"]] as const) {
      if (reader === undefined) continue;
      const chunk = reader.readFrom(key === "out" ? outOffset : errOffset);
      if (key === "out") outOffset = chunk.nextOffset;
      else errOffset = chunk.nextOffset;
      if (chunk.text === "") continue;
      text += chunk.text;
      onText?.(chunk.text.trim());
    }
  };
  while (Date.now() - startedAt < timeoutMs) {
    drain();
    // 不能靠 TCP 连接探活：probe-rs 会把这次连接当成一个 GDB 客户端，
    // 随后立刻断开可能让会话进入 no-inferior 状态（实测 continue 报 program is not being run）。
    if (/Firing up GDB stub|GDB stub .*127\.0\.0\.1|listening on port/iu.test(text)) return { ok: true, text };
    const exited = await Promise.race([handle.done.then(() => true), sleep(180).then(() => false)]);
    if (exited) {
      drain();
      return { ok: false, text };
    }
  }
  drain();
  return { ok: false, text };
}


/**
 * 从 gdb 输出里按出现顺序取 print/x 打印的十六进制值（形如 $1 = 0x4001100c）。
 *
 * gdb 只在成功打印时输出 `$N = 0x...`，被拒绝的表达式留一行 Cannot access memory，
 * 所以"少了一个"正好表示那个地址没读到。
 */
export function parseGdbPrintedHex(output: string): string[] {
  const values: string[] = [];
  for (const match of output.matchAll(/\$\d+\s*=\s*(0x[0-9a-fA-F]+)/gu)) {
    const value = match[1];
    if (value !== undefined) values.push(value.toLowerCase());
  }
  return values;
}

/**
 * 按 gdb 的 echo 分段标记取回每个地址的值（审计 A7）。
 *
 * 老做法是按 `$N = 0x...` 的出现顺序对齐地址，但失败的命令只打一行
 * "Cannot access memory at address ..."、不产生 `$N`，于是中间有一个地址读失败，
 * 后面所有值就整体前移、张冠李戴，报告里还标着 ok=true。
 * 现在每个地址前面先 echo 一个 ===DSH:<address>=== 标记，值只在对应标记段内查找。
 */
export function parseMarkedWords(output: string): { pc: string; values: Map<string, string> } {
  const values = new Map<string, string>();
  let pc = "";
  const marks: { tag: string; start: number; end: number }[] = [];
  for (const match of output.matchAll(/===DSH:([A-Za-z0-9_.]+)===/gu)) {
    const tag = match[1];
    if (tag === undefined) continue;
    const start = match.index ?? 0;
    marks.push({ tag, start, end: start + match[0].length });
  }
  for (let index = 0; index < marks.length; index += 1) {
    const mark = marks[index] as { tag: string; start: number; end: number };
    const next = marks[index + 1];
    const segment = output.slice(mark.end, next === undefined ? output.length : next.start);
    const printed = /\$\d+\s*=\s*(0x[0-9a-fA-F]+)/u.exec(segment);
    const value = printed === null ? "" : (printed[1] as string).toLowerCase();
    if (mark.tag === "PC") {
      if (pc === "" && value !== "") pc = value;
      continue;
    }
    if (value !== "" && !values.has(mark.tag)) values.set(mark.tag, value);
  }
  return { pc, values };
}

/**
 * 从 openocd 启动日志里解析各服务的监听端口。
 *
 * openocd 0.12 会打印三行独立的 "Listening on port N for <svc> connections"（tcl / telnet / gdb）。
 * B3 的读寄存器快路径仅使用 tcl：通过该通道的 RPC 口执行 halt → mdw → resume，一次连接耗时几毫秒。
 * 解析失败时为 0，调用方回退到 gdb（较慢但可用），不影响整个工具。
 */
export function parseListeningPorts(text: string): { gdb: number; tcl: number; telnet: number } {
  const ports = { gdb: 0, tcl: 0, telnet: 0 };
  for (const match of text.matchAll(/listening on port (\d+) for ([a-z]+) connections/giu)) {
    const port = Number(match[1]);
    const service = (match[2] ?? "").toLowerCase();
    if (!Number.isFinite(port) || port <= 0) continue;
    if (service === "gdb") ports.gdb = ports.gdb === 0 ? port : ports.gdb;
    else if (service === "tcl") ports.tcl = ports.tcl === 0 ? port : ports.tcl;
    else if (service === "telnet") ports.telnet = ports.telnet === 0 ? port : ports.telnet;
  }
  return ports;
}

function emptyReport(errors: string[], message: string): SessionReport {
  return {
    ok: false, active: false, sessionId: "", port: 0, tclPort: 0, projectDir: "", configFile: "", elfPath: "",
    startedAt: 0, idleTtlMs: DEFAULT_IDLE_TTL_MS, hardTtlMs: DEFAULT_HARD_TTL_MS, remainingMs: 0,
    breakpoints: quotaOf(0, F1_BREAKPOINT_BUDGET.code),
    watchpoints: quotaOf(0, F1_BREAKPOINT_BUDGET.data),
    owner: "",
    errors, message,
  };
}

export class DebugSessionManager {
  private subprocess: SubprocessService | null = null;
  private binDirs: string[] = [];
  /** 会话存活探测（默认连 openocd 的 Tcl 端口；单测用假进程替代）。 */
  private aliveProbe: (port: number) => Promise<boolean> = (port) => isPortBusy(port, 500);
  private current: InternalSession | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  /** 断点与观察点的命中历史：跨 eval 保留，关会话时清空。 */
  private readonly hits = new HitHistory();
  /** 最近几次 eval 的命令与输出尾部：面板展示原始 gdb 输出用，关会话时清空。 */
  private readonly traces: EvalTrace[] = [];
  private readonly now: () => number;

  constructor(options: { now?: () => number } = {}) {
    this.now = options.now ?? ((): number => Date.now());
  }

  /**
   * @param aliveProbe 起会话后探测「openocd 还活着吗」（默认连 Tcl 端口；单测注入假探针）。
   *   真机踩过：探针 HID 掉线时 openocd 打完 Listening 就退出，而 status() 只看内存里的会话对象。
   */
  configure(subprocess: SubprocessService, binDirs: string[] = [], aliveProbe?: (port: number) => Promise<boolean>): void {
    this.subprocess = subprocess;
    this.binDirs = binDirs;
    if (aliveProbe !== undefined) this.aliveProbe = aliveProbe;
  }

  /** 单测注入用：替换「会话还活着吗」的探测（见 configure 的 aliveProbe）。 */
  setAliveProbe(probe: (port: number) => Promise<boolean>): void {
    this.aliveProbe = probe;
  }

  /** 本次会话的命中历史，最新在后。 */
  hitHistory(): BreakpointHit[] {
    return this.hits.list();
  }

  /** 最近几次 eval 的命令与输出，最新在后。 */
  recentTraces(limit = 5): EvalTrace[] {
    const count = Math.max(1, Math.min(Math.floor(limit), TRACE_LIMIT));
    return this.traces.slice(-count);
  }

  /** 记一条 eval 轨迹：输出只留尾部，避免面板被长 log 拖住。 */
  private rememberTrace(command: string, ok: boolean, output: string): void {
    const text = output.length > TRACE_TEXT_LIMIT ? output.slice(output.length - TRACE_TEXT_LIMIT) : output;
    this.traces.push({ at: this.now(), command: command, ok: ok, output: text });
    while (this.traces.length > TRACE_LIMIT) this.traces.shift();
  }

  isActive(): boolean {
    return this.current !== null;
  }

  /**
   * 续租：把空闲计时器归零，总时长上限不动。
   *
   * 调用方有两处：regs 快路径每读一次都算"用过"；面板「续期」按钮重置空闲计时
   * （盯日志十几分钟不该因为没敲命令被关掉，但也不能让轮询无限延长一次调试）。
   * 返回是否真的有会话被续租。
   */
  touch(): boolean {
    const session = this.current;
    if (session === null) return false;
    session.lastUsedAt = this.now();
    return true;
  }

  status(): SessionReport {
    const session = this.current;
    if (session === null) return emptyReport([], "没有调试会话（探针空闲）");
    return {
      ok: true, active: true, sessionId: session.id, port: session.port, tclPort: session.tclPort,
      projectDir: session.projectDir,
      configFile: session.configFile,
      elfPath: session.elfPath, startedAt: session.startedAt, idleTtlMs: session.idleTtlMs,
      hardTtlMs: session.hardTtlMs, remainingMs: this.remainingMs(session),
      breakpoints: session.breakpoints, watchpoints: session.watchpoints, owner: session.owner,
      backend: session.backend, backendNote: session.backendNote, errors: [],
      message: "调试会话进行中（" + session.backend + "，端口 " + String(session.port) + "，剩余 " + String(Math.ceil(this.remainingMs(session) / 1000)) + " s）",
    };
  }

  /**
   * 异步停止通知：continue/next 的 eval 最多等 3 s，之后命中的断点属于异步事件。
   * 面板轮询 /debug 时用 stop.seq 判断有没有新的停止，再取 file/line 切到执行行。
   */
  stopState(): MiStopState {
    const session = this.current;
    if (session === null || session.mi === null || !session.mi.alive) {
      return { seq: 0, running: false, stop: null };
    }
    return session.mi.stopSnapshot();
  }

  private remainingMs(session: InternalSession): number {
    const idleDeadline = session.lastUsedAt + session.idleTtlMs;
    const hardDeadline = session.startedAt + session.hardTtlMs;
    return Math.max(0, Math.min(idleDeadline, hardDeadline) - this.now());
  }

  /** 单测用：丢掉内存里的会话记录（不关进程、不碰探针）。 */
  resetForTest(): void {
    this.current = null;
    this.stopSweeper();
    this.hits.clear();
    this.traces.length = 0;
  }

  /** 扫一次租约：过期的会话立刻关。定时器与单测共用这一条路径。 */
  async sweepExpired(): Promise<boolean> {
    const session = this.current;
    if (session === null) return false;
    if (this.remainingMs(session) > 0) return false;
    await this.stop("租约到期（空闲 " + String(Math.round(session.idleTtlMs / 1000)) + " s 或总时长上限）");
    return true;
  }

  private ensureSweeper(): void {
    if (this.timer !== null) return;
    this.timer = setInterval(() => {
      void this.sweepExpired();
    }, SWEEP_MS);
    // 不要因为一个定时器把宿主进程吊住（Node 的 Timeout 有 unref）。
    (this.timer as { unref?: () => void }).unref?.();
  }

  private stopSweeper(): void {
    if (this.timer === null) return;
    clearInterval(this.timer);
    this.timer = null;
  }

  async start(request: SessionStartRequest): Promise<SessionReport> {
    const subprocess = this.subprocess;
    if (subprocess === null) return emptyReport(["插件还没拿到 subprocess 服务"], "没开会话：插件未就绪");
    // B4：断点预算先算（纯计算 + 读 .ioc/chips.json），超限就直接不占探针——
    // 也别把已有会话关掉：这次申请本来就不会开起来。
    const budgetInfo = resolveBreakpointBudget(request.projectDir);
    const collected = collectBreakpointRequests({
      ...(request.breakpoints === undefined ? {} : { breakpoints: request.breakpoints }),
    });
    const plan = planBreakpoints(collected.requested, budgetInfo.budget);
    if (!plan.ok) {
      const blocked = emptyReport(
        ["断点超预算：" + plan.detail, budgetInfo.note, plan.suggestion],
        "没开会话：断点超预算（硬件断点 " + String(plan.used.code) + "/" + String(plan.budget.code)
          + "，观察点 " + String(plan.used.data) + "/" + String(plan.budget.data) + "）",
      );
      return {
        ...blocked,
        breakpoints: quotaOf(plan.used.code, plan.budget.code),
        watchpoints: quotaOf(plan.used.data, plan.budget.data),
      };
    }
    if (this.current !== null) {
      await this.stop("新的会话申请覆盖了旧会话");
    }

    const projectDir = request.projectDir;
    const config: SearchConfig = resolveSearchConfig(process.env, request.binDirs === undefined ? {} : { binDirs: request.binDirs });

    // 符号表在这里解析：调用方（工具层、e2e、以后可能的 CLI）都不用自己找 .elf。
    const elfPath = request.elfPath !== undefined && request.elfPath !== ""
      ? request.elfPath
      : (resolveElfPath(projectDir, {}) ?? "");
    const port = request.port ?? (await pickPort(3333));

    // probe-rs 主路径：本轮只对 CMSIS-DAP/DAPLink 自动启用；显式 probe-rs 不做探针种类限制。
    // 内部默认 OpenOCD：probe-session/Tcl、RTT 等老路径直接调 start；
    // 面板、工具与命令等用户入口显式传 auto 才启用 probe-rs 优先。
    const requestedBackend = request.backend ?? "openocd";
    let backendNote = "";
    if (requestedBackend !== "openocd") {
      const liveForBackend = await liveProbeChoice(subprocess, undefined, projectDir);
      if (liveForBackend.selectionError !== "") {
        return emptyReport([liveForBackend.selectionError], "没开会话：" + liveForBackend.selectionError);
      }
      const preflight = await probeRsPreflight(projectDir, probeSelectorFor(liveForBackend.selectedProbe));
      const selectedKind = liveForBackend.selectedProbe?.kind ?? "";
      const selectedDap = selectedKind === "cmsis-dap" || selectedKind === "daplink";
      if (preflight.ok && (requestedBackend === "probe-rs" || (preflight.dapLink && (liveForBackend.swdProbes.length === 0 || selectedDap)))) {
        const started = await this.startProbeRs(
          request, preflight, projectDir, elfPath, port, config.binDirs,
          quotaOf(plan.used.code, plan.budget.code), quotaOf(plan.used.data, plan.budget.data),
          requestedBackend === "auto" ? "自动选择：probe-rs（CMSIS-DAP/DAPLink）" : "用户指定 probe-rs",
        );
        if (started.ok || requestedBackend === "probe-rs") return started;
        backendNote = "probe-rs 启动失败（" + started.message + "），改用 OpenOCD";
      } else if (requestedBackend === "probe-rs") {
        return emptyReport([preflight.reason], "没开会话：" + preflight.reason);
      } else {
        backendNote = "probe-rs 未入选（" + (preflight.ok ? "探针不是 CMSIS-DAP/DAPLink" : preflight.reason) + "），改用 OpenOCD";
      }
    }

    const openOcd = await resolveToolIn(subprocess, ["openocd"], config.binDirs);
    if (openOcd === null) return emptyReport([backendNote, "找不到 openocd（先跑 stm32_doctor）"].filter((item) => item !== ""), "没开会话：找不到 openocd");

    const argv: string[] = [openOcd];
    const projectConfig = findProjectConfig(projectDir, request.configFile);
    if (projectConfig !== null) {
      const live = await liveProbeChoice(subprocess, undefined, projectDir);
      if (live.selectionError !== "") return emptyReport([live.selectionError], "没开会话：" + live.selectionError);
      const interfaceConfig = live.swdProbes.length > 0 ? live.cfg : "";
      const prepared = interfaceConfig === ""
        ? { path: projectConfig, note: "", interfaceConfig: "" }
        : prepareProjectOpenOcdConfig(projectDir, projectConfig, interfaceConfig, live.adapterSerial);
      if (prepared.note !== "") backendNote = [backendNote, prepared.note].filter((item) => item !== "").join("；");
      argv.push("-f", toOpenOcdPath(prepared.path));
    } else {
      // 按 .ioc 的 Mcu.Family 选 target（与 stm32_flash / stm32_debug_run 同一套规则）。
      const family = readProjectFamily(projectDir);
      const choice = chooseOpenocdTarget(family);
      if (choice.error !== "") {
        return emptyReport(
          [choice.error],
          "没开会话：" + (family === null ? "认不出芯片族" : "本机 openocd 没有 " + family.id + " 的 target 脚本"),
        );
      }
      const live = await liveProbeChoice(subprocess, undefined, projectDir);
      if (live.selectionError !== "") return emptyReport([live.selectionError], "没开会话：" + live.selectionError);
      const interfaceConfig = live.swdProbes.length > 0 ? live.cfg : "interface/cmsis-dap.cfg";
      argv.push("-f", interfaceConfig, ...openocdTransportArgs(interfaceConfig), ...adapterSerialArgs(live.adapterSerial), "-f", choice.targetConfig);
    }
    if (request.adapterSpeed !== undefined) argv.push("-c", "adapter speed " + String(request.adapterSpeed));
    argv.push("-c", "gdb_port " + String(port));

    const handle = subprocess.spawn({
      argv,
      cwd: projectDir,
      stdio: { stdin: "ignore", stdout: { maxBytes: 512 * 1024 }, stderr: { maxBytes: 512 * 1024 } },
      graceMs: 2000,
    });
    const session: InternalSession = {
      id: "dbg-" + String(Date.now()) + "-" + Math.random().toString(16).slice(2, 8),
      projectDir,
      elfPath,
      port,
      backend: "openocd",
      chip: "",
      backendNote,
      tclPort: 0,
      configFile: projectConfig ?? "",
      handle,
      startedAt: this.now(),
      lastUsedAt: this.now(),
      idleTtlMs: request.idleTtlMs ?? DEFAULT_IDLE_TTL_MS,
      hardTtlMs: request.hardTtlMs ?? DEFAULT_HARD_TTL_MS,
      logText: "",
      binDirs: config.binDirs,
      owner: request.owner ?? "",
      breakpoints: quotaOf(plan.used.code, plan.budget.code),
      watchpoints: quotaOf(plan.used.data, plan.budget.data),
      mi: null,
    };

    const listening = await waitForListening(handle, 15_000, (text) => {
      session.logText += text + "\n";
      request.onProgress?.(text);
    });
    if (!listening.ok) {
      handle.terminate();
      await handle.waitForExit().catch(() => undefined);
      const tail = listening.text.split(/\r\n|\r|\n/u).slice(-12).join("\n");
      return emptyReport(
        [/Error connecting DP|no device found|CMSIS-DAP/iu.test(listening.text) ? "openocd 连不上探针/芯片（见日志）" : "openocd 没有在 15 s 内监听 " + String(port), tail],
        "没开会话：openocd 起不来",
      );
    }

    // tcl 那行常排在 gdb 那行之后：等一小会儿把整个 collected 缓冲从头读一遍再解析
    // （readFrom(0) 对收集式缓冲是随机读，不影响 waitForListening 已经消费掉的偏移）。
    await sleep(TCL_PORT_SETTLE_MS);
    const fullText = [
      listening.text,
      handle.collected.stdout?.readFrom(0).text ?? "",
      handle.collected.stderr?.readFrom(0).text ?? "",
    ].join("\n");
    session.tclPort = parseListeningPorts(fullText).tcl;

    this.current = session;
    this.ensureSweeper();

    // 真机踩过：openocd 打完 "Listening on port …" 之后仍可能因为探针 HID 错误当场退出
    // （hid_write/WaitForSingleObject 0x3E5 + CMSIS-DAP CMD_INFO failed）。status() 只看内存里的
    // 会话对象，于是后续每个工具都报「会话进行中」，实际全程失败。此处连接一次 Tcl 口确认该会话仍在运行
    // （探针可注入，单测用假进程替代）。
    if (session.tclPort > 0) {
      let alive = await this.aliveProbe(session.tclPort);
      if (!alive) {
        await sleep(300);
        alive = await this.aliveProbe(session.tclPort);
      }
      if (!alive) {
        const tail = [session.logText, handle.collected.stderr?.readFrom(0).text ?? ""]
          .join("\n").split(/\r\n|\r|\n/u).filter((line) => line.trim() !== "").slice(-10).join("\n");
        this.current = null;
        this.stopSweeper();
        handle.terminate();
        await handle.waitForExit().catch(() => undefined);
        return emptyReport(
          ["会话的 openocd 起来后立刻没了：Tcl 端口 " + String(session.tclPort) + " 连不上（探针可能掉线，插拔探针后重试）", tail],
          "没开会话：openocd 起来后立刻退出",
        );
      }
    }

    if (request.reset !== undefined && request.reset !== "none") {
      const resetResult = await this.eval({ commands: ["monitor reset " + request.reset], keepHalted: true, timeoutMs: 20_000 });
      if (!resetResult.ok) {
        await this.stop("起会话时复位失败");
        return emptyReport(["复位失败：" + resetResult.output.split(/\r?\n/u).slice(-5).join(" ")], "没开会话：复位失败");
      }
    }

    const ready = this.status();
    if (collected.requested.length === 0) return ready;
    // B4：把登记集合、预算来源、以及"断点不在 gdb 进程之间保留"这件事说清楚。
    return {
      ...ready,
      message: ready.message + "\n· 断点预算已校验：登记 " + String(plan.used.code) + "/" + String(plan.budget.code)
        + " 个硬件断点、观察点 " + String(plan.used.data) + "/" + String(plan.budget.data) + "（" + budgetInfo.note
        + "）；会话不跨 gdb 进程保存断点，实际停靠用 stm32_debug_eval 的 break <loc>",
    };
  }


  /** probe-rs gdb server：标准 GDB remote，后续 MI/断点/变量全部复用现有层。 */
  private async startProbeRs(
    request: SessionStartRequest,
    preflight: ProbeRsPreflight,
    projectDir: string,
    elfPath: string,
    port: number,
    binDirs: string[],
    breakpoints: BreakpointQuota,
    watchpoints: BreakpointQuota,
    backendNote: string,
  ): Promise<SessionReport> {
    const subprocess = this.subprocess;
    if (subprocess === null) return emptyReport(["插件还没拿到 subprocess 服务"], "没开会话：插件未就绪");
    const binary = resolveProbeRsBinary();
    // UI 默认不传 reset；probe-rs 要断 main 必须复位停住，否则目标可能已经跑过 main。
  const argv = buildProbeRsGdbArgs({
    binary, chip: preflight.chip, port, elfPath,
    ...(request.reset === undefined ? {} : { reset: request.reset }),
    ...(request.adapterSpeed === undefined ? {} : { adapterSpeed: request.adapterSpeed }),
    ...(preflight.probeSelector === "" ? {} : { probeSelector: preflight.probeSelector }),
  });
    const handle = subprocess.spawn({
      argv,
      cwd: projectDir,
      stdio: { stdin: "ignore", stdout: { maxBytes: 256 * 1024 }, stderr: { maxBytes: 256 * 1024 } },
      graceMs: 2000,
    });
    const session: InternalSession = {
      id: "dbg-" + String(Date.now()) + "-" + Math.random().toString(16).slice(2, 8),
      projectDir, elfPath, port, backend: "probe-rs", chip: preflight.chip, backendNote,
      tclPort: 0, configFile: "", handle,
      startedAt: this.now(), lastUsedAt: this.now(),
      idleTtlMs: request.idleTtlMs ?? DEFAULT_IDLE_TTL_MS,
      hardTtlMs: request.hardTtlMs ?? DEFAULT_HARD_TTL_MS,
      logText: "", binDirs, owner: request.owner ?? "",
      breakpoints, watchpoints, mi: null,
    };
    const listening = await waitForProbeRsGdb(handle, 15_000, (text) => {
      session.logText += text + "\n";
      request.onProgress?.(text);
    });
    if (!listening.ok) {
      handle.terminate();
      await handle.waitForExit().catch(() => undefined);
      const tail = listening.text.split(/\r\n|\r|\n/u).slice(-12).join("\n");
      return emptyReport(
        ["probe-rs gdb server 没有在 15 s 内监听 " + String(port), tail],
        "没开会话：probe-rs 起不来",
      );
    }
    this.current = session;
    this.ensureSweeper();
    const ready = this.status();
    return {
      ...ready,
      message: ready.message + "；后端 probe-rs（" + preflight.chip + (backendNote === "" ? "" : "，" + backendNote) + "）",
    };
  }

  /**
   * probe-rs 的 gdb server 不打印 openocd 的 Listening 行，改为轮询 TCP 端口。
   * 连一下就断开会让 probe-rs 记一条客户端连接，但不影响后续 gdb 连接。
   */
  /** 恢复目标：OpenOCD 走 monitor resume，probe-rs 走标准 -exec-continue。 */
  private async resumeMi(session: InternalSession, mi: MiSession, timeoutMs: number): Promise<void> {
    if (session.backend === "probe-rs") await mi.continueTarget(timeoutMs);
    else await mi.console("monitor resume", timeoutMs);
  }

  /**
   * 取这次会话该用的 gdb：会话起的目录优先，其次工具层配置，最后环境变量。
   * eval 与 watch（采样/观察点）共用——换一台机器时不会出现"openocd 找得到、gdb 找不到"的错位。
   */
  private async resolveGdb(session: InternalSession): Promise<string | null> {
    const subprocess = this.subprocess;
    if (subprocess === null) return null;
    const envConfig: SearchConfig = resolveSearchConfig(process.env, {});
    const searchDirs: string[][] = [session.binDirs, this.binDirs, envConfig.binDirs];
    for (const dirs of searchDirs) {
      if (dirs.length === 0) continue;
      const gdb = await resolveToolIn(subprocess, ["gdb-multiarch", "arm-none-eabi-gdb"], dirs);
      if (gdb !== null) return gdb;
    }
    return null;
  }

  async eval(request: EvalRequest): Promise<EvalReport> {
    const session = this.current;
    const startedAt = this.now();
    if (session === null) {
      return {
        ok: false, output: "", command: "", durationMs: 0, remainingMs: 0,
        errors: ["没有调试会话（先 stm32_debug_session；短任务用 stm32_debug_run 更省事）"],
        message: "没执行：没有会话",
      };
    }
    const subprocess = this.subprocess;
    if (subprocess === null) {
      return { ok: false, output: "", command: "", durationMs: 0, remainingMs: this.remainingMs(session), errors: ["插件还没拿到 subprocess 服务"], message: "没执行：插件未就绪" };
    }
    // 用"起会话时那份"工具链目录：只读环境变量的话，调用方传了 binDirs 也会出现
    // "openocd 起来了、eval 却说缺 gdb"的错位（也便于离线单测给假目录）。
    const gdb = await this.resolveGdb(session);
    if (gdb === null) {
      return { ok: false, output: "", command: "", durationMs: 0, remainingMs: this.remainingMs(session), errors: ["找不到 gdb"], message: "没执行：缺 gdb" };
    }

    const commands: string[] = [];
    if (request.expression !== undefined && request.expression.trim() !== "") commands.push("print " + request.expression.trim());
    for (const command of request.commands ?? []) if (command.trim() !== "") commands.push(command.trim());
    if (commands.length === 0) {
      return { ok: false, output: "", command: "", durationMs: 0, remainingMs: this.remainingMs(session), errors: ["没有命令"], message: "没执行：commands/expression 都是空的" };
    }
    // B4：eval 里的 break/watch 也占硬件比较器（一次 gdb 会话里超了，gdb 只会报
    // Cannot insert breakpoint），所以同样先对预算。
    const evalBreakpoints = collectBreakpointRequests({ preCommands: commands });
    if (evalBreakpoints.requested.length > 0) {
      const evalBudget = resolveBreakpointBudget(session.projectDir);
      const evalPlan = planBreakpoints(evalBreakpoints.requested, evalBudget.budget);
      if (!evalPlan.ok) {
        return {
          ok: false, output: "", command: "", durationMs: 0, remainingMs: this.remainingMs(session),
          errors: ["断点超预算：" + evalPlan.detail, evalBudget.note, evalPlan.suggestion],
          message: "没执行：断点超预算（硬件断点 " + String(evalPlan.used.code) + "/" + String(evalPlan.budget.code)
            + "，观察点 " + String(evalPlan.used.data) + "/" + String(evalPlan.budget.data) + "）",
        };
      }
    }

    // P3：优先走常驻 MI 会话（断点/变量/栈跨调用保留，也不再每次重连）。
    // 连不上（比如 VS Code 正连着同一个 gdb server）就安静退回 -batch 老路径。
    const mi = await this.ensureMi(session, gdb, request.timeoutMs ?? 30_000);
    if (mi !== null) {
      const miStartedAt = this.now();
      const lines: string[] = [];
      const miErrors: string[] = [];
      let commandLine = "";
      try {
        for (const command of commands) {
          const normalized = command.trim();
          commandLine = (commandLine === "" ? "" : commandLine + " ;; ") + normalized;
          // 目标在跑时 gdb 不回命令（-exec-next、连 console 的 break 都会卡到超时），先打断。
          if (mi.targetRunning) {
            const interrupted = await mi.ensureHalted(request.timeoutMs ?? 30_000);
            if (interrupted) lines.push("（目标在跑，已用 -exec-interrupt 停下）");
          }
          /* F6 暂停：ensureHalted 已经处理完 -exec-interrupt + *stopped。
           * 把 interrupt 当普通 console 命令发给 gdb 会报 Unknown command。 */
          if (/^(?:interrupt|pause)$/iu.test(normalized)) {
            const info = mi.stopSnapshot().stop;
            lines.push(normalized + "：已停下 —— " + (info === null
              ? "目标处于停止状态"
              : (info.func !== "" ? info.func + " " : "") + (info.file !== "" ? info.file + (info.line > 0 ? ":" + String(info.line) : "") : "位置未知")
                + (info.addr !== "" ? " @" + info.addr : "") + (info.reason !== "" ? " (" + info.reason + ")" : "")));
            continue;
          }
          // continue / next / step / si / ni：MI 的 -exec-* 在 ^running 就返回，真正"停在哪"要等 *stopped。
          const isContinue = /^(?:c|cont|continue)$/u.test(normalized);
          const stepCommand = steppingCommandFor(normalized);
          if (isContinue || stepCommand !== null) {
            const timeout = request.timeoutMs ?? 30_000;
            const sentRecord: MiRecord = isContinue
              ? await mi.continueTarget(timeout)
              : (await mi.send(stepCommand as string, timeout)).record;
            if (sentRecord.class !== "running") {
              lines.push(normalized + "：没有跑起来（" + String(sentRecord.data["msg"] ?? sentRecord.class) + "）");
              continue;
            }
            const waitMs = Math.min(timeout, MI_STOP_WAIT_MS);
            try {
              const stopped = await mi.waitStopped(waitMs);
              const keepHint = request.keepHalted === true ? "" : "（本次 eval 结束会按默认再 resume；要停在那里用 keepHalted=true）";
              lines.push(normalized + "：已停下 —— " + formatStopLocation(stopped) + keepHint);
            } catch {
              lines.push(normalized + "：目标已继续运行（" + String(waitMs) + " ms 内未命中断点）；下条命令会先 -exec-interrupt 使目标停止");
            }
            continue;
          }
          const result = await mi.console(normalized, request.timeoutMs ?? 30_000);
          const text = result.text.trimEnd();
          if (text !== "") lines.push(text);
          if (result.record.class === "error") {
            miErrors.push("命令失败：" + normalized + "：" + String(result.record.data["msg"] ?? ""));
          }
        }
        if (request.keepHalted !== true) {
          if (session.backend === "probe-rs") await mi.continueTarget(request.timeoutMs ?? 30_000);
          else await mi.console("monitor resume", request.timeoutMs ?? 30_000);
        }
      } catch (error) {
        miErrors.push("MI 会话出错：" + (error instanceof Error ? error.message : String(error)));
      }
      session.lastUsedAt = this.now();
      const miStillActive = this.current === session;
      if (!miStillActive) miErrors.push("会话在本次 eval 期间已关闭");
      const miOutput = lines.join("\n").trim();
      this.hits.record(miOutput, this.now());
      this.rememberTrace(commandLine, miErrors.length === 0, miOutput);
      return {
        ok: miErrors.length === 0,
        output: miOutput,
        command: "gdb --interpreter=mi2（常驻）: " + commandLine,
        durationMs: this.now() - miStartedAt,
        remainingMs: miStillActive ? this.remainingMs(session) : 0,
        errors: miErrors,
        message: miErrors.length === 0
          ? "执行完成（MI 常驻，" + String(this.now() - miStartedAt) + " ms）"
          : "执行有问题：" + (miErrors[0] as string),
      };
    }

    const argv: string[] = [gdb, "-q", "-batch", "-nx", "-ex", "set confirm off", "-ex", "set pagination off", "-ex", "set mem inaccessible-by-default off"];
    if (session.elfPath !== "" && existsSync(session.elfPath)) argv.push("-ex", "file " + toOpenOcdPath(session.elfPath));
    argv.push("-ex", "target extended-remote 127.0.0.1:" + String(session.port));
    if (session.backend === "probe-rs") argv.push("-ex", "interrupt");
    else argv.push("-ex", "monitor halt");
    for (const command of commands) argv.push("-ex", command);
    if (request.keepHalted !== true && session.backend !== "probe-rs") argv.push("-ex", "monitor resume");
    argv.push("-ex", "detach");

    const outcome = await runCapture(subprocess, {
      argv,
      cwd: session.projectDir,
      timeoutMs: request.timeoutMs ?? 30_000,
      ...(request.signal === undefined ? {} : { signal: request.signal }),
      awaitQuiescence: true,
    });
    session.lastUsedAt = this.now();
    const output = (outcome.stdout + "\n" + outcome.stderr).trim();
    this.hits.record(output, this.now());
    this.rememberTrace(commands.join(" ;; "), outcome.exitCode === 0 && !outcome.timedOut, output);
    const errors: string[] = [];
    if (outcome.spawnError !== null) errors.push("gdb 启动失败：" + outcome.spawnError);
    if (outcome.timedOut) errors.push("gdb 超时（" + String(request.timeoutMs ?? 30_000) + " ms）");
    if (outcome.exitCode !== 0) errors.push("gdb 退出码 " + String(outcome.exitCode));
    // 会话在 eval 期间可能被 turn/end 关掉。
    const stillActive = this.current === session;
    if (!stillActive) errors.push("会话在本次 eval 期间已关闭");
    return {
      ok: errors.length === 0,
      output,
      command: argv.map((item) => (item.includes(" ") ? '"' + item + '"' : item)).join(" "),
      durationMs: this.now() - startedAt,
      remainingMs: stillActive ? this.remainingMs(session) : 0,
      errors,
      message: errors.length === 0 ? "执行完成（" + String(this.now() - startedAt) + " ms）" : "执行有问题：" + (errors[0] as string),
    };
  }

  /**
   * P3：按需起一个常驻 gdb MI 会话（连的是本会话 openocd 的 gdb server）。
   * 失败返回 null —— 调用方退回每次 gdb -batch 的老路径，本次 eval 照样能用。
   */
  private async ensureMi(session: InternalSession, gdb: string, timeoutMs: number): Promise<MiSession | null> {
    if (session.mi !== null && session.mi.alive) return session.mi;
    session.mi = null;
    try {
      const mi = await MiSession.start({
        gdb,
        port: session.port,
        ...(session.elfPath === "" ? {} : { elfPath: session.elfPath }),
        cwd: session.projectDir,
        timeoutMs: Math.max(3000, Math.min(timeoutMs, 30_000)),
        monitorHalt: session.backend !== "probe-rs",
      });
      session.mi = mi;
      // 新 MI 进程里没有任何观察点：登记表里那些编号指向的旧进程已经没了，
      // 留着编号会让人以为还在拦（delete N 也删不掉别的东西），标成失效更诚实。
      markWatchpointsStale(watchState, "gdb MI 会话重建，观察点已随旧进程丢失：重新 action=add");
      return mi;
    } catch {
      return null;
    }
  }

  /**
   * 借用正在运行的调试会话（该会话已占用 openocd + CMSIS-DAP）读取 32 位字。
   *
   * 为什么要借：再起一个 openocd 会抢同一块探针，实测报
   * "CMSIS-DAP transfer count mismatch: expected 3, got 2"。所以有会话时一律走 gdb 表达式
   * （print/x $pc + 每地址 print/x *(unsigned int *)0x...），halt 之后 resume，芯片照原样继续跑。
   */
  async readWords(request: SessionWordsRequest): Promise<SessionWordsReport> {
    const startedAt = this.now();
    const session = this.current;
    if (session === null) {
      return {
        ok: false, sessionId: "", port: 0, projectDir: "", command: "", pc: "", samples: [],
        durationMs: 0, output: "",
        errors: ["没有调试会话（先 stm32_debug_session，或短任务用 stm32_debug_run）"],
        message: "没读：没有调试会话",
      };
    }
    const addresses: string[] = [];
    const bad: string[] = [];
    for (const raw of request.addresses) {
      const normalized = normalizeHexAddress(raw);
      if (normalized === null) bad.push(raw);
      else addresses.push(normalized);
    }
    if (addresses.length === 0) {
      return {
        ok: false, sessionId: session.id, port: session.port, projectDir: session.projectDir,
        command: "", pc: "", samples: [], durationMs: this.now() - startedAt, output: "",
        errors: ["没有可读的地址" + (bad.length === 0 ? "" : "（解析不了：" + bad.join("、") + "）")],
        message: "没读：地址不合法",
      };
    }
    const commands = ["echo ===DSH:PC===", "print/x $pc"];
    for (const address of addresses) {
      commands.push("echo ===DSH:" + address + "===");
      commands.push("print/x *(unsigned int *)" + address);
    }
    const evaluated = await this.eval({
      commands,
      ...(request.timeoutMs === undefined ? {} : { timeoutMs: request.timeoutMs }),
      ...(request.signal === undefined ? {} : { signal: request.signal }),
    });
    const marked = parseMarkedWords(evaluated.output);
    const values = new Map<string, string>(marked.values);
    let pc = marked.pc;
    if (marked.pc === "" && marked.values.size === 0) {
      // 极老的 gdb 可能不认 echo：退回按顺序对齐（老行为，可能错位），至少不让工具整体失败。
      const printed = parseGdbPrintedHex(evaluated.output);
      pc = printed[0] ?? "";
      addresses.forEach((address, index) => {
        const value = printed[index + 1];
        if (value !== undefined) values.set(address, value);
      });
    }
    const samples: SessionWordSample[] = addresses.map((address) => {
      const value = values.get(address);
      return value === undefined || value === "" ? { address, value: "", ok: false } : { address, value, ok: true };
    });
    const missing = samples.filter((sample) => !sample.ok).length;
    const errors = [...evaluated.errors];
    for (const raw of bad) errors.push("地址解析不了：" + raw);
    if (missing > 0) errors.push("有 " + String(missing) + " 个地址没读到值（地址没映射或没对齐）");
    if (pc === "") errors.push("没读到 pc");
    const ok = evaluated.ok && missing === 0 && pc !== "";
    return {
      ok,
      sessionId: session.id,
      port: session.port,
      projectDir: session.projectDir,
      command: evaluated.command,
      pc,
      samples,
      durationMs: this.now() - startedAt,
      output: evaluated.output,
      errors,
      message: ok
        ? "从调试会话（端口 " + String(session.port) + "）读了 " + String(samples.length) + " 个值"
        : "读失败：" + (errors[0] ?? "未知原因"),
    };
  }

  /**
   * P3：一次值采样（stm32_watch action=sample）。
   *
   * 语义：目标在跑就先 -exec-interrupt 停住（读变量必须在停止态），逐项 mi.evaluate，
   * 再按原状态放回去；原本就停着的不会被偷偷 resume。
   * MI 起不来（VS Code 正连着同一个 gdb server）时退回一次性 gdb -batch + 标记解析。
   */
  async sampleWatches(request: WatchSampleRequest = {}): Promise<WatchSampleReport> {
    const startedAt = this.now();
    const session = this.current;
    const timeout = request.timeoutMs ?? 20_000;
    const entries = sampledWatches(watchState);
    const fail = (errors: string[], message: string): WatchSampleReport => ({
      ok: false, halted: false, resumed: false, samples: [], durationMs: this.now() - startedAt, errors, message,
    });
    if (session === null) return fail(["没有调试会话（先 stm32_debug_session；短任务用 stm32_debug_run）"], "没采样：没有调试会话");
    if (entries.length === 0) return fail(["还没有值监视项：先 action=add 登记表达式"], "没采样：没有登记值监视项");
    const gdb = await this.resolveGdb(session);
    if (gdb === null) return fail(["找不到 gdb"], "没采样：缺 gdb");

    const samples: WatchSample[] = [];
    const errors: string[] = [];
    let halted = false;
    let resumed = false;
    const mi = await this.ensureMi(session, gdb, timeout);
    /** MI 路径下才知道目标原本跑没跑：用来区分「采不动」和「本来就在停着」。 */
    let targetWasRunning = false;
    if (mi !== null) {
      try {
        const wasRunning = mi.targetRunning;
        targetWasRunning = wasRunning;
        if (wasRunning) halted = await mi.ensureHalted(timeout);
        for (const entry of entries) {
          const previous = entry.lastValue;
          let value = "";
          let error = "";
          try {
            value = (await mi.evaluate(entry.expression, timeout)).trim();
          } catch (caught) {
            error = caught instanceof Error ? caught.message : String(caught);
          }
          const now = this.now();
          recordWatchSample(entry, value, error, now);
          samples.push({
            id: entry.id, expression: entry.expression, kind: entry.kind,
            value, previous, delta: formatWatchDelta(previous, value), ok: error === "", error, lastAt: now,
          });
        }
        if (wasRunning && request.resume !== false) {
          await this.resumeMi(session, mi, timeout);
          resumed = true;
        }
      } catch (caught) {
        errors.push("采样出错：" + (caught instanceof Error ? caught.message : String(caught)));
      }
      session.lastUsedAt = this.now();
    } else {
      // MI 起不来时退回一次性 gdb：每项前面打标记，结构体/数组的多行输出也能对上号。
      const commands: string[] = [];
      for (const entry of entries) commands.push("echo ===DSH:W" + String(entry.id) + "===", "print " + entry.expression);
      const evaluated = await this.eval({
        commands,
        timeoutMs: timeout,
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      });
      errors.push(...evaluated.errors);
      const parsed = parseWatchMarkers(evaluated.output);
      const now = this.now();
      for (const entry of entries) {
        const hit = parsed.get(entry.id) ?? { value: "", error: "没拿到这条的输出" };
        const previous = entry.lastValue;
        recordWatchSample(entry, hit.value, hit.error, now);
        samples.push({
          id: entry.id, expression: entry.expression, kind: entry.kind,
          value: hit.value, previous, delta: formatWatchDelta(previous, hit.value), ok: hit.error === "", error: hit.error, lastAt: now,
        });
      }
    }
    const failed = samples.filter((sample) => !sample.ok);
    const ok = errors.length === 0 && failed.length === 0;
    const resumedNote = mi !== null ? formatWatchSampleNote(halted, resumed, targetWasRunning) : "";
    return {
      ok, halted, resumed, samples, durationMs: this.now() - startedAt, errors,
      message: ok
        ? "采样 " + String(samples.length) + " 项" + resumedNote
        : "采样有问题：" + String(failed.length) + " 项失败",
    };
  }

  /**
   * P3：装硬件观察点（stm32_watch action=add，kind=write/read/access）。
   *
   * 先做纯校验（表达式、重复、F1 的 4 个数据比较器预算），一个都不通过就不碰目标；
   * 真正装的时候目标必须停着（gdb 写比较器），装完按原状态放回去。
   */
  async addWatchpoints(request: { entries: WatchAddRequest[]; timeoutMs?: number }): Promise<WatchAddReport> {
    const startedAt = this.now();
    const session = this.current;
    const timeout = request.timeoutMs ?? 20_000;
    const budgetInfo = resolveBreakpointBudget(session === null ? "" : session.projectDir);
    const quota = (): { used: number; limit: number; remaining: number } => quotaOf(hardwareWatchpoints(watchState).length, budgetInfo.budget.data);
    const fail = (errors: string[], notes: string[] = []): WatchAddReport => ({
      ok: false, added: [], resumed: false, budget: quota(), durationMs: this.now() - startedAt, errors, notes,
      message: "没装观察点：" + (errors[0] ?? "未知原因"),
    });
    if (session === null) return fail(["没有调试会话（先 stm32_debug_session）"]);
    if (request.entries.length === 0) return fail(["没有表达式"]);
    const normalized: WatchAddRequest[] = [];
    for (const item of request.entries) {
      const expression = normalizeWatchExpression(item.expression);
      if (expression === null) return fail(["表达式不合法：" + JSON.stringify(item.expression)]);
      if (watchState.entries.some((entry) => entry.expression === expression && entry.kind === item.kind)) {
        return fail(["已经登记过：" + expression + "（" + WATCH_KIND_LABELS[item.kind] + "）"]);
      }
      normalized.push({ expression, kind: item.kind });
    }
    const used = hardwareWatchpoints(watchState).length;
    if (used + normalized.length > budgetInfo.budget.data) {
      return fail([
        "观察点超预算：要用 " + String(used + normalized.length) + " 个，芯片上限 " + String(budgetInfo.budget.data) + "（已用 " + String(used) + "）",
        budgetInfo.note,
        "先 remove 掉不用的观察点；F1 的观察点与硬件断点共用比较器",
      ]);
    }
    const gdb = await this.resolveGdb(session);
    if (gdb === null) return fail(["找不到 gdb"]);
    const mi = await this.ensureMi(session, gdb, timeout);
    if (mi === null) return fail(["常驻 MI 会话起不来（VS Code 可能正连着同一个 gdb server）：观察点必须装在 gdb 里"]);
    const added: WatchEntry[] = [];
    const notes: string[] = [];
    const errors: string[] = [];
    let resumed = false;
    try {
      const wasRunning = mi.targetRunning;
      if (wasRunning) await mi.ensureHalted(timeout);
      for (const item of normalized) {
        const command = item.kind === "write" ? "watch " : (item.kind === "read" ? "rwatch " : "awatch ");
        const result = await mi.console(command + item.expression, timeout);
        const text = result.text.trim();
        if (result.record.class === "error") {
          errors.push("装观察点失败：" + item.expression + "：" + String(result.record.data["msg"] ?? text));
          continue;
        }
        const number = parseWatchpointNumber(text);
        if (number === null) {
          const tail = text === "" ? "空" : text.split(/\r\n|\r|\n/u).slice(-3).join(" ");
          errors.push("没解析出观察点编号：" + item.expression + "（gdb 回：" + tail + "）");
          continue;
        }
        if (!isHardwareWatchpoint(text)) notes.push(item.expression + " 装成了软件观察点（硬件比较器不够，gdb 退化成单步，会拖慢目标）");
        const registered = registerWatch(watchState, item.expression, item.kind, this.now(), number);
        if (registered.entry === null) { errors.push(registered.error); continue; }
        added.push(registered.entry);
      }
      if (wasRunning) { await this.resumeMi(session, mi, timeout); resumed = true; }
      session.lastUsedAt = this.now();
    } catch (caught) {
      errors.push("装观察点出错：" + (caught instanceof Error ? caught.message : String(caught)));
    }
    session.watchpoints = quotaOf(hardwareWatchpoints(watchState).length, budgetInfo.budget.data);
    const ok = errors.length === 0;
    return {
      ok, added, resumed, budget: quota(), durationMs: this.now() - startedAt, errors, notes,
      message: ok
        ? "装了 " + String(added.length) + " 个观察点（硬件 " + String(quota().used) + "/" + String(quota().limit) + "）"
        : "装观察点有问题：" + (errors[0] as string),
    };
  }

  /** P3：删观察点（先删登记项，再让 gdb delete 对应编号；目标在跑就先停）。 */
  async removeWatchpoints(ids: readonly number[]): Promise<WatchRemoveReport> {
    const startedAt = this.now();
    const session = this.current;
    const budgetInfo = resolveBreakpointBudget(session === null ? "" : session.projectDir);
    const quota = (): { used: number; limit: number; remaining: number } => quotaOf(hardwareWatchpoints(watchState).length, budgetInfo.budget.data);
    const removed = removeWatchByIds(watchState, ids);
    if (removed.length === 0) {
      return { ok: false, removed: [], resumed: false, budget: quota(), durationMs: this.now() - startedAt, errors: ["没有匹配的 id"], message: "没删：没有匹配的 id" };
    }
    const errors: string[] = [];
    let resumed = false;
    const withNumber = removed.filter((entry) => entry.kind !== "value" && entry.gdbNumber > 0);
    if (withNumber.length > 0 && session !== null) {
      const gdb = await this.resolveGdb(session);
      const mi = gdb === null ? null : await this.ensureMi(session, gdb, 20_000);
      if (mi === null) {
        errors.push("旧 gdb 已经不在了（观察点随进程消失）：登记项已删，芯片侧不用再动");
      } else {
        try {
          const wasRunning = mi.targetRunning;
          if (wasRunning) await mi.ensureHalted(20_000);
          for (const entry of withNumber) {
            const result = await mi.console("delete " + String(entry.gdbNumber), 20_000);
            if (result.record.class === "error") {
              errors.push("删观察点失败：#" + String(entry.id) + "（gdb #" + String(entry.gdbNumber) + "）：" + String(result.record.data["msg"] ?? ""));
            }
          }
          if (wasRunning) { await this.resumeMi(session, mi, 20_000); resumed = true; }
          session.lastUsedAt = this.now();
        } catch (caught) {
          errors.push("删观察点出错：" + (caught instanceof Error ? caught.message : String(caught)));
        }
      }
    }
    if (session !== null) session.watchpoints = quotaOf(hardwareWatchpoints(watchState).length, budgetInfo.budget.data);
    const ok = errors.length === 0;
    return {
      ok, removed, resumed, budget: quota(), durationMs: this.now() - startedAt, errors,
      message: ok
        ? "删了 " + String(removed.length) + " 项（硬件观察点还剩 " + String(quota().used) + "/" + String(quota().limit) + "）"
        : "删了 " + String(removed.length) + " 项，但有 " + String(errors.length) + " 个问题：" + (errors[0] as string),
    };
  }

  /**
   * 关会话。options.requireOwner 给定时，只有 owner 对得上才关（审计 A9）。
   *
   * 原来 turn/end 一到就无条件关，多 agent 并行时会把别人正在用的探针收走；
   * 现在监听方带上自己的 agent id，不属于自己的会话就不动。owner 未知（空串）时按老行为处理。
   */
  async stop(reason: string, options: { requireOwner?: string; skipOwner?: string } = {}): Promise<{ ok: boolean; stopped: boolean; message: string }> {
    const session = this.current;
    if (session !== null && options.skipOwner !== undefined && session.owner === options.skipOwner) {
      return {
        ok: true,
        stopped: false,
        message: "未关闭：该会话由 " + options.skipOwner + " 持有（" + reason + "）",
      };
    }
    const required = options.requireOwner ?? "";
    if (session !== null && required !== "" && session.owner !== "" && session.owner !== required) {
      return {
        ok: true,
        stopped: false,
        message: "未关闭：该会话由另一个调用方启动（" + session.owner + "），不做变更（" + reason + "）",
      };
    }
    this.current = null;
    this.stopSweeper();
    this.hits.clear();
    this.traces.length = 0;
    // 观察点住在 gdb 进程里：会话一关就全没了，登记表必须跟着清，
    // 否则下次会话里 action=list 会报一堆已经不存在的观察点。
    resetWatchState();
    if (session === null) return { ok: true, stopped: false, message: "本来就没有会话（" + reason + "）" };
    // 先让 openocd 自行 shutdown：直接 kill 时该进程来不及向探针发送断开命令，
    // CMSIS-DAP 固件会被留在「半连接」状态，下一次 CMD_INFO 直接超时（实测踩过两次）。
    // P3：先关闭常驻 gdb（该进程占用 gdb server 端口），再让 openocd shutdown。
    if (session.mi !== null) {
      await session.mi.stop().catch(() => undefined);
      session.mi = null;
    }
    await requestOpenocdShutdown(session.tclPort, 800);
    await Promise.race([session.handle.waitForExit().catch(() => undefined), sleep(1200)]);
    session.handle.terminate();
    await Promise.race([session.handle.waitForExit().catch(() => undefined), sleep(3000)]);
    return { ok: true, stopped: true, message: "会话已关闭（" + reason + "），探针已释放" };
  }

  /**
   * 进程退出前的尽力清理（B3 第 4 条）：exit 事件里不能 await，只发终止信号。
   * 返回是否真的收掉了一个会话。
   */
  terminateSync(): boolean {
    const session = this.current;
    this.current = null;
    this.stopSweeper();
    if (session === null) return false;
    if (session.mi !== null) {
      // exit 阶段不能 await：尽力发退出命令，随后连同 openocd 一起终止。
      void session.mi.stop(500).catch(() => undefined);
      session.mi = null;
    }
    try {
      session.handle.terminate();
    } catch {
      // 进程可能已经没了；exit 阶段不能抛。
    }
    return true;
  }

  async closeAll(reason: string): Promise<void> {
    await this.stop(reason);
  }
}

/** 进程内单例：工具、turn/end 监听、dispose 共用同一个会话。 */
export const debugSessions = new DebugSessionManager();

/** 单测用：清空当前会话摘要，避免用例之间互相影响。 */
export function resetDebugSessionsForTest(): void {
  debugSessions.resetForTest();
}

/** 通过 Tcl 口让 openocd 自行 shutdown（探针能收到正常的断开序列）。失败时交由 kill 回退处理。 */
function requestOpenocdShutdown(port: number, timeoutMs: number): Promise<void> {
  if (!Number.isFinite(port) || port <= 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const socket = net.connect({ host: "127.0.0.1", port });
    let settled = false;
    const done = (): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve();
    };
    socket.setTimeout(timeoutMs, done);
    socket.once("connect", () => {
      socket.write("shutdown\n");
      setTimeout(done, 150);
    });
    socket.once("error", done);
    socket.once("close", done);
  });
}

/** 需要独占探针的动作（build / flash / generate / debug_run）动手前调用。 */
export async function releaseProbeFor(reason: string): Promise<string | null> {
  if (!debugSessions.isActive()) return null;
  const stopped = await debugSessions.stop("被 " + reason + " 占用探针，先关闭会话");
  return stopped.stopped ? "已先关闭调试会话（" + reason + " 要用探针）" : null;
}
