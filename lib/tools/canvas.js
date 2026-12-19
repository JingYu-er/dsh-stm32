/**
 * stm32_canvas：Agent 声明画布要显示什么，插件负责绑定真实 ELF 变量、组网、排版和并发保护。
 * 第一阶段只配置画布，不启动采样、不写 MCU。
 */
import { resolveProjectDir } from "./project-dir.js";
import { configSnapshot } from "../engine/web-api.js";
import { monitorService } from "../engine/monitor/service.js";
import { readProjectFlow, writeProjectFlow } from "../engine/flow-store.js";
import { applyCanvasScene, canvasSnapshot } from "../engine/canvas-scene.js";
export const CANVAS_TOOL = "stm32_canvas";
const nodeSchema = {
    type: "object",
    additionalProperties: false,
    properties: {
        key: { type: "string", description: "本次调用内的语义别名，供 edges 引用，例如 loops、curve。" },
        type: { type: "string", enum: ["variable", "constant", "inject", "graph", "curves", "table", "led", "display", "activity", "radar", "attitude", "notify", "note"] },
        label: { type: "string", description: "节点标题。" },
        symbol: { type: "string", description: "variable 的 ELF 变量名或符号 ID。" },
        value: { type: "number", description: "constant / inject 的数值。" },
        text: { type: "string", description: "note 的说明文本。" },
        color: { type: "string", enum: ["green", "red", "amber", "blue"] },
        message: { type: "string", description: "notify 的告警消息。" },
        level: { type: "string", enum: ["info", "warn", "error"] },
        hiddenVariables: { type: "array", items: { type: "string" }, description: "table 的隐藏变量 ID 列表。" },
        config: { type: "object", description: "节点配置；variable 用 symbolId，graph/curves 用图表字段，table 用 hiddenVariables。" },
        width: { type: "number" },
        height: { type: "number" },
    },
    required: ["type"],
};
const updateSchema = {
    type: "object",
    additionalProperties: false,
    properties: {
        id: { type: "string" },
        label: { type: "string" },
        symbol: { type: "string" },
        value: { type: "number" },
        config: { type: "object" },
        width: { type: "number" },
        height: { type: "number" },
    },
    required: ["id"],
};
const symbolSchema = {
    type: "object",
    additionalProperties: false,
    properties: {
        id: { type: "string" }, name: { type: "string" }, typeName: { type: "string" }, kind: { type: "string" }, addressHex: { type: "string" },
    },
    required: ["id", "name", "typeName", "kind", "addressHex"],
};
const addedSchema = {
    type: "object",
    additionalProperties: false,
    properties: { id: { type: "string" }, key: { type: "string" }, type: { type: "string" }, label: { type: "string" } },
    required: ["id", "key", "type", "label"],
};
export const canvasOutputSchema = {
    type: "object",
    additionalProperties: false,
    properties: {
        ok: { type: "boolean" },
        action: { type: "string" },
        message: { type: "string" },
        projectDir: { type: "string" },
        revision: { type: "string" },
        conflict: { type: "boolean" },
        changed: { type: "array", items: { type: "string" } },
        added: { type: "array", items: addedSchema },
        updated: { type: "array", items: { type: "string" } },
        removed: { type: "array", items: { type: "string" } },
        edgeIds: { type: "array", items: { type: "string" } },
        warnings: { type: "array", items: { type: "string" } },
        symbols: { type: "array", items: symbolSchema },
        canvas: { type: "object", additionalProperties: true },
    },
    required: ["ok", "action", "message", "projectDir", "revision", "conflict", "changed", "added", "updated", "removed", "edgeIds", "warnings", "symbols", "canvas"],
};
const EMPTY_FLOW = { nodes: [], edges: [], definitions: [] };
function snapshot(flow, revision, savedAt, exists) {
    return canvasSnapshot(flow, revision, savedAt, exists);
}
const undoStacks = new Map();
function displaySymbol(symbol) {
    return { id: symbol.id, name: symbol.name, typeName: symbol.typeName, kind: symbol.kind, addressHex: symbol.addressHex };
}
/** 供纯逻辑测试清理进程内撤销栈。 */
export function resetCanvasAgentHistory() {
    undoStacks.clear();
}
function render(value) {
    const lines = [value.message];
    for (const change of value.changed)
        lines.push("  · " + change);
    for (const warning of value.warnings)
        lines.push("注意：" + warning);
    if (value.symbols.length > 0) {
        lines.push("可用变量（" + String(value.symbols.length) + " 个）：");
        for (const symbol of value.symbols)
            lines.push("  " + symbol.id + " · " + symbol.typeName + " · " + symbol.addressHex);
    }
    if (value.revision !== "")
        lines.push("revision: " + value.revision);
    return lines.join("\n");
}
export function registerCanvas(ctx) {
    ctx.tools.register({
        name: CANVAS_TOOL,
        description: "配置 dsh-stm32 画布。Agent 只声明要显示什么：get 读取当前画布摘要或检索真实 ELF 变量；apply 按语义节点、连线、自动排版原子修改并保存；undo 撤销最近一次 Agent 写入。所有写入必须带 get 返回的 expectedRevision。默认增量 merge，保护已有画布；replace 仅在用户明确要求重置并传 allowReplace=true 时可用。第一阶段只配置变量监视可视化，不启动采样、不烧录、不改 MCU。",
        parameters: {
            type: "object",
            additionalProperties: false,
            properties: {
                action: { type: "string", enum: ["get", "apply", "undo"] },
                projectDir: { type: "string", description: "工程根目录；缺省取会话工作目录。" },
                expectedRevision: { type: "string", description: "apply / undo 必填；来自最近一次 get 或 apply 返回的 revision。" },
                mode: { type: "string", enum: ["merge", "replace"], description: "apply 默认 merge 增量修改；replace 清空原有画布后用 nodes/edges 重建。" },
                allowReplace: { type: "boolean", description: "仅当用户明确要求清空或重置画布时与 mode=replace 一起传 true。" },
                dryRun: { type: "boolean", description: "apply 只校验并返回变更，不写盘。" },
                layout: { type: "string", enum: ["auto", "keep"], description: "apply 后自动分层排版（默认 auto）或保留现有坐标（keep）。" },
                nodes: { type: "array", items: nodeSchema, description: "apply 新增的节点；key 供本次 edges 引用。" },
                updates: { type: "array", items: updateSchema, description: "apply 更新现有节点；id 来自 get，不用于本调用新建节点。" },
                remove: { type: "array", items: { type: "string" }, description: "apply 要移除的现有节点 ID；相连的线一并移除。" },
                edges: { type: "array", items: { type: "object", additionalProperties: false, properties: { from: { type: "string" }, to: { type: "string" } }, required: ["from", "to"] }, description: "新增数据连线，例如 {from:'loops.value',to:'curve.in'}。" },
                includeSymbols: { type: "boolean", description: "get 时附带 ELF 可读标量符号。" },
                query: { type: "string", description: "get 时按变量名/类型过滤可读 ELF 符号；会触发 includeSymbols。" },
            },
            required: ["action"],
        },
        output: {
            schema: canvasOutputSchema,
            render: (_args, value) => [{ type: "text", text: render(value) }],
        },
        timeoutMs: 120_000,
        isConcurrencySafe: () => false,
        async execute(rawArgs, exec) {
            const args = rawArgs ?? {};
            const action = typeof args.action === "string" ? args.action : "";
            const resolution = await resolveProjectDir(ctx, args.projectDir, exec);
            const projectDir = resolution.projectDir;
            const warnings = [];
            if (resolution.note !== null)
                warnings.push(resolution.note);
            const base = (ok, message, extra) => ({
                ok, action, message, projectDir, revision: "", conflict: false, changed: [], added: [], updated: [], removed: [], edgeIds: [], warnings, symbols: [],
                canvas: snapshot(EMPTY_FLOW, "", "", false), ...extra,
            });
            if (action !== "get" && action !== "apply" && action !== "undo")
                return base(false, "action 必须是 get、apply 或 undo。");
            const loaded = readProjectFlow(projectDir);
            if (loaded.exists && loaded.document === null)
                return base(false, "读取画布失败：" + loaded.error);
            const currentFlow = loaded.document?.flow ?? EMPTY_FLOW;
            const currentRevision = loaded.exists ? loaded.revision : "";
            const currentSnapshot = snapshot(currentFlow, currentRevision, loaded.document?.savedAt ?? "", loaded.exists);
            let symbolImage = null;
            let symbolError = "";
            const loadSymbols = async () => {
                if (symbolImage !== null)
                    return symbolImage;
                if (symbolError !== "")
                    return null;
                try {
                    monitorService.configure(ctx.subprocess, configSnapshot(process.env).binDirs);
                    const result = await monitorService.listSymbols(projectDir, exec.signal);
                    if (!result.ok || result.image === null) {
                        symbolError = result.error || "ELF 符号不可用";
                        return null;
                    }
                    symbolImage = result.image.symbols;
                    return symbolImage;
                }
                catch (error) {
                    symbolError = error instanceof Error ? error.message : String(error);
                    return null;
                }
            };
            if (action === "get") {
                let symbols = [];
                const query = typeof args.query === "string" ? args.query.trim().toLowerCase() : "";
                if (args.includeSymbols === true || query !== "") {
                    const list = await loadSymbols();
                    if (list === null)
                        warnings.push("读取 ELF 符号失败：" + symbolError);
                    else {
                        symbols = list.filter((symbol) => symbol.selectable && (query === "" || symbol.id.toLowerCase().includes(query) || symbol.name.toLowerCase().includes(query) || symbol.typeName.toLowerCase().includes(query))).slice(0, 60).map(displaySymbol);
                        if (symbols.length === 60)
                            warnings.push("符号较多，只返回前 60 个匹配项；请提供更精确的 query。");
                    }
                }
                return base(true, loaded.exists ? "画布已读取：当前 revision 与摘要如下。" : "工程尚无保存的画布，可从一个空画布开始 apply。", { revision: currentRevision, canvas: currentSnapshot, symbols });
            }
            const expected = typeof args.expectedRevision === "string" ? args.expectedRevision : "";
            if (expected !== "" && !/^[a-f0-9]{64}$/.test(expected))
                return base(false, "expectedRevision 必填：请先调用 action=get，并使用返回的 revision（尚无画布文件时为空字符串）。", { revision: currentRevision, canvas: currentSnapshot });
            if (action === "undo") {
                const stack = undoStacks.get(projectDir) ?? [];
                const entry = stack[stack.length - 1];
                if (entry === undefined)
                    return base(false, "没有可撤销的 Agent 画布事务。", { revision: currentRevision, canvas: currentSnapshot });
                if (currentRevision !== expected || entry.afterRevision !== expected) {
                    return base(false, "revision 已变化：只能撤销最近一次 Agent 写入，且画布之后不能再有手动或其他修改。请重新 get。", { revision: currentRevision, conflict: true, canvas: currentSnapshot });
                }
                const restored = writeProjectFlow(projectDir, entry.before, { expectedRevision: expected });
                if (!restored.ok)
                    return base(false, restored.error ?? "撤销写入失败", { revision: restored.revision ?? currentRevision, conflict: restored.conflict === true, canvas: currentSnapshot });
                stack.pop();
                const previousUndo = stack[stack.length - 1];
                if (previousUndo !== undefined)
                    previousUndo.afterRevision = restored.revision ?? "";
                undoStacks.set(projectDir, stack);
                const flow = restored.document?.flow ?? EMPTY_FLOW;
                const revision = restored.revision ?? "";
                return base(true, "已撤销最近一次 Agent 画布事务，恢复写入前节点、连线与布局。", { revision, changed: ["恢复 " + String(flow.nodes.length) + " 个节点、" + String(flow.edges.length) + " 条连线"], canvas: snapshot(flow, revision, restored.document?.savedAt ?? "", true) });
            }
            if (currentRevision !== expected)
                return base(false, "revision 已过期：画布在 get 之后发生了变化，请重新 get 后再 apply。", { revision: currentRevision, conflict: true, canvas: currentSnapshot });
            const resolveSymbol = async (requested) => {
                const list = await loadSymbols();
                if (list === null)
                    return { ok: false, error: "无法绑定变量 " + requested + "：读取 ELF 符号失败（" + symbolError + "）" };
                const exact = list.find((symbol) => symbol.id === requested);
                if (exact !== undefined) {
                    return exact.selectable ? { ok: true, id: exact.id } : { ok: false, error: "变量 " + requested + " 是 " + exact.kind + " 容器，不能直接读取；请选内部标量成员。" };
                }
                const named = list.filter((symbol) => symbol.name === requested);
                const namedOne = named[0];
                if (named.length === 1 && namedOne !== undefined)
                    return namedOne.selectable ? { ok: true, id: namedOne.id } : { ok: false, error: "变量 " + requested + " 是 " + namedOne.kind + " 容器，不能直接读取；请选内部标量成员。" };
                if (named.length > 1)
                    return { ok: false, error: "变量名 " + requested + " 有多个地址，请改用 id。", candidates: named.slice(0, 8).map((symbol) => symbol.id) };
                const needle = requested.toLowerCase();
                const candidates = list.filter((symbol) => symbol.selectable && (symbol.id.toLowerCase().includes(needle) || symbol.name.toLowerCase().includes(needle))).slice(0, 10).map((symbol) => symbol.id);
                return { ok: false, error: candidates.length > 0 ? "ELF 中没有变量 " + requested + "；可选相近项：" + candidates.join("、") : "ELF 中没有可读变量 " + requested + "。", candidates };
            };
            const outcome = await applyCanvasScene(currentFlow, args, resolveSymbol);
            if (!outcome.ok || outcome.flow === undefined)
                return base(false, outcome.error, { revision: currentRevision, canvas: currentSnapshot });
            if (args.dryRun === true) {
                return base(true, "校验通过，dryRun 未写盘；预计：" + outcome.changes.join("；") + "。", { revision: currentRevision, changed: outcome.changes, added: outcome.added, updated: outcome.updated, removed: outcome.removed, edgeIds: outcome.edgeIds, canvas: snapshot(outcome.flow, currentRevision, loaded.document?.savedAt ?? "", loaded.exists) });
            }
            const saved = writeProjectFlow(projectDir, outcome.flow, { expectedRevision: expected });
            if (!saved.ok) {
                const latest = readProjectFlow(projectDir);
                return base(false, saved.error ?? "保存画布失败", { revision: saved.revision ?? latest.revision, conflict: saved.conflict === true, canvas: snapshot(latest.document?.flow ?? EMPTY_FLOW, latest.revision, latest.document?.savedAt ?? "", latest.exists) });
            }
            const revision = saved.revision ?? "";
            const stack = undoStacks.get(projectDir) ?? [];
            stack.push({ before: currentFlow, beforeRevision: currentRevision, afterRevision: revision });
            if (stack.length > 20)
                stack.shift();
            undoStacks.set(projectDir, stack);
            const savedFlow = saved.document?.flow ?? outcome.flow;
            return base(true, "画布已保存：" + outcome.changes.join("；") + "。仅完成配置，未启动采样。", { revision, changed: outcome.changes, added: outcome.added, updated: outcome.updated, removed: outcome.removed, edgeIds: outcome.edgeIds, canvas: snapshot(savedFlow, revision, saved.document?.savedAt ?? "", true) });
        },
    });
}
