/**
 * 运行期从上游公开数据现算插件需要的事实与模板，并写入本机缓存。
 *
 * 插件仓库不维护 chips.json、SVD 精简表或逐族 .ioc 模板：
 *   · 芯片事实 = ST 官方 STM32_open_pin_data 的 MCU XML + 官方 cmsis-device-<族> 文件清单；
 *   · F1 逐档 RAM = 官方 cmsis-device-f1 的链接脚本；
 *   · F1 SVD = cmsis-svd-data 上游的 ST 原始 SVD，在本机解析为运行时 JSON；
 *   · .ioc 族模板 = 用本机安装的 STM32CubeMX 对实际请求芯片现场生成。
 *
 * 联网结果落在 <DSH_STM32_CACHE>/upstream/。默认 24 小时自动刷新；抓取失败可继续用旧缓存。
 * DSH_STM32_OFFLINE=1 / download=false 只读缓存。DSH_STM32_ASSETS 非空仅保留为离线测试夹具入口。
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { familyIdOfPart, familyProfileOf, isKnownFamily } from "../data/family.js";
import { cacheRootInfo, readCacheIndex, removeCacheEntry, sha256OfFile, upsertCacheEntry, type CacheEntry, type CacheFile } from "./cache.js";
import { deriveFamilyChips, type DerivedChipFacts, type SkippedChip, type UpstreamMcuXml } from "./derive-device-facts.js";

export const OPEN_PIN_DATA_REPO = "STMicroelectronics/STM32_open_pin_data";
export const OPEN_PIN_DATA_REF = "master";
export const SVD_UPSTREAM_REPO = "cmsis-svd/cmsis-svd-data";
export const SVD_UPSTREAM_REF = "master";
export const UPSTREAM_TTL_MS = 24 * 60 * 60 * 1000;

export interface DataAssetFileView {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly source: string;
  readonly generatedAt: string;
  readonly fresh: boolean;
}

export interface DataAssetRequest {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  download?: boolean;
  refresh?: boolean;
  timeoutMs?: number;
  onProgress?: (text: string) => void;
  mcu?: string;
  cubeMxRoots?: readonly string[];
}

export interface DataAssetResult {
  ok: boolean;
  path: string;
  cacheHit: boolean;
  bytes: number;
  url: string;
  error: string;
  attempts: string[];
  message: string;
  sources?: string[];
  skipped?: readonly SkippedChip[];
}

/** 显式 DSH_STM32_ASSETS 只用于离线夹具；生产默认走现场派生与 upstream 缓存。 */
export function usesLegacyAssetOverride(env: NodeJS.ProcessEnv = process.env): boolean {
  const raw = Object.prototype.hasOwnProperty.call(env, "DSH_STM32_ASSETS") ? env.DSH_STM32_ASSETS : process.env.DSH_STM32_ASSETS;
  return (raw ?? "").trim() !== "";
}

/** 现场派生结果的缓存根：<DSH_STM32_CACHE>/upstream/。 */
export function dataAssetCacheRoot(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(cacheRootInfo(env).root, "upstream");
}

export function dataAssetCachePath(rel: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(dataAssetCacheRoot(env), ...rel.replaceAll("\\", "/").split("/"));
}

/** 族 id / 族段 / CPN → device/<line>/chips.json。 */
export function deviceFactsRel(familyOrPart: string): string | null {
  const text = familyOrPart.trim();
  if (text === "") return null;
  const fromPart = familyIdOfPart(text);
  const profile = familyProfileOf(fromPart === "" ? text : fromPart);
  if (!isKnownFamily(profile)) return null;
  const rel = "device/" + profile.line.toLowerCase() + "/chips.json";
  return rel;
}

export function svdRelForLine(line: string): string | null {
  const wanted = line.trim();
  return /^(?:100|101|102|103|105|107)$/u.test(wanted) ? "device/f1/svd/" + wanted + ".json" : null;
}

function offline(env: NodeJS.ProcessEnv): boolean {
  return (env.DSH_STM32_OFFLINE ?? "").trim() === "1";
}

