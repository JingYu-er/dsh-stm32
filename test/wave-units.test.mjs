import { test } from "node:test";
import assert from "node:assert/strict";

import {
  BINARY_TAIL,
  TEXT_MAX_LINE_CHARS,
  WAVE_PROTOCOLS,
  createBinaryDecoder,
  createDecoder,
  createFrameDecoder,
  createRawDecoder,
  createTextDecoder,
  createWaveHub,
  crc16CcittFalse,
} from "../lib/engine/wave/index.js";

// ── 构造器 ──────────────────────────────────────────────────────────────────

const enc = (text) => new TextEncoder().encode(text);

function concat(...parts) {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/** 小端 float32 帧 + 尾标 00 00 80 7F。 */
function binFrame(values) {
  const payload = new Uint8Array(values.length * 4);
  const view = new DataView(payload.buffer);
  values.forEach((value, index) => view.setFloat32(index * 4, value, true));
  return concat(payload, BINARY_TAIL);
}

/** 自定义帧：5A 5A | count | u16 len | type | payload | crc16。 */
function makeFrame(values, options = {}) {
  const count = options.count ?? values.length;
  const type = options.type ?? 1;
  const payload = new Uint8Array(values.length * 4);
  const view = new DataView(payload.buffer);
  values.forEach((value, index) => view.setFloat32(index * 4, value, true));
  const payloadLength = options.payloadLength ?? payload.length;
  const body = concat(
    Uint8Array.of(0x5a, 0x5a, count, payloadLength & 0xff, (payloadLength >> 8) & 0xff, type),
    payload,
  );
  const crc = crc16CcittFalse(body);
  const frame = concat(body, Uint8Array.of(crc & 0xff, (crc >> 8) & 0xff));
  if (options.breakCrc === true) frame[frame.length - 1] ^= 0xff;
  return frame;
}

// ── 文本行 ──────────────────────────────────────────────────────────────────

test("text: 一行多通道 → 一帧", () => {
  const decoder = createTextDecoder();
  const frames = decoder.push(enc("1,2.5,-3\n"), 1000);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].ch, [1, 2.5, -3]);
  assert.equal(frames[0].t, 1000);
});

test("text: 空白分隔同样认", () => {
  const decoder = createTextDecoder();
  const frames = decoder.push(enc("10 20\t30\n"), 5);
  assert.deepEqual(frames[0].ch, [10, 20, 30]);
});

test("text: 一个 chunk 里多行 → 多帧", () => {
  const decoder = createTextDecoder();
  const frames = decoder.push(enc("1,1\n2,2\n3,3\n"), 7);
  assert.equal(frames.length, 3);
  assert.deepEqual(frames.map((frame) => frame.ch), [[1, 1], [2, 2], [3, 3]]);
});

test("text: 跨 chunk 的半行要拼起来", () => {
  const decoder = createTextDecoder();
  assert.equal(decoder.push(enc("12,3"), 1).length, 0);
  const frames = decoder.push(enc("4,56\n"), 2);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].ch, [12, 34, 56]);
  assert.equal(frames[0].t, 2);
});

test("text: 行首 *名字: 前缀去掉", () => {
  const decoder = createTextDecoder();
  const frames = decoder.push(enc("*ADC:1,2,3\n"), 9);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].ch, [1, 2, 3]);
});

test("text: 行首裸名字: 前缀也去掉（BLE 常见 adc:...）", () => {
  const decoder = createTextDecoder();
  const frames = decoder.push(enc("adc:18,10,10\n"), 10);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].ch, [18, 10, 10]);
  assert.equal(decoder.stats().dropped, 0);
});

test("text: 坏 token 整行丢弃并计 dropped", () => {
  const decoder = createTextDecoder();
  const frames = decoder.push(enc("1,abc,3\n4,5,6\n"), 10);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].ch, [4, 5, 6]);
  assert.equal(decoder.stats().dropped, 1);
});

test("text: NaN / Infinity 算坏行", () => {
  const decoder = createTextDecoder();
  const frames = decoder.push(enc("NaN,1\nInfinity,2\n-1\n"), 11);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].ch, [-1]);
  assert.equal(decoder.stats().dropped, 2);
});

