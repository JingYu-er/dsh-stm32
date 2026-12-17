/**
 * 探针信息（S41）：pnputil 文本解析（序列号 vs 位置）、interface 选择、读不到时的退化。
 *
 * 样例取自真实 pnputil 输出的 ASCII 段，中文系统里的字段名不参与匹配。
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { parseProbeInstances, probeInfoFromText, readProbeInfo } from "../lib/engine/probe-info.js";
import { readProbeSelection, writeProbeSelection } from "../lib/data/probe-selection.js";

const PNPUTIL_DAPLINK = [
  "Instance ID:                USB\\VID_C251&PID_F001\\0000000001A8",
  "Device Description:         USB 输入设备",
  "Class Name:                 HIDClass",
].join("\n");

const PNPUTIL_STLINK = [
  "Instance ID:                USB\\VID_0483&PID_374B\\5&2C1A&0&1",
  "Device Description:         STM32 STLink",
].join("\n");

/** 假 subprocess：pnputil 返回固定文本，或直接 spawn 失败。 */
function fakeSubprocess({ text = "", fail = false } = {}) {
  return {
    resolveExecutable: (name) => name,
    spawn(spec) {
      const joined = spec.argv.map(String).join(" ");
      if (fail) throw new Error("spawn 失败：" + joined);
      const collected = {
        stdout: { readFrom: () => ({ text: text, nextOffset: text.length }) },
        stderr: { readFrom: () => ({ text: "", nextOffset: 0 }) },
      };
      return {
        collected: collected,
        done: Promise.resolve({ exitCode: 0, signal: null }),
        terminate() {},
        waitForExit: () => Promise.resolve({ exitCode: 0, signal: null }),
      };
    },
  };
}

test("parseProbeInstances：十六进制串当序列号，带 & 的总线路径当位置", () => {
  const rows = parseProbeInstances(PNPUTIL_DAPLINK + "\n" + PNPUTIL_STLINK);
  assert.equal(rows.length, 2);
  const daplink = rows.find((row) => row.vid === "c251");
  assert.ok(daplink, JSON.stringify(rows));
  assert.equal(daplink.serial, "0000000001A8");
  assert.equal(daplink.location, "");
  const stlink = rows.find((row) => row.vid === "0483");
  assert.ok(stlink, JSON.stringify(rows));
  assert.equal(stlink.serial, "");
  assert.equal(stlink.location, "5&2C1A&0&1");
});

// 本机 pnputil 实况：同一颗 DAPLink 是父设备 + 两个 &MI_ 接口，序列号只在父设备上。
const PNPUTIL_REAL = [
  "Instance ID:                USB\\VID_C251&PID_F001&MI_00\\6&30b5aae7&0&0000",
  "Instance ID:                USB\\VID_C251&PID_F001\\0001A0000000",
  "Instance ID:                USB\\VID_C251&PID_F001&MI_02\\6&30b5aae7&0&0002",
].join("\n");

test("parseProbeInstances：带 &MI_xx 的接口条目也收，标成 isInterface", () => {
  const rows = parseProbeInstances(PNPUTIL_REAL);
  assert.equal(rows.length, 3, JSON.stringify(rows));
  const parent = rows.find((row) => row.isInterface === false);
  assert.ok(parent, JSON.stringify(rows));
  assert.equal(parent.serial, "0001A0000000");
  assert.equal(rows.filter((row) => row.isInterface === true).length, 2);
});

test("probeInfoFromText：序列号取父设备，不被接口的总线路径顶掉", () => {
  const info = probeInfoFromText(PNPUTIL_REAL);
  assert.equal(info.present, true);
  assert.equal(info.probe?.serial, "0001A0000000");
  assert.equal(info.probe?.location, "");
});

test("parseProbeInstances：重复实例只留一条，空文本给空数组", () => {
  assert.equal(parseProbeInstances(PNPUTIL_DAPLINK + "\n" + PNPUTIL_DAPLINK).length, 1);
  assert.deepEqual(parseProbeInstances(""), []);
});

test("probeInfoFromText：DAPLink 认成 CMSIS-DAP，带序列号与 interface 配置", () => {
  const info = probeInfoFromText(PNPUTIL_DAPLINK);
  assert.equal(info.present, true);
  assert.equal(info.probe?.kind, "daplink");
  assert.equal(info.probe?.serial, "0000000001A8");
  assert.equal(info.interfaceCfg, "interface/cmsis-dap.cfg");
  assert.ok(info.interfaceWhy.includes("CMSIS-DAP"), info.interfaceWhy);
  assert.equal(info.error, "");
});

