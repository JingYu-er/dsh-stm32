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
import { existsSync, statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { debugSessions } from "../debug-session.js";
import { resolveElfPath } from "../debug.js";
import { resolveProjectLayout } from "../project-layout.js";
import { decodeMonitorValue } from "./decode.js";
import { elfDwarfProvider } from "./elf-dwarf.js";
import { jsonSymbolsProvider } from "./json-symbols.js";
import { classifyMonitorError } from "./errors.js";
import { MONITOR_OWNER, openOcdTclBackend } from "./openocd.js";
import { probeRsCliBackend } from "./probe-rs-cli.js";
import { createMonitorRecorder, listMonitorRecordings, readMonitorRecording, } from "./recording.js";
import { getMonitorBackend, getMonitorSymbolProvider, registerMonitorBackend, registerMonitorSymbolProvider } from "./registry.js";
import { encodeMonitorValue, writeRangeProblem } from "./write.js";
/** 按后端实际能力返回标志：probe-rs CLI 每次 read 会重新 attach，不能声称无侵入/快照/写入/多核。 */
export function monitorCapabilities(backend, mode) {
    const openOcd = backend === "openocd-tcl";
    return {
        nonIntrusive: openOcd && mode === "direct",
        write: openOcd,
        trigger: true,
        snapshot: openOcd,
        multiCore: openOcd,
    };
}
const MAX_BUFFER_SAMPLES = 20000;
const MAX_RETURN_SAMPLES = MAX_BUFFER_SAMPLES;
const MIN_INTERVAL_MS = 50;
const MAX_INTERVAL_MS = 60_000;
const MAX_CONSECUTIVE_ERRORS = 3;
function blankImage(elfPath = "") {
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
function runtimeEmpty(projectDir = "") {
    return {
        state: "idle",
        mode: "direct",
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
        lastSampleT: 0,
        pausedTotalMs: 0,
        pausedAt: 0,
        lastReadMs: 0,
        actualIntervalMs: 0,
        readCount: 0,
        readTotalMs: 0,
        readMaxMs: 0,
        intervalMinMs: 0,
        intervalMaxMs: 0,
        lastError: "",
        note: "",
        armed: false,
        trigger: null,
        triggerPrev: null,
        triggeredAt: 0,
        triggeredT: 0,
        triggerArmedAt: 0,
        triggerConditionSince: 0,
        triggerCurrent: null,
        triggerTimedOut: false,
        triggerCount: 0,
        triggerPreSamples: [],
        reopen: null,
        errorCode: "",
        errorLabel: "",
        errorAdvice: "",
        elfStale: false,
        reconnecting: false,
        reconnectAttempts: 0,
        writeCount: 0,
        lastWrite: null,
        accessPort: null,
        targetName: "",
    };
}
function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
function triggerModeLabel(mode) {
    if (mode === "rising")
        return "上升沿";
    if (mode === "falling")
        return "下降沿";
    return mode === "high" ? "高电平" : "低电平";
}
/** 工程根可能带 program/ 或 firmware/ 子目录；Monitor 的 ELF 与探针都在程序目录里。 */
export function resolveMonitorProjectDir(raw) {
    const trimmed = raw.trim();
    if (trimmed === "")
        return "";
    const layout = resolveProjectLayout(trimmed);
    return layout.firmwareDir !== "" ? layout.firmwareDir : trimmed;
}
export class MonitorService {
    configuredSubprocess = null;
    configuredBinDirs = [];
    imageCache = new Map();
    runtime = runtimeEmpty();
    timer = null;
    tickBusy = false;
    writeBusy = false;
    writeLog = [];
    recorder = createMonitorRecorder();
    consecutiveErrors = 0;
    starting = null;
    constructor() {
        if (getMonitorSymbolProvider(elfDwarfProvider.id) === undefined)
            registerMonitorSymbolProvider(elfDwarfProvider);
        if (getMonitorSymbolProvider(jsonSymbolsProvider.id) === undefined)
            registerMonitorSymbolProvider(jsonSymbolsProvider);
        if (getMonitorBackend(openOcdTclBackend.id) === undefined)
            registerMonitorBackend(openOcdTclBackend);
        if (getMonitorBackend(probeRsCliBackend.id) === undefined)
            registerMonitorBackend(probeRsCliBackend);
    }
    configure(subprocess, binDirs) {
        this.configuredSubprocess = subprocess;
        this.configuredBinDirs = [...binDirs];
    }
    isActive() {
        return this.runtime.state !== "idle";
    }
    status() {
        const runtime = this.runtime;
        const active = runtime.state !== "idle";
        return {
            active,
            running: runtime.state === "running",
            paused: runtime.state === "paused",
            state: runtime.state,
            mode: runtime.mode,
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
            avgReadMs: runtime.readCount > 0 ? Math.round((runtime.readTotalMs / runtime.readCount) * 10) / 10 : 0,
            maxReadMs: runtime.readMaxMs,
            minIntervalMs: runtime.intervalMinMs,
            maxIntervalMs: runtime.intervalMaxMs,
            jitterMs: runtime.intervalMinMs > 0 ? runtime.intervalMaxMs - runtime.intervalMinMs : 0,
            lastError: runtime.lastError,
            errorCode: runtime.errorCode,
            errorLabel: runtime.errorLabel,
            errorAdvice: runtime.errorAdvice,
            elfStale: runtime.elfStale,
            reconnecting: runtime.reconnecting,
            reconnectAttempts: runtime.reconnectAttempts,
            writeCount: runtime.writeCount,
            lastWrite: runtime.lastWrite === null ? null : { ...runtime.lastWrite },
            note: runtime.note,
            armed: runtime.armed,
            trigger: runtime.trigger === null ? null : {
                ...runtime.trigger,
                armed: runtime.armed,
                triggeredAt: runtime.triggeredAt,
                triggeredT: runtime.triggeredT,
                triggerCount: runtime.triggerCount,
                currentValue: runtime.triggerCurrent,
                timedOut: runtime.triggerTimedOut,
            },
            accessPort: runtime.accessPort,
            targetName: runtime.targetName,
            capabilities: monitorCapabilities(runtime.backend, runtime.mode),
        };
    }
    state(sinceSeq) {
        const runtime = this.runtime;
        if (runtime.state !== "idle" && !runtime.reconnecting && runtime.connection !== null && !runtime.connection.isAlive()) {
            this.stopSync("探针会话已断开或被其它调试功能接管");
        }
        const samples = sinceSeq !== undefined && Number.isFinite(sinceSeq)
            ? runtime.samples.filter((sample) => sample.seq > sinceSeq)
            : runtime.samples.slice(-MAX_RETURN_SAMPLES);
        return { status: this.status(), samples };
    }
    async listSymbols(projectDir, signal, elfPath, providerId = "elf-dwarf") {
        const dir = resolveMonitorProjectDir(projectDir);
        if (dir === "")
            return { ok: false, image: null, error: "缺少 projectDir" };
        try {
            const image = await this.loadImage(dir, signal, providerId, elfPath);
            return { ok: true, image, error: "" };
        }
        catch (error) {
            return { ok: false, image: null, error: errorMessage(error) };
        }
    }
    /** 探针连接测试：起一个临时 OpenOCD 会话，确认配置/探针/Tcl/目标核可用后立即释放。 */
    async testConnection(request) {
        const startedAt = Date.now();
        const projectDir = resolveMonitorProjectDir(request.projectDir);
        if (projectDir === "")
            return { ok: false, message: "缺少 projectDir", target: "", elapsedMs: 0 };
        if (this.runtime.state !== "idle") {
            return { ok: false, message: "Monitor 正在运行：先停止采集，再测试探针连接", target: "", elapsedMs: Date.now() - startedAt };
        }
        if (this.configuredSubprocess === null) {
            return { ok: false, message: "插件未取得 subprocess 服务", target: "", elapsedMs: Date.now() - startedAt };
        }
        if (debugSessions.isActive()) {
            return { ok: false, message: "探针正被调试会话或 RTT 占用：先关闭它们，再测试探针连接", target: "", elapsedMs: Date.now() - startedAt };
        }
        const backendId = request.backend !== undefined && request.backend !== "" ? request.backend : "openocd-tcl";
        const backend = getMonitorBackend(backendId);
        if (backend === undefined)
            return { ok: false, message: "没有注册 Monitor 内存后端：" + backendId, target: "", elapsedMs: Date.now() - startedAt };
        let connection = null;
        try {
            const configFile = typeof request.configFile === "string" ? request.configFile.trim() : "";
            const adapterSpeed = typeof request.adapterSpeed === "number" && Number.isFinite(request.adapterSpeed) && request.adapterSpeed > 0
                ? request.adapterSpeed
                : undefined;
            connection = await backend.open({
                projectDir,
                elfPath: typeof request.elfPath === "string" ? request.elfPath.trim() : "",
                subprocess: this.configuredSubprocess,
                binDirs: this.configuredBinDirs,
                ...(configFile === "" ? {} : { configFile }),
                ...(adapterSpeed === undefined ? {} : { adapterSpeed }),
                ...(request.accessPort === undefined ? {} : { accessPort: request.accessPort }),
                ...(typeof request.targetName === "string" && request.targetName.trim() !== "" ? { targetName: request.targetName.trim() } : {}),
            });
            const target = connection.target;
            return { ok: true, message: backend.label + " 已就绪", target, elapsedMs: Date.now() - startedAt };
        }
        catch (error) {
            return { ok: false, message: errorMessage(error), target: "", elapsedMs: Date.now() - startedAt };
        }
        finally {
            if (connection !== null)
                await connection.close().catch(() => undefined);
        }
    }
    /** 列出当前探针配置下的可用 OpenOCD 目标核（临时会话，查询后立即释放）。 */
    async listTargets(request) {
        const startedAt = Date.now();
        const projectDir = resolveMonitorProjectDir(request.projectDir);
        if (projectDir === "")
            return { ok: false, targets: [], message: "缺少 projectDir", elapsedMs: 0 };
        if (this.runtime.state !== "idle") {
            return { ok: false, targets: [], message: "Monitor 正在运行：先停止采集，再列出目标核", elapsedMs: Date.now() - startedAt };
        }
        if (this.configuredSubprocess === null) {
            return { ok: false, targets: [], message: "插件未取得 subprocess 服务", elapsedMs: Date.now() - startedAt };
        }
        if (debugSessions.isActive()) {
            return { ok: false, targets: [], message: "探针正被调试会话或 RTT 占用：先关闭它们，再列出目标核", elapsedMs: Date.now() - startedAt };
        }
        const backendId = request.backend !== undefined && request.backend !== "" ? request.backend : "openocd-tcl";
        const backend = getMonitorBackend(backendId);
        if (backend === undefined)
            return { ok: false, targets: [], message: "没有注册 Monitor 内存后端：" + backendId, elapsedMs: Date.now() - startedAt };
        let connection = null;
        try {
            const configFile = typeof request.configFile === "string" ? request.configFile.trim() : "";
            const adapterSpeed = typeof request.adapterSpeed === "number" && Number.isFinite(request.adapterSpeed) && request.adapterSpeed > 0
                ? request.adapterSpeed : undefined;
            connection = await backend.open({
                projectDir,
                elfPath: typeof request.elfPath === "string" ? request.elfPath.trim() : "",
                subprocess: this.configuredSubprocess,
                binDirs: this.configuredBinDirs,
                ...(configFile === "" ? {} : { configFile }),
                ...(adapterSpeed === undefined ? {} : { adapterSpeed }),
                ...(request.accessPort === undefined ? {} : { accessPort: request.accessPort }),
                ...(typeof request.targetName === "string" && request.targetName.trim() !== "" ? { targetName: request.targetName.trim() } : {}),
            });
            if (connection.listTargets === undefined) {
                return { ok: false, targets: [], message: "当前 Monitor 后端不支持列出目标核", elapsedMs: Date.now() - startedAt };
            }
            const targets = await connection.listTargets();
            return { ok: true, targets, message: "已列出 " + String(targets.length) + " 个目标核", elapsedMs: Date.now() - startedAt };
        }
        catch (error) {
            return { ok: false, targets: [], message: errorMessage(error), elapsedMs: Date.now() - startedAt };
        }
        finally {
            if (connection !== null)
                await connection.close().catch(() => undefined);
        }
    }
    async loadImage(projectDir, signal, providerId = "elf-dwarf", elfPathOverride) {
        if (this.configuredSubprocess === null)
            throw new Error("插件未取得 subprocess 服务，无法解析 ELF 符号");
        const provider = getMonitorSymbolProvider(providerId);
        if (provider === undefined)
            throw new Error("没有注册 Monitor 变量提供器：" + providerId);
        const context = {
            subprocess: this.configuredSubprocess,
            binDirs: this.configuredBinDirs,
            ...(signal === undefined ? {} : { signal }),
        };
        let elfPath;
        if (typeof elfPathOverride === "string" && elfPathOverride.trim() !== "") {
            const raw = elfPathOverride.trim();
            const explicit = isAbsolute(raw) ? raw : resolve(projectDir, raw);
            if (!existsSync(explicit))
                throw new Error("指定的 ELF 不存在：" + explicit);
            elfPath = explicit;
        }
        else {
            elfPath = provider.locate !== undefined
                ? await provider.locate(projectDir, context)
                : resolveElfPath(projectDir, {});
        }
        if (elfPath === null || elfPath === "")
            throw new Error("找不到符号文件：先编译一次工程，或确认变量提供器支持该目标");
        const stat = statSync(elfPath);
        const cacheKey = elfPath + "|" + providerId;
        const cached = this.imageCache.get(cacheKey);
        if (cached !== undefined && cached.elfMtimeMs === stat.mtimeMs && cached.elfSize === stat.size)
            return cached;
        const image = await provider.load(elfPath, context);
        this.imageCache.set(cacheKey, image);
        return image;
    }
    async start(request) {
        if (this.starting !== null)
            return await this.starting;
        const task = this.startInternal(request);
        this.starting = task;
        try {
            return await task;
        }
        finally {
            this.starting = null;
        }
    }
    failStart(projectDir, error) {
        const status = this.status();
        const info = classifyMonitorError(error);
        return {
            ok: false,
            status: {
                ...status,
                projectDir,
                lastError: error,
                errorCode: info.code,
                errorLabel: info.label,
                errorAdvice: info.advice,
                note: info.label + "：" + error,
            },
            error,
        };
    }
    async startInternal(request) {
        const projectDir = resolveMonitorProjectDir(request.projectDir);
        if (projectDir === "")
            return this.failStart("", "缺少 projectDir");
        if (debugSessions.isActive()) {
            const current = debugSessions.status();
            if (current.owner !== MONITOR_OWNER) {
                return this.failStart(projectDir, "调试会话正在占用探针：先关闭调试会话，再开始 Monitor");
            }
        }
        if (this.configuredSubprocess === null)
            return this.failStart(projectDir, "插件未取得 subprocess 服务");
        await this.stop("Monitor 重新开始");
        let image;
        try {
            image = await this.loadImage(projectDir, undefined, request.provider ?? "elf-dwarf", request.elfPath);
        }
        catch (error) {
            return this.failStart(projectDir, errorMessage(error));
        }
        const wanted = [...new Set(request.variables.map((item) => item.trim()).filter((item) => item !== ""))];
        const symbols = image.symbols.filter((symbol) => wanted.includes(symbol.id));
        const selectable = symbols.filter((symbol) => symbol.selectable);
        if (wanted.length === 0)
            return this.failStart(projectDir, "先在左侧选择要监视的变量");
        if (selectable.length === 0)
            return this.failStart(projectDir, "选中的变量不是可采样的标量类型");
        const missing = wanted.filter((id) => !selectable.some((symbol) => symbol.id === id));
        if (missing.length > 0)
            return this.failStart(projectDir, "变量不可采样或不在当前 ELF：" + missing.join("、"));
        const intervalMs = Math.min(MAX_INTERVAL_MS, Math.max(MIN_INTERVAL_MS, Math.round(Number(request.intervalMs ?? 200) || 200)));
        const mode = request.mode === "snapshot" ? "snapshot" : "direct";
        let trigger = null;
        if (request.trigger !== undefined && request.trigger !== null) {
            const raw = request.trigger;
            const variable = typeof raw.variable === "string" ? raw.variable.trim() : "";
            const threshold = Number(raw.threshold);
            if (raw.mode !== "rising" && raw.mode !== "falling" && raw.mode !== "high" && raw.mode !== "low") {
                return this.failStart(projectDir, "触发模式必须是 rising、falling、high 或 low");
            }
            if (variable === "")
                return this.failStart(projectDir, "触发变量不能为空");
            if (!Number.isFinite(threshold))
                return this.failStart(projectDir, "触发阈值必须是数字");
            if (!selectable.some((symbol) => symbol.id === variable)) {
                return this.failStart(projectDir, "触发变量必须在采样变量中且可采样：" + variable);
            }
            const holdMs = raw.holdMs === undefined ? 0 : Number(raw.holdMs);
            const timeoutMs = raw.timeoutMs === undefined ? 0 : Number(raw.timeoutMs);
            const preTriggerSamples = raw.preTriggerSamples === undefined ? 0 : Number(raw.preTriggerSamples);
            if (!Number.isFinite(holdMs) || holdMs < 0)
                return this.failStart(projectDir, "触发保持时间必须是非负数字（毫秒）");
            if (!Number.isFinite(timeoutMs) || timeoutMs < 0)
                return this.failStart(projectDir, "触发超时时间必须是非负数字（毫秒）");
            if (!Number.isInteger(preTriggerSamples) || preTriggerSamples < 0 || preTriggerSamples > 600) {
                return this.failStart(projectDir, "预触发样本数必须是 0–600 的整数");
            }
            trigger = {
                variable,
                mode: raw.mode,
                threshold,
                repeat: raw.repeat === "continuous" ? "continuous" : "single",
                holdMs: Math.round(holdMs),
                timeoutMs: Math.round(timeoutMs),
                preTriggerSamples,
            };
        }
        let accessPort = null;
        if (request.accessPort !== undefined && request.accessPort !== null) {
            const port = Number(request.accessPort);
            if (!Number.isInteger(port) || port < 0 || port > 255) {
                return this.failStart(projectDir, "访问端口必须是 0–255 的整数");
            }
            accessPort = port;
        }
        const targetName = typeof request.targetName === "string" ? request.targetName.trim() : "";
        const backendId = request.backend ?? "openocd-tcl";
        const backend = getMonitorBackend(backendId);
        if (backend === undefined)
            return this.failStart(projectDir, "没有注册 Monitor 内存后端：" + backendId);
        let connection = null;
        let reopen = null;
        try {
            const configFile = typeof request.configFile === "string" ? request.configFile.trim() : "";
            const adapterSpeed = typeof request.adapterSpeed === "number" && Number.isFinite(request.adapterSpeed) && request.adapterSpeed > 0
                ? request.adapterSpeed
                : undefined;
            const openContext = {
                projectDir,
                elfPath: image.elfPath,
                subprocess: this.configuredSubprocess,
                binDirs: this.configuredBinDirs,
                ...(configFile === "" ? {} : { configFile }),
                ...(adapterSpeed === undefined ? {} : { adapterSpeed }),
                ...(accessPort === null ? {} : { accessPort }),
                ...(targetName === "" ? {} : { targetName }),
            };
            connection = await backend.open(openContext);
            reopen = async () => await backend.open(openContext);
        }
        catch (error) {
            await connection?.close().catch(() => undefined);
            return this.failStart(projectDir, errorMessage(error));
        }
        this.runtime = {
            state: "running",
            mode,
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
            lastSampleT: 0,
            pausedTotalMs: 0,
            pausedAt: 0,
            lastReadMs: 0,
            actualIntervalMs: 0,
            readCount: 0,
            readTotalMs: 0,
            readMaxMs: 0,
            intervalMinMs: 0,
            intervalMaxMs: 0,
            lastError: "",
            note: trigger !== null
                ? "Monitor 已就绪，等待触发"
                : mode === "snapshot"
                    ? "Monitor 已开始快照采集（读取时短暂暂停目标）"
                    : "Monitor 已开始采集（非侵入读取，不暂停目标）",
            armed: trigger !== null,
            trigger,
            triggerPrev: null,
            triggeredAt: 0,
            triggeredT: 0,
            triggerArmedAt: Date.now(),
            triggerConditionSince: 0,
            triggerCurrent: null,
            triggerTimedOut: false,
            triggerCount: 0,
            triggerPreSamples: [],
            reopen,
            errorCode: "",
            errorLabel: "",
            errorAdvice: "",
            elfStale: false,
            reconnecting: false,
            reconnectAttempts: 0,
            writeCount: 0,
            lastWrite: null,
            accessPort,
            targetName,
        };
        this.consecutiveErrors = 0;
        void this.tick();
        return { ok: true, status: this.status(), error: "" };
    }
    pause() {
        const runtime = this.runtime;
        if (runtime.state !== "running")
            return this.status();
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        runtime.pausedAt = Date.now();
        runtime.state = "paused";
        runtime.note = "已暂停采集（探针保持连接）";
        return this.status();
    }
    resume() {
        const runtime = this.runtime;
        if (runtime.state !== "paused")
            return this.status();
        const resumedAt = Date.now();
        if (runtime.pausedAt > 0)
            runtime.pausedTotalMs += Math.max(0, resumedAt - runtime.pausedAt);
        runtime.pausedAt = 0;
        runtime.state = "running";
        runtime.note = "Monitor 继续采集";
        this.consecutiveErrors = 0;
        if (runtime.armed) {
            runtime.triggerArmedAt = resumedAt;
            runtime.triggerConditionSince = 0;
            runtime.triggerPreSamples = [];
        }
        void this.tick();
        return this.status();
    }
    writes() {
        return this.writeLog.map((record) => ({ ...record }));
    }
    startRecording() {
        const runtime = this.runtime;
        if (runtime.state === "idle" || runtime.connection === null) {
            return { ok: false, message: "Monitor 未运行：先运行流程再开始记录", recording: this.recorder.status() };
        }
        if (this.recorder.status().active) {
            return { ok: true, message: "Monitor 已在记录", recording: this.recorder.status() };
        }
        const header = {
            kind: "header",
            version: 1,
            startedAt: Date.now(),
            projectDir: runtime.projectDir,
            elfPath: runtime.image.elfPath,
            elfMtimeMs: runtime.image.elfMtimeMs,
            elfSize: runtime.image.elfSize,
            pointerSize: runtime.image.pointerSize,
            endian: runtime.image.endian,
            provider: runtime.image.provider,
            backend: runtime.backend,
            target: runtime.target,
            intervalMs: runtime.intervalMs,
            symbols: runtime.symbols.map((symbol) => ({
                id: symbol.id,
                name: symbol.name,
                address: symbol.address,
                addressHex: symbol.addressHex,
                size: symbol.size,
                typeName: symbol.typeName,
                kind: symbol.kind,
                ...(symbol.scalarKind === undefined ? {} : { scalarKind: symbol.scalarKind }),
                selectable: symbol.selectable,
            })),
        };
        const recording = this.recorder.start(runtime.projectDir, header);
        return {
            ok: recording.active,
            message: recording.active ? "开始记录 Monitor 采样" : ("开始记录失败：" + recording.error),
            recording,
        };
    }
    stopRecording() {
        return this.recorder.stop();
    }
    recordingStatus() {
        return this.recorder.status();
    }
    listRecordings(projectDir) {
        const dir = resolveMonitorProjectDir(projectDir);
        return dir === "" ? [] : listMonitorRecordings(dir);
    }
    readRecording(projectDir, name) {
        const dir = resolveMonitorProjectDir(projectDir);
        if (dir === "")
            return { ok: false, data: null, error: "缺少工程目录" };
        return readMonitorRecording(dir, name);
    }
    async writeVariable(request) {
        const runtime = this.runtime;
        const variable = typeof request?.variable === "string" ? request.variable.trim() : "";
        const symbol = runtime.image.symbols.find((item) => item.id === variable);
        const valueText = typeof request?.value === "string" ? request.value : String(request?.value ?? "");
        const at = Date.now();
        const finish = (ok, message, raw = "", encodedText = valueText, verified = false, readRaw = "") => {
            const record = {
                at,
                variable,
                address: symbol?.addressHex ?? "",
                value: ok ? encodedText : valueText,
                raw,
                ok,
                message,
                verified,
                readRaw,
            };
            this.writeLog.push(record);
            if (this.writeLog.length > 100)
                this.writeLog.splice(0, this.writeLog.length - 100);
            runtime.lastWrite = record;
            runtime.writeCount += 1;
            if (!ok) {
                runtime.lastError = message;
                const info = classifyMonitorError(message);
                runtime.errorCode = info.code;
                runtime.errorLabel = info.label;
                runtime.errorAdvice = info.advice;
                runtime.note = "写入失败：" + message + (info.code === "unknown" ? "" : "；建议：" + info.advice);
            }
            return { ok, message, record };
        };
        if (runtime.state === "idle" || runtime.connection === null) {
            return finish(false, "Monitor 未运行：先运行流程再写变量");
        }
        if (variable === "")
            return finish(false, "写入变量不能为空");
        if (symbol === undefined)
            return finish(false, "变量不在当前 ELF：" + variable);
        if (symbol.selectable !== true || symbol.scalarKind === undefined) {
            return finish(false, "变量不是可写的标量类型：" + symbol.name);
        }
        const rangeProblem = writeRangeProblem(symbol.address, symbol.size);
        if (rangeProblem !== "")
            return finish(false, rangeProblem);
        const encoded = encodeMonitorValue(symbol, request.value, runtime.image.endian);
        if (!encoded.ok)
            return finish(false, encoded.error);
        if (typeof runtime.connection.writeMemory !== "function") {
            return finish(false, "当前内存后端不支持写变量");
        }
        if (this.writeBusy)
            return finish(false, "正在写入另一个变量，请稍后重试");
        this.writeBusy = true;
        try {
            while (this.tickBusy)
                await new Promise((resolve) => setTimeout(resolve, 5));
            const connection = runtime.connection;
            if (!this.isActive() || connection === null || typeof connection.writeMemory !== "function") {
                return finish(false, "Monitor 已停止，写入取消");
            }
            await connection.writeMemory(symbol.address, encoded.bytes);
            let readBack;
            try {
                readBack = await connection.readMemory(symbol.address, symbol.size);
            }
            catch (error) {
                return finish(false, "写入后读回失败：" + errorMessage(error), encoded.raw, encoded.text);
            }
            const actual = Buffer.isBuffer(readBack) ? readBack.subarray(0, symbol.size) : Buffer.alloc(0);
            const actualRaw = "0x" + actual.toString("hex");
            if (actual.length !== encoded.bytes.length || !actual.equals(encoded.bytes)) {
                return finish(false, "写入读回校验失败：期望 " + encoded.raw + "，读回 " + (actual.length === 0 ? "无数据" : actualRaw), encoded.raw, encoded.text, false, actualRaw);
            }
            runtime.lastError = "";
            runtime.errorCode = "";
            runtime.errorLabel = "";
            runtime.errorAdvice = "";
            runtime.note = "已写入并读回确认 " + symbol.name + " = " + encoded.text;
            return finish(true, "已写入并读回确认 " + symbol.name + " = " + encoded.text, encoded.raw, encoded.text, true, actualRaw);
        }
        catch (error) {
            return finish(false, errorMessage(error));
        }
        finally {
            this.writeBusy = false;
        }
    }
    async stop(reason = "Monitor 停止") {
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        const runtime = this.runtime;
        const connection = runtime.connection;
        runtime.connection = null;
        runtime.state = "idle";
        runtime.pausedAt = 0;
        runtime.armed = false;
        runtime.trigger = null;
        runtime.triggerPrev = null;
        runtime.triggeredAt = 0;
        runtime.triggeredT = 0;
        runtime.triggerArmedAt = 0;
        runtime.triggerConditionSince = 0;
        runtime.triggerCurrent = null;
        runtime.triggerTimedOut = false;
        runtime.triggerCount = 0;
        runtime.triggerPreSamples = [];
        runtime.reopen = null;
        runtime.reconnecting = false;
        runtime.reconnectAttempts = 0;
        this.recorder.stop();
        runtime.note = reason;
        if (connection !== null) {
            await connection.close().catch(() => undefined);
            runtime.note = reason + "，探针已释放";
        }
        return this.status();
    }
    stopSync(reason) {
        if (this.timer !== null) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        const runtime = this.runtime;
        const connection = runtime.connection;
        runtime.connection = null;
        runtime.state = "idle";
        runtime.pausedAt = 0;
        runtime.armed = false;
        runtime.trigger = null;
        runtime.triggerPrev = null;
        runtime.triggeredAt = 0;
        runtime.triggeredT = 0;
        runtime.triggerArmedAt = 0;
        runtime.triggerConditionSince = 0;
        runtime.triggerCurrent = null;
        runtime.triggerTimedOut = false;
        runtime.triggerCount = 0;
        runtime.triggerPreSamples = [];
        runtime.reopen = null;
        runtime.reconnecting = false;
        runtime.reconnectAttempts = 0;
        this.recorder.stop();
        runtime.note = reason;
        if (connection !== null)
            void connection.close().catch(() => undefined);
    }
    clear() {
        const runtime = this.runtime;
        const clearedAt = Date.now();
        runtime.samples = [];
        runtime.seq = 0;
        runtime.totalSamples = 0;
        runtime.dropped = 0;
        runtime.lastSampleAt = 0;
        runtime.lastSampleT = 0;
        runtime.pausedTotalMs = 0;
        runtime.pausedAt = runtime.state === "paused" ? clearedAt : 0;
        runtime.triggeredT = 0;
        runtime.actualIntervalMs = 0;
        runtime.readCount = 0;
        runtime.readTotalMs = 0;
        runtime.readMaxMs = 0;
        runtime.intervalMinMs = 0;
        runtime.intervalMaxMs = 0;
        if (runtime.trigger !== null && runtime.state !== "idle") {
            runtime.armed = true;
            runtime.triggerPrev = null;
            runtime.triggeredAt = 0;
            runtime.triggerArmedAt = Date.now();
            runtime.triggerConditionSince = 0;
            runtime.triggerCurrent = null;
            runtime.triggerTimedOut = false;
            runtime.triggerCount = 0;
            runtime.triggerPreSamples = [];
            runtime.reconnecting = false;
            runtime.reconnectAttempts = 0;
            runtime.startedAt = 0;
            runtime.note = "已清空采样，重新等待触发";
        }
        else {
            runtime.startedAt = runtime.state === "idle" ? 0 : clearedAt;
            runtime.triggerPrev = null;
            runtime.triggerArmedAt = 0;
            runtime.triggerConditionSince = 0;
            runtime.triggerCurrent = null;
            runtime.triggerTimedOut = false;
            runtime.triggerPreSamples = [];
            runtime.reconnecting = false;
            runtime.reconnectAttempts = 0;
            runtime.note = "已清空采样缓冲";
        }
        return this.status();
    }
    schedule() {
        if (this.runtime.state !== "running" || this.timer !== null)
            return;
        this.timer = setTimeout(() => {
            this.timer = null;
            void this.tick();
        }, this.runtime.intervalMs);
        const timer = this.timer;
        timer.unref?.();
    }
    async tick() {
        const runtime = this.runtime;
        if (runtime.state !== "running" || runtime.connection === null || this.tickBusy)
            return;
        if (this.writeBusy) {
            this.schedule();
            return;
        }
        this.tickBusy = true;
        const started = Date.now();
        try {
            if (runtime.image.elfPath !== "") {
                let elfStale = false;
                try {
                    const stat = statSync(runtime.image.elfPath);
                    elfStale = stat.mtimeMs !== runtime.image.elfMtimeMs || stat.size !== runtime.image.elfSize;
                }
                catch {
                    elfStale = true;
                }
                if (elfStale) {
                    runtime.elfStale = true;
                    runtime.armed = false;
                    runtime.reconnecting = false;
                    runtime.state = "idle";
                    runtime.lastError = "ELF 已变更或不可读：" + runtime.image.elfPath;
                    const info = classifyMonitorError(runtime.lastError);
                    runtime.errorCode = info.code;
                    runtime.errorLabel = info.label;
                    runtime.errorAdvice = info.advice;
                    runtime.note = info.label + "：当前变量地址可能已失效；请刷新变量并重新运行流程";
                    const connection = runtime.connection;
                    runtime.connection = null;
                    this.recorder.stop();
                    if (connection !== null)
                        await connection.close().catch(() => undefined);
                    return;
                }
            }
            const regions = runtime.symbols.map((symbol) => ({ name: symbol.id, address: symbol.address, size: symbol.size }));
            const readStarted = Date.now();
            const buffers = runtime.mode === "snapshot" && runtime.connection.readSnapshotRegions !== undefined
                ? await runtime.connection.readSnapshotRegions(regions)
                : await runtime.connection.readRegions(regions);
            const readMs = Date.now() - readStarted;
            runtime.readCount += 1;
            runtime.readTotalMs += readMs;
            if (readMs > runtime.readMaxMs)
                runtime.readMaxMs = readMs;
            const at = Date.now();
            const values = {};
            let firstError = "";
            for (const symbol of runtime.symbols) {
                const buffer = buffers.get(symbol.id);
                const decoded = buffer === undefined
                    ? { ok: false, text: "", raw: "", error: "没有读到内存" }
                    : decodeMonitorValue(symbol, buffer, runtime.image.endian);
                values[symbol.id] = decoded;
                if (!decoded.ok && firstError === "")
                    firstError = decoded.error ?? "解码失败";
            }
            if (firstError === "") {
                runtime.errorCode = "";
                runtime.errorLabel = "";
                runtime.errorAdvice = "";
            }
            else {
                const info = classifyMonitorError(firstError);
                runtime.errorCode = info.code;
                runtime.errorLabel = info.label;
                runtime.errorAdvice = info.advice;
            }
            if (runtime.state !== "running")
                return;
            const trigger = runtime.trigger;
            if (trigger !== null) {
                const triggerValue = values[trigger.variable];
                const current = triggerValue !== undefined && triggerValue.ok ? triggerValue.value : undefined;
                runtime.lastReadMs = Date.now() - started;
                runtime.lastError = firstError;
                if (current === undefined || !Number.isFinite(current)) {
                    runtime.note = "等待触发，但触发变量读取失败：" + (triggerValue?.error ?? "没有读到数值");
                    return;
                }
                runtime.triggerCurrent = current;
                const previous = runtime.triggerPrev;
                runtime.triggerPrev = current;
                const threshold = trigger.threshold;
                const mode = trigger.mode;
                const repeat = trigger.repeat ?? "single";
                const holdMs = Math.max(0, trigger.holdMs ?? 0);
                if (!runtime.armed && repeat === "continuous" && runtime.triggeredAt > 0) {
                    const reset = mode === "rising" || mode === "high" ? current < threshold : current > threshold;
                    if (reset) {
                        runtime.armed = true;
                        runtime.triggerArmedAt = at;
                        runtime.triggerPrev = current;
                        runtime.triggerConditionSince = 0;
                        runtime.triggerPreSamples = [];
                        runtime.triggerTimedOut = false;
                    }
                }
                if (runtime.armed) {
                    let hit = false;
                    if (mode === "rising") {
                        hit = previous !== null && previous < threshold && current >= threshold;
                    }
                    else if (mode === "falling") {
                        hit = previous !== null && previous > threshold && current <= threshold;
                    }
                    else {
                        const condition = mode === "high" ? current >= threshold : current <= threshold;
                        if (condition) {
                            if (runtime.triggerConditionSince === 0)
                                runtime.triggerConditionSince = at;
                            hit = holdMs === 0 || at - runtime.triggerConditionSince >= holdMs;
                        }
                        else {
                            runtime.triggerConditionSince = 0;
                        }
                    }
                    const timeoutMs = Math.max(0, trigger.timeoutMs ?? 0);
                    if (!hit && timeoutMs > 0 && at - runtime.triggerArmedAt >= timeoutMs) {
                        runtime.armed = false;
                        runtime.triggerTimedOut = true;
                        const connection = runtime.connection;
                        runtime.connection = null;
                        runtime.state = "idle";
                        runtime.note = "触发超时（" + String(timeoutMs) + " ms 内未命中）：等待 " + trigger.variable + " "
                            + triggerModeLabel(mode) + " " + String(threshold) + "，当前 " + String(current);
                        this.recorder.stop();
                        if (connection !== null)
                            await connection.close().catch(() => undefined);
                        return;
                    }
                    if (!hit) {
                        const maxPre = Math.max(0, trigger.preTriggerSamples ?? 0);
                        runtime.triggerPreSamples.push({ seq: 0, t: 0, at, values });
                        while (runtime.triggerPreSamples.length > maxPre)
                            runtime.triggerPreSamples.shift();
                        const holdNote = mode === "high" || mode === "low"
                            ? (holdMs > 0 ? " · 保持 " + String(holdMs) + " ms" : "")
                            : "";
                        runtime.note = "等待触发（" + trigger.variable + " " + triggerModeLabel(mode) + " "
                            + String(threshold) + "，当前 " + String(current) + holdNote + "）";
                        this.consecutiveErrors = 0;
                        return;
                    }
                    const triggerAt = at;
                    const maxPre = Math.max(0, trigger.preTriggerSamples ?? 0);
                    const preSamples = runtime.triggerPreSamples.splice(0).slice(-maxPre);
                    runtime.armed = false;
                    runtime.triggeredAt = triggerAt;
                    runtime.triggeredT = 0;
                    runtime.triggerCount += 1;
                    runtime.triggerConditionSince = 0;
                    runtime.triggerTimedOut = false;
                    runtime.startedAt = triggerAt - runtime.pausedTotalMs;
                    runtime.seq = 0;
                    runtime.samples = [];
                    runtime.totalSamples = 0;
                    runtime.dropped = 0;
                    runtime.lastSampleAt = 0;
                    runtime.lastSampleT = 0;
                    runtime.actualIntervalMs = 0;
                    runtime.intervalMinMs = 0;
                    runtime.intervalMaxMs = 0;
                    const recordedPre = [];
                    for (const pre of preSamples) {
                        runtime.seq += 1;
                        const item = { seq: runtime.seq, t: pre.at - triggerAt, at: pre.at, values: pre.values };
                        runtime.samples.push(item);
                        recordedPre.push(item);
                        runtime.totalSamples += 1;
                    }
                    if (recordedPre.length > 0)
                        this.recorder.record(recordedPre);
                    const lastPre = preSamples[preSamples.length - 1];
                    if (lastPre !== undefined) {
                        runtime.lastSampleAt = lastPre.at;
                        runtime.lastSampleT = lastPre.at - triggerAt;
                    }
                    this.consecutiveErrors = 0;
                }
            }
            runtime.seq += 1;
            const sampleT = at - runtime.startedAt - runtime.pausedTotalMs;
            const sample = { seq: runtime.seq, t: sampleT, at, values };
            runtime.samples.push(sample);
            this.recorder.record([sample]);
            runtime.totalSamples += 1;
            while (runtime.samples.length > MAX_BUFFER_SAMPLES) {
                runtime.samples.shift();
                runtime.dropped += 1;
            }
            if (runtime.lastSampleAt > 0) {
                const interval = sampleT - runtime.lastSampleT;
                runtime.actualIntervalMs = interval;
                runtime.intervalMinMs = runtime.intervalMinMs > 0 ? Math.min(runtime.intervalMinMs, interval) : interval;
                runtime.intervalMaxMs = Math.max(runtime.intervalMaxMs, interval);
            }
            runtime.lastSampleAt = at;
            runtime.lastSampleT = sampleT;
            runtime.lastReadMs = Date.now() - started;
            runtime.lastError = firstError;
            runtime.note = firstError === ""
                ? (runtime.mode === "snapshot"
                    ? "Monitor 快照采集中（读取时短暂暂停目标）"
                    : runtime.trigger !== null
                        ? "Monitor 采集中（触发已命中）"
                        : "Monitor 采集中（非侵入读取）")
                : "部分变量解码失败：" + firstError;
            this.consecutiveErrors = 0;
        }
        catch (error) {
            this.consecutiveErrors += 1;
            const message = errorMessage(error);
            const info = classifyMonitorError(message);
            let finalInfo = info;
            runtime.lastError = message;
            runtime.errorCode = info.code;
            runtime.errorLabel = info.label;
            runtime.errorAdvice = info.advice;
            const reconnectable = info.code === "probe-not-connected"
                || info.code === "target-not-identified"
                || info.code === "tcl-not-ready"
                || info.code === "unknown";
            if (reconnectable && runtime.reopen !== null && this.consecutiveErrors <= MAX_CONSECUTIVE_ERRORS) {
                runtime.reconnecting = true;
                runtime.reconnectAttempts = this.consecutiveErrors;
                runtime.note = "读取失败，正在自动重连探针（" + String(this.consecutiveErrors) + "/" + String(MAX_CONSECUTIVE_ERRORS) + "）：" + info.label;
                try {
                    const previous = runtime.connection;
                    if (previous !== null)
                        await previous.close().catch(() => undefined);
                    const fresh = await runtime.reopen();
                    if (runtime.state !== "running") {
                        await fresh.close().catch(() => undefined);
                        return;
                    }
                    runtime.connection = fresh;
                    runtime.backend = fresh.backend;
                    runtime.target = fresh.target;
                    runtime.reconnecting = false;
                    runtime.reconnectAttempts = 0;
                    this.consecutiveErrors = 0;
                    runtime.lastError = "";
                    runtime.errorCode = "";
                    runtime.errorLabel = "";
                    runtime.errorAdvice = "";
                    runtime.note = "探针已重新连接，继续采集";
                    return;
                }
                catch (reconnectError) {
                    const reconnectText = errorMessage(reconnectError);
                    const retryMessage = message + "；重连失败：" + reconnectText;
                    const reconnectInfo = classifyMonitorError(reconnectText);
                    const retryInfo = reconnectInfo.code === "unknown" ? info : reconnectInfo;
                    runtime.lastError = retryMessage;
                    runtime.errorCode = retryInfo.code;
                    runtime.errorLabel = retryInfo.label;
                    runtime.errorAdvice = retryInfo.advice;
                    finalInfo = retryInfo;
                    runtime.note = "重连失败（" + String(this.consecutiveErrors) + "/" + String(MAX_CONSECUTIVE_ERRORS) + "）：" + retryInfo.label;
                    if (this.consecutiveErrors < MAX_CONSECUTIVE_ERRORS)
                        return;
                }
            }
            runtime.reconnecting = false;
            if (this.consecutiveErrors >= MAX_CONSECUTIVE_ERRORS) {
                const connection = runtime.connection;
                runtime.connection = null;
                runtime.state = "idle";
                runtime.armed = false;
                runtime.note = "连续读取失败，Monitor 已停止：" + finalInfo.label + "；" + runtime.lastError + "；建议：" + finalInfo.advice;
                this.recorder.stop();
                if (connection !== null)
                    await connection.close().catch(() => undefined);
            }
            else {
                runtime.note = "读取失败（" + String(this.consecutiveErrors) + "/" + String(MAX_CONSECUTIVE_ERRORS) + "）：" + info.label + "；" + runtime.lastError;
            }
        }
        finally {
            this.tickBusy = false;
            if (runtime.state === "running")
                this.schedule();
        }
    }
}
export const monitorService = new MonitorService();
