import test from "node:test";
import assert from "node:assert/strict";
import { MonitorAccess } from "../lib/engine/monitor/access.js";

test("A1：一个控制会话 + 其他会话只读查看，控制动作被拒绝", () => {
  const access = new MonitorAccess(30_000);
  const idleA = access.touch("session-a", "/p", 1000);
  assert.equal(idleA.role, "controller");
  assert.equal(idleA.readOnly, false);
  const idleB = access.touch("session-b", "/p", 1000);
  assert.equal(idleB.readOnly, false, "尚未开始采集时不应锁死其他会话");
  const claim = access.claim("session-a", "/p", 1100);
  assert.equal(claim.ok, true);
  const viewer = access.touch("session-b", "/p", 1200);
  assert.equal(viewer.role, "viewer");
  assert.equal(viewer.readOnly, true);
  assert.equal(viewer.controllerSession, "session-a");
  assert.equal(viewer.viewerCount, 1);
  assert.equal(access.canControl("session-a"), true);
  assert.equal(access.canControl("session-b"), false);
  const denied = access.claim("session-b", "/p", 1300);
  assert.equal(denied.ok, false);
  assert.match(denied.message, /只读查看/);
});

test("A2：控制会话释放后查看者可恢复控制，查看者超时自动清理", () => {
  const access = new MonitorAccess(1_000);
  access.claim("session-a", "/p", 1000);
  access.touch("session-b", "/p", 1000);
  assert.equal(access.state("session-b", 1200).viewerCount, 1);
  assert.equal(access.state("session-b", 2500).viewerCount, 0, "超过 TTL 的查看者被清理");
  access.release("session-a");
  const after = access.state("session-b", 2600);
  assert.equal(after.readOnly, false);
  assert.equal(after.controllerSession, "");
  const claimB = access.claim("session-b", "/p", 2700);
  assert.equal(claimB.ok, true);
});
