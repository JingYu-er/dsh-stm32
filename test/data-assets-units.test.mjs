// 运行期从官方上游派生事实/模板的离线单测。网络全部由假 fetch 提供；不下载真实大文件。
// 生产默认不使用仓库 assets 夹具；DSH_STM32_ASSETS 仍可供其他离线历史单测显式使用。

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import {
  OPEN_PIN_DATA_REPO, SVD_UPSTREAM_REPO, dataAssetCachePath, dataAssetCacheRoot, dataAssetMeta,
  dataAssetsState, deviceFactsRel, ensureDataAsset, ensureDeviceFactsFor, ensureSvdForLine, familiesInRequest,
  prefetchDataAssetsForTool, pruneDerivedAssets, svdRelForLine, usesLegacyAssetOverride,
} from "../lib/engine/data-assets.js";
import { deriveFamilyChips } from "../lib/engine/derive-device-facts.js";
import { ensureIocFamily } from "../lib/engine/ioc-template.js";
import { readCacheIndex, sha256OfFile, upsertCacheEntry } from "../lib/engine/cache.js";
import { loadDeviceFacts, loadFamilyDeviceFacts } from "../lib/data/device-facts.js";
import { loadSvd } from "../lib/data/svd.js";
import { assetsFamilyIocText } from "../lib/engine/scaffold.js";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const tmp = (label) => mkdtempSync(join(tmpdir(), "dsh-upstream-assets-" + label + "-"));
const envFor = (cache) => ({ DSH_STM32_ASSETS: "", DSH_STM32_CACHE: cache });

const F4_XML = [
  '<Mcu ClockTree="STM32F4" DBVersion="V3.0" Family="STM32F4" Package="LQFP48" RefName="STM32F499C(8-B)Tx">',
  "  <Core>Arm Cortex-M4</Core><Ram>20</Ram><Flash>64</Flash><Flash>128</Flash>",
  "</Mcu>",
].join("\n");
const F1_XML = [
  '<Mcu ClockTree="STM32F102" DBVersion="V3.0" Family="STM32F1" Package="LQFP48" RefName="STM32F103C(4-6)Tx">',
  "  <Core>Arm Cortex-M3</Core><Ram>6</Ram><Flash>16</Flash><Flash>32</Flash>",
  "</Mcu>",
].join("\n");
const F1_LD = "MEMORY\n{\n  FLASH (rx) : ORIGIN = 0x08000000, LENGTH = 32K\n  RAM (xrw) : ORIGIN = 0x20000000, LENGTH = 10K\n}\n";
const SVD_103 = [
  '<?xml version="1.0" encoding="utf-8"?>',
  "<device><name>STM32F103xx</name><version>1.0</version><addressUnitBits>8</addressUnitBits><size>32</size>",
  "<peripherals><peripheral><name>GPIOC</name><baseAddress>0x40011000</baseAddress><registers>",
  "<register><name>ODR</name><addressOffset>0x0C</addressOffset><size>0x20</size><access>read-write</access>",
  "<fields><field><name>ODR0</name><bitOffset>0</bitOffset><bitWidth>1</bitWidth></field></fields></register>",
  "</registers></peripheral></peripherals></device>",
].join("\n");

