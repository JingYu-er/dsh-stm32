import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("S482：模块多层嵌套、参数与状态隔离、递归/深度/预算校验、接口/参数管理与模块库导入导出", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const api = new Function(
    client.slice(client.indexOf("const FLOW_STORAGE_PREFIX"), client.indexOf("function createCanvasSyncChannel"))
    + "; return { evaluateFlow, flowValidate, flowSanitize, flowExpandRuntime, flowBuildVariables, flowNodeInputs, flowNodeOutputs, flowModuleWouldCycle, FLOW_DEFINITION_TYPES, FLOW_MAX_MODULE_DEPTH, FLOW_MAX_EXPANDED_NODES };",
  )();
  const edge = (id, from, fromPort, to, toPort) => ({ id, from: { nodeId: from, port: fromPort }, to: { nodeId: to, port: toPort } });
  const image = { symbols: [{ id: "x", name: "x", selectable: true }] };
  const sample = (value, index = 0) => ({ seq: index + 1, t: index * 100, at: 1000 + index * 100, values: { x: { ok: true, value, text: String(value) } } });
  const base = {
    id: "smooth", name: "平滑", inputs: [{ id: "a", name: "A", type: "number" }], outputs: [{ id: "v", name: "输出", type: "number" }], params: [],
    nodes: [
      { id: "in", type: "sf-input", x: -100, y: 0, config: { port: "a" } },
      { id: "f", type: "filter", x: 0, y: 0, config: { alpha: 0.5 } },
      { id: "out", type: "sf-output", x: 200, y: 0, config: { port: "v" } },
    ],
    edges: [edge("f1", "in", "value", "f", "in"), edge("f2", "f", "value", "out", "in")],
  };
  const outer = {
    id: "double_smooth", name: "二级平滑", inputs: [{ id: "a", name: "A", type: "number" }], outputs: [{ id: "v", name: "输出", type: "number" }], params: [],
    nodes: [
      { id: "in", type: "sf-input", x: -100, y: 0, config: { port: "a" } },
      { id: "s", type: "subflow", x: 80, y: 0, config: { definitionId: "smooth", params: {} } },
      { id: "post", type: "filter", x: 260, y: 0, config: { alpha: 0.5 } },
      { id: "out", type: "sf-output", x: 440, y: 0, config: { port: "v" } },
    ],
    edges: [edge("o1", "in", "value", "s", "a"), edge("o2", "s", "v", "post", "in"), edge("o3", "post", "value", "out", "in")],
  };
  const main = {
    nodes: [
      { id: "x", type: "variable", x: 0, y: 0, config: { symbolId: "x" } },
      { id: "z", type: "constant", x: 0, y: 160, config: { value: 0 } },
      { id: "a", type: "subflow", x: 220, y: 0, config: { definitionId: "double_smooth", params: {} } },
      { id: "b", type: "subflow", x: 220, y: 160, config: { definitionId: "double_smooth", params: {} } },
    ],
    edges: [edge("ma", "x", "value", "a", "a"), edge("mb", "z", "value", "b", "a")],
    definitions: [base, outer],
  };
  const clean = api.flowSanitize(main);
  assert.equal(clean.definitions.length, 2, "嵌套定义全部保留");
  assert.equal(clean.definitions[1].nodes.some((node) => node.type === "subflow" && node.config.definitionId === "smooth"), true, "定义内部子流程节点未被白名单清洗掉");
  assert.equal(clean.definitions[1].edges.length, 3, "定义内部指向嵌套实例的边按动态接口保留");
  assert.equal(api.flowValidate(clean, image), "", "两层模块通过验证");
  const runtime = api.flowExpandRuntime(clean);
  assert.ok(runtime.instances.some((item) => item.nodeId === "a::s"), "展开记录包含嵌套实例的作用域名");
  assert.ok(runtime.flow.nodes.some((node) => node.id === "a::s::f"), "嵌套实例内部节点自动带双前缀");
  const out = api.evaluateFlow(clean, [sample(10, 0), sample(20, 1)], image);
  assert.equal(out.values.a.outputs.v.value, 12.5, "外层滤波消费嵌套实例的输出");
  assert.equal(out.values.b.outputs.v.value, 0, "第二个两层实例的嵌套状态独立");
  assert.ok(Math.abs(out.values["a::s"].outputs.v.value - 15) < 1e-12, "内层实例输出可独立查看");
  assert.ok(Object.keys(out.values).includes("a::s::f"), "嵌套内部状态键稳定");

  const paramDef = {
    id: "limit_gate", name: "限值门控", inputs: [{ id: "a", name: "A", type: "number" }], outputs: [{ id: "v", name: "输出", type: "number" }],
    params: [{ name: "limit", label: "上限", type: "number", default: 5 }],
    nodes: [
      { id: "in", type: "sf-input", x: -100, y: 0, config: { port: "a" } },
      { id: "p", type: "param", x: 0, y: 100, config: { name: "limit", label: "上限", type: "number", value: 5 } },
      { id: "cmp", type: "compare", x: 0, y: 0, config: { op: "gt" } },
      { id: "out", type: "sf-output", x: 200, y: 0, config: { port: "v" } },
    ],
    edges: [edge("p1", "in", "value", "cmp", "a"), edge("p2", "p", "value", "cmp", "b"), edge("p3", "cmp", "value", "out", "in")],
  };
  const wrapped = {
    id: "alarm", name: "告警模块", inputs: [{ id: "a", name: "A", type: "number" }], outputs: [{ id: "v", name: "输出", type: "number" }], params: [],
    nodes: [
      { id: "in", type: "sf-input", x: -100, y: 0, config: { port: "a" } },
      { id: "g", type: "subflow", x: 80, y: 0, config: { definitionId: "limit_gate", params: { limit: 7 } } },
      { id: "out", type: "sf-output", x: 260, y: 0, config: { port: "v" } },
    ],
    edges: [edge("w1", "in", "value", "g", "a"), edge("w2", "g", "v", "out", "in")],
  };
  const withParam = api.flowSanitize({
    nodes: [{ id: "x", type: "variable", x: 0, y: 0, config: { symbolId: "x" } }, { id: "w", type: "subflow", x: 200, y: 0, config: { definitionId: "alarm", params: {} } }],
    edges: [edge("m", "x", "value", "w", "a")], definitions: [paramDef, wrapped],
  });
  assert.equal(api.evaluateFlow(withParam, [sample(8)], image).values.w.outputs.v.value, true, "外层实例保存在嵌套引用上的参数值传播到内层参数节点");
  assert.equal(api.evaluateFlow(withParam, [sample(6)], image).values.w.outputs.v.value, false, "内层参数默认值未被外层默认覆盖");

  const makeChain = (count) => {
    const defs = [];
    for (let i = 0; i < count; i += 1) {
      const id = "d" + String(i);
      if (i === count - 1) {
        defs.push({
          id, name: "直接", inputs: [{ id: "a", name: "A", type: "number" }], outputs: [{ id: "v", name: "V", type: "number" }], params: [],
          nodes: [{ id: "in", type: "sf-input", x: 0, y: 0, config: { port: "a" } }, { id: "out", type: "sf-output", x: 200, y: 0, config: { port: "v" } }],
          edges: [edge("e", "in", "value", "out", "in")],
        });
      } else {
        defs.push({
          id, name: "嵌套" + String(i), inputs: [{ id: "a", name: "A", type: "number" }], outputs: [{ id: "v", name: "V", type: "number" }], params: [],
          nodes: [{ id: "in", type: "sf-input", x: 0, y: 0, config: { port: "a" } }, { id: "next", type: "subflow", x: 100, y: 0, config: { definitionId: "d" + String(i + 1) } }, { id: "out", type: "sf-output", x: 280, y: 0, config: { port: "v" } }],
          edges: [edge("a", "in", "value", "next", "a"), edge("b", "next", "v", "out", "in")],
        });
      }
    }
    return { nodes: [{ id: "x", type: "variable", x: 0, y: 0, config: { symbolId: "x" } }, { id: "root", type: "subflow", x: 200, y: 0, config: { definitionId: "d0" } }], edges: [edge("m", "x", "value", "root", "a")], definitions: defs };
  };
  const chain8 = api.flowSanitize(makeChain(8));
  assert.equal(api.FLOW_MAX_MODULE_DEPTH, 8);
  assert.equal(api.flowValidate(chain8, image), "", "允许的最大深度 8 层通过");
  assert.equal(api.evaluateFlow(chain8, [sample(7)], image).values.root.outputs.v.value, 7, "8 层嵌套端到端传递数值");
  assert.match(api.flowValidate(api.flowSanitize(makeChain(9)), image), /嵌套超过 8 层/, "第 9 层被拒绝");

  const cyclicA = {
    id: "ca", name: "循环 A", inputs: [{ id: "a", name: "A", type: "number" }], outputs: [{ id: "v", name: "V", type: "number" }], params: [],
    nodes: [{ id: "in", type: "sf-input", x: 0, y: 0, config: { port: "a" } }, { id: "b", type: "subflow", x: 100, y: 0, config: { definitionId: "cb" } }, { id: "out", type: "sf-output", x: 280, y: 0, config: { port: "v" } }],
    edges: [edge("a1", "in", "value", "b", "a"), edge("a2", "b", "v", "out", "in")],
  };
  const cyclicB = JSON.parse(JSON.stringify(cyclicA));
  cyclicB.id = "cb"; cyclicB.name = "循环 B"; cyclicB.nodes[1].config.definitionId = "ca";
  const cycleMain = { nodes: [{ id: "x", type: "variable", x: 0, y: 0, config: { symbolId: "x" } }, { id: "r", type: "subflow", x: 200, y: 0, config: { definitionId: "ca" } }], edges: [edge("m", "x", "value", "r", "a")], definitions: [cyclicA, cyclicB] };
  const cyclicClean = api.flowSanitize(cycleMain);
  assert.equal(cyclicClean.definitions[0].edges.length, 2, "互相引用在清洗后仍保留供校验识别");
  assert.match(api.flowValidate(cyclicClean, image), /模块存在循环引用/, "间接循环依赖被明确拒绝");
  assert.equal(api.flowModuleWouldCycle(cyclicClean.definitions, "ca", "cb"), true, "嵌套插入 UI 可提前识别间接循环候选");
  assert.equal(api.flowModuleWouldCycle(clean.definitions, "double_smooth", "smooth"), false, "无环依赖仍允许在模块内继续组合");
  assert.doesNotThrow(() => api.evaluateFlow(cyclicClean, [sample(1)], image), "绕过校验直接求值循环图也不会栈溢出");

  const wideNodes = [{ id: "out", type: "sf-output", x: 500, y: 0, config: { port: "v" } }, { id: "c0", type: "constant", x: 0, y: 0, config: { value: 1 } }];
  for (let i = 1; i < 198; i += 1) wideNodes.push({ id: "c" + String(i), type: "constant", x: 0, y: i * 20, config: { value: i } });
  const wide = { id: "wide", name: "宽模块", inputs: [], outputs: [{ id: "v", name: "V", type: "number" }], params: [], nodes: wideNodes, edges: [edge("e", "c0", "value", "out", "in")] };
  const wideFlow = { nodes: [{ id: "src", type: "inject", x: 0, y: -100, config: { value: 1 } }].concat(Array.from({ length: 25 }, (_, i) => ({ id: "w" + String(i), type: "subflow", x: 0, y: i * 80, config: { definitionId: "wide" } }))), edges: [], definitions: [wide] };
  const expandedWide = api.flowExpandRuntime(api.flowSanitize(wideFlow));
  assert.match(expandedWide.error, /节点数超过上限 4000/, "展开预算阻止指数级或超宽运行图");
  assert.ok(expandedWide.flow.nodes.length <= 4000);
  assert.match(api.flowValidate(api.flowSanitize(wideFlow), image), /节点数超过上限 4000/, "运行前校验直接反馈展开预算错误，而不是静默缺输出");

  const tableImage = {
    symbols: [
      { id: "x", name: "xCount", typeName: "uint32_t", addressHex: "0x20000000", selectable: true },
      { id: "y", name: "yStatus", typeName: "uint8_t", addressHex: "0x20000004", selectable: true },
    ],
  };
  const tableOnly = api.flowSanitize({
    nodes: [
      { id: "g", type: "group", x: 0, y: 0, config: { variables: ["x", "y"] } },
      { id: "t", type: "table", x: 260, y: 0, config: { hiddenVariables: ["y", "y", "", 7] } },
    ],
    edges: [],
  });
  assert.deepEqual(api.flowBuildVariables(tableOnly), ["x", "y"], "只有变量组和监视表时，监视表默认消费变量组全部变量，无需额外变量读取节点");
  assert.equal(api.flowValidate(tableOnly, tableImage), "", "含已选变量的变量组 + 监视表可独立采样运行");
  assert.deepEqual(tableOnly.nodes.find((node) => node.id === "t").config.hiddenVariables, ["y"], "显示隐藏清单被清洗、去重并随表节点配置持久化");
  assert.equal(api.evaluateFlow(tableOnly, [sample(3)], tableImage).values.t.ok, true, "隐藏显示项不会改变或阻塞表节点的求值/采样");
  const tableOnlyGroupEmpty = JSON.parse(JSON.stringify(tableOnly));
  tableOnlyGroupEmpty.nodes[0].config.variables = [];
  assert.match(api.flowValidate(tableOnlyGroupEmpty, tableImage), /尚未选择变量/, "仅监视表引用空变量组时给出明确配置错误");
  const groupWithReader = JSON.parse(JSON.stringify(tableOnly));
  groupWithReader.nodes = groupWithReader.nodes.filter((node) => node.id !== "t");
  groupWithReader.nodes.push({ id: "r", type: "variable", x: 260, y: 0, config: { symbolId: "x" } });
  assert.equal(api.flowValidate(groupWithReader, tableImage), "", "变量读取仍可与变量组配合运行");
  assert.deepEqual(api.flowBuildVariables(groupWithReader), ["x", "y"], "即使读取节点只消费其中一个变量，采样清单仍保留整组而不是被读取节点裁剪");
  const groupOnly = { nodes: [tableOnly.nodes[0]], edges: [] };
  assert.deepEqual(api.flowBuildVariables(groupOnly), [], "既无读取节点也无监视表时，孤立变量组不会偷偷启动无效采样");
  assert.match(api.flowValidate(groupOnly, tableImage), /监视表节点/, "孤立变量组校验提示包含监视表这一合法消费方式");

  assert.ok(client.includes('removeModulePort') && client.includes('removeModuleParam') && client.includes('importModuleDefinitions'), "Hook 暴露接口删除、参数删除与模块库导入");
  assert.ok(client.includes('data-module-port-form') && client.includes('data-module-ports') && client.includes('data-module-library-editor'), "模块编辑器提供接口管理、嵌套模块插入入口");
  assert.ok(client.includes('导出模块库') && client.includes('导入模块库') && client.includes('dsh-stm32-modules'), "模块库可独立导出/导入，携带全部嵌套依赖定义");
  assert.ok(client.includes('FLOW_INTERNAL_TYPES.indexOf(node.type) >= 0') && client.includes('节点由侧栏的模块接口 / 参数管理'), "边界和参数节点不能从节点删除按钮绕过接口管理");
});
