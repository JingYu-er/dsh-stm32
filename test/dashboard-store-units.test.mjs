import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  PROJECT_DASHBOARD_MAX_WIDGETS,
  PROJECT_DASHBOARD_VERSION,
  projectDashboardPath,
  readProjectDashboard,
  writeProjectDashboard,
} from "../lib/engine/dashboard-store.js";

test("D1：仪表盘工程文件原子写入、回读与备份", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-dash-"));
  try {
    const dashboard = {
      grid: { cols: 10, rows: 7 },
      widgets: [
        { id: "w1", nodeId: "node-1", port: "value", layout: { col: 1, row: 2, colSpan: 4, rowSpan: 4 }, config: { widget: "gauge" } },
        { id: "w2", nodeId: "node-2", port: "", layout: null, config: {} },
      ],
    };
    const first = writeProjectDashboard(dir, dashboard);
    assert.equal(first.ok, true);
    assert.equal(first.path, projectDashboardPath(dir));
    assert.equal(fs.existsSync(projectDashboardPath(dir)), true);
    const loaded = readProjectDashboard(dir);
    assert.equal(loaded.exists, true);
    assert.equal(loaded.error, "");
    assert.equal(loaded.document.version, PROJECT_DASHBOARD_VERSION);
    assert.equal(loaded.document.dashboard.grid.cols, 10);
    assert.equal(loaded.document.dashboard.widgets.length, 2);
    assert.equal(loaded.document.dashboard.widgets[0].nodeId, "node-1");
    const second = writeProjectDashboard(dir, { ...dashboard, grid: { cols: 12, rows: 8 } });
    assert.equal(second.ok, true);
    assert.equal(fs.existsSync(projectDashboardPath(dir) + ".bak"), true);
    assert.equal(readProjectDashboard(dir).document.dashboard.grid.cols, 12);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("D2：仪表盘工程文件拒绝非法结构与超量组件", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-dash-bad-"));
  try {
    assert.equal(writeProjectDashboard(dir, null).ok, false);
    assert.equal(writeProjectDashboard(dir, { widgets: "x" }).ok, false);
    const tooMany = Array.from({ length: PROJECT_DASHBOARD_MAX_WIDGETS + 1 }, (_, index) => ({ nodeId: "n-" + String(index) }));
    assert.equal(writeProjectDashboard(dir, { grid: { cols: 12, rows: 8 }, widgets: tooMany }).ok, false);
    assert.equal(readProjectDashboard(dir).exists, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