test("text: 空行忽略，不计 dropped", () => {
  const decoder = createTextDecoder();
  const frames = decoder.push(enc("\n   \n\n1,2\n"), 12);
  assert.equal(frames.length, 1);
  assert.equal(decoder.stats().dropped, 0);
});

test("text: CRLF 也认", () => {
  const decoder = createTextDecoder();
  const frames = decoder.push(enc("1,2\r\n3,4\r\n"), 13);
  assert.deepEqual(frames.map((frame) => frame.ch), [[1, 2], [3, 4]]);
});

test("text: 超长行截断后计 dropped，且不超过上限", () => {
  const decoder = createTextDecoder();
  const long = "1".repeat(TEXT_MAX_LINE_CHARS + 500);
  const frames = decoder.push(enc(long + "\n1\n"), 14);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].ch, [1]);
  assert.equal(decoder.stats().dropped, 1);
});

test("text: bytes 计数与 reset", () => {
  const decoder = createTextDecoder();
  decoder.push(enc("1\n"), 1);
  assert.equal(decoder.stats().bytes, 2);
  decoder.reset();
  assert.deepEqual(decoder.stats(), { bytes: 0, dropped: 0 });
});

// ── 二进制 float32 ──────────────────────────────────────────────────────────

test("binary: 单帧", () => {
  const decoder = createBinaryDecoder();
  const frames = decoder.push(binFrame([1.5, -2.25]), 100);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].ch, [1.5, -2.25]);
  assert.equal(frames[0].t, 100);
});

test("binary: 两帧粘连（同一通道数）", () => {
  const decoder = createBinaryDecoder();
  const frames = decoder.push(concat(binFrame([1, 2]), binFrame([3, 4])), 101);
  assert.equal(frames.length, 2);
  assert.deepEqual(frames.map((frame) => frame.ch), [[1, 2], [3, 4]]);
});

test("binary: 夹在样本里的回显文本帧被丢弃（通道数守卫）", () => {
  const decoder = createBinaryDecoder();
  const clean = concat(binFrame([1, 2, 3]), binFrame([4, 5, 6]));
  const banner = Uint8Array.from(Buffer.from("M wave mode=2\r\n", "latin1"));
  const frames = decoder.push(concat(clean, banner, binFrame([7, 8, 9])), 102);
  assert.equal(frames.length, 2, "干净的两帧正常解出");
  assert.equal(frames.every((frame) => frame.ch.length === 3), true, "不能出现几百通道的脏帧");
  assert.equal(decoder.stats().dropped >= 1, true, "夹着回显的那一帧被丢弃并计数");
});

test("binary: 连续三帧通道数不同才重新锁定", () => {
  const decoder = createBinaryDecoder();
  decoder.push(binFrame([1, 2]), 103);
  assert.equal(decoder.push(binFrame([1, 2, 3]), 104).length, 0);
  assert.equal(decoder.push(binFrame([1, 2, 3]), 105).length, 0);
  assert.equal(decoder.push(binFrame([1, 2, 3]), 106).length, 1, "第三帧重新锁定");
  assert.equal(decoder.push(binFrame([4, 5, 6]), 107).length, 1);
});

test("binary: 尾标被 chunk 切开（半包）", () => {
  const decoder = createBinaryDecoder();
  const frame = binFrame([4.5, 6.5]);
  assert.equal(decoder.push(frame.slice(0, frame.length - 2), 102).length, 0);
  const frames = decoder.push(frame.slice(frame.length - 2), 103);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].ch, [4.5, 6.5]);
});

test("binary: payload 长度不是 4 的倍数 → 丢帧", () => {
  const decoder = createBinaryDecoder();
  // 3 字节 payload（丢）→ 尾标 → 4 字节 payload（0.5f）→ 尾标 → 尾标（空帧，丢）
  const frames = decoder.push(
    Uint8Array.of(1, 2, 3, 0x00, 0x00, 0x80, 0x7f, 0x00, 0x00, 0x00, 0x3f, 0x00, 0x00, 0x80, 0x7f, 0x00, 0x00, 0x80, 0x7f),
    104,
  );
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].ch, [0.5]);
  // 3 字节 payload 与末尾的空帧（只有尾标）各计一次。
  assert.equal(decoder.stats().dropped, 2);
});

