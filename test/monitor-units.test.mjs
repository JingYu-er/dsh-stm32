import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { decodeMonitorValue } from "../lib/engine/monitor/decode.js";
import { parseElfSymbolsFromReadelf } from "../lib/engine/monitor/elf-dwarf.js";
import { parseJsonSymbolsText, parseMapSymbolsText } from "../lib/engine/monitor/json-symbols.js";
import {
  buildMdbBatches,
  buildMdbCommands,
  buildMonitorTargetList,
  parseMdbReply,
  parseTargetApNumber,
  parseTargetNames,
  targetNameForAccessPort,
} from "../lib/engine/monitor/openocd.js";
import {
  getMonitorBackend,
  getMonitorSymbolProvider,
  registerMonitorBackend,
  registerMonitorSymbolProvider,
} from "../lib/engine/monitor/registry.js";
import { monitorService, resolveMonitorProjectDir } from "../lib/engine/monitor/service.js";

test("M1：标量按 ELF 字节序解码，f32 与 bool 也可读", () => {
  const symbol = {
    id: "g",
    name: "g",
    address: 0x20000000,
    addressHex: "0x20000000",
    size: 4,
    typeName: "uint32_t",
    kind: "scalar",
    scalarKind: "u32",
    selectable: true,
  };
  assert.deepEqual(decodeMonitorValue(symbol, Buffer.from([0x04, 0x03, 0x02, 0x01]), "little"), {
    ok: true,
    value: 0x01020304,
    text: "16909060",
    raw: "0x04030201",
  });
  assert.equal(decodeMonitorValue({ ...symbol, scalarKind: "i16", size: 2 }, Buffer.from([0xff, 0xff]), "little").value, -1);
  assert.equal(decodeMonitorValue({ ...symbol, scalarKind: "u16", size: 2 }, Buffer.from([0x12, 0x34]), "big").value, 0x1234);
  assert.equal(decodeMonitorValue({ ...symbol, scalarKind: "f32" }, Buffer.from(new Float32Array([1.5]).buffer), "little").text, "1.5");
  assert.equal(decodeMonitorValue({ ...symbol, scalarKind: "bool", size: 1 }, Buffer.from([0]), "little").text, "false");
  assert.equal(decodeMonitorValue(symbol, Buffer.from([1, 2]), "little").ok, false, "字节不够要明确失败");
});

test("M2：OpenOCD mdb 批量命令与应答解析", () => {
  const commands = buildMdbCommands([
    { name: "g_work_loops", address: 0x20000238, size: 4 },
    { name: "g_led_mode", address: 0x2000005c, size: 4 },
  ]);
  assert.equal(commands[0].command, "mdb 0x20000238 4");
  assert.equal(commands[1].command, "mdb 0x2000005c 4");
  assert.deepEqual([...parseMdbReply("0x20000238: 99 03 00 00\n", 4)], [0x99, 0x03, 0x00, 0x00]);
  assert.deepEqual([...parseMdbReply("0x20000238: 99 03 00 00\r\n", 2)], [0x99, 0x03]);
  assert.equal(parseMdbReply("0x20000238: 99 03\n", 4), null);
  assert.equal(parseMdbReply("invalid command name \"mdb\"", 4), null);
});

test("M2b：连续/重叠内存区域合并为单条 mdb 并保留切片偏移", () => {
  const adjacent = buildMdbBatches([
    { name: "a", address: 0x20000000, size: 4 },
    { name: "b", address: 0x20000004, size: 2 },
  ]);
  assert.equal(adjacent.length, 1);
  assert.equal(adjacent[0].command, "mdb 0x20000000 6");
  assert.deepEqual(adjacent[0].regions.map((region) => [region.name, region.offset, region.size]), [
    ["a", 0, 4],
    ["b", 4, 2],
  ]);

  const overlapping = buildMdbBatches([
    { name: "right", address: 0x20000002, size: 4 },
    { name: "left", address: 0x20000000, size: 4 },
  ]);
  assert.equal(overlapping.length, 1);
  assert.equal(overlapping[0].size, 6);
  assert.deepEqual(overlapping[0].regions.map((region) => [region.name, region.offset]), [
    ["left", 0],
    ["right", 2],
  ]);

  const gap = buildMdbBatches([
    { name: "a", address: 0x20000000, size: 4 },
    { name: "b", address: 0x20000005, size: 4 },
  ]);
  assert.equal(gap.length, 2, "默认不跨空隙读取");
  const mergedGap = buildMdbBatches([
    { name: "a", address: 0x20000000, size: 4 },
    { name: "b", address: 0x20000005, size: 4 },
  ], 1);
  assert.equal(mergedGap.length, 1);
  assert.equal(mergedGap[0].command, "mdb 0x20000000 9");
  assert.deepEqual(mergedGap[0].regions.map((region) => region.offset), [0, 5]);
});

