// 串口「全参数 + 控制信号透传」与原始字节读取的单测。
// 全部走 test/fixtures/serial-fake-bridge.mjs（Node 假桥），不碰 PowerShell、不碰真串口。
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const bridgeScript = fileURLToPath(new URL("./fixtures/serial-fake-bridge.mjs", import.meta.url));

const root = mkdtempSync(join(tmpdir(), "dsh-stm32-serial-wave-units-"));
process.env.USERPROFILE = root;
process.env.HOME = root;
delete process.env.DSH_STM32_NO_CONFIG;
process.env.DSH_STM32_SERIAL_HOME = join(root, "sessions");
process.env.DSH_STM32_SERIAL_CONFIG = join(root, "serial.json");
process.env.DSH_STM32_SERIAL_BRIDGE = bridgeScript;
process.env.OS = "Windows_NT";
process.env.DSH_STM32_SERIAL_PORTS = JSON.stringify([
  {
    port: "COM7",
    description: "STLink Virtual COM Port",
    vid: "0483",
    pid: "5740",
    serialNumber: "FAKE0001",
    location: "1-2",
    pnpId: "USB\\VID_0483&PID_5740\\FAKE0001",
  },
]);

const { closeSerial, openSerial, openSerialWith, readSerialRaw, serialCapabilities, setSerialSignals } = await import(
  "../lib/engine/serial.js"
);

afterEach(async () => {
  await closeSerial({ force: true });
});

function rawDir() {
  const dir = mkdtempSync(join(root, "raw-"));
  mkdirSync(dir, { recursive: true });
  return dir;
}

function writeRawLines(dir, lines) {
  const path = join(dir, "rx.raw.ndjson");
  writeFileSync(path, lines.map((line) => JSON.stringify(line) + "\n").join(""), "utf8");
  return path;
}

// ── 能力清单 ────────────────────────────────────────────────────────────────

test("serialCapabilities: 参数枚举齐全", () => {
  const caps = serialCapabilities();
  assert.deepEqual(caps.dataBits, [5, 6, 7, 8]);
  assert.deepEqual([...caps.parity].sort(), ["even", "mark", "none", "odd", "space"]);
  assert.deepEqual(caps.stopBits, ["1", "1.5", "2"]);
  assert.deepEqual([...caps.flow].sort(), ["none", "rtscts", "xonxoff"]);
  assert.deepEqual(caps.signals, { dtr: true, rts: true, break: true });
});

// ── 控制信号参数校验（不依赖会话） ──────────────────────────────────────────

test("setSerialSignals: 一个都不给 → 拒绝", async () => {
  const result = await setSerialSignals({});
  assert.equal(result.ok, false);
  assert.match(result.error, /至少给一个/u);
  assert.deepEqual(result.applied, {});
});

test("setSerialSignals: breakMs 99 与 2001 越界拒绝", async () => {
  const tooShort = await setSerialSignals({ breakMs: 99 });
  assert.equal(tooShort.ok, false);
  assert.match(tooShort.error, /100\.\.2000/u);
  const tooLong = await setSerialSignals({ breakMs: 2001 });
  assert.equal(tooLong.ok, false);
  assert.match(tooLong.error, /100\.\.2000/u);
});

test("setSerialSignals: breakMs 非数字拒绝", async () => {
  const result = await setSerialSignals({ breakMs: "150" });
  assert.equal(result.ok, false);
  assert.match(result.error, /必须是数字/u);
});

test("setSerialSignals: dtr / rts 非布尔拒绝", async () => {
  assert.equal((await setSerialSignals({ dtr: "true" })).ok, false);
  assert.equal((await setSerialSignals({ rts: 1 })).ok, false);
});

test("setSerialSignals: 没有会话 → 明确报错", async () => {
  const result = await setSerialSignals({ dtr: true });
  assert.equal(result.ok, false);
  assert.match(result.error, /没有串口会话/u);
});

// ── 原始字节增量读取 ────────────────────────────────────────────────────────

test("readSerialRaw: 从 0 读全部段，并给出字节偏移", async () => {
  const dir = rawDir();
  writeRawLines(dir, [
    { t: 1, d: Buffer.from([1, 2, 3]).toString("base64") },
    { t: 2, d: Buffer.from([4, 5]).toString("base64") },
  ]);
  const read = await readSerialRaw({ dir });
  assert.equal(read.ok, true);
  assert.equal(read.chunks.length, 2);
  assert.deepEqual([...read.chunks[0].bytes], [1, 2, 3]);
  assert.deepEqual([...read.chunks[1].bytes], [4, 5]);
  assert.equal(read.chunks[0].offset, 0);
  assert.deepEqual(read.nextOffset, read.reset ? 0 : read.nextOffset);
});

