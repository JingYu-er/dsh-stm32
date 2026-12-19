/**
 * 按需下载的派生事实与小模板（chips.json / F1 SVD / .ioc）。
 *
 * npm 包只带 assets/manifest.json 这张很小的目录（path + sha256 + bytes）。真正的数据按文件
 * 首次使用时从插件自己的公开资源仓拉取，落到 DSH_STM32_CACHE/assets/<version>/ 并校验 sha256。
 * 与寄存器路线的 CMSIS 模板缓存分开：这边是插件生成的 JSON / 文本，CMSIS 模板另走
 * ensureCmsisTemplate()。老的 DSH_STM32_ASSETS 非空时仍由同步 loader 直接读取，供开发夹具使用。
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { familyIdOfPart, familyProfileOf, isKnownFamily } from "../data/family.js";
import { cacheRootInfo, readCacheIndex, sha256OfFile, upsertCacheEntry, type CacheEntry, type CacheFile } from "./cache.js";
import { fetchOne, type FetchOptions } from "./fetch.js";

/** 资源仓里的分支只决定默认地址；文件 URL 固定到完整 commit，manifest 版本变了要更新它。 */
export const DATA_ASSET_REF = "16611612bb072f30cefe2baa5f64e81bdbc5f9eb";
export const DATA_ASSET_REPO = "JingYu-er/dsh-stm32-assets";
const REPO_REF = "@" + DATA_ASSET_REF;

export interface DataAssetFile {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
  readonly source?: string;
  readonly profile?: string;
}

export interface DataAssetCatalog {
  readonly version: string;
  readonly files: readonly DataAssetFile[];
}

let catalogCache: DataAssetCatalog | null = null;

function catalogPath(): string {
  // lib/engine/data-assets.js → ../../assets/manifest.json（包根）；跨平台用 path.resolve。
  return fileURLToPath(new URL("../../assets/manifest.json", import.meta.url));
}

/** 随包只读的小目录。读不到/坏掉返回空目录，不把大块事实塞回代码。 */
export function readDataAssetCatalog(): DataAssetCatalog {
  if (catalogCache !== null) return catalogCache;
  try {
    const parsed = JSON.parse(fs.readFileSync(catalogPath(), "utf8")) as { version?: unknown; files?: unknown };
    const files = Array.isArray(parsed.files)
      ? parsed.files.filter((item): item is DataAssetFile =>
        item !== null && typeof item === "object" &&
        typeof (item as DataAssetFile).path === "string" &&
        typeof (item as DataAssetFile).bytes === "number" &&
        typeof (item as DataAssetFile).sha256 === "string")
      : [];
    const version = typeof parsed.version === "string" ? parsed.version : "";
    catalogCache = version === "" || files.length === 0 ? { version, files: [] } : { version, files };
  } catch {
    catalogCache = { version: "", files: [] };
  }
  return catalogCache;
}

export function dataAssetMeta(rel: string): DataAssetFile | undefined {
  const normalized = rel.replaceAll("\\", "/");
  return readDataAssetCatalog().files.find((file) => file.path === normalized);
}

/** 显式 DSH_STM32_ASSETS 走旧的同步只读夹具；生产默认（空）走按需下载缓存。 */
export function usesLegacyAssetOverride(env: NodeJS.ProcessEnv = process.env): boolean {
  // 调用方常传只含 DSH_STM32_CACHE 的对象；没显式写这个键时沿用进程环境里的夹具根。
  // 要强制真实按需路径就显式给 DSH_STM32_ASSETS: ""（测试就是这么做的）。
  const raw = Object.prototype.hasOwnProperty.call(env, "DSH_STM32_ASSETS") ? env.DSH_STM32_ASSETS : process.env.DSH_STM32_ASSETS;
  return (raw ?? "").trim() !== "";
}

/** 数据资产缓存根：<DSH_STM32_CACHE>/assets/<catalog version>/。 */
export function dataAssetCacheRoot(env: NodeJS.ProcessEnv = process.env): string {
  const catalog = readDataAssetCatalog();
  return path.join(cacheRootInfo(env).root, "assets", catalog.version === "" ? "unknown" : catalog.version);
}

export function dataAssetCachePath(rel: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(dataAssetCacheRoot(env), ...rel.replaceAll("\\", "/").split("/"));
}

export function dataAssetEntryId(): string {
  return "assets:" + readDataAssetCatalog().version;
}

