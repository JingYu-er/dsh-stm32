import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  PROJECT_FLOW_VERSION,
  migrateProjectFlow,
  projectFlowPath,
  readProjectFlow,
  writeProjectFlow,
} from "../lib/engine/flow-store.js";

function makeProject() {
  return mkdtempSync(join(tmpdir(), "dsh-flow-store-"));
}

test("F1：旧版 v1 流程文档迁移到 v2 并规范化节点/连线", () => {
  const migrated = migrateProjectFlow({
    version: 1,
    nodes: [
      { id: "n1", type: "variable", x: 10.4, y: 20.6, config: { symbolId: "g_work_loops" } },
      { id: "bad", type: "", x: 1, y: 2 },
      { id: "n1", type: "constant", x: 3, y: 4 },
      { id: "n2", type: "display", x: "5", y: 9 },
    ],
    edges: [
      { id: "e1", from: { nodeId: "n1", port: "value" }, to: { nodeId: "n2", port: "in" } },
      { id: "e2", from: { nodeId: "missing", port: "value" }, to: { nodeId: "n2", port: "in" } },
    ],
  }, "2026-12-17T00:00:00.000Z");
  assert.equal(migrated.error, "");
  assert.equal(migrated.migrated, true);
  assert.equal(migrated.document.version, PROJECT_FLOW_VERSION);
  assert.equal(migrated.document.savedAt, "2026-12-17T00:00:00.000Z");
  assert.equal(migrated.document.flow.nodes.length, 2);
  assert.equal(migrated.document.flow.nodes[0].x, 10);
  assert.equal(migrated.document.flow.nodes[0].y, 21);
  assert.equal(migrated.document.flow.edges.length, 1);
});

test("F2：未来版本与损坏文档被明确拒绝", () => {
  const future = migrateProjectFlow({ version: 99, flow: { nodes: [], edges: [] } });
  assert.equal(future.document, null);
  assert.match(future.error, /版本 99 高于当前支持的版本 \d+/);
  const broken = migrateProjectFlow({ version: 2, flow: { nodes: "x", edges: [] } });
  assert.equal(broken.document, null);
  assert.match(broken.error, /nodes\/edges 必须是数组/);
});

test("F5：v3 流程文档保留模块定义、接口、参数与内部边界节点；旧文档迁移为空模块表", () => {
  const old = migrateProjectFlow({ version: 2, flow: { nodes: [], edges: [] } });
  assert.deepEqual(old.document.flow.definitions, [], "v2 迁移为 v3 时补空 definitions");
  const definition = {
    id: "limit_alarm",
    name: "越限比较",
    description: "a > limit",
    inputs: [{ id: "a", name: "信号 A", type: "number" }],
    outputs: [{ id: "more", name: "超限", type: "number" }],
    params: [{ name: "limit", label: "上限", type: "number", default: 80 }],
    nodes: [
      { id: "in", type: "sf-input", x: -200, y: 0, config: { port: "a", label: "信号 A" } },
      { id: "p", type: "param", x: 0, y: 80, config: { name: "limit", label: "上限", type: "number", value: 80 } },
      { id: "cmp", type: "compare", x: 0, y: 0, config: { op: "gt" } },
      { id: "out", type: "sf-output", x: 200, y: 0, config: { port: "more", label: "超限" } },
    ],
    edges: [
      { id: "e1", from: { nodeId: "in", port: "value" }, to: { nodeId: "cmp", port: "a" } },
      { id: "e2", from: { nodeId: "p", port: "value" }, to: { nodeId: "cmp", port: "b" } },
      { id: "e3", from: { nodeId: "cmp", port: "value" }, to: { nodeId: "out", port: "in" } },
    ],
  };
  const dir = makeProject();
  try {
    const saved = writeProjectFlow(dir, {
      nodes: [{ id: "inst", type: "subflow", x: 10, y: 20, config: { definitionId: "limit_alarm", params: { limit: 42 } } }],
      edges: [],
      definitions: [definition, { id: "bad id", name: "损坏", outputs: [], nodes: [], edges: [] }],
    });
    assert.equal(saved.ok, true);
    const loaded = readProjectFlow(dir);
    assert.equal(loaded.document.version, 3);
    assert.equal(loaded.document.flow.nodes[0].type, "subflow");
    assert.equal(loaded.document.flow.definitions.length, 1, "非法模块 ID 跳过");
    assert.equal(loaded.document.flow.definitions[0].name, "越限比较");
    assert.equal(loaded.document.flow.definitions[0].params[0].default, 80);
    assert.equal(loaded.document.flow.definitions[0].inputs[0].name, "信号 A");
    assert.equal(loaded.document.flow.definitions[0].nodes.find((node) => node.type === "sf-input").config.port, "a");
    assert.equal(loaded.document.flow.definitions[0].edges.length, 3);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("F3：工程文件读写、原子替换与 .bak 备份", () => {
  const dir = makeProject();
  try {
    const path = projectFlowPath(dir);
    assert.equal(path, join(dir, ".dsh-stm32", "flow.json"));
    const first = writeProjectFlow(dir, { nodes: [{ id: "n1", type: "constant", x: 1, y: 2, config: { value: 3 }, width: 320, height: 180 }], edges: [] });
    assert.equal(first.ok, true);
    assert.equal(existsSync(path), true);
    const loaded = readProjectFlow(dir);
    assert.equal(loaded.exists, true);
    assert.equal(loaded.migrated, false);
    assert.equal(loaded.document.flow.nodes.length, 1);
    assert.equal(loaded.document.flow.nodes[0].width, 320);
    assert.equal(loaded.document.flow.nodes[0].height, 180);

    const second = writeProjectFlow(dir, { nodes: [{ id: "n2", type: "display", x: 5, y: 6 }], edges: [] });
    assert.equal(second.ok, true);
    assert.equal(existsSync(path + ".bak"), true);
    assert.match(readFileSync(path + ".bak", "utf8"), /n1/);
    assert.match(readFileSync(path, "utf8"), /n2/);
    assert.equal(readdirSync(join(dir, ".dsh-stm32")).filter((name) => name.indexOf(".tmp-") >= 0).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("F4：读取旧版 v1 工程文件返回迁移标记；无文件返回 exists=false", () => {
  const dir = makeProject();
  try {
    const empty = readProjectFlow(dir);
    assert.equal(empty.exists, false);
    const path = projectFlowPath(dir);
    mkdirSync(join(dir, ".dsh-stm32"), { recursive: true });
    writeFileSync(join(dir, ".dsh-stm32", "flow.json"), JSON.stringify({
      version: 1,
      nodes: [{ id: "n1", type: "variable", x: 0, y: 0 }],
      edges: [],
    }), "utf8");
    const loaded = readProjectFlow(dir);
    assert.equal(loaded.exists, true);
    assert.equal(loaded.migrated, true);
    assert.equal(loaded.document.version, PROJECT_FLOW_VERSION);
    assert.equal(loaded.document.flow.nodes.length, 1);
    assert.equal(path, projectFlowPath(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
