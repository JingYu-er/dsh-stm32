// assets 引擎旧夹具兼容 + stm32_assets 按需下载诊断工具单元测试（全部离线，不联网）。
//
// 2026-11 起资源随插件包发布（assets/ 是 flat 布局：manifest.json 与 device/、ioc/ 同层），
// 下载器已经删除。这里覆盖四件事：flat/历史布局的发现、manifest 校验、逐文件完整性检查、
// 以及"内置根绝不被 prune 删除"这条安全边界。
//
// 运行：node --test test/assets-units.test.mjs（需先 npm run build）

import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";

import {
  assetsRootInfo,
  bundledAssetsRoot,
  ensureAssets,
  listInstalledVersions,
  parseManifest,
  profileFiles,
  pruneOldVersions,
  readLocalManifest,
  resolveAssetFile,
  sha256Hex,
  verifyInstalled,
} from "../lib/engine/assets.js";
import { ASSETS_TOOL, outputSchema, registerAssets } from "../lib/tools/assets.js";
import { dataAssetCacheRoot, readDataAssetCatalog } from "../lib/engine/data-assets.js";

/* ------------------------------ 宿主契约守卫 ------------------------------ */

function checkSchema(schema, value, path = "value", problems = []) {
  if (schema === undefined) return problems;
  if (value === undefined) {
    problems.push(path + " 是 undefined（宿主 required 会失败）");
    return problems;
  }
  if (value === null) {
    problems.push(path + " 是 null（宿主不接受 null）");
    return problems;
  }
  const type = schema.type;
  if (type === "object") {
    if (typeof value !== "object" || Array.isArray(value)) {
      problems.push(path + " 应为 object（实际 " + typeof value + "）");
      return problems;
    }
    const props = schema.properties ?? {};
    for (const key of schema.required ?? []) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) problems.push(path + "." + key + " 缺失（schema required）");
    }
    for (const [key, item] of Object.entries(value)) {
      if (!Object.prototype.hasOwnProperty.call(props, key)) {
        problems.push(path + "." + key + " 未在 schema 里声明（additionalProperties:false 会拒收）");
        continue;
      }
      checkSchema(props[key], item, path + "." + key, problems);
    }
    return problems;
  }
  if (type === "array") {
    if (!Array.isArray(value)) {
      problems.push(path + " 应为 array（实际 " + typeof value + "）");
      return problems;
    }
    value.forEach((item, index) => checkSchema(schema.items, item, path + "[" + String(index) + "]", problems));
    return problems;
  }
  if (type === "string" && typeof value !== "string") problems.push(path + " 应为 string（实际 " + typeof value + "）");
  if (type === "number" && (typeof value !== "number" || Number.isNaN(value))) problems.push(path + " 应为 number（实际 " + typeof value + "）");
  if (type === "boolean" && typeof value !== "boolean") problems.push(path + " 应为 boolean（实际 " + typeof value + "）");
  return problems;
}

function reportProblems(label, schema, value) {
  const problems = checkSchema(schema, value);
  if (problems.length > 0) assert.fail(label + " 的输出不符合宿主契约：\n  - " + problems.join("\n  - "));
}

/* ------------------------------ 夹具 ------------------------------ */

const CORE_GLOBS = ["device/**", "ioc/**"];
const FULL_GLOBS = [...CORE_GLOBS];
const CORPUS = [
  { path: "device/f1/chips.json", body: '{"chips":[{"cpn":"STM32F103C8T6","flashBytes":65536,"ramBytes":20480}]}\n' },
  { path: "device/f1/svd/103.json", body: '{"peripherals":[]}\n' },
  { path: "ioc/minimal/STM32F103C8Tx.ioc", body: "Mcu.CPN=STM32F103C8T6\n" },
];

function makeManifest({ version = "2026.11.09-1", files = CORPUS } = {}) {
  const entries = files.map((file) => ({
    path: file.path,
    bytes: Buffer.byteLength(file.body),
    sha256: sha256Hex(Buffer.from(file.body)),
    source: "test",
    profile: "core",
  }));
  return { name: "dsh-stm32-assets", version, schema: 2, profiles: { core: CORE_GLOBS, full: FULL_GLOBS }, files: entries, skipped: [] };
}

/** 在 dir 里写一份 flat 资源（manifest.json 与 device/… 同层）。 */
function writeFlat(dir, { version = "2026.11.09-1", files = CORPUS, skip = [] } = {}) {
  const manifest = makeManifest({ version, files });
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "manifest.json"), JSON.stringify(manifest, null, 2) + "\n");
  for (const file of files) {
    if (skip.includes(file.path)) continue;
    const target = join(dir, ...file.path.split("/"));
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.body);
  }
  return manifest;
}