test("M3：DWARF 变量表解析标量/数组/结构体/重名与声明行", () => {
  const dwarf = [
    "<1><1>: Abbrev Number: 1 (DW_TAG_compile_unit)",
    "    <2><2>: Abbrev Number: 2 (DW_TAG_base_type)",
    "    <12>   DW_AT_name        : unsigned int",
    "    <13>   DW_AT_byte_size   : 4",
    "    <14>   DW_AT_encoding    : 7\t(unsigned)",
    " <2><3>: Abbrev Number: 3 (DW_TAG_typedef)",
    "    <12>   DW_AT_name        : (indirect string, offset: 0x1): uint32_t",
    "    <13>   DW_AT_type        : <0x2>",
    " <2><4>: Abbrev Number: 4 (DW_TAG_variable)",
    "    <12>   DW_AT_name        : g_counter",
    "    <13>   DW_AT_location    : 5 byte block: 3 38 02 00 20 \t(DW_OP_addr: 20000238)",
    "    <14>   DW_AT_type        : <0x3>",
    "    <15>   DW_AT_decl_line   : 47",
    " <2><5>: Abbrev Number: 5 (DW_TAG_array_type)",
    "    <13>   DW_AT_type        : <0x3>",
    " <3><6>: Abbrev Number: 6 (DW_TAG_subrange_type)",
    "    <12>   DW_AT_count       : 4",
    " <2><7>: Abbrev Number: 7 (DW_TAG_variable)",
    "    <12>   DW_AT_name        : g_arr",
    "    <13>   DW_AT_location    : 5 byte block: 3 9c 04 00 20 \t(DW_OP_addr: 2000049c)",
    "    <14>   DW_AT_type        : <0x5>",
    " <2><8>: Abbrev Number: 8 (DW_TAG_pointer_type)",
    "    <13>   DW_AT_type        : <0x3>",
    "    <14>   DW_AT_byte_size   : 4",
    " <2><9>: Abbrev Number: 9 (DW_TAG_variable)",
    "    <12>   DW_AT_name        : g_ptr",
    "    <13>   DW_AT_location    : 5 byte block: 3 a0 04 00 20 \t(DW_OP_addr: 200004a0)",
    "    <14>   DW_AT_type        : <0x8>",
    " <2><10>: Abbrev Number: 10 (DW_TAG_structure_type)",
    "    <12>   DW_AT_name        : (indirect string, offset: 0x20): rtt_up_t",
    "    <13>   DW_AT_byte_size   : 72",
    " <3><20>: Abbrev Number: 5 (DW_TAG_member)",
    "    <21>   DW_AT_name        : up_buffer",
    "    <22>   DW_AT_type        : <0x5>",
    "    <23>   DW_AT_data_member_location: 8",
    " <2><11>: Abbrev Number: 11 (DW_TAG_variable)",
    "    <12>   DW_AT_name        : g_rtt",
    "    <13>   DW_AT_location    : 5 byte block: 3 64 00 00 20 \t(DW_OP_addr: 20000064)",
    "    <14>   DW_AT_type        : <0x10>",
    " <2><12>: Abbrev Number: 12 (DW_TAG_variable)",
    "    <12>   DW_AT_name        : g_dup",
    "    <13>   DW_AT_location    : 5 byte block: 3 10 00 00 20 \t(DW_OP_addr: 20000010)",
    "    <14>   DW_AT_type        : <0x2>",
    " <2><13>: Abbrev Number: 13 (DW_TAG_variable)",
    "    <12>   DW_AT_name        : g_dup",
    "    <13>   DW_AT_location    : 5 byte block: 3 14 00 00 20 \t(DW_OP_addr: 20000014)",
    "    <14>   DW_AT_type        : <0x2>",
  ].join("\n");
  const symbols = parseElfSymbolsFromReadelf(dwarf, 4);
  const byName = new Map(symbols.map((symbol) => [symbol.name, symbol]));
  const counter = byName.get("g_counter");
  assert.equal(counter.addressHex, "0x20000238");
  assert.equal(counter.scalarKind, "u32");
  assert.equal(counter.selectable, true);
  assert.equal(counter.declLine, 47);
  const array = byName.get("g_arr");
  assert.equal(array.kind, "array");
  assert.equal(array.typeName, "uint32_t[4]");
  assert.equal(array.size, 16);
  assert.equal(array.selectable, false);
  const arrayElements = symbols.filter((symbol) => symbol.id.startsWith("g_arr["));
  assert.equal(arrayElements.length, 4, "数组要展开为 4 个标量成员");
  assert.equal(arrayElements[0].addressHex, "0x2000049c");
  assert.equal(arrayElements[0].selectable, true);
  assert.equal(arrayElements[3].addressHex, "0x200004a8");
  const pointer = byName.get("g_ptr");
  assert.equal(pointer.kind, "pointer");
  assert.equal(pointer.typeName, "uint32_t *");
  assert.equal(pointer.selectable, true);
  const structure = byName.get("g_rtt");
  assert.equal(structure.kind, "struct");
  assert.equal(structure.typeName, "rtt_up_t");
  assert.equal(structure.size, 72);
  assert.equal(structure.selectable, false);
  const member = symbols.find((symbol) => symbol.id === "g_rtt.up_buffer[0]");
  assert.ok(member, "结构体里的数组成员要展开为标量");
  assert.equal(member.addressHex, "0x2000006c");
  assert.equal(member.selectable, true);
  assert.equal(member.typeName, "uint32_t");
  const duplicates = symbols.filter((symbol) => symbol.name.startsWith("g_dup"));
  assert.equal(duplicates.length, 2);
  assert.notEqual(duplicates[0].id, duplicates[1].id, "同名不同地址要有唯一 id");
});

