import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createMonitorRecorder,
  listMonitorRecordings,
  monitorRecordingDir,
  monitorRecordingToCsv,
  monitorRecordingToJson,
  readMonitorRecording,
  MONITOR_RECORDING_MAX_SEGMENTS,
} from "../lib/engine/monitor/recording.js";
import { registerMonitorBackend, registerMonitorSymbolProvider } from "../lib/engine/monitor/registry.js";
import { monitorService } from "../lib/engine/monitor/service.js";

const symbols = [
  { id: "g_loop", name: "g_loop", address: 0x20000000, addressHex: "0x20000000", size: 4, typeName: "uint32_t", kind: "scalar", scalarKind: "u32", selectable: true },
  { id: "g_mode", name: "g_mode", address: 0x20000004, addressHex: "0x20000004", size: 1, typeName: "uint8_t", kind: "scalar", scalarKind: "u8", selectable: true },
];

function header(projectDir) {
  return {
    kind: "header",
    version: 1,
    startedAt: 1000,
    projectDir,
    elfPath: join(projectDir, "demo.elf"),
    elfMtimeMs: 1,
    elfSize: 10,
    pointerSize: 4,
    endian: "little",
    provider: "elf-dwarf",
    backend: "openocd-tcl",
    target: "stm32f1x.cpu",
    intervalMs: 200,
    symbols,
  };
}

function sample(seq) {
  return {
    seq,
    t: seq * 10,
    at: 1000 + seq * 10,
    values: {
      g_loop: { ok: true, text: String(seq), raw: "0x" + String(seq).padStart(8, "0") },
      g_mode: { ok: true, text: "1", raw: "0x01" },
    },
  };
}

