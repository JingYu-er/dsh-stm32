/**
 * 设置面板的宿主 API（Web 端）：浏览器插件 lib/client.js 用 fetch 调这里。
 *
 * 为什么走 HTTP 而不是 ctx.remote：面板只要读配置、跑探测、起安装三件事；
 * typert 的 remote 服务要另加一层协议定义与类型生成，对三个按钮的页面不值。
 * 路由由宿主 webServer 服务注册（与 dsh-market 同一做法），客户端相对 document.baseURI
 * 取路径，所以不论部署在根路径还是子路径都能用。
 *
 * 本文件分两层：
 *  - 纯函数（configSnapshot / saveConfig / probeTools / installPlan / 任务登记）—— 可离线单测；
 *  - handleWebApi 按路径分发，输入输出都是普通对象，不碰 Node 的 IncomingMessage。
 * HTTP 适配在 src/index.ts 里，保持极薄。
 */
import { binDirsFromConfig, configReadingDisabled, cubeMxRootsFromConfig, readToolchainConfig, toolchainConfigPath, updateToolchainConfig, } from "../data/toolchain-config.js";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { resolveSearchConfig } from "../data/search-roots.js";
import { buildTargets, probeAll } from "./probe.js";
import { planOrInstallMsys2 } from "./msys2-install.js";
import { EVENT_RING_LIMIT, eventSessionKey, eventSnapshot, subscribeEvents, } from "./event-bus.js";
import { evidencePolicy, evidenceRoot, pruneEvidence } from "./event-log.js";
import { runAssist } from "./assist.js";
import { ensureProjectMarker, readProjectConf, readProjectMarker, readWorkspaceIndex, scanWorkspaceProjects } from "./project-conf.js";
import { resolveProjectLayout } from "./project-layout.js";
import { applyIocPlan, planIocChanges } from "./ioc-plan.js";
import { applyLayoutFix, planLayoutFix } from "./project-repair.js";
import { abortAll, abortCall, listRunning } from "./progress.js";
import { channelTapStatus, setChannelTaps } from "./channel-tap.js";
import { watchRecorder } from "./watch-record.js";
import { dumpRtt, rttStatus, startRttRaw, stopRttRaw } from "./rtt.js";
import { probeRsAvailability, probeRsStatus, startProbeRsRtt, stopProbeRsRtt } from "./probe-rs.js";
import { BACKEND_DESCRIPTORS } from "./backends/registry.js";
import { installClangd, lspStatus } from "./lsp.js";
import { lspDiagnostics, lspRequest, lspServerCapabilities, stopLsp } from "./lsp-client.js";
import { applyWorkspaceEdit } from "./lsp/apply.js";
import { agentOfSession } from "./session-context.js";
import { closeSerial, listPorts, openSerialWith, sendSerial, serialCapabilities, serialStatus, setSerialSignals, } from "./serial.js";
import { activeSourceOf, ensureWavePump, pushWaveText, resetWave, setActiveSource, setWaveCapacity, setWaveProtocol, stopWavePump, subscribeWave, waveLines, wavePending, waveSnapshot, waveSnapshotSince, waveStatus } from "./wave-bridge.js";
import { readWaveRange } from "./wave/range.js";
import { renderWavePng } from "./wave/render.js";
import { WAVE_PROTOCOLS as WAVE_PROTOCOL_NAMES } from "./wave/types.js";
import { readInterrupts, setInterruptPriorities, setInterruptPriority } from "./interrupts.js";
import { readIocSync } from "./ioc-sync.js";
import { addWatches, clearWatches, listWatches, removeWatches } from "./watch-admin.js";
import { buildFromPanel, flashFromPanel } from "./panel-actions.js";
import { readSourceSlice } from "./source-slice.js";
import { browseFolders, createProjectEntry, deleteProjectEntry, listProjectFiles, readExternalFile, readProjectFile, readProjectFileRaw, renameProjectEntry, resolveProjectReveal, writeProjectFile } from "./file-tree.js";
import { pickFolderNative } from "./folder-picker.js";
import { revealInExplorer } from "./explorer.js";
import { readProbeInfo } from "./probe-info.js";
import { liveProbeChoice, probeSelectorFor } from "./doctor.js";
import { writeProbeSelection } from "../data/probe-selection.js";
import { debugSessions } from "./debug-session.js";
import { monitorService } from "./monitor/service.js";
import { PROJECT_FLOW_VERSION, readProjectFlow, writeProjectFlow } from "./flow-store.js";
import { PROJECT_DASHBOARD_VERSION, readProjectDashboard, writeProjectDashboard } from "./dashboard-store.js";
import { monitorAccess } from "./monitor/access.js";
import { readIocChip, readSvdTree } from "./svd-tree.js";
import { lineFromChip } from "../data/svd.js";
import { ensureDataAsset, ensureDeviceFactsFor, svdRelForLine, usesLegacyAssetOverride } from "./data-assets.js";
import { readClockTree } from "./clocks.js";
import { readArtifacts } from "./artifacts.js";
import { decodeFault, groupFaults } from "./fault-hints.js";
import { readIocDiff, readIocKeysForPin, restoreAllIocKeys, restoreIocKey, saveIocSnapshot } from "./ioc-diff.js";
import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { readPinout } from "./pinout.js";
import { findRootSchematic, readSchematic } from "./schematic/model.js";
import { checkSchematic } from "./schematic/checks.js";
import { runSchematicReview } from "./schematic/review.js";
import { findIocFile } from "./generate.js";
import { handleChatApi } from "./chat-api.js";
import { bleScanStatus, scanBleDevices, startBleScan, stopBleScan } from "./bluetooth-ble.js";
import { btConnect, btDisconnect, btStatus } from "./bluetooth-ble-client.js";
import { closeWifi, openWifi, wifiStatus } from "./wifi.js";
function envOf(deps) {
    return deps.env ?? process.env;
}
function describeError(error) {
    return error instanceof Error ? error.message : String(error);
}
/** 只留非空字符串，顺带去重；用于面板传来的目录数组。null 表示不是字符串数组。 */
function stringList(value) {
    if (value === undefined || value === null)
        return [];
    if (!Array.isArray(value))
        return null;
    const out = [];
    for (const item of value) {
        if (typeof item !== "string")
            return null;
        const trimmed = item.trim();
        if (trimmed === "")
            continue;
        if (!out.includes(trimmed))
            out.push(trimmed);
    }
    return out;
}
/** pacman 包名不允许以 - 开头：那会被当成选项，等于把安装变成任意标志注入。 */
function packageList(value) {
    const list = stringList(value);
    if (list === null)
        return { ok: false, packages: [], error: "packages 必须是字符串数组" };
    for (const name of list) {
        if (name.startsWith("-"))
            return { ok: false, packages: [], error: "包名不能以 - 开头：" + name };
        if (/[\s"'|&;<>]/u.test(name))
            return { ok: false, packages: [], error: "包名里有空白或 shell 特殊字符：" + name };
    }
    return { ok: true, packages: list, error: "" };
}
/** 面板打开时读取一次：配置内容，以及据此推导的 binDirs / CubeMX 根。 */
export function configSnapshot(env = process.env) {
    const read = readToolchainConfig(env);
    return {
        ok: read.config !== null,
        path: read.path,
        exists: read.exists,
        readingDisabled: configReadingDisabled(env),
        errors: [...read.errors],
        config: read.config,
        binDirs: binDirsFromConfig(read.config),
        cubeMxRoots: cubeMxRootsFromConfig(read.config),
    };
}
/**
 * 保存面板上改过的字段。
 * 只接受认识的键，每个键都能单独缺省（缺省 = 保留原值），这样前端可以只发 diff。
 */
export function saveConfig(payload, env = process.env) {
    if (payload === null || typeof payload !== "object" || Array.isArray(payload)) {
        return { ok: false, error: "请求体必须是 JSON 对象", path: toolchainConfigPath(env), config: null };
    }
    const patch = {};
    for (const key of ["msys64", "cubeMxRoot"]) {
        const value = payload[key];
        if (value === undefined)
            continue;
        if (typeof value !== "string") {
            return { ok: false, error: key + " 必须是字符串", path: toolchainConfigPath(env), config: null };
        }
        patch[key] = value.trim();
    }
    if (payload["binDirs"] !== undefined) {
        const binDirs = stringList(payload["binDirs"]);
        if (binDirs === null) {
            return { ok: false, error: "binDirs 必须是字符串数组", path: toolchainConfigPath(env), config: null };
        }
        patch.binDirs = binDirs;
    }
    if (payload["packages"] !== undefined) {
        const packages = packageList(payload["packages"]);
        if (!packages.ok) {
            return { ok: false, error: packages.error, path: toolchainConfigPath(env), config: null };
        }
        patch.packages = packages.packages;
    }
    if (Object.keys(patch).length === 0) {
        return {
            ok: false,
            error: "没有要保存的字段（msys64 / binDirs / packages / cubeMxRoot）",
            path: toolchainConfigPath(env),
            config: null,
        };
    }
    const written = updateToolchainConfig(patch, env);
    const read = readToolchainConfig(env);
    return { ok: written.ok, error: written.error, path: written.path, config: read.config };
}
/** build 的 gcc/cmake/ninja 才算必需；CubeMX 两项是可选能力。 */
export function capabilitiesOf(tools) {
    const has = (id) => tools.some((tool) => tool.id === id && tool.found);
    return {
        build: has("gcc") && has("cmake") && has("ninja"),
        flash: has("openocd"),
        debug: has("openocd") && has("gdb"),
        generate: has("cubemx") && has("cubemx-java"),
    };
}
export function summarizeProbe(results, config) {
    const capabilities = capabilitiesOf(results);
    const missingRequired = results.filter((item) => item.required && !item.found).map((item) => item.label);
    const found = results.filter((item) => item.found).length;
    const message = missingRequired.length === 0
        ? "工具链就绪：" + String(found) + "/" + String(results.length) + " 项可用，可以编译 / 烧录 / 调试"
        : "缺 " + missingRequired.join("、") + "：编译 / 烧录 / 调试会失败（CubeMX 两项只影响生成代码）";
    return {
        ok: missingRequired.length === 0,
        binDirs: config.binDirs,
        cubeMxRoots: config.cubeMxRoots,
        capabilities,
        missingRequired,
        tools: [...results],
        message,
    };
}
/** 面板点「探测工具链」：显式入参 > 环境变量 > 配置文件 > 默认值 + 自动发现。 */
export async function probeTools(payload, deps) {
    const overrides = {};
    if (payload["binDirs"] !== undefined) {
        const binDirs = stringList(payload["binDirs"]);
        if (binDirs === null)
            return { ok: false, error: "binDirs 必须是字符串数组", summary: null };
        if (binDirs.length > 0)
            overrides.binDirs = binDirs;
    }
    if (payload["cubeMxRoot"] !== undefined) {
        if (typeof payload["cubeMxRoot"] !== "string") {
            return { ok: false, error: "cubeMxRoot 必须是字符串", summary: null };
        }
        const root = payload["cubeMxRoot"].trim();
        if (root !== "")
            overrides.cubeMxRoots = [root];
    }
    const config = resolveSearchConfig(envOf(deps), overrides);
    const targets = buildTargets(config);
    const options = deps.signal === undefined ? {} : { signal: deps.signal };
    const results = await probeAll(deps.subprocess, targets, config, options);
    return {
        ok: true,
        error: "",
        summary: summarizeProbe(results, { binDirs: [...config.binDirs], cubeMxRoots: [...config.cubeMxRoots] }),
    };
}
const INSTALL_LOG_LIMIT = 200;
const installTasks = new Map();
let installSeq = 0;
function newInstallTask() {
    installSeq += 1;
    const id = "install-" + String(Date.now()) + "-" + String(installSeq);
    const task = { id, status: "running", startedAt: Date.now(), finishedAt: 0, lines: [], result: null, error: "" };
    installTasks.set(id, task);
    return task;
}
function appendLine(task, line) {
    task.lines.push(line);
    if (task.lines.length > INSTALL_LOG_LIMIT)
        task.lines.splice(0, task.lines.length - INSTALL_LOG_LIMIT);
}
export function installTaskState(taskId) {
    const task = installTasks.get(taskId);
    if (task === undefined)
        return null;
    const result = task.result;
    const message = task.status === "running"
        ? "正在安装：步骤在跑，日志往下滚。"
        : task.error !== ""
            ? task.error
            : result === null
                ? ""
                : result.message;
    return {
        taskId: task.id,
        status: task.status,
        lines: [...task.lines],
        message,
        steps: result === null
            ? []
            : result.steps.map((step) => ({ id: step.id, label: step.label, status: step.status, detail: step.detail })),
        ok: result === null ? false : result.ok,
        durationMs: (task.finishedAt === 0 ? Date.now() : task.finishedAt) - task.startedAt,
    };
}
/** 计划模式：只算大小与步骤，零副作用（不下载、不建目录、不写注册表）。 */
export async function installPlan(payload, deps) {
    const request = {
        mode: "plan",
        writePath: payload["writePath"] !== false,
    };
    if (payload["targetDir"] !== undefined) {
        if (typeof payload["targetDir"] !== "string")
            return { ok: false, error: "targetDir 必须是字符串", plan: null };
        request.targetDir = payload["targetDir"].trim();
    }
    if (payload["packages"] !== undefined) {
        const packages = packageList(payload["packages"]);
        if (!packages.ok)
            return { ok: false, error: packages.error, plan: null };
        if (packages.packages.length > 0)
            request.packages = packages.packages;
    }
    if (deps.signal !== undefined)
        request.signal = deps.signal;
    try {
        const plan = await planOrInstallMsys2(deps.subprocess, request, envOf(deps));
        return { ok: true, error: "", plan };
    }
    catch (error) {
        return { ok: false, error: "出计划失败：" + describeError(error), plan: null };
    }
}
/** 真装：立刻返回 taskId，安装跑在后台，面板轮询 install/state。 */
export function installStart(payload, deps) {
    if (payload["confirm"] !== true) {
        return { ok: false, error: "真装必须带 confirm:true（面板上要先点确认）", taskId: "" };
    }
    const request = { mode: "install", writePath: payload["writePath"] !== false };
    if (payload["targetDir"] !== undefined) {
        if (typeof payload["targetDir"] !== "string")
            return { ok: false, error: "targetDir 必须是字符串", taskId: "" };
        request.targetDir = payload["targetDir"].trim();
    }
    if (payload["packages"] !== undefined) {
        const packages = packageList(payload["packages"]);
        if (!packages.ok)
            return { ok: false, error: packages.error, taskId: "" };
        if (packages.packages.length > 0)
            request.packages = packages.packages;
    }
    if (deps.signal !== undefined)
        request.signal = deps.signal;
    const task = newInstallTask();
    const env = envOf(deps);
    appendLine(task, "开始安装：" + new Date(task.startedAt).toLocaleTimeString());
    void planOrInstallMsys2(deps.subprocess, { ...request, onProgress: (line) => appendLine(task, line) }, env)
        .then((result) => {
        task.result = result;
        task.status = result.ok ? "done" : "failed";
        task.error = result.ok ? "" : result.message;
        appendLine(task, result.message);
    })
        .catch((error) => {
        task.status = "failed";
        task.error = "安装异常终止：" + describeError(error);
        appendLine(task, task.error);
    })
        .finally(() => {
        task.finishedAt = Date.now();
        if (installTasks.size > 20) {
            const oldest = [...installTasks.values()]
                .sort((left, right) => left.startedAt - right.startedAt)
                .slice(0, installTasks.size - 20);
            for (const item of oldest)
                installTasks.delete(item.id);
        }
    });
    return { ok: true, error: "", taskId: task.id };
}
/* ---------------------------- 分发 ---------------------------- */
let preferredBackend = "auto";
export const WEB_API_PREFIX = "/dsh-stm32/api";
/** 工程类接口缺 projectDir 时的统一提示：不再回落到进程工作目录（S84）。 */
const PROJECT_DIR_REQUIRED = "projectDir 不能为空：从工具栏「工程」下拉里选一个，或先打开调试会话";
/**
 * 会话工作目录解析器（S84）：宿主 `workingDirectory` 服务由 `src/index.ts` 注入。
 * 面板没传 projectDir 时先问它，避免把插件进程的 profile 目录当成工程。
 */
let sessionWorkspaceResolver = null;
export function setSessionWorkspaceResolver(resolver) {
    sessionWorkspaceResolver = resolver;
}
/**
 * 请求会话对应的 agent id（S91）：调试会话记的是启动它的 agent id，
 * 面板请求带的是会话 id，两者要对上才允许看／改这条调试会话。
 */
function callerAgentIdOf(sessionId) {
    if (sessionId === "")
        return "";
    const agent = agentOfSession(sessionId);
    if (agent === undefined || agent === null)
        return "";
    return typeof agent.id === "string" ? agent.id : "";
}
/**
 * 调试会话归属判定（S91）：owner 是启动它的 agent id，请求里带的是会话 id。
 * 两边都查得到且不相等才算「别人的」；查不到时不拦，保持老行为。
 */
export function debugSessionForeign(sessionId, owner) {
    if (sessionId === "" || owner === "")
        return false;
    const mine = callerAgentIdOf(sessionId);
    if (mine === "")
        return false;
    return owner !== mine;
}
/** 当前调试会话是否属于另一条会话：是则面板不能把它当成自己的。 */
function isForeignDebugSession(sessionId) {
    return debugSessionForeign(sessionId, debugSessions.status().owner);
}
/** 模块加载时刻：用来判断运行中的进程是不是本次构建后的实例。 */
const PLUGIN_STARTED_AT = Date.now();
/**
 * 插件自检：版本、lib 构建时间、路由数。
 *
 * 面板拿到这三个值就能回答「页面功能是不是已经生效」——路由数是本次注册的数量，
 * 旧进程加载的是旧 lib，路由数与构建时间都会停在重启之前。
 */
function pluginSelfCheck() {
    let version = "";
    let libMtimeMs = 0;
    try {
        const text = readFileSync(new URL("../../package.json", import.meta.url), "utf8");
        version = String(JSON.parse(text).version ?? "");
    }
    catch {
        version = "";
    }
    try {
        libMtimeMs = statSync(fileURLToPath(import.meta.url)).mtimeMs;
    }
    catch {
        libMtimeMs = 0;
    }
    return { version, libMtimeMs, startedAt: PLUGIN_STARTED_AT, routeCount: WEB_API_PATHS.length };
}
/** 右栏读本会话历史（S242）。 */
export const CHAT_EVENTS_PATH = WEB_API_PREFIX + "/chat/events";
/** 右栏把消息交给同一条会话（S242）。 */
export const CHAT_SEND_PATH = WEB_API_PREFIX + "/chat/send";
/** 面板要的静态文件（S249）：CodeMirror 6 的打包产物从这里取。 */
export const STATIC_PATH = WEB_API_PREFIX + "/static";
export const WEB_API_PATHS = [
    WEB_API_PREFIX + "/config",
    WEB_API_PREFIX + "/config/save",
    WEB_API_PREFIX + "/probe",
    WEB_API_PREFIX + "/install/plan",
    WEB_API_PREFIX + "/install/start",
    WEB_API_PREFIX + "/install/state",
    WEB_API_PREFIX + "/events",
    WEB_API_PREFIX + "/status",
    WEB_API_PREFIX + "/debug",
    WEB_API_PREFIX + "/debug/breakpoints",
    WEB_API_PREFIX + "/pinout",
    WEB_API_PREFIX + "/clocks",
    WEB_API_PREFIX + "/faults",
    WEB_API_PREFIX + "/artifacts",
    WEB_API_PREFIX + "/evidence",
    WEB_API_PREFIX + "/replay",
    WEB_API_PREFIX + "/evidence/prune",
    WEB_API_PREFIX + "/ioc-diff",
    WEB_API_PREFIX + "/ioc-diff/save",
    WEB_API_PREFIX + "/ioc-diff/restore",
    WEB_API_PREFIX + "/ioc-diff/restore-all",
    WEB_API_PREFIX + "/ioc-keys",
    WEB_API_PREFIX + "/ioc/entry",
    WEB_API_PREFIX + "/abort",
    WEB_API_PREFIX + "/channels",
    WEB_API_PREFIX + "/channels/start",
    WEB_API_PREFIX + "/channels/stop",
    WEB_API_PREFIX + "/monitor/symbols",
    WEB_API_PREFIX + "/monitor/state",
    WEB_API_PREFIX + "/monitor/start",
    WEB_API_PREFIX + "/monitor/pause",
    WEB_API_PREFIX + "/monitor/resume",
    WEB_API_PREFIX + "/monitor/stop",
    WEB_API_PREFIX + "/monitor/clear",
    WEB_API_PREFIX + "/monitor/probe-test",
    WEB_API_PREFIX + "/monitor/targets",
    WEB_API_PREFIX + "/monitor/write",
    WEB_API_PREFIX + "/monitor/writes",
    WEB_API_PREFIX + "/monitor/record",
    WEB_API_PREFIX + "/monitor/record/start",
    WEB_API_PREFIX + "/monitor/record/stop",
    WEB_API_PREFIX + "/monitor/recordings",
    WEB_API_PREFIX + "/monitor/recording",
    WEB_API_PREFIX + "/monitor/flow",
    WEB_API_PREFIX + "/monitor/dashboard",
    WEB_API_PREFIX + "/canvas/flow",
    WEB_API_PREFIX + "/canvas/dashboard",
    WEB_API_PREFIX + "/watch-recording",
    WEB_API_PREFIX + "/watch-recording/start",
    WEB_API_PREFIX + "/watch-recording/stop",
    WEB_API_PREFIX + "/serial/send",
    WEB_API_PREFIX + "/debug/touch",
    WEB_API_PREFIX + "/debug/stop",
    WEB_API_PREFIX + "/debug/session",
    WEB_API_PREFIX + "/debug/eval",
    WEB_API_PREFIX + "/interrupts",
    WEB_API_PREFIX + "/interrupts/priority",
    WEB_API_PREFIX + "/interrupts/priorities",
    WEB_API_PREFIX + "/ioc-sync",
    WEB_API_PREFIX + "/watch",
    WEB_API_PREFIX + "/rtt/start",
    WEB_API_PREFIX + "/rtt/stop",
    WEB_API_PREFIX + "/rtt/status",
    WEB_API_PREFIX + "/debug/backends",
    WEB_API_PREFIX + "/svd/tree",
    WEB_API_PREFIX + "/debug/backend",
    WEB_API_PREFIX + "/lsp/status",
    WEB_API_PREFIX + "/lsp/install",
    WEB_API_PREFIX + "/lsp/request",
    WEB_API_PREFIX + "/lsp/apply-workspace-edit",
    WEB_API_PREFIX + "/lsp/diagnostics",
    WEB_API_PREFIX + "/lsp/stop",
    WEB_API_PREFIX + "/build",
    WEB_API_PREFIX + "/projects",
    WEB_API_PREFIX + "/flash",
    WEB_API_PREFIX + "/source",
    WEB_API_PREFIX + "/files",
    WEB_API_PREFIX + "/files/op",
    WEB_API_PREFIX + "/folders",
    WEB_API_PREFIX + "/folders/pick",
    CHAT_EVENTS_PATH,
    CHAT_SEND_PATH,
    WEB_API_PREFIX + "/file",
    /* 选区只读直答（S279）：POST /assist，一次请求一次回答，不写盘。 */
    WEB_API_PREFIX + "/assist",
    /* 代码区的编辑器内核（S249）：exact 路由 + ?path=，不依赖 host 的 prefix 路由。 */
    STATIC_PATH,
    WEB_API_PREFIX + "/probe-info",
    WEB_API_PREFIX + "/probe-select",
    WEB_API_PREFIX + "/serial",
    WEB_API_PREFIX + "/serial/ports",
    WEB_API_PREFIX + "/bluetooth/devices",
    WEB_API_PREFIX + "/bluetooth/ble/scan",
    WEB_API_PREFIX + "/bluetooth/ble/scan/start",
    WEB_API_PREFIX + "/bluetooth/ble/scan/status",
    WEB_API_PREFIX + "/bluetooth/ble/scan/stop",
    WEB_API_PREFIX + "/bluetooth/ble/connect",
    WEB_API_PREFIX + "/bluetooth/ble/disconnect",
    WEB_API_PREFIX + "/bluetooth/ble/status",
    WEB_API_PREFIX + "/wifi/open",
    WEB_API_PREFIX + "/wifi/close",
    WEB_API_PREFIX + "/wifi/status",
    WEB_API_PREFIX + "/serial/open",
    WEB_API_PREFIX + "/serial/close",
    WEB_API_PREFIX + "/serial/signals",
    WEB_API_PREFIX + "/serial/capabilities",
    WEB_API_PREFIX + "/wave/stream",
    WEB_API_PREFIX + "/wave/status",
    WEB_API_PREFIX + "/wave/reset",
    WEB_API_PREFIX + "/wave/range",
    WEB_API_PREFIX + "/wave/action",
    WEB_API_PREFIX + "/schematic",
    WEB_API_PREFIX + "/schematic/review",
    // 板图要单独登记：host 只给 WEB_API_PATHS 里的路径注册 handler，没登记就是 404。
    // 器件搜索也要单独登记（S163）：GET /ecad/parts?q=… 直接查立创，不依赖工程。
    WEB_API_PREFIX + "/layout",
];
/** 证据文件最多列这么多条，面板只用来挑一个回放。 */
const EVIDENCE_FILE_LIMIT = 200;
/** 单个证据文件的读取上限：超出说明这个文件不该在面板里打开。 */
const REPLAY_MAX_BYTES = 8 * 1024 * 1024;
/** 一次回放最多载入多少条事件，与环形缓冲同量级。 */
const REPLAY_MAX_EVENTS = 5000;
/** 列证据目录下的 .jsonl，按修改时间倒序；最深到「日期 / 会话 / 文件」这一层。 */
/** 证据文件的分组键：`<日期>/<会话键>/events-….jsonl` 里的会话键。 */
export function evidenceSessionKey(filePath) {
    const parts = filePath.split("/");
    return parts.length >= 3 ? parts[1] ?? "" : "";
}
/**
 * 按会话把证据文件分组（S48）。
 *
 * 目录结构已经是「日期/会话/文件」，列表却把 200 个文件平铺出来，找某个会话
 * 要自己筛。分组只做展示，文件路径仍是唯一标识。
 */
export function groupEvidenceFiles(files) {
    const groups = new Map();
    for (const file of files) {
        const key = evidenceSessionKey(file.path);
        const found = groups.get(key);
        if (found === undefined) {
            groups.set(key, { key, bytes: file.size, latestMs: file.mtimeMs, files: [file] });
            continue;
        }
        found.bytes += file.size;
        found.latestMs = Math.max(found.latestMs, file.mtimeMs);
        found.files.push(file);
    }
    return Array.from(groups.values()).sort((left, right) => right.latestMs - left.latestMs || left.key.localeCompare(right.key));
}
async function listEvidenceFiles(root) {
    const found = [];
    const walk = async (dir, prefix, depth) => {
        if (found.length >= EVIDENCE_FILE_LIMIT || depth > 3)
            return;
        let entries;
        try {
            entries = await readdir(dir, { withFileTypes: true });
        }
        catch {
            return;
        }
        for (const entry of entries) {
            if (found.length >= EVIDENCE_FILE_LIMIT)
                return;
            const relative = prefix === "" ? entry.name : prefix + "/" + entry.name;
            if (entry.isDirectory()) {
                await walk(join(dir, entry.name), relative, depth + 1);
                continue;
            }
            if (!entry.isFile() || !entry.name.endsWith(".jsonl"))
                continue;
            try {
                const info = await stat(join(dir, entry.name));
                found.push({ path: relative, size: info.size, mtimeMs: info.mtimeMs });
            }
            catch {
                // 单个文件读不到就跳过，不影响其余条目。
            }
        }
    };
    await walk(resolve(root), "", 1);
    found.sort((left, right) => right.mtimeMs - left.mtimeMs);
    return found.slice(0, EVIDENCE_FILE_LIMIT);
}
/** 把相对路径钉在证据目录内：绝对路径、`..` 与非 .jsonl 一律拒绝。 */
function evidenceTarget(root, relative) {
    const trimmed = relative.trim();
    if (trimmed === "" || !trimmed.endsWith(".jsonl"))
        return null;
    const base = resolve(root);
    const target = resolve(base, trimmed);
    if (target === base || !target.startsWith(base + sep))
        return null;
    return target;
}
/** 逐行解析 jsonl，只收形状完整的事件；坏行计入 skipped 不抛。 */
function parseEvidence(text) {
    const events = [];
    let skipped = 0;
    for (const line of text.split(/\r?\n/u)) {
        const trimmed = line.trim();
        if (trimmed === "")
            continue;
        if (events.length >= REPLAY_MAX_EVENTS) {
            skipped += 1;
            continue;
        }
        try {
            const parsed = JSON.parse(trimmed);
            if (parsed === null || typeof parsed !== "object") {
                skipped += 1;
                continue;
            }
            const item = parsed;
            if (typeof item["seq"] !== "number" ||
                typeof item["time"] !== "string" ||
                typeof item["kind"] !== "string" ||
                typeof item["status"] !== "string" ||
                typeof item["summary"] !== "string") {
                skipped += 1;
                continue;
            }
            events.push(item);
        }
        catch {
            skipped += 1;
        }
    }
    events.sort((left, right) => left.seq - right.seq);
    return { events, skipped };
}
function ok(body) {
    return { status: 200, body: { ok: true, ...body } };
}
function fail(status, error) {
    return { status, body: { ok: false, error } };
}
function parseJsonBody(text) {
    if (text.trim() === "")
        return { ok: true, value: {}, error: "" };
    try {
        const parsed = JSON.parse(text);
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
            return { ok: false, value: {}, error: "请求体必须是 JSON 对象" };
        }
        return { ok: true, value: parsed, error: "" };
    }
    catch (error) {
        return { ok: false, value: {}, error: "请求体不是合法 JSON：" + describeError(error) };
    }
}
/**
 * 按路径分发。input.body 是原始文本（适配层读好的），input.query 已解析成普通对象。
 * 未知路径 404、方法不对 405：面板出错时能立刻看出是哪一层的问题。
 */
export async function handleWebApi(input) {
    const method = input.method.toUpperCase();
    const path = input.path.replace(/\/+$/u, "");
    // 请求里的会话 id 决定用哪条会话的工作目录（S91）。缺省或查不到时解析为空串，
    // 由路由回 400 说明缺什么——不回落到「最近一个 agent」或进程工作目录，
    // 否则在别的工作区打开调试台会看到本工作区的工程。
    const requestSession = typeof (input.query ?? {})["session"] === "string"
        ? (input.query ?? {})["session"].trim()
        : "";
    let sessionDir = "";
    if (sessionWorkspaceResolver !== null && requestSession !== "") {
        try {
            sessionDir = (await sessionWorkspaceResolver(requestSession)).trim();
        }
        catch {
            sessionDir = "";
        }
    }
    // 兜底顺序（S91）：显式 projectDir → 本会话工作目录 → 空（由路由回 400）。
    const withProject = (raw) => {
        const trimmed = raw.trim();
        if (trimmed !== "")
            return trimmed;
        return sessionDir;
    };
    /**
     * 程序目录（S95）：工程根可能把程序放在 `program/` 或 `firmware/` 下。
     *
     * 读 `.ioc`、跑构建、烧录都应以程序目录为准；工程根仍用于「选工程」与原理图。
     */
    const firmwareProject = (raw) => {
        const root = withProject(raw);
        if (root === "")
            return "";
        return resolveProjectLayout(root).firmwareDir;
    };
    // 会话聊天（S242）：GET 读、POST 写，方法语义由 chat-api 自己判，不走下面的单动词规则。
    const chatRoutes = [CHAT_EVENTS_PATH, CHAT_SEND_PATH];
    if (chatRoutes.indexOf(path) >= 0) {
        const result = await handleChatApi({
            method,
            route: path.slice((WEB_API_PREFIX + "/chat").length),
            query: typeof (input.query ?? {})["sessionId"] === "string" ? "sessionId=" + encodeURIComponent((input.query ?? {})["sessionId"]) : "",
            body: input.body ?? "",
            deps: input.deps.chat,
        });
        return result;
    }
    const query = input.query ?? {};
    const monitorSession = requestSession;
    const monitorDenied = () => fail(409, "探针正由另一个会话控制（只读查看）：请先在控制会话停止 Monitor");
    const monitorCanControl = () => monitorAccess.canControl(monitorSession);
    const needsBody = path !== WEB_API_PREFIX + "/config" &&
        path !== WEB_API_PREFIX + "/install/state" &&
        path !== WEB_API_PREFIX + "/status" &&
        path !== WEB_API_PREFIX + "/debug" &&
        path !== WEB_API_PREFIX + "/channels" &&
        path !== WEB_API_PREFIX + "/monitor/symbols" &&
        path !== WEB_API_PREFIX + "/monitor/state" &&
        path !== WEB_API_PREFIX + "/monitor/writes" &&
        path !== WEB_API_PREFIX + "/monitor/record" &&
        path !== WEB_API_PREFIX + "/monitor/recordings" &&
        path !== WEB_API_PREFIX + "/monitor/recording" &&
        path !== WEB_API_PREFIX + "/monitor/flow" &&
        path !== WEB_API_PREFIX + "/monitor/dashboard" &&
        path !== WEB_API_PREFIX + "/canvas/flow" &&
        path !== WEB_API_PREFIX + "/canvas/dashboard" &&
        path !== WEB_API_PREFIX + "/pinout" &&
        path !== WEB_API_PREFIX + "/clocks" &&
        path !== WEB_API_PREFIX + "/faults" &&
        path !== WEB_API_PREFIX + "/artifacts" &&
        path !== WEB_API_PREFIX + "/evidence" &&
        path !== WEB_API_PREFIX + "/replay" &&
        path !== WEB_API_PREFIX + "/ioc-diff" &&
        path !== WEB_API_PREFIX + "/ioc-keys" &&
        path !== WEB_API_PREFIX + "/watch-recording" &&
        path !== WEB_API_PREFIX + "/interrupts" &&
        path !== WEB_API_PREFIX + "/ioc-sync" &&
        path !== WEB_API_PREFIX + "/source" &&
        path !== WEB_API_PREFIX + "/files" &&
        path !== WEB_API_PREFIX + "/folders" &&
        path !== WEB_API_PREFIX + "/probe-info" &&
        path !== WEB_API_PREFIX + "/serial" &&
        path !== WEB_API_PREFIX + "/serial/ports" &&
        path !== WEB_API_PREFIX + "/schematic" &&
        path !== WEB_API_PREFIX + "/ecad" &&
        path !== WEB_API_PREFIX + "/ecad/pcb" &&
        path !== WEB_API_PREFIX + "/ecad/bom" &&
        path !== WEB_API_PREFIX + "/ecad/stackup" &&
        path !== WEB_API_PREFIX + "/ecad/emc" &&
        path !== WEB_API_PREFIX + "/ecad/links" &&
        path !== WEB_API_PREFIX + "/ecad/gerber" &&
        path !== WEB_API_PREFIX + "/ecad/render3d" &&
        path !== WEB_API_PREFIX + "/ecad/swap" &&
        path !== WEB_API_PREFIX + "/ecad/power" &&
        path !== WEB_API_PREFIX + "/ecad/brief" &&
        path !== WEB_API_PREFIX + "/ecad/impedance" &&
        path !== WEB_API_PREFIX + "/ecad/netgate" &&
        path !== WEB_API_PREFIX + "/ecad/mech" &&
        path !== WEB_API_PREFIX + "/ecad/parts" &&
        path !== WEB_API_PREFIX + "/ecad/ipc" &&
        path !== WEB_API_PREFIX + "/projects";
    // 一路径两动词的接口：GET 读、POST 改（S191：以前 /watch 的 GET 被 needsBody 挡成 405）。
    const dualVerb = path === WEB_API_PREFIX + "/rtt/status" ||
        path === WEB_API_PREFIX + "/watch" ||
        path === WEB_API_PREFIX + "/monitor/flow" ||
        path === WEB_API_PREFIX + "/monitor/dashboard" ||
        path === WEB_API_PREFIX + "/canvas/flow" ||
        path === WEB_API_PREFIX + "/canvas/dashboard" ||
        path === WEB_API_PREFIX + "/bluetooth/ble/scan" ||
        path === WEB_API_PREFIX + "/bluetooth/ble/scan/status" ||
        path === WEB_API_PREFIX + "/bluetooth/ble/disconnect" ||
        path === WEB_API_PREFIX + "/bluetooth/ble/status" ||
        path === WEB_API_PREFIX + "/bluetooth/devices" ||
        path === WEB_API_PREFIX + "/file" ||
        path === WEB_API_PREFIX + "/ecad/brief" ||
        path === WEB_API_PREFIX + "/ecad/mech" ||
        path === WEB_API_PREFIX + "/ecad/impedance" ||
        path === WEB_API_PREFIX + "/lsp/status" ||
        /* 只读，但按 needsBody 走会被通用动词门挡成 405（S391）：面板一直用 GET 拉诊断。 */
        path === WEB_API_PREFIX + "/lsp/diagnostics" ||
        path === WEB_API_PREFIX + "/lsp/request" ||
        path === WEB_API_PREFIX + "/lsp/apply-workspace-edit" ||
        path === WEB_API_PREFIX + "/lsp/stop" ||
        path === WEB_API_PREFIX + "/ecad/swap";
    if (!dualVerb && needsBody && method !== "POST") {
        return fail(405, "这个接口只接受 POST");
    }
    else if (!dualVerb && !needsBody && method !== "GET") {
        return fail(405, "这个接口只接受 GET");
    }
    const twoVerb = dualVerb && method === "POST";
    const parsed = needsBody || twoVerb ? parseJsonBody(input.body ?? "") : { ok: true, value: {}, error: "" };
    if (!parsed.ok)
        return fail(400, parsed.error);
    const env = envOf(input.deps);
    if (path === WEB_API_PREFIX + "/config") {
        return ok({ snapshot: configSnapshot(env) });
    }
    if (path === WEB_API_PREFIX + "/config/save") {
        const saved = saveConfig(parsed.value, env);
        if (!saved.ok)
            return fail(400, saved.error);
        return ok({ path: saved.path, config: saved.config, snapshot: configSnapshot(env) });
    }
    if (path === WEB_API_PREFIX + "/probe") {
        try {
            const probed = await probeTools(parsed.value, input.deps);
            if (!probed.ok)
                return fail(400, probed.error);
            return ok({ summary: probed.summary });
        }
        catch (error) {
            return fail(500, "探测失败：" + describeError(error));
        }
    }
    if (path === WEB_API_PREFIX + "/install/plan") {
        const planned = await installPlan(parsed.value, input.deps);
        if (!planned.ok)
            return fail(400, planned.error);
        return ok({ plan: planned.plan });
    }
    if (path === WEB_API_PREFIX + "/install/start") {
        const started = installStart(parsed.value, input.deps);
        if (!started.ok)
            return fail(400, started.error);
        return ok({ taskId: started.taskId });
    }
    if (path === WEB_API_PREFIX + "/install/state") {
        const taskId = query["taskId"] ?? "";
        if (taskId === "")
            return fail(400, "缺少 taskId");
        const state = installTaskState(taskId);
        if (state === null)
            return fail(404, "没有这个安装任务：" + taskId);
        return ok({ state });
    }
    if (path === WEB_API_PREFIX + "/debug") {
        // 调试面板用：当前调试会话、断点与观察点预算、剩余租约。只读，不碰探针。
        const report = debugSessions.status();
        if (isForeignDebugSession(requestSession)) {
            // 别的会话在调试：这条会话的面板看不到它的工程与输出，避免跨会话串信息（S91）。
            return ok({
                debug: {
                    active: false,
                    sessionId: "",
                    port: 0,
                    tclPort: 0,
                    projectDir: "",
                    elfPath: "",
                    remainingMs: 0,
                    idleTtlMs: 0,
                    hardTtlMs: 0,
                    breakpoints: [],
                    watchpoints: [],
                    hits: [],
                    outputs: [],
                    foreign: true,
                    stop: { seq: 0, running: false, stop: null },
                    message: "调试会话由另一条会话启动，这条会话看不到它的工程与输出",
                },
            });
        }
        return ok({
            debug: {
                active: report.active,
                sessionId: report.sessionId,
                port: report.port,
                tclPort: report.tclPort,
                projectDir: report.projectDir,
                elfPath: report.elfPath,
                remainingMs: report.remainingMs,
                idleTtlMs: report.idleTtlMs,
                hardTtlMs: report.hardTtlMs,
                breakpoints: report.breakpoints,
                watchpoints: report.watchpoints,
                hits: debugSessions.hitHistory(),
                outputs: debugSessions.recentTraces(),
                stop: debugSessions.stopState(),
                message: report.message,
            },
        });
    }
    if (path === WEB_API_PREFIX + "/source") {
        // 源码片段：只读工程目录内的文件，给「文件:行」补上下文。
        // 源码在程序目录下（program/Core、fw/Core），不是工程根（S129）。
        const projectDir = firmwareProject(typeof query["projectDir"] === "string" ? query["projectDir"] : "");
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const file = typeof query["file"] === "string" ? query["file"] : "";
        const line = Number.parseInt(typeof query["line"] === "string" ? query["line"] : "", 10);
        const context = Number.parseInt(typeof query["context"] === "string" ? query["context"] : "3", 10);
        const read = readSourceSlice(projectDir, file, Number.isFinite(line) ? line : Number.NaN, Number.isFinite(context) ? context : 3);
        if (!read.ok)
            return fail(400, read.error);
        return ok({ source: read.slice });
    }
    if (path === WEB_API_PREFIX + "/files") {
        // 三栏界面的左侧文件树（S229）：只列工程内的源码与配置，构建产物与 HAL 驱动剪掉。
        const projectDir = firmwareProject(typeof query["projectDir"] === "string" ? query["projectDir"] : "");
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        return ok({ list: listProjectFiles(projectDir), projectDir });
    }
    if (path === WEB_API_PREFIX + "/file") {
        // 中间代码区：GET 读整个文件（行号由 1 起），POST 覆盖写（S233）。越界路径与二进制一律拒绝。
        const projectDir = firmwareProject(typeof query["projectDir"] === "string" ? query["projectDir"] : "");
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const file = typeof query["file"] === "string"
            ? query["file"]
            : typeof parsed.value["file"] === "string"
                ? parsed.value["file"]
                : "";
        if (file.trim() === "")
            return fail(400, "file 不能为空");
        /* S403：调试单步进入 libgcc/CMSIS 这类工程外源码时，只读打开；写接口永远不认 external。 */
        const external = String(query["external"] ?? "") === "1";
        if (method === "POST") {
            if (external)
                return fail(400, "工程外文件只读，不能保存");
            const text = typeof parsed.value["text"] === "string" ? parsed.value["text"] : null;
            if (text === null)
                return fail(400, "text 必须是字符串");
            // 客户端带上「我读到的那份」的指纹：磁盘被别处改过就不许盲写（S279）。
            const baseSha = typeof parsed.value["baseSha"] === "string" ? parsed.value["baseSha"] : "";
            const written = writeProjectFile(projectDir, file, text, baseSha);
            if (!written.ok)
                return fail(400, written.error);
            return ok({ write: written.write });
        }
        const read = external ? readExternalFile(file) : readProjectFile(projectDir, file);
        if (!read.ok)
            return fail(400, read.error);
        return ok({ file: read.file });
    }
    if (path === WEB_API_PREFIX + "/files/op") {
        // 文件栏的新建/重命名/删除（S418）：和编辑器保存一样，只允许工程内、文件栏可见的路径。
        const projectDir = firmwareProject(typeof parsed.value["projectDir"] === "string" ? parsed.value["projectDir"] : "");
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const action = typeof parsed.value["action"] === "string" ? parsed.value["action"] : "";
        if (action === "createFile" || action === "createDir") {
            const result = createProjectEntry(projectDir, parsed.value["parent"], parsed.value["name"], action === "createDir" ? "dir" : "file");
            if (!result.ok)
                return fail(400, result.error);
            return ok({ op: result.op });
        }
        if (action === "rename") {
            const result = renameProjectEntry(projectDir, parsed.value["path"], parsed.value["name"]);
            if (!result.ok)
                return fail(400, result.error);
            return ok({ op: result.op });
        }
        if (action === "delete") {
            const result = deleteProjectEntry(projectDir, parsed.value["path"]);
            if (!result.ok)
                return fail(400, result.error);
            return ok({ op: result.op });
        }
        if (action === "reveal") {
            const target = resolveProjectReveal(projectDir, parsed.value["path"]);
            if (!target.ok)
                return fail(400, target.error);
            const opened = revealInExplorer(target.reveal.abs, target.reveal.kind);
            if (!opened.ok)
                return fail(500, opened.error);
            return ok({ reveal: { path: target.reveal.path, kind: target.reveal.kind } });
        }
        return fail(400, "action 必须是 createFile / createDir / rename / delete / reveal");
    }
    if (path === WEB_API_PREFIX + "/folders") {
        const result = browseFolders(query["path"]);
        if (!result.ok)
            return fail(400, result.error);
        return ok({ browse: result.browse });
    }
    if (path === WEB_API_PREFIX + "/folders/pick") {
        // 弹系统文件管理器选文件夹（S420）：这是阻塞等待用户关闭对话框的 POST。
        const initialPath = typeof parsed.value["initialPath"] === "string" ? parsed.value["initialPath"] : "";
        const picked = await pickFolderNative(initialPath, { signal: input.deps.signal });
        if (!picked.ok)
            return fail(500, picked.error);
        return ok({ pick: { path: picked.path, canceled: picked.canceled } });
    }
    if (path === WEB_API_PREFIX + "/assist") {
        // 选区直答（S279）：源码由服务端按工程内路径自己读，客户端只给偏移与问题。
        // 这条通道没有写盘能力，改代码仍然只能走主对话。
        const projectDir = firmwareProject(typeof parsed.value["projectDir"] === "string" ? parsed.value["projectDir"] : "");
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const file = typeof parsed.value["file"] === "string" ? parsed.value["file"] : "";
        if (file.trim() === "")
            return fail(400, "file 不能为空");
        const instruction = typeof parsed.value["instruction"] === "string" ? parsed.value["instruction"] : "";
        if (instruction.trim() === "")
            return fail(400, "先说一句要问什么");
        const read = readProjectFileRaw(projectDir, file);
        if (!read.ok)
            return fail(400, read.error);
        const from = Number(parsed.value["from"]);
        const to = Number(parsed.value["to"]);
        /* 偏移在路由层就校验：越界属于请求问题（400），不该等到模型那边再报成 503。 */
        if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to <= from || to > read.text.length) {
            return fail(400, "选区偏移不合法：重新选一段再问");
        }
        const rawHistory = Array.isArray(parsed.value["history"]) ? parsed.value["history"] : [];
        const history = [];
        for (const item of rawHistory) {
            if (item === null || typeof item !== "object")
                continue;
            const role = item["role"];
            const text = item["text"];
            if ((role !== "user" && role !== "assistant") || typeof text !== "string")
                continue;
            history.push({ role, text });
        }
        const result = await runAssist({ file, text: read.text, from, to, instruction, history }, new AbortController().signal);
        if (!result.ok)
            return fail(503, result.error);
        return ok({ answer: { text: result.text, model: result.model, elapsedMs: result.elapsedMs } });
    }
    if (path === WEB_API_PREFIX + "/watch") {
        // 监视登记表：与 stm32_watch 共用同一份状态；硬件观察点要活动会话。
        if (method === "GET")
            return ok({ watch: listWatches() });
        const action = typeof parsed.value.action === "string" ? parsed.value.action : "";
        if (action === "add") {
            const kind = typeof parsed.value.kind === "string" ? parsed.value.kind : "value";
            const expressions = Array.isArray(parsed.value.expressions)
                ? parsed.value.expressions.filter((item) => typeof item === "string")
                : [];
            const report = await addWatches({ kind, expressions });
            if (!report.ok && report.added.length === 0)
                return fail(409, report.message);
            return ok({ watch: report });
        }
        if (action === "remove") {
            const ids = Array.isArray(parsed.value.ids)
                ? parsed.value.ids.filter((item) => typeof item === "number")
                : [];
            const report = await removeWatches(ids);
            if (!report.ok && report.removed.length === 0)
                return fail(404, report.message);
            return ok({ watch: report });
        }
        if (action === "clear")
            return ok({ watch: await clearWatches() });
        if (action === "sample") {
            if (debugSessions.isActive() !== true)
                return fail(409, "当前没有调试会话（先开 stm32_debug_session）");
            const report = await debugSessions.sampleWatches({});
            return ok({ watch: report });
        }
        return fail(400, "action 必须是 add / remove / clear / sample 之一");
    }
    if (path === WEB_API_PREFIX + "/rtt/start") {
        if (method !== "POST")
            return fail(405, "rtt/start 只接受 POST");
        if (debugSessions.isActive()) {
            return ok({ rtt: { ok: false, started: false, busy: "debug", message: "调试会话正在进行：RTT 和断点调试抢同一个探针，先到调试页点「退出调试」再打开 RTT" } });
        }
        if (parsed.value.backend === "probe-rs") {
            const rttProjectDir = firmwareProject(typeof parsed.value.projectDir === "string" ? parsed.value.projectDir : "");
            const live = await liveProbeChoice(input.deps.subprocess, input.deps.signal, rttProjectDir);
            if (live.selectionError !== "") {
                return ok({ rtt: { ok: false, started: false, backend: "probe-rs", message: live.selectionError } });
            }
            const started = await startProbeRsRtt({
                chip: typeof parsed.value.chip === "string" ? parsed.value.chip : "",
                ...(rttProjectDir === "" ? {} : { projectDir: rttProjectDir }),
                ...(live.selectedProbe === null ? {} : { probeSelector: probeSelectorFor(live.selectedProbe) }),
            });
            return ok({ rtt: { ok: started.active, started: started.active, backend: "probe-rs", message: started.active ? "probe-rs RTT 已打开（" + started.chip + "）" : started.error } });
        }
        const addr = typeof parsed.value.addr === "string" ? parsed.value.addr : "0x20000000";
        const size = typeof parsed.value.size === "number" ? parsed.value.size : undefined;
        const started = await startRttRaw({ addr, ...(size === undefined ? {} : { size }) });
        if (!started.ok) {
            const notes = Array.isArray(started.notes) ? started.notes : [];
            return ok({ rtt: { ok: false, started: false, message: started.message, notes } });
        }
        return ok({ rtt: { ok: true, started: true, port: started.port, message: "RTT 已打开（端口 " + String(started.port) + "）" } });
    }
    if (path === WEB_API_PREFIX + "/rtt/stop") {
        if (method !== "POST")
            return fail(405, "rtt/stop 只接受 POST");
        const stopped = await stopRttRaw();
        stopProbeRsRtt();
        return ok({ rtt: { ok: stopped.ok, stopped: true, message: stopped.message } });
    }
    if (path === WEB_API_PREFIX + "/rtt/status") {
        const status = rttStatus();
        const prs = probeRsStatus();
        return ok({ rtt: { ok: true, running: status.running || prs.active, port: status.port, records: status.records, backend: prs.active ? "probe-rs" : "openocd", probeRs: prs } });
    }
    if (path === WEB_API_PREFIX + "/svd/tree") {
        // SVD 外设树：只读资源包里的 JSON，不碰硬件；读寄存器值走 /debug/eval。
        const projectDir = typeof query["projectDir"] === "string" ? query["projectDir"] : typeof parsed.value.projectDir === "string" ? parsed.value.projectDir : "";
        if (projectDir === "")
            return fail(400, "缺少 projectDir");
        const peripheral = typeof query["peripheral"] === "string" ? query["peripheral"] : "";
        const register = typeof query["register"] === "string" ? query["register"] : "";
        const env = envOf(input.deps);
        if (!usesLegacyAssetOverride(env)) {
            const cpn = readIocChip(projectDir);
            if (cpn !== "") {
                await ensureDeviceFactsFor(cpn, { env, ...(input.deps.signal === undefined ? {} : { signal: input.deps.signal }) });
                const line = lineFromChip(cpn);
                if (svdRelForLine(line) !== null) {
                    await ensureDataAsset("device/f1/svd/" + line + ".json", { env, ...(input.deps.signal === undefined ? {} : { signal: input.deps.signal }) });
                }
            }
        }
        const tree = readSvdTree(projectDir, { env, ...(peripheral === "" ? {} : { peripheral }), ...(register === "" ? {} : { register }) });
        if (!tree.ok)
            return fail(404, tree.message);
        return ok({ svd: tree });
    }
    if (path === WEB_API_PREFIX + "/debug/backends") {
        const prs = await probeRsAvailability();
        const items = BACKEND_DESCRIPTORS.map((item) => ({
            id: item.id,
            label: item.label,
            capabilities: item.capabilities,
            available: item.id === "openocd" ? true : item.id === "probe-rs" ? prs.available : false,
            detail: item.id === "probe-rs" ? (prs.available ? "probe-rs " + prs.version + "（DAPLink 已验证；trace/monitor 不支持）" : "未安装 probe-rs（cargo install probe-rs-tools）") : item.id === "openocd" ? "内置实现；trace/monitor 可用" : "未接入",
        }));
        return ok({ backends: items, preferred: preferredBackend });
    }
    if (path === WEB_API_PREFIX + "/lsp/status") {
        /* GET 带 query、POST 带 body：两种都认（面板语言服务卡用 GET）。 */
        const fromQuery = typeof query["projectDir"] === "string" ? query["projectDir"] : "";
        const fromBody = typeof parsed.value.projectDir === "string" ? parsed.value.projectDir : "";
        const projectDir = fromQuery !== "" ? fromQuery : fromBody !== "" ? fromBody : process.cwd();
        return ok({ lsp: lspStatus(projectDir), capabilities: lspServerCapabilities(projectDir) });
    }
    if (path === WEB_API_PREFIX + "/lsp/request") {
        if (method !== "POST")
            return fail(405, "lsp/request 只接受 POST");
        const payload = parsed.value;
        const projectDir = String(payload?.projectDir ?? "").trim();
        const lspMethod = String(payload?.method ?? "").trim();
        if (projectDir === "" || lspMethod === "")
            return fail(400, "需要 projectDir 与 method");
        const params = typeof payload?.params === "object" && payload.params !== null ? payload.params : {};
        const text = typeof payload?.text === "string" ? payload.text : undefined;
        const out = await lspRequest(projectDir, lspMethod, params, text);
        if (out.ok !== true)
            return fail(500, out.error);
        return ok({ result: out.result });
    }
    if (path === WEB_API_PREFIX + "/lsp/apply-workspace-edit") {
        if (method !== "POST")
            return fail(405, "lsp/apply-workspace-edit 只接受 POST");
        const payload = parsed.value;
        const projectDir = String(payload?.projectDir ?? "").trim();
        const edit = payload?.edit;
        if (projectDir === "" || typeof edit !== "object" || edit === null)
            return fail(400, "需要 projectDir 与 edit");
        const out = applyWorkspaceEdit(projectDir, edit);
        if (out.ok !== true)
            return fail(409, out.error ?? "部分文件写入失败");
        return ok({ files: out.files, skipped: out.skipped });
    }
    if (path === WEB_API_PREFIX + "/lsp/diagnostics") {
        /* 面板按 GET 拉诊断；以前 GET 会被通用动词门挡成 405，现按双动词处理（S391）。 */
        const projectDir = String(query["projectDir"] ?? parsed.value?.projectDir ?? "").trim();
        if (projectDir === "")
            return fail(400, "需要 projectDir");
        return ok({ diagnostics: lspDiagnostics(projectDir) });
    }
    if (path === WEB_API_PREFIX + "/lsp/stop") {
        if (method !== "POST")
            return fail(405, "lsp/stop 只接受 POST");
        const payload = parsed.value;
        const projectDir = String(payload?.projectDir ?? "").trim();
        if (projectDir === "")
            return fail(400, "需要 projectDir");
        return ok(stopLsp(projectDir));
    }
    if (path === WEB_API_PREFIX + "/lsp/install") {
        if (method !== "POST")
            return fail(405, "lsp/install 只接受 POST");
        const started = installClangd();
        return ok({ lsp: { started: started.started, message: started.message, logPath: started.logPath } });
    }
    if (path === WEB_API_PREFIX + "/debug/backend") {
        if (method !== "POST")
            return fail(405, "debug/backend 只接受 POST");
        const id = String(parsed.value.id ?? "");
        if (id !== "auto" && id !== "openocd" && id !== "probe-rs")
            return fail(400, "id 必须是 auto / openocd / probe-rs");
        preferredBackend = id;
        return ok({ backends: { preferred: preferredBackend, note: "后端在下次开会话或烧录时生效" } });
    }
    if (path === WEB_API_PREFIX + "/build") {
        // 人在面板上点构建：不经过模型，但结果按同一种事件写进时间线。
        // cmake 在程序目录里跑，工程根上没有 CMakeLists.txt（S129）。
        const projectDir = firmwareProject(typeof parsed.value.projectDir === "string"
            ? parsed.value.projectDir
            : "");
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const clean = parsed.value.clean === true;
        const target = typeof parsed.value.target === "string" ? parsed.value.target : undefined;
        const artifacts = Array.isArray(parsed.value.artifacts)
            ? parsed.value.artifacts.filter((item) => item === "elf" || item === "hex" || item === "bin")
            : undefined;
        const report = await buildFromPanel({ subprocess: input.deps.subprocess, env: envOf(input.deps) }, {
            projectDir,
            ...(clean ? { clean: true } : {}),
            ...(target === undefined ? {} : { target }),
            ...(artifacts === undefined || artifacts.length === 0 ? {} : { artifacts }),
        });
        return ok({ build: report });
    }
    if (path === WEB_API_PREFIX + "/flash") {
        const projectDir = firmwareProject(typeof parsed.value.projectDir === "string"
            ? parsed.value.projectDir
            : "");
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const adapterSpeed = typeof parsed.value.adapterSpeed === "number" && Number.isFinite(parsed.value.adapterSpeed)
            ? parsed.value.adapterSpeed
            : undefined;
        const requestedBackend = parsed.value.backend === "openocd" || parsed.value.backend === "probe-rs" || parsed.value.backend === "auto"
            ? parsed.value.backend
            : preferredBackend;
        /* 烧录要独占探针：正在调试或 Monitor 就先自动收掉会话，不让 gdb/openocd 继续占着。 */
        await monitorService.stop("面板烧录前自动关闭");
        await debugSessions.stop("面板烧录前自动关闭");
        const report = await flashFromPanel({ subprocess: input.deps.subprocess, env: envOf(input.deps) }, {
            projectDir,
            backend: requestedBackend,
            ...(adapterSpeed === undefined ? {} : { adapterSpeed }),
            ...(parsed.value.allowNoDebug === true ? { allowNoDebug: true } : {}),
        });
        return ok({ flash: report });
    }
    if (path === WEB_API_PREFIX + "/projects") {
        // 工程选择器（S82）：工作区索引 + 现场扫描合并，附当前工程描述。
        const rootParam = typeof query["root"] === "string" ? query["root"].trim() : "";
        const projectParam = typeof query["projectDir"] === "string" ? query["projectDir"].trim() : "";
        /* 工作区根（S237）：显式 root > 会话工作目录 > 工程的父目录。
           以前优先用父目录，导致在 demo 上会列出整条目录里的所有兄弟工程。 */
        const workspaceRoot = rootParam !== ""
            ? rootParam
            : (sessionDir !== "" ? sessionDir : (projectParam !== "" ? dirname(resolve(projectParam)) : ""));
        if (workspaceRoot === "") {
            // 没有会话工作目录就没有可列的工作区：宁可空列表，也不猜一个别的工作区（S91）。
            return ok({
                projects: {
                    workspaceRoot: "",
                    confPath: "",
                    hasConf: false,
                    entries: [],
                    current: null,
                    note: "没有可用的会话工作目录：先在这条会话里调用一次 STM32 工具，或从工具栏「工程」下拉里选一个工程",
                },
            });
        }
        const index = readWorkspaceIndex(workspaceRoot);
        // 旧版只靠工作区索引的工程是插件登记的既有工程：补写自有清单后按统一身份展示。
        for (const item of index.projects) {
            if (item.exists)
                ensureProjectMarker(item.dir);
        }
        const indexed = index.projects.filter((item) => item.exists && readProjectMarker(item.dir) !== null);
        const scanned = scanWorkspaceProjects(workspaceRoot);
        /* 合并时按「规范化后的绝对路径」去重（S237）：索引里写的是相对路径，
           扫描给的是绝对路径，同一个工程会因为大小写与分隔符不同被列两遍。 */
        const keyOf = (dir) => resolve(dir).toLowerCase().replace(/\\/gu, "/");
        const seen = new Set();
        const merged = [];
        for (const item of [...indexed, ...scanned]) {
            const key = keyOf(item.dir);
            if (seen.has(key))
                continue;
            seen.add(key);
            merged.push(item);
        }
        const current = projectParam !== "" ? readProjectConf(projectParam) : null;
        return ok({
            projects: {
                workspaceRoot: index.workspaceRoot,
                confPath: index.confPath,
                hasConf: index.exists,
                entries: merged.slice(0, 50),
                current,
            },
        });
    }
    if (path === WEB_API_PREFIX + "/ioc-sync") {
        // .ioc 与生成代码是否同步：只比修改时间，不读内容、不跑 CubeMX。
        const requested = typeof query["projectDir"] === "string" ? query["projectDir"].trim() : "";
        const projectDir = firmwareProject(requested);
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const read = readIocSync(projectDir);
        if (!read.ok)
            return fail(409, read.error);
        return ok({ iocSync: read.report });
    }
    if (path === WEB_API_PREFIX + "/probe-info") {
        // 探针信息：只读 pnputil 的 USB 枚举，不连目标、不动探针。
        const requested = typeof query["projectDir"] === "string" ? query["projectDir"].trim() : "";
        const projectDir = firmwareProject(requested);
        const report = await readProbeInfo({
            subprocess: input.deps.subprocess,
            env: input.deps.env,
            projectDir,
            ...(input.deps.signal === undefined ? {} : { signal: input.deps.signal }),
        });
        return ok({ probeInfo: report });
    }
    if (path === WEB_API_PREFIX + "/probe-select") {
        // 选择探针：空 key 表示自动选择；写入当前工程的探针选择文件，后续该工程所有探针入口都读取这份配置。
        const key = typeof parsed.value["key"] === "string" ? parsed.value["key"].trim() : "";
        const label = typeof parsed.value["label"] === "string" ? parsed.value["label"].trim() : "";
        const requested = typeof parsed.value["projectDir"] === "string" ? parsed.value["projectDir"].trim() : "";
        const projectDir = firmwareProject(requested);
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const written = writeProbeSelection({ key, label }, projectDir, env);
        if (!written.ok)
            return fail(409, written.error);
        const report = await readProbeInfo({
            subprocess: input.deps.subprocess,
            env: input.deps.env,
            projectDir,
            ...(input.deps.signal === undefined ? {} : { signal: input.deps.signal }),
        });
        return ok({ probeInfo: report });
    }
    if (path === WEB_API_PREFIX + "/interrupts/priorities") {
        // 批量改优先级（S74）：一次备份、一次写盘，逐路返回结果。
        const requested = typeof parsed.value.projectDir === "string" ? parsed.value.projectDir.trim() : "";
        const names = Array.isArray(parsed.value.names) ? parsed.value.names.filter((name) => typeof name === "string") : [];
        if (names.length === 0)
            return fail(400, "names 不能为空（要改的中断名数组）");
        const preempt = typeof parsed.value.preempt === "number" ? parsed.value.preempt : Number.NaN;
        const sub = typeof parsed.value.sub === "number" ? parsed.value.sub : Number.NaN;
        const dir = firmwareProject(requested);
        if (dir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const written = setInterruptPriorities(dir, names, preempt, sub);
        if (!written.ok)
            return fail(409, written.error);
        return ok({ interruptPriorities: written.report });
    }
    if (path === WEB_API_PREFIX + "/interrupts/priority") {
        // 中断页改优先级：只改 NVIC.<name>_IRQn 那一条，写前备份。
        const requested = typeof parsed.value.projectDir === "string" ? parsed.value.projectDir.trim() : "";
        const name = typeof parsed.value.name === "string" ? parsed.value.name : "";
        if (name.trim() === "")
            return fail(400, "name 不能为空（例如 USART1）");
        const preempt = typeof parsed.value.preempt === "number" ? parsed.value.preempt : Number.NaN;
        const sub = typeof parsed.value.sub === "number" ? parsed.value.sub : Number.NaN;
        const dir = firmwareProject(requested);
        if (dir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const written = setInterruptPriority(dir, name, preempt, sub);
        if (!written.ok)
            return fail(409, written.error);
        return ok({ interruptPriority: written.report });
    }
    if (path === WEB_API_PREFIX + "/interrupts") {
        // 中断页：只读 .ioc 的 NVIC.*，不启动 CubeMX、不改配置。
        // 读的是 .ioc，所以要走程序目录而不是工程根——.ioc 常放在 fw/、program/ 之下（S129）。
        const projectDir = firmwareProject(typeof query["projectDir"] === "string" ? query["projectDir"] : "");
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const read = readInterrupts(projectDir);
        if (!read.ok)
            return fail(409, read.error);
        return ok({ interrupts: read.report });
    }
    if (path === WEB_API_PREFIX + "/pinout") {
        // 引脚面板：读工程 .ioc，按外设分组。只读文件，不跑 CubeMX、不碰探针。
        const requested = typeof query["projectDir"] === "string" ? query["projectDir"].trim() : "";
        const projectDir = firmwareProject(requested);
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const read = readPinout(projectDir, env);
        if (!read.ok)
            return fail(409, read.error);
        return ok({ pinout: read.report });
    }
    if (path === WEB_API_PREFIX + "/schematic/review") {
        // 原理图一键评审：读图 → 规则检查 → 配置草案，只读不写盘（S135）。
        const requested = typeof query["projectDir"] === "string" ? query["projectDir"].trim() : "";
        const projectDir = withProject(requested);
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const rootFile = typeof query["rootFile"] === "string" ? query["rootFile"].trim() : "";
        return ok({ review: runSchematicReview({ projectDir, ...(rootFile === "" ? {} : { rootFile }) }) });
    }
    if (path === WEB_API_PREFIX + "/schematic") {
        // 原理图页：读 KiCad 工程，给模块框图与检查结果；只读文件，不碰探针。
        const requested = typeof query["projectDir"] === "string" ? query["projectDir"].trim() : "";
        const projectDir = withProject(requested);
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const layout = resolveProjectLayout(projectDir);
        const hardwareDir = layout.hardwareDir;
        if (hardwareDir === "") {
            return fail(404, "工程里没有 KiCad 原理图：把 KiCad 工程放到 hardware/ 下，或在 dsh-stm32.conf 里写 hardware=目录名");
        }
        const rootFile = findRootSchematic(hardwareDir);
        if (rootFile === null || rootFile === "")
            return fail(404, `硬件目录里没有 .kicad_sch：${hardwareDir}`);
        let schematic;
        try {
            schematic = readSchematic(rootFile);
        }
        catch (error) {
            return fail(409, `原理图解析失败：${error instanceof Error ? error.message : String(error)}`);
        }
        const report = schematic.report;
        // PCB 对账跟着工程走：目录里有 .kicad_pcb 就一起对，没有就只查原理图本身。
        const pcbName = (await readdir(hardwareDir)).find((name) => name.endsWith(".kicad_pcb")) ?? "";
        const iocFile = findIocFile(layout.firmwareDir);
        const check = checkSchematic(report, {
            ...(pcbName === "" ? {} : { pcbFile: join(hardwareDir, pcbName) }),
            ...(iocFile === null ? {} : { iocFile }),
        });
        return ok({
            schematic: {
                rootFile: report.rootFile,
                version: report.version,
                generator: report.generator,
                sheets: report.sheets,
                components: report.components.length,
                nets: report.nets.length,
                mcu: report.mcu === null ? null : { ref: report.mcu.ref, value: report.mcu.value, pins: report.mcu.pins },
                pinIndex: report.components.flatMap((component) => component.pins.map((pin) => ({ ref: component.ref, pin: pin.number, name: pin.name, net: pin.net }))),
                diagram: report.diagram,
                warnings: report.warnings,
                findings: check.findings,
                summary: check.summary,
                pcb: check.pcb,
                layout: { projectDir: layout.projectDir, firmwareDir: layout.firmwareDir, hardwareDir: layout.hardwareDir, notes: layout.notes },
            },
        });
    }
    if (path === WEB_API_PREFIX + "/layout") {
        // 工程结构与配置文件归位（S128）：GET 只规划，POST 才动文件。
        const requested = typeof parsed.value.workspaceRoot === "string" ? parsed.value.workspaceRoot.trim() : "";
        const workspaceRoot = requested === "" ? withProject("") : resolve(requested);
        if (workspaceRoot === "")
            return ok({ layoutFix: { ok: false, error: PROJECT_DIR_REQUIRED, workspaceRoot: "", actions: [], notes: [] } });
        if (input.method !== "POST") {
            const plan = planLayoutFix(workspaceRoot);
            return ok({ layoutFix: { ok: plan.ok, error: plan.error, workspaceRoot: plan.workspaceRoot, actions: plan.actions, notes: plan.notes } });
        }
        const fixed = applyLayoutFix(workspaceRoot);
        return ok({ layoutFix: { ok: fixed.ok, error: fixed.error, workspaceRoot: fixed.workspaceRoot, actions: fixed.actions, notes: fixed.notes } });
    }
    if (path === WEB_API_PREFIX + "/clocks") {
        // 时钟页：读工程 .ioc 里 CubeMX 已经写下的各路频率，只读不改。
        const requested = typeof query["projectDir"] === "string" ? query["projectDir"].trim() : "";
        const projectDir = firmwareProject(requested);
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const read = readClockTree(projectDir);
        if (!read.ok)
            return fail(409, read.error);
        return ok({ clocks: read.report });
    }
    if (path === WEB_API_PREFIX + "/faults") {
        // 故障页：把本会话最近的失败事件按规则翻成「先看哪里」。只读事件流，不碰探针。
        const wanted = (query["session"] ?? "").trim();
        const since = Number(query["since"] ?? "0");
        const limitRaw = Number(query["limit"] ?? "50");
        const limit = Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, Math.trunc(limitRaw))) : 50;
        const failures = eventSnapshot(Number.isFinite(since) ? since : 0, wanted).filter((item) => item.status === "fail");
        const faults = failures.slice(-limit).map((item) => {
            const decoded = decodeFault(item.summary);
            return {
                seq: item.seq,
                time: item.time,
                kind: item.kind,
                summary: item.summary,
                category: decoded.category,
                hint: decoded.hint,
                rule: decoded.rule,
            };
        });
        return ok({ faults, total: failures.length, groups: groupFaults(faults) });
    }
    if (path === WEB_API_PREFIX + "/ioc-diff") {
        // 变更页：当前 .ioc 与上次基线逐键比较。只读工程文件。
        const requested = typeof query["projectDir"] === "string" ? query["projectDir"].trim() : "";
        const projectDir = firmwareProject(requested);
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const read = readIocDiff(projectDir, env);
        if (!read.ok)
            return fail(409, read.error);
        return ok({ diff: read.report });
    }
    if (path === WEB_API_PREFIX + "/ioc-diff/save") {
        // 记录基线：把当前 .ioc 复制到用户目录。只写自己的基线文件，不动工程。
        const requested = typeof parsed.value.projectDir === "string" ? parsed.value.projectDir.trim() : "";
        const projectDir = firmwareProject(requested);
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const saved = saveIocSnapshot(projectDir, env);
        if (!saved.ok)
            return fail(409, saved.error);
        return ok({ snapshot: saved.report });
    }
    if (path === WEB_API_PREFIX + "/ioc-diff/restore") {
        // 把 baseline 里的一个键写回 .ioc：只改这一行，写前备份。
        const requested = typeof parsed.value.projectDir === "string" ? parsed.value.projectDir.trim() : "";
        const key = typeof parsed.value.key === "string" ? parsed.value.key : "";
        if (key.trim() === "")
            return fail(400, "key 不能为空");
        const dir = firmwareProject(requested);
        if (dir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const restored = restoreIocKey(dir, key, env);
        if (!restored.ok)
            return fail(409, restored.error);
        return ok({ restored: restored.report });
    }
    if (path === WEB_API_PREFIX + "/ioc/entry") {
        // 单个 .ioc 键的写回：plan（带一条 entry）→ apply，中间不留人工步骤。
        // 为什么复用 plan/apply 而不是直接写文件：那套已经有 SHA-256 校验、备份与 USER CODE 无关的原子替换。
        const requested = typeof parsed.value.projectDir === "string" ? parsed.value.projectDir.trim() : "";
        const key = typeof parsed.value.key === "string" ? parsed.value.key.trim() : "";
        const value = typeof parsed.value.value === "string" ? parsed.value.value.trim() : "";
        if (key === "")
            return fail(400, "key 不能为空");
        if (value === "")
            return fail(400, "value 不能为空");
        if (!/^[A-Za-z0-9_.]+$/u.test(key))
            return fail(400, "key 只允许字母、数字、下划线与点：" + key);
        const dir = firmwareProject(requested);
        if (dir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        let serialWire = false;
        let plan = planIocChanges({ projectDir: dir, entries: [{ key, value }] });
        if (!plan.ok && /Serial Wire/u.test(plan.message + plan.errors.join(""))) {
            // 只改一个键却撞上「没有 SWD 调试口」的守门：这份 .ioc 本来就缺 Serial Wire，
            // 写回时顺手补上（否则生成出来烧一次就连不上），并在回包里说明。
            serialWire = true;
            plan = planIocChanges({ projectDir: dir, entries: [{ key, value }], serialWire: true });
        }
        if (!plan.ok) {
            // 值本来就是目标值：plan 会以「没有变化」拒绝，这不是错误，回一个 changed:false 就好。
            const text = plan.message + plan.errors.join("；");
            if (/没有变化|已经是|无需改动/u.test(text)) {
                return ok({ iocEntry: { planId: "", key, value, changed: false, message: "这个键已经是目标值，没有改动" } });
            }
            return fail(409, plan.message === "" ? "没生成计划：" + text : plan.message);
        }
        if (plan.changes.length === 0)
            return ok({ iocEntry: { planId: plan.planId, key, value, changed: false, message: "这个键已经是目标值，没有改动" } });
        const applied = applyIocPlan({ projectDir: dir, planId: plan.planId });
        if (!applied.ok)
            return fail(409, applied.message);
        return ok({
            iocEntry: {
                planId: plan.planId, key, value, changed: true, appliedChanges: applied.appliedChanges,
                backupPath: applied.backupPath, serialWire,
                message: applied.message === "" ? "" : applied.message,
            },
        });
    }
    if (path === WEB_API_PREFIX + "/ioc-keys") {
        // 引脚页点「ioc」：读这个引脚在 .ioc 里占的键，只读。
        const requested = typeof query["projectDir"] === "string" ? query["projectDir"].trim() : "";
        const pin = typeof query["pin"] === "string" ? query["pin"] : "";
        if (pin.trim() === "")
            return fail(400, "pin 不能为空");
        const dir = firmwareProject(requested);
        if (dir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const keys = readIocKeysForPin(dir, pin);
        if (!keys.ok)
            return fail(409, keys.error);
        return ok({ iocKeys: keys.report });
    }
    if (path === WEB_API_PREFIX + "/ioc-diff/restore-all") {
        // 一次性把改动/删除的键恢复成基线值，整批只备份一次。
        const requested = typeof parsed.value.projectDir === "string" ? parsed.value.projectDir.trim() : "";
        const dir = firmwareProject(requested);
        if (dir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const restored = restoreAllIocKeys(dir, env);
        if (!restored.ok)
            return fail(409, restored.error);
        return ok({ restoredAll: restored.report });
    }
    if (path === WEB_API_PREFIX + "/evidence") {
        // 回放：列出证据目录里可载入的 jsonl 文件。只读目录，不读内容。
        const root = evidenceRoot(env);
        const files = await listEvidenceFiles(root);
        const bytes = files.reduce((sum, file) => sum + file.size, 0);
        return ok({
            evidence: { root, files, groups: groupEvidenceFiles(files), usage: { count: files.length, bytes }, policy: evidencePolicy(env) },
        });
    }
    if (path === WEB_API_PREFIX + "/evidence/prune") {
        // 保留策略：按配置的天数与会话数清最旧的；面板也给一个手动入口。
        const policy = evidencePolicy(env);
        const pruned = await pruneEvidence({ env, keepDays: policy.keepDays, keepSessions: policy.keepSessions });
        return ok({ pruned });
    }
    if (path === WEB_API_PREFIX + "/replay") {
        // 回放：把一份证据文件读成事件数组，面板把它铺到时间线上。路径必须落在证据目录内。
        const root = evidenceRoot(env);
        const requested = typeof query["path"] === "string" ? query["path"] : "";
        const target = evidenceTarget(root, requested);
        if (target === null)
            return fail(400, "path 必须是证据目录下的 .jsonl 相对路径");
        try {
            const info = await stat(target);
            if (info.size > REPLAY_MAX_BYTES) {
                return fail(413, "证据文件过大（" + String(Math.round(info.size / 1024)) + " KB），不在面板里打开");
            }
            const text = await readFile(target, "utf8");
            const replay = parseEvidence(text);
            return ok({ replay: { file: requested.trim(), events: replay.events, skipped: replay.skipped } });
        }
        catch (error) {
            return fail(409, "读取证据失败：" + describeError(error));
        }
    }
    if (path === WEB_API_PREFIX + "/artifacts") {
        // 产物页：elf / hex / bin 的文件信息与芯片容量。只读文件属性，不起子进程。
        const requested = typeof query["projectDir"] === "string" ? query["projectDir"].trim() : "";
        const projectDir = firmwareProject(requested);
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const read = readArtifacts(projectDir, env);
        if (!read.ok)
            return fail(409, read.error);
        return ok({ artifacts: read.report });
    }
    if (path === WEB_API_PREFIX + "/debug/breakpoints") {
        // 断点面板：add / remove / list / condition / hitcount / enable / watch。
        // 位置、条件表达式、命中次数都在这里先校验，避免把任意 gdb 命令搬上 HTTP。
        const action = typeof parsed.value.action === "string" ? parsed.value.action : "";
        const allowed = ["add", "remove", "list", "condition", "hitcount", "enable", "watch"];
        if (!allowed.includes(action))
            return fail(400, "action 必须是 " + allowed.join(" / ") + " 之一");
        const asId = () => {
            const raw = parsed.value.id;
            const id = typeof raw === "number" ? raw : Number(raw);
            return Number.isInteger(id) && id >= 1 && id <= 9999 ? id : null;
        };
        const asExpr = (field, label) => {
            const text = typeof parsed.value[field] === "string" ? String(parsed.value[field]).trim() : "";
            if (text.length > 160)
                return { error: label + " 长度必须 ≤ 160" };
            if (text !== "" && !/^[A-Za-z0-9_ .()\[\]<>!&|=+*/%\-]+$/u.test(text)) {
                return { error: label + " 只接受 C 表达式字符（字母、数字、空格与 _ . ( ) [ ] < > ! & | = + - * / %）" };
            }
            return text;
        };
        const asHit = () => {
            if (parsed.value.hitCount === undefined)
                return 0;
            const hit = Number(parsed.value.hitCount);
            return Number.isInteger(hit) && hit >= 0 && hit <= 100000 ? hit : null;
        };
        if (action === "add") {
            const location = typeof parsed.value.location === "string" ? parsed.value.location.trim() : "";
            if (location === "" || location.length > 120 || !/^[A-Za-z0-9_.:$*/+\-]+$/u.test(location)) {
                return fail(400, "location 只接受符号名或 文件:行（字母、数字与 . _ : $ * / + -），长度 1–120");
            }
            const condition = asExpr("condition", "condition");
            if (typeof condition !== "string")
                return fail(400, condition.error);
            const hit = asHit();
            if (hit === null)
                return fail(400, "hitCount 必须是 0–100000 的整数");
            if (!debugSessions.isActive())
                return fail(409, "当前没有调试会话（先开 stm32_debug_session）");
            const inserted = await debugSessions.eval({ commands: ["break " + location], keepHalted: true });
            if (!inserted.ok)
                return fail(409, inserted.message === "" ? inserted.errors.join("；") : inserted.message);
            const matched = /Breakpoint\s+(\d+)/u.exec(inserted.output);
            const breakpointId = matched === null ? 0 : Number(matched[1]);
            const extras = [];
            if (condition !== "" && breakpointId > 0)
                extras.push("condition " + String(breakpointId) + " " + condition);
            if (hit > 0 && breakpointId > 0)
                extras.push("ignore " + String(breakpointId) + " " + String(hit));
            const extra = extras.length === 0 ? null : await debugSessions.eval({ commands: extras, keepHalted: true });
            return ok({
                breakpoints: {
                    action,
                    command: "break " + location,
                    output: inserted.output + (extra === null ? "" : "\n" + extra.output),
                    message: extra === null ? inserted.message : extra.message,
                    breakpointId,
                    condition,
                    hitCount: hit,
                    durationMs: inserted.durationMs + (extra === null ? 0 : extra.durationMs),
                },
            });
        }
        let command = "info breakpoints";
        if (action === "remove") {
            const id = asId();
            if (id === null)
                return fail(400, "id 必须是 1–9999 的整数");
            command = "delete " + String(id);
        }
        if (action === "condition") {
            const id = asId();
            if (id === null)
                return fail(400, "id 必须是 1–9999 的整数");
            const condition = asExpr("condition", "condition");
            if (typeof condition !== "string")
                return fail(400, condition.error);
            command = "condition " + String(id) + (condition === "" ? "" : " " + condition);
        }
        if (action === "hitcount") {
            const id = asId();
            if (id === null)
                return fail(400, "id 必须是 1–9999 的整数");
            const hit = asHit();
            if (hit === null)
                return fail(400, "hitCount 必须是 0–100000 的整数");
            command = "ignore " + String(id) + " " + String(hit);
        }
        if (action === "enable") {
            const id = asId();
            if (id === null)
                return fail(400, "id 必须是 1–9999 的整数");
            command = (parsed.value.enabled === false ? "disable " : "enable ") + String(id);
        }
        if (action === "watch") {
            const expr = asExpr("expression", "expression");
            if (typeof expr !== "string")
                return fail(400, expr.error);
            if (expr === "")
                return fail(400, "expression 不能为空（例如 g_work_loops）");
            const kind = typeof parsed.value.kind === "string" ? parsed.value.kind : "write";
            if (kind !== "write" && kind !== "read" && kind !== "access")
                return fail(400, "kind 必须是 write / read / access");
            command = (kind === "read" ? "rwatch " : kind === "access" ? "awatch " : "watch ") + expr;
        }
        if (isForeignDebugSession(requestSession)) {
            return fail(409, "当前调试会话由另一条会话启动：断点要在启动它的会话里操作");
        }
        if (!debugSessions.isActive())
            return fail(409, "当前没有调试会话（先开 stm32_debug_session）");
        const report = await debugSessions.eval({ commands: [command], keepHalted: true });
        if (!report.ok)
            return fail(409, report.message === "" ? report.errors.join("；") : report.message);
        return ok({
            breakpoints: { action, command, output: report.output, message: report.message, durationMs: report.durationMs },
        });
    }
    if (path === WEB_API_PREFIX + "/status") {
        // 面板状态条用：事件计数、当前会话键、证据目录。都是只读的诊断信息。
        const wanted = (query["session"] ?? "").trim();
        const ring = eventSnapshot(0, wanted);
        return ok({
            status: {
                eventCount: ring.length,
                latestSeq: ring.length === 0 ? 0 : (ring[ring.length - 1]?.seq ?? 0),
                sessionKey: wanted === "" ? eventSessionKey() : wanted,
                evidenceRoot: evidenceRoot(env),
                ringLimit: EVENT_RING_LIMIT,
                evidenceOverride: typeof env.DSH_STM32_EVIDENCE === "string" && env.DSH_STM32_EVIDENCE.trim() !== "",
                running: listRunning(wanted),
                self: pluginSelfCheck(),
            },
        });
    }
    if (path === WEB_API_PREFIX + "/channels") {
        return ok({ channels: channelTapStatus() });
    }
    if (path === WEB_API_PREFIX + "/channels/start" || path === WEB_API_PREFIX + "/channels/stop") {
        // 只认 serial / rtt 两个开关；不传就是两个都动，免得面板为「全开」多发一次请求。
        const wantOn = path.endsWith("/start");
        const picked = {};
        for (const name of ["serial", "rtt"]) {
            const raw = parsed.value[name];
            if (raw === undefined)
                continue;
            if (typeof raw !== "boolean")
                return fail(400, name + " 必须是布尔值");
            picked[name] = wantOn ? raw : !raw;
        }
        if (Object.keys(picked).length === 0) {
            picked.serial = wantOn;
            picked.rtt = wantOn;
        }
        return ok({ channels: setChannelTaps(picked) });
    }
    if (path === WEB_API_PREFIX + "/monitor/symbols") {
        const requested = typeof query["projectDir"] === "string" ? query["projectDir"] : "";
        const projectDir = firmwareProject(requested);
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        monitorService.configure(input.deps.subprocess, configSnapshot(env).binDirs);
        const elfPath = typeof query["elfPath"] === "string" ? query["elfPath"].trim() : "";
        const providerId = typeof query["provider"] === "string" && query["provider"].trim() !== "" ? query["provider"].trim() : "elf-dwarf";
        const result = await monitorService.listSymbols(projectDir, input.deps.signal, elfPath === "" ? undefined : elfPath, providerId);
        if (!result.ok || result.image === null)
            return fail(409, result.error);
        return ok({ monitor: { projectDir, ...result.image } });
    }
    if (path === WEB_API_PREFIX + "/monitor/state") {
        const sinceRaw = query["since"];
        const since = sinceRaw === undefined || sinceRaw === "" ? undefined : Number(sinceRaw);
        const state = monitorService.state(since === undefined || !Number.isFinite(since) ? undefined : since);
        const access = monitorAccess.touch(monitorSession, "");
        return ok({ monitor: state, access });
    }
    if (path === WEB_API_PREFIX + "/monitor/start") {
        if (!monitorCanControl())
            return monitorDenied();
        const requested = typeof parsed.value["projectDir"] === "string" ? parsed.value["projectDir"] : "";
        const projectDir = firmwareProject(requested);
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        if (rttStatus().running || probeRsStatus().active) {
            return fail(409, "RTT 正在占用探针：先到「通道」页把 RTT 关掉，再开始 Monitor");
        }
        monitorService.configure(input.deps.subprocess, configSnapshot(env).binDirs);
        const variables = Array.isArray(parsed.value["variables"])
            ? parsed.value["variables"].filter((item) => typeof item === "string" && item.trim() !== "")
            : [];
        const intervalMs = typeof parsed.value["intervalMs"] === "number" && Number.isFinite(parsed.value["intervalMs"])
            ? parsed.value["intervalMs"]
            : 200;
        const backend = typeof parsed.value["backend"] === "string" && parsed.value["backend"] !== "" ? parsed.value["backend"] : undefined;
        const elfPath = typeof parsed.value["elfPath"] === "string" ? parsed.value["elfPath"].trim() : "";
        const configFile = typeof parsed.value["configFile"] === "string" ? parsed.value["configFile"].trim() : "";
        const mode = parsed.value["mode"] === undefined ? "direct" : parsed.value["mode"];
        if (mode !== "direct" && mode !== "snapshot")
            return fail(400, "mode 必须是 direct 或 snapshot");
        const rawTrigger = parsed.value["trigger"];
        let trigger;
        if (rawTrigger !== undefined && rawTrigger !== null) {
            if (typeof rawTrigger !== "object")
                return fail(400, "trigger 必须是对象");
            const record = rawTrigger;
            if (record["mode"] !== "rising" && record["mode"] !== "falling") {
                return fail(400, "trigger.mode 必须是 rising 或 falling");
            }
            trigger = {
                variable: typeof record["variable"] === "string" ? record["variable"] : "",
                mode: record["mode"],
                threshold: Number(record["threshold"]),
            };
        }
        let accessPort;
        if (parsed.value["accessPort"] !== undefined && parsed.value["accessPort"] !== null && parsed.value["accessPort"] !== "") {
            const rawPort = Number(parsed.value["accessPort"]);
            if (!Number.isInteger(rawPort) || rawPort < 0 || rawPort > 255)
                return fail(400, "accessPort 必须是 0–255 的整数");
            accessPort = rawPort;
        }
        const targetName = typeof parsed.value["targetName"] === "string" ? parsed.value["targetName"].trim() : "";
        const provider = typeof parsed.value["provider"] === "string" ? parsed.value["provider"].trim() : "";
        let adapterSpeed;
        if (parsed.value["adapterSpeed"] !== undefined && parsed.value["adapterSpeed"] !== null && parsed.value["adapterSpeed"] !== "") {
            const rawSpeed = Number(parsed.value["adapterSpeed"]);
            if (!Number.isFinite(rawSpeed) || rawSpeed <= 0)
                return fail(400, "adapterSpeed 必须是正数（kHz）");
            adapterSpeed = rawSpeed;
        }
        const started = await monitorService.start({
            projectDir,
            variables,
            intervalMs,
            ...(backend === undefined ? {} : { backend }),
            ...(elfPath === "" ? {} : { elfPath }),
            ...(provider === "" ? {} : { provider }),
            ...(configFile === "" ? {} : { configFile }),
            ...(adapterSpeed === undefined ? {} : { adapterSpeed }),
            mode,
            ...(trigger === undefined ? {} : { trigger }),
            ...(accessPort === undefined ? {} : { accessPort }),
            ...(targetName === "" ? {} : { targetName }),
        });
        if (!started.ok)
            return fail(409, started.error);
        const claimed = monitorAccess.claim(monitorSession, projectDir);
        return ok({ monitor: { status: started.status }, access: claimed.state });
    }
    if (path === WEB_API_PREFIX + "/monitor/pause") {
        if (!monitorCanControl())
            return monitorDenied();
        return ok({ monitor: { status: monitorService.pause() } });
    }
    if (path === WEB_API_PREFIX + "/monitor/resume") {
        if (!monitorCanControl())
            return monitorDenied();
        return ok({ monitor: { status: monitorService.resume() } });
    }
    if (path === WEB_API_PREFIX + "/monitor/stop") {
        if (!monitorCanControl())
            return monitorDenied();
        const stopped = await monitorService.stop("面板停止 Monitor");
        monitorAccess.release(monitorSession);
        return ok({ monitor: { status: stopped } });
    }
    if (path === WEB_API_PREFIX + "/monitor/clear") {
        if (!monitorCanControl())
            return monitorDenied();
        return ok({ monitor: { status: monitorService.clear() } });
    }
    if (path === WEB_API_PREFIX + "/monitor/writes") {
        return ok({ writes: monitorService.writes() });
    }
    if (path === WEB_API_PREFIX + "/monitor/write") {
        if (!monitorCanControl())
            return monitorDenied();
        const variable = typeof parsed.value["variable"] === "string" ? parsed.value["variable"].trim() : "";
        if (variable === "")
            return fail(400, "缺少写入变量名");
        if (!Object.prototype.hasOwnProperty.call(parsed.value, "value"))
            return fail(400, "缺少写入值");
        monitorService.configure(input.deps.subprocess, configSnapshot(env).binDirs);
        const rawValue = parsed.value["value"];
        const value = typeof rawValue === "string" || typeof rawValue === "number" || typeof rawValue === "boolean"
            ? rawValue
            : String(rawValue ?? "");
        const result = await monitorService.writeVariable({ variable, value });
        if (!result.ok)
            return fail(409, result.message);
        return ok({ write: result, monitor: { status: monitorService.status() } });
    }
    if (path === WEB_API_PREFIX + "/monitor/probe-test") {
        const requested = typeof parsed.value["projectDir"] === "string" ? parsed.value["projectDir"] : "";
        const projectDir = firmwareProject(requested);
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        monitorService.configure(input.deps.subprocess, configSnapshot(env).binDirs);
        const configFile = typeof parsed.value["configFile"] === "string" ? parsed.value["configFile"].trim() : "";
        let adapterSpeed;
        if (parsed.value["adapterSpeed"] !== undefined && parsed.value["adapterSpeed"] !== null && parsed.value["adapterSpeed"] !== "") {
            const rawSpeed = Number(parsed.value["adapterSpeed"]);
            if (!Number.isFinite(rawSpeed) || rawSpeed <= 0)
                return fail(400, "adapterSpeed 必须是正数（kHz）");
            adapterSpeed = rawSpeed;
        }
        let accessPort;
        if (parsed.value["accessPort"] !== undefined && parsed.value["accessPort"] !== null && parsed.value["accessPort"] !== "") {
            const rawPort = Number(parsed.value["accessPort"]);
            if (!Number.isInteger(rawPort) || rawPort < 0 || rawPort > 255)
                return fail(400, "accessPort 必须是 0–255 的整数");
            accessPort = rawPort;
        }
        const targetName = typeof parsed.value["targetName"] === "string" ? parsed.value["targetName"].trim() : "";
        const elfPath = typeof parsed.value["elfPath"] === "string" ? parsed.value["elfPath"].trim() : "";
        const backend = typeof parsed.value["backend"] === "string" && parsed.value["backend"] !== "" ? parsed.value["backend"] : undefined;
        const result = await monitorService.testConnection({
            projectDir,
            variables: [],
            ...(backend === undefined ? {} : { backend }),
            ...(configFile === "" ? {} : { configFile }),
            ...(adapterSpeed === undefined ? {} : { adapterSpeed }),
            ...(accessPort === undefined ? {} : { accessPort }),
            ...(targetName === "" ? {} : { targetName }),
            ...(elfPath === "" ? {} : { elfPath }),
        });
        return ok({ probeTest: result });
    }
    if (path === WEB_API_PREFIX + "/monitor/targets") {
        const requested = typeof parsed.value["projectDir"] === "string" ? parsed.value["projectDir"] : "";
        const projectDir = firmwareProject(requested);
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        monitorService.configure(input.deps.subprocess, configSnapshot(env).binDirs);
        const configFile = typeof parsed.value["configFile"] === "string" ? parsed.value["configFile"].trim() : "";
        const elfPath = typeof parsed.value["elfPath"] === "string" ? parsed.value["elfPath"].trim() : "";
        const backend = typeof parsed.value["backend"] === "string" && parsed.value["backend"] !== "" ? parsed.value["backend"] : undefined;
        let adapterSpeed;
        if (parsed.value["adapterSpeed"] !== undefined && parsed.value["adapterSpeed"] !== null && parsed.value["adapterSpeed"] !== "") {
            const rawSpeed = Number(parsed.value["adapterSpeed"]);
            if (!Number.isFinite(rawSpeed) || rawSpeed <= 0)
                return fail(400, "adapterSpeed 必须是正数（kHz）");
            adapterSpeed = rawSpeed;
        }
        const result = await monitorService.listTargets({
            projectDir,
            variables: [],
            ...(backend === undefined ? {} : { backend }),
            ...(configFile === "" ? {} : { configFile }),
            ...(adapterSpeed === undefined ? {} : { adapterSpeed }),
            ...(elfPath === "" ? {} : { elfPath }),
        });
        return ok({ targets: result });
    }
    if (path === WEB_API_PREFIX + "/monitor/record") {
        return ok({ recording: monitorService.recordingStatus() });
    }
    if (path === WEB_API_PREFIX + "/monitor/record/start") {
        if (!monitorCanControl())
            return monitorDenied();
        monitorService.configure(input.deps.subprocess, configSnapshot(env).binDirs);
        const started = monitorService.startRecording();
        if (!started.ok)
            return fail(409, started.message);
        return ok({ recording: started.recording, message: started.message });
    }
    if (path === WEB_API_PREFIX + "/monitor/record/stop") {
        if (!monitorCanControl())
            return monitorDenied();
        return ok({ recording: monitorService.stopRecording() });
    }
    if (path === WEB_API_PREFIX + "/monitor/recordings") {
        const requested = typeof query["projectDir"] === "string" ? query["projectDir"] : "";
        const projectDir = firmwareProject(requested);
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        return ok({ recordings: monitorService.listRecordings(projectDir) });
    }
    if (path === WEB_API_PREFIX + "/monitor/recording") {
        const requested = typeof query["projectDir"] === "string" ? query["projectDir"] : "";
        const projectDir = firmwareProject(requested);
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const file = typeof query["file"] === "string" ? query["file"] : "";
        const result = monitorService.readRecording(projectDir, file);
        if (!result.ok)
            return fail(404, result.error);
        return ok({ recording: result.data });
    }
    if (path === WEB_API_PREFIX + "/canvas/flow" || path === WEB_API_PREFIX + "/monitor/flow") {
        if (method === "GET") {
            const requested = typeof query["projectDir"] === "string" ? query["projectDir"] : "";
            const projectDir = firmwareProject(requested);
            if (projectDir === "")
                return fail(400, PROJECT_DIR_REQUIRED);
            const loaded = readProjectFlow(projectDir);
            if (loaded.document === null && loaded.error !== "")
                return fail(400, loaded.error);
            return ok({
                exists: loaded.exists,
                migrated: loaded.migrated,
                version: PROJECT_FLOW_VERSION,
                document: loaded.document,
                flow: loaded.document?.flow ?? null,
                savedAt: loaded.document?.savedAt ?? "",
                revision: loaded.revision,
            });
        }
        const requested = typeof parsed.value["projectDir"] === "string" ? parsed.value["projectDir"] : "";
        const projectDir = firmwareProject(requested);
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const expectedRevision = parsed.value["force"] === true
            ? undefined
            : (typeof parsed.value["expectedRevision"] === "string" ? parsed.value["expectedRevision"] : undefined);
        const saved = writeProjectFlow(projectDir, parsed.value["flow"], expectedRevision === undefined ? undefined : { expectedRevision });
        if (!saved.ok)
            return fail(saved.conflict === true ? 409 : 400, saved.error ?? "保存流程失败");
        return ok({ document: saved.document, migrated: false, path: saved.path, revision: saved.revision ?? "" });
    }
    if (path === WEB_API_PREFIX + "/canvas/dashboard" || path === WEB_API_PREFIX + "/monitor/dashboard") {
        if (method === "GET") {
            const requested = typeof query["projectDir"] === "string" ? query["projectDir"] : "";
            const projectDir = firmwareProject(requested);
            if (projectDir === "")
                return fail(400, PROJECT_DIR_REQUIRED);
            const loaded = readProjectDashboard(projectDir);
            if (loaded.document === null && loaded.error !== "")
                return fail(400, loaded.error);
            return ok({
                exists: loaded.exists,
                version: PROJECT_DASHBOARD_VERSION,
                document: loaded.document,
                dashboard: loaded.document?.dashboard ?? null,
                savedAt: typeof loaded.document?.savedAt === "string" ? loaded.document.savedAt : "",
            });
        }
        const requested = typeof parsed.value["projectDir"] === "string" ? parsed.value["projectDir"] : "";
        const projectDir = firmwareProject(requested);
        if (projectDir === "")
            return fail(400, PROJECT_DIR_REQUIRED);
        const saved = writeProjectDashboard(projectDir, parsed.value["dashboard"]);
        if (!saved.ok)
            return fail(400, saved.error ?? "保存仪表盘失败");
        return ok({ document: saved.document, path: saved.path });
    }
    if (path === WEB_API_PREFIX + "/debug/touch") {
        // 续租：只重置空闲计时，总时长上限不变（面板轮询不该无限延长一次调试）。
        if (!debugSessions.touch())
            return fail(409, "当前没有调试会话（先开 stm32_debug_session）");
        return ok({ debug: debugSessions.status() });
    }
    if (path === WEB_API_PREFIX + "/debug/stop") {
        // 人在面板上关会话：释放 gdb/openocd 与探针；没有会话时也返回 200（关闭是幂等的）。
        const stopped = await debugSessions.stop("面板关闭");
        return ok({ debug: { ...debugSessions.status(), stopped: stopped.stopped, message: stopped.message } });
    }
    if (path === WEB_API_PREFIX + "/debug/session") {
        // 面板上的「调试」按钮：开一个页面会话；页面每分钟续租，空闲 5 分钟或总时长 12 小时才关。
        const requestedProjectDir = typeof parsed.value.projectDir === "string" ? parsed.value.projectDir : "";
        if (requestedProjectDir === "")
            return fail(400, "缺少 projectDir");
        /* 选中工程根时固件可能在 program/ 或 firmware/ 下：调试会话的 .ioc、ELF 与 probe-rs
         * 预检都要落到程序目录，否则会找不到符号/芯片而退回 OpenOCD。 */
        const projectDir = firmwareProject(requestedProjectDir);
        if (projectDir === "")
            return fail(400, "找不到工程程序目录：" + requestedProjectDir);
        if (rttStatus().running || probeRsStatus().active) {
            return fail(409, "RTT 正在占用探针：先到「通道」页把 RTT 关掉，再开调试会话");
        }
        await monitorService.stop("切换到调试会话");
        /* S401：面板直接开会话时也要把 subprocess 服务交给会话管理器；以前只有工具层/命令层 configure，
         * 所以从面板点「调试」永远得到「没开会话：插件未就绪」。 */
        debugSessions.configure(input.deps.subprocess, configSnapshot(env).binDirs);
        const started = await debugSessions.start({ projectDir: projectDir, backend: preferredBackend, idleTtlMs: 5 * 60_000, hardTtlMs: 12 * 60 * 60_000 });
        return ok({ debug: { ...debugSessions.status(), message: started.message } });
    }
    if (path === WEB_API_PREFIX + "/debug/eval") {
        // 面板上的断点调试：直接把 gdb 命令交给会话的常驻 MI 进程（与 stm32_debug_eval 同一条路径）。
        if (method !== "POST")
            return fail(405, "debug/eval 只接受 POST");
        const raw = Array.isArray(parsed.value.commands) ? parsed.value.commands : [];
        const commands = raw.filter((item) => typeof item === "string" && item.trim() !== "");
        if (commands.length === 0)
            return fail(400, "缺少 commands");
        const report = await debugSessions.eval({
            commands,
            keepHalted: parsed.value.keepHalted !== false,
            timeoutMs: 20_000,
        });
        return ok({
            debugEval: {
                ok: report.ok,
                output: report.output,
                message: report.message,
                errors: Array.isArray(report.errors) ? report.errors : [],
                remainingMs: report.remainingMs,
                stopState: debugSessions.stopState(),
            },
        });
    }
    if (path === WEB_API_PREFIX + "/serial") {
        // 面板上的串口卡片：人自己开会话，不必先让 AI 调 stm32_serial。
        const status = await serialStatus({ env });
        return ok({
            serial: {
                open: status.open,
                sessionId: status.session?.sessionId ?? "",
                port: status.session?.port ?? "",
                baudRate: status.session?.settings.baudRate ?? 0,
                bridgePid: status.bridge.pid,
                bridgeAlive: status.bridge.alive,
                message: status.message,
                notes: status.notes,
            },
        });
    }
    if (path === WEB_API_PREFIX + "/wifi/status") {
        return ok({ wifi: wifiStatus() });
    }
    if (path === WEB_API_PREFIX + "/wifi/open") {
        const host = String(parsed.value["host"] ?? "").trim();
        const port = Number(parsed.value["port"] ?? 0);
        const kind = parsed.value["kind"] === "udp" ? "udp" : "tcp";
        const opened = openWifi({ host: host, port: port, kind: kind });
        if (opened.ok !== true)
            return fail(400, opened.error ?? "WiFi 连接失败");
        ensureWavePump(env);
        return ok({ wifi: wifiStatus() });
    }
    if (path === WEB_API_PREFIX + "/wifi/close") {
        closeWifi();
        return ok({ wifi: wifiStatus() });
    }
    if (path === WEB_API_PREFIX + "/bluetooth/ble/scan") {
        const seconds = Number(query["seconds"] ?? 6);
        const scanned = await scanBleDevices({ seconds: Number.isFinite(seconds) ? seconds : 6, env });
        return ok({ bluetoothBle: scanned });
    }
    if (path === WEB_API_PREFIX + "/bluetooth/ble/scan/start") {
        if (method !== "POST")
            return fail(405, "bluetooth/ble/scan/start 只接受 POST");
        const raw = Number(parsed.value["seconds"] ?? 20);
        const started = startBleScan({ seconds: Number.isFinite(raw) ? raw : 20, env });
        return ok({ bluetoothBle: started });
    }
    if (path === WEB_API_PREFIX + "/bluetooth/ble/scan/status") {
        return ok({ bluetoothBle: bleScanStatus() });
    }
    if (path === WEB_API_PREFIX + "/bluetooth/ble/scan/stop") {
        if (method !== "POST")
            return fail(405, "bluetooth/ble/scan/stop 只接受 POST");
        return ok({ bluetoothBle: stopBleScan() });
    }
    if (path === WEB_API_PREFIX + "/bluetooth/ble/connect") {
        if (method !== "POST")
            return fail(405, "bluetooth/ble/connect 只接受 POST");
        const address = typeof parsed.value["address"] === "string" ? parsed.value["address"] : "";
        const linked = await btConnect(address);
        return ok({ bluetoothBle: linked });
    }
    if (path === WEB_API_PREFIX + "/bluetooth/ble/disconnect") {
        if (method !== "POST")
            return fail(405, "bluetooth/ble/disconnect 只接受 POST");
        btDisconnect();
        return ok({ bluetoothBle: { ok: true, status: btStatus() } });
    }
    if (path === WEB_API_PREFIX + "/bluetooth/ble/status") {
        return ok({ bluetoothBle: { ok: true, status: btStatus() } });
    }
    if (path === WEB_API_PREFIX + "/bluetooth/devices") {
        const listed = await listPorts({ env });
        const isBluetooth = (text) => /蓝牙|bluetooth/iu.test(text);
        const devices = listed.ports
            .filter((port) => isBluetooth(port.description))
            .map((port) => ({
            port: port.port,
            name: port.description === "" ? port.port : port.description,
            description: port.description,
            vid: port.vid,
            pid: port.pid,
            kind: "spp",
        }));
        return ok({
            bluetooth: {
                ok: listed.ok,
                devices: devices,
                message: devices.length > 0
                    ? ""
                    : "没找到蓝牙虚拟串口：先让系统把模块配对（Windows 设置 → 蓝牙和其他设备），配对成功后会多出一个 COM 口。",
                hint: "经典蓝牙（HC-05/HC-06、SPP）配对后是虚拟串口，波特率不生效；BLE 模块要走「蓝牙 · BLE」。",
            },
        });
    }
    if (path === WEB_API_PREFIX + "/serial/ports") {
        const listed = await listPorts({ env });
        return ok({
            serialPorts: {
                ok: listed.ok,
                ports: listed.ports.map((port) => ({ port: port.port, description: port.description, vid: port.vid, pid: port.pid })),
                message: listed.message,
            },
        });
    }
    if (path === WEB_API_PREFIX + "/serial/open") {
        const port = parsed.value.port;
        if (port !== undefined && typeof port !== "string")
            return fail(400, "port 必须是字符串（例如 COM3）");
        const baudRate = parsed.value.baudRate;
        if (baudRate !== undefined && (typeof baudRate !== "number" || !Number.isFinite(baudRate))) {
            return fail(400, "baudRate 必须是数字（例如 115200）");
        }
        const extra = parseSerialExtra(parsed.value);
        if ("error" in extra)
            return fail(400, extra.error);
        const opened = await openSerialWith({
            ...(typeof port === "string" && port.trim() !== "" ? { port: port.trim() } : {}),
            ...(typeof baudRate === "number" ? { baudRate } : {}),
            ...extra.value,
            env,
        });
        if (opened.ok)
            ensureWavePump(env);
        return ok({
            serial: {
                ok: opened.ok,
                message: opened.message,
                notes: opened.notes,
                sessionId: opened.session?.sessionId ?? "",
                port: opened.session?.port ?? "",
                bridgePid: opened.bridge.pid,
            },
        });
    }
    if (path === WEB_API_PREFIX + "/serial/close") {
        const force = parsed.value.force;
        if (force !== undefined && typeof force !== "boolean")
            return fail(400, "force 必须是布尔值");
        const closed = await closeSerial({ ...(force === true ? { force: true } : {}), env });
        if (closed.ok)
            stopWavePump();
        return ok({
            serial: {
                ok: closed.ok,
                closed: closed.closed,
                forced: closed.forced,
                message: closed.message,
                notes: closed.notes,
            },
        });
    }
    if (path === WEB_API_PREFIX + "/serial/signals") {
        const dtr = parsed.value.dtr;
        if (dtr !== undefined && typeof dtr !== "boolean")
            return fail(400, "dtr 必须是布尔值");
        const rts = parsed.value.rts;
        if (rts !== undefined && typeof rts !== "boolean")
            return fail(400, "rts 必须是布尔值");
        const breakMs = parsed.value.breakMs;
        if (breakMs !== undefined && (typeof breakMs !== "number" || !Number.isFinite(breakMs))) {
            return fail(400, "breakMs 必须是数字（毫秒）");
        }
        const applied = await setSerialSignals({
            ...(dtr === undefined ? {} : { dtr }),
            ...(rts === undefined ? {} : { rts }),
            ...(typeof breakMs === "number" ? { breakMs } : {}),
        });
        return ok({ serial: applied });
    }
    if (path === WEB_API_PREFIX + "/serial/capabilities") {
        return ok({ capabilities: serialCapabilities() });
    }
    if (path === WEB_API_PREFIX + "/wave/status") {
        return ok({ wave: waveStatus(asWaveSource(query["source"])) });
    }
    if (path === WEB_API_PREFIX + "/wave/reset") {
        const source = asWaveSource(parsed.value["source"] ?? query["source"]);
        resetWave(source);
        return ok({ wave: waveStatus(source) });
    }
    if (path === WEB_API_PREFIX + "/wave/range") {
        const numberOr = (value) => {
            const parsedNumber = Number(value);
            return Number.isFinite(parsedNumber) ? parsedNumber : undefined;
        };
        const channelList = String(query["channels"] ?? "")
            .split(",")
            .map((item) => Number(item.trim()))
            .filter((item) => Number.isFinite(item) && item > 0);
        const rangeSource = query["source"] === undefined ? undefined : asWaveSource(query["source"]);
        const range = readWaveRange({
            source: rangeSource,
            from: numberOr(query["from"]),
            to: numberOr(query["to"]),
            channels: channelList.length > 0 ? channelList : undefined,
            maxPoints: numberOr(query["maxPoints"]),
            maxTotalPoints: numberOr(query["maxTotalPoints"]),
            stats: query["stats"] !== "0",
        });
        const wantRender = query["render"] === "1" || query["render"] === "true";
        const payload = { range };
        if (wantRender) {
            const rendered = renderWavePng({
                source: rangeSource,
                from: range.from,
                to: range.to,
                channels: channelList.length > 0 ? channelList : undefined,
                width: numberOr(query["width"]),
                height: numberOr(query["height"]),
            });
            const outDir = join(tmpdir(), "dsh-stm32-wave");
            mkdirSync(outDir, { recursive: true });
            const outFile = join(outDir, "wave-" + String(Date.now()) + ".png");
            writeFileSync(outFile, rendered.png);
            payload["image"] = { path: outFile, width: rendered.width, height: rendered.height, bytes: rendered.png.length };
        }
        payload["buffer"] = waveStatus();
        return ok(payload);
    }
    if (path === WEB_API_PREFIX + "/wave/action") {
        const action = typeof parsed.value["action"] === "string" ? parsed.value["action"] : "";
        const notes = [];
        const requireNumber = (key) => {
            const value = Number(parsed.value[key]);
            return Number.isFinite(value) ? value : null;
        };
        switch (action) {
            case "openPort": {
                const port = typeof parsed.value["port"] === "string" ? parsed.value["port"].trim() : "";
                if (port === "")
                    return fail(400, "port 不能为空");
                const baudRate = requireNumber("baudRate") ?? 115200;
                const opened = await openSerialWith({ port, baudRate, env });
                if (!opened.ok)
                    return fail(409, opened.message);
                ensureWavePump(env);
                return ok({ ok: true, serial: serialStatus(), notes });
            }
            case "closePort": {
                const closed = await closeSerial({ env });
                stopWavePump();
                return ok({ ok: closed.ok, serial: serialStatus(), notes: closed.notes ?? [] });
            }
            case "send": {
                const text = typeof parsed.value["text"] === "string" ? parsed.value["text"] : "";
                if (text === "" && parsed.value["newline"] === undefined)
                    return fail(400, "text 不能为空（空串发换行请显式给 newline）");
                const sent = await sendSerial({ text, hex: parsed.value["hex"] === true, env });
                if (!sent.ok)
                    return fail(409, sent.message);
                return ok({ ok: true, sent: { bytes: sent.bytes, ackMs: sent.ackMs }, notes });
            }
            case "setProtocol": {
                const protocol = typeof parsed.value["protocol"] === "string" ? parsed.value["protocol"] : "";
                if (!WAVE_PROTOCOL_NAMES.includes(protocol)) {
                    return fail(400, "protocol 只能是 " + WAVE_PROTOCOL_NAMES.join(" / "));
                }
                setWaveProtocol(protocol);
                ensureWavePump(env);
                notes.push("旧帧按各自协议保留，绘制时按段解释");
                return ok({ ok: true, wave: waveStatus(), notes });
            }
            case "setCapacity": {
                const capacity = requireNumber("capacity");
                if (capacity === null)
                    return fail(400, "capacity 必须是数字");
                setWaveCapacity(capacity);
                return ok({ ok: true, wave: waveStatus(), notes });
            }
            case "clear": {
                const source = asWaveSource(parsed.value["source"]);
                resetWave(source);
                return ok({ ok: true, wave: waveStatus(source), notes });
            }
            /* setSource 现在真生效：每个来源一份桶，切走不清空（S357）。 */
            case "setSource": {
                const source = typeof parsed.value.source === "string" ? parsed.value.source : "";
                if (source !== "serial" && source !== "rtt" && source !== "wifi" && source !== "bt") {
                    return fail(400, "source 只能是 serial / rtt / wifi / bt");
                }
                setActiveSource(source);
                return ok({ ok: true, source: activeSourceOf(), wave: waveStatus(source), notes });
            }
            case "setBaud":
            case "selectPort":
            case "toggleChannel":
            case "pause": {
                notes.push("这个动作只影响面板显示与下次打开的参数，服务端没有需要改的状态");
                return ok({ ok: true, wave: waveStatus(), notes });
            }
            default:
                return fail(400, "未知 action：" + action);
        }
    }
    if (path === WEB_API_PREFIX + "/serial/send") {
        // 面板直接发一行：与 stm32_serial action=send 同一条桥命令，只是入口在人这边。
        const text = parsed.value.text;
        if (typeof text !== "string")
            return fail(400, "text 必须是字符串（空串表示只发换行）");
        const newline = parsed.value.newline;
        if (newline !== undefined && newline !== "crlf" && newline !== "lf" && newline !== "none") {
            return fail(400, "newline 只能是 crlf / lf / none");
        }
        const raw = parsed.value.raw;
        if (raw !== undefined && typeof raw !== "boolean")
            return fail(400, "raw 必须是布尔值");
        const hex = parsed.value.hex;
        if (hex !== undefined && typeof hex !== "boolean")
            return fail(400, "hex 必须是布尔值");
        const sent = await sendSerial({
            text,
            ...(newline === undefined ? {} : { newline }),
            ...(raw === true ? { raw: true } : {}),
            ...(hex === true ? { hex: true } : {}),
            env,
        });
        const payload = {
            ok: sent.ok,
            id: sent.id,
            bytes: sent.bytes,
            ackMs: sent.ackMs,
            message: sent.message,
        };
        if (!sent.ok && sent.session === null)
            return fail(409, sent.message);
        return ok({ serial: payload });
    }
    if (path === WEB_API_PREFIX + "/watch-recording") {
        return ok({ watchRecording: watchRecorder.status() });
    }
    if (path === WEB_API_PREFIX + "/watch-recording/start" || path === WEB_API_PREFIX + "/watch-recording/stop") {
        if (path.endsWith("/stop"))
            return ok({ watchRecording: watchRecorder.stop() });
        const raw = parsed.value.intervalMs;
        if (raw !== undefined) {
            // 夹紧放在录制器里，这里只拒掉明显不是「毫秒数」的输入。
            if (typeof raw !== "number" || !Number.isFinite(raw) || Math.trunc(raw) !== raw) {
                return fail(400, "intervalMs 必须是 500–60000 的整数（毫秒）");
            }
            if (raw < 500 || raw > 60_000) {
                return fail(400, "intervalMs 必须是 500–60000 的整数（毫秒）");
            }
        }
        const started = watchRecorder.start(raw === undefined ? {} : { intervalMs: raw });
        return ok({ watchRecording: started });
    }
    if (path === WEB_API_PREFIX + "/abort") {
        // 面板「中止」：只中止登记过的在途调用，不碰调试会话与后台 job。
        const callId = typeof parsed.value.callId === "string" ? parsed.value.callId.trim() : "";
        const all = parsed.value.all === true;
        const session = typeof parsed.value.session === "string" ? parsed.value.session.trim() : "";
        if (callId === "" && !all)
            return fail(400, "callId 不能为空（全部中止请传 all: true）");
        if (callId !== "") {
            const aborted = abortCall(callId);
            if (aborted === null)
                return fail(404, "没有这条在途调用：" + callId);
            return ok({ abort: { count: 1, calls: [aborted] } });
        }
        const count = abortAll(session);
        return ok({ abort: { count, calls: [] } });
    }
    return fail(404, "没有这个接口：" + path);
}
/** 单测用：清空安装任务表。 */
export function resetInstallTasks() {
    installTasks.clear();
}
/* ------------------------------ 事件流 ------------------------------ */
/** 事件流的路径（SSE，长连接，不用 JSON 分发器）。 */
/** 串口开端口时附带的非必需参数：逐项校验后再交给引擎，避免把字符串塞进枚举字段。 */
function parseSerialExtra(input) {
    const value = {};
    if (input.dataBits !== undefined) {
        if (input.dataBits !== 5 && input.dataBits !== 6 && input.dataBits !== 7 && input.dataBits !== 8) {
            return { error: "dataBits 只能是 5 / 6 / 7 / 8" };
        }
        value.dataBits = input.dataBits;
    }
    if (input.parity !== undefined) {
        if (input.parity !== "none" && input.parity !== "odd" && input.parity !== "even" && input.parity !== "mark" && input.parity !== "space") {
            return { error: "parity 只能是 none / odd / even / mark / space" };
        }
        value.parity = input.parity;
    }
    if (input.stopBits !== undefined) {
        if (input.stopBits !== "1" && input.stopBits !== "1.5" && input.stopBits !== "2") {
            return { error: "stopBits 只能是 1 / 1.5 / 2" };
        }
        value.stopBits = input.stopBits;
    }
    if (input.flow !== undefined) {
        if (input.flow !== "none" && input.flow !== "xonxoff" && input.flow !== "rtscts") {
            return { error: "flow 只能是 none / xonxoff / rtscts" };
        }
        value.flow = input.flow;
    }
    if (input.dtr !== undefined) {
        if (typeof input.dtr !== "boolean")
            return { error: "dtr 必须是布尔值" };
        value.dtr = input.dtr;
    }
    if (input.rts !== undefined) {
        if (typeof input.rts !== "boolean")
            return { error: "rts 必须是布尔值" };
        value.rts = input.rts;
    }
    return { value };
}
export const EVENT_STREAM_PATH = WEB_API_PREFIX + "/events";
export const WAVE_STREAM_PATH = WEB_API_PREFIX + "/wave/stream";
/** 波形的 Δt 允许范围（毫秒）：比 20ms 更密没有意义，比 1s 更松会丢帧。 */
const WAVE_DT_MIN = 20;
const WAVE_DT_MAX = 1000;
/** 面板传来的来源名要收敛到 hub 认识的四个来源之一。 */
function asWaveSource(value) {
    return value === "rtt" ? "rtt" : value === "wifi" ? "wifi" : value === "bt" ? "bt" : "serial";
}
/**
 * 打开一条波形流：按 dt 把新解出的帧推给前端。
 *
 * 首帧先发 meta（通道数），之后每条 batch 是 `[[t, v0, v1, ...], ...]`。
 * 结束后自动停泵（引用计数归零）。
 */
/** 单批最多推多少帧：太大浏览器解析不过来，太小 SSE 帧数过多。 */
const WAVE_BATCH_MAX = 2000;
export function openWaveStream(request, response, options = {}) {
    const raw = typeof options.dt === "number" && Number.isFinite(options.dt) ? options.dt : 50;
    const dt = Math.min(WAVE_DT_MAX, Math.max(WAVE_DT_MIN, Math.round(raw)));
    const since = typeof options.since === "number" && Number.isFinite(options.since) ? Math.max(0, options.since) : 0;
    let closed = false;
    let buffered = [];
    /* 协议由连接带上（S334）：此前查询串里的 protocol 被忽略，切协议后解码器没换，
       文本流仍按文本解，表现成「选了二进制还照常出图」。 */
    if (options.protocol === "text" || options.protocol === "binary" || options.protocol === "frame" || options.protocol === "raw") {
        setWaveProtocol(options.protocol, asWaveSource(options.source));
    }
    ensureWavePump();
    const stopPump = () => { };
    /* RTT 源：不经过串口字节流，直接按固定间隔取一次 RTT 记录喂进总线。 */
    const rttTimer = asWaveSource(options.source) === "rtt"
        ? setInterval(() => {
            void dumpRtt({ seconds: 0.25, maxRecords: 200 })
                .then((dump) => {
                for (const record of dump.records)
                    pushWaveText(record.text, "rtt");
            })
                .catch(() => {
                /* RTT 停了就等下一轮，不在这里报错 */
            });
        }, 300)
        : undefined;
    rttTimer?.unref?.();
    const stop = () => {
        if (closed)
            return;
        closed = true;
        unsubscribe();
        if (rttTimer !== undefined)
            clearInterval(rttTimer);
        stopPump();
        if (timer !== undefined)
            clearInterval(timer);
        if (typeof response.end === "function") {
            try {
                response.end();
            }
            catch {
                // 对端已断开，忽略。
            }
        }
    };
    const write = (payload) => {
        if (closed)
            return;
        if (typeof response.write !== "function")
            return;
        response.write("data: " + JSON.stringify(payload) + "\n\n");
    };
    if (typeof response.writeHead === "function") {
        response.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
            "x-accel-buffering": "no",
        });
    }
    const streamSource = asWaveSource(options.source);
    setActiveSource(streamSource);
    if (typeof response.write === "function")
        response.write(": connected\n\n");
    /* 每个来源一份桶（S357）：打开的是哪个来源，就用哪个桶的元信息与历史。 */
    const streamStatus = waveStatus(streamSource);
    const snapshot = waveSnapshot(streamSource);
    write({ type: "meta", source: streamSource, channels: snapshot.channels, dt, protocol: streamStatus.protocol, pumpError: streamStatus.error, pumping: streamStatus.pumping, offset: streamStatus.offset });
    /* 连上先补一段历史：切页回来不该从零开始（S330）。容量就是面板的缓冲上限。 */
    {
        const backfill = waveSnapshotSince(since, streamStatus.capacity || 50000, streamSource);
        if (backfill.series.length > 0) {
            write({ type: "backfill", source: streamSource, channels: backfill.channels, dt: backfill.dt, frames: backfill.series, protocol: backfill.protocol });
        }
    }
    let sentLineSeq = 0;
    const unsubscribe = subscribeWave(streamSource, (frames) => {
        buffered = buffered.concat(frames);
    });
    const timer = setInterval(() => {
        if (closed)
            return;
        /* 单批上限（S346）：一次推几十万帧会让浏览器 JSON.parse 卡住，看起来像「面板不刷新」。
           多出来的留到下一拍，不丢数据。 */
        const take = (list) => {
            if (list.length <= WAVE_BATCH_MAX) {
                buffered = [];
                return list;
            }
            const head = list.slice(0, WAVE_BATCH_MAX);
            buffered = list.slice(WAVE_BATCH_MAX);
            return head;
        };
        const frames = take(buffered.length > 0 ? buffered : wavePending(streamSource));
        /* 文本行与协议无关（S337）：即使一帧都解不出（协议对不上、或是原始字节），
           只要收到过字节就要把行送给控制台。先取行，再决定要不要发。 */
        const tail = waveLines(sentLineSeq, streamSource);
        sentLineSeq = tail.next;
        if (frames.length === 0 && tail.lines.length === 0) {
            if (typeof response.write === "function")
                response.write(": ping\n\n");
            return;
        }
        write({
            type: "batch",
            frames: frames.map((frame) => [Math.round(frame.t), ...frame.ch]),
            protocols: frames.map((frame) => frame.protocol ?? "text"),
            lines: tail.lines.length > 0 ? tail.lines.slice(-120) : undefined,
        });
    }, dt);
    if (typeof request?.on === "function") {
        request.on("close", stop);
        request.on("error", stop);
    }
    return stop;
}
/** 心跳间隔：反代与浏览器都会掐掉长时间无数据的连接。 */
const EVENT_HEARTBEAT_MS = 15_000;
function writeEvent(response, event) {
    if (typeof response.write !== "function")
        return;
    response.write("id: " + String(event.seq) + "\n");
    response.write("data: " + JSON.stringify(event) + "\n\n");
}
/**
 * 打开一条事件流：先补发 since 之后的存量事件，再持续推送新事件。
 *
 * 返回停止函数；请求方断开时自动停止，调用方也可显式停止。
 * 这里直接写原始 response，交给 registerWebRoutes 注册，不走 handleWebApi 的 JSON 分发。
 */
export function openEventStream(request, response, options = {}) {
    let closed = false;
    let unsubscribe = () => { };
    let heartbeat;
    const stop = () => {
        if (closed)
            return;
        closed = true;
        unsubscribe();
        if (heartbeat !== undefined)
            clearInterval(heartbeat);
        if (typeof response.end === "function") {
            try {
                response.end();
            }
            catch {
                // 对端已断开，忽略。
            }
        }
    };
    if (typeof response.writeHead === "function") {
        response.writeHead(200, {
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
            "x-accel-buffering": "no",
        });
    }
    if (typeof response.write === "function")
        response.write(": connected\n\n");
    const since = typeof options.since === "number" && Number.isFinite(options.since) ? options.since : 0;
    const wanted = (options.session ?? "").trim();
    for (const event of eventSnapshot(since, wanted))
        writeEvent(response, event);
    unsubscribe = subscribeEvents((event) => {
        if (closed)
            return;
        // 带 session 的订阅只推本会话事件：多标签页同时开着时各看各的。
        if (wanted !== "" && event.session !== wanted)
            return;
        writeEvent(response, event);
    });
    heartbeat = setInterval(() => {
        if (closed)
            return;
        if (typeof response.write === "function")
            response.write(": ping\n\n");
    }, options.heartbeatMs ?? EVENT_HEARTBEAT_MS);
    if (typeof heartbeat.unref === "function")
        heartbeat.unref();
    if (typeof request?.on === "function") {
        request.on("close", stop);
        request.on("error", stop);
    }
    return stop;
}
