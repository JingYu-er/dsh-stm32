import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { classifyMonitorError } from "../lib/engine/monitor/errors.js";
import {
  registerMonitorBackend,
  registerMonitorSymbolProvider,
} from "../lib/engine/monitor/registry.js";
import { monitorService } from "../lib/engine/monitor/service.js";

function makeProject(prefix) {
  const projectDir = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(projectDir, "build", "Debug"), { recursive: true });
  writeFileSync(join(projectDir, "CMakeLists.txt"), "cmake_minimum_required(VERSION 3.20)\n");
  writeFileSync(join(projectDir, "build", "Debug", "CMakeCache.txt"), "CMAKE_PROJECT_NAME:STATIC=demo\n");
  const elfPath = join(projectDir, "build", "Debug", "demo.elf");
  writeFileSync(elfPath, "fake elf");
  return { projectDir, elfPath };
}

function makeProvider(id, elfPath) {
  registerMonitorSymbolProvider({
    id,
    label: "Test Stability ELF",
    async load(path) {
      return {
        provider: id,
        elfPath: path,
        elfMtimeMs: statSync(path).mtimeMs,
        elfSize: statSync(path).size,
        pointerSize: 4,
        endian: "little",
        symbols: [
          { id: "g_stable", name: "g_stable", address: 0x20000000, addressHex: "0x20000000", size: 4, typeName: "uint32_t", kind: "scalar", scalarKind: "u32", selectable: true },
        ],
      };
    },
  });
  return elfPath;
}

function goodConnection(id) {
  return {
    backend: id,
    target: "test.cpu",
    async readMemory() { return Buffer.alloc(4); },
    async readRegions(regions) {
      const result = new Map();
      for (const region of regions) {
        const buffer = Buffer.alloc(region.size);
        if (region.size >= 4) buffer.writeUInt32LE(7, 0);
        result.set(region.name, buffer);
      }
      return result;
    },
    isAlive() { return true; },
    async close() {},
  };
}

test("S1：Monitor 错误分类覆盖探针/目标/Tcl/ELF/目标停止", () => {
  assert.equal(classifyMonitorError("Error: unable to find a matching CMSIS-DAP device").code, "probe-not-connected");
  assert.equal(classifyMonitorError("Error connecting DP: cannot read IDR").code, "target-not-identified");
  assert.equal(classifyMonitorError("连不上 openocd 的 Tcl 口：connect ECONNREFUSED 127.0.0.1:6666").code, "tcl-not-ready");
  assert.equal(classifyMonitorError("找不到符号文件：先编译一次工程").code, "elf-mismatch");
  assert.equal(classifyMonitorError("ELF 已变更或不可读：demo.elf").code, "elf-changed");
  assert.equal(classifyMonitorError("target not halted").code, "target-stopped");
  const unknown = classifyMonitorError("some unexpected failure");
  assert.equal(unknown.code, "unknown");
  assert.ok(unknown.advice.length > 0);
});

