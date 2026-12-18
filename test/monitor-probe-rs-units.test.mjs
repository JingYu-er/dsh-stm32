import test from "node:test";
import assert from "node:assert/strict";
import { buildProbeRsReadArgs, parseProbeRsReadOutput } from "../lib/engine/monitor/probe-rs-cli.js";
import { monitorCapabilities, monitorService } from "../lib/engine/monitor/service.js";
import { getMonitorBackend } from "../lib/engine/monitor/registry.js";

test("M12：probe-rs CLI Monitor 内存读取参数与输出解析", () => {
  const args = buildProbeRsReadArgs({ binary: "probe-rs", chip: "STM32F103C8", address: 0x20000238, size: 4 });
  assert.deepEqual(args, [
    "probe-rs", "read", "b8", "0x20000238", "4",
    "--chip", "STM32F103C8", "--protocol", "swd", "--non-interactive",
  ]);
  const withProbe = buildProbeRsReadArgs({
    binary: "probe-rs", chip: "STM32F103C8", address: 0x20000238, size: 4, probeSelector: "c251:f001:0001A0000000",
  });
  assert.ok(withProbe.includes("--probe") && withProbe.includes("c251:f001:0001A0000000"));
  const parsed = parseProbeRsReadOutput("20000238: 37 08 1e 00\n", 4);
  assert.deepEqual([...parsed], [0x37, 0x08, 0x1e, 0x00]);
  const multiline = parseProbeRsReadOutput("0x20000238: 37 08\n0x2000023a: 1e 00\n", 4);
  assert.deepEqual([...multiline], [0x37, 0x08, 0x1e, 0x00]);
  assert.equal(parseProbeRsReadOutput("20000238: 37 08\n", 4), null);
});

test("M13：probe-rs CLI 后端已注册并在能力上区分 OpenOCD", () => {
  monitorService.configure({}, []);
  const backend = getMonitorBackend("probe-rs-cli");
  assert.ok(backend && backend.id === "probe-rs-cli" && backend.label === "probe-rs CLI");
  assert.equal(monitorService.status().capabilities.nonIntrusive, true);
  const probeRs = monitorCapabilities("probe-rs-cli", "direct");
  assert.equal(probeRs.nonIntrusive, false);
  assert.equal(probeRs.write, false);
  assert.equal(probeRs.snapshot, false);
  assert.equal(probeRs.multiCore, false);
  assert.equal(probeRs.trigger, true);
  assert.equal(monitorCapabilities("openocd-tcl", "snapshot").nonIntrusive, false);
});
