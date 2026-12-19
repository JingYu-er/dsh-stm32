const numberOut = { id: "value", label: "值", type: "number" };
const numericIn = { id: "in", label: "输入", type: "number" };
const NODE_DEFS = {
    variable: { label: "变量读取", width: 196, height: 112, inputs: [], outputs: [numberOut] },
    constant: { label: "常量", width: 196, height: 112, inputs: [], outputs: [numberOut] },
    inject: { label: "手动注入", width: 224, height: 112, inputs: [], outputs: [numberOut] },
    graph: { label: "实时曲线", width: 416, height: 348, inputs: [numericIn], outputs: [] },
    curves: { label: "多曲线", width: 420, height: 340, inputs: [{ ...numericIn, optional: true, multiple: true, maxConnections: 8 }], outputs: [] },
    table: { label: "监视表", width: 520, height: 220, inputs: [], outputs: [] },
    led: { label: "LED 状态灯", width: 210, height: 132, inputs: [numericIn], outputs: [] },
    display: { label: "数值显示", width: 196, height: 132, inputs: [numericIn], outputs: [] },
    activity: { label: "信号活动", width: 260, height: 226, inputs: [numericIn], outputs: [] },
    radar: { label: "雷达图", width: 260, height: 290, inputs: [1, 2, 3, 4, 5, 6, 7, 8].map((index) => ({ id: "v" + String(index), label: "轴 " + String(index), type: "number", optional: true })), outputs: [] },
    attitude: { label: "3D 姿态", width: 300, height: 290, inputs: [{ id: "roll", label: "Roll", type: "number", optional: true }, { id: "pitch", label: "Pitch", type: "number", optional: true }, { id: "yaw", label: "Yaw", type: "number", optional: true }], outputs: [] },
    notify: { label: "告警提示", width: 242, height: 132, inputs: [numericIn], outputs: [] },
    note: { label: "注释", width: 260, height: 112, inputs: [], outputs: [] },
};
export const CANVAS_AGENT_TYPES = Object.keys(NODE_DEFS);
const VISUAL_TYPES = ["graph", "curves", "table", "led", "display", "activity", "radar", "attitude", "notify", "note"];
const CHART_KEYS = ["chartType", "barBuckets", "barAggregate", "bins", "fftSize", "fftWindow", "spectrumDb", "yMin", "yMax", "fill"];
function asRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}
function nonEmpty(value) {
    return typeof value === "string" ? value.trim() : "";
}
function clampInt(value, fallback, low, high) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.min(high, Math.max(low, Math.round(number))) : fallback;
}
function finiteOr(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) ? number : fallback;
}
function rejectUnknown(source, allowed, where) {
    for (const key of Object.keys(source)) {
        if (source[key] !== undefined && allowed.indexOf(key) < 0)
            throw new Error(where + " 含不支持的字段：" + key);
    }
}
function chartConfig(source, withWindow) {
    const allowed = withWindow ? [...CHART_KEYS, "windowSamples", "windowSamplesVersion"] : CHART_KEYS;
    rejectUnknown(source, allowed, "图表配置");
    const type = nonEmpty(source.chartType);
    const aggregate = nonEmpty(source.barAggregate);
    const windowKind = nonEmpty(source.fftWindow);
    const yMin = source.yMin === null || source.yMin === undefined || source.yMin === "" ? null : finiteOr(source.yMin, NaN);
    const yMax = source.yMax === null || source.yMax === undefined || source.yMax === "" ? null : finiteOr(source.yMax, NaN);
    if (yMin !== null && !Number.isFinite(yMin))
        throw new Error("图表配置 yMin 必须是数值或 null");
    if (yMax !== null && !Number.isFinite(yMax))
        throw new Error("图表配置 yMax 必须是数值或 null");
    if (yMin !== null && yMax !== null && yMin >= yMax)
        throw new Error("图表配置必须满足 yMin < yMax");
    const result = {
        chartType: ["line", "bar", "histogram", "spectrum"].indexOf(type) >= 0 ? type : "line",
        barBuckets: clampInt(source.barBuckets, 32, 2, 240),
        barAggregate: aggregate === "max" || aggregate === "min" ? aggregate : "mean",
        bins: clampInt(source.bins, 24, 2, 256),
        fftSize: clampInt(source.fftSize, 1024, 256, 4096),
        fftWindow: ["hann", "hamming", "blackman", "rect"].indexOf(windowKind) >= 0 ? windowKind : "hann",
        spectrumDb: source.spectrumDb === true,
        yMin,
        yMax,
        fill: source.fill === true,
    };
    if (withWindow) {
        result.windowSamples = clampInt(source.windowSamples, 5000, 10, 20000);
        result.windowSamplesVersion = 2;
    }
    return result;
}
function normalizeConfig(type, raw) {
    if (type === "variable") {
        rejectUnknown(raw, ["symbolId"], "变量读取配置");
        const symbolId = nonEmpty(raw.symbolId);
        return { symbolId };
    }
    if (type === "constant" || type === "inject") {
        rejectUnknown(raw, ["value"], type + " 配置");
        return { value: finiteOr(raw.value, 0) };
    }
    if (type === "graph" || type === "curves")
        return chartConfig(raw, type === "graph");
    if (type === "table") {
        rejectUnknown(raw, ["hiddenVariables"], "监视表配置");
        const hidden = Array.isArray(raw.hiddenVariables) ? raw.hiddenVariables : [];
        return { hiddenVariables: Array.from(new Set(hidden.filter((item) => typeof item === "string" && item !== ""))) };
    }
    if (type === "led") {
        rejectUnknown(raw, ["color"], "LED 配置");
        return { color: ["green", "red", "amber", "blue"].indexOf(nonEmpty(raw.color)) >= 0 ? nonEmpty(raw.color) : "green" };
    }
    if (type === "notify") {
        rejectUnknown(raw, ["message", "level"], "告警配置");
        return { message: nonEmpty(raw.message) || "触发告警", level: ["info", "warn", "error"].indexOf(nonEmpty(raw.level)) >= 0 ? nonEmpty(raw.level) : "warn" };
    }
    if (type === "note") {
        rejectUnknown(raw, ["text"], "注释配置");
        return { text: typeof raw.text === "string" ? raw.text : "在此输入说明…" };
    }
    if (NODE_DEFS[type] !== undefined) {
        rejectUnknown(raw, [], type + " 配置");
        return {};
    }
    throw new Error("第一阶段不支持节点类型：" + type);
}
function defaultGroupConfig() {
    return {
        name: "", intervalMs: 200, variables: [], mode: "direct", triggerMode: "off", triggerVariable: "",
        triggerThreshold: 0, triggerRepeat: "single", triggerHoldMs: 0, triggerTimeoutMs: 0, triggerPreSamples: 0,
    };
}
function nodeWidth(node) {
    return Number.isFinite(Number(node.width)) ? Number(node.width) : (NODE_DEFS[node.type]?.width ?? 210);
}
function nodeHeight(node) {
    return Number.isFinite(Number(node.height)) ? Number(node.height) : (NODE_DEFS[node.type]?.height ?? 190);
}
function nodeTitle(node) {
    return nonEmpty(node.label) || NODE_DEFS[node.type]?.label || node.type;
}
/** 与画布“整理”相同的分层方向：每列取最宽节点，每行取节点真实高度并留固定间距。 */
export function layoutCanvasNodes(nodes, edges) {
    const levels = new Map(nodes.map((node) => [node.id, 0]));
    for (let round = 0; round < nodes.length; round += 1) {
        let changed = false;
        for (const edge of edges) {
            if (!levels.has(edge.from.nodeId) || !levels.has(edge.to.nodeId))
                continue;
            const next = Math.min(nodes.length - 1, (levels.get(edge.from.nodeId) ?? 0) + 1);
            if (next > (levels.get(edge.to.nodeId) ?? 0)) {
                levels.set(edge.to.nodeId, next);
                changed = true;
            }
        }
        if (!changed)
            break;
    }
    const groups = new Map();
    for (const node of nodes) {
        const level = levels.get(node.id) ?? 0;
        const group = groups.get(level);
        if (group === undefined)
            groups.set(level, [node]);
        else
            group.push(node);
    }
    const positions = new Map();
    let columnX = 48;
    for (const level of Array.from(groups.keys()).sort((a, b) => a - b)) {
        let rowY = 48;
        let columnWidth = 0;
        for (const node of groups.get(level) ?? []) {
            positions.set(node.id, { x: columnX, y: rowY });
            columnWidth = Math.max(columnWidth, nodeWidth(node));
            rowY += nodeHeight(node) + 36;
        }
        columnX += columnWidth + 56;
    }
    return nodes.map((node) => ({ ...node, ...(positions.get(node.id) ?? { x: 48, y: 48 }) }));
}
function takeUid(prefix, taken, seed) {
    for (let attempt = 0; attempt < 10000; attempt += 1) {
        const id = prefix + "-" + (seed + attempt).toString(36);
        if (!taken.has(id))
            return id;
    }
    return prefix + "-" + Date.now().toString(36);
}
function resolveEndpoint(raw, side, nodeMap, aliases) {
    const text = nonEmpty(raw);
    if (text === "")
        throw new Error("连线端点不能为空");
    const dot = text.lastIndexOf(".");
    const ref = dot < 0 ? text : text.slice(0, dot);
    const givenPort = dot < 0 ? "" : text.slice(dot + 1);
    const nodeId = aliases.get(ref) ?? ref;
    const node = nodeMap.get(nodeId);
    if (node === undefined)
        throw new Error("连线引用了不存在的节点：" + ref);
    if (node.type === "group")
        throw new Error("变量组不是数据流节点，不能连线：" + ref);
    const ports = side === "from" ? NODE_DEFS[node.type]?.outputs : NODE_DEFS[node.type]?.inputs;
    if (ports === undefined)
        throw new Error("第一阶段只允许给支持的节点添加连线：" + ref);
    const port = givenPort || (ports.length === 1 ? (ports[0]?.id ?? "") : "");
    if (port === "")
        throw new Error("节点 " + ref + " 有多个端口，必须写明 " + ref + "." + ports.map((item) => item.id).join("|"));
    if (!ports.some((item) => item.id === port))
        throw new Error("节点 " + ref + " 没有" + (side === "from" ? "输出" : "输入") + "端口 " + port + "；可用端口：" + ports.map((item) => item.id).join("、"));
    return { nodeId, port };
}
function inputRecords(flow, type) {
    const counts = new Map();
    for (const edge of flow.edges) {
        const target = flow.nodes.find((node) => node.id === edge.to.nodeId);
        if (target?.type === type)
            counts.set(edge.to.nodeId + ":" + edge.to.port, (counts.get(edge.to.nodeId + ":" + edge.to.port) ?? 0) + 1);
    }
    return counts;
}
export async function applyCanvasScene(current, request, resolveSymbol) {
    const fail = (error) => ({ ok: false, error, added: [], updated: [], removed: [], edgeIds: [], changes: [] });
    const mode = request.mode === undefined ? "merge" : request.mode;
    if (mode !== "merge" && mode !== "replace")
        return fail("mode 只能是 merge 或 replace");
    if (mode === "replace" && request.allowReplace !== true)
        return fail("整张替换会清除现有画布；仅在用户明确要求重置后传 mode=replace、allowReplace=true");
    if (mode === "replace" && (request.updates !== undefined || request.remove !== undefined))
        return fail("replace 不接受 updates 或 remove；请直接列出目标 nodes 与 edges");
    try {
        const sourceNodes = request.nodes === undefined ? [] : request.nodes;
        const sourceUpdates = request.updates === undefined ? [] : request.updates;
        const sourceRemove = request.remove === undefined ? [] : request.remove;
        const sourceEdges = request.edges === undefined ? [] : request.edges;
        if (!Array.isArray(sourceNodes) || !Array.isArray(sourceUpdates) || !Array.isArray(sourceRemove) || !Array.isArray(sourceEdges))
            return fail("nodes、updates、remove、edges 必须是数组");
        const definitions = mode === "replace" ? [] : (Array.isArray(current.definitions) ? current.definitions : []);
        let nodes = mode === "replace" ? [] : current.nodes.map((node) => ({ ...node, config: { ...(node.config ?? {}) } }));
        let edges = mode === "replace" ? [] : current.edges.map((edge) => ({ ...edge, from: { ...edge.from }, to: { ...edge.to } }));
        const takenNodes = new Set(nodes.map((node) => node.id));
        const takenEdges = new Set(edges.map((edge) => edge.id));
        const aliases = new Map();
        const added = [];
        const updated = [];
        const removed = [];
        const addedEdgeIds = [];
        const changes = [];
        const seed = Date.now();
        for (const rawItem of sourceRemove) {
            const id = nonEmpty(rawItem);
            if (id === "" || !nodes.some((node) => node.id === id))
                return fail("remove 引用了不存在的节点：" + id);
            const target = nodes.find((node) => node.id === id);
            if (target === undefined || NODE_DEFS[target.type] === undefined)
                return fail("第一阶段不能移除该类型的已有节点：" + id);
            if (target.type === "variable" || target.type === "table" || target.type === "graph" || target.type === "curves") {
                // 允许清理监视节点；group 属于自动管理的基础配置，不在此列表。
            }
        }
        for (const id of sourceRemove) {
            if (removed.indexOf(id) >= 0)
                continue;
            const target = nodes.find((node) => node.id === id);
            nodes = nodes.filter((node) => node.id !== id);
            edges = edges.filter((edge) => edge.from.nodeId !== id && edge.to.nodeId !== id);
            takenNodes.delete(id);
            removed.push(id);
            changes.push("移除节点 " + (target === undefined ? id : id + "（" + nodeTitle(target) + "）"));
        }
        for (const rawItem of sourceUpdates) {
            const item = asRecord(rawItem);
            if (item === null)
                return fail("updates 的每一项必须是对象");
            rejectUnknown(item, ["id", "label", "symbol", "config", "width", "height", "value"], "update");
            const id = nonEmpty(item.id);
            const index = nodes.findIndex((node) => node.id === id);
            if (id === "" || index < 0)
                return fail("updates 引用了不存在的节点：" + (id || "（空）"));
            const node = nodes[index];
            if (node === undefined)
                return fail("updates 引用了不存在的节点：" + id);
            const nodeDef = NODE_DEFS[node.type];
            if (nodeDef === undefined)
                return fail("第一阶段不支持修改该类型的已有节点：" + id + "（" + node.type + "）");
            const old = node.config ?? {};
            const patch = asRecord(item.config) ?? {};
            if (item.config !== undefined && asRecord(item.config) === null)
                return fail("update " + id + " 的 config 必须是对象");
            const symbol = nonEmpty(item.symbol);
            const configSource = { ...old, ...patch };
            if (symbol !== "")
                configSource.symbolId = symbol;
            if (node.type === "constant" || node.type === "inject") {
                if (item.value !== undefined)
                    configSource.value = item.value;
            }
            const normalized = normalizeConfig(node.type, configSource);
            if (node.type === "variable") {
                const symbolId = nonEmpty(normalized.symbolId);
                if (symbolId === "")
                    return fail("更新变量读取节点 " + id + " 时必须指定 symbol，不能留空");
                const check = await resolveSymbol(symbolId);
                if (!check.ok)
                    return fail(check.error || "变量不可用：" + symbolId);
                if (check.id !== undefined && check.id !== "")
                    normalized.symbolId = check.id;
            }
            const next = { ...node, config: normalized };
            if (item.label !== undefined) {
                if (typeof item.label !== "string")
                    return fail("update " + id + " 的 label 必须是字符串");
                if (item.label.trim().length > 80)
                    return fail("update " + id + " 的 label 不能超过 80 个字符");
                next.label = item.label.trim();
            }
            if (item.width !== undefined)
                next.width = clampInt(item.width, nodeWidth(node), 120, 640);
            if (item.height !== undefined)
                next.height = clampInt(item.height, nodeHeight(node), 60, 640);
            nodes[index] = next;
            updated.push(id);
            changes.push("更新节点 " + id + "（" + nodeTitle(next) + "）");
        }
        for (let index = 0; index < sourceNodes.length; index += 1) {
            const item = asRecord(sourceNodes[index]);
            if (item === null)
                return fail("nodes 的每一项必须是对象");
            rejectUnknown(item, ["key", "type", "label", "symbol", "value", "text", "color", "colorToken", "message", "level", "config", "width", "height", "hiddenVariables"], "node");
            const type = nonEmpty(item.type);
            if (NODE_DEFS[type] === undefined)
                return fail("第一阶段不支持节点类型：" + (type || "（空）") + "。支持：" + CANVAS_AGENT_TYPES.join("、"));
            const key = nonEmpty(item.key) || "new" + String(index + 1);
            if (aliases.has(key))
                return fail("nodes 的 key 重复：" + key);
            if (takenNodes.has(key))
                return fail("nodes 的 key 不能与已有节点 ID 相同：" + key);
            const rawConfig = item.config === undefined ? {} : asRecord(item.config);
            if (rawConfig === null)
                return fail("节点 " + key + " 的 config 必须是对象");
            rejectUnknown(rawConfig, type === "graph" || type === "curves" ? (type === "graph" ? [...CHART_KEYS, "windowSamples", "windowSamplesVersion"] : CHART_KEYS) : type === "variable" ? ["symbolId"] : type === "table" ? ["hiddenVariables"] : type === "led" ? ["color"] : type === "notify" ? ["message", "level"] : type === "note" ? ["text"] : type === "constant" || type === "inject" ? ["value"] : [], "节点 " + key + " 的配置");
            const config = { ...rawConfig };
            // 便于模型声明的高频字段映射到画布配置。
            if (type === "variable") {
                const symbol = nonEmpty(item.symbol) || nonEmpty(config.symbolId);
                if (symbol === "")
                    return fail("变量读取节点 " + key + " 必须提供 symbol（ELF 中可读的全局变量名）");
                if (nonEmpty(item.symbol) !== "" && nonEmpty(config.symbolId) !== "" && nonEmpty(item.symbol) !== nonEmpty(config.symbolId))
                    return fail("节点 " + key + " 的 symbol 与 config.symbolId 不一致");
                config.symbolId = symbol;
            }
            if (type === "constant" || type === "inject") {
                if (item.config === undefined && item.value !== undefined)
                    config.value = item.value;
            }
            if (type === "led" && item.config === undefined && item.color !== undefined)
                config.color = item.color;
            if (type === "notify") {
                if (item.config === undefined && item.message !== undefined)
                    config.message = item.message;
                if (item.config === undefined && item.level !== undefined)
                    config.level = item.level;
            }
            if (type === "note" && item.config === undefined && item.text !== undefined)
                config.text = item.text;
            if (type === "table" && item.config === undefined && item.hiddenVariables !== undefined)
                config.hiddenVariables = item.hiddenVariables;
            const normalized = normalizeConfig(type, config);
            if (type === "variable") {
                const check = await resolveSymbol(nonEmpty(normalized.symbolId));
                if (!check.ok)
                    return fail(check.error || "变量不可用：" + String(normalized.symbolId));
                if (check.id !== undefined && check.id !== "")
                    normalized.symbolId = check.id;
            }
            const id = takeUid("node", takenNodes, seed + index * 37);
            takenNodes.add(id);
            aliases.set(key, id);
            const label = typeof item.label === "string" ? item.label.trim() : "";
            if (label.length > 80)
                return fail("节点 " + key + " 的 label 不能超过 80 个字符");
            const node = { id, type, x: 48, y: 48, label, config: normalized };
            if (item.width !== undefined)
                node.width = clampInt(item.width, NODE_DEFS[type].width, 120, 640);
            if (item.height !== undefined)
                node.height = clampInt(item.height, NODE_DEFS[type].height, 60, 640);
            nodes.push(node);
            added.push({ id, key, type, label: nodeTitle(node) });
            changes.push("新增节点 " + key + " → " + id + "（" + nodeTitle(node) + "）");
        }
        const nodeMap = new Map(nodes.map((node) => [node.id, node]));
        const inputCount = inputRecords({ nodes, edges, definitions }, "curves");
        for (const rawItem of sourceEdges) {
            const item = asRecord(rawItem);
            if (item === null)
                return fail("edges 的每一项必须是对象");
            rejectUnknown(item, ["from", "to"], "edge");
            const from = resolveEndpoint(item.from, "from", nodeMap, aliases);
            const to = resolveEndpoint(item.to, "to", nodeMap, aliases);
            const sourceNode = nodeMap.get(from.nodeId);
            const targetNode = nodeMap.get(to.nodeId);
            if (sourceNode === undefined || targetNode === undefined)
                return fail("连线节点不存在");
            if (sourceNode.id === targetNode.id)
                return fail("节点不能连接自己：" + sourceNode.id);
            const input = NODE_DEFS[targetNode.type]?.inputs.find((port) => port.id === to.port);
            if (input === undefined)
                return fail("目标端口不存在：" + to.nodeId + "." + to.port);
            if (edges.some((edge) => edge.from.nodeId === from.nodeId && edge.from.port === from.port && edge.to.nodeId === to.nodeId && edge.to.port === to.port))
                return fail("连线已存在：" + from.nodeId + "." + from.port + " → " + to.nodeId + "." + to.port);
            if (input.multiple === true) {
                const key = to.nodeId + ":" + to.port;
                const count = inputCount.get(key) ?? edges.filter((edge) => edge.to.nodeId === to.nodeId && edge.to.port === to.port).length;
                if (Number.isFinite(input.maxConnections) && count >= (input.maxConnections ?? count))
                    return fail("多曲线输入最多连接 " + String(input.maxConnections) + " 路");
                inputCount.set(key, count + 1);
            }
            else if (edges.some((edge) => edge.to.nodeId === to.nodeId && edge.to.port === to.port)) {
                return fail("输入端口只能连接一条线：" + to.nodeId + "." + to.port);
            }
            const id = takeUid("edge", takenEdges, seed + (sourceEdges.indexOf(rawItem) + 1) * 101);
            takenEdges.add(id);
            edges.push({ id, from, to });
            addedEdgeIds.push(id);
            changes.push("连线 " + from.nodeId + "." + from.port + " → " + to.nodeId + "." + to.port);
        }
        // 变量组由工具维护：保留原有采样范围，把新增/改绑定的变量并入；全新画布则自动创建。
        const variableSymbols = nodes.filter((node) => node.type === "variable").map((node) => nonEmpty(node.config?.symbolId)).filter((item) => item !== "");
        const groupNodes = nodes.filter((node) => node.type === "group");
        if (groupNodes.length > 1)
            return fail("同一画布只能有一个变量组，请先手动整理已有文档");
        const existingGroup = groupNodes[0];
        if (nodes.some((node) => node.type === "table") && variableSymbols.length === 0 && (existingGroup === undefined || !Array.isArray(existingGroup.config?.variables) || existingGroup.config.variables.length === 0)) {
            return fail("监视表没有可显示的变量：请同时添加变量读取节点并绑定 symbol");
        }
        if (groupNodes.length === 0 && variableSymbols.length > 0) {
            nodes.push({ id: takeUid("node", takenNodes, seed + 991), type: "group", x: 48, y: 48, label: "", config: { ...defaultGroupConfig(), variables: Array.from(new Set(variableSymbols)) } });
            changes.push("创建变量组，采样 " + String(new Set(variableSymbols).size) + " 个变量");
        }
        else if (existingGroup !== undefined && variableSymbols.length > 0) {
            const oldVars = Array.isArray(existingGroup.config?.variables) ? existingGroup.config.variables.filter((item) => typeof item === "string") : [];
            const union = Array.from(new Set(oldVars.concat(variableSymbols)));
            if (union.length !== oldVars.length) {
                existingGroup.config = { ...defaultGroupConfig(), ...(existingGroup.config ?? {}), variables: union };
                changes.push("更新变量组，采样 " + String(union.length) + " 个变量");
            }
        }
        edges = edges.filter((edge) => nodeMap.has(edge.from.nodeId) && nodeMap.has(edge.to.nodeId));
        const layout = request.layout === undefined ? "auto" : request.layout;
        if (layout !== "auto" && layout !== "keep")
            return fail("layout 只能是 auto 或 keep");
        if (layout === "auto")
            nodes = layoutCanvasNodes(nodes, edges);
        // 防止误把基础配置节点删掉（tool 不能操作它们）。
        if (edges.length > 2000 || nodes.length > 500)
            return fail("画布规模超过上限");
        return { ok: true, error: "", flow: { nodes, edges, definitions }, added, updated, removed, edgeIds: addedEdgeIds, changes };
    }
    catch (error) {
        return fail(error instanceof Error ? error.message : String(error));
    }
}
function summarizeConfig(node) {
    const config = node.config ?? {};
    if (node.type === "variable")
        return { symbolId: nonEmpty(config.symbolId) };
    if (node.type === "group") {
        return {
            variables: Array.isArray(config.variables) ? config.variables.filter((item) => typeof item === "string") : [],
            intervalMs: finiteOr(config.intervalMs, 200),
            triggerMode: nonEmpty(config.triggerMode) || "off",
        };
    }
    if (node.type === "graph" || node.type === "curves") {
        return Object.fromEntries(CHART_KEYS.concat(node.type === "graph" ? ["windowSamples"] : []).map((key) => [key, config[key]]));
    }
    if (node.type === "table")
        return { hiddenVariables: Array.isArray(config.hiddenVariables) ? config.hiddenVariables : [] };
    if (node.type === "led")
        return { color: nonEmpty(config.color) || "green" };
    if (node.type === "notify")
        return { message: nonEmpty(config.message), level: nonEmpty(config.level) };
    if (node.type === "note")
        return { text: typeof config.text === "string" ? config.text.slice(0, 240) : "" };
    if (node.type === "constant" || node.type === "inject")
        return { value: finiteOr(config.value, 0) };
    return {};
}
export function canvasSnapshot(flow, revision, savedAt, exists) {
    return {
        exists,
        revision,
        savedAt,
        nodeCount: flow.nodes.length,
        edgeCount: flow.edges.length,
        nodes: flow.nodes.map((node) => {
            const definition = NODE_DEFS[node.type];
            return {
                id: node.id,
                type: node.type,
                label: nodeTitle(node),
                x: node.x,
                y: node.y,
                width: nodeWidth(node),
                height: nodeHeight(node),
                ...(definition === undefined ? {} : { inputs: definition.inputs.map((port) => port.id), outputs: definition.outputs.map((port) => port.id) }),
                config: summarizeConfig(node),
            };
        }),
        edges: flow.edges.map((edge) => ({ id: edge.id, from: edge.from.nodeId + "." + edge.from.port, to: edge.to.nodeId + "." + edge.to.port })),
        definitions: (flow.definitions ?? []).map((definition) => ({ id: definition.id, name: definition.name, nodes: definition.nodes.length, edges: definition.edges.length })),
    };
}
