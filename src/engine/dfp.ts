/**
 * DFP（CMSIS Device Family Pack）下载与缓存。
 *
 * 为什么不在仓库里放 DFP：
 *   · 一份 STM32F1 DFP 的 .pack 就 ~50 MB，全族放进来会直接把插件包撑爆；
 *   · DFP 里的 SVD/启动文件/文档由 ST/Keil 发布，再分发条款要单独核对。
 *
 * 做法与 CMSIS 模板一致：第一次按型号下载，落到可检索缓存，之后只读缓存。
 * 缓存根默认 %LOCALAPPDATA%\dsh-stm32\dfp，可用 DSH_STM32_DFP 覆盖。
 *
 * 本文件只负责“取到并缓存”，不把 SVD 接进 svd-tree：
 *   · 先把 .pack 里的 *.pdsc / *.svd / *.FLM / *.dbgconf 抽出来，记录 manifest；
 *   · 消费方（SVD 树、寄存器视图、文档索引）以后按 manifest 读取，不再联网。
 *
 * 不引第三方 zip 依赖：.pack 就是普通 ZIP，这里只实现读取 central directory +
 * stored/deflate 两种方法（DFP 实际只用到这两种），够用且没有供应链风险。
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { inflateRawSync } from "node:zlib";

import { fetchOne } from "./fetch.js";

export const DFP_SCHEMA = 1 as const;
export const DFP_BASE_URL = "https://www.keil.com/pack/";

/* ------------------------------ 路径 ------------------------------ */

export interface DfpRootInfo {
  root: string;
  origin: string;
}

function expandHome(value: string, env: NodeJS.ProcessEnv): string {
  const trimmed = value.trim();
  if (trimmed === "~" || trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    const home = (env.USERPROFILE ?? env.HOME ?? "").trim();
    if (home !== "") return path.join(home, trimmed.slice(1).replace(/^[\\/]/u, ""));
  }
  return trimmed;
}

/** 缓存根：DSH_STM32_DFP > LOCALAPPDATA > USERPROFILE > 临时目录。 */
export function dfpRootInfo(env: NodeJS.ProcessEnv = process.env): DfpRootInfo {
  const override = (env.DSH_STM32_DFP ?? "").trim();
  if (override !== "") return { root: path.resolve(expandHome(override, env)), origin: "DSH_STM32_DFP" };
  const localAppData = (env.LOCALAPPDATA ?? "").trim();
  if (localAppData !== "") return { root: path.join(localAppData, "dsh-stm32", "dfp"), origin: "LOCALAPPDATA" };
  const home = (env.USERPROFILE ?? env.HOME ?? "").trim();
  if (home !== "") return { root: path.join(home, ".dsh-stm32", "dfp"), origin: "USERPROFILE" };
  return { root: path.join(os.tmpdir(), "dsh-stm32-dfp"), origin: "临时目录" };
}

/* ------------------------------ 型号 → pack ------------------------------ */

function normalizeFamilyLine(value: string): string {
  return value.trim().toUpperCase().replace(/^STM32/u, "").replace(/\+/gu, "");
}

/** F1 / L4+ / WBA → Keil.STM32F1xx_DFP / Keil.STM32L4xx_DFP / Keil.STM32WBAxx_DFP。 */
export function dfpPackNameForFamily(family: string): string | null {
  const line = normalizeFamilyLine(family);
  if (!/^[A-Z][0-9A-Z]*$/u.test(line)) return null;
  return "Keil.STM32" + line + "xx_DFP";
}

/**
 * 型号 → DFP 包名。
 *
 * 规则不是“取前两个字符”：WBA/WB/WL 是两位以上字母族段，MP1 是特例；
 * 普通族段是“第一个字母 + 家族数字”，例如 F103 → F1、L4P5 → L4、H563 → H5。
 */