function entryId(rel: string): string {
  return "upstream:" + rel.replaceAll("\\", "/");
}

function cachedEntry(rel: string, env: NodeJS.ProcessEnv): CacheEntry | null {
  return readCacheIndex(env).index.entries.find((entry) => entry.kind === "data" && entry.id === entryId(rel)) ?? null;
}

function freshOf(entry: CacheEntry | null): boolean {
  if (entry === null) return false;
  const at = Date.parse(entry.createdAt);
  return Number.isFinite(at) && Date.now() - at <= UPSTREAM_TTL_MS;
}

function validFactsFile(file: string): boolean {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { chips?: unknown };
    return Array.isArray(parsed.chips) && parsed.chips.length > 0;
  } catch {
    return false;
  }
}

function validSvdFile(file: string, line: string): boolean {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { line?: unknown; peripherals?: unknown };
    return String(parsed.line) === line && Array.isArray(parsed.peripherals) && parsed.peripherals.length > 0;
  } catch {
    return false;
  }
}

function validIocFile(file: string): boolean {
  try {
    const text = fs.readFileSync(file, "utf8");
    return /^Mcu\.CPN=/mu.test(text) && /^ProjectManager\.DeviceId=/mu.test(text) && /^Mcu\.Name=/mu.test(text);
  } catch {
    return false;
  }
}

export function dataAssetMeta(rel: string, env: NodeJS.ProcessEnv = process.env): DataAssetFileView | undefined {
  const normalized = rel.replaceAll("\\", "/");
  const entry = cachedEntry(normalized, env);
  if (entry === null) return undefined;
  const first = entry.files.find((file) => file.path === normalized) ?? entry.files[0];
  if (first === undefined) return undefined;
  const abs = dataAssetCachePath(normalized, env);
  let present = false;
  try { present = fs.statSync(abs).isFile(); } catch { present = false; }
  return {
    path: normalized,
    bytes: first.bytes,
    sha256: present ? sha256OfFile(abs) : (first.sha256 ?? ""),
    source: entry.sources.join(" , "),
    generatedAt: entry.createdAt,
    fresh: freshOf(entry),
  };
}

function writeTextAtomic(file: string, text: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + "." + crypto.randomUUID().slice(0, 8) + ".tmp";
  fs.writeFileSync(tmp, text, "utf8");
  try {
    fs.renameSync(tmp, file);
  } catch (error) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* 临时文件清理失败不遮住原错误 */ }
    throw error;
  }
}