test("binary: 空帧（只有尾标）丢帧", () => {
  const decoder = createBinaryDecoder();
  const frames = decoder.push(BINARY_TAIL, 105);
  assert.equal(frames.length, 0);
  assert.equal(decoder.stats().dropped, 1);
});

// ── 自定义帧 ────────────────────────────────────────────────────────────────

test("frame: CRC16-CCITT-FALSE 已知向量 (\"123456789\" → 0x29B1)", () => {
  assert.equal(crc16CcittFalse(enc("123456789")), 0x29b1);
});

test("frame: 单帧正常解出", () => {
  const decoder = createFrameDecoder();
  const frames = decoder.push(makeFrame([1.5, -2.25, 3]), 200);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].ch, [1.5, -2.25, 3]);
});

test("frame: 两帧粘连", () => {
  const decoder = createFrameDecoder();
  const frames = decoder.push(concat(makeFrame([1]), makeFrame([2, 3])), 201);
  assert.equal(frames.length, 2);
  assert.deepEqual(frames.map((frame) => frame.ch), [[1], [2, 3]]);
});

test("frame: CRC 错 → dropped 并从下一个 5A 重同步", () => {
  const decoder = createFrameDecoder();
  const bad = makeFrame([9], { breakCrc: true });
  const good = makeFrame([7]);
  const frames = decoder.push(concat(bad, good), 202);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].ch, [7]);
  assert.equal(decoder.stats().dropped, 1);
});

test("frame: count 与 payloadLength 不符 → 丢帧", () => {
  const decoder = createFrameDecoder();
  const bad = makeFrame([1, 2], { count: 3 });
  const frames = decoder.push(concat(bad, makeFrame([5])), 203);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].ch, [5]);
  assert.equal(decoder.stats().dropped, 1);
});

test("frame: 未知类型 → 丢帧", () => {
  const decoder = createFrameDecoder();
  const frames = decoder.push(concat(makeFrame([1], { type: 2 }), makeFrame([2])), 204);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].ch, [2]);
  assert.equal(decoder.stats().dropped, 1);
});

test("frame: 帧间垃圾字节被跳过", () => {
  const decoder = createFrameDecoder();
  const garbage = Uint8Array.of(0x00, 0xff, 0x13);
  const frames = decoder.push(concat(garbage, makeFrame([4]), garbage, makeFrame([5])), 205);
  assert.equal(frames.length, 2);
  assert.deepEqual(frames.map((frame) => frame.ch), [[4], [5]]);
});

test("frame: 跨 chunk 半包（帧头被切开）", () => {
  const decoder = createFrameDecoder();
  const frame = makeFrame([8.5, 9.5]);
  assert.equal(decoder.push(frame.slice(0, 3), 206).length, 0);
  assert.equal(decoder.push(frame.slice(3, 8), 207).length, 0);
  const frames = decoder.push(frame.slice(8), 208);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].ch, [8.5, 9.5]);
  assert.equal(frames[0].t, 208);
});

test("frame: 尾部单个 5A 保留为下一帧的帧头", () => {
  const decoder = createFrameDecoder();
  const frame = makeFrame([1]);
  assert.equal(decoder.push(Uint8Array.of(0x5a), 209).length, 0);
  const frames = decoder.push(frame.slice(1), 210);
  assert.equal(frames.length, 1);
  assert.deepEqual(frames[0].ch, [1]);
});

// ── 原始字节 ────────────────────────────────────────────────────────────────

test("raw: 不出帧，只累加字节", () => {
  const decoder = createRawDecoder();
  assert.deepEqual(decoder.push(Uint8Array.of(1, 2, 3, 4), 300), []);
  assert.deepEqual(decoder.stats(), { bytes: 4, dropped: 0 });
});

// ── createDecoder 与协议名 ──────────────────────────────────────────────────

test("createDecoder: 四个协议都有实现", () => {
  assert.deepEqual([...WAVE_PROTOCOLS], ["text", "binary", "frame", "raw"]);
  for (const protocol of WAVE_PROTOCOLS) {
    const decoder = createDecoder(protocol);
    assert.equal(typeof decoder.push, "function");
    assert.equal(typeof decoder.reset, "function");
  }
});

