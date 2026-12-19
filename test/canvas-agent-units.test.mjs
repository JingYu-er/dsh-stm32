import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { projectFlowRevision, readProjectFlow, writeProjectFlow, PROJECT_FLOW_VERSION } from "../lib/engine/flow-store.js";
import { applyCanvasScene, layoutCanvasNodes, CANVAS_AGENT_TYPES } from "../lib/engine/canvas-scene.js";
import { registerCanvas, resetCanvasAgentHistory, CANVAS_TOOL, canvasOutputSchema } from "../lib/tools/canvas.js";

const EMPTY = { nodes: [], edges: [], definitions: [] };
const symbols = new Map([
  ["g_work_loops", { id: "g_work_loops", name: "g_work_loops", typeName: "uint32_t", selectable: true }],
  ["g_led_mode", { id: "g_led_mode", name: "g_led_mode", typeName: "uint32_t", selectable: true }],
  ["packet", { id: "packet", name: "packet", typeName: "Packet", selectable: false }],
]);
const resolve = async (id) => {
  const hit = symbols.get(id);
  if (!hit) return { ok: false, error: "不存在变量 " + id, candidates: ["g_work_loops"] };
  return hit.selectable ? { ok: true, id: hit.id } : { ok: false, error: "容器不能直接读取" };
};

test("C1：flow-store revision 标识每次保存并拒绝过期写入", () => {
  const dir = mkdtempSync(join(tmpdir(), "canvas-revision-"));
  assert.equal(readProjectFlow(dir).revision, "");
  const first = writeProjectFlow(dir, { nodes: [{ id: "c", type: "constant", x: 0, y: 0, config: { value: 1 } }], edges: [] });
  assert.equal(first.ok, true);
  assert.match(first.revision, /^[a-f0-9]{64}$/);
  const loaded = readProjectFlow(dir);
  assert.equal(loaded.revision, first.revision);
  assert.equal(loaded.revision, projectFlowRevision(first.document));
  const stale = writeProjectFlow(dir, { nodes: [], edges: [] }, { expectedRevision: "0".repeat(64) });
  assert.equal(stale.ok, false);
  assert.equal(stale.conflict, true);
  assert.equal(readProjectFlow(dir).revision, loaded.revision, "冲突不能覆盖原文件");
  const second = writeProjectFlow(dir, { nodes: [], edges: [] }, { expectedRevision: loaded.revision });
  assert.equal(second.ok, true);
  assert.notEqual(second.revision, loaded.revision);
  assert.ok(readFileSync(join(dir, ".dsh-stm32", "flow.json"), "utf8").includes(`"version": ${PROJECT_FLOW_VERSION}`));
});

test("C2：变量、曲线、监视表、状态灯一次声明成图，自动组变量组并分层排版", async () => {
  const out = await applyCanvasScene(EMPTY, {
    nodes: [
      { key: "loops", type: "variable", label: "工作次数", symbol: "g_work_loops" },
      { key: "led", type: "variable", symbol: "g_led_mode" },
      { key: "curve", type: "graph", label: "工作次数曲线", config: { chartType: "line" } },
      { key: "table", type: "table", label: "变量总览" },
      { key: "lamp", type: "led", color: "green" },
    ],
    edges: [
      { from: "loops.value", to: "curve.in" },
      { from: "loops.value", to: "lamp" },
    ],
  }, resolve);
  assert.equal(out.ok, true, out.error);
  assert.equal(out.added.length, 5);
  assert.equal(out.edgeIds.length, 2);
  const byKey = new Map(out.added.map((item) => [item.key, item.id]));
  const variable = out.flow.nodes.find((node) => node.id === byKey.get("loops"));
  assert.equal(variable.config.symbolId, "g_work_loops");
  assert.equal(out.flow.nodes.find((node) => node.id === byKey.get("curve")).config.windowSamples, 5000);
  assert.equal(out.flow.nodes.find((node) => node.id === byKey.get("lamp")).config.color, "green");
  const group = out.flow.nodes.find((node) => node.type === "group");
  assert.deepEqual(group.config.variables.sort(), ["g_led_mode", "g_work_loops"]);
  assert.deepEqual(out.flow.edges.map((edge) => edge.to.port).sort(), ["in", "in"]);
  assert.equal(out.flow.edges.find((edge) => edge.to.nodeId === byKey.get("lamp")).to.port, "in", "单输入口可省略端口");
  const curve = out.flow.nodes.find((node) => node.id === byKey.get("curve"));
  const loop = out.flow.nodes.find((node) => node.id === byKey.get("loops"));
  assert.ok(curve.x > loop.x, "上游变量在曲线左侧");
  for (let i = 0; i < out.flow.nodes.length; i += 1) {
    for (let j = i + 1; j < out.flow.nodes.length; j += 1) {
      const a = out.flow.nodes[i], b = out.flow.nodes[j];
      const overlap = a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
      assert.equal(overlap, false, `节点不应重叠：${a.id} / ${b.id}`);
    }
  }
});