/** 文件存在、字节数与目录登记一致，且内容 sha256 对得上。 */
export function isDataAssetCached(rel: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const meta = dataAssetMeta(rel);
  if (meta === undefined) return false;
  const file = dataAssetCachePath(rel, env);
  try {
    if (!fs.statSync(file).isFile() || fs.statSync(file).size !== meta.bytes) return false;
    return sha256OfFile(file) === meta.sha256;
  } catch {
    return false;
  }
}

function encodedPath(rel: string): string {
  return rel.replaceAll("\\", "/").split("/").map(encodeURIComponent).join("/");
}

/** 四个宿主：与 CMSIS 下载源一样保留多条路，任一成功即停；全部固定在不可变 commit 上。 */
export function dataAssetUrls(rel: string): string[] {
  const file = encodedPath(rel);
  const raw = "https://raw.githubusercontent.com/" + DATA_ASSET_REPO + "/" + DATA_ASSET_REF + "/" + file;
  return [
    "https://fastly.jsdelivr.net/gh/" + DATA_ASSET_REPO + REPO_REF + "/" + file,
    "https://cdn.jsdelivr.net/gh/" + DATA_ASSET_REPO + REPO_REF + "/" + file,
    raw,
    "https://ghproxy.net/" + raw,
  ];
}

export interface DataAssetRequest {
  env?: NodeJS.ProcessEnv;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  download?: boolean;
  onProgress?: (text: string) => void;
  timeoutMs?: number;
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
}

function catalogError(): string {
  return "读不到随包的 assets/manifest.json（插件安装不完整，重装插件修复）。";
}

function dataEntry(env: NodeJS.ProcessEnv, files: readonly CacheFile[], createdAt?: string): CacheEntry {
  const root = dataAssetCacheRoot(env);
  const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0);
  return {
    id: dataAssetEntryId(),
    kind: "data",
    family: "multi",
    label: "按需下载的设备事实、SVD 精简表与 .ioc 模板",
    root,
    createdAt: createdAt ?? new Date().toISOString(),
    totalBytes,
    files: [...files].sort((left, right) => left.path.localeCompare(right.path)),
    sources: ["https://github.com/" + DATA_ASSET_REPO + "/tree/" + DATA_ASSET_REF],
    license: "派生设备事实与 .ioc 模板；原始 CMSIS 文件由寄存器路线另行下载，见 THIRD_PARTY_NOTICES。",
  };
}

function recordDataAsset(rel: string, url: string, env: NodeJS.ProcessEnv): CacheEntry | null {
  const meta = dataAssetMeta(rel);
  if (meta === undefined) return null;
  const prior = readCacheIndex(env).index.entries.find((item) => item.kind === "data" && item.id === dataAssetEntryId());
  const files = new Map((prior?.files ?? []).map((file) => [file.path, file]));
  files.set(rel, { path: rel, bytes: meta.bytes, sha256: meta.sha256, url });
  const entry = dataEntry(env, [...files.values()], prior?.createdAt);
  upsertCacheEntry(entry, env);
  return entry;
}

/**
 * 确保一个目录内的派生资产已缓存；只下载这一个文件，不预取整包。
 * 失败不抛，返回 ok:false + 候选源尝试详情；调用方工具照常渲染原因。
 */
