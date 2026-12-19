// 按需资产（device facts / SVD / .ioc）缓存单元测试。全部用本地夹具和假 fetch，不联网。
// 显式 DSH_STM32_ASSETS:"" 才是生产默认；旧套件由 run-units 配显式仓库夹具覆盖。

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

import {
  DATA_ASSET_REF,
  dataAssetCachePath,
  dataAssetCacheRoot,
  dataAssetMeta,
  dataAssetUrls,
  dataAssetsState,
} from "../lib/engine/data-assets.js";

import {
  ensureDataAsset,
  ensureDeviceFactsFor,
  ensureIocFamily,
  familiesInRequest,
  prefetchDataAssetsForTool,
  readDataAssetCatalog,
  usesLegacyAssetOverride,
} from "../lib/engine/data-assets.js";
import { readCacheIndex } from "../lib/engine/cache.js";
import { loadDeviceFacts, loadFamilyDeviceFacts } from "../lib/data/device-facts.js";
import { loadSvd } from "../lib/data/svd.js";
import { assetsFamilyIocText } from "../lib/engine/scaffold.js";
import { ensureCmsisTemplate } from "../lib/engine/register-template.js";
import { withToolEvents } from "../lib/engine/tool-events.js";

const REPO = fileURLToPath(new URL("..", import.meta.url));
const tmp = (label) => mkdtempSync(join(tmpdir(), "dsh-data-assets-" + label + "-"));
const envFor = (cache) => ({ DSH_STM32_ASSETS: "", DSH_STM32_CACHE: cache });

function localAsset(rel) {
  return readFileSync(join(REPO, "assets", ...rel.split("/")));
}

function fakeFetch(map, calls, unexpected = (url) => new Response("not here", { status: 404 })) {
  return async (url) => {
    const text = String(url);
    calls.push(text);
    for (const [rel, bytes] of Object.entries(map)) {
      if (text.endsWith(rel)) return new Response(bytes, { status: 200 });
    }
    return unexpected(text);
  };
}

