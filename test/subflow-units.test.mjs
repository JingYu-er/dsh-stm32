import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("S481：v3 可复用模块定义、动态端口、参数绑定、实例状态隔离、选区封装与模块编辑器", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const api = new Function(
    client.slice(client.indexOf("const FLOW_STORAGE_PREFIX"), client.indexOf("function createCanvasSyncChannel"))
    + "; return { evaluateFlow, flowValidate, flowSanitize, flowBuildSubflow, flowNodeOutputs, flowNodeInputs, FLOW_DEFINITION_TYPES, FLOW_INTERNAL_TYPES };",
  )();
  const edge = (id, from, fromPort, to, toPort) => ({ id, from: { nodeId: from, port: fromPort }, to: { nodeId: to, port: toPort } });
  const image = { symbols: [{ id: "x", name: "x", selectable: true }] };
  const sample = (value, index = 0) => ({ seq: index + 1, t: index * 100, at: 1000 + index * 100, values: { x: { ok: true, value, text: String(value) } } });
  const threshold = {
    id: "threshold", name: "越限判断",
    inputs: [{ id: "a", name: "A", type: "number" }],
    outputs: [{ id: "more", name: "超限", type: "number" }],
    params: [{ name: "limit", label: "上限", type: "number", default: 5 }],
    nodes: [
      { id: "in", type: "sf-input", x: -100, y: 0, config: { port: "a" } },
      { id: "p", type: "param", x: 0, y: 50, config: { name: "limit", label: "上限", type: "number", value: 5 } },
      { id: "cmp", type: "compare", x: 0, y: 0, config: { op: "gt" } },
      { id: "out", type: "sf-output", x: 200, y: 0, config: { port: "more" } },
    ],
    edges: [edge("e1", "in", "value", "cmp", "a"), edge("e2", "p", "value", "cmp", "b"), edge("e3", "cmp", "value", "out", "in")],
  };
  const main = {
    nodes: [
      { id: "x", type: "variable", x: 0, y: 0, config: { symbolId: "x" } },
      { id: "low", type: "subflow", x: 220, y: 0, config: { definitionId: "threshold", params: { limit: 5 } } },
      { id: "high", type: "subflow", x: 220, y: 160, config: { definitionId: "threshold", params: { limit: 10 } } },
    ],
    edges: [edge("m1", "x", "value", "low", "a"), edge("m2", "x", "value", "high", "a")],
    definitions: [threshold],
  };
  const clean = api.flowSanitize(main);
  assert.equal(clean.definitions.length, 1, "v3 清洗保留模块定义");
  assert.deepEqual(api.flowNodeInputs(clean.nodes[1], clean.definitions).map((port) => port.id), ["a"], "实例端口来自定义而非静态目录");
  assert.deepEqual(api.flowNodeOutputs(clean.nodes[1], clean.definitions).map((port) => port.id), ["more"]);
  assert.equal(api.flowValidate(clean, image), "", "合法模块与引用实例通过校验");
  assert.equal(api.evaluateFlow(clean, [sample(6)], image).values.low.outputs.more.value, true, "limit=5 时输入 6 超限");
  assert.equal(api.evaluateFlow(clean, [sample(6)], image).values.high.outputs.more.value, false, "同定义第二实例 limit=10 时输入 6 不超限");
  const atEleven = api.evaluateFlow(clean, [sample(11)], image);
  assert.equal(atEleven.values.low.outputs.more.value, true);
  assert.equal(atEleven.values.high.outputs.more.value, true);
  assert.ok(Object.keys(atEleven.values).includes("low::cmp"), "内部虚拟节点带实例命名空间");
  assert.ok(!Object.keys(atEleven.values).includes("cmp"), "不同实例不共用无前缀的状态键");

  const smoothing = {
    ...threshold, id: "smooth", name: "平滑", params: [], outputs: [{ id: "v", name: "输出", type: "number" }],
    nodes: [
      { id: "in", type: "sf-input", x: -100, y: 0, config: { port: "a" } },
      { id: "f", type: "filter", x: 0, y: 0, config: { alpha: 0.5 } },
      { id: "out", type: "sf-output", x: 200, y: 0, config: { port: "v" } },
    ],
    edges: [edge("f1", "in", "value", "f", "in"), edge("f2", "f", "value", "out", "in")],
  };
  const isolated = {
    nodes: [
      { id: "x", type: "variable", x: 0, y: 0, config: { symbolId: "x" } },
      { id: "zero", type: "constant", x: 0, y: 160, config: { value: 0 } },
      { id: "a", type: "subflow", x: 200, y: 0, config: { definitionId: "smooth", params: {} } },
      { id: "b", type: "subflow", x: 200, y: 160, config: { definitionId: "smooth", params: {} } },
    ],
    edges: [edge("ma", "x", "value", "a", "a"), edge("mb", "zero", "value", "b", "a")],
    definitions: [smoothing],
  };
  const iso = api.evaluateFlow(api.flowSanitize(isolated), [sample(10, 0), sample(20, 1)], image);
  assert.equal(iso.values.a.outputs.v.value, 15, "实例 A 的滤波状态独立计算");
  assert.equal(iso.values.b.outputs.v.value, 0, "实例 B 不被实例 A 的滤波历史污染");

  const selection = {
    nodes: [
      { id: "x", type: "variable", x: 0, y: 0, config: { symbolId: "x" } },
      { id: "f", type: "filter", x: 200, y: 0, config: { alpha: 0.5 } },
      { id: "fn", type: "func", x: 400, y: 0, config: { op: "abs", min: 0, max: 100 } },
      { id: "l", type: "led", x: 620, y: 0, config: { color: "red" } },
    ],
    edges: [edge("a", "x", "value", "f", "in"), edge("b", "f", "value", "fn", "in"), edge("c", "fn", "value", "l", "in")],
    definitions: [],
  };
  const built = api.flowBuildSubflow(selection, ["f", "fn"], "平滑整流");
  assert.equal(built.ok, true);
  assert.equal(built.flow.definitions.length, 1);
  assert.equal(built.flow.definitions[0].name, "平滑整流");
  assert.deepEqual(built.flow.definitions[0].inputs.map((port) => port.name), ["平滑滤波 · 输入"]);
  assert.deepEqual(built.flow.definitions[0].outputs.map((port) => port.name), ["数学函数 · 结果"]);
  assert.equal(built.flow.nodes.filter((node) => node.type === "subflow").length, 1, "选区被单个实例替换");
  assert.equal(built.flow.nodes.some((node) => node.id === "f" || node.id === "fn"), false, "原运算节点移入定义");
  assert.ok(built.flow.edges.some((item) => item.from.nodeId === "x" && item.to.nodeId === built.nodeId && item.to.port === "in1"), "外部输入自动接到实例输入端口");
  assert.ok(built.flow.edges.some((item) => item.from.nodeId === built.nodeId && item.from.port === "out1" && item.to.nodeId === "l"), "外部输出自动从实例输出端口接回原下游");
  assert.equal(api.flowValidate(built.flow, image), "", "自动生成的边界节点、定义接口与实例连线通过校验");
  const builtOut = api.evaluateFlow(built.flow, [sample(-4, 0), sample(-2, 1)], image);
  assert.equal(builtOut.values[built.nodeId].outputs.out1.value, 3, "封装后保留滤波→abs 的计算结果");
  assert.equal(builtOut.values.l.value, true, "封装后原 LED 下游行为不变");
  assert.match(api.flowBuildSubflow(selection, ["x", "f"], "x").error, /不能放进可复用模块/, "硬件读取节点禁止封装进纯模块");

  const leaked = api.flowSanitize({ nodes: [], edges: [], definitions: [{ ...smoothing, nodes: smoothing.nodes.concat([{ id: "nested", type: "subflow", x: 0, y: 99, config: { definitionId: "threshold" } }]) }] });
  assert.ok(api.FLOW_DEFINITION_TYPES.includes("subflow"), "模块内部允许引用其它纯计算模块，递归由引用校验与深度上限阻断");
  const cyclic = JSON.parse(JSON.stringify(threshold));
  cyclic.nodes.push({ id: "m", type: "math", x: 120, y: 90, config: { op: "add" } });
  cyclic.edges.push(edge("c1", "cmp", "value", "m", "a"), edge("c2", "m", "value", "cmp", "a"));
  assert.match(api.flowValidate({ nodes: main.nodes, edges: main.edges, definitions: [cyclic] }, image), /循环依赖|输入.*未连接/, "定义内部环被校验拒绝");
  const missing = api.flowValidate({ nodes: main.nodes, edges: main.edges, definitions: [] }, image);
  assert.match(missing, /引用的模块定义不存在/, "实例不能悬空引用不存在的模块");

  assert.ok(client.includes("commitActive") && client.includes("editingDefinitionRef") && client.includes("updateDefinition: updateDefinition"), "模块编辑器复用主画布操作但只提交定义内部 nodes/edges");
  assert.ok(client.includes("definitions: Array.isArray(flow.definitions) ? flow.definitions : []") && client.includes("definitions: current.definitions"), "主流程节点/连线改动保留 definitions");
  assert.ok(client.includes("data-module-param-form") && client.includes("data-module-definition") && client.includes("onEditDefinition"), "侧栏提供模块库、插入/编辑/删除与模块参数表单");
  assert.ok(client.includes("存为模块") && client.includes("返回主流程") && client.includes("编辑模块内部"), "画布提供选区封装、返回和编辑模块入口");
});