export async function ensureDataAsset(rel: string, request: DataAssetRequest = {}): Promise<DataAssetResult> {
  const env = request.env ?? process.env;
  const normalized = rel.replaceAll("\\", "/");
  const meta = dataAssetMeta(normalized);
  if (meta === undefined) {
    return { ok: false, path: dataAssetCachePath(normalized, env), cacheHit: false, bytes: 0, url: "", error: "这个文件不在随包目录里：" + normalized, attempts: [], message: "不在数据资产目录。" };
  }
  const file = dataAssetCachePath(normalized, env);
  if (isDataAssetCached(normalized, env)) {
    recordDataAsset(normalized, "", env);
    return { ok: true, path: file, cacheHit: true, bytes: meta.bytes, url: "", error: "", attempts: [], message: "缓存已有 " + normalized + "，校验通过，没有联网。" };
  }
  // 有坏文件先清掉，避免只凭 size 命中或 fetch 把残片当缓存。
  try {
    if (fs.statSync(file).isFile()) fs.rmSync(file, { force: true });
  } catch {
    // 不存在是最好的情况。
  }
  if (request.download === false) {
    return { ok: false, path: file, cacheHit: false, bytes: 0, url: "", error: "not-cached", attempts: [], message: "数据资产不在缓存里（" + normalized + "）：这台机器还没下载过，而这次调用禁止联网（download=false）。" };
  }
  if ((env.DSH_STM32_OFFLINE ?? "").trim() === "1") {
    return { ok: false, path: file, cacheHit: false, bytes: 0, url: "", error: "offline", attempts: [], message: "数据资产不在缓存里（" + normalized + "），且 DSH_STM32_OFFLINE=1 禁止联网下载；取消该变量后重试。" };
  }
  const catalog = readDataAssetCatalog();
  if (catalog.version === "" || catalog.files.length === 0) {
    return { ok: false, path: file, cacheHit: false, bytes: 0, url: "", error: "catalog-missing", attempts: [], message: catalogError() };
  }
  const options: FetchOptions = {};
  if (request.fetchImpl !== undefined) options.fetchImpl = request.fetchImpl;
  if (request.signal !== undefined) options.signal = request.signal;
  if (request.timeoutMs !== undefined) options.timeoutMs = request.timeoutMs;
  request.onProgress?.("首次使用 " + normalized + "：下载到 " + file + "（以后复用缓存）。");
  const fetched = await fetchOne({
    path: normalized, urls: dataAssetUrls(normalized), sha256: meta.sha256, minBytes: 16,
    mismatchHint: "数据资产的不可变 URL 应与随包 manifest 一致；若 CDN 暂存旧内容稍后重试，若仓库文件被改写请核对 assets/manifest.json 的 sha256。",
  }, dataAssetCacheRoot(env), options);
  if (!fetched.ok) {
    return { ok: false, path: file, cacheHit: false, bytes: 0, url: "", error: "download-failed", attempts: fetched.attempts, message: "数据资产下载失败（" + normalized + "）：" + fetched.error + "。已尝试：" + fetched.attempts.join("；") };
  }
  if (!isDataAssetCached(normalized, env)) {
    try { fs.rmSync(file, { force: true }); } catch { /* 下次重试 */ }
    return { ok: false, path: file, cacheHit: false, bytes: 0, url: "", error: "hash-mismatch", attempts: fetched.attempts, message: "下载的 " + normalized + " 未通过大小或 sha256 复核，已丢弃。" };
  }
  recordDataAsset(normalized, fetched.url, env);
  return { ok: true, path: file, cacheHit: false, bytes: meta.bytes, url: fetched.url, error: "", attempts: fetched.attempts, message: "已下载 " + normalized + "（" + meta.bytes + " 字节，sha256 校验通过）到缓存。" };
}

/** 族 id / 族段 / CPN → device/<line>/chips.json。 */
export function deviceFactsRel(familyOrPart: string): string | null {
  const text = familyOrPart.trim();
  if (text === "") return null;
  const fromPart = familyIdOfPart(text);
  const profile = familyProfileOf(fromPart === "" ? text : fromPart);
  if (!isKnownFamily(profile)) return null;
  const line = profile.line.toLowerCase();
  const rel = "device/" + line + "/chips.json";
  return dataAssetMeta(rel) === undefined ? null : rel;
}

export function ensureDeviceFactsFor(familyOrPart: string, request: DataAssetRequest = {}): Promise<DataAssetResult> {
  const rel = deviceFactsRel(familyOrPart);
  if (rel !== null) return ensureDataAsset(rel, request);
  return Promise.resolve({ ok: false, path: "", cacheHit: false, bytes: 0, url: "", error: "unknown-family", attempts: [], message: "认不出要准备哪个系列的设备事实：" + familyOrPart });
}

/** 只准备当前 21 个系列的芯片事实；返回实际处理的族 id，供结果/调试报告使用。 */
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
      const text = item.trim();
      if (text.length > 0 && !/[\\/]/u.test(text)) addText(text);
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

export function svdRelForLine(line: string): string | null {
  const rel = "device/f1/svd/" + line.trim() + ".json";
  return dataAssetMeta(rel) === undefined ? null : rel;
}

export function ensureSvdForLine(line: string, request: DataAssetRequest = {}): Promise<DataAssetResult> {
  const rel = svdRelForLine(line);
  if (rel !== null) return ensureDataAsset(rel, request);
  return Promise.resolve({ ok: false, path: "", cacheHit: false, bytes: 0, url: "", error: "unknown-svd", attempts: [], message: "没有这条产品线的 SVD 精简事实（" + line + "）。" });
}

export function iocFamilyRel(familyLine: string): string | null {
  const rel = "ioc/family/" + familyLine.trim().toUpperCase() + ".ioc";
  return dataAssetMeta(rel) === undefined ? null : rel;
}