export function dfpPackNameForPart(part: string): string | null {
  const m = /^STM32([A-Z]+)(\d)/iu.exec(part.trim());
  if (m === null) return null;
  const letters = (m[1] ?? "").toUpperCase();
  const digit = m[2] ?? "";
  if (letters === "") return null;
  let line: string;
  if (letters === "MP") line = "MP1";
  else if (letters.length >= 2) line = letters;
  else line = letters + digit;
  return dfpPackNameForFamily(line);
}

/* ------------------------------ ZIP ------------------------------ */

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

const ZIP_LOCAL = 0x04034b50;
const ZIP_CENTRAL = 0x02014b50;
const ZIP_EOCD = 0x06054b50;

/** 读 ZIP 的 central directory；只支持非 ZIP64（DFP 50 MB 级不需要）。 */
export function listZipEntries(buffer: Buffer): ZipEntry[] {
  if (buffer.length < 22) throw new Error("不是 ZIP：文件太小");
  const min = Math.max(0, buffer.length - 65_557);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= min; i -= 1) {
    if (buffer.readUInt32LE(i) === ZIP_EOCD) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("不是 ZIP：找不到 EOCD");
  const total = buffer.readUInt16LE(eocd + 10);
  const offset = buffer.readUInt32LE(eocd + 16);
  if (total === 0xffff || offset === 0xffff_ffff) throw new Error("ZIP64 暂不支持");
  let cursor = offset;
  const entries: ZipEntry[] = [];
  for (let index = 0; index < total; index += 1) {
    if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== ZIP_CENTRAL) {
      throw new Error("ZIP central directory 损坏（第 " + String(index) + " 项）");
    }
    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLength = buffer.readUInt16LE(cursor + 28);
    const extraLength = buffer.readUInt16LE(cursor + 30);
    const commentLength = buffer.readUInt16LE(cursor + 32);
    const localOffset = buffer.readUInt32LE(cursor + 42);
    const nameStart = cursor + 46;
    const name = buffer.subarray(nameStart, nameStart + nameLength).toString("utf8");
    entries.push({ name, method, compressedSize, uncompressedSize, localOffset });
    cursor = nameStart + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** 读出 ZIP 里的一项（stored 或 deflate）。 */
export function readZipEntry(buffer: Buffer, entry: ZipEntry): Buffer {
  const local = entry.localOffset;
  if (local + 30 > buffer.length || buffer.readUInt32LE(local) !== ZIP_LOCAL) {
    throw new Error("ZIP local header 损坏：" + entry.name);
  }
  const nameLength = buffer.readUInt16LE(local + 26);
  const extraLength = buffer.readUInt16LE(local + 28);
  const start = local + 30 + nameLength + extraLength;
  const end = start + entry.compressedSize;
  if (end > buffer.length) throw new Error("ZIP 数据越界：" + entry.name);
  const raw = buffer.subarray(start, end);
  let out: Buffer;
  if (entry.method === 0) out = Buffer.from(raw);
  else if (entry.method === 8) out = inflateRawSync(raw);
  else throw new Error("不支持的 ZIP 压缩方法 " + String(entry.method) + "：" + entry.name);
  if (out.length !== entry.uncompressedSize) {
    throw new Error("ZIP 解压后大小不对：" + entry.name);
  }
  return out;
}

/* ------------------------------ PDSC ------------------------------ */

export interface DfpMemory {
  id: string;
  start: number;
  size: number;
}

export interface DfpAlgorithm {
  name: string;
  start: number;
  size: number;
  isDefault: boolean;
}

export interface DfpBook {
  name: string;
  title: string;
}

export interface DfpFeature {
  type: string;
  n: number;
  m: number;
}

export interface DfpDevice {
  name: string;
  family: string;
  core: string;
  coreVersion: string;
  clockHz: number;
  fpu: boolean;
  mpu: boolean;
  endian: string;
  header: string;
  define: string;
  svd: string;
  debugAp: string;
  memories: DfpMemory[];
  algorithms: DfpAlgorithm[];
  books: DfpBook[];
  features: DfpFeature[];
}

function decodeXml(value: string): string {
  return value
    .replace(/&amp;/gu, "&")
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&apos;/gu, "'");
}