test("M4：Monitor 服务用可替换的 provider/backend 完成采样、暂停与清空", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "dsh-monitor-"));
  try {
    mkdirSync(join(projectDir, "build", "Debug"), { recursive: true });
    writeFileSync(join(projectDir, "CMakeLists.txt"), "cmake_minimum_required(VERSION 3.20)\n");
    writeFileSync(join(projectDir, "build", "Debug", "CMakeCache.txt"), "CMAKE_PROJECT_NAME:STATIC=demo\n");
    writeFileSync(join(projectDir, "build", "Debug", "demo.elf"), "fake elf");
    let counter = 41;
    let opened = 0;
    let closed = 0;
    registerMonitorSymbolProvider({
      id: "test-provider",
      label: "Test ELF",
      async load(elfPath) {
        return {
          provider: "test-provider",
          elfPath,
          elfMtimeMs: statSync(elfPath).mtimeMs,
          elfSize: statSync(elfPath).size,
          pointerSize: 4,
          endian: "little",
          symbols: [
            { id: "g_counter", name: "g_counter", address: 0x20000000, addressHex: "0x20000000", size: 4, typeName: "uint32_t", kind: "scalar", scalarKind: "u32", selectable: true },
            { id: "g_flag", name: "g_flag", address: 0x20000004, addressHex: "0x20000004", size: 1, typeName: "uint8_t", kind: "scalar", scalarKind: "u8", selectable: true },
          ],
        };
      },
    });
    registerMonitorBackend({
      id: "test-backend",
      label: "Test Backend",
      async open(context) {
        opened += 1;
        assert.equal(context.projectDir, projectDir);
        return {
          backend: "test-backend",
          target: projectDir,
          async readMemory() { return Buffer.alloc(0); },
          async readRegions(regions) {
            const result = new Map();
            for (const region of regions) {
              if (region.name === "g_counter") {
                const buffer = Buffer.alloc(4);
                buffer.writeUInt32LE(counter, 0);
                result.set(region.name, buffer);
                counter += 1;
              } else {
                result.set(region.name, Buffer.from([counter % 2]));
              }
            }
            return result;
          },
          isAlive() { return true; },
          async close() { closed += 1; },
        };
      },
    });
    assert.ok(getMonitorSymbolProvider("test-provider"));
    assert.ok(getMonitorBackend("test-backend"));
    assert.equal(resolveMonitorProjectDir(projectDir), projectDir);
    monitorService.configure({ spawn() { throw new Error("not used"); }, async resolveExecutable() { return ""; } }, []);
    const started = await monitorService.start({ projectDir, variables: ["g_counter", "g_flag"], intervalMs: 50, provider: "test-provider", backend: "test-backend" });
    assert.equal(started.ok, true, started.error);
    assert.equal(opened, 1);
    await new Promise((resolve) => setTimeout(resolve, 230));
    const state = monitorService.state(0);
    assert.equal(state.status.state, "running");
    assert.ok(state.samples.length >= 2, "应至少采到两拍");
    assert.ok(state.samples[0].values.g_counter.value !== undefined);
    assert.equal(typeof state.samples[0].values.g_flag.text, "string");
    monitorService.pause();
    assert.equal(monitorService.status().state, "paused");
    monitorService.resume();
    assert.equal(monitorService.status().state, "running");
    monitorService.clear();
    assert.equal(monitorService.status().seq, 0);
    assert.equal(monitorService.state().samples.length, 0);
    await monitorService.stop("test done");
    assert.equal(monitorService.status().state, "idle");
    assert.ok(closed >= 1);
  } finally {
    await monitorService.stop("test cleanup");
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("M5：Monitor 支持显式 ELF 路径并透传探针配置到后端", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "dsh-monitor-config-"));
  try {
    mkdirSync(join(projectDir, "build", "Debug"), { recursive: true });
    mkdirSync(join(projectDir, "custom"), { recursive: true });
    writeFileSync(join(projectDir, "CMakeLists.txt"), "cmake_minimum_required(VERSION 3.20)\n");
    writeFileSync(join(projectDir, "build", "Debug", "CMakeCache.txt"), "CMAKE_PROJECT_NAME:STATIC=demo\n");
    writeFileSync(join(projectDir, "custom", "manual.elf"), "fake elf");
    const explicitPath = join(projectDir, "custom", "manual.elf");
    let loadedPath = "";
    let seenContext = null;
    registerMonitorSymbolProvider({
      id: "test-provider-explicit",
      label: "Test ELF Explicit",
      async load(elfPath) {
        loadedPath = elfPath;
        return {
          provider: "test-provider-explicit",
          elfPath,
          elfMtimeMs: statSync(elfPath).mtimeMs,
          elfSize: statSync(elfPath).size,
          pointerSize: 4,
          endian: "little",
          symbols: [
            { id: "g_counter", name: "g_counter", address: 0x20000000, addressHex: "0x20000000", size: 4, typeName: "uint32_t", kind: "scalar", scalarKind: "u32", selectable: true },
          ],
        };
      },
    });
    registerMonitorBackend({
      id: "test-backend-probe",
      label: "Test Backend Probe",
      async open(context) {
        seenContext = context;
        return {
          backend: "test-backend-probe",
          target: context.projectDir,
          async readMemory() { return Buffer.alloc(4); },
          async readRegions(regions) {
            const result = new Map();
            for (const region of regions) result.set(region.name, Buffer.alloc(region.size));
            return result;
          },
          isAlive() { return true; },
          async close() {},
        };
      },
    });
    monitorService.configure({ spawn() { throw new Error("not used"); }, async resolveExecutable() { return ""; } }, []);
    const missing = await monitorService.listSymbols(projectDir, undefined, "custom/missing.elf");
    assert.equal(missing.ok, false);
    assert.match(missing.error, /指定的 ELF 不存在/u);
    const started = await monitorService.start({
      projectDir,
      variables: ["g_counter"],
      intervalMs: 50,
      provider: "test-provider-explicit",
      backend: "test-backend-probe",
      elfPath: "custom/manual.elf",
      configFile: "openocd.cfg",
      adapterSpeed: 1000,
    });
    assert.equal(started.ok, true, started.error);
    assert.equal(loadedPath, explicitPath);
    assert.equal(seenContext.elfPath, explicitPath);
    assert.equal(seenContext.configFile, "openocd.cfg");
    assert.equal(seenContext.adapterSpeed, 1000);
    assert.equal(started.status.elfPath, explicitPath);
  } finally {
    await monitorService.stop("test cleanup");
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("M6：Monitor 上升沿/下降沿触发，触发前不记录、命中后从首个样本开始", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "dsh-monitor-trigger-"));
  let sequence = [];
  let index = 0;
  try {
    mkdirSync(join(projectDir, "build", "Debug"), { recursive: true });
    writeFileSync(join(projectDir, "CMakeLists.txt"), "cmake_minimum_required(VERSION 3.20)\n");
    writeFileSync(join(projectDir, "build", "Debug", "CMakeCache.txt"), "CMAKE_PROJECT_NAME:STATIC=demo\n");
    writeFileSync(join(projectDir, "build", "Debug", "demo.elf"), "fake elf");
    registerMonitorSymbolProvider({
      id: "test-provider-trigger",
      label: "Test Trigger ELF",
      async load(elfPath) {
        return {
          provider: "test-provider-trigger",
          elfPath,
          elfMtimeMs: statSync(elfPath).mtimeMs,
          elfSize: statSync(elfPath).size,
          pointerSize: 4,
          endian: "little",
          symbols: [
            { id: "g_trigger", name: "g_trigger", address: 0x20000000, addressHex: "0x20000000", size: 4, typeName: "uint32_t", kind: "scalar", scalarKind: "u32", selectable: true },
          ],
        };
      },
    });
    registerMonitorBackend({
      id: "test-backend-trigger",
      label: "Test Trigger Backend",
      async open() {
        return {
          backend: "test-backend-trigger",
          target: projectDir,
          async readMemory() { return Buffer.alloc(4); },
          async readRegions(regions) {
            const value = sequence[Math.min(index, Math.max(0, sequence.length - 1))] ?? 0;
            index += 1;
            const result = new Map();
            for (const region of regions) {
              const buffer = Buffer.alloc(region.size);
              if (region.size >= 4) buffer.writeUInt32LE(value, 0);
              result.set(region.name, buffer);
            }
            return result;
          },
          isAlive() { return true; },
          async close() {},
        };
      },
    });
    monitorService.configure({ spawn() { throw new Error("not used"); }, async resolveExecutable() { return ""; } }, []);

    sequence = [10, 20, 40, 60, 70, 80];
    index = 0;
    const rising = await monitorService.start({
      projectDir,
      variables: ["g_trigger"],
      intervalMs: 50,
      provider: "test-provider-trigger",
      backend: "test-backend-trigger",
      trigger: { variable: "g_trigger", mode: "rising", threshold: 50 },
    });
    assert.equal(rising.ok, true, rising.error);
    assert.equal(rising.status.armed, true);
    assert.equal(rising.status.trigger?.mode, "rising");
    assert.equal(monitorService.state(0).samples.length, 0, "触发前不应有样本");
    await new Promise((resolve) => setTimeout(resolve, 360));
    const afterRising = monitorService.state(0);
    assert.equal(afterRising.status.armed, false, "上升沿命中后应退出等待触发");
    assert.ok(afterRising.samples.length >= 1);
    assert.equal(afterRising.samples[0].values.g_trigger.value, 60, "触发样本应为跨过阈值的那个值");
    assert.ok(afterRising.status.trigger.triggeredAt > 0);
    await monitorService.stop("rising test done");

    sequence = [100, 80, 60, 40, 30];
    index = 0;
    const falling = await monitorService.start({
      projectDir,
      variables: ["g_trigger"],
      intervalMs: 50,
      provider: "test-provider-trigger",
      backend: "test-backend-trigger",
      trigger: { variable: "g_trigger", mode: "falling", threshold: 50 },
    });
    assert.equal(falling.ok, true, falling.error);
    await new Promise((resolve) => setTimeout(resolve, 320));
    const afterFalling = monitorService.state(0);
    assert.ok(afterFalling.samples.length >= 1);
    assert.equal(afterFalling.samples[0].values.g_trigger.value, 40, "下降沿应在 40 命中");
    await monitorService.stop("falling test done");

    sequence = [10, 20, 40, 60, 70, 80];
    index = 0;
    const pre = await monitorService.start({
      projectDir,
      variables: ["g_trigger"],
      intervalMs: 50,
      provider: "test-provider-trigger",
      backend: "test-backend-trigger",
      trigger: { variable: "g_trigger", mode: "rising", threshold: 50, preTriggerSamples: 2 },
    });
    assert.equal(pre.ok, true, pre.error);
    await new Promise((resolve) => setTimeout(resolve, 320));
    const afterPre = monitorService.state(0);
    assert.deepEqual(
      afterPre.samples.slice(0, 3).map((sample) => sample.values.g_trigger.value),
      [20, 40, 60],
      "预触发缓冲应保留触发前 2 个样本",
    );
    assert.ok(afterPre.samples[0].t < 0, "预触发样本时间应相对触发点为负");
    assert.equal(afterPre.samples[2].t, 0, "触发样本时间应为 0");
    await monitorService.stop("pre-trigger test done");

    sequence = [80, 80, 80, 80, 80];
    index = 0;
    const held = await monitorService.start({
      projectDir,
      variables: ["g_trigger"],
      intervalMs: 50,
      provider: "test-provider-trigger",
      backend: "test-backend-trigger",
      trigger: { variable: "g_trigger", mode: "high", threshold: 70, holdMs: 80, timeoutMs: 0 },
    });
    assert.equal(held.ok, true, held.error);
    await new Promise((resolve) => setTimeout(resolve, 360));
    const afterHeld = monitorService.state(0);
    assert.equal(afterHeld.status.trigger?.timedOut, false);
    assert.ok(afterHeld.samples.length >= 1, "高电平保持满足后应开始记录");
    assert.equal(afterHeld.status.trigger?.currentValue, 80);
    await monitorService.stop("hold test done");

    sequence = [0, 0, 0];
    index = 0;
    const timed = await monitorService.start({
      projectDir,
      variables: ["g_trigger"],
      intervalMs: 50,
      provider: "test-provider-trigger",
      backend: "test-backend-trigger",
      trigger: { variable: "g_trigger", mode: "high", threshold: 100, timeoutMs: 120 },
    });
    assert.equal(timed.ok, true, timed.error);
    await new Promise((resolve) => setTimeout(resolve, 340));
    const afterTimeout = monitorService.state(0);
    assert.equal(afterTimeout.status.state, "idle");
    assert.equal(afterTimeout.status.trigger?.timedOut, true);
    assert.equal(afterTimeout.samples.length, 0);
    assert.ok(afterTimeout.status.note.includes("触发超时"));
    await monitorService.stop("timeout test done");

    sequence = [0, 60, 10, 70];
    index = 0;
    const repeated = await monitorService.start({
      projectDir,
      variables: ["g_trigger"],
      intervalMs: 50,
      provider: "test-provider-trigger",
      backend: "test-backend-trigger",
      trigger: { variable: "g_trigger", mode: "rising", threshold: 50, repeat: "continuous" },
    });
    assert.equal(repeated.ok, true, repeated.error);
    await new Promise((resolve) => setTimeout(resolve, 420));
    const afterRepeat = monitorService.state(0);
    assert.ok(afterRepeat.status.trigger.triggerCount >= 2, "连续触发应复位后再次命中");
    assert.equal(afterRepeat.samples[0].values.g_trigger.value, 70, "第二次触发后应重新开始记录");
    await monitorService.stop("continuous test done");

    const invalid = await monitorService.start({
      projectDir,
      variables: ["g_trigger"],
      intervalMs: 50,
      provider: "test-provider-trigger",
      backend: "test-backend-trigger",
      trigger: { variable: "g_trigger", mode: "bogus", threshold: 50 },
    });
    assert.equal(invalid.ok, false, "非法触发模式应拒绝");
  } finally {
    await monitorService.stop("trigger test cleanup");
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("M7：快照模式调用 readSnapshotRegions，并透传多核访问端口与目标核名称", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "dsh-monitor-snapshot-"));
  let snapshotCalls = 0;
  let directCalls = 0;
  let seenContext = null;
  try {
    mkdirSync(join(projectDir, "build", "Debug"), { recursive: true });
    writeFileSync(join(projectDir, "CMakeLists.txt"), "cmake_minimum_required(VERSION 3.20)\n");
    writeFileSync(join(projectDir, "build", "Debug", "CMakeCache.txt"), "CMAKE_PROJECT_NAME:STATIC=demo\n");
    writeFileSync(join(projectDir, "build", "Debug", "demo.elf"), "fake elf");
    registerMonitorSymbolProvider({
      id: "test-provider-snapshot",
      label: "Test Snapshot ELF",
      async load(elfPath) {
        return {
          provider: "test-provider-snapshot",
          elfPath,
          elfMtimeMs: statSync(elfPath).mtimeMs,
          elfSize: statSync(elfPath).size,
          pointerSize: 4,
          endian: "little",
          symbols: [
            { id: "g_snap", name: "g_snap", address: 0x20000000, addressHex: "0x20000000", size: 4, typeName: "uint32_t", kind: "scalar", scalarKind: "u32", selectable: true },
          ],
        };
      },
    });
    registerMonitorBackend({
      id: "test-backend-snapshot",
      label: "Test Snapshot Backend",
      async open(context) {
        seenContext = context;
        const read = (regions) => {
          const result = new Map();
          for (const region of regions) {
            const buffer = Buffer.alloc(region.size);
            if (region.size >= 4) buffer.writeUInt32LE(7, 0);
            result.set(region.name, buffer);
          }
          return result;
        };
        return {
          backend: "test-backend-snapshot",
          target: "stm32h7x.cpu1",
          async readMemory() { return Buffer.alloc(4); },
          async readRegions(regions) { directCalls += 1; return read(regions); },
          async readSnapshotRegions(regions) { snapshotCalls += 1; return read(regions); },
          isAlive() { return true; },
          async close() {},
        };
      },
    });
    monitorService.configure({ spawn() { throw new Error("not used"); }, async resolveExecutable() { return ""; } }, []);
    const started = await monitorService.start({
      projectDir,
      variables: ["g_snap"],
      intervalMs: 50,
      provider: "test-provider-snapshot",
      backend: "test-backend-snapshot",
      mode: "snapshot",
      accessPort: 3,
      targetName: "stm32h7x.cpu1",
    });
    assert.equal(started.ok, true, started.error);
    assert.equal(seenContext.accessPort, 3);
    assert.equal(seenContext.targetName, "stm32h7x.cpu1");
    assert.equal(started.status.mode, "snapshot");
    assert.equal(started.status.accessPort, 3);
    assert.equal(started.status.targetName, "stm32h7x.cpu1");
    assert.equal(started.status.capabilities.nonIntrusive, false);
    await new Promise((resolve) => setTimeout(resolve, 130));
    assert.ok(snapshotCalls >= 1, "快照模式应走 readSnapshotRegions");
    assert.equal(directCalls, 0, "快照模式不应走普通 readRegions");
    const state = monitorService.state(0);
    assert.ok(state.samples.length >= 1);
    assert.equal(state.samples[0].values.g_snap.value, 7);
  } finally {
    await monitorService.stop("snapshot test cleanup");
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("M8：多核访问端口 Tcl 回复解析与目标核名称匹配", () => {
  assert.deepEqual(parseTargetNames("{stm32h7x.cpu0} stm32h7x.cpu1"), ["stm32h7x.cpu0", "stm32h7x.cpu1"]);
  assert.deepEqual(parseTargetNames(""), []);
  assert.equal(parseTargetApNumber("3"), 3);
  assert.equal(parseTargetApNumber("0x3"), 3);
  assert.equal(parseTargetApNumber("Error: invalid command"), null);
  assert.equal(targetNameForAccessPort(["stm32h7x.cpu0", "stm32h7x.cpu1"], 0), "stm32h7x.cpu0");
  assert.equal(targetNameForAccessPort(["stm32h7x.cpu0", "stm32h7x.cpu1"], 1), "stm32h7x.cpu1");
  assert.equal(targetNameForAccessPort(["stm32f1x.cpu"], 0), "stm32f1x.cpu");
});

test("M9：列出可用目标核（名称/AP/当前目标）", () => {
  const targets = buildMonitorTargetList(["stm32h7x.cpu0", "stm32h7x.cpu1"], ["0", "1"], "stm32h7x.cpu1");
  assert.deepEqual(targets, [
    { name: "stm32h7x.cpu0", accessPort: 0, current: false },
    { name: "stm32h7x.cpu1", accessPort: 1, current: true },
  ]);
  assert.deepEqual(buildMonitorTargetList(["stm32f1x.cpu", "bad"], ["Error: invalid", ""], ""), [
    { name: "stm32f1x.cpu", accessPort: null, current: false },
    { name: "bad", accessPort: null, current: false },
  ]);
});

test("M10：ELF 位域成员展开与解码（bitOffset/bitSize）", () => {
  const dwarf = [
    " <1><10>: Abbrev Number: 1 (DW_TAG_structure_type)",
    "    <11>   DW_AT_name        : bits",
    "    <12>   DW_AT_byte_size   : 4",
    " <2><20>: Abbrev Number: 1 (DW_TAG_member)",
    "    <21>   DW_AT_name        : flag",
    "    <22>   DW_AT_type        : <0x30>",
    "    <23>   DW_AT_bit_size    : 3",
    "    <24>   DW_AT_bit_offset  : 29",
    "    <25>   DW_AT_data_member_location: 0",
    " <1><30>: Abbrev Number: 1 (DW_TAG_base_type)",
    "    <31>   DW_AT_name        : unsigned int",
    "    <32>   DW_AT_byte_size   : 4",
    "    <33>   DW_AT_encoding    : 7",
    " <1><40>: Abbrev Number: 1 (DW_TAG_variable)",
    "    <41>   DW_AT_name        : g_bits",
    "    <42>   DW_AT_type        : <0x10>",
    "    <43>   DW_AT_location    : 1 byte block: 3 0 0 0 32 (DW_OP_addr: 20000000)",
  ].join("\n");
  const symbols = parseElfSymbolsFromReadelf(dwarf, 4);
  const flag = symbols.find((symbol) => symbol.name === "g_bits.flag");
  assert.ok(flag, "位域成员应展开");
  assert.equal(flag.bitOffset, 0);
  assert.equal(flag.bitSize, 3);
  assert.equal(flag.selectable, true);
  assert.equal(decodeMonitorValue(flag, Buffer.from([0x05, 0, 0, 0]), "little").value, 5);
  assert.equal(decodeMonitorValue({ ...flag, bitOffset: 0, bitSize: 4, scalarKind: "i32" }, Buffer.from([0x0f, 0, 0, 0]), "little").value, -1);
});

test("M11：JSON/map 附加符号提供器解析与注册", () => {
  const json = parseJsonSymbolsText(JSON.stringify({
    pointerSize: 4,
    symbols: [
      { name: "g_work_loops", addressHex: "0x20000238", size: 4, scalarKind: "u32" },
      { name: "g_flag", address: 0x2000023c, bitSize: 1, bitOffset: 2, scalarKind: "u8", size: 1 },
    ],
  }));
  assert.equal(json.symbols.length, 2);
  assert.equal(json.symbols[0].address, 0x20000238);
  assert.equal(json.symbols[1].bitSize, 1);
  const map = parseMapSymbolsText("                0x20000238                g_work_loops\n                0x2000023c                g_led_mode\n");
  assert.equal(map.length, 2);
  assert.equal(map[0].name, "g_work_loops");
  assert.ok(getMonitorSymbolProvider("json-symbols"), "json-symbols 提供器已注册");
});

test("M12：暂停不计入逻辑采样时间，继续后 t 连续增长而真实 at 保留墙钟", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "dsh-monitor-clock-"));
  try {
    mkdirSync(join(projectDir, "build", "Debug"), { recursive: true });
    writeFileSync(join(projectDir, "CMakeLists.txt"), "cmake_minimum_required(VERSION 3.20)\n");
    writeFileSync(join(projectDir, "build", "Debug", "CMakeCache.txt"), "CMAKE_PROJECT_NAME:STATIC=demo\n");
    writeFileSync(join(projectDir, "build", "Debug", "demo.elf"), "fake elf");
    let counter = 0;
    registerMonitorSymbolProvider({
      id: "test-provider-clock",
      label: "Test ELF Clock",
      async load(elfPath) {
        return {
          provider: "test-provider-clock",
          elfPath,
          elfMtimeMs: statSync(elfPath).mtimeMs,
          elfSize: statSync(elfPath).size,
          pointerSize: 4,
          endian: "little",
          symbols: [
            { id: "g_counter", name: "g_counter", address: 0x20000000, addressHex: "0x20000000", size: 4, typeName: "uint32_t", kind: "scalar", scalarKind: "u32", selectable: true },
          ],
        };
      },
    });
    registerMonitorBackend({
      id: "test-backend-clock",
      label: "Test Backend Clock",
      async open(context) {
        return {
          backend: "test-backend-clock",
          target: context.projectDir,
          async readMemory() { return Buffer.alloc(0); },
          async readRegions() {
            const buffer = Buffer.alloc(4);
            buffer.writeUInt32LE(counter++);
            return new Map([["g_counter", buffer]]);
          },
          isAlive() { return true; },
          async close() {},
        };
      },
    });
    monitorService.configure({ spawn() { throw new Error("not used"); }, async resolveExecutable() { return ""; } }, []);
    const waitFor = async (predicate, timeoutMs = 2000) => {
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        if (predicate()) return;
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      assert.fail("等待采样超时");
    };
    const started = await monitorService.start({ projectDir, variables: ["g_counter"], intervalMs: 50, provider: "test-provider-clock", backend: "test-backend-clock" });
    assert.equal(started.ok, true, started.error);
    await waitFor(() => monitorService.state(0).samples.length >= 3);
    monitorService.pause();
    const pausedAt = Date.now();
    const before = monitorService.state(0).samples.at(-1);
    const seqAtPause = monitorService.status().seq;
    await new Promise((resolve) => setTimeout(resolve, 240));
    const afterPause = monitorService.state(0);
    assert.equal(afterPause.status.state, "paused");
    assert.equal(afterPause.status.seq, seqAtPause, "暂停期间不再产生样本");
    assert.equal(afterPause.samples.at(-1).seq, before.seq);
    monitorService.resume();
    await waitFor(() => monitorService.status().seq > seqAtPause);
    const after = monitorService.state(0);
    const next = after.samples.find((sample) => sample.seq > before.seq);
    assert.ok(next !== undefined);
    const pausedWallMs = Date.now() - pausedAt;
    const wallGap = next.at - before.at;
    const logicalGap = next.t - before.t;
    assert.ok(wallGap >= 220, "真实 at 仍按墙钟前进");
    assert.ok(wallGap > pausedWallMs - 40);
    assert.ok(wallGap - logicalGap >= 200, "暂停期间的墙钟跳变已从逻辑时间 t 中扣除");
    assert.ok(logicalGap < wallGap / 2, "继续后的逻辑时间不应出现暂停空段");
    assert.ok(after.status.actualIntervalMs <= logicalGap + 2 && after.status.maxIntervalMs < wallGap, "采样间隔/抖动统计也按逻辑时间计算");
    monitorService.pause();
    await new Promise((resolve) => setTimeout(resolve, 130));
    monitorService.clear();
    const cleared = monitorService.status();
    assert.equal(cleared.paused, true);
    assert.equal(cleared.seq, 0);
    const clearedAt = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 120));
    monitorService.resume();
    await waitFor(() => monitorService.state(0).samples.length >= 1);
    const restarted = monitorService.state(0).samples[0];
    assert.ok(restarted.at >= clearedAt + 100, "清空后的真实 at 不变");
    assert.ok(restarted.t < (Date.now() - clearedAt) / 2 + 80, "暂停时清空后，逻辑时钟从清空时刻重新计时");
    await monitorService.stop("clock test done");
  } finally {
    await monitorService.stop("clock test cleanup");
    rmSync(projectDir, { recursive: true, force: true });
  }
});