function recordDerived(rel: string, file: string, sources: readonly string[], env: NodeJS.ProcessEnv, label: string, family: string, license: string): CacheEntry {
  const bytes = fs.statSync(file).size;
  const sha256 = sha256OfFile(file);
  const files: CacheFile[] = [{ path: rel, bytes, sha256, url: sources[0] ?? "" }];
  const entry: CacheEntry = {
    id: entryId(rel),
    kind: "data",
    family,
    label,
    root: dataAssetCacheRoot(env),
    createdAt: new Date().toISOString(),
    totalBytes: bytes,
    files,
    sources: [...new Set(sources.filter((item) => item !== ""))],
    license,
  };
  upsertCacheEntry(entry, env);
  return entry;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

interface HttpRequest {
  readonly fetchImpl?: typeof fetch;
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

async function httpText(url: string, request: HttpRequest): Promise<string> {
  const impl = request.fetchImpl ?? globalThis.fetch;
  const timeout = AbortSignal.timeout(request.timeoutMs ?? 30_000);
  const signal = request.signal === undefined ? timeout : AbortSignal.any([request.signal, timeout]);
  let response: Response;
  try {
    response = await impl(url, { signal, headers: { "User-Agent": "dsh-stm32", Accept: "*/*" } });
  } catch (error) {
    throw new Error("请求失败 " + url + "：" + errorText(error));
  }
  if (!response.ok) throw new Error("HTTP " + String(response.status) + " " + url);
  return response.text();
}

async function httpJson<T>(url: string, request: HttpRequest): Promise<T> {
  const text = await httpText(url, request);
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error("响应不是 JSON：" + url);
  }
}

function encodedPath(rel: string): string {
  return rel.replaceAll("\\", "/").split("/").map(encodeURIComponent).join("/");
}

function rawUrls(repo: string, ref: string, rel: string): string[] {
  const encoded = encodedPath(rel);
  const raw = "https://raw.githubusercontent.com/" + repo + "/" + ref + "/" + encoded;
  return [
    "https://cdn.jsdelivr.net/gh/" + repo + "@" + ref + "/" + encoded,
    "https://fastly.jsdelivr.net/gh/" + repo + "@" + ref + "/" + encoded,
    raw,
  ];
}

async function firstText(urls: readonly string[], request: HttpRequest, validate?: (text: string) => boolean): Promise<{ text: string; url: string }> {
  const errors: string[] = [];
  for (const url of urls) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const text = await httpText(url, { ...request, timeoutMs: request.timeoutMs ?? (url.includes("raw.githubusercontent.com") ? 12_000 : 25_000) });
        if (validate !== undefined && !validate(text)) throw new Error("内容格式不符合预期：" + url);
        return { text, url };
      } catch (error) {
        const message = errorText(error);
        const permanent = /HTTP 404 |HTTP 410 |内容格式不符合预期/u.test(message);
        if (attempt === 2 || permanent) {
          errors.push(message);
          break;
        }
        // jsDelivr 对并发突发会返回 403；退避后重试同一文件，仍失败再换下一个源。
        await new Promise((resolve) => setTimeout(resolve, 500 * (attempt + 1) * (attempt + 1)));
      }
    }
  }
  throw new Error(errors.join("；"));
}

async function mapLimit<T, R>(items: readonly T[], limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const output = new Array<R>(items.length);
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next;
      next += 1;
      if (index >= items.length) return;
      output[index] = await run(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, () => worker()));
  return output;
}

interface GitHubTree { sha?: string; truncated?: boolean; tree?: Array<{ path?: string; type?: string; size?: number }> }

async function githubTree(repo: string, ref: string, request: HttpRequest): Promise<{ sha: string; files: string[] }> {
  const url = "https://api.github.com/repos/" + repo + "/git/trees/" + encodeURIComponent(ref) + "?recursive=1";
  const body = await httpJson<GitHubTree>(url, request);
  if (body.truncated === true) throw new Error("GitHub 文件树被截断：" + repo);
  const files = (body.tree ?? []).filter((item) => item.type === "blob" && typeof item.path === "string").map((item) => item.path as string);
  if (files.length === 0) throw new Error("GitHub 没有返回文件清单：" + repo);
  return { sha: body.sha ?? ref, files };
}

interface CmsisListing { repo: string; ref: string; files: string[]; sources: string[] }

async function cmsisListing(family: string, request: HttpRequest): Promise<CmsisListing> {
  const repo = "STMicroelectronics/cmsis-device-" + family.toLowerCase().replace("+", "");
  const flatUrl = "https://data.jsdelivr.com/v1/package/gh/" + repo + "@master/flat";
  try {
    const data = await httpJson<{ files?: Array<{ name?: string }> }>(flatUrl, request);
    const files = (data.files ?? []).map((entry) => (entry.name ?? "").replace(/^\/+/u, "")).filter((name) => name !== "");
    if (files.length > 0) return { repo, ref: "master", files, sources: ["https://github.com/" + repo, flatUrl] };
  } catch {
    // jsDelivr 对个别仓返回限流/非 JSON；改用 GitHub API 读取默认分支。
  }
  const meta = await httpJson<{ default_branch?: string }>("https://api.github.com/repos/" + repo, request);
  const ref = meta.default_branch ?? "master";
  const tree = await githubTree(repo, ref, request);
  return { repo, ref, files: tree.files, sources: ["https://github.com/" + repo + "/tree/" + ref, "https://api.github.com/repos/" + repo] };
}