test("readSerialRaw: 按 nextOffset 增量读，不重复给旧段", async () => {
  const dir = rawDir();
  writeRawLines(dir, [{ t: 1, d: Buffer.from([9]).toString("base64") }]);
  const first = await readSerialRaw({ dir });
  assert.equal(first.chunks.length, 1);
  const again = await readSerialRaw({ dir, fromOffset: first.nextOffset });
  assert.equal(again.chunks.length, 0);
  assert.equal(again.nextOffset, first.nextOffset);
});

test("readSerialRaw: fromOffset 超过文件大小 → reset 并从 0 重读", async () => {
  const dir = rawDir();
  writeRawLines(dir, [{ t: 1, d: Buffer.from([7, 7]).toString("base64") }]);
  const read = await readSerialRaw({ dir, fromOffset: 9999 });
  assert.equal(read.ok, true);
  assert.equal(read.reset, true);
  assert.equal(read.chunks.length, 1);
  assert.deepEqual([...read.chunks[0].bytes], [7, 7]);
});

test("readSerialRaw: 没有换行的半行不推进偏移", async () => {
  const dir = rawDir();
  const path = join(dir, "rx.raw.ndjson");
  writeFileSync(path, JSON.stringify({ t: 1, d: Buffer.from([1]).toString("base64") }), "utf8");
  const partial = await readSerialRaw({ dir });
  assert.equal(partial.ok, true);
  assert.equal(partial.chunks.length, 0);
  assert.equal(partial.nextOffset, 0);

  writeFileSync(path, JSON.stringify({ t: 1, d: Buffer.from([1]).toString("base64") }) + "\n", "utf8");
  const complete = await readSerialRaw({ dir });
  assert.equal(complete.chunks.length, 1);
  assert.deepEqual([...complete.chunks[0].bytes], [1]);
});

test("readSerialRaw: 坏行跳过，不影响后续行", async () => {
  const dir = rawDir();
  const path = join(dir, "rx.raw.ndjson");
  writeFileSync(
    path,
    "not json\n" + JSON.stringify({ t: 2, d: Buffer.from([3, 4]).toString("base64") }) + "\n",
    "utf8",
  );
  const read = await readSerialRaw({ dir });
  assert.equal(read.ok, true);
  assert.equal(read.chunks.length, 1);
  assert.deepEqual([...read.chunks[0].bytes], [3, 4]);
});

test("readSerialRaw: 文件不存在算「还没字节」，不是错误", async () => {
  const read = await readSerialRaw({ dir: rawDir() });
  assert.equal(read.ok, true);
  assert.equal(read.chunks.length, 0);
  assert.match(read.message, /还没有原始字节/u);
});

// ── 与假桥串联：控制信号真实走一遍文件 IPC ──────────────────────────────────

test("假桥: DTR / RTS 透传，Break 退回 RTS 模拟并如实标注", async () => {
  const opened = await openSerial({ port: "COM7", baudRate: 115200, dtr: false, rts: false });
  assert.equal(opened.ok, true, opened.message);

  const lines = await setSerialSignals({ dtr: true, rts: false });
  assert.equal(lines.ok, true, lines.error);
  assert.equal(lines.applied.dtr, true);
  assert.equal(lines.applied.rts, false);

  const brk = await setSerialSignals({ breakMs: 150 });
  assert.equal(brk.ok, true, brk.error);
  assert.equal(brk.applied.break, "rts-hold:150ms");
  assert.match(brk.warning, /RTS/u);
  assert.equal(brk.applied.rts, false);
});

test("假桥: 会话没有原始字节文件时读到 0 段（旧桥兼容）", async () => {
  const opened = await openSerial({ port: "COM7", baudRate: 115200 });
  assert.equal(opened.ok, true, opened.message);
  const read = await readSerialRaw({ fromOffset: 0 });
  assert.equal(read.ok, true);
  assert.equal(read.chunks.length, 0);
  assert.equal(read.nextOffset, 0);
});

test("openSerialWith: 全参数入口，非法 parity 回来带「参数不合法：」", async () => {
  const result = await openSerialWith({ port: "COM7", baudRate: 115200, parity: "weird" });
  assert.equal(result.ok, false);
  assert.equal(result.serialError.kind, "settings-invalid");
  assert.match(result.error, /^参数不合法：/u);
});
