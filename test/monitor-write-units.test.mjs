import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { buildWriteCommands } from "../lib/engine/monitor/openocd.js";
import { encodeMonitorValue, writeRangeProblem } from "../lib/engine/monitor/write.js";
import { registerMonitorBackend, registerMonitorSymbolProvider } from "../lib/engine/monitor/registry.js";
import { monitorService } from "../lib/engine/monitor/service.js";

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

test("W1：变量写入按类型与目标字节序编码并校验范围", () => {
  const u32 = encodeMonitorValue(symbol, "0x12345678", "little");
  assert.equal(u32.ok, true);
  if (u32.ok) assert.deepEqual([...u32.bytes], [0x78, 0x56, 0x34, 0x12]);
  const big = encodeMonitorValue(symbol, 0x12345678, "big");
  assert.equal(big.ok, true);
  if (big.ok) assert.deepEqual([...big.bytes], [0x12, 0x34, 0x56, 0x78]);
  const u8 = encodeMonitorValue({ ...symbol, scalarKind: "u8", size: 1 }, 255, "little");
  assert.equal(u8.ok, true);
  assert.equal(encodeMonitorValue({ ...symbol, scalarKind: "u8", size: 1 }, 256, "little").ok, false);
  assert.equal(encodeMonitorValue({ ...symbol, scalarKind: "i8", size: 1 }, -129, "little").ok, false);
  const f32 = encodeMonitorValue({ ...symbol, scalarKind: "f32" }, "1.5", "little");
  assert.equal(f32.ok, true);
  if (f32.ok) assert.equal(f32.text, "1.5");
  assert.equal(encodeMonitorValue({ ...symbol, scalarKind: "f32" }, "NaN", "little").ok, false);
  assert.equal(encodeMonitorValue({ ...symbol, scalarKind: "bool", size: 1 }, "true", "little").text, "true");
  assert.equal(encodeMonitorValue({ ...symbol, scalarKind: "bool", size: 1 }, "yes", "little").ok, false);
  const u64 = encodeMonitorValue({ ...symbol, scalarKind: "u64", size: 8 }, "18446744073709551615", "little");
  assert.equal(u64.ok, true);
  assert.equal(encodeMonitorValue({ ...symbol, scalarKind: "u64", size: 8 }, "18446744073709551616", "little").ok, false);
});

test("W2：写入地址限制拒绝 Flash/系统存储/外设地址", () => {
  assert.equal(writeRangeProblem(0x20000000, 4), "");
  assert.ok(writeRangeProblem(0x08000000, 4).includes("Flash"));
  assert.ok(writeRangeProblem(0x1fffc000, 4).includes("系统存储"));
  assert.ok(writeRangeProblem(0x40000000, 4).includes("RAM"));
  assert.ok(writeRangeProblem(0x00000000, 4).includes("Flash"));
});

test("W3：OpenOCD 写内存命令按字节生成 mwb", () => {
  assert.deepEqual(buildWriteCommands(0x20000000, Buffer.from([0x78, 0x56, 0x34, 0x12])), [
    "mwb 0x20000000 0x78",
    "mwb 0x20000001 0x56",
    "mwb 0x20000002 0x34",
    "mwb 0x20000003 0x12",
  ]);
});

test("W4：Monitor 写入成功后记录并继续采样，失败不写内存", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "dsh-monitor-write-"));
  const elfPath = join(projectDir, "build", "Debug", "demo.elf");
  mkdirSync(join(projectDir, "build", "Debug"), { recursive: true });
  writeFileSync(join(projectDir, "CMakeLists.txt"), "cmake_minimum_required(VERSION 3.20)\n");
  writeFileSync(join(projectDir, "build", "Debug", "CMakeCache.txt"), "CMAKE_PROJECT_NAME:STATIC=demo\n");
  writeFileSync(elfPath, "fake elf");
  const providerId = "test-provider-write";
  registerMonitorSymbolProvider({
    id: providerId,
    label: "Test Write ELF",
    async load(path) {
      return {
        provider: providerId,
        elfPath: path,
        elfMtimeMs: statSync(path).mtimeMs,
        elfSize: statSync(path).size,
        pointerSize: 4,
        endian: "little",
        symbols: [
          { ...symbol, id: "g_write", name: "g_write" },
          { ...symbol, id: "g_flash", name: "g_flash", address: 0x08000000, addressHex: "0x08000000" },
        ],
      };
    },
  });
  let writes = 0;
  let lastBytes = Buffer.alloc(0);
  let memory = Buffer.alloc(4);
  let corruptReadback = false;
  registerMonitorBackend({
    id: "test-backend-write",
    label: "Test Write Backend",
    async open() {
      return {
        backend: "test-backend-write",
        target: "test.cpu",
        async readMemory() { return Buffer.from(memory); },
        async readRegions(regions) {
          const result = new Map();
          for (const region of regions) result.set(region.name, Buffer.alloc(region.size));
          return result;
        },
        async writeMemory(address, data) {
          assert.equal(address, 0x20000000);
          writes += 1;
          lastBytes = Buffer.from(data);
          memory = Buffer.from(data);
          if (corruptReadback) memory[0] ^= 0xff;
        },
        isAlive() { return true; },
        async close() {},
      };
    },
  });
  monitorService.configure({ spawn() { throw new Error("not used"); }, async resolveExecutable() { return ""; } }, []);
  try {
    const idle = await monitorService.writeVariable({ variable: "g_write", value: 1 });
    assert.equal(idle.ok, false, "未运行 Monitor 时拒绝写入");
    const started = await monitorService.start({
      projectDir,
      variables: ["g_write", "g_flash"],
      intervalMs: 50,
      provider: providerId,
      backend: "test-backend-write",
    });
    assert.equal(started.ok, true, started.error);
    const ok = await monitorService.writeVariable({ variable: "g_write", value: "0x12345678" });
    assert.equal(ok.ok, true, ok.message);
    assert.equal(writes, 1);
    assert.deepEqual([...lastBytes], [0x78, 0x56, 0x34, 0x12]);
    assert.equal(ok.record.verified, true);
    assert.equal(ok.record.raw, "0x78563412");
    assert.equal(ok.record.readRaw, "0x78563412");
    assert.ok(ok.message.includes("读回确认"));
    assert.equal(monitorService.state(0).status.lastWrite?.variable, "g_write");
    assert.equal(monitorService.writes().length >= 2, true);
    corruptReadback = true;
    const mismatch = await monitorService.writeVariable({ variable: "g_write", value: 42 });
    assert.equal(mismatch.ok, false);
    assert.equal(mismatch.record.verified, false);
    assert.ok(mismatch.message.includes("读回校验失败"));
    assert.equal(mismatch.record.raw, "0x2a000000");
    assert.equal(mismatch.record.readRaw, "0xd5000000");
    assert.equal(monitorService.state(0).status.lastError.includes("读回校验失败"), true);
    corruptReadback = false;
    const flash = await monitorService.writeVariable({ variable: "g_flash", value: 1 });
    assert.equal(flash.ok, false);
    assert.ok(flash.message.includes("Flash"));
    assert.equal(writes, 2, "Flash 地址不应写入");
    const badRange = await monitorService.writeVariable({ variable: "g_write", value: "999999999999999999999" });
    assert.equal(badRange.ok, false);
    assert.equal(writes, 2);
  } finally {
    await monitorService.stop("write test cleanup");
    rmSync(projectDir, { recursive: true, force: true });
  }
});