const GENERATED_LICENSE = "派生结果由本机运行时生成；上游事实与模板分别受 ST 官方仓库及上游开源许可约束。";

export async function deliverDerived(
  prepared: { rel: string; file: string; text: string; sources: string[]; label: string; family: string; valid: boolean },
  request: DataAssetRequest,
): Promise<DataAssetResult> {
  const env = request.env ?? process.env;
  if (!prepared.valid) {
    return { ok: false, path: prepared.file, cacheHit: false, bytes: 0, url: "", error: "derive-failed", attempts: [], message: prepared.label + " 的上游数据解析后没有可用条目。" };
  }
  writeTextAtomic(prepared.file, prepared.text);
  const entry = recordDerived(prepared.rel, prepared.file, prepared.sources, env, prepared.label, prepared.family, GENERATED_LICENSE);
  return {
    ok: true, path: prepared.file, cacheHit: false, bytes: entry.totalBytes, url: prepared.sources[0] ?? "", error: "", attempts: [],
    message: "已从上游现场生成 " + prepared.rel + "（" + entry.totalBytes + " 字节，来源：" + prepared.sources.slice(0, 2).join("、") + "）。",
    sources: prepared.sources,
  };
}

function cacheOutcome(
  rel: string, file: string, env: NodeJS.ProcessEnv, valid: boolean,
  messages: { fresh: string; stale: string; noCache: string },
): DataAssetResult | null {
  const entry = cachedEntry(rel, env);
  const canUse = valid || validFactsFile(file) || validSvdFile(file, path.basename(file, ".json")) || validIocFile(file);
  void valid;
  if (!canUse) return null;
  const fresh = freshOf(entry);
  const stat = fs.statSync(file);
  const url = entry?.files[0]?.url ?? entry?.sources[0] ?? "";
  if (fresh && (env.DSH_STM32_REFRESH ?? "") !== "1") {
    return { ok: true, path: file, cacheHit: true, bytes: stat.size, url, error: "", attempts: [], message: messages.fresh, sources: entry?.sources };
  }
  return { ok: true, path: file, cacheHit: true, bytes: stat.size, url, error: "stale", attempts: [], message: messages.stale, sources: entry?.sources };
}

