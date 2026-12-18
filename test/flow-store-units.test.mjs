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
  assert.match(future.error, /版本 99 高于当前支持的版本 2/);
  const broken = migrateProjectFlow({ version: 2, flow: { nodes: "x", edges: [] } });
  assert.equal(broken.document, null);
  assert.match(broken.error, /nodes\/edges 必须是数组/);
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