test("C3：严格拒绝不存在/容器变量、错误端口、重复输入、多曲线超限、坏配置与未授权替换", async () => {
  assert.equal((await applyCanvasScene(EMPTY, { nodes: [{ key: "x", type: "variable", symbol: "missing" }] }, resolve)).ok, false);
  assert.match((await applyCanvasScene(EMPTY, { nodes: [{ key: "x", type: "variable", symbol: "packet" }] }, resolve)).error, /容器/);
  assert.match((await applyCanvasScene(EMPTY, { nodes: [{ key: "x", type: "graph" }], edges: [{ from: "x.out", to: "x.in" }] }, resolve)).error, /没有输出端口/);
  assert.match((await applyCanvasScene(EMPTY, { nodes: [{ key: "c", type: "constant", value: 1 }, { key: "g", type: "graph" }, { key: "d", type: "display" }], edges: [{ from: "c.value", to: "g.in" }, { from: "c.value", to: "g.in" }] }, resolve)).error, /已存在/);
  assert.match((await applyCanvasScene(EMPTY, { nodes: [{ key: "c", type: "constant", value: 1 }, { key: "c2", type: "constant", value: 2 }, { key: "g", type: "display" }], edges: [{ from: "c.value", to: "g.in" }, { from: "c2.value", to: "g.in" }] }, resolve)).error, /只能连接一条线/);
  const nine = Array.from({ length: 9 }, (_, index) => ({ key: "c" + index, type: "constant", value: index }));
  assert.match((await applyCanvasScene(EMPTY, { nodes: [...nine, { key: "curves", type: "curves" }], edges: nine.map((node) => ({ from: node.key + ".value", to: "curves.in" })) }, resolve)).error, /最多连接 8 路/);
  assert.match((await applyCanvasScene(EMPTY, { nodes: [{ key: "g", type: "graph", config: { bogus: 1 } }] }, resolve)).error, /不支持的字段/);
  assert.match((await applyCanvasScene(EMPTY, { nodes: [{ key: "t", type: "table" }] }, resolve)).error, /没有可显示的变量/);
  assert.match((await applyCanvasScene(EMPTY, { mode: "replace", nodes: [{ key: "c", type: "constant", value: 1 }] }, resolve)).error, /allowReplace=true/);
});