test("R1：记录 JSONL 往返、列表统计与 CSV/JSON 导出", () => {
  const projectDir = mkdtempSync(join(tmpdir(), "dsh-monitor-record-"));
  try {
    const recorder = createMonitorRecorder({ now: () => 1000 });
    const started = recorder.start(projectDir, header(projectDir));
    assert.equal(started.active, true);
    assert.ok(started.file.startsWith("monitor-"));
    recorder.record([sample(1), sample(2), sample(3)]);
    const stopped = recorder.stop();
    assert.equal(stopped.active, false);
    assert.equal(stopped.samples, 3);
    const files = listMonitorRecordings(projectDir);
    assert.equal(files.length, 1);
    assert.equal(files[0].samples, 3);
    assert.equal(files[0].startedAt, 1000);
    const read = readMonitorRecording(projectDir, files[0].name);
    assert.equal(read.ok, true, read.error);
    assert.equal(read.data.header.symbols.length, 2);
    assert.equal(read.data.samples.length, 3);
    assert.equal(read.data.samples[2].values.g_loop.text, "3");
    assert.equal(read.data.footer.samples, 3);
    assert.equal(read.data.invalidLines, 0);
    const csv = monitorRecordingToCsv(read.data);
    const lines = csv.trim().split("\n");
    assert.equal(lines.length, 4);
    assert.equal(lines[0], "seq,t,at,g_loop,g_loop.raw,g_mode,g_mode.raw");
    assert.ok(lines[3].startsWith("3,30,1030,3,0x00000003,1,0x01"));
    const json = JSON.parse(monitorRecordingToJson(read.data));
    assert.equal(json.samples.length, 3);
    assert.equal(json.header.target, "stm32f1x.cpu");
    assert.equal(readMonitorRecording(projectDir, "../secret.jsonl").ok, false);
    assert.equal(readMonitorRecording(projectDir, "not-a-record.jsonl").ok, false);
  } finally {
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("R2：长时间记录按文件大小切段并滚动清理旧文件", () => {
  const projectDir = mkdtempSync(join(tmpdir(), "dsh-monitor-roll-"));
  try {
    const recorder = createMonitorRecorder({
      now: () => 5000,
      maxFileBytes: 500,
      maxSegments: 2,
    });
    recorder.start(projectDir, header(projectDir));
    const many = Array.from({ length: 12 }, (_, index) => sample(index + 1));
    recorder.record(many);
    const stopped = recorder.stop();
    const dir = monitorRecordingDir(projectDir);
    const files = readdirSync(dir).filter((name) => name.endsWith(".jsonl"));
    assert.ok(files.length <= 2, "分段数量受 maxSegments 限制");
    assert.ok(MONITOR_RECORDING_MAX_SEGMENTS >= 2);
    assert.ok(files.length >= 1);
    const list = listMonitorRecordings(projectDir);
    const latest = list[list.length - 1];
    const read = readMonitorRecording(projectDir, latest.name);
    assert.equal(read.ok, true, read.error);
    assert.ok(read.data.samples.length >= 1);
    assert.ok(read.data.samples.at(-1).seq <= 12);
    assert.equal(stopped.samples, 12);
    assert.ok(stopped.files <= 2);
    const size = list.reduce((sum, item) => sum + item.bytes, 0);
    assert.ok(size < 12 * 512, "滚动清理后总大小受限");
  } finally {
    rmSync(projectDir, { recursive: true, force: true });
  }
});

test("R3：Monitor 服务运行中自动写入记录并在停止时收尾", async () => {
  const projectDir = mkdtempSync(join(tmpdir(), "dsh-monitor-service-record-"));
  const elfPath = join(projectDir, "build", "Debug", "demo.elf");
  mkdirSync(join(projectDir, "build", "Debug"), { recursive: true });
  writeFileSync(join(projectDir, "CMakeLists.txt"), "cmake_minimum_required(VERSION 3.20)\n");
  writeFileSync(join(projectDir, "build", "Debug", "CMakeCache.txt"), "CMAKE_PROJECT_NAME:STATIC=demo\n");
  writeFileSync(elfPath, "fake elf");
  const providerId = "test-provider-record";
  registerMonitorSymbolProvider({
    id: providerId,
    label: "Test Record ELF",
    async load(path) {
      return {
        provider: providerId,
        elfPath: path,
        elfMtimeMs: statSync(path).mtimeMs,
        elfSize: statSync(path).size,
        pointerSize: 4,
        endian: "little",
        symbols,
      };
    },
  });
  let tick = 0;
  registerMonitorBackend({
    id: "test-backend-record",
    label: "Test Record Backend",
    async open() {
      return {
        backend: "test-backend-record",
        target: "test.cpu",
        async readMemory() { return Buffer.alloc(4); },
        async readRegions(regions) {
          const result = new Map();
          tick += 1;
          for (const region of regions) {
            const buffer = Buffer.alloc(region.size);
            if (region.size >= 4) buffer.writeUInt32LE(tick, 0);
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
  try {
    const idleStart = monitorService.startRecording();
    assert.equal(idleStart.ok, false);
    const started = await monitorService.start({
      projectDir,
      variables: ["g_loop", "g_mode"],
      intervalMs: 50,
      provider: providerId,
      backend: "test-backend-record",
    });
    assert.equal(started.ok, true, started.error);
    const recording = monitorService.startRecording();
    assert.equal(recording.ok, true, recording.message);
    await new Promise((resolve) => setTimeout(resolve, 180));
    const stopped = monitorService.stopRecording();
    assert.equal(stopped.active, false);
    assert.ok(stopped.samples >= 1, "服务 tick 应写入记录");
    const files = monitorService.listRecordings(projectDir);
    assert.ok(files.length >= 1);
    const read = monitorService.readRecording(projectDir, files[0].name);
    assert.equal(read.ok, true, read.error);
    assert.ok(read.data.samples.length >= 1);
    assert.equal(read.data.header.backend, "test-backend-record");
    assert.equal(read.data.footer !== null, true, "停止记录后应写 footer");
  } finally {
    await monitorService.stop("record test cleanup");
    rmSync(projectDir, { recursive: true, force: true });
  }
});