/** 从 ST 官方开放引脚数据与官方 CMSIS 仓现算一个族的芯片事实。 */
export async function ensureDeviceFactsFor(familyOrPart: string, request: DataAssetRequest = {}): Promise<DataAssetResult> {
  const env = request.env ?? process.env;
  const rel = deviceFactsRel(familyOrPart);
  if (rel === null) {
    return { ok: false, path: "", cacheHit: false, bytes: 0, url: "", error: "unknown-family", attempts: [], message: "认不出要准备哪个系列的设备事实：" + familyOrPart };
  }
  if (usesLegacyAssetOverride(env)) {
    const legacyPath = path.join(path.dirname(fs.realpathSync(dataAssetCacheRoot(env))), "..", "unused");
    return { ok: true, path: legacyPath, cacheHit: true, bytes: 0, url: "", error: "", attempts: [], message: "使用 DSH_STM32_ASSETS 离线夹具，不联网。" };
  }
  const file = dataAssetCachePath(rel, env);
  const cached = cachedEntry(rel, env);
  const valid = validFactsFile(file);
  const fresh = freshOf(cached);
  if (valid && fresh && request.refresh !== true && (env.DSH_STM32_REFRESH ?? "") !== "1") {
    return cacheOutcome(rel, file, env, valid, { fresh: "设备事实已在缓存，24 小时内已生成，直接复用：" + file, stale: "", noCache: "" }) as DataAssetResult;
  }
  if (request.download === false || offline(env)) {
    const hit = cacheOutcome(rel, file, env, valid, { fresh: "", stale: "", noCache: "" });
    if (hit !== null) return { ...hit, message: "禁止联网，继续使用已有的上游派生缓存：" + file };
    return { ok: false, path: file, cacheHit: false, bytes: 0, url: "", error: "offline", attempts: [], message: "本机还没有 " + familyOrPart + " 的派生设备事实，且当前禁止联网；联网后首次使用会自动从 ST 官方开放引脚数据生成。" };
  }
  const family = (familyProfileOf(familyIdOfPart(familyOrPart) === "" ? familyOrPart : familyIdOfPart(familyOrPart)).line).toUpperCase();
  const sources: string[] = [];
  request.onProgress?.("首次使用 " + family + "：从 ST 官方开放引脚数据与官方 CMSIS 仓生成芯片事实。");
  try {
    const pinRepo = OPEN_PIN_DATA_REPO;
    const pinTree = await githubTree(pinRepo, OPEN_PIN_DATA_REF, request);
    const prefix = "mcu/STM32" + family.replace("+", "");
    const names = pinTree.files.filter((name) => name.startsWith(prefix) && name.endsWith(".xml")).map((name) => name.slice("mcu/".length));
    if (names.length === 0) throw new Error("官方开放引脚数据里没有 " + family + " 的 MCU XML");
    sources.push("https://github.com/" + pinRepo + "/tree/" + pinTree.sha);
    const mcus: UpstreamMcuXml[] = await mapLimit(names, 2, async (name) => {
      const fetched = await firstText(rawUrls(pinRepo, pinTree.sha, "mcu/" + name), request, (text) => text.includes("<Mcu") && text.includes("</Mcu>"));
      return { name, text: fetched.text };
    });
    const cmsis = await cmsisListing(family, request);
    sources.push(...cmsis.sources.slice(0, 1));
    const f1Linkers = new Map<string, string>();
    if (family === "F1") {
      const linkerNames = cmsis.files.filter((name) => /^Source\/Templates\/gcc\/linker\/STM32F1\d{2}X[0-9A-Z]{1,2}_FLASH\.ld$/iu.test(name)).map((name) => name.split("/").pop() as string);
      if (linkerNames.length === 0) throw new Error("官方 cmsis-device-f1 没有 F1 链接脚本");
      await mapLimit(linkerNames, 2, async (name) => {
        const fetched = await firstText(rawUrls(cmsis.repo, cmsis.ref, "Source/Templates/gcc/linker/" + name), request, (text) => text.includes("MEMORY") && text.includes("RAM"));
        f1Linkers.set(name, fetched.text);
      });
    }
    const derived = deriveFamilyChips({ family, mcus, files: cmsis.files, f1Linkers });
    if (derived.chips.length === 0) throw new Error("上游数据没有派生出任何可用芯片：" + derived.skipped.slice(0, 3).map((item) => item.what + "：" + item.reason).join("；"));
    const mcuFiles = mcus.map((item) => item.name);
    const doc = {
      schema: 2,
      family: "STM32" + family,
      generatedBy: "dsh-stm32 runtime upstream derivation (not maintained in this repository)",
      source: {
        mcu: {
          repo: pinRepo, ref: pinTree.sha, folder: "mcu", files: mcuFiles.length,
          url: "https://github.com/" + pinRepo + "/tree/" + pinTree.sha + "/mcu",
        },
        cmsis: { repo: cmsis.repo, ref: cmsis.ref, url: "https://github.com/" + cmsis.repo + "/tree/" + cmsis.ref },
        f1Linkers: family === "F1" ? [...f1Linkers.keys()] : undefined,
      },
      count: derived.chips.length,
      skipped: derived.skipped,
      chips: derived.chips,
    };
    const result = await deliverDerived({ rel, file, text: JSON.stringify(doc, null, 2) + "\n", sources, label: "按族设备事实 chips.json（运行时派生）", family: "STM32" + family, valid: derived.chips.length > 0 }, request);
    return { ...result, skipped: derived.skipped };
  } catch (error) {
    const hit = cacheOutcome(rel, file, env, valid, { fresh: "", stale: "", noCache: "" });
    if (hit !== null) return { ...hit, ok: true, error: "refresh-failed", message: "上游刷新失败，继续使用已有缓存：" + errorText(error) };
    return { ok: false, path: file, cacheHit: false, bytes: 0, url: "", error: "derive-failed", attempts: [], message: "无法从 ST 官方上游生成 " + family + " 设备事实：" + errorText(error) };
  }
}

