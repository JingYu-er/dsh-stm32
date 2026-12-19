/**
 * L3：stm32_doctor —— 一次性体检：工具链、残留调试进程、gdb 端口、构建产物、.ioc 告警。
 *
 * 只读工具（除了跑一下 tasklist/版本命令）。回答的是"为什么现在烧不了/调不了"，
 * 特别是"探针被谁占着"这个在 VS Code 调试与命令行工具之间最容易互相踩的问题。
 */
import { ensureAssets } from "../engine/assets.js";
import { dataAssetsState, usesLegacyAssetOverride } from "../engine/data-assets.js";
import { runDoctor } from "../engine/doctor.js";
import { describeFacts, mcuFromIoc, readFactsFor } from "../engine/facts.js";
import { resolveFirmwareDir } from "./project-dir.js";
export const DOCTOR_TOOL = "stm32_doctor";
const toolSchema = {
    type: "object",
    additionalProperties: false,
    properties: {
        id: { type: "string" },
        label: { type: "string" },
        found: { type: "boolean" },
        path: { type: "string" },
        version: { type: "string" },
        required: { type: "boolean" },
        hint: { type: "string" },
        impact: { type: "string" },
        install: { type: "array", items: { type: "string" } },
        verify: { type: "string" },
        error: { type: "string" },
    },
    required: [
        "id",
        "label",
        "found",
        "path",
        "version",
        "required",
        "hint",
        "impact",
        "install",
        "verify",
        "error",
    ],
};
const processSchema = {
    type: "object",
    additionalProperties: false,
    properties: {
        name: { type: "string" },
        pid: { type: "number" },
    },
    required: ["name", "pid"],
};
export const outputSchema = {
    type: "object",
    additionalProperties: false,
    properties: {
        message: { type: "string" },
        report: {
            type: "object",
            additionalProperties: false,
            properties: {
                ok: { type: "boolean" },
                projectDir: { type: "string" },
                message: { type: "string" },
                durationMs: { type: "number" },
                missingRequired: { type: "array", items: { type: "string" } },
                tools: { type: "array", items: toolSchema },
                capabilities: {
                    type: "object",
                    additionalProperties: false,
                    properties: {
                        build: { type: "boolean", description: "gcc + cmake + ninja 齐全" },
                        flash: { type: "boolean", description: "任一烧录后端可用（openocd 或 CubeProgrammer）" },
                        debug: { type: "boolean", description: "openocd + gdb 可用（烧录并调试）" },
                        generate: { type: "boolean", description: "CubeMX + 内置 JRE 可用（建工程/重新生成）" },
                        flashOpenocd: { type: "boolean", description: "openocd 可用（可烧录/调试，覆盖 ST-LINK/J-Link/DAPLink）" },
                        flashCubeProgrammer: { type: "boolean", description: "CubeProgrammer 可用（仅作 ST-LINK 烧录回退，不能调试）" },
                        debugOpenocd: { type: "boolean", description: "调试服务端 openocd 可用" },
                        lsp: { type: "boolean", description: "clangd 可用（编辑器语言服务，非必需）" },
                    },
                    required: ["build", "flash", "debug", "generate", "flashOpenocd", "flashCubeProgrammer", "debugOpenocd", "lsp"],
                },
                recommendations: { type: "array", items: { type: "string" }, description: "缺什么、按什么顺序装、装完怎么自检" },
                searched: { type: "array", items: { type: "string" }, description: "工具链 / CubeMX 的搜索范围（报「明明装了却找不到」时看这个）" },
                processes: { type: "array", items: processSchema },
                usb: {
                    type: "object",
                    properties: {
                        kind: { type: "string", enum: ["no-usb", "no-dap", "driver-error", "ok", "unknown"] },
                        detail: { type: "string" },
                        /** 按 VID:PID 认出的探针清单（含非 SWD 的 ST/CH341 设备，供人核对）。 */
                        probes: {
                            type: "array",
                            items: {
                                type: "object",
                                properties: {
                                    vid: { type: "string" },
                                    pid: { type: "string" },
                                    kind: { type: "string", enum: ["st-link", "cmsis-dap", "daplink", "ch341-serial", "unknown"] },
                                    label: { type: "string" },
                                },
                                required: ["vid", "pid", "kind", "label"],
                            },
                        },
                    },
                    required: ["kind", "detail", "probes"],
                },
                port: { type: "number" },
                portBusy: { type: "boolean" },
                buildDir: { type: "string" },
                elfPath: { type: "string" },
                elfSize: { type: "number" },
                iocPath: { type: "string" },
                iocWarnings: { type: "array", items: { type: "string" } },
                blockers: { type: "array", items: { type: "string" } },
                notes: { type: "array", items: { type: "string" } },
            },
            required: [
                "ok", "projectDir", "message", "durationMs", "missingRequired", "tools",
                "capabilities", "recommendations", "searched", "processes",
                "port", "portBusy", "buildDir", "elfPath", "elfSize", "iocPath", "iocWarnings", "usb", "blockers", "notes",
            ],
        },
    },
    required: ["message", "report"],
};
function formatReport(report) {
    const lines = [];
    lines.push((report.ok ? "环境就绪" : "有阻塞项") + "：" + report.message);
    lines.push("工程：" + report.projectDir);
    const caps = report.capabilities;
    lines.push("能力：" + (caps.build ? "可编译" : "编译缺组件") + " / " + (caps.flash ? "可烧录" : "烧录缺组件") +
        " / " + (caps.debug ? "可调试" : "调试缺组件") + " / " + (caps.generate ? "可建工程" : "建工程需装 CubeMX（可选）"));
    for (const tool of report.tools) {
        lines.push((tool.found ? "  OK   " : "  MISS ") + tool.id + (tool.version === "" ? "" : "  " + tool.version) +
            (tool.found ? "" : "  → " + tool.hint));
    }
    if (report.processes.length > 0) {
        lines.push("可疑进程：" + report.processes.map((process) => process.name + "(" + String(process.pid) + ")").join(" "));
    }
    lines.push("gdb 端口：" + String(report.port) + (report.portBusy ? "（被占用）" : "（空闲）"));
    lines.push("USB：" + report.usb.kind + " — " + report.usb.detail);
    if (report.buildDir !== "")
        lines.push("构建目录：" + report.buildDir);
    if (report.elfPath !== "")
        lines.push("固件：" + report.elfPath + "（" + String(report.elfSize) + " B）");
    if (report.iocPath !== "")
        lines.push(".ioc：" + report.iocPath);
    if (report.blockers.length > 0) {
        lines.push("");
        lines.push("阻塞项：");
        for (const blocker of report.blockers)
            lines.push("  ! " + blocker);
    }
    for (const note of report.notes)
        lines.push("· " + note);
    if (report.recommendations.length > 0) {
        lines.push("");
        lines.push("下一步：");
        for (const line of report.recommendations)
            lines.push("- " + line);
    }
    if (report.searched.length > 0) {
        lines.push("");
        for (const line of report.searched)
            lines.push(line);
    }
    return lines;
}
export function registerDoctor(ctx) {
    ctx.tools.register({
        name: DOCTOR_TOOL,
        description: "STM32 环境体检（只读）：工具链版本是否齐全、是否存在残留的 openocd/gdb 进程占用探针（CMSIS-DAP / ST-Link）、gdb 端口是否被占用、构建目录与 .elf 是否就位、.ioc 是否存在致命告警（例如未启用 Serial Wire）。烧录/调试失败时先执行此项检查。",
        parameters: {
            type: "object",
            additionalProperties: false,
            properties: {
                projectDir: { type: "string", description: "工程根目录；缺省为当前工作目录。" },
                binDirs: { type: "array", items: { type: "string" }, description: "工具链目录候选，优先于默认值/环境变量。" },
                cubeMxRoots: { type: "array", items: { type: "string" }, description: "STM32CubeMX 安装根目录候选。" },
                port: { type: "number", description: "gdb 端口，默认 3333。" },
                timeoutMs: { type: "number", description: "单项版本命令超时，默认 15000。" },
            },
            required: [],
        },
        timeoutMs: 2 * 60_000,
        isConcurrencySafe: () => true,
        output: {
            schema: outputSchema,
            render: (_args, value) => {
                const typed = value;
                return [{ type: "text", text: formatReport(typed.report).join("\n") }];
            },
        },
        async execute(rawArgs, exec) {
            const args = rawArgs ?? {};
            const subprocess = ctx.get("subprocess");
            if (subprocess === undefined) {
                return {
                    message: "宿主缺少 subprocess 服务，无法体检",
                    report: {
                        ok: false, projectDir: args.projectDir ?? "", message: "宿主缺少 subprocess 服务", durationMs: 0,
                        missingRequired: ["subprocess"], tools: [],
                        capabilities: {
                            build: false, flash: false, debug: false, generate: false,
                            flashOpenocd: false, flashCubeProgrammer: false, debugOpenocd: false,
                            lsp: false,
                        },
                        recommendations: ["宿主缺少 subprocess 服务：插件没法跑任何外部程序，先确认 DSH 宿主正常启动。"],
                        searched: [],
                        processes: [], usb: { kind: "unknown", probes: [], detail: "宿主没有 subprocess 服务，无法诊断 USB/探针形态。" }, port: args.port ?? 3333, portBusy: false,
                        buildDir: "", elfPath: "", elfSize: 0, iocPath: "", iocWarnings: [], blockers: ["宿主缺少 subprocess 服务"], notes: [],
                    },
                };
            }
            const resolution = await resolveFirmwareDir(ctx, args.projectDir, exec);
            // 芯片型号 / 启动文件 / 引脚一致性都要设备事实：默认来自按需缓存，显式夹具根仍走旧检查。
            // 这里**不硬失败**——体检本来就是用来回答"为什么现在烧不了"，网络不通不该让整张报告消失；
            // 拿不到事实就把原因写进 notes，其余检查（工具链/探针/端口/构建产物）照跑。
            let assets;
            if (usesLegacyAssetOverride(process.env)) {
                assets = await ensureAssets({ signal: exec.signal });
            }
            else {
                const state = dataAssetsState(process.env);
                const facts = state.files.filter((file) => file.path.startsWith("device/") && file.path.endsWith("/chips.json"));
                const ok = facts.some((file) => file.valid);
                assets = { ok, status: "", message: ok ? "" : "当前还没有已校验的设备事实缓存（运行期派生记录 " + state.total + " 项；联网后首次使用会从 ST 官方上游现场生成）" };
            }
            const report = await runDoctor(subprocess, {
                projectDir: resolution.projectDir,
                ...(args.binDirs === undefined ? {} : { binDirs: args.binDirs }),
                ...(args.cubeMxRoots === undefined ? {} : { cubeMxRoots: args.cubeMxRoots }),
                ...(args.port === undefined ? {} : { port: args.port }),
                ...(args.timeoutMs === undefined ? {} : { timeoutMs: args.timeoutMs }),
                signal: exec.signal,
            });
            if (resolution.note !== null)
                report.notes.push(resolution.note);
            if (!assets.ok) {
                report.notes.push("设备事实不可用：" + assets.message + " —— 型号↔启动文件/设备宏/链接脚本的一致性检查会跳过（其余检查不受影响）");
            }
            else if (assets.status === "refreshed") {
                report.notes.push(assets.message);
            }
            const factsMcu = mcuFromIoc(report.projectDir);
            if (factsMcu !== null)
                report.notes.push(...describeFacts(readFactsFor(factsMcu)));
            return { message: report.message, report };
        },
    });
}