function attrs(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of text.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*"([^"]*)"/gu)) {
    const key = m[1] ?? "";
    if (key !== "") out[key] = decodeXml(m[2] ?? "");
  }
  return out;
}

function numberValue(value: string | undefined): number {
  if (value === undefined || value.trim() === "") return 0;
  const n = Number(value.trim());
  return Number.isFinite(n) ? n : 0;
}

function flag(value: string | undefined): boolean {
  return value === "1" || value?.toLowerCase() === "true";
}

/** 解析 .pdsc 里的所有 <device>；family 级 <processor Dcore> 作为缺省内核。 */
export function parsePdscDevices(xml: string): DfpDevice[] {
  const familyHead = /<family\b([^>]*)>/u.exec(xml)?.[1] ?? "";
  const familyAttrs = attrs(familyHead);
  const familyName = familyAttrs["Dfamily"] ?? "";
  const firstProcessor = /<processor\b([^>]*)>/u.exec(xml)?.[1] ?? "";
  const familyProcessor = attrs(firstProcessor);
  const familyCore = familyProcessor["Dcore"] ?? "";
  const familyCoreVersion = familyProcessor["DcoreVersion"] ?? "";

  const devices: DfpDevice[] = [];
  for (const match of xml.matchAll(/<device\b([^>]*)>([\s\S]*?)<\/device>/gu)) {
    const head = attrs(match[1] ?? "");
    const body = match[2] ?? "";
    const name = head["Dname"] ?? "";
    if (name === "") continue;
    const processor = attrs(/<processor\b([^>]*)>/u.exec(body)?.[1] ?? "");
    const compile = attrs(/<compile\b([^>]*)>/u.exec(body)?.[1] ?? "");
    const debug = attrs(/<debug\b([^>]*)>/u.exec(body)?.[1] ?? "");
    const memories: DfpMemory[] = [];
    for (const item of body.matchAll(/<memory\b([^>]*)\/?>/gu)) {
      const a = attrs(item[1] ?? "");
      memories.push({ id: a["id"] ?? "", start: numberValue(a["start"]), size: numberValue(a["size"]) });
    }
    const algorithms: DfpAlgorithm[] = [];
    for (const item of body.matchAll(/<algorithm\b([^>]*)\/?>/gu)) {
      const a = attrs(item[1] ?? "");
      algorithms.push({
        name: a["name"] ?? "",
        start: numberValue(a["start"]),
        size: numberValue(a["size"]),
        isDefault: flag(a["default"]),
      });
    }
    const books: DfpBook[] = [];
    for (const item of body.matchAll(/<book\b([^>]*)\/?>/gu)) {
      const a = attrs(item[1] ?? "");
      books.push({ name: a["name"] ?? "", title: a["title"] ?? "" });
    }
    const features: DfpFeature[] = [];
    for (const item of body.matchAll(/<feature\b([^>]*)\/?>/gu)) {
      const a = attrs(item[1] ?? "");
      features.push({ type: a["type"] ?? "", n: numberValue(a["n"]), m: numberValue(a["m"]) });
    }
    devices.push({
      name,
      family: familyName,
      core: processor["Dcore"] ?? familyCore,
      coreVersion: processor["DcoreVersion"] ?? familyCoreVersion,
      clockHz: numberValue(processor["Dclock"]),
      fpu: flag(processor["Dfpu"]),
      mpu: flag(processor["Dmpu"]),
      endian: processor["Dendian"] ?? "",
      header: compile["header"] ?? "",
      define: compile["define"] ?? "",
      svd: debug["svd"] ?? "",
      debugAp: debug["__ap"] ?? "",
      memories,
      algorithms,
      books,
      features,
    });
  }
  return devices;
}