export function ensureIocFamily(familyLine: string, request: DataAssetRequest = {}): Promise<DataAssetResult> {
  const rel = iocFamilyRel(familyLine);
  if (rel !== null) return ensureDataAsset(rel, request);
  return Promise.resolve({ ok: false, path: "", cacheHit: false, bytes: 0, url: "", error: "unknown-ioc", attempts: [], message: "没有这个系列的 .ioc 模板（" + familyLine + "）。" });
}

export function ensureIocMinimal(deviceId: string, request: DataAssetRequest = {}): Promise<DataAssetResult> {
  const rel = "ioc/minimal/" + deviceId.trim() + ".ioc";
  return ensureDataAsset(rel, request);
}

/** 某个路径的缓存可读性摘要（stm32_assets 工具和诊断共用）。 */
export function dataAssetsState(env: NodeJS.ProcessEnv = process.env): {
  version: string;
  root: string;
  total: number;
  cached: number;
  valid: number;
  files: Array<{ path: string; bytes: number; sha256: string; present: boolean; valid: boolean }>;
} {
  const catalog = readDataAssetCatalog();
  const files = catalog.files.map((file) => {
    const abs = dataAssetCachePath(file.path, env);
    let present = false;
    try { present = fs.statSync(abs).isFile(); } catch { present = false; }
    return { path: file.path, bytes: file.bytes, sha256: file.sha256, present, valid: present && isDataAssetCached(file.path, env) };
  });
  return { version: catalog.version, root: dataAssetCacheRoot(env), total: files.length, cached: files.filter((file) => file.present).length, valid: files.filter((file) => file.valid).length, files };
}

function iocFilesInProject(projectDir: string): string[] {
  try {
    const root = path.resolve(projectDir);
    const names = fs.readdirSync(root, { withFileTypes: true });
    return names.filter((entry) => entry.isFile() && entry.name.endsWith(".ioc")).map((entry) => path.join(root, entry.name));
  } catch {
    return [];
  }
}

function cpnFromIoc(text: string): string {
  const matched = /^Mcu\.CPN\s*=\s*(.+)$/mu.exec(text);
  return matched?.[1]?.trim() ?? "";
}

/**
 * 通用工具入口预取：只看工具参数里的 MCU / 族与 projectDir 的 .ioc，不预读整个模板。
 * 只补设备事实；SVD 仅给真正会读它的工具（regs_read / ioc_plan）下载，避免建工程就白拉。
 * 失败不抛，结果留给调用方/tool 自己的错误文案；离线时 ioc_plan 仍可跳过可选的 SVD 校验。
 */
export async function prefetchDataAssetsForTool(
  toolName: string,
  args: unknown,
  request: DataAssetRequest = {},
): Promise<DataAssetResult[]> {
  const env = request.env ?? process.env;
  if (usesLegacyAssetOverride(env)) return [];
  const families = new Set(familiesInRequest(args));
  const lines = new Set<string>();
  const collectLine = (value: string): void => {
    for (const match of value.matchAll(/STM32[A-Z](\d{3})/gu)) {
      if (match[1] !== undefined) lines.add(match[1]);
    }
  };
  if (args !== null && typeof args === "object") {
    const record = args as Record<string, unknown>;
    if (typeof record["mcu"] === "string") collectLine(record["mcu"]);
    if (typeof record["chip"] === "string") collectLine(record["chip"]);
    // 工具入参允许 model 直接给 CPN；上面 familiesInRequest 已在三层内覆盖常见字段。
    for (const value of Object.values(record)) if (typeof value === "string") collectLine(value);
    if (typeof record["projectDir"] === "string") {
      for (const ioc of iocFilesInProject(record["projectDir"])) {
        try {
          const cpn = cpnFromIoc(fs.readFileSync(ioc, "utf8"));
          const id = familyIdOfPart(cpn);
          if (id !== "") families.add(id);
          collectLine(cpn);
        } catch {
          // 一个工程的 .ioc 读不了，交给原工具报具体路径/权限。
        }
      }
    }
  }
  const results: DataAssetResult[] = [];
  for (const family of [...families].sort()) {
    const rel = deviceFactsRel(family);
    if (rel !== null) results.push(await ensureDataAsset(rel, request));
  }
  if (toolName === "stm32_regs_read" || toolName === "stm32_ioc_plan") {
    for (const line of [...lines].sort()) {
      if (svdRelForLine(line) !== null) results.push(await ensureDataAsset("device/f1/svd/" + line + ".json", request));
    }
  }
  return results;
}