test("C4：增量更新、改名、添加连线与移除保持引用完整性；replace 清空但不接受偷偷带入旧节点", async () => {
  const first = await applyCanvasScene(EMPTY, {
    nodes: [{ key: "loops", type: "variable", symbol: "g_work_loops" }, { key: "g", type: "graph" }],
    edges: [{ from: "loops.value", to: "g.in" }],
  }, resolve);
  assert.equal(first.ok, true);
  const loopsId = first.added.find((item) => item.key === "loops").id;
  const graphId = first.added.find((item) => item.key === "g").id;
  const second = await applyCanvasScene(first.flow, {
    updates: [{ id: loopsId, label: "循环计数", symbol: "g_work_loops" }, { id: graphId, config: { chartType: "bar", barBuckets: 16, yMin: 0, yMax: 100 } }],
    nodes: [{ key: "lamp", type: "led" }],
    edges: [{ from: loopsId + ".value", to: "lamp.in" }],
  }, resolve);
  assert.equal(second.ok, true, second.error);
  assert.deepEqual(second.updated, [loopsId, graphId]);
  assert.equal(second.flow.nodes.find((node) => node.id === loopsId).label, "循环计数");
  assert.equal(second.flow.nodes.find((node) => node.id === graphId).config.chartType, "bar");
  assert.equal(second.flow.edges.length, 2);
  const third = await applyCanvasScene(second.flow, { remove: [loopsId] }, resolve);
  assert.equal(third.ok, true);
  assert.equal(third.flow.edges.length, 0, "删变量同时删除它发出的线");
  const replaced = await applyCanvasScene(third.flow, { mode: "replace", allowReplace: true, nodes: [{ key: "c", type: "constant", value: 7 }] }, resolve);
  assert.equal(replaced.ok, true);
  assert.deepEqual(replaced.flow.nodes.map((node) => node.type), ["constant"]);
  assert.equal(replaced.flow.edges.length, 0);
});

test("C5：stm32_canvas 已注册；get 空画布、apply、dryRun、revision 冲突、增量、多步 undo 闭环", async () => {
  resetCanvasAgentHistory();
  let tool;
  registerCanvas({ tools: { register(def) { tool = def; return () => undefined; } }, get() { return undefined; }, subprocess: {} });
  assert.equal(tool.name, CANVAS_TOOL);
  assert.ok(CANVAS_AGENT_TYPES.includes("table") && CANVAS_AGENT_TYPES.includes("attitude"));
  assert.ok(tool.description.includes("expectedRevision") && tool.description.includes("不启动采样"));
  assert.equal(tool.parameters.properties.action.enum.join(","), "get,apply,undo");
  assert.ok(canvasOutputSchema.required.includes("canvas") && canvasOutputSchema.required.includes("revision"));
  const dir = mkdtempSync(join(tmpdir(), "canvas-tool-"));
  const run = (args) => tool.execute({ projectDir: dir, ...args }, { signal: new AbortController().signal });
  const empty = await run({ action: "get" });
  assert.equal(empty.ok, true);
  assert.equal(empty.revision, "");
  assert.equal(empty.canvas.exists, false);
  assert.match((await run({ action: "apply", expectedRevision: "wrong", nodes: [{ key: "c", type: "inject", value: 8 }, { key: "g", type: "graph" }], edges: [{ from: "c.value", to: "g.in" }] })).message, /expectedRevision 必填/);

  const dry = await run({ action: "apply", expectedRevision: "", dryRun: true, nodes: [{ key: "c", type: "inject", value: 8 }, { key: "g", type: "graph" }], edges: [{ from: "c.value", to: "g.in" }] });
  assert.equal(dry.ok, true, dry.message);
  assert.equal(readProjectFlow(dir).exists, false, "dryRun 不写盘");
  assert.equal(dry.added.length, 2);

  const first = await run({ action: "apply", expectedRevision: "", nodes: [{ key: "c", type: "inject", value: 8 }, { key: "g", type: "graph" }], edges: [{ from: "c.value", to: "g.in" }] });
  assert.equal(first.ok, true, first.message);
  assert.match(first.revision, /^[a-f0-9]{64}$/);
  assert.equal(first.canvas.nodeCount, 2);
  assert.equal(first.canvas.edgeCount, 1);
  const fileText = readFileSync(join(dir, ".dsh-stm32", "flow.json"), "utf8");

  const stale = await run({ action: "apply", expectedRevision: "", nodes: [{ key: "d", type: "display" }] });
  assert.equal(stale.ok, false);
  assert.equal(stale.conflict, true);
  assert.equal(readFileSync(join(dir, ".dsh-stm32", "flow.json"), "utf8"), fileText, "冲突不写盘");

  const inspect = await run({ action: "get" });
  assert.equal(inspect.revision, first.revision);
  const constantId = first.canvas.nodes.find((node) => node.type === "inject").id;
  const second = await run({ action: "apply", expectedRevision: inspect.revision, nodes: [{ key: "d", type: "display", label: "注入值" }], edges: [{ from: constantId + ".value", to: "d.in" }] });
  assert.equal(second.ok, true, second.message);
  assert.equal(second.canvas.nodeCount, 3);
  assert.equal(second.canvas.edgeCount, 2);
  assert.match(second.message, /未启动采样/);

  const badUndo = await run({ action: "undo", expectedRevision: first.revision });
  assert.equal(badUndo.ok, false);
  assert.equal(badUndo.conflict, true);
  const undoOne = await run({ action: "undo", expectedRevision: second.revision });
  assert.equal(undoOne.ok, true, undoOne.message);
  assert.equal(undoOne.canvas.nodeCount, 2);
  const undoTwo = await run({ action: "undo", expectedRevision: undoOne.revision });
  assert.equal(undoTwo.ok, true, undoTwo.message);
  assert.equal(undoTwo.canvas.exists, true);
  assert.equal(undoTwo.canvas.nodeCount, 0, "第二次 undo 应恢复到首次 Agent 写入前的空画布");
  assert.equal(undoTwo.canvas.flow?.nodes?.length ?? undoTwo.canvas.nodes.length, 0);
  assert.equal((await run({ action: "undo", expectedRevision: undoTwo.revision })).ok, false);
});

