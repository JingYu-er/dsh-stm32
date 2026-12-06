import assert from "node:assert/strict";
import { test } from "node:test";

const { createWaveHub } = await import("../lib/engine/wave/hub.js");
const { decimate, readWaveRange, statsOf } = await import("../lib/engine/wave/range.js");
const { renderWavePng, encodePng } = await import("../lib/engine/wave/render.js");
const bridge = await import("../lib/engine/wave-bridge.js");

test("抽稀保峰值：点数减半但 min/max 都还在（S339）", () => {
  const times = [];
  const values = [];
  for (let i = 0; i < 1000; i += 1) {
    times.push(i);
    values.push(i === 123 ? 10 : i === 777 ? -10 : Math.sin(i / 10));
  }
  const points = decimate(times, values, 200);
  assert.ok(points.length <= 200, "点数不超过预算，实际 " + String(points.length));
  const flat = points.map((point) => point.v);
  assert.ok(Math.max(...flat) === 10, "正向尖峰保留");
  assert.ok(Math.min(...flat) === -10, "负向尖峰保留");
});

test("统计口径：min/max/mean/rms/p2p/zcr（S339）", () => {
  const stats = statsOf([1, -1, 1, -1]);
  assert.equal(stats.min, -1);
  assert.equal(stats.max, 1);
  assert.equal(stats.mean, 0);
  assert.equal(stats.rms, 1);
  assert.equal(stats.p2p, 2);
  assert.equal(stats.zcr, 1);
});

test("切协议不清缓存：旧段按旧协议留在快照里（S339）", () => {
  const hub = createWaveHub({ protocol: "text", capacity: 100 });
  hub.pushBytes(Buffer.from("1,2,3\n1,2,3\n", "utf8"), 1000);
  const before = hub.snapshot();
  assert.equal(before.channels, 3, "文本段解出 3 通道");
  assert.equal(before.series[0].length, 2);
  hub.setProtocol("binary");
  const afterSwitch = hub.snapshot();
  assert.equal(afterSwitch.series[0].length, 2, "切协议不清缓存");
  const segments = afterSwitch.segments ?? [];
  assert.equal(segments.length, 1, "只有文本一段");
  assert.equal(segments[0].protocol, "text");
  /* 二进制帧要带帧尾 00 00 80 7F，否则解码器会一直等（S292 的约定）。 */
  const bytes = Buffer.alloc(12);
  bytes.writeFloatLE(1.5, 0);
  bytes.writeFloatLE(-2.5, 4);
  bytes[8] = 0x00;
  bytes[9] = 0x00;
  bytes[10] = 0x80;
  bytes[11] = 0x7f;
  hub.pushBytes(bytes, 2000);
  const segments2 = hub.snapshot().segments ?? [];
  assert.equal(segments2.length, 2, "新旧两段并存");
  assert.equal(segments2[0].protocol, "text");
  assert.equal(segments2[1].protocol, "binary");
});

test("区间取数：窗口夹紧并如实写 notes（S339）", () => {
  bridge.resetWave();
  bridge.setWaveProtocol("text");
  bridge.pushWaveText("1,2\n3,4\n5,6\n");
  const range = readWaveRange({ from: -1000, to: 10_000, channels: [1], maxPoints: 100 });
  assert.equal(range.clamped, true, "越界要写 clamped");
  assert.ok(range.notes.some((note) => note.includes("夹到")), "必须说明夹到了哪里");
  assert.equal(range.channels.length, 1);
  assert.equal(range.channels[0].name, "CH1");
  const total = readWaveRange({ channels: [1, 2], maxPoints: 4000, maxTotalPoints: 6000 });
  assert.equal(total.channels.length, 2);
  bridge.resetWave();
});

test("服务端渲染：PNG 签名、尺寸与像素开销（S339）", () => {
  bridge.resetWave();
  bridge.setWaveProtocol("text");
  for (let i = 0; i < 200; i += 1) {
    bridge.pushWaveText(String(Math.sin(i / 10)) + "," + String(Math.cos(i / 10)) + "\n");
  }
  const rendered = renderWavePng({ width: 400, height: 260 });
  assert.equal(rendered.png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "PNG 签名");
  assert.equal(rendered.png.readUInt32BE(16), 400, "IHDR 宽");
  assert.equal(rendered.png.readUInt32BE(20), 260, "IHDR 高");
  assert.ok(rendered.png.length > 1000, "不是空图，实际 " + String(rendered.png.length) + " B");
  const empty = encodePng({ width: 8, height: 8, data: Buffer.alloc(8 * 8 * 3) });
  assert.equal(empty.subarray(1, 4).toString("ascii"), "PNG");
  bridge.resetWave();
});
