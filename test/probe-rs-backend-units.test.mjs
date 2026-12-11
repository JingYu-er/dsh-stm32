/**
 * probe-rs 主后端（DAPLink 轮次）：只测纯逻辑，不占探针。
 *
 * 芯片名从 .ioc 的 CPN 去封装后缀，不维护手写的封装表；gdb/download 参数
 * 与手测命令保持一致，避免产品路径和 PoC 漂移。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readIocCpn } from "../lib/engine/breakpoints.js";

import {
  buildProbeRsDownloadArgs,
  buildProbeRsGdbArgs,
  chooseProbeRsChip,
  probeRsProbeLabel,
} from "../lib/engine/probe-rs.js";
import { BACKEND_DESCRIPTORS } from "../lib/engine/backends/registry.js";

test("probe-rs 芯片名：CPN 去封装后缀后取最长前缀", () => {
  const names = ["STM32F103C8", "STM32F103CB", "STM32F103RB", "STM32F407VG"];
  assert.equal(chooseProbeRsChip("STM32F103C8T6", names).chip, "STM32F103C8");
  assert.equal(chooseProbeRsChip("STM32F407VGT6", names).chip, "STM32F407VG");
  assert.equal(chooseProbeRsChip("STM32F103C8", names).chip, "STM32F103C8");
  assert.equal(chooseProbeRsChip("STM32F103C8T6", names).ok, true);
});

test("probe-rs 芯片名：匹配不到时明确报错，不猜同族", () => {
  const result = chooseProbeRsChip("STM32F103C8T6", ["STM32F429ZI"]);
  assert.equal(result.ok, false);
  assert.match(result.reason, /找不到/);
  assert.equal(chooseProbeRsChip("", ["STM32F103C8"]).ok, false);
});

test("probe-rs gdb 参数：复位停住、端口、速度与 ELF", () => {
  const argv = buildProbeRsGdbArgs({
    binary: "probe-rs.exe", chip: "STM32F103C8", port: 3333, elfPath: "demo.elf", adapterSpeed: 1000,
  });
  assert.deepEqual(argv.slice(0, 3), ["probe-rs.exe", "gdb", "--chip"]);
  assert.ok(argv.includes("--reset-halt"));
  assert.ok(argv.includes("127.0.0.1:3333"));
  assert.ok(argv.includes("--speed"));
  assert.equal(argv[argv.length - 1], "demo.elf");
  assert.ok(argv.includes("--non-interactive"));
});

test("probe-rs gdb 参数：reset=none 时不再复位", () => {
  const argv = buildProbeRsGdbArgs({ binary: "probe-rs.exe", chip: "STM32F103C8", port: 3333, reset: "none" });
  assert.equal(argv.includes("--reset-halt"), false);
  assert.equal(argv.includes("--speed"), false);
});

test("probe-rs download 参数：始终校验，复位可选", () => {
  const argv = buildProbeRsDownloadArgs({ binary: "probe-rs.exe", chip: "STM32F103C8", elfPath: "demo.elf" });
  assert.deepEqual(argv.slice(0, 2), ["probe-rs.exe", "download"]);
  assert.ok(argv.includes("--verify"));
  assert.ok(argv.includes("--reset"));
  assert.equal(argv[argv.length - 1], "demo.elf");
  const noReset = buildProbeRsDownloadArgs({ binary: "probe-rs.exe", chip: "STM32F103C8", elfPath: "demo.elf", runAfterReset: false });
  assert.equal(noReset.includes("--reset"), false);
});

test("probe-rs list 文本：取第一条探针，不把标题当探针", () => {
  const text = "The following debug probes were found:\n[0]: CMSIS-DAP -- c251:f001-2:0001A0000000 (CMSIS-DAP)\n";
  assert.match(probeRsProbeLabel(text), /^\[0\]:\s+CMSIS-DAP/);
  assert.equal(probeRsProbeLabel("No probes found."), "");
});

test("能力表：probe-rs 能做调试/烧录，但 trace/monitor 必须为 false", () => {
  const descriptor = BACKEND_DESCRIPTORS.find((item) => item.id === "probe-rs");
  assert.ok(descriptor);
  assert.equal(descriptor.capabilities.flash, true);
  assert.equal(descriptor.capabilities.gdbServer, true);
  assert.equal(descriptor.capabilities.trace, false);
  assert.equal(descriptor.capabilities.monitor, false);
  assert.equal(descriptor.capabilities.fastRegisters, false);
});

test("寄存器版工程没有 .ioc 时，型号从 dsh-stm32.conf 的 mcu 取", () => {
  const dir = mkdtempSync(join(tmpdir(), "dsh-mcu-"));
  try {
    writeFileSync(join(dir, "dsh-stm32.conf"), "version=1\nname=release_smoke\nmcu=STM32F103C8T6\nioc=\nbuild=Debug\n");
    assert.equal(readIocCpn(dir), "STM32F103C8T6");

    // 有 .ioc 时仍以 .ioc 的 Mcu.CPN 为准，不被工程描述覆盖。
    writeFileSync(join(dir, "demo.ioc"), "Mcu.CPN=STM32F407VGT6\n");
    assert.equal(readIocCpn(dir), "STM32F407VGT6");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