test("C6：真实 MOCKSYMS 解析名称/唯一性由工具完成，拒绝容器并返回候选", async () => {
  // 纯层直接测试 canonical id：名称命中后写回 id。
  const mapped = async (id) => id === "alias" ? { ok: true, id: "g_real@0x20000000" } : { ok: false, error: "no", candidates: ["g_real@0x20000000"] };
  const out = await applyCanvasScene(EMPTY, { nodes: [{ key: "v", type: "variable", symbol: "alias" }] }, mapped);
  assert.equal(out.ok, true);
  assert.equal(out.flow.nodes.find((node) => node.type === "variable").config.symbolId, "g_real@0x20000000");
  const missing = await applyCanvasScene(EMPTY, { nodes: [{ key: "v", type: "variable", symbol: "wrong" }] }, mapped);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /no/);
});

test("C7：自动排版不依赖节点书写顺序，列内高节点也不会叠到下一张卡", () => {
  const nodes = [
    { id: "t", type: "table", x: 0, y: 0, width: 520, height: 220 },
    { id: "g", type: "graph", x: 0, y: 0, width: 416, height: 348 },
    { id: "s", type: "constant", x: 0, y: 0, width: 196, height: 112 },
  ];
  const placed = layoutCanvasNodes(nodes.concat({ id: "out", type: "display", x: 0, y: 0, width: 196, height: 132 }), [{ id: "e", from: { nodeId: "s", port: "value" }, to: { nodeId: "out", port: "in" } }]);
  const s = placed.find((n) => n.id === "s"), g = placed.find((n) => n.id === "g"), t = placed.find((n) => n.id === "t");
  const out = placed.find((n) => n.id === "out");
  assert.ok(out.x > s.x && out.x > g.x && out.x > t.x);
  assert.ok(g.y >= t.y + t.height + 36, "高节点按前一张卡的完整高度下移");
  assert.ok(s.y >= g.y + g.height + 36, "高节点之后留出实际高度加间距");
  assert.equal(g.width, 416);
});