test("随包目录只有清单语义：21 族 chips + F1 SVD 6 档 + ioc 模板，默认 loader 不偷读仓库 assets", () => {
  const catalog = readDataAssetCatalog();
  assert.equal(catalog.version, "2026.12.19-1");
  assert.equal(catalog.files.length, 61);
  assert.equal(catalog.files.filter((f) => /^device\/[^/]+\/chips\.json$/u.test(f.path)).length, 21);
  assert.equal(catalog.files.filter((f) => f.path.startsWith("device/f1/svd/")).length, 6);
  assert.equal(catalog.files.filter((f) => f.path.startsWith("ioc/family/")).length, 20);
  assert.equal(catalog.files.filter((f) => f.path.startsWith("ioc/minimal/")).length, 14);
  assert.equal(DATA_ASSET_REF.length, 40);
  assert.ok(dataAssetUrls("device/f4/chips.json").every((url) => url.includes(DATA_ASSET_REF)));
  assert.ok(dataAssetUrls("device/f4/chips.json").includes("https://raw.githubusercontent.com/JingYu-er/dsh-stm32-assets/" + DATA_ASSET_REF + "/device/f4/chips.json"));

  const cache = tmp("default-no-repo-read");
  try {
    const env = envFor(cache);
    assert.equal(usesLegacyAssetOverride(env), false);
    assert.equal(existsSync(join(REPO, "assets", "device", "f1", "chips.json")), true, "仓库里的开发夹具仍在");
    const facts = loadDeviceFacts(env);
    assert.equal(facts.ok, false, "生产默认必须只认缓存，不能因为源码仓库有夹具就命中");
    assert.ok(facts.path.startsWith(cache));
    assert.match(facts.error, /还没有下载到缓存.*自动按需下载/u);
    const svd = loadSvd("103", env);
    assert.equal(svd.device, null);
    assert.equal(svd.failure.code, "svd-missing");
    assert.match(svd.failure.message, /自动按需下载/u);
    // 显式旧夹具覆盖仍可用（离线老测试与开发用）。
    const legacy = { DSH_STM32_ASSETS: join(REPO, "assets"), DSH_STM32_CACHE: cache };
    assert.equal(loadDeviceFacts(legacy).ok, true);
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
});

test("ensureDataAsset：只下载这一份、sha256 校验后缓存命中不联网，坏缓存会重下", async () => {
  const cache = tmp("download-hit");
  try {
    const env = envFor(cache);
    const rel = "device/f4/chips.json";
    const meta = dataAssetMeta(rel);
    const calls = [];
    const fake = fakeFetch({ [rel]: localAsset(rel) }, calls);
    const first = await ensureDataAsset(rel, { env, fetchImpl: fake });
    assert.equal(first.ok, true, first.message);
    assert.equal(first.cacheHit, false);
    assert.equal(first.bytes, meta.bytes);
    assert.equal(calls.length, 1, "首选源成功就不应再请求其它源");
    assert.equal(calls[0], dataAssetUrls(rel)[0]);
    assert.equal(existsSync(first.path), true);
    assert.equal(existsSync(join(dataAssetCacheRoot(env), "device", "f1", "chips.json")), false);

    const second = await ensureDataAsset(rel, { env, fetchImpl: fake });
    assert.equal(second.ok, true);
    assert.equal(second.cacheHit, true);
    assert.equal(calls.length, 1, "缓存命中不发请求");
    const index = readCacheIndex(env).index;
    assert.equal(index.entries.length, 1);
    assert.equal(index.entries[0].kind, "data");
    assert.equal(index.entries[0].id, "assets:" + readDataAssetCatalog().version);
    assert.deepEqual(index.entries[0].files.map((file) => file.path), [rel]);
    assert.equal(index.entries[0].totalBytes, meta.bytes);

    // 同样长度但内容被换掉：只凭 size 会误命中，必须由 sha256 抓住并重下。
    writeFileSync(first.path, Buffer.alloc(meta.bytes, 0x41));
    assert.equal(dataAssetsState(env).valid, 0);
    const again = await ensureDataAsset(rel, { env, fetchImpl: fake });
    assert.equal(again.ok, true);
    assert.equal(again.cacheHit, false);
    assert.equal(calls.length, 2);
    assert.equal(dataAssetsState(env).valid, 1);
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
});

test("ensureDataAsset：download=false 不碰网络；错误字节四源都拒绝且不留文件", async () => {
  const cache = tmp("download-fail");
  try {
    const env = envFor(cache);
    const rel = "device/f4/chips.json";
    const calls = [];
    const off = await ensureDataAsset(rel, { env, download: false, fetchImpl: fakeFetch({ [rel]: localAsset(rel) }, calls) });
    assert.equal(off.ok, false);
    assert.match(off.message, /禁止联网|download=false/u);
    assert.equal(calls.length, 0);
    const offline = await ensureDataAsset(rel, { env: { ...env, DSH_STM32_OFFLINE: "1" }, fetchImpl: fakeFetch({ [rel]: localAsset(rel) }, calls) });
    assert.equal(offline.ok, false);
    assert.match(offline.message, /DSH_STM32_OFFLINE=1.*禁止联网/u);
    assert.equal(calls.length, 0);

    const bad = await ensureDataAsset(rel, { env, fetchImpl: async (url) => { calls.push(String(url)); return new Response(Buffer.alloc(32, 0x41), { status: 200 }); } });
    assert.equal(bad.ok, false);
    assert.equal(bad.attempts.length, 4, "四个候选源都给出原因");
    assert.match(bad.message, /数据资产下载失败/u);
    assert.match(bad.message, /sha256 对不上/u);
    assert.equal(existsSync(dataAssetCachePath(rel, env)), false, "sha256 不过的下载不能留在缓存里");
    assert.equal(readCacheIndex(env).index.entries.length, 0);

    const unknown = await ensureDataAsset("device/unknown/chips.json", { env });
    assert.equal(unknown.ok, false);
    assert.match(unknown.message, /不在数据资产目录/u);
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
});

test("工具参数族解析：具体 CPN、族短名、F1:B 与 L4+，不相干文本不触发下载", () => {
  assert.deepEqual(familiesInRequest({ mcu: "STM32F407VGT6" }), ["STM32F4"]);
  assert.deepEqual(familiesInRequest({ family: "G0" }), ["STM32G0"]);
  assert.deepEqual(familiesInRequest({ mcu: "F1:B" }), ["STM32F1"]);
  assert.deepEqual(familiesInRequest({ model: "STM32L4R5ZIT6" }), ["STM32L4+"]);
  assert.deepEqual(familiesInRequest({ note: "hi", something: "PA5" }), []);
});

test("通用预取：给 F4 芯片的 board 工具只下载 F4 chips；ioc_plan 按工程 F1 line 只下载 F1 facts + SVD103", async () => {
  const cache = tmp("prefetch");
  try {
    const env = envFor(cache);
    const calls = [];
    const fake = fakeFetch({ "device/f4/chips.json": localAsset("device/f4/chips.json") }, calls);
    const results = await prefetchDataAssetsForTool("stm32_board_info", { mcu: "STM32F407VGT6" }, { env, fetchImpl: fake });
    assert.equal(results.length, 1);
    assert.equal(results[0].ok, true);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].endsWith("/device/f4/chips.json"));
    const f4 = loadFamilyDeviceFacts("STM32F4", env);
    assert.equal(f4.ok, true);
    assert.equal(f4.chips.length, 209);
    assert.equal(f4.path, dataAssetCachePath("device/f4/chips.json", env));
    assert.equal(loadDeviceFacts(env).ok, false, "没有顺手预取 F1");

    const project = join(cache, "project");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "demo.ioc"), "Mcu.CPN=STM32F103C8T6\nMcu.Name=STM32F103C(8-B)Tx\n");
    const p2calls = [];
    const p2fake = fakeFetch({
      "device/f1/chips.json": localAsset("device/f1/chips.json"),
      "device/f1/svd/103.json": localAsset("device/f1/svd/103.json"),
    }, p2calls);
    const p2 = await prefetchDataAssetsForTool("stm32_ioc_plan", { projectDir: project }, { env, fetchImpl: p2fake });
    assert.deepEqual(p2.map((item) => item.path), [dataAssetCachePath("device/f1/chips.json", env), dataAssetCachePath("device/f1/svd/103.json", env)]);
    assert.equal(p2.every((item) => item.ok), true);
    assert.equal(p2calls.length, 2);
    assert.equal(loadDeviceFacts(env).ok, true);
    const svd = loadSvd("103", env);
    assert.equal(svd.device !== null, true, svd.failure?.message);
    assert.equal(svd.device.peripherals.length, 53);
    assert.equal(dataAssetsState(env).files.find((file) => file.path === "device/f4/chips.json").valid, true, "前面下载的 F4 仍在缓存");
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
});

