// 调试后端抽象（P0，S376）：能力表与选择策略的契约。
// 这些断言存在的意义：能力表一旦被随手改成「probe-rs 也支持 trace」，选择顺序就会静默改变，
// 而调用方没有任何地方能发现——所以把「谁有什么」焊在测试里。
import assert from "node:assert/strict";
import test from "node:test";

import {
  BACKEND_DESCRIPTORS,
  chooseBackend,
  isRunnable,
  registerBackend,
} from "../lib/engine/backends/registry.js";

const byId = (id) => BACKEND_DESCRIPTORS.find((item) => item.id === id);

test("后端 id 唯一，能力表与事实一致（S376）", () => {
  const ids = BACKEND_DESCRIPTORS.map((item) => item.id);
  assert.equal(new Set(ids).size, ids.length, "id 不能重复");
  const openocd = byId("openocd").capabilities;
  assert.deepEqual(openocd, { flash: true, rtt: true, trace: true, fastRegisters: true, monitor: true, gdbServer: true });
  const prs = byId("probe-rs").capabilities;
  assert.equal(prs.flash, true);
  assert.equal(prs.rtt, true);
  assert.equal(prs.trace, false, "probe-rs 不做 SWO/ETM，别写 true");
  assert.equal(prs.fastRegisters, false, "没有 Tcl RPC 快路径");
  assert.equal(prs.monitor, false, "gdb stub 的 monitor 语义不完整");
  assert.equal(byId("esp").capabilities.rtt, false, "ESP32 没有 SEGGER RTT");
});

test("没有实现的后端不可启动；注册后才可被选中（S376）", () => {
  assert.equal(isRunnable("probe-rs"), false);
  const fake = {
    id: "probe-rs",
    label: "probe-rs",
    capabilities: byId("probe-rs").capabilities,
    availability: async () => ({ ok: true, reason: "" }),
    start: async () => ({ backend: "probe-rs", gdbPort: 1, auxPort: 0, projectDir: "", startedAt: 0 }),
    stop: async () => ({ ok: true, message: "" }),
  };
  registerBackend(fake);
  assert.equal(isRunnable("probe-rs"), true);
});

test("选择顺序：用户指定 > 能力命中 > openocd，且缺能力不静默降级（S376）", () => {
  assert.equal(chooseBackend({}).id, "openocd", "默认 openocd");
  assert.equal(chooseBackend({ preferred: "openocd" }).id, "openocd");
  // trace 只有 openocd 有：即便用户想要 probe-rs，也必须落回 openocd 并给出理由
  const traced = chooseBackend({ preferred: "probe-rs", needsTrace: true });
  assert.equal(traced.id, "openocd");
  assert.match(traced.reason, /回退|能力/);
  // rtt + flash：只剩 openocd（probe-rs 虽已注册，但这里需要 trace 之外的组合也成立）
  assert.equal(chooseBackend({ needsRtt: true, needsFlash: true }).id, "openocd");
  // 一个能力都满足不了时，返回默认值并要求调用方报错
  registerBackend({
    id: "esp",
    label: "esp",
    capabilities: byId("esp").capabilities,
    availability: async () => ({ ok: true, reason: "" }),
    start: async () => ({ backend: "esp", gdbPort: 2, auxPort: 0, projectDir: "", startedAt: 0 }),
    stop: async () => ({ ok: true, message: "" }),
  });
  assert.match(chooseBackend({ needsTrace: true, preferred: "esp" }).reason, /回退/);
});