/** 从 cmsis-svd-data 的原始 ST SVD 现场解析为运行时精简 JSON。 */
export async function ensureSvdForLine(line: string, request: DataAssetRequest = {}): Promise<DataAssetResult> {
  const env = request.env ?? process.env;
  const rel = svdRelForLine(line);
  if (rel === null) {
    return { ok: false, path: "", cacheHit: false, bytes: 0, url: "", error: "unknown-svd", attempts: [], message: "只支持 F1 的 100 / 101 / 102 / 103 / 105 / 107 产品线 SVD；拿到 " + JSON.stringify(line) };
  }
  if (usesLegacyAssetOverride(env)) return { ok: true, path: "", cacheHit: true, bytes: 0, url: "", error: "", attempts: [], message: "使用 DSH_STM32_ASSETS 离线夹具，不联网。" };
  const wanted = line.trim();
  const file = dataAssetCachePath(rel, env);
  const cached = cachedEntry(rel, env);
  const valid = validSvdFile(file, wanted);
  if (valid && freshOf(cached) && request.refresh !== true && (env.DSH_STM32_REFRESH ?? "") !== "1") {
    return { ok: true, path: file, cacheHit: true, bytes: fs.statSync(file).size, url: cached?.files[0]?.url ?? "", error: "", attempts: [], message: "SVD 精简表已在本机缓存，直接复用：" + file };
  }
  if (request.download === false || offline(env)) {
    if (valid) return { ok: true, path: file, cacheHit: true, bytes: fs.statSync(file).size, url: cached?.files[0]?.url ?? "", error: "", attempts: [], message: "禁止联网，使用已有 SVD 缓存：" + file };
    return { ok: false, path: file, cacheHit: false, bytes: 0, url: "", error: "offline", attempts: [], message: "本机还没有 F1" + wanted + " 的 SVD 精简表，且当前禁止联网。" };
  }
  const fileName = "STM32F" + wanted + "xx.svd";
  const relRaw = "data/STMicro/" + fileName;
  const url = "https://raw.githubusercontent.com/" + SVD_UPSTREAM_REPO + "/" + SVD_UPSTREAM_REF + "/" + relRaw;
  try {
    request.onProgress?.("首次使用 F1" + wanted + "：下载上游 ST 原始 SVD 并在本机解析。");
    const fetched = await firstText(rawUrls(SVD_UPSTREAM_REPO, SVD_UPSTREAM_REF, relRaw), request, (text) => text.includes("<device") && text.includes("<peripherals"));
    const generator = await import(new URL("../../scripts/assets/svd-f1.mjs", import.meta.url).href) as {
      parseSvd(raw: string): unknown;
      sanitizePeripheral(raw: unknown): unknown;
      buildSvdDoc(input: unknown): unknown;
      renderSvdDoc(doc: unknown): string;
      svdNotes(line: string): string[];
    };
    const parsed = generator.parseSvd(fetched.text) as { addressUnitBits?: number; interrupts?: unknown[]; peripherals?: unknown[] };
    const source = { kind: "st-svd", repo: SVD_UPSTREAM_REPO, ref: SVD_UPSTREAM_REF, path: relRaw, url: fetched.url, file: fileName, line: wanted, license: "STMicroelectronics EULA（由 cmsis-svd-data 的 STMicro 数据原样提供）" };
    const doc = generator.buildSvdDoc({
      line: wanted, addressUnitBits: parsed.addressUnitBits, interrupts: parsed.interrupts ?? [],
      peripherals: (parsed.peripherals ?? []).map((item) => generator.sanitizePeripheral(item)),
      source, notes: ["运行时从上游 ST 原始 SVD 现场解析，不在插件仓库维护数据库。", ...generator.svdNotes(wanted).slice(1)],
    });
    const text = generator.renderSvdDoc(doc);
    const result = await deliverDerived({ rel, file, text, sources: [fetched.url, "https://github.com/" + SVD_UPSTREAM_REPO, url], label: "STM32F1 SVD 精简表（运行时派生）", family: "STM32F1", valid: text.includes('"peripherals"') }, request);
    return result;
  } catch (error) {
    if (valid) return { ok: true, path: file, cacheHit: true, bytes: fs.statSync(file).size, url: cached?.files[0]?.url ?? "", error: "refresh-failed", attempts: [], message: "上游刷新失败，继续使用已有 SVD 缓存：" + errorText(error) };
    return { ok: false, path: file, cacheHit: false, bytes: 0, url: "", error: "derive-failed", attempts: [], message: "无法从上游生成 F1" + wanted + " SVD：" + errorText(error) };
  }
}