function mockUpstream(calls, options = {}) {
  return async (url) => {
    const text = String(url);
    calls.push(text);
    if (text.includes("api.github.com/repos/" + OPEN_PIN_DATA_REPO + "/git/trees/")) {
      return new Response(JSON.stringify({
        sha: "pin-tree-sha",
        tree: [
          { path: "mcu/" + (options.f1 ? "STM32F103C(4-6)Tx.xml" : "STM32F499C(8-B)Tx.xml"), type: "blob" },
          { path: "mcu/UNRELATED.xml", type: "blob" },
        ],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (text.startsWith("https://data.jsdelivr.com/")) {
      const family = options.f1 ? "f1" : "f4";
      const files = options.f1
        ? ["/Source/Templates/gcc/startup_stm32f103x6.s", "/Source/Templates/gcc/startup_stm32f103xb.s", "/Include/stm32f103x6.h", "/Include/stm32f103xb.h", "/Source/Templates/gcc/linker/STM32F103X6_FLASH.ld", "/Source/Templates/gcc/linker/STM32F103XB_FLASH.ld"]
        : ["/Source/Templates/gcc/startup_stm32f499xb.s", "/Include/stm32f499xb.h"];
      return new Response(JSON.stringify({ files: files.map((name) => ({ name })) }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (options.f1 && text.endsWith("/STM32F103X6_FLASH.ld")) return new Response(F1_LD.replace("32K", "16K"), { status: 200 });
    if (options.f1 && text.endsWith("/STM32F103XB_FLASH.ld")) return new Response(F1_LD, { status: 200 });
    if (text.endsWith("/STM32F499C(8-B)Tx.xml")) return new Response(F4_XML, { status: 200 });
    if (text.endsWith("/STM32F103C(4-6)Tx.xml")) return new Response(F1_XML, { status: 200 });
    if (text.includes("/" + SVD_UPSTREAM_REPO + "@master/data/STMicro/STM32F103xx.svd") || text.includes("/" + SVD_UPSTREAM_REPO + "/master/data/STMicro/STM32F103xx.svd")) return new Response(SVD_103, { status: 200 });
    return new Response("not here", { status: 404 });
  };
}

test("生产默认只认本机 upstream 缓存，不偷读仓库 assets；显式旧夹具仍可读", () => {
  assert.equal(usesLegacyAssetOverride({ DSH_STM32_ASSETS: "" }), false);
  assert.equal(deviceFactsRel("STM32F103C8T6"), "device/f1/chips.json");
  assert.equal(deviceFactsRel("L4+"), "device/l4+/chips.json");
  assert.equal(deviceFactsRel("STM32WBA50KGU6"), "device/wba/chips.json");
  assert.equal(svdRelForLine("103"), "device/f1/svd/103.json");
  assert.equal(svdRelForLine("999"), null);
  const cache = tmp("default-isolated");
  try {
    const env = envFor(cache);
    assert.equal(loadDeviceFacts(env).ok, false);
    assert.match(loadDeviceFacts(env).error, /还没有现场生成到缓存/u);
    assert.ok(dataAssetCacheRoot(env).startsWith(cache));
    const svd = loadSvd("103", env);
    assert.equal(svd.device, null);
    assert.match(svd.failure.message, /从上游 ST 原始 SVD/u);
    const legacy = { DSH_STM32_ASSETS: join(REPO, "test", "fixtures", "upstream-derived"), DSH_STM32_CACHE: cache };
    assert.equal(usesLegacyAssetOverride(legacy), true);
    assert.equal(loadDeviceFacts(legacy).ok, true);
  } finally { rmSync(cache, { recursive: true, force: true }); }
});

test("纯派生：MCU XML 展开容量档，官方 CMSIS 文件清单决定启动/设备头；不猜未支持档", () => {
  const f4 = deriveFamilyChips({
    family: "F4", mcus: [{ name: "STM32F499C(8-B)Tx.xml", text: F4_XML }, { name: "ignored.xml", text: "<x/>" }],
    files: ["Source/Templates/gcc/startup_stm32f499xb.s", "Include/stm32f499xb.h"],
  });
  assert.deepEqual(f4.chips.map((chip) => chip.cpn), ["STM32F499C8T6", "STM32F499CBT6"]);
  assert.deepEqual(f4.chips.map((chip) => chip.flashBytes), [65536, 131072]);
  assert.ok(f4.chips.every((chip) => chip.group === "xb" && chip.ramBytes === 20480 && chip.pinCount === 48));
  assert.equal(f4.chips[0].startup, "startup_stm32f499xb.s");
  assert.equal(f4.chips[0].deviceDefine, "STM32F499xB");
  const missingHeader = deriveFamilyChips({ family: "F4", mcus: [{ name: "STM32F499C(8-B)Tx.xml", text: F4_XML }], files: ["Source/Templates/gcc/startup_stm32f499xb.s"] });
  assert.equal(missingHeader.chips.length, 0);
  assert.ok(missingHeader.skipped.every((item) => /没有设备头/u.test(item.reason)));
});

test("纯派生 F1：每档 RAM 来自官方链接脚本，低容量用 XML 的 <Ram>；不拿 RAM 分组最大值硬套", () => {
  const files = ["Source/Templates/gcc/startup_stm32f103x6.s", "Source/Templates/gcc/startup_stm32f103xb.s", "Include/stm32f103x6.h", "Include/stm32f103xb.h"];
  const f1 = deriveFamilyChips({ family: "F1", mcus: [{ name: "STM32F103C(4-6)Tx.xml", text: F1_XML }], files, f1Linkers: new Map([["STM32F103X6_FLASH.ld", F1_LD], ["STM32F103XB_FLASH.ld", F1_LD]]) });
  // 同组 C4/C6 都落在 x6：第一个字母用 XML 的 6K，后一个用链接脚本明确给出的 10K。
  assert.deepEqual(f1.chips.map((chip) => [chip.cpn, chip.group, chip.ramBytes]), [["STM32F103C4T6", "x6", 6144], ["STM32F103C6T6", "x6", 10240]]);
  const noLinker = deriveFamilyChips({ family: "F1", mcus: [{ name: "STM32F103C(4-6)Tx.xml", text: F1_XML }], files });
  assert.equal(noLinker.chips.length, 0);
  assert.match(noLinker.skipped[0].reason, /官方 F1 链接脚本/u);
});

test("真实模型派生 F4 风格：官方开放引脚树+官方 CMSIS 清单生成并缓存；二次命中零网络", async () => {
  const cache = tmp("f4-generate");
  const env = envFor(cache);
  const calls = [];
  try {
    const result = await ensureDeviceFactsFor("STM32F499C8T6", { env, fetchImpl: mockUpstream(calls) });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.cacheHit, false);
    assert.ok(calls.some((url) => url.includes(OPEN_PIN_DATA_REPO)));
    assert.ok(calls.some((url) => url.includes("api.github.com")));
    assert.ok(!calls.some((url) => url.includes("dsh-stm32-assets")), "不得再访问自建资产仓");
    const facts = loadFamilyDeviceFacts("STM32F4", env);
    assert.equal(facts.ok, true);
    assert.equal(facts.version, "upstream");
    assert.equal(facts.chips.length, 2);
    assert.equal(facts.byCpn.get("STM32F499C8T6").ramBytes, 20480);
    assert.equal(dataAssetMeta("device/f4/chips.json", env).fresh, true);
    assert.equal(dataAssetsState(env).valid, 1);
    const calls2 = [];
    const hit = await ensureDeviceFactsFor("F4", { env, fetchImpl: async (url) => { calls2.push(String(url)); throw new Error("不应联网"); } });
    assert.equal(hit.ok, true);
    assert.equal(hit.cacheHit, true);
    assert.equal(calls2.length, 0, "24 小时内二次使用直接读缓存");
  } finally { rmSync(cache, { recursive: true, force: true }); }
});

test("F1 官方派生含链接脚本；缓存损坏自动重建，刷新失败沿用旧缓存", async () => {
  const cache = tmp("f1-generate");
  const env = envFor(cache);
  try {
    const calls = [];
    const result = await ensureDeviceFactsFor("STM32F103C8T6", { env, fetchImpl: mockUpstream(calls, { f1: true }) });
    assert.equal(result.ok, true, result.message);
    assert.ok(calls.some((url) => url.includes("STM32F103X6_FLASH.ld")));
    const facts = loadDeviceFacts(env);
    assert.equal(facts.ok, true);
    assert.equal(facts.chips.length, 2);
    assert.equal(facts.byCpn.get("STM32F103C6T6").ramBytes, 10240);
    const target = dataAssetCachePath("device/f1/chips.json", env);
    writeFileSync(target, "{broken\n");
    const calls2 = [];
    const rebuilt = await ensureDeviceFactsFor("F1", { env, fetchImpl: mockUpstream(calls2, { f1: true }) });
    assert.equal(rebuilt.ok, true, rebuilt.message);
    assert.equal(rebuilt.cacheHit, false, "损坏文件不能当 cacheHit");
    assert.ok(calls2.length > 0);
    const fallback = await ensureDeviceFactsFor("F1", { env: { ...env, DSH_STM32_REFRESH: "1" }, fetchImpl: async () => { throw new Error("offline-test"); } });
    assert.equal(fallback.ok, true);
    assert.equal(fallback.cacheHit, true);
    assert.match(fallback.message, /上游刷新失败.*继续使用已有缓存/u);
  } finally { rmSync(cache, { recursive: true, force: true }); }
});

test("离线/禁止联网：没有缓存明确失败且零请求；已有缓存可继续用", async () => {
  const cache = tmp("offline");
  const env = envFor(cache);
  let calls = 0;
  const noNetwork = async () => { calls += 1; throw new Error("不应联网"); };
  try {
    const offline = { ...env, DSH_STM32_OFFLINE: "1" };
    assert.equal((await ensureDeviceFactsFor("F4", { env: offline, fetchImpl: noNetwork })).error, "offline");
    assert.equal((await ensureSvdForLine("103", { env: offline, fetchImpl: noNetwork })).error, "offline");
    assert.equal((await ensureDeviceFactsFor("F4", { env, fetchImpl: noNetwork, download: false })).error, "offline");
    assert.equal((await ensureIocFamily("F4", { env: offline, fetchImpl: noNetwork })).ok, false);
    assert.equal(calls, 0);
    const seed = JSON.stringify({ chips: [{ cpn: "X" }] });
    mkdirSync(dirname(dataAssetCachePath("device/f4/chips.json", env)), { recursive: true });
    writeFileSync(dataAssetCachePath("device/f4/chips.json", env), seed);
    upsertCacheEntry({ id: "upstream:device/f4/chips.json", kind: "data", family: "STM32F4", label: "t", root: dataAssetCacheRoot(env), createdAt: new Date().toISOString(), totalBytes: seed.length, files: [{ path: "device/f4/chips.json", bytes: Buffer.byteLength(seed), sha256: sha256OfFile(dataAssetCachePath("device/f4/chips.json", env)), url: "unit-test" }], sources: ["unit-test"], license: "test" }, env);
    const cached = await ensureDeviceFactsFor("F4", { env: offline, fetchImpl: noNetwork });
    assert.equal(cached.ok, true);
    assert.equal(cached.cacheHit, true);
    assert.equal(calls, 0);
  } finally { rmSync(cache, { recursive: true, force: true }); }
});

test("F1 SVD：从上游 ST 原始 SVD 现场转换并由运行时严格解析，二次命中零网络", async () => {
  const cache = tmp("svd");
  const env = envFor(cache);
  const calls = [];
  try {
    const result = await ensureSvdForLine("103", { env, fetchImpl: mockUpstream(calls) });
    assert.equal(result.ok, true, result.message);
    assert.ok(calls.some((url) => url.includes("STM32F103xx.svd")));
    assert.ok(!calls.some((url) => url.includes("dsh-stm32-assets")));
    const loaded = loadSvd("103", env);
    assert.equal(loaded.failure, null, loaded.failure?.message);
    assert.deepEqual(loaded.device.counts, { peripherals: 1, registers: 1, fields: 1 });
    assert.equal(loaded.device.peripherals[0].name, "GPIOC");
    assert.equal(loaded.device.source.includes("cmsis-svd-data"), true);
    const calls2 = [];
    const hit = await ensureDataAsset("device/f1/svd/103.json", { env, fetchImpl: async (url) => { calls2.push(String(url)); throw new Error("不应联网"); } });
    assert.equal(hit.ok, true);
    assert.equal(hit.cacheHit, true);
    assert.equal(calls2.length, 0);
    assert.equal((await ensureSvdForLine("999", { env })).ok, false);
  } finally { rmSync(cache, { recursive: true, force: true }); }
});

test("通用预取只补事实；只有 regs_read/ioc_plan 才补 SVD；不再远程取 ioc", async () => {
  const cache = tmp("prefetch");
  const env = envFor(cache);
  try {
    const callsA = [];
    const p = await prefetchDataAssetsForTool("stm32_project_create", { mcu: "STM32F499C8T6" }, { env, fetchImpl: mockUpstream(callsA) });
    assert.equal(p.length, 1);
    assert.equal(p[0].ok, true);
    assert.ok(p.every((item) => !item.path.includes("svd")));
    assert.ok(!callsA.some((url) => url.includes("STM32F103xx.svd")));
    assert.equal(familiesInRequest({ mcu: "STM32F499C8T6" }).includes("STM32F4"), true);
    const callsB = [];
    const r = await prefetchDataAssetsForTool("stm32_regs_read", { mcu: "STM32F103C8T6" }, { env, fetchImpl: mockUpstream(callsB, { f1: true }) });
    assert.equal(r.length, 2);
    assert.ok(r.every((item) => item.ok));
    assert.equal(loadSvd("103", env).device.peripherals[0].name, "GPIOC");
  } finally { rmSync(cache, { recursive: true, force: true }); }
});

test("逐族 HAL .ioc 只由本机 CubeMX 生成到 upstream 缓存；不联网取模板；prune 清空派生目录", async () => {
  const cache = tmp("ioc-cache");
  const env = envFor(cache);
  try {
    const noNetwork = async () => { throw new Error("不应联网"); };
    const missing = await ensureIocFamily("F4", { env: { ...env, DSH_STM32_OFFLINE: "1" }, fetchImpl: noNetwork });
    assert.equal(missing.ok, false);
    assert.equal(missing.ok, false);
    const ioc = "File.Version=6\nMcu.CPN=STM32F407VGT6\nMcu.Name=STM32F407V(E-G)Tx\nMcu.Package=LQFP100\nMcu.UserName=STM32F407VGTx\nProjectManager.DeviceId=STM32F407VGTx\nProjectManager.ProjectName=__PROJECT_NAME__\n";
    const rel = "ioc/family/F4.ioc";
    const target = dataAssetCachePath(rel, env);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, ioc);
    upsertCacheEntry({ id: "upstream:" + rel, kind: "data", family: "STM32F4", label: "t", root: dataAssetCacheRoot(env), createdAt: new Date().toISOString(), totalBytes: Buffer.byteLength(ioc), files: [{ path: rel, bytes: Buffer.byteLength(ioc), sha256: sha256OfFile(target), url: "cube-mx://unit-test" }], sources: ["cube-mx://unit-test"], license: "generated" }, env);
    const hit = await ensureIocFamily("F4", { env, fetchImpl: noNetwork });
    assert.equal(hit.ok, true, hit.message);
    assert.equal(hit.cacheHit, true);
    assert.equal(assetsFamilyIocText("F4", env), ioc);
    assert.equal(readCacheIndex(env).index.entries[0].kind, "data");
    const pruned = pruneDerivedAssets(env);
    assert.equal(pruned.removed > 0, true);
    assert.equal(existsSync(dataAssetCacheRoot(env)), false);
    assert.equal(dataAssetsState(env).total, 0);
  } finally { rmSync(cache, { recursive: true, force: true }); }
});