/** 长前缀匹配：STM32F103C8T6 → DFP 里的 STM32F103C8。 */
export function selectDfpDevice(xml: string, part: string): DfpDevice | null {
  const wanted = part.trim().toUpperCase();
  if (wanted === "") return null;
  let best: DfpDevice | null = null;
  for (const device of parsePdscDevices(xml)) {
    const name = device.name.toUpperCase();
    if (wanted.startsWith(name) && (best === null || name.length > best.name.length)) best = device;
  }
  return best;
}

/* ------------------------------ manifest ------------------------------ */

export interface DfpManifest {
  schema: number;
  pack: string;
  version: string;
  sourceUrl: string;
  packBytes: number;
  packSha256: string;
  pdsc: string;
  fetchedAt: string;
  svds: string[];
  algorithms: string[];
  dbgconfs: string[];
}

export interface DfpCacheEntry {
  pack: string;
  version: string;
  dir: string;
  manifest: DfpManifest;
}

function manifestPath(dir: string): string {
  return path.join(dir, "manifest.json");
}

function readManifest(dir: string): DfpManifest | null {
  try {
    const raw = JSON.parse(fs.readFileSync(manifestPath(dir), "utf8")) as Partial<DfpManifest>;
    if (typeof raw.pack !== "string" || typeof raw.version !== "string" || typeof raw.pdsc !== "string") return null;
    return {
      schema: typeof raw.schema === "number" ? raw.schema : DFP_SCHEMA,
      pack: raw.pack,
      version: raw.version,
      sourceUrl: typeof raw.sourceUrl === "string" ? raw.sourceUrl : "",
      packBytes: typeof raw.packBytes === "number" ? raw.packBytes : 0,
      packSha256: typeof raw.packSha256 === "string" ? raw.packSha256 : "",
      pdsc: raw.pdsc,
      fetchedAt: typeof raw.fetchedAt === "string" ? raw.fetchedAt : "",
      svds: Array.isArray(raw.svds) ? raw.svds.filter((x): x is string => typeof x === "string") : [],
      algorithms: Array.isArray(raw.algorithms) ? raw.algorithms.filter((x): x is string => typeof x === "string") : [],
      dbgconfs: Array.isArray(raw.dbgconfs) ? raw.dbgconfs.filter((x): x is string => typeof x === "string") : [],
    };
  } catch {
    return null;
  }
}

function writeJsonAtomic(file: string, value: unknown): void {
  const temp = file + ".tmp-" + String(process.pid);
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + "\n", "utf8");
  fs.renameSync(temp, file);
}

