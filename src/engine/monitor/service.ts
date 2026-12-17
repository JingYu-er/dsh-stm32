/**
 * Monitor 采样服务。
 *
 * 结构刻意分成三层，方便以后扩展其它芯片：
 * 1. 符号层：MonitorSymbolProvider 把 ELF 变成变量表；
 * 2. 连接层：MonitorBackend 提供内存读取，当前 OpenOCD Tcl 不 halt 目标；
 * 3. 采样层：按固定周期合并读取选中的变量，解码后写入环形缓冲，页面通过 state 轮询增量。
 *
 * 采样会话借用 debugSessions 的探针会话（owner="monitor"），与调试面板互斥；
 * 页面轮询不会触发 turn/end 关闭 Monitor 会话。
 */

import type { SubprocessService } from "../../types.js";
import { existsSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { debugSessions } from "../debug-session.js";
import { resolveElfPath } from "../debug.js";
import { resolveProjectLayout } from "../project-layout.js";
import { decodeMonitorValue } from "./decode.js";
import { elfDwarfProvider } from "./elf-dwarf.js";
import { MONITOR_OWNER, openOcdTclBackend } from "./openocd.js";
import { getMonitorBackend, getMonitorSymbolProvider, registerMonitorBackend, registerMonitorSymbolProvider } from "./registry.js";
import type {
  MonitorConnection,
  MonitorSample,
  MonitorSampleValue,
  MonitorStartRequest,
  MonitorStartResult,
  MonitorStatus,
  MonitorSymbol,
  MonitorSymbolImage,
} from "./types.js";

const MAX_BUFFER_SAMPLES = 1200;
const MAX_RETURN_SAMPLES = 600;
const MIN_INTERVAL_MS = 50;
const MAX_INTERVAL_MS = 60_000;
const MAX_CONSECUTIVE_ERRORS = 3;

interface RuntimeState {
  state: "idle" | "running" | "paused";
  image: MonitorSymbolImage;
  symbols: MonitorSymbol[];
  selected: string[];
  intervalMs: number;
  projectDir: string;
  backend: string;
  target: string;
  connection: MonitorConnection | null;
  startedAt: number;
  seq: number;
  samples: MonitorSample[];
  totalSamples: number;
  dropped: number;
  lastSampleAt: number;
  lastReadMs: number;
  actualIntervalMs: number;
  lastError: string;
  note: string;
}

function blankImage(elfPath = ""): MonitorSymbolImage {
  return {
    provider: "elf-dwarf",
    elfPath,
    elfMtimeMs: 0,
    elfSize: 0,
    pointerSize: 4,
    endian: "little",
    symbols: [],
  };
}

function runtimeEmpty(projectDir = ""): RuntimeState {
  return {
    state: "idle",
    image: blankImage(),
    symbols: [],
    selected: [],
    intervalMs: 200,
    projectDir,
    backend: "openocd-tcl",
    target: "",
    connection: null,
    startedAt: 0,
    seq: 0,
    samples: [],
    totalSamples: 0,
    dropped: 0,
    lastSampleAt: 0,
    lastReadMs: 0,
    actualIntervalMs: 0,
    lastError: "",
    note: "",
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 工程根可能带 program/ 或 firmware/ 子目录；Monitor 的 ELF 与探针都在程序目录里。 */
export function resolveMonitorProjectDir(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed === "") return "";
  const layout = resolveProjectLayout(trimmed);
  return layout.firmwareDir !== "" ? layout.firmwareDir : trimmed;
}

export class MonitorService {
  private configuredSubprocess: SubprocessService | null = null;
  private configuredBinDirs: string[] = [];
  private imageCache = new Map<string, MonitorSymbolImage>();
  private runtime: RuntimeState = runtimeEmpty();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private tickBusy = false;
  private consecutiveErrors = 0;
  private starting: Promise<MonitorStartResult> | null = null;

  constructor() {
    if (getMonitorSymbolProvider(elfDwarfProvider.id) === undefined) registerMonitorSymbolProvider(elfDwarfProvider);
    if (getMonitorBackend(openOcdTclBackend.id) === undefined) registerMonitorBackend(openOcdTclBackend);
  }

  configure(subprocess: SubprocessService, binDirs: readonly string[]): void {
    this.configuredSubprocess = subprocess;
    this.configuredBinDirs = [...binDirs];
  }

  isActive(): boolean {
    return this.runtime.state !== "idle";
  }

  status(): MonitorStatus {
    const runtime = this.runtime;
    const active = runtime.state !== "idle";
    return {
      active,
      running: runtime.state === "running",
      paused: runtime.state === "paused",
      state: runtime.state,
      provider: runtime.image.provider,
      backend: runtime.backend,
      target: runtime.target,
      projectDir: runtime.projectDir,
      elfPath: runtime.image.elfPath,
      elfMtimeMs: runtime.image.elfMtimeMs,
      elfSize: runtime.image.elfSize,
      pointerSize: runtime.image.pointerSize,
      endian: runtime.image.endian,
      selected: [...runtime.selected],
      intervalMs: runtime.intervalMs,
      startedAt: runtime.startedAt,
      seq: runtime.seq,
      sampleCount: runtime.samples.length,
      totalSamples: runtime.totalSamples,
      dropped: runtime.dropped,
      lastSampleAt: runtime.lastSampleAt,
      lastReadMs: runtime.lastReadMs,
      actualIntervalMs: runtime.actualIntervalMs,
      lastError: runtime.lastError,
      note: runtime.note,
      capabilities: { nonIntrusive: true, write: false, trigger: false },
    };
  }

  state(sinceSeq?: number): { status: MonitorStatus; samples: MonitorSample[] } {
    const runtime = this.runtime;
    if (runtime.state !== "idle" && runtime.connection !== null && !runtime.connection.isAlive()) {
      this.stopSync("探针会话已断开或被其它调试功能接管");
    }
    const samples = sinceSeq !== undefined && Number.isFinite(sinceSeq)
      ? runtime.samples.filter((sample) => sample.seq > sinceSeq)
      : runtime.samples.slice(-MAX_RETURN_SAMPLES);
    return { status: this.status(), samples };
  }

  async listSymbols(projectDir: string, signal?: AbortSignal, elfPath?: string): Promise<{ ok: boolean; image: MonitorSymbolImage | null; error: string }> {
    const dir = resolveMonitorProjectDir(projectDir);
    if (dir === "") return { ok: false, image: null, error: "缺少 projectDir" };
    try {
      const image = await this.loadImage(dir, signal, "elf-dwarf", elfPath);
      return { ok: true, image, error: "" };
    } catch (error) {
      return { ok: false, image: null, error: errorMessage(error) };
    }
  }

  private async loadImage(projectDir: string, signal?: AbortSignal, providerId = "elf-dwarf", elfPathOverride?: string): Promise<MonitorSymbolImage> {
    if (this.configuredSubprocess === null) throw new Error("插件未取得 subprocess 服务，无法解析 ELF 符号");
    const provider = getMonitorSymbolProvider(providerId);
    if (provider === undefined) throw new Error("没有注册 Monitor 变量提供器：" + providerId);
    const context = {
      subprocess: this.configuredSubprocess,
      binDirs: this.configuredBinDirs,
      ...(signal === undefined ? {} : { signal }),
    };
    let elfPath: string | null;
    if (typeof elfPathOverride === "string" && elfPathOverride.trim() !== "") {
      const raw = elfPathOverride.trim();
      const explicit = isAbsolute(raw) ? raw : resolve(projectDir, raw);
      if (!existsSync(explicit)) throw new Error("指定的 ELF 不存在：" + explicit);
      elfPath = explicit;
    } else {
      elfPath = provider.locate !== undefined
        ? await provider.locate(projectDir, context)
        : resolveElfPath(projectDir, {});
    }
    if (elfPath === null || elfPath === "") throw new Error("找不到符号文件：先编译一次工程，或确认变量提供器支持该目标");
    const stat = statSync(elfPath);
    const cacheKey = elfPath + "|" + providerId;
    const cached = this.imageCache.get(cacheKey);
    if (cached !== undefined && cached.elfMtimeMs === stat.mtimeMs && cached.elfSize === stat.size) return cached;
    const image = await provider.load(elfPath, context);
    this.imageCache.set(cacheKey, image);
    return image;
  }

  async start(request: MonitorStartRequest): Promise<MonitorStartResult> {
    if (this.starting !== null) return await this.starting;
    const task = this.startInternal(request);
    this.starting = task;
    try {
      return await task;
    } finally {
      this.starting = null;
    }
  }

  private failStart(projectDir: string, error: string): MonitorStartResult {
    const status = this.status();
    return { ok: false, status: { ...status, projectDir, lastError: error, note: error }, error };
  }

  private async startInternal(request: MonitorStartRequest): Promise<MonitorStartResult> {
    const projectDir = resolveMonitorProjectDir(request.projectDir);
    if (projectDir === "") return this.failStart("", "缺少 projectDir");
    if (debugSessions.isActive()) {
      const current = debugSessions.status();
      if (current.owner !== MONITOR_OWNER) {
        return this.failStart(projectDir, "调试会话正在占用探针：先关闭调试会话，再开始 Monitor");
      }
    }
    if (this.configuredSubprocess === null) return this.failStart(projectDir, "插件未取得 subprocess 服务");
    await this.stop("Monitor 重新开始");
    let image: MonitorSymbolImage;
    try {
      image = await this.loadImage(projectDir, undefined, request.provider ?? "elf-dwarf", request.elfPath);
    } catch (error) {
      return this.failStart(projectDir, errorMessage(error));
    }
    const wanted = [...new Set(request.variables.map((item) => item.trim()).filter((item) => item !== ""))];
    const symbols = image.symbols.filter((symbol) => wanted.includes(symbol.id));
    const selectable = symbols.filter((symbol) => symbol.selectable);
    if (wanted.length === 0) return this.failStart(projectDir, "先在左侧选择要监视的变量");
    if (selectable.length === 0) return this.failStart(projectDir, "选中的变量不是可采样的标量类型");
    const missing = wanted.filter((id) => !selectable.some((symbol) => symbol.id === id));
    if (missing.length > 0) return this.failStart(projectDir, "变量不可采样或不在当前 ELF：" + missing.join("、"));
    const intervalMs = Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, Math.round(Number(request.intervalMs ?? 200) || 200)));
    const backendId = request.backend ?? "openocd-tcl";
    const backend = getMonitorBackend(backendId);
    if (backend === undefined) return this.failStart(projectDir, "没有注册 Monitor 内存后端：" + backendId);

    let connection: MonitorConnection | null = null;
    try {
      const configFile = typeof request.configFile === "string" ? request.configFile.trim() : "";
      const adapterSpeed = typeof request.adapterSpeed === "number" && Number.isFinite(request.adapterSpeed) && request.adapterSpeed > 0
        ? request.adapterSpeed
        : undefined;
      connection = await backend.open({
        projectDir,
        elfPath: image.elfPath,
        subprocess: this.configuredSubprocess,
        binDirs: this.configuredBinDirs,
        ...(configFile === "" ? {} : { configFile }),
        ...(adapterSpeed === undefined ? {} : { adapterSpeed }),
      });
    } catch (error) {
      await connection?.close().catch(() => undefined);
      return this.failStart(projectDir, errorMessage(error));
    }

    this.runtime = {
      state: "running",
      image,
      symbols: selectable,
      selected: selectable.map((symbol) => symbol.id),
      intervalMs,
      projectDir,
      backend: backend.id,
      target: connection.target,
      connection,
      startedAt: Date.now(),
      seq: 0,
      samples: [],
      totalSamples: 0,
      dropped: 0,
      lastSampleAt: 0,
      lastReadMs: 0,
      actualIntervalMs: 0,
      lastError: "",
      note: "Monitor 已开始采集（非侵入读取，不暂停目标）",
    };
    this.consecutiveErrors = 0;
    void this.tick();
    return { ok: true, status: this.status(), error: "" };
  }

  pause(): MonitorStatus {
    const runtime = this.runtime;
    if (runtime.state !== "running") return this.status();
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    runtime.state = "paused";
    runtime.note = "已暂停采集（探针保持连接）";
    return this.status();
  }

  resume(): MonitorStatus {
    const runtime = this.runtime;
    if (runtime.state !== "paused") return this.status();
    runtime.state = "running";
    runtime.note = "Monitor 继续采集";
    this.consecutiveErrors = 0;
    void this.tick();
    return this.status();
  }

  async stop(reason = "Monitor 停止"): Promise<MonitorStatus> {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const runtime = this.runtime;
    const connection = runtime.connection;
    runtime.connection = null;
    runtime.state = "idle";
    runtime.note = reason;
    if (connection !== null) {
      await connection.close().catch(() => undefined);
      runtime.note = reason + "，探针已释放";
    }
    return this.status();
  }

  private stopSync(reason: string): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const runtime = this.runtime;
    const connection = runtime.connection;
    runtime.connection = null;
    runtime.state = "idle";
    runtime.note = reason;
    if (connection !== null) void connection.close().catch(() => undefined);
  }

  clear(): MonitorStatus {
    const runtime = this.runtime;
    runtime.samples = [];
    runtime.seq = 0;
    runtime.totalSamples = 0;
    runtime.dropped = 0;
    runtime.lastSampleAt = 0;
    runtime.actualIntervalMs = 0;
    runtime.startedAt = runtime.state === "idle" ? 0 : Date.now();
    runtime.note = "已清空采样缓冲";
    return this.status();
  }

  private schedule(): void {
    if (this.runtime.state !== "running" || this.timer !== null) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.tick();
    }, this.runtime.intervalMs);
    const timer = this.timer as unknown as { unref?: () => void };
    timer.unref?.();
  }

  private async tick(): Promise<void> {
    const runtime = this.runtime;
    if (runtime.state !== "running" || runtime.connection === null || this.tickBusy) return;
    this.tickBusy = true;
    const started = Date.now();
    try {
      const regions = runtime.symbols.map((symbol) => ({ name: symbol.id, address: symbol.address, size: symbol.size }));
      const buffers = await runtime.connection.readRegions(regions);
      const at = Date.now();
      const values: Record<string, MonitorSampleValue> = {};
      let firstError = "";
      for (const symbol of runtime.symbols) {
        const buffer = buffers.get(symbol.id);
        const decoded = buffer === undefined
          ? { ok: false, text: "", raw: "", error: "没有读到内存" }
          : decodeMonitorValue(symbol, buffer, runtime.image.endian);
        values[symbol.id] = decoded;
        if (!decoded.ok && firstError === "") firstError = decoded.error ?? "解码失败";
      }
      if (runtime.state !== "running") return;
      runtime.seq += 1;
      const sample: MonitorSample = { seq: runtime.seq, t: at - runtime.startedAt, at, values };
      runtime.samples.push(sample);
      runtime.totalSamples += 1;
      while (runtime.samples.length > MAX_BUFFER_SAMPLES) {
        runtime.samples.shift();
        runtime.dropped += 1;
      }
      if (runtime.lastSampleAt > 0) runtime.actualIntervalMs = at - runtime.lastSampleAt;
      runtime.lastSampleAt = at;
      runtime.lastReadMs = Date.now() - started;
      runtime.lastError = firstError;
      runtime.note = firstError === "" ? "Monitor 采集中（非侵入读取）" : "部分变量解码失败：" + firstError;
      this.consecutiveErrors = 0;
    } catch (error) {
      this.consecutiveErrors += 1;
      runtime.lastError = errorMessage(error);
      if (this.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
        const connection = runtime.connection;
        runtime.connection = null;
        runtime.state = "idle";
        runtime.note = "连续读取失败，Monitor 已停止：" + runtime.lastError;
        if (connection !== null) await connection.close().catch(() => undefined);
      } else {
        runtime.note = "读取失败（" + String(this.consecutiveErrors) + "/" + String(MAX_CONSECUTIVE_ERRORS) + "）：" + runtime.lastError;
      }
    } finally {
      this.tickBusy = false;
      if (runtime.state === "running") this.schedule();
    }
  }
}

export const monitorService = new MonitorService();