test("probeInfoFromText：ST-LINK 走 dapdirect，序列号取不到时留空", () => {
  const info = probeInfoFromText(PNPUTIL_STLINK);
  assert.equal(info.present, true);
  assert.equal(info.probe?.kind, "st-link");
  assert.equal(info.probe?.serial, "");
  assert.equal(info.probe?.location, "5&2C1A&0&1");
  assert.equal(info.interfaceCfg, "interface/stlink-dap.cfg");
});

test("probeInfoFromText：只有串口桥时判为没有 SWD 探针，并把它列进 others", () => {
  const info = probeInfoFromText("Instance ID:  USB\\VID_1A86&PID_7523\\5&1&0");
  assert.equal(info.present, false);
  assert.equal(info.probe, null);
  assert.equal(info.interfaceCfg, "");
  assert.equal(info.others.length, 1);
});

test("readProbeInfo：pnputil 跑不了时给 error，不抛", async () => {
  const info = await readProbeInfo({ subprocess: fakeSubprocess({ fail: true }) });
  assert.equal(info.present, false);
  assert.ok(info.error.includes("pnputil"), info.error);
});

test("readProbeInfo：正常输出原样转成报告", async () => {
  const info = await readProbeInfo({ subprocess: fakeSubprocess({ text: PNPUTIL_DAPLINK }) });
  assert.equal(info.present, true);
  assert.equal(info.probe?.vid, "c251");
});

test("probeInfoFromText：两个同型号 ST-Link 分别列出，按 key 精确选中", () => {
  const text = [
    "Instance ID: USB\\VID_0483&PID_3752\\01740164505600143638414E",
    "Instance ID: USB\\VID_0483&PID_3752\\01750164505600143638414F",
  ].join("\n");
  const auto = probeInfoFromText(text);
  assert.equal(auto.present, true);
  assert.equal(auto.probes.length, 2, JSON.stringify(auto.probes));
  assert.notEqual(auto.probes[0].key, auto.probes[1].key);
  assert.equal(auto.selection.mode, "auto");
  const selected = probeInfoFromText(text, auto.probes[1].key);
  assert.equal(selected.selection.mode, "manual");
  assert.equal(selected.probe?.serial, "01750164505600143638414F");
  assert.equal(selected.interfaceCfg, "interface/stlink-dap.cfg");
  const missing = probeInfoFromText(text, "st-link:NOT-ONLINE");
  assert.equal(missing.probe, null);
  assert.match(missing.selection.error, /不在线/u);
});

test("probeSelection 配置：写入手动选择、切换自动、坏文件按自动处理", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "probe-sel-"));
  const project = path.join(dir, "demo");
  const env = { DSH_STM32_PROBE_SELECTION: path.join(dir, "probe-selection.json") };
  assert.equal(readProbeSelection(project, env).key, "");
  assert.equal(writeProbeSelection({ key: "st-link:ABC", label: "ST-Link" }, project, env).ok, true);
  const saved = readProbeSelection(project, env);
  assert.equal(saved.key, "st-link:ABC");
  assert.equal(saved.label, "ST-Link");
  assert.equal(writeProbeSelection({ key: "", label: "" }, project, env).ok, true);
  assert.equal(readProbeSelection(project, env).key, "");
  fs.writeFileSync(env.DSH_STM32_PROBE_SELECTION, "{bad", "utf8");
  assert.equal(readProbeSelection(project, env).key, "");
});

test("probeSelection 配置：按工程隔离，写入工程自己的 .dsh-stm32 目录", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "probe-sel-proj-"));
  const projectA = path.join(dir, "project-a");
  const projectB = path.join(dir, "project-b");
  const env = {};
  const written = writeProbeSelection({ key: "st-link:AAA", label: "A" }, projectA, env);
  assert.equal(written.ok, true, written.error);
  assert.equal(written.path, path.join(projectA, ".dsh-stm32", "probe-selection.json").replace(/\\/gu, "/"));
  assert.equal(readProbeSelection(projectA, env).key, "st-link:AAA");
  assert.equal(readProbeSelection(projectB, env).key, "");
  const missing = writeProbeSelection({ key: "st-link:AAA", label: "A" }, "", env);
  assert.equal(missing.ok, false);
  assert.match(missing.error, /缺少工程目录/u);
});