function manifestIsUsable(dir: string, manifest: DfpManifest): boolean {
  try {
    if (!fs.existsSync(path.join(dir, manifest.pdsc))) return false;
    const pack = path.join(dir, "pack.zip");
    if (!fs.existsSync(pack) || fs.statSync(pack).size !== manifest.packBytes) return false;
    for (const relative of [...manifest.svds, ...manifest.algorithms, ...manifest.dbgconfs]) {
      if (!fs.existsSync(path.join(dir, relative))) return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** 找某个 pack 已缓存的最新版本（不联网）。 */
export function findCachedDfp(root: string, pack: string): DfpCacheEntry | null {
  const packDir = path.join(root, pack);
  let names: string[];
  try {
    names = fs.readdirSync(packDir);
  } catch {
    return null;
  }
  const entries: DfpCacheEntry[] = [];
  for (const name of names) {
    const dir = path.join(packDir, name);
    const manifest = readManifest(dir);
    if (manifest === null || manifest.pack !== pack) continue;
    if (!manifestIsUsable(dir, manifest)) continue;
    entries.push({ pack, version: manifest.version, dir, manifest });
  }
  entries.sort((a, b) => b.version.localeCompare(a.version, undefined, { numeric: true }));
  return entries[0] ?? null;
}

/** 列出缓存里的所有 DFP。 */
export function listDfpCache(root: string): DfpCacheEntry[] {
  let packs: string[];
  try {
    packs = fs.readdirSync(root);
  } catch {
    return [];
  }
  const out: DfpCacheEntry[] = [];
  for (const pack of packs) {
    const packDir = path.join(root, pack);
    let names: string[];
    try {
      names = fs.readdirSync(packDir);
    } catch {
      continue;
    }
    for (const name of names) {
      const dir = path.join(packDir, name);
      const manifest = readManifest(dir);
      if (manifest !== null && manifest.pack === pack) out.push({ pack, version: manifest.version, dir, manifest });
    }
  }
  out.sort((a, b) => (a.pack + "@" + a.version).localeCompare(b.pack + "@" + b.version));
  return out;
}

/** 删缓存：target = all / pack / pack@version。返回删掉的目录。 */
export function removeDfpCache(root: string, target: string): string[] {
  const wanted = target.trim();
  if (wanted === "" ) return [];
  const removed: string[] = [];
  if (wanted === "all") {
    let names: string[] = [];
    try {
      names = fs.readdirSync(root);
    } catch {
      return removed;
    }
    for (const name of names) {
      const dir = path.join(root, name);
      fs.rmSync(dir, { recursive: true, force: true });
      removed.push(dir);
    }
    return removed;
  }
  if (wanted.includes("@")) {
    const at = wanted.indexOf("@");
    const pack = wanted.slice(0, at);
    const version = wanted.slice(at + 1);
    const dir = path.join(root, pack, version);
    if (fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
      removed.push(dir);
    }
    return removed;
  }
  const dir = path.join(root, wanted);
  if (fs.existsSync(dir)) {
    fs.rmSync(dir, { recursive: true, force: true });
    removed.push(dir);
  }
  return removed;
}

/* ------------------------------ 下载 ------------------------------ */

function latestReleaseVersion(pdsc: string): string {
  for (const match of pdsc.matchAll(/<release\s+version="([^"]+)"/gu)) {
    const version = (match[1] ?? "").trim();
    if (version !== "") return version;
  }
  return "";
}

function safeRelative(name: string): string | null {
  const normalized = name.replace(/\\/gu, "/");
  if (normalized === "" || normalized.startsWith("/") || normalized.includes("../")) return null;
  return normalized;
}

interface EnsureDfpOptions {
  root?: string;
  force?: boolean;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onProgress?: (message: string) => void;
  /** 测试/自建源用：真实 Keil pack 至少 1 MB，单测的小 ZIP 可调低。 */
  minPackBytes?: number;
}

export interface EnsuredDfp {
  pack: string;
  version: string;
  dir: string;
  manifest: DfpManifest;
  pdscText: string;
}

function downloadPdsc(pack: string, root: string, options: EnsureDfpOptions): Promise<string> {
  const dir = path.join(root, pack);
  const file = path.join(dir, pack + ".pdsc");
  const target = {
    path: pack + ".pdsc",
    urls: [DFP_BASE_URL + pack + ".pdsc"],
    minBytes: 1_000,
    markers: ["<device"],
  };
  return fetchOne(target, dir, {
    timeoutMs: 60_000,
    fetchImpl: options.fetchImpl,
    signal: options.signal,
    onProgress: () => options.onProgress?.("下载 " + pack + ".pdsc"),
  }).then((outcome) => {
    if (!outcome.ok) throw new Error("DFP 描述文件下载失败：" + outcome.error);
    return fs.readFileSync(file, "utf8");
  });
}

/**
 * 确保某个 pack 已缓存；命中缓存时完全不联网。
 * 第一次会下载 .pdsc（小）→ 解析版本 → 下载对应 .pack → 抽出 SVD/FLM/dbgconf/pdsc。
 */
export async function ensureDfp(pack: string, options: EnsureDfpOptions = {}): Promise<EnsuredDfp> {
  const root = path.resolve(options.root ?? dfpRootInfo().root);
  const cached = options.force === true ? null : findCachedDfp(root, pack);
  if (cached !== null) {
    return { pack, version: cached.version, dir: cached.dir, manifest: cached.manifest, pdscText: fs.readFileSync(path.join(cached.dir, cached.manifest.pdsc), "utf8") };
  }
  options.onProgress?.("读取 " + pack + " 的版本信息");
  const pdscText = await downloadPdsc(pack, root, options);
  const version = latestReleaseVersion(pdscText);
  if (version === "") throw new Error("DFP 描述里找不到 <release version>：" + pack);
  const dir = path.join(root, pack, version);
  fs.mkdirSync(dir, { recursive: true });
  const packUrl = DFP_BASE_URL + pack + "." + version + ".pack";
  options.onProgress?.("下载 " + pack + " " + version + "（约几十 MB，首次会慢）");
  const outcome = await fetchOne(
    { path: "pack.zip", urls: [packUrl], minBytes: options.minPackBytes ?? 1_000_000 },
    dir,
    {
      timeoutMs: 10 * 60_000,
      stallMs: 30_000,
      minBytesPerSec: 1_024,
      fetchImpl: options.fetchImpl,
      signal: options.signal,
      onProgress: () => options.onProgress?.("下载 " + pack + " .pack"),
    },
  );
  if (!outcome.ok) throw new Error("DFP 包下载失败：" + outcome.error);
  const packFile = path.join(dir, "pack.zip");
  const buffer = fs.readFileSync(packFile);
  const sha256 = createHash("sha256").update(buffer).digest("hex");
  const entries = listZipEntries(buffer);
  const pdscEntry = entries
    .filter((entry) => entry.name.toLowerCase().endsWith(".pdsc") && !entry.name.includes("/"))
    .sort((a, b) => a.name.length - b.name.length)[0];
  if (pdscEntry === undefined) throw new Error("DFP 包里没有 .pdsc：" + pack);
  const pdsc = "pack.pdsc";
  fs.writeFileSync(path.join(dir, pdsc), readZipEntry(buffer, pdscEntry));
  const svds: string[] = [];
  const algorithms: string[] = [];
  const dbgconfs: string[] = [];
  for (const entry of entries) {
    const relative = safeRelative(entry.name);
    if (relative === null) continue;
    const lower = relative.toLowerCase();
    const keep = lower.endsWith(".svd") || lower.endsWith(".flm") || lower.endsWith(".dbgconf");
    if (!keep) continue;
    const dest = path.join(dir, relative);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, readZipEntry(buffer, entry));
    if (lower.endsWith(".svd")) svds.push(relative);
    else if (lower.endsWith(".flm")) algorithms.push(relative);
    else dbgconfs.push(relative);
  }
  const manifest: DfpManifest = {
    schema: DFP_SCHEMA,
    pack,
    version,
    sourceUrl: packUrl,
    packBytes: buffer.byteLength,
    packSha256: sha256,
    pdsc,
    fetchedAt: new Date().toISOString(),
    svds: svds.sort(),
    algorithms: algorithms.sort(),
    dbgconfs: dbgconfs.sort(),
  };
  writeJsonAtomic(manifestPath(dir), manifest);
  return { pack, version, dir, manifest, pdscText: fs.readFileSync(path.join(dir, pdsc), "utf8") };
}

export interface EnsuredDfpDevice extends EnsuredDfp {
  part: string;
  device: DfpDevice;
}

/** 按型号确保 DFP，并从中选出基础器件（STM32F103C8T6 → STM32F103C8）。 */
export async function ensureDfpForPart(part: string, options: EnsureDfpOptions = {}): Promise<EnsuredDfpDevice> {
  const pack = dfpPackNameForPart(part);
  if (pack === null) throw new Error("认不出 " + part + " 属于哪个 DFP；请直接给 pack 名或检查型号");
  const ensured = await ensureDfp(pack, options);
  const device = selectDfpDevice(ensured.pdscText, part);
  if (device === null) throw new Error("DFP " + pack + " 里没有匹配 " + part + " 的 <device>");
  return { ...ensured, part, device };
}