/** 只准备当前 21 个系列的芯片事实；返回实际处理的族 id。 */
export function familiesInRequest(value: unknown): string[] {
  const found = new Set<string>();
  const addText = (text: string): void => {
    const trimmed = text.trim();
    if (trimmed === "") return;
    const direct = familyIdOfPart(trimmed);
    if (direct !== "") found.add(direct);
    for (const match of trimmed.matchAll(/STM32[A-Z][A-Z0-9]{1,8}/gu)) {
      const id = familyIdOfPart(match[0]);
      if (id !== "") found.add(id);
      if (found.size > 0) break;
    }
    if (found.size === 0) {
      const short = familyProfileOf(trimmed);
      if (isKnownFamily(short)) found.add(short.id);
      const prefix = /^([A-Z]{1,2}[0-9]\+?):/iu.exec(trimmed)?.[1];
      if (prefix !== undefined) {
        const byPrefix = familyProfileOf(prefix);
        if (isKnownFamily(byPrefix)) found.add(byPrefix.id);
      }
    }
  };
  const visit = (item: unknown, depth: number): void => {
    if (depth > 3 || item === null || item === undefined) return;
    if (typeof item === "string") {
      if (item.trim() !== "" && !/[\\/]/u.test(item)) addText(item);
      return;
    }
    if (Array.isArray(item)) {
      for (const child of item.slice(0, 8)) visit(child, depth + 1);
      return;
    }
    if (typeof item === "object") {
      for (const [key, child] of Object.entries(item as Record<string, unknown>)) {
        if (/^(mcu|chip|part|family|target|device|deviceId|cpn|cpu|model)$/iu.test(key)) visit(child, depth + 1);
      }
    }
  };
  visit(value, 0);
  return [...found].sort();
}

function iocFilesInProject(projectDir: string): string[] {
  try {
    return fs.readdirSync(path.resolve(projectDir), { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".ioc"))
      .map((entry) => path.join(path.resolve(projectDir), entry.name));
  } catch {
    return [];
  }
}

function cpnFromIoc(text: string): string {
  return /^Mcu\.CPN\s*=\s*(.+)$/mu.exec(text)?.[1]?.trim() ?? "";
}

/** 兼容旧名字：把 device/... 路径映射到新的现场派生入口。 */
export async function ensureDataAsset(rel: string, request: DataAssetRequest = {}): Promise<DataAssetResult> {
  const normalized = rel.replaceAll("\\", "/");
  let matched = /^device\/([^/]+)\/chips\.json$/iu.exec(normalized);
  if (matched !== null) return ensureDeviceFactsFor(matched[1] ?? "", request);
  matched = /^device\/f1\/svd\/(\d+)\.json$/iu.exec(normalized);
  if (matched !== null) return ensureSvdForLine(matched[1] ?? "", request);
  matched = /^ioc\/family\/(.+)\.ioc$/iu.exec(normalized);
  if (matched !== null) {
    const { ensureIocFamily } = await import("./ioc-template.js");
    return ensureIocFamily(matched[1] ?? "", request);
  }
  return { ok: false, path: "", cacheHit: false, bytes: 0, url: "", error: "not-derived", attempts: [], message: "这个派生文件不再由外部资产目录提供：" + normalized };
}