test("ioc/family 按族下载：F4 模板独立缓存可读，不预取其它族", async () => {
  const cache = tmp("ioc-family");
  try {
    const env = envFor(cache);
    assert.equal(assetsFamilyIocText("F4", env), null);
    const calls = [];
    const result = await ensureIocFamily("F4", { env, fetchImpl: fakeFetch({ "ioc/family/F4.ioc": localAsset("ioc/family/F4.ioc") }, calls) });
    assert.equal(result.ok, true, result.message);
    assert.equal(result.cacheHit, false);
    assert.equal(calls.length, 1);
    assert.ok(calls[0].endsWith("/ioc/family/F4.ioc"));
    const text = assetsFamilyIocText("F4", env);
    assert.ok(text.includes("STM32F4"));
    assert.equal(assetsFamilyIocText("G0", env), null);
    const second = await ensureIocFamily("F4", { env, fetchImpl: fakeFetch({}, calls) });
    assert.equal(second.cacheHit, true);
    assert.equal(calls.length, 1);
    const index = readCacheIndex(env).index;
    assert.deepEqual(index.entries[0].files.map((file) => file.path), ["ioc/family/F4.ioc"]);
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
});

test("寄存器工程引擎 ensureCmsisTemplate：先按族下载设备事实，再进入原有 CMSIS 下载清单", async () => {
  const cache = tmp("cmsis-prefetch");
  try {
    const env = envFor(cache);
    const calls = [];
    const fake = async (url) => {
      calls.push(String(url));
      if (String(url).endsWith("device/f4/chips.json")) return new Response(localAsset("device/f4/chips.json"), { status: 200 });
      return new Response("not a cmsis file", { status: 404 });
    };
    // CMSIS 下载用假 404 即可；这里只验证事实先按需取到了、不会去取 F1。
    const result = await ensureCmsisTemplate({ mcu: "STM32F407VGT6", env, fetchImpl: fake });
    assert.equal(result.ok, false);
    assert.ok(calls[0].includes("/device/f4/chips.json"));
    assert.equal(calls.some((url) => url.endsWith("/device/f1/chips.json")), false);
    assert.equal(loadFamilyDeviceFacts("STM32F4", env).ok, true);
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
});

test("withToolEvents 在真正执行工具前预取并按原样返回工具结果", async () => {
  const cache = tmp("wrapper");
  const saved = { assets: process.env.DSH_STM32_ASSETS, cache: process.env.DSH_STM32_CACHE, fetch: globalThis.fetch };
  try {
    process.env.DSH_STM32_ASSETS = "";
    process.env.DSH_STM32_CACHE = cache;
    const calls = [];
    globalThis.fetch = fakeFetch({ "device/f4/chips.json": localAsset("device/f4/chips.json") }, calls);
    let inside = null;
    const def = withToolEvents({
      name: "stm32_board_info",
      execute: async () => {
        inside = dataAssetsState(process.env).files.find((f) => f.path === "device/f4/chips.json");
        return { ok: true, summary: "probe done" };
      },
    });
    const value = await def.execute({ mcu: "STM32F407VGT6" }, { signal: new AbortController().signal });
    assert.deepEqual(value, { ok: true, summary: "probe done" });
    assert.equal(calls.length, 1);
    assert.equal(inside.valid, true, "原工具 execute 开始时资产已落盘");
  } finally {
    globalThis.fetch = saved.fetch;
    if (saved.assets === undefined) delete process.env.DSH_STM32_ASSETS; else process.env.DSH_STM32_ASSETS = saved.assets;
    if (saved.cache === undefined) delete process.env.DSH_STM32_CACHE; else process.env.DSH_STM32_CACHE = saved.cache;
    rmSync(cache, { recursive: true, force: true });
  }
});