test("S2：读取失败自动重连探针并继续采样", async () => {
  const { projectDir } = makeProject("dsh-monitor-reconnect-");
  const providerId = "test-provider-reconnect";
  makeProvider(providerId, "");
  let opens = 0;
  let badClosed = 0;
  registerMonitorBackend({
    id: "test-backend-reconnect",
    label: "Test Reconnect Backend",
    async open() {
      opens += 1;
      if (opens === 1) {
        return {
          backend: "test-backend-reconnect",
          target: "test.cpu",
          async readMemory() { return Buffer.alloc(4); },
          async readRegions() { throw new Error("连不上 openocd 的 Tcl 口：connect ECONNREFUSED 127.0.0.1:6666"); },
          isAlive() { return true; },
          async close() { badClosed += 1; },
        };
      }
      return goodConnection("test-backend-reconnect");
    },
  });
  monitorService.configure({ spawn() { throw new Error("not used"); }, async resolveExecutable() { return ""; } }, []);
  try {
    const started = await monitorService.start({
      projectDir,
      variables: ["g_stable"],
      intervalMs: 50,
      provider: providerId,
      backend: "test-backend-reconnect",
    });
    assert.equal(started.ok, true, started.error);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const state = monitorService.state(0);
    assert.ok(opens >= 2, "读取失败后应重新打开探针会话");
    assert.equal(badClosed, 1, "旧连接应被关闭");
    assert.ok(state.samples.length >= 1);
    assert.equal(state.status.lastError, "");
    assert.equal(state.status.reconnecting, false);
    assert.equal(state.samples[0].values.g_stable.value, 7);
  } finally {
    await monitorService.stop("reconnect test cleanup");
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("S3：重连失败后停止并给出可操作错误分类", async () => {
  const { projectDir } = makeProject("dsh-monitor-reconnect-fail-");
  const providerId = "test-provider-reconnect-fail";
  makeProvider(providerId, "");
  let opens = 0;
  registerMonitorBackend({
    id: "test-backend-reconnect-fail",
    label: "Test Reconnect Fail Backend",
    async open() {
      opens += 1;
      if (opens === 1) {
        return {
          backend: "test-backend-reconnect-fail",
          target: "test.cpu",
          async readMemory() { return Buffer.alloc(4); },
          async readRegions() { throw new Error("连不上 openocd 的 Tcl 口：connect ECONNREFUSED 127.0.0.1:6666"); },
          isAlive() { return true; },
          async close() {},
        };
      }
      throw new Error("Error: unable to find a matching CMSIS-DAP device");
    },
  });
  monitorService.configure({ spawn() { throw new Error("not used"); }, async resolveExecutable() { return ""; } }, []);
  try {
    const started = await monitorService.start({
      projectDir,
      variables: ["g_stable"],
      intervalMs: 50,
      provider: providerId,
      backend: "test-backend-reconnect-fail",
    });
    assert.equal(started.ok, true, started.error);
    await new Promise((resolve) => setTimeout(resolve, 700));
    const state = monitorService.state(0);
    assert.equal(state.status.state, "idle");
    assert.equal(state.status.errorCode, "probe-not-connected");
    assert.ok(state.status.errorAdvice.length > 0);
    assert.ok(state.status.note.includes("Monitor 已停止"));
    assert.ok(state.status.note.includes("建议："));
    assert.equal(state.samples.length, 0);
    assert.ok(opens >= 2);
  } finally {
    await monitorService.stop("reconnect fail cleanup");
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("S4：运行期间 ELF 变更自动停止并提示刷新变量", async () => {
  const { projectDir, elfPath } = makeProject("dsh-monitor-elf-stale-");
  const providerId = "test-provider-elf-stale";
  makeProvider(providerId, elfPath);
  registerMonitorBackend({
    id: "test-backend-elf-stale",
    label: "Test ELF Stale Backend",
    async open() { return goodConnection("test-backend-elf-stale"); },
  });
  monitorService.configure({ spawn() { throw new Error("not used"); }, async resolveExecutable() { return ""; } }, []);
  try {
    const started = await monitorService.start({
      projectDir,
      variables: ["g_stable"],
      intervalMs: 50,
      provider: providerId,
      backend: "test-backend-elf-stale",
    });
    assert.equal(started.ok, true, started.error);
    await new Promise((resolve) => setTimeout(resolve, 120));
    writeFileSync(elfPath, "fake elf changed content");
    await new Promise((resolve) => setTimeout(resolve, 400));
    const state = monitorService.state(0);
    assert.equal(state.status.state, "idle");
    assert.equal(state.status.elfStale, true);
    assert.equal(state.status.errorCode, "elf-changed");
    assert.ok(state.status.note.includes("刷新变量"));
    assert.ok(state.samples.length >= 1, "变更前已有样本");
  } finally {
    await monitorService.stop("elf stale cleanup");
    rmSync(projectDir, { recursive: true, force: true });
  }
});
