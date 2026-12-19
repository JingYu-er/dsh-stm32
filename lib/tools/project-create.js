/**
 * L3：stm32_project_create —— 空目录 → 可编译工程骨架（一条命令）。
 *
 * 两条路线（用户 2026-10-24 决定：不能只有 HAL 一条路）：
 *   route=hal（默认）：拷模板 + 从本机 CubeMX 固件包复制 Drivers/startup/system，
 *                      Core/ 下的 C 源接着交给 stm32_generate（CubeMX 无头生成）。
 *                      —— 复杂外设（USB/ETH/FDCAN/SDIO…）只有这条路。
 *   route=register：  不用 CubeMX、不用固件包；CMSIS 设备头与启动文件从**下载缓存**取
 *                      （第一次联网、之后复用），main.c 是寄存器版示例，生成即可编译。
 *                      —— 小而定型的外设（GPIO/USART 轮询/TIM/EXTI/单通道 ADC）够用。
 *
 * 两条路线的门禁不同：HAL 路线要 CubeMX（capability=generate），
 * 寄存器路线仅需编译工具链（capability=build）——即"缺少 CubeMX 亦可用"的场景。
 */
import { dirname, resolve } from "node:path";
import { ensureAssets } from "../engine/assets.js";
import { ensureDataAsset, familiesInRequest, usesLegacyAssetOverride } from "../engine/data-assets.js";
import { ensureIocFamily } from "../engine/ioc-template.js";
import { createProjectScaffold, preflightTarget } from "../engine/scaffold.js";
import { createRegisterProject } from "../engine/register-template.js";
import { ensureToolchain, gateReportNotes } from "../engine/toolchain-gate.js";
import { resolveSearchConfig } from "../data/search-roots.js";
import { generationRiskNotes } from "../engine/facts.js";
import { ensureFacts } from "../engine/facts-acquire.js";
import { liveProbeChoice } from "../engine/doctor.js";
import { validateToolArgs } from "./project-dir.js";
import { registerWorkspaceProject, writeProjectConf } from "../engine/project-conf.js";
export const PROJECT_CREATE_TOOL = "stm32_project_create";
const reportSchema = {
    type: "object",
    additionalProperties: false,
    properties: {
        ok: { type: "boolean" },
        route: { type: "string", enum: ["hal", "register"] },
        targetDir: { type: "string" },
        projectName: { type: "string" },
        message: { type: "string" },
        templateFiles: { type: "number" },
        driverFiles: { type: "number" },
        durationMs: { type: "number" },
        warnings: { type: "array", items: { type: "string" } },
        iocPath: { type: "string" },
        firmwareRoot: { type: "string" },
        templateDir: { type: "string" },
        mcu: { type: "string" },
        family: { type: "string" },
        startup: { type: "string" },
        deviceDefine: { type: "string" },
        linkerScript: { type: "string" },
        deviceId: { type: "string" },
        flashBytes: { type: "number" },
        ramBytes: { type: "number" },
        sysclkHz: { type: "number" },
        clockSummary: { type: "string" },
        cacheDir: { type: "string" },
        cacheHit: { type: "boolean" },
    },
    required: ["ok", "route", "targetDir", "projectName", "message", "templateFiles", "driverFiles", "durationMs", "warnings"],
};
export const outputSchema = {
    type: "object",
    additionalProperties: false,
    properties: {
        message: { type: "string" },
        report: reportSchema,
    },
    required: ["message", "report"],
};
/** 门禁档位参数：三个档位的说明文字与 build 工具保持一致。 */
const ENV_CHECK_SCHEMA = {
    type: "string",
    enum: ["block", "warn", "off"],
    description: "工具链检查：block 缺件就拒绝（默认）、warn 只警告、off 不检查",
};
export function formatProjectReport(report) {
    const lines = [];
    const routeLabel = report.route === "register" ? "寄存器版" : "HAL 版";
    lines.push((report.ok ? "骨架已建好（" + routeLabel + "）" : "建骨架失败（" + routeLabel + "）") + "：" + report.message);
    if (report.ok) {
        lines.push("工程：" + report.projectName + " → " + report.targetDir);
        lines.push("文件：" + String(report.templateFiles) + " 个工程文件 + " + String(report.driverFiles) + " 个驱动源文件");
        if (report.route === "hal" && report.mcu !== undefined) {
            lines.push("芯片：" + report.mcu + "，启动文件 " + (report.startup ?? "") + "，设备宏 " + (report.deviceDefine ?? "") +
                "，链接脚本 " + (report.linkerScript ?? ""));
        }
        if (report.route === "hal" && report.iocPath !== undefined)
            lines.push(".ioc：" + report.iocPath);
        if (report.route === "hal" && report.firmwareRoot !== undefined)
            lines.push("固件包：" + report.firmwareRoot);
        if (report.route === "register") {
            lines.push("芯片：" + (report.mcu ?? "") + "（" + (report.family ?? "") + "），启动文件 " + (report.startup ?? "") + "，设备宏 " + (report.deviceDefine ?? ""));
            lines.push("模板：" + (report.cacheHit === true ? "复用缓存" : "本次下载") + (report.cacheDir === undefined ? "" : "（" + report.cacheDir + "）"));
        }
    }
    for (const warning of report.warnings)
        lines.push("· " + warning);
    return lines;
}
/** 门禁拒绝时的报告：targetDir 保持参数值，好让用户知道"本来要建在哪"。 */
function blockedReport(targetDir, projectName, route, gate) {
    return {
        ok: false,
        route,
        targetDir,
        projectName,
        message: gate.message,
        templateFiles: 0,
        driverFiles: 0,
        durationMs: 0,
        warnings: gateReportNotes(gate),
    };
}
function normalizeRoute(value) {
    const text = (value ?? "hal").trim().toLowerCase();
    if (text === "hal" || text === "cube" || text === "cubemx")
        return "hal";
    if (text === "register" || text === "reg" || text === "bare")
        return "register";
    return null;
}
/**
 * 建完工程把描述写下来（S82）：工程根一份 `dsh-stm32.conf`，工作区根再登记一条。
 *
 * 只在成功时写；写失败只影响面板的工程选择器，不回滚已建好的工程。
 */