// ── Hub ─────────────────────────────────────────────────────────────────────

test("hub: take 只给增量，snapshot 给整段窗口", () => {
  const hub = createWaveHub({ protocol: "text", capacity: 16 });
  hub.pushBytes(enc("1,1\n2,2\n"), 100);
  assert.deepEqual(hub.take().map((frame) => frame.ch), [[1, 1], [2, 2]]);
  assert.deepEqual(hub.take(), []);

  hub.pushBytes(enc("3,3\n"), 110);
  assert.deepEqual(hub.take().map((frame) => frame.ch), [[3, 3]]);

  const snapshot = hub.snapshot();
  assert.equal(snapshot.channels, 2);
  assert.deepEqual(snapshot.series, [[1, 2, 3], [1, 2, 3]]);
  assert.equal(snapshot.t0, 100);
  assert.equal(snapshot.dt, 5);
});

test("hub: 容量截断只留最近 N 帧，take 不受影响", () => {
  const hub = createWaveHub({ protocol: "text", capacity: 3 });
  hub.pushBytes(enc("1\n2\n3\n4\n5\n"), 10);
  assert.equal(hub.take().length, 5);
  const snapshot = hub.snapshot();
  assert.deepEqual(snapshot.series, [[3, 4, 5]]);
  assert.equal(snapshot.t0, 10);
});

test("hub: setCapacity 扩容保留已有数据", () => {
  const hub = createWaveHub({ protocol: "text", capacity: 2 });
  hub.pushBytes(enc("1\n2\n3\n"), 20);
  assert.deepEqual(hub.snapshot().series, [[2, 3]]);
  hub.setCapacity(8);
  assert.equal(hub.getCapacity(), 8);
  assert.deepEqual(hub.snapshot().series, [[2, 3]]);
  hub.pushBytes(enc("4\n"), 30);
  assert.deepEqual(hub.snapshot().series, [[2, 3, 4]]);
});

test("hub: 通道数增大时历史样本补 NaN", () => {
  const hub = createWaveHub({ protocol: "text", capacity: 8 });
  hub.pushBytes(enc("1\n1,2\n"), 40);
  const snapshot = hub.snapshot();
  assert.equal(snapshot.channels, 2);
  assert.deepEqual(snapshot.series[0], [1, 1]);
  assert.equal(Number.isNaN(snapshot.series[1][0]), true);
  assert.deepEqual(snapshot.series[1].slice(1), [2]);
});

test("hub: reset 清空缓冲、待取队列与计数", () => {
  const hub = createWaveHub({ protocol: "text", capacity: 8 });
  hub.pushBytes(enc("1,2\n"), 50);
  hub.take();
  hub.reset();
  assert.deepEqual(hub.take(), []);
  const empty = hub.snapshot();
  assert.equal(empty.t0, 0);
  assert.equal(empty.channels, 0);
  assert.deepEqual(empty.series, []);
  assert.deepEqual(empty.segments, [], "reset 后没有协议段");
  assert.deepEqual(hub.stats(), { bytes: 0, frames: 0, dropped: 0, channels: 0, rate: 0 });
});

test("hub: setProtocol 换协议后按新协议解码", () => {
  const hub = createWaveHub({ protocol: "raw", capacity: 8 });
  hub.pushBytes(enc("1,2\n"), 60);
  assert.equal(hub.take().length, 0);
  hub.setProtocol("text");
  hub.pushBytes(enc("3,4\n"), 61);
  assert.deepEqual(hub.take().map((frame) => frame.ch), [[3, 4]]);
});

test("hub: 二进制流的帧数、dropped 与 rate", () => {
  const hub = createWaveHub({ protocol: "binary", capacity: 8 });
  hub.pushBytes(concat(binFrame([1]), binFrame([2]), BINARY_TAIL), 900);
  assert.equal(hub.take().length, 2);
  const stats = hub.stats();
  assert.equal(stats.frames, 2);
  assert.equal(stats.dropped, 1);
  assert.equal(stats.rate, 2);
  assert.equal(stats.bytes > 0, true);
});

