import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  pushWaveText,
  resetWave,
  setActiveSource,
  waveLines,
  waveSnapshotSince,
  waveStatus,
} from "../lib/engine/wave-bridge.js";
import { readWaveRange } from "../lib/engine/wave/range.js";

test("每个来源一份桶：切走不清空，切回来数据与行都还在（S357）", () => {
  resetWave("serial");
  resetWave("rtt");

  for (let index = 0; index < 10; index += 1) {
    pushWaveText("1.00,0.50,-0.50\n", "serial");
  }
  pushWaveText("RAW 7\n", "rtt");

  const serialRows = waveSnapshotSince(0, 1000, "serial");
  const rttRows = waveSnapshotSince(0, 1000, "rtt");
  assert.ok(serialRows.series.length >= 9, "串口桶要有帧");
  assert.equal(rttRows.series.length, 0, "RTT 桶不能串到串口帧");

  const serialLines = waveLines(0, "serial").lines;
  const rttLines = waveLines(0, "rtt").lines;
  assert.ok(serialLines.includes("1.00,0.50,-0.50"), "串口行在自己的桶里");
  assert.ok(rttLines.includes("RAW 7"), "RTT 行在自己的桶里");
  assert.ok(!serialLines.includes("RAW 7"), "两个桶的行不互相污染");

  const status = waveStatus("serial");
  assert.ok(status.buckets.serial.frames >= 9, "状态里能分别看到两个桶");
  assert.equal(status.buckets.rtt.frames, 0);

  setActiveSource("rtt");
  assert.equal(waveStatus().source, "rtt", "setSource 要真的切换当前来源");
  const serialRange = readWaveRange({ source: "serial", stats: true });
  assert.ok(serialRange.rawPoints >= 9, "activeSource 是 rtt 时，显式 source=serial 仍要拿到串口帧");
  assert.equal(serialRange.channels[0].stats.max, 1, "串口 CH1 取自串口桶");
  assert.equal(readWaveRange({ stats: true }).rawPoints, 0, "不传 source 仍跟随 activeSource（rtt 无帧）");

  setActiveSource("serial");
  assert.ok(waveSnapshotSince(0, 1000).series.length >= 9, "切回串口来源仍拿到原来的帧");
});

test("清空波形只丢已解析帧，不把读取偏移打回 0 重放历史（clear 后不复活）", () => {
  const source = readFileSync(new URL("../src/engine/wave-bridge.ts", import.meta.url), "utf8");
  const start = source.indexOf("export function resetWave(");
  const end = source.indexOf("export function pushWaveText(", start);
  assert.ok(start >= 0 && end > start, "要能找到 resetWave");
  const body = source.slice(start, end);
  assert.ok(!/target\.offset\s*=\s*0/u.test(body), "resetWave 不能把 offset 打回 0（会重放整段旧字节）");
  assert.ok(/target\.hub\.reset\(\)/u.test(body), "仍要清掉环形缓冲里的帧");
  assert.ok(/target\.pending\s*=\s*\[\]/u.test(body), "仍要丢掉待发帧");
  assert.ok(/target\.lines\.length\s*=\s*0/u.test(body), "仍要清文本行");
});