function recordProjectConf(report) {
    if (!report.ok)
        return;
    const dir = report.targetDir;
    if (dir.trim() === "")
        return;
    const written = writeProjectConf(dir, {
        name: report.projectName ?? "",
        mcu: report.mcu ?? "",
        ioc: report.iocPath ?? "",
        build: "Debug",
    });
    if (!written)
        return;
    // 工作区根取工程目录的上一级：用户建工程时给的就是工作区里的一个子目录。
    const parent = dirname(resolve(dir));
    if (parent !== resolve(dir))
        registerWorkspaceProject(parent, dir);
}
export function registerProjectCreate(ctx) {
    ctx.tools.register({
        name: PROJECT_CREATE_TOOL,
        description: "空目录 → 可编译的 STM32 工程骨架。route=hal（默认）：拷 CMake 工程文件、链接脚本、.ioc 与 .vscode，并从本机 CubeMX 固件包复制 Drivers/、startup、system（Core/ 的 C 源还要 stm32_generate 生成，要 CubeMX）。route=register：不用 CubeMX、不用固件包，CMSIS 设备头与启动文件从下载缓存取（第一次联网、之后复用），直接给出寄存器版 main.c，建完即可编译（需要 gcc/cmake/ninja）。寄存器版按内置资源 chips.json 覆盖 21 族：C0/F0/F1/F2/F3/F4/F7/G0/G4/H5/H7/L0/L1/L4/L4+/L5/U0/U3/U5/WBA/WL（时钟留复位默认，按族生成 GPIO；其余族会明确拒绝而不是猜文件名）。目标目录非空时默认拒绝。",
        parameters: {
            type: "object",
            additionalProperties: false,
            properties: {
                targetDir: { type: "string", description: "新工程目录（可以是还不存在的路径）。" },
                route: { type: "string", enum: ["hal", "register"], description: "hal（默认，要 CubeMX 固件包）或 register（寄存器版，不要 CubeMX）" },
                projectName: { type: "string", description: "工程名（C 标识符）；缺省取目录名。" },
                mcu: {
                    type: "string",
                    description: "芯片型号，例如 STM32F103C8T6 / STM32F401CBU6 / STM32G431CBT6（两条路线都吃）。route=hal：决定启动文件、设备宏与链接脚本（按 <DeviceId>_FLASH.ld 命名），缺省 STM32F103C8T6；route=register：从内置资源 chips.json 取这颗芯片的启动文件、设备头与设备宏，缺省 STM32F103C8T6。",
                },
                family: { type: "string", description: "只给族时写这里，例如 F1。route=register 需要芯片级启动文件名，所以只给族且不给 mcu 时会拒绝（同一族不同 line 的启动文件不同）；route=hal 给族即可。" },
                firmwarePackage: { type: "string", description: "CubeMX 固件包目录名，默认 STM32Cube_FW_F1_V1.8.7（只 route=hal 用）。" },
                cubeMxRoots: { type: "array", items: { type: "string" }, description: "STM32CubeMX 安装根目录候选（固件包在 <root>/Repository 下）；缺省用默认值/环境变量（只 route=hal 用）。" },
                envCheck: ENV_CHECK_SCHEMA,
                overwrite: { type: "boolean", description: "目标目录非空时是否继续（默认 false）。" },
            },
            required: ["targetDir"],
        },
        timeoutMs: 5 * 60_000,
        isConcurrencySafe: () => false,
        output: {
            schema: outputSchema,
            render: (_args, value) => {
                const typed = value;
                return [{ type: "text", text: formatProjectReport(typed.report).join("\n") }];
            },
        },
        async execute(rawArgs, exec) {
            const args = rawArgs ?? {};
            // 洞 C：缺 targetDir 时以前会带着 undefined 一路走下去，宿主只报 "value is not lossless JSON"。
            const invalid = validateToolArgs(PROJECT_CREATE_TOOL, args, [
                { name: "targetDir", kind: "string" },
            ]);
            if (invalid !== null) {
                return {
                    message: invalid,
                    report: {
                        ok: false,
                        route: "hal",
                        targetDir: typeof args.targetDir === "string" ? args.targetDir : "",
                        projectName: args.projectName ?? "",
                        message: invalid,
                        templateFiles: 0,
                        driverFiles: 0,
                        durationMs: 0,
                        warnings: [invalid],
                    },
                };
            }
            const route = normalizeRoute(args.route);
            if (route === null) {
                const message = "route 只能是 hal 或 register（收到：" + String(args.route) + "）。";
                return {
                    message,
                    report: {
                        ok: false,
                        route: "hal",
                        targetDir: args.targetDir,
                        projectName: args.projectName ?? "",
                        message,
                        templateFiles: 0,
                        driverFiles: 0,
                        durationMs: 0,
                        warnings: [message],
                    },
                };
            }
            // 先判目标目录能不能写，再谈"要不要装工具"：顺序反过来的话，用户会先被要求装 CubeMX，
            // 装完才发现目录非空（HAL 路线还可能发现里面有份 .ioc）——白折腾一趟。
            // 判定逻辑与引擎共用同一份（preflightTarget），不在这里另写一套。
            const refusal = preflightTarget({
                targetDir: args.targetDir,
                route,
                ...(args.projectName === undefined ? {} : { projectName: args.projectName }),
                ...(args.overwrite === undefined ? {} : { overwrite: args.overwrite }),
            });
            if (refusal !== null) {
                return {
                    message: refusal,
                    report: {
                        ok: false,
                        route,
                        targetDir: args.targetDir,
                        projectName: args.projectName ?? "",
                        message: refusal,
                        templateFiles: 0,
                        driverFiles: 0,
                        durationMs: 0,
                        warnings: [refusal],
                    },
                };
            }
            // 设备事实按需取：默认只拉当前芯片所属族的 chips.json；显式夹具根仍走旧离线读取。
            let assets;
            const askedFamilies = familiesInRequest({
                ...(args.mcu === undefined ? {} : { mcu: args.mcu }),
                ...(args.family === undefined ? {} : { family: args.family }),
            });
            const families = askedFamilies.length === 0 && (args.mcu ?? "").trim() === "" && (args.family ?? "").trim() === ""
                ? ["STM32F1"]
                : askedFamilies;
            if (usesLegacyAssetOverride(process.env)) {
                assets = await ensureAssets({ signal: exec.signal });
            }
            else {
                let message = "";
                for (const family of families) {
                    const prepared = await ensureDataAsset("device/" + family.replace(/^STM32/u, "").toLowerCase() + "/chips.json", { signal: exec.signal });
                    if (!prepared.ok) {
                        message = prepared.message;
                        break;
                    }
                }
                assets = { ok: message === "", status: "", message };
            }
            if (!assets.ok) {
                const message = "设备事实还没就绪，型号 → 启动文件/设备宏/容量都算不出来：这些事实从按需缓存读，首次使用需要联网下载。" +
                    assets.message;
                const blocked = {
                    ok: false,
                    route,
                    targetDir: args.targetDir,
                    projectName: args.projectName ?? "",
                    message,
                    templateFiles: 0,
                    driverFiles: 0,
                    durationMs: 0,
                    warnings: [message],
                };
                return { message, report: blocked };
            }
            const config = resolveSearchConfig(process.env, args.cubeMxRoots === undefined ? {} : { cubeMxRoots: args.cubeMxRoots });
            if (route === "hal" && !usesLegacyAssetOverride(process.env)) {
                for (const family of families) {
                    if (family === "STM32F1")
                        continue;
                    const prepared = await ensureIocFamily(family.replace(/^STM32/u, ""), {
                        signal: exec.signal,
                        env: process.env,
                        cubeMxRoots: config.cubeMxRoots,
                        ...(args.mcu === undefined ? {} : { mcu: args.mcu }),
                    });
                    if (!prepared.ok) {
                        const message = "HAL 的族 .ioc 模板尚未由本机 CubeMX 生成（" + prepared.path + "）：" + prepared.message + "；模板不随插件内置，也不从自建资产站下载。";
                        return {
                            message,
                            report: {
                                ok: false, route, targetDir: args.targetDir, projectName: args.projectName ?? "", message,
                                templateFiles: 0, driverFiles: 0, durationMs: 0, warnings: [message],
                            },
                        };
                    }
                }
            }
            // 门禁：两条路线要的东西不一样。
            //   register（寄存器版）建完就能编译 → 按 build 能力查 gcc/cmake/ninja。
            //   hal（默认）这一步**只拷文件**（CMake 工程文件 / 链接脚本 / Drivers），既不需要
            //   STM32CubeMX 启动器，也不需要其内置 JRE，因此此前按 generate 能力设置的门禁过度：
            //   用户会被要求安装一整套 GUI 才能拷贝数个文件。缺固件包由 scaffold 自行报告（会列出查找过的路径）。
            const gate = route === "register"
                ? await ensureToolchain(ctx, {
                    capability: "build",
                    ...(args.cubeMxRoots === undefined ? {} : { cubeMxRoots: args.cubeMxRoots }),
                    envCheck: args.envCheck,
                    signal: exec.signal,
                })
                : null;
            if (gate !== null && !gate.ok && gate.mode === "block") {
                const blocked = blockedReport(args.targetDir, args.projectName ?? "", route, gate);
                return { message: blocked.message, report: blocked };
            }
            // 探针实见决定 .vscode/launch.json 与 openocd.cfg 里的 interface。
            // 不探也能建工程（探不到就沿用模板的 cmsis-dap），但实见 ST-Link 却写 cmsis-dap
            // 会让用户按 F5 直接遇到 transport 错误——建工程时同时探测一次（pnputil 0.5–2 s）。
            let interfaceConfig;
            const subprocess = ctx.get("subprocess");
            if (subprocess !== undefined) {
                try {
                    const live = await liveProbeChoice(subprocess, exec.signal, args.targetDir);
                    // 任何 SWD 探针都按实见写：ST-Link → stlink-dap、J-Link → jlink、CMSIS-DAP/DAPLink → cmsis-dap。
                    // 只认 ST-Link 的旧条件会让 J-Link 用户拿到 cmsis-dap（openocd 找不到探针）。
                    if (live.swdProbes.length > 0)
                        interfaceConfig = live.cfg;
                }
                catch {
                    interfaceConfig = undefined;
                }
            }
            if (route === "register") {
                const report = await createRegisterProject({
                    targetDir: args.targetDir,
                    ...(args.projectName === undefined ? {} : { projectName: args.projectName }),
                    ...(args.mcu === undefined ? {} : { mcu: args.mcu }),
                    ...(args.family === undefined ? {} : { family: args.family }),
                    ...(args.overwrite === undefined ? {} : { overwrite: args.overwrite }),
                    ...(interfaceConfig === undefined ? {} : { interfaceConfig }),
                    onProgress: () => undefined,
                });
                const normalized = {
                    ok: report.ok,
                    route: "register",
                    targetDir: report.targetDir,
                    projectName: report.projectName,
                    message: report.message,
                    templateFiles: report.templateFiles,
                    driverFiles: report.driverFiles,
                    durationMs: report.durationMs,
                    warnings: report.warnings,
                    mcu: report.mcu,
                    family: report.family,
                    startup: report.startup,
                    deviceDefine: report.deviceDefine,
                    // 两条路线的报告字段对齐（HAL 与寄存器都能看到链接脚本、器件代号与容量）。
                    linkerScript: report.linkerScript,
                    deviceId: report.deviceId,
                    flashBytes: report.flashBytes,
                    ramBytes: report.ramBytes,
                    sysclkHz: report.sysclkHz,
                    clockSummary: report.clockSummary,
                    cacheDir: report.cacheRoot,
                    cacheHit: report.cacheHit,
                };
                if (gate !== null && !gate.ok)
                    normalized.warnings.unshift(gate.message);
                if (assets.status === "refreshed")
                    normalized.warnings.unshift(assets.message);
                // R5：建完骨架就把烧录门禁的三态摆出来（寄存器路线的 mcu 由 scaffold 决议带回）
                if (normalized.ok && normalized.mcu !== undefined && normalized.mcu !== null) {
                    await ensureFacts(normalized.mcu, process.env, { timeoutMs: 180_000, signal: exec.signal });
                    for (const n of generationRiskNotes(normalized.mcu))
                        normalized.warnings.push(n);
                }
                recordProjectConf(normalized);
                return { message: normalized.message, report: normalized };
            }
            const scaffold = createProjectScaffold({
                targetDir: args.targetDir,
                ...(args.projectName === undefined ? {} : { projectName: args.projectName }),
                ...(args.mcu === undefined ? {} : { mcu: args.mcu }),
                ...(args.firmwarePackage === undefined ? {} : { firmwarePackage: args.firmwarePackage }),
                ...(args.overwrite === undefined ? {} : { overwrite: args.overwrite }),
                cubeMxRoots: config.cubeMxRoots,
                binDirs: config.binDirs,
                ...(interfaceConfig === undefined ? {} : { interfaceConfig }),
            });
            // ScaffoldReport 没有 notes 字段，warn 档的警告并进 warnings（卡片照样打出来）。
            if (gate !== null && !gate.ok)
                scaffold.warnings.unshift(gate.message);
            if (assets.status === "refreshed")
                scaffold.warnings.unshift(assets.message);
            const halReport = {
                ok: scaffold.ok,
                route: "hal",
                targetDir: scaffold.targetDir,
                projectName: scaffold.projectName,
                message: scaffold.message,
                templateFiles: scaffold.templateFiles,
                driverFiles: scaffold.driverFiles,
                durationMs: scaffold.durationMs,
                warnings: scaffold.warnings,
                iocPath: scaffold.iocPath,
                ...(scaffold.firmwareRoot === undefined ? {} : { firmwareRoot: scaffold.firmwareRoot }),
                templateDir: scaffold.templateDir,
                ...(scaffold.mcu === undefined ? {} : { mcu: scaffold.mcu }),
                ...(scaffold.startup === undefined ? {} : { startup: scaffold.startup }),
                ...(scaffold.deviceDefine === undefined ? {} : { deviceDefine: scaffold.deviceDefine }),
                ...(scaffold.linkerScript === undefined ? {} : { linkerScript: scaffold.linkerScript }),
            };
            if (halReport.ok) {
                const halMcu = scaffold.mcu ?? args.mcu ?? null;
                if (halMcu !== null) {
                    await ensureFacts(halMcu, process.env, { timeoutMs: 180_000, signal: exec.signal });
                    for (const n of generationRiskNotes(halMcu))
                        halReport.warnings.push(n);
                }
            }
            recordProjectConf(halReport);
            return { message: halReport.message, report: halReport };
        },
    });
}