test("hub: dt 在单帧时为 0", () => {
  const hub = createWaveHub({ protocol: "text" });
  hub.pushBytes(enc("1\n"), 70);
  const snapshot = hub.snapshot();
  assert.equal(snapshot.t0, 70);
  assert.equal(snapshot.dt, 0);
});

test("hub: 同一块里的多帧按间隔摊开时间（S302）", () => {
  const hub = createWaveHub({ protocol: "text" });
  hub.pushBytes(enc("1\n"), 1000);
  hub.pushBytes(enc("2\n3\n4\n"), 1040);
  const frames = hub.take();
  const batch = frames.slice(-3);
  assert.equal(batch.length, 3);
  const times = batch.map((frame) => frame.t);
  assert.equal(new Set(times).size, 3, "三帧时间戳必须互不相同");
  assert.ok(times[0] > 1000 && times[2] <= 1040, "落在两次读数之间");
  const gaps = [times[1] - times[0], times[2] - times[1]];
  assert.ok(gaps.every((gap) => gap > 0 && gap < 40), "间隔合理");
});

test("补齐快照给的是「一行一帧」，不是每通道一条数组（S329）", async () => {
  const bridge = await import("../lib/engine/wave-bridge.js");
  bridge.resetWave();
  bridge.setWaveProtocol("text");
  bridge.pushWaveText("1,2\n3,4\n5,6\n");
  const snapshot = bridge.waveSnapshotSince(0, 10);
  assert.equal(snapshot.channels, 2);
  assert.equal(snapshot.series.length, 3);
  for (const row of snapshot.series) {
    assert.equal(row.length, 3, "每行必须是 [t, ch0, ch1]");
    assert.ok(Number.isFinite(row[0]) && Number.isFinite(row[1]) && Number.isFinite(row[2]));
  }
  assert.deepEqual(snapshot.series.map((row) => [row[1], row[2]]), [[1, 2], [3, 4], [5, 6]]);
  assert.equal(snapshot.t0, snapshot.series[0][0], "t0 必须等于第一行的时间");
  const tail = bridge.waveSnapshotSince(0, 2);
  assert.equal(tail.series.length, 2, "limit 要按尾部截断");
  assert.deepEqual([tail.series[1][1], tail.series[1][2]], [5, 6]);
  bridge.resetWave();
});

test("切协议不清缓存，新旧两段按各自协议解释（S339）", () => {
  const hub = createWaveHub({ protocol: "text", capacity: 100 });
  hub.pushBytes(new TextEncoder().encode("1,2\n3,4\n5,6\n"), 1000);
  assert.equal(hub.take().length, 3, "文本先解出三帧");
  hub.setProtocol("binary");
  assert.equal(hub.stats().frames, 3, "切协议不清缓存");
  assert.equal(hub.snapshot().series[0].length, 3, "旧帧留着");
  const segments = hub.snapshot().segments ?? [];
  assert.equal(segments.length, 1);
  assert.equal(segments[0].protocol, "text");
  hub.pushBytes(new TextEncoder().encode("1,2\n"), 1200);
  assert.equal(hub.take().length, 0, "新字节按二进制解，文本行不出帧");
});

test("S366：波形订阅按来源隔离，bt 与 serial 不串帧", async () => {
  const bridge = await import("../lib/engine/wave-bridge.js");
  bridge.resetWave("bt");
  bridge.resetWave("serial");
  const got = { bt: [], serial: [] };
  const offBt = bridge.subscribeWave("bt", (frames) => got.bt.push(...frames));
  const offSerial = bridge.subscribeWave("serial", (frames) => got.serial.push(...frames));
  try {
    bridge.pushWaveText("adc:1,2\n", "bt");
    bridge.pushWaveText("adc:3,4\n", "serial");
  } finally {
    offBt();
    offSerial();
  }
  assert.equal(got.bt.length, 1, "bt 订阅只收 bt 一帧");
  assert.deepEqual(got.bt[0].ch, [1, 2]);
  assert.equal(got.serial.length, 1, "serial 订阅只收 serial 一帧");
  assert.deepEqual(got.serial[0].ch, [3, 4]);
  bridge.resetWave("bt");
  bridge.resetWave("serial");
});