/** 老布局：<root>/<version>/manifest.json + install.json。 */
function writeVersioned(root, version) {
  const dir = join(root, version);
  writeFlat(dir, { version });
  writeFileSync(
    join(dir, "install.json"),
    JSON.stringify({ version, profiles: ["core", "full"], installedAt: "2026-11-01T00:00:00.000Z" }, null, 2) + "\n",
  );
  return dir;
}

function tempRoot() {
  return mkdtempSync(join(tmpdir(), "dsh-assets-"));
}

function envFor(root) {
  return { DSH_STM32_ASSETS: root };
}

/* ------------------------------ 工具宿主 ------------------------------ */

function toolFor(env) {
  const defs = new Map();
  const ctx = {
    tools: {
      register(definition) {
        defs.set(definition.name, definition);
        return () => undefined;
      },
    },
  };
  registerAssets(ctx, { env });
  const definition = defs.get(ASSETS_TOOL);
  assert.ok(definition, "stm32_assets 应已注册");
  return definition;
}

async function runTool(env, args) {
  const definition = toolFor(env);
  const value = await definition.execute(args, { signal: new AbortController().signal });
  reportProblems("stm32_assets(" + String(args.action ?? "list") + ")", outputSchema, value);
  return value;
}

const BUNDLED_ENV = { DSH_STM32_ASSETS: "" };

/* ------------------------------ 用例 ------------------------------ */

test("assetsRootInfo：默认指向插件内置 assets/，DSH_STM32_ASSETS 仍可覆盖", () => {
  const bundled = assetsRootInfo(BUNDLED_ENV);
  assert.equal(bundled.root, bundledAssetsRoot());
  assert.match(bundled.origin, /插件内置/u);
  assert.ok(existsSync(join(bundled.root, "manifest.json")), "内置 assets/ 必须有 manifest.json");

  const override = assetsRootInfo({ DSH_STM32_ASSETS: "D:/tmp/some-assets" });
  assert.match(override.origin, /DSH_STM32_ASSETS/u);
  assert.match(override.root, /some-assets/u);
});

test("真实内置 manifest：v2、21 族事实都在，且不预置 F1 原始固件资产", () => {
  const root = bundledAssetsRoot();
  const parsed = parseManifest(readFileSync(join(root, "manifest.json"), "utf8"));
  assert.equal(parsed.error, "");
  const manifest = parsed.manifest;
  assert.ok(manifest);
  assert.equal(manifest.schema, 2);
  assert.equal(manifest.files.length, 61, "内置只保留 27 个 device 事实 + 34 个 ioc 模板");
  const core = profileFiles(manifest, "core");
  const full = profileFiles(manifest, "full");
  assert.equal(core.length, 61, "core 应含 61 个文件（device 27 + ioc 34）");
  assert.equal(full.length, 61, "full 保留为兼容别名，不再包含额外固件文件");
  assert.deepEqual(manifest.profileCounts, { core: 61, full: 61 });
  assert.equal(manifest.counts.ld, undefined);
  assert.equal(manifest.counts.startup, undefined);
  assert.equal(manifest.counts.headers, undefined);
  assert.equal(manifest.startup, undefined);
  assert.equal(manifest.headers, undefined);
  assert.ok(core.some((file) => file.path === "device/f1/chips.json"));
  assert.ok(manifest.files.every((file) => file.profile === "core"));
  for (const legacy of ["headers/", "startup/", "ld/"]) {
    assert.ok(!manifest.files.some((file) => file.path.startsWith(legacy)), legacy + " 不应再预置");
    assert.ok(!existsSync(join(root, legacy)), legacy + " 目录不应随包存在");
  }
  const missing = manifest.files.filter((file) => !existsSync(join(root, ...file.path.split("/"))));
  assert.deepEqual(missing.map((file) => file.path), [], "manifest 里每个文件都应真的在 assets/ 里");
});

