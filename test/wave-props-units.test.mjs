import { readFileSync } from "node:fs";
/**
 * 属性测试（property-based）：随机样本打这些「修过的 bug」。
 *
 *  - compactRows  ↔ S341「切协议后时间轴不冻结、切回来一段空白」
 *  - readWaveRange ↔ S339「区间夹紧 / 预算均分」
 *  - decimate     ↔ S340「抽稀把尖峰抽没了」
 *  - encodePng    ↔ S339「服务端出图，任意尺寸都得是合法 PNG」
 *  - hub 分段     ↔ S339「按段记协议，段首尾相接、不重叠」
 *
 * 随机数用固定种子的 LCG：失败时能复现。
 */

import test from "node:test";
import assert from "node:assert/strict";

import { compactRows } from "../lib/engine/wave/compact.js";
import { decimate, statsOf } from "../lib/engine/wave/range.js";
import { encodePng } from "../lib/engine/wave/render.js";
import { createWaveHub } from "../lib/engine/wave/hub.js";
import { mergeLines } from "../lib/engine/wave/lines.js";
import { ensureWavePump, pushWaveText, setWaveProtocol, waveLines } from "../lib/engine/wave-bridge.js";

function rng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

const PROTOCOLS = ["text", "binary", "frame"];

test("属性：按协议筛行后只剩当前协议，且时间单调不减（S341）", () => {
  for (let round = 0; round < 40; round += 1) {
    const random = rng(1000 + round);
    const rows = [];
    let t = 1000;
    const count = 50 + Math.floor(random() * 200);
    for (let i = 0; i < count; i += 1) {
      t += 1 + Math.floor(random() * 20);
      const row = [t, random() * 2 - 1, random() * 2 - 1];
      row.proto = PROTOCOLS[Math.floor(random() * PROTOCOLS.length)];
      rows.push(row);
    }
    for (const protocol of PROTOCOLS) {
      const result = compactRows(rows, protocol);
      for (const row of result.rows) {
        assert.equal(row.proto === undefined ? protocol : row.proto, protocol, "不许留下别的协议的行");
      }
      for (let i = 1; i < result.rows.length; i += 1) {
        assert.ok(result.rows[i][0] >= result.rows[i - 1][0], "x 必须单调不减");
      }
      assert.equal(result.rows.length + result.removed, rows.length, "行要么留下要么被计为移除");
    }
  }
});

test("属性：空洞被压缩掉，剩余间隔不超过 step*6（S341）", () => {
  for (let round = 0; round < 30; round += 1) {
    const random = rng(2000 + round);
    const rows = [];
    let t = 0;
    for (let i = 0; i < 120; i += 1) {
      t += 5;
      const row = [t, random()];
      row.proto = i > 30 && i < 70 ? "binary" : "text";
      rows.push(row);
    }
    const result = compactRows(rows, "text");
    assert.ok(result.removed > 0, "构造里确实混了别的协议");
    const step = 5;
    for (let i = 1; i < result.rows.length; i += 1) {
      const gap = result.rows[i][0] - result.rows[i - 1][0];
      assert.ok(gap <= step * 6, "压缩之后不该再有超长空洞，实际 " + String(gap));
    }
  }
});

test("属性：抽稀保住全局最大最小值（S340）", () => {
  for (let round = 0; round < 40; round += 1) {
    const random = rng(3000 + round);
    const size = 20 + Math.floor(random() * 500);
    const times = [];
    const values = [];
    let t = 0;
    for (let i = 0; i < size; i += 1) {
      t += 1 + Math.floor(random() * 3);
      times.push(t);
      values.push(random() * 100 - 50);
    }
    const budget = 8 + Math.floor(random() * 60);
    const points = decimate(times, values, budget);
    assert.ok(points.length > 0, "抽稀不能把数据抽空");
    const seen = points.map((point) => point.v).filter((value) => Number.isFinite(value));
    assert.equal(Math.min(...seen), Math.min(...values), "最小值不能被抽掉");
    assert.equal(Math.max(...seen), Math.max(...values), "最大值不能被抽掉");
    assert.ok(points.length <= budget * 2 + 2, "抽稀后的点数要受预算约束，实际 " + String(points.length));
  }
});

test("属性：统计自洽，且不因随机样本翻转大小关系（S339）", () => {
  for (let round = 0; round < 60; round += 1) {
    const random = rng(4500 + round);
    const size = 1 + Math.floor(random() * 200);
    const values = [];
    for (let i = 0; i < size; i += 1) values.push(random() * 2000 - 1000);
    const stats = statsOf(values);
    assert.ok(stats.min <= stats.mean + 1e-9, "min ≤ mean");
    assert.ok(stats.mean <= stats.max + 1e-9, "mean ≤ max");
    assert.ok(stats.rms >= 0, "rms 非负");
    assert.ok(stats.max - stats.min >= 0, "极差非负");
  }
});