/** 通用工具入口预取：只补设备事实；SVD 仅给真正会读它的工具。.ioc 在 HAL 创建前由 CubeMX 现场生成。 */
export async function prefetchDataAssetsForTool(toolName: string, args: unknown, request: DataAssetRequest = {}): Promise<DataAssetResult[]> {
  const env = request.env ?? process.env;
  if (usesLegacyAssetOverride(env)) return [];
  const families = new Set(familiesInRequest(args));
  const lines = new Set<string>();
  const collectLine = (value: string): void => {
    for (const match of value.matchAll(/STM32[A-Z](\d{3})/gu)) if (match[1] !== undefined) lines.add(match[1]);
  };
  if (args !== null && typeof args === "object") {
    const record = args as Record<string, unknown>;
    for (const value of Object.values(record)) if (typeof value === "string") collectLine(value);
    if (typeof record["projectDir"] === "string") {
      for (const ioc of iocFilesInProject(record["projectDir"])) {
        try {
          const cpn = cpnFromIoc(fs.readFileSync(ioc, "utf8"));
          const id = familyIdOfPart(cpn);
          if (id !== "") families.add(id);
          collectLine(cpn);
        } catch { /* 具体权限/路径错误交给原工具报告 */ }
      }
    }
  }
  const results: DataAssetResult[] = [];
  for (const family of [...families].sort()) results.push(await ensureDeviceFactsFor(family, request));
  if (toolName === "stm32_regs_read" || toolName === "stm32_ioc_plan") {
    for (const line of [...lines].sort()) if (svdRelForLine(line) !== null) results.push(await ensureSvdForLine(line, request));
  }
  return results;
}

/** 当前 upstream 缓存状态；文件是否过期由 cache index 的 createdAt 判定。 */
export function dataAssetsState(env: NodeJS.ProcessEnv = process.env): {
  root: string;
  total: number;
  cached: number;
  valid: number;
  files: Array<{ path: string; bytes: number; sha256: string; present: boolean; valid: boolean; source: string; generatedAt: string; fresh: boolean }>;
} {
  const root = dataAssetCacheRoot(env);
  const entries = readCacheIndex(env).index.entries.filter((entry) => entry.kind === "data" && entry.id.startsWith("upstream:"));
  const files = entries.map((entry) => {
    const rel = entry.id.slice("upstream:".length);
    const abs = dataAssetCachePath(rel, env);
    let present = false;
    try {
      const stat = fs.statSync(abs);
      present = stat.isFile();
    } catch { present = false; }
    const expected = entry.files.find((file) => file.path === rel);
    let valid = present && expected !== undefined;
    if (valid && expected !== undefined) {
      try { valid = fs.statSync(abs).size === expected.bytes && sha256OfFile(abs) === expected.sha256; } catch { valid = false; }
    }
    return {
      path: rel,
      bytes: present ? fs.statSync(abs).size : 0,
      sha256: present ? sha256OfFile(abs) : "",
      present, valid, source: entry.sources.join(" , "),
      generatedAt: entry.createdAt, fresh: freshOf(entry),
    };
  }).sort((a, b) => a.path.localeCompare(b.path));
  return { root, total: files.length, cached: files.filter((file) => file.present).length, valid: files.filter((file) => file.valid).length, files };
}

/** 清空运行期派生缓存（不影响 CMSIS 原始模板缓存）。下次使用会重新从上游生成。 */
export function pruneDerivedAssets(env: NodeJS.ProcessEnv = process.env): { removed: number; root: string } {
  const root = dataAssetCacheRoot(env);
  const index = readCacheIndex(env).index;
  const removedEntries = index.entries.filter((entry) => entry.kind === "data" && entry.id.startsWith("upstream:"));
  let removed = 0;
  if (fs.existsSync(root)) {
    let entries: fs.Dirent[] = [];
    try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { entries = []; }
    removed = entries.length;
    fs.rmSync(root, { recursive: true, force: true });
  }
  for (const entry of removedEntries) removeCacheEntry(entry.id, env);
  return { removed, root };
}