test("flat 根：listInstalledVersions 认作 bundled 当前版本，versionDir 就是根", () => {
  const root = tempRoot();
  try {
    const manifest = writeFlat(root);
    const versions = listInstalledVersions(envFor(root));
    assert.equal(versions.length, 1);
    assert.equal(versions[0].version, manifest.version);
    assert.equal(versions[0].bundled, true);
    assert.equal(versions[0].current, true);
    assert.deepEqual(versions[0].profiles, ["core", "full"]);
    const state = readLocalManifest(envFor(root));
    assert.equal(state.bundled, true);
    assert.equal(state.versionDir, root);
    assert.equal(state.error, "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("老布局仍可读：只有 <version>/install.json 时也能发现与读取", () => {
  const root = tempRoot();
  try {
    const dir = writeVersioned(root, "2026.10.01-1");
    const versions = listInstalledVersions(envFor(root));
    assert.equal(versions.length, 1);
    assert.equal(versions[0].bundled, false);
    assert.equal(versions[0].current, true);
    const state = readLocalManifest(envFor(root), "2026.10.01-1");
    assert.equal(state.versionDir, dir);
    assert.equal(state.bundled, false);
    assert.equal(state.error, "");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("flat 与历史版本并存：flat 优先且只有它 current", () => {
  const root = tempRoot();
  try {
    writeVersioned(root, "2026.10.01-1");
    const flat = writeFlat(root, { version: "2026.11.09-1" });
    const versions = listInstalledVersions(envFor(root));
    assert.equal(versions.length, 2);
    assert.equal(versions[0].version, flat.version);
    assert.equal(versions[0].bundled, true);
    assert.equal(versions[0].current, true);
    assert.equal(versions[1].current, false);
    assert.equal(readLocalManifest(envFor(root)).versionDir, root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("ensureAssets：内置真实资源 ok/cache/bundled；缺 chips.json 时 missing 并指向重装插件", async () => {
  const bundled = await ensureAssets({ env: BUNDLED_ENV });
  assert.equal(bundled.ok, true, bundled.message);
  assert.equal(bundled.status, "cache");
  assert.equal(bundled.source, "bundled");
  assert.ok(bundled.filePath.endsWith(join("device", "f1", "chips.json")));
  assert.match(bundled.message, /插件内置资源/u);

  const root = tempRoot();
  try {
    writeFlat(root, { skip: ["device/f1/chips.json"] });
    const missing = await ensureAssets({ env: envFor(root) });
    assert.equal(missing.ok, false);
    assert.equal(missing.status, "missing");
    assert.match(missing.message, /插件安装不完整/u);
    assert.match(missing.message, /重装插件/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("resolveAssetFile：core / full 能取内置事实与模板，清单外路径被拒，缺文件点名", () => {
  const root = tempRoot();
  try {
    writeFlat(root);
    const env = envFor(root);
    const chips = resolveAssetFile("core", "device/f1/chips.json", env);
    assert.equal(chips.ok, true, chips.error);
    assert.ok(chips.path.endsWith(join("device", "f1", "chips.json")));

    const ioc = resolveAssetFile("full", "ioc/minimal/STM32F103C8Tx.ioc", env);
    assert.equal(ioc.ok, true, ioc.error);
    for (const legacy of ["headers/f1/stm32f1xx.h", "startup/f1/startup_stm32f103xb.s", "ld/f1/STM32F103C8Tx_FLASH.ld"]) {
      const excluded = resolveAssetFile("full", legacy, env);
      assert.equal(excluded.ok, false, legacy + " 不应在内置清单中");
      assert.match(excluded.error, /资源清单里没有这个文件/u);
    }

    rmSync(join(root, "device", "f1", "svd", "103.json"), { force: true });
    const gone = resolveAssetFile("core", "device/f1/svd/103.json", env);
    assert.equal(gone.ok, false);
    assert.match(gone.error, /本地缺这个文件/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("verifyInstalled：逐文件 sha256 对上才 ok；改一个字节变成 changed 并点名", () => {
  const root = tempRoot();
  try {
    writeFlat(root);
    const env = envFor(root);
    const good = verifyInstalled({ profile: "full", env });
    assert.equal(good.ok, true, good.message);
    assert.equal(good.fileCount, CORPUS.length);
    assert.ok(good.files.every((file) => file.status === "ok"));

    writeFileSync(join(root, "device/f1/chips.json"), '{"chips":["tampered"]}\n');
    const bad = verifyInstalled({ profile: "core", env });
    assert.equal(bad.ok, false);
    const hit = bad.files.find((file) => file.path === "device/f1/chips.json");
    assert.equal(hit.status, "changed");
    assert.match(bad.message, /重装插件/u);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("prune：内置根绝不删除；历史版本按 keep 清理，.tmp- 残留一起清", () => {
  const bundled = pruneOldVersions(BUNDLED_ENV, 2);
  assert.deepEqual(bundled.removed, []);
  assert.match(bundled.message, /不会被删除/u);
  assert.ok(existsSync(join(bundledAssetsRoot(), "manifest.json")));

  const root = tempRoot();
  try {
    writeVersioned(root, "2026.09.01-1");
    const second = writeVersioned(root, "2026.10.01-1");
    const third = writeVersioned(root, "2026.11.09-1");
    const tmp = join(root, "2026.11.09-1.tmp-abc");
    mkdirSync(tmp, { recursive: true });
    const result = pruneOldVersions(envFor(root), 2);
    assert.deepEqual(result.removed, ["2026.09.01-1"]);
    assert.ok(!existsSync(join(root, "2026.09.01-1")));
    assert.ok(existsSync(second));
    assert.ok(existsSync(third));
    assert.ok(!existsSync(tmp), ".tmp- 残留应被清掉");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("parseManifest：重复 path 与绝对路径都拒绝", () => {
  const manifest = makeManifest();
  const duplicate = { ...manifest, files: [...manifest.files, manifest.files[0]] };
  assert.match(parseManifest(JSON.stringify(duplicate)).error, /重复/u);
  const absolute = {
    ...manifest,
    files: [{ path: "D:/evil.txt", bytes: 1, sha256: "0".repeat(64), source: "x", profile: "core" }],
  };
  assert.match(parseManifest(JSON.stringify(absolute)).error, /不合法/u);
});

const LAZY_ENV = (cache) => ({ DSH_STM32_ASSETS: "", DSH_STM32_CACHE: cache });

test("工具 list：按需目录列全 61 项，空缓存是未下载而不是缺安装", async () => {
  const cache = tempRoot();
  try {
    const catalog = readDataAssetCatalog();
    const value = await runTool(LAZY_ENV(cache), { action: "list" });
    assert.equal(value.ok, true, value.message);
    assert.equal(value.source, "on-demand cache");
    assert.match(value.origin, /按需下载/u);
    assert.equal(value.version, catalog.version);
    assert.equal(value.fileCount, catalog.files.length);
    assert.equal(value.fileCount, 61);
    assert.equal(value.files.length, value.fileCount);
    assert.ok(value.files.every((file) => file.status === "not-cached"));
    assert.equal(value.root, dataAssetCacheRoot(LAZY_ENV(cache)));
    assert.match(value.message, /未下载的文件.*首次使用.*自动获取/u);
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
});

test("工具 verify/refresh：缺失不算损坏；错哈希点名为 broken 且不阻断 list", async () => {
  const cache = tempRoot();
  try {
    const env = LAZY_ENV(cache);
    const verified = await runTool(env, { action: "verify" });
    assert.equal(verified.ok, true, "尚未下载任何文件时 verify 不该判损坏");
    assert.equal(verified.fileCount, 61);
    assert.ok(verified.files.every((file) => file.status === "not-cached"));
    const refreshed = await runTool(env, { action: "refresh" });
    assert.equal(refreshed.ok, true, refreshed.message);
    assert.match(refreshed.message, /只做校验/u);

    const target = join(dataAssetCacheRoot(env), "device", "f1", "chips.json");
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, "tampered\n");
    const bad = await runTool(env, { action: "verify" });
    assert.equal(bad.ok, false);
    const item = bad.files.find((file) => file.path === "device/f1/chips.json");
    assert.equal(item.status, "broken");
    assert.match(item.detail, /下次用到时.*重新/u);
    assert.match(bad.message, /损坏 1 个/u);
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
});

test("工具 prune：只清按需缓存下的旧版本，不碰随包 manifest 与旧夹具引擎", async () => {
  const cache = tempRoot();
  try {
    const env = LAZY_ENV(cache);
    const current = dataAssetCacheRoot(env);
    const old = join(dirname(current), "2020.01.01-old");
    mkdirSync(old, { recursive: true });
    writeFileSync(join(old, "junk.bin"), "old");
    mkdirSync(current, { recursive: true });
    writeFileSync(join(current, "keep.bin"), "current");
    const pruned = await runTool(env, { action: "prune" });
    assert.equal(pruned.ok, true, pruned.message);
    assert.match(pruned.message, /2020\.01\.01-old/u);
    assert.ok(!existsSync(old));
    assert.ok(existsSync(current));
    assert.ok(existsSync(join(bundledAssetsRoot(), "manifest.json")));
    const invalid = await runTool(env, { action: "prune", keep: 0 });
    assert.equal(invalid.ok, false);
  } finally {
    rmSync(cache, { recursive: true, force: true });
  }
});
