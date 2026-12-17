import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { decodeMonitorValue } from "../lib/engine/monitor/decode.js";
import { parseElfSymbolsFromReadelf } from "../lib/engine/monitor/elf-dwarf.js";
import { buildMdbCommands, parseMdbReply } from "../lib/engine/monitor/openocd.js";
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
  const pointer = byName.get("g_ptr");
  assert.equal(pointer.kind, "pointer");
  assert.equal(pointer.typeName, "uint32_t *");
  assert.equal(pointer.selectable, true);
  const structure = byName.get("g_rtt");
  assert.equal(structure.kind, "struct");
  assert.equal(structure.typeName, "rtt_up_t");
  assert.equal(structure.size, 72);
  assert.equal(structure.selectable, false);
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
          elfMtimeMs: 1,
          elfSize: 8,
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
          elfMtimeMs: 1,
          elfSize: 8,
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