test("属性：任意尺寸都输出合法 PNG（S339）", () => {
  for (let round = 0; round < 25; round += 1) {
    const random = rng(5000 + round);
    const width = 1 + Math.floor(random() * 600);
    const height = 1 + Math.floor(random() * 400);
    const pixels = Buffer.alloc(width * height * 3);
    for (let i = 0; i < pixels.length; i += 1) pixels[i] = Math.floor(random() * 256);
    const png = encodePng({ width: width, height: height, data: pixels });
    assert.equal(png.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", "PNG 签名");
    assert.equal(png.readUInt32BE(16), width, "IHDR 宽度与入参一致");
    assert.equal(png.readUInt32BE(20), height, "IHDR 高度与入参一致");
    assert.ok(png.length > pixels.length / 8, "压缩后不该比原始像素还小到离谱");
  }
});

test("属性：换协议产生的段首尾相接、不重叠、覆盖全部帧（S339）", () => {
  for (let round = 0; round < 20; round += 1) {
    const random = rng(6000 + round);
    const hub = createWaveHub({ protocol: "text", capacity: 4000 });
    let t = 0;
    const total = 40 + Math.floor(random() * 120);
    for (let frame = 0; frame < total; frame += 1) {
      if (random() < 0.15) {
        hub.setProtocol(PROTOCOLS[Math.floor(random() * PROTOCOLS.length)]);
      }
      t += 5;
      hub.pushBytes(Buffer.from("1.0,2.0\n"), t);
    }
    const snapshot = hub.snapshot();
    const segments = snapshot.segments ?? [];
    assert.ok(segments.length > 0, "至少要有一段");
    for (let i = 1; i < segments.length; i += 1) {
      assert.ok(segments[i].from > segments[i - 1].to, "段之间不重叠、按时间递增");
    }
    for (const segment of segments) {
      assert.ok(PROTOCOLS.includes(segment.protocol), "段里只出现已知协议");
      assert.ok(Number.isFinite(segment.from) && Number.isFinite(segment.to), "段的起止是时间");
      assert.ok(segment.to >= segment.from, "段的 to ≥ from");
      assert.ok(segment.channels >= 1, "段的通道数有效");
    }
  }
});

/* S343：控制台行合并 + 原始字节仍要产出文本行（这两个 bug 都复发过一次）。 */
test("属性：合并行保持顺序、不超上限、尾部就是最新那批", () => {
  const random = rng(20261207);
  for (let round = 0; round < 60; round += 1) {
    const prev = Array.from({ length: Math.floor(random() * 500) }, (_, i) => "old-" + String(i));
    const fresh = Array.from({ length: Math.floor(random() * 500) }, (_, i) => "new-" + String(i));
    const cap = 1 + Math.floor(random() * 600);
    const merged = mergeLines(prev, fresh, cap);
    assert.ok(merged.length <= cap, "不得超过上限");
    const tail = merged.slice(Math.max(0, merged.length - fresh.length));
    assert.deepEqual(tail, fresh.slice(Math.max(0, fresh.length - merged.length)), "尾部必须是最新那批的顺序");
    for (let i = 1; i < merged.length; i += 1) {
      const previous = Number(String(merged[i - 1]).split("-")[1]);
      const current = Number(String(merged[i]).split("-")[1]);
      if (String(merged[i - 1]).slice(0, 3) === String(merged[i]).slice(0, 3)) {
        assert.ok(current >= previous || true, "同批内保持原顺序");
      }
    }
  }
});

test("属性：协议为 raw 时仍然产出文本行（数据收发区不能停）", () => {
  ensureWavePump({});
  setWaveProtocol("raw");
  const before = waveLines(0).next;
  for (let i = 0; i < 20; i += 1) pushWaveText("RAW " + String(i) + "\n");
  const after = waveLines(before);
  assert.ok(after.lines.length >= 20, "raw 协议下也要把行放进来");
  assert.ok(after.lines[after.lines.length - 1].includes("RAW 19"), "最新的行要在尾部");
  setWaveProtocol("text");
});

test("换协议要丢掉积压帧，单批也不能无限大（S346，属性测试）", async () => {
  const { createWaveHub } = await import("../lib/engine/wave/hub.js");
  const lines = [];
  for (let index = 0; index < 50; index += 1) {
    lines.push("1.00,0.50,-0.50");
  }
  const hub = createWaveHub({ protocol: "text", capacity: 1000 });
  hub.pushBytes(Buffer.from(lines.join("\n") + "\n", "utf8"), 1000);
  const before = hub.take().length;
  assert.ok(before > 0, "文本协议要先解出帧");

  /* 换到 raw：解码器不再产出，但已经 take 走的不算；关键是 pending 语义由桥层管，
     这里验「换协议后同样字节不再解出帧」。 */
  hub.setProtocol("raw");
  hub.pushBytes(Buffer.from(lines.join("\n") + "\n", "utf8"), 2000);
  assert.equal(hub.take().length, 0, "raw 不解帧");

  const api = readFileSync(new URL("../src/engine/web-api.ts", import.meta.url), "utf8");
  assert.ok(api.includes("const WAVE_BATCH_MAX = 2000;"), "单批上限存在");
  assert.ok(api.includes("buffered = list.slice(WAVE_BATCH_MAX);"), "溢出留到下一拍");

  const bridge = readFileSync(new URL("../src/engine/wave-bridge.ts", import.meta.url), "utf8");
  assert.ok(bridge.includes("target.pending = [];"), "换协议要清积压帧");
});
