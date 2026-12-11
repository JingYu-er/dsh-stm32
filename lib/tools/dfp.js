/**
 * L3：stm32_dfp —— 首次下载 DFP、之后读缓存。
 *
 * 为什么不把 DFP 放进插件：
 *   · 单个 .pack 约几十 MB，全族会撑爆 npm 包；
 *   · DFP 内的 SVD/启动文件/文档有独立的再分发条款。
 *
 * 工具只做“取到并缓存 + 报告缓存里有什么”，不在此处改工程、不碰探针。
 * 缓存根默认 %LOCALAPPDATA%\\dsh-stm32\\dfp，可用 DSH_STM32_DFP 覆盖。
 */
import fs from "node:fs";
import path from "node:path";
import { mcuFromIoc } from "../engine/facts.js";
import { dfpRootInfo, ensureDfpForPart, listDfpCache, parsePdscDevices, removeDfpCache, } from "../engine/dfp.js";
export const DFP_TOOL = "stm32_dfp";
const entrySchema = {
    type: "object",
    additionalProperties: false,
    properties: {
        pack: { type: "string" },
        version: { type: "string" },
        devices: { type: "number" },
        svds: { type: "number" },
        algorithms: { type: "number" },
        dbgconfs: { type: "number" },
        bytes: { type: "number" },
        fetchedAt: { type: "string" },
        path: { type: "string" },
    },
    required: ["pack", "version", "devices", "svds", "algorithms", "dbgconfs", "bytes", "fetchedAt", "path"],
};
const deviceSchema = {
    type: "object",
    additionalProperties: false,
    properties: {
        part: { type: "string" },
        name: { type: "string" },
        core: { type: "string" },
        clockHz: { type: "number" },
        header: { type: "string" },
        define: { type: "string" },
        svd: { type: "string" },
        pack: { type: "string" },
        version: { type: "string" },
        dir: { type: "string" },
        flashBytes: { type: "number" },
        ramBytes: { type: "number" },
        algorithmCount: { type: "number" },
        bookCount: { type: "number" },
    },
    required: ["part", "name", "core", "clockHz", "header", "define", "svd", "pack", "version", "dir", "flashBytes", "ramBytes", "algorithmCount", "bookCount"],
};
export const outputSchema = {
    type: "object",
    additionalProperties: false,
    properties: {
        action: { type: "string" },
        ok: { type: "boolean" },
        root: { type: "string" },
        origin: { type: "string" },
        message: { type: "string" },
        entries: { type: "array", items: entrySchema },
        device: deviceSchema,
    },
    required: ["action", "ok", "root", "origin", "message", "entries"],
};
function numberOfDevices(dir, pdsc) {
    try {
        const text = readText(dir, pdsc);
        if (text === "")
            return 0;
        return parsePdscDevices(text).length;
    }
    catch {
        return 0;
    }
}
function readText(dir, relative) {
    try {
        return fs.readFileSync(path.join(dir, relative), "utf8");
    }
    catch {
        return "";
    }
}
function listEntries(root) {
    return listDfpCache(root).map((entry) => ({
        pack: entry.pack,
        version: entry.version,
        devices: numberOfDevices(entry.dir, entry.manifest.pdsc),
        svds: entry.manifest.svds.length,
        algorithms: entry.manifest.algorithms.length,
        dbgconfs: entry.manifest.dbgconfs.length,
        bytes: entry.manifest.packBytes,
        fetchedAt: entry.manifest.fetchedAt,
        path: entry.dir,
    }));
}
export function registerDfp(ctx) {
    ctx.tools.register({
        name: DFP_TOOL,
        description: "DFP（CMSIS Device Family Pack）首次下载 / 缓存管理。DFP 是 Keil/CMSIS 的设备支持包，内含 SVD、Flash 算法、启动文件、内存/内核/封装事实和文档链接；插件不把 DFP 打进仓库，第一次按型号下载到缓存，之后只读缓存。action=list 看已缓存；fetch 按 mcu 或工程 .ioc 下载并解出 SVD/FLM/dbgconf；remove 删一个 pack 或 pack@version（id=all 需 confirm）。",
        parameters: {
            type: "object",
            additionalProperties: false,
            properties: {
                action: { type: "string", enum: ["list", "fetch", "remove"], description: "list（默认）/ fetch / remove" },
                mcu: { type: "string", description: "芯片型号，例如 STM32F103C8T6（fetch 用；省略时从 projectDir 的 .ioc 读 Mcu.CPN）" },
                projectDir: { type: "string", description: "工程目录；省略 mcu 时从这里找 .ioc" },
                id: { type: "string", description: "remove 用：pack 名（Keil.STM32F1xx_DFP）、pack@version，或 all" },
                confirm: { type: "boolean", description: "remove id=all 时必须为 true" },
                force: { type: "boolean", description: "fetch 时忽略已有缓存，重新下载" },
            },
            required: [],
        },
        timeoutMs: 10 * 60_000,
        isConcurrencySafe: () => false,
        output: {
            schema: outputSchema,
            render: (_args, value) => {
                const typed = value;
                const lines = [typed.message];
                lines.push("DFP 缓存：" + typed.root + "（来源：" + typed.origin + "）");
                for (const entry of typed.entries) {
                    lines.push("· " + entry.pack + "@" + entry.version + "：" + String(entry.devices) + " 个器件 / "
                        + String(entry.svds) + " 个 SVD / " + String(entry.algorithms) + " 个 FLM / "
                        + String(entry.dbgconfs) + " 个 dbgconf，" + (entry.bytes / 1024 / 1024).toFixed(1) + " MB");
                }
                if (typed.device !== undefined) {
                    lines.push("选中器件：" + typed.device.part + " → " + typed.device.name + "（" + typed.device.core
                        + "，" + String(typed.device.clockHz / 1_000_000) + " MHz）");
                    lines.push("  Flash " + String(typed.device.flashBytes) + " B / RAM " + String(typed.device.ramBytes) + " B");
                    lines.push("  SVD：" + typed.device.svd + "；头文件：" + typed.device.header + "；宏：" + typed.device.define);
                    lines.push("  缓存目录：" + typed.device.dir);
                }
                return [{ type: "text", text: lines.join("\n") }];
            },
        },
        async execute(rawArgs, _exec) {
            const args = rawArgs ?? {};
            const action = (args.action ?? "list").trim().toLowerCase();
            const info = dfpRootInfo();
            const entries = listEntries(info.root);
            const fail = (message) => ({ action, ok: false, root: info.root, origin: info.origin, message, entries });
            if (action === "list") {
                return {
                    action,
                    ok: true,
                    root: info.root,
                    origin: info.origin,
                    message: entries.length === 0 ? "DFP 缓存为空；用 action=fetch + mcu 首次下载" : "已缓存 " + String(entries.length) + " 个 DFP",
                    entries,
                };
            }
            if (action === "remove") {
                const id = (args.id ?? "").trim();
                if (id === "")
                    return fail("remove 需要 id：pack 名、pack@version，或 all");
                if (id === "all" && args.confirm !== true)
                    return fail("删除全部 DFP 缓存必须显式 confirm=true");
                const removed = removeDfpCache(info.root, id);
                return {
                    action,
                    ok: removed.length > 0,
                    root: info.root,
                    origin: info.origin,
                    message: removed.length === 0 ? "缓存里没有匹配 " + id + " 的 DFP" : "已删除 " + String(removed.length) + " 个目录",
                    entries: listEntries(info.root),
                };
            }
            if (action !== "fetch")
                return fail("未知 action：" + action);
            let mcu = (args.mcu ?? "").trim();
            if (mcu === "" && (args.projectDir ?? "").trim() !== "")
                mcu = mcuFromIoc((args.projectDir ?? "").trim()) ?? "";
            if (mcu === "")
                return fail("fetch 需要 mcu，或给一个含 .ioc 的 projectDir");
            try {
                const ensured = await ensureDfpForPart(mcu, { force: args.force === true });
                const device = ensured.device;
                const flash = device.memories.find((item) => item.id.toUpperCase().includes("ROM") || item.id.toUpperCase().includes("FLASH"));
                const ram = device.memories.find((item) => item.id.toUpperCase().includes("RAM"));
                return {
                    action,
                    ok: true,
                    root: info.root,
                    origin: info.origin,
                    message: "已缓存 " + ensured.pack + "@" + ensured.version,
                    entries: listEntries(info.root),
                    device: {
                        part: mcu.toUpperCase(),
                        name: device.name,
                        core: device.core,
                        clockHz: device.clockHz,
                        header: device.header,
                        define: device.define,
                        svd: device.svd,
                        pack: ensured.pack,
                        version: ensured.version,
                        dir: ensured.dir,
                        flashBytes: flash?.size ?? 0,
                        ramBytes: ram?.size ?? 0,
                        algorithmCount: device.algorithms.length,
                        bookCount: device.books.length,
                    },
                };
            }
            catch (error) {
                return fail("DFP 获取失败：" + (error instanceof Error ? error.message : String(error)));
            }
        },
    });
}
