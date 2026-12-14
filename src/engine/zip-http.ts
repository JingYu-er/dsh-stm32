/**
 * 官方固件包 zip 的「按需取成员」：不下载整包，只取真正用得上的那几步。
 *
 * 为什么要有这条通道（2026-12 实测，见 development-notes 三百七十一）：
 *   · 官方 zip 体积悬殊：F1 53.6 MB、F3 74 MB、L2 25 MB；H7 1063 MB、F4 611 MB、U5 357 MB。
 *   · 插件只要 HAL 驱动 + CMSIS 器件支持 + 5 个内核头，占原包不到 1%。
 *   · 官方 zip 支持 HTTP Range（实测 206）：读尾部 EOCD → 中央目录 → 按偏移取条目 → inflate。
 *     H7 整包 1063 MB，这种取法实测只下 12.5 MB（其中 12.2 MB 是它 6.8 万条目的中央目录）。
 *
 * 校验：每条解压后核对中央目录里的 CRC32；不认的压缩算法（非 store/deflate）直接判错。
 * 边界：zip64（条目数 > 65535 或偏移 4 GB 溢出）走 zip64 EOCD + 0x0001 extra；
 *       中央目录与单条目都设上限，防坏 zip / 压缩炸弹。
 */
import { inflateRawSync } from "node:zlib";

import { crc32Of } from "./firmware-official.js";

export interface ZipHttpEntry {
  name: string;
  method: number;
  crc32: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

export interface ZipHttpIndex {
  url: string;
  size: number;
  entries: ZipHttpEntry[];
  /** 所有条目共有的顶层目录（带尾斜杠，例如 "STM32Cube_FW_F1_V1.8.7/"）；没有就是 ""。 */
  topDir: string;
}

export interface ZipHttpOptions {
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  timeoutMs?: number;
  retries?: number;
}

export type ZipHttpOpenResult =
  | { ok: true; index: ZipHttpIndex }
  | { ok: false; status: number; error: string };

export type ZipHttpEntryResult =
  | { ok: true; data: Buffer }
  | { ok: false; error: string };

const EOCD_SIG = 0x06054b50;
const ZIP64_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;
const MAX_CD_BYTES = 64 * 1024 * 1024;
const MAX_ENTRY_BYTES = 256 * 1024 * 1024;
const MAX_ENTRIES = 1_000_000;

function abortError(signal: AbortSignal | undefined): Error {
  if (signal === undefined || !signal.aborted) return new Error("已取消");
  return signal.reason instanceof Error ? signal.reason : new Error("已取消");
}

/** 带 Range 的 GET；返回 206/200 的原始字节。超时用 AbortSignal.timeout 之外的 controller 统一管。 */
async function httpRange(
  url: string,
  start: number,
  end: number,
  options: ZipHttpOptions,
): Promise<{ ok: true; data: Buffer; status: number } | { ok: false; status: number; error: string }> {
  if (options.signal !== undefined && options.signal.aborted) {
    return { ok: false, status: 0, error: abortError(options.signal).message };
  }
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? 120_000;
  const timer = setTimeout(() => controller.abort(new Error("超时 " + String(timeoutMs) + " ms")), timeoutMs);
  const external = options.signal;
  const onAbort = (): void => controller.abort(external?.reason);
  if (external !== undefined) external.addEventListener("abort", onAbort, { once: true });
  try {
    const fetchImpl = options.fetchImpl ?? fetch;
    const response = await fetchImpl(url, {
      headers: { range: "bytes=" + String(start) + "-" + String(end) },
      signal: controller.signal,
      redirect: "follow",
    });
    if (response.status !== 206) {
      // 200 = 服务端没理 Range、把整包吐回来了。对大包这是致命的（1 GB 进内存），
      // 而且是"不支持按需取"的明确信号：让上层直接回退 GitHub 拼装。
      return { ok: false, status: response.status, error: response.status === 200 ? "服务端不支持 Range（HTTP 200）" : "HTTP " + String(response.status) };
    }
    const buffer = Buffer.from(await response.arrayBuffer());
    const want = end - start + 1;
    if (buffer.length !== want) {
      return { ok: false, status: response.status, error: "Range 返回 " + String(buffer.length) + " B，期望 " + String(want) + " B" };
    }
    return { ok: true, data: buffer, status: response.status };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, status: 0, error: external !== undefined && external.aborted ? "已取消" : message };
  } finally {
    clearTimeout(timer);
    if (external !== undefined) external.removeEventListener("abort", onAbort);
  }
}

interface RawEocd {
  entries: number;
  cdSize: number;
  cdOffset: number;
  eocdAt: number;
}

/** 在尾部字节里找 EOCD（含 zip64 升级）。返回的位置相对 tailStart。 */
function parseEocd(tail: Buffer, tailStart: number): RawEocd | null {
  for (let i = tail.length - 22; i >= 0; i -= 1) {
    if (tail.readUInt32LE(i) !== EOCD_SIG) continue;
    const commentLen = tail.readUInt16LE(i + 20);
    if (tailStart + i + 22 + commentLen !== tailStart + tail.length) continue;
    let entries = tail.readUInt16LE(i + 10);
    let cdSize = tail.readUInt32LE(i + 12);
    let cdOffset = tail.readUInt32LE(i + 16);
    let eocdAt = i;
    if (entries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
      // zip64 locator 恰好在 EOCD 前面 20 字节
      const locatorAt = i - 20;
      if (locatorAt >= 0 && tail.readUInt32LE(locatorAt) === ZIP64_LOCATOR_SIG) {
        const z64At = Number(tail.readBigUInt64LE(locatorAt + 8));
        const z64Offset = z64At - tailStart;
        if (z64Offset >= 0 && z64Offset + 56 <= tail.length && tail.readUInt32LE(z64Offset) === ZIP64_EOCD_SIG) {
          entries = Number(tail.readBigUInt64LE(z64Offset + 32));
          cdSize = Number(tail.readBigUInt64LE(z64Offset + 40));
          cdOffset = Number(tail.readBigUInt64LE(z64Offset + 48));
          eocdAt = z64Offset;
        }
      }
    }
    return { entries, cdSize, cdOffset, eocdAt };
  }
  return null;
}

/** 读中央目录并解析成条目表。 */
function parseCentralDirectory(cd: Buffer, entries: number): { ok: true; list: ZipHttpEntry[] } | { ok: false; error: string } {
  const list: ZipHttpEntry[] = [];
  let at = 0;
  for (let index = 0; index < entries; index += 1) {
    if (at + 46 > cd.length) return { ok: false, error: "中央目录第 " + String(index + 1) + " 条越界" };
    if (cd.readUInt32LE(at) !== CENTRAL_SIG) return { ok: false, error: "中央目录第 " + String(index + 1) + " 条签名不对" };
    const method = cd.readUInt16LE(at + 10);
    const crc32 = cd.readUInt32LE(at + 16);
    let compressedSize = cd.readUInt32LE(at + 20);
    let uncompressedSize = cd.readUInt32LE(at + 24);
    const nameLen = cd.readUInt16LE(at + 28);
    const extraLen = cd.readUInt16LE(at + 30);
    const commentLen = cd.readUInt16LE(at + 32);
    let localOffset = cd.readUInt32LE(at + 42);
    const name = cd.subarray(at + 46, at + 46 + nameLen).toString("utf8");
    const extra = cd.subarray(at + 46 + nameLen, at + 46 + nameLen + extraLen);
    if (uncompressedSize === 0xffffffff || compressedSize === 0xffffffff || localOffset === 0xffffffff) {
      let e = 0;
      let resolved = false;
      while (e + 4 <= extra.length) {
        const id = extra.readUInt16LE(e);
        const len = extra.readUInt16LE(e + 2);
        if (id === 0x0001) {
          let p = e + 4;
          if (uncompressedSize === 0xffffffff) { uncompressedSize = Number(extra.readBigUInt64LE(p)); p += 8; }
          if (compressedSize === 0xffffffff) { compressedSize = Number(extra.readBigUInt64LE(p)); p += 8; }
          if (localOffset === 0xffffffff) { localOffset = Number(extra.readBigUInt64LE(p)); p += 8; }
          resolved = true;
          break;
        }
        e += 4 + len;
      }
      if (!resolved) return { ok: false, error: "条目 " + name + " 缺 zip64 扩展字段" };
    }
    list.push({ name, method, crc32, compressedSize, uncompressedSize, localOffset });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return { ok: true, list };
}

/** 所有条目共有的顶层目录（带尾斜杠）；没有公共目录返回 ""。 */
function commonTopDir(entries: ZipHttpEntry[]): string {
  if (entries.length === 0) return "";
  const first = entries[0] as ZipHttpEntry;
  const slash = first.name.indexOf("/");
  if (slash <= 0) return "";
  const candidate = first.name.slice(0, slash + 1);
  for (const entry of entries) {
    if (!entry.name.startsWith(candidate)) return "";
  }
  return candidate;
}

async function withRetry<T extends { ok: boolean }>(
  run: () => Promise<T>,
  failures: number[],
  retries: number,
): Promise<T> {
  let result = await run();
  for (let attempt = 1; attempt <= retries && !result.ok; attempt += 1) {
    failures.push(attempt);
    await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
    result = await run();
  }
  return result;
}

/**
 * 打开远端 zip：HEAD 取总长 → Range 读尾部 → EOCD/zip64 → Range 读中央目录。
 * 失败不抛异常，返回 {ok:false,status,error}，由调用方决定回退。
 */
export async function openZipOverHttp(url: string, options: ZipHttpOptions = {}): Promise<ZipHttpOpenResult> {
  const retries = options.retries ?? 2;
  let size = 0;
  // 1) 总长：先 HEAD，服务端不给 content-length 就退而求其次用 Range 0-0 的 Content-Range。
  try {
    const fetchImpl = options.fetchImpl ?? fetch;
    const head = await fetchImpl(url, { method: "HEAD", redirect: "follow", signal: options.signal });
    if (!head.ok) return { ok: false, status: head.status, error: "HTTP " + String(head.status) };
    const declared = Number.parseInt(head.headers.get("content-length") ?? "", 10);
    if (Number.isFinite(declared) && declared > 0) size = declared;
  } catch (error) {
    return { ok: false, status: 0, error: "HEAD 失败：" + (error instanceof Error ? error.message : String(error)) };
  }
  if (size === 0) {
    // HEAD 没给 Content-Length（有些静态站/代理会省略）：用 Range 0-0 的 Content-Range 兜底。
    try {
      const fetchImpl = options.fetchImpl ?? fetch;
      const res = await fetchImpl(url, {
        headers: { range: "bytes=0-0" },
        signal: options.signal,
        redirect: "follow",
      });
      if (res.status !== 206) return { ok: false, status: res.status, error: "服务端不支持 Range（HTTP " + String(res.status) + "）" };
      const contentRange = res.headers.get("content-range") ?? "";
      const total = Number.parseInt(contentRange.split("/").pop() ?? "", 10);
      if (!Number.isFinite(total) || total <= 0) return { ok: false, status: 0, error: "服务端没给文件大小（Content-Range: " + contentRange + "）" };
      size = total;
    } catch (error) {
      return { ok: false, status: 0, error: "取文件大小失败：" + (error instanceof Error ? error.message : String(error)) };
    }
  }
  if (size < 22) return { ok: false, status: 0, error: "不是 zip：文件只有 " + String(size) + " B" };

  // 2) 尾部（EOCD 后最多 64 KB 注释）
  const tailLen = Math.min(size, 65558);
  const tail = await withRetry(() => httpRange(url, size - tailLen, size - 1, options), [], retries);
  if (!tail.ok) return { ok: false, status: tail.status, error: "读尾部失败：" + tail.error };
  const eocd = parseEocd(tail.data, size - tailLen);
  if (eocd === null) return { ok: false, status: 0, error: "不是 zip：找不到 EOCD" };
  if (eocd.cdSize > MAX_CD_BYTES) return { ok: false, status: 0, error: "中央目录过大：" + String(eocd.cdSize) + " B" };
  if (eocd.entries > MAX_ENTRIES) return { ok: false, status: 0, error: "条目数过多：" + String(eocd.entries) };

  // zip64 EOCD 不一定落在尾部缓冲里（当中央目录特别大时它也在尾部，其实一定在 EOCD 前 20 字节的 locator 指向处）
  // 上面 parseEocd 已处理常见情况；否则再单独取一次 zip64 EOCD。
  let entries = eocd.entries;
  let cdSize = eocd.cdSize;
  let cdOffset = eocd.cdOffset;
  if (entries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    const locatorAt = eocd.eocdAt - 20;
    if (locatorAt < 0) return { ok: false, status: 0, error: "zip64：找不到 locator" };
    const locator = tail.data.subarray(locatorAt, locatorAt + 20);
    const z64At = Number(locator.readBigUInt64LE(8));
    const z64 = await withRetry(() => httpRange(url, z64At, z64At + 55, options), [], retries);
    if (!z64.ok) return { ok: false, status: z64.status, error: "读 zip64 EOCD 失败：" + z64.error };
    if (z64.data.length < 56 || z64.data.readUInt32LE(0) !== ZIP64_EOCD_SIG) {
      return { ok: false, status: 0, error: "zip64 EOCD 签名不对" };
    }
    entries = Number(z64.data.readBigUInt64LE(32));
    cdSize = Number(z64.data.readBigUInt64LE(40));
    cdOffset = Number(z64.data.readBigUInt64LE(48));
  }
  if (cdOffset + cdSize > size) return { ok: false, status: 0, error: "中央目录越界" };

  const cd = await withRetry(() => httpRange(url, cdOffset, cdOffset + cdSize - 1, options), [], retries);
  if (!cd.ok) return { ok: false, status: cd.status, error: "读中央目录失败：" + cd.error };
  const parsed = parseCentralDirectory(cd.data, entries);
  if (!parsed.ok) return { ok: false, status: 0, error: parsed.error };
  return { ok: true, index: { url, size, entries: parsed.list, topDir: commonTopDir(parsed.list) } };
}

/** 取一个条目的内容并核对 CRC32。 */
export async function fetchZipEntry(index: ZipHttpIndex, entry: ZipHttpEntry, options: ZipHttpOptions = {}): Promise<ZipHttpEntryResult> {
  if (entry.method !== 0 && entry.method !== 8) {
    return { ok: false, error: "不支持的压缩算法 " + String(entry.method) + "（" + entry.name + "）" };
  }
  if (entry.uncompressedSize > MAX_ENTRY_BYTES) {
    return { ok: false, error: "条目过大：" + entry.name + "（" + String(entry.uncompressedSize) + " B）" };
  }
  if (entry.localOffset + 30 > index.size) return { ok: false, error: "本地头越界：" + entry.name };
  const header = await httpRange(index.url, entry.localOffset, entry.localOffset + 29, options);
  if (!header.ok) return { ok: false, error: "读本地头失败：" + header.error };
  if (header.data.readUInt32LE(0) !== LOCAL_SIG) return { ok: false, error: "本地头签名不对：" + entry.name };
  const nameLen = header.data.readUInt16LE(26);
  const extraLen = header.data.readUInt16LE(28);
  const dataStart = entry.localOffset + 30 + nameLen + extraLen;
  if (dataStart + entry.compressedSize > index.size) return { ok: false, error: "条目数据越界：" + entry.name };
  const raw = await httpRange(index.url, dataStart, dataStart + entry.compressedSize - 1, options);
  if (!raw.ok) return { ok: false, error: "读条目数据失败：" + raw.error };
  let data: Buffer;
  try {
    data = entry.method === 0 ? raw.data : inflateRawSync(raw.data, { maxOutputLength: MAX_ENTRY_BYTES });
  } catch (error) {
    return { ok: false, error: "解压失败：" + entry.name + "（" + (error instanceof Error ? error.message : String(error)) + "）" };
  }
  if (data.length !== entry.uncompressedSize) {
    return { ok: false, error: "解压长度不符：" + entry.name + "（" + String(data.length) + " / " + String(entry.uncompressedSize) + "）" };
  }
  const actual = crc32Of(data);
  if (actual !== (entry.crc32 >>> 0)) {
    return { ok: false, error: "CRC 对不上：" + entry.name };
  }
  return { ok: true, data };
}

/**
 * 选出需要的条目：前缀匹配（目录）与精确匹配（根文件）。
 * 返回的条目 name 已去掉公共顶层目录，可直接当包内相对路径用。
 */
export function selectZipEntries(
  index: ZipHttpIndex,
  prefixes: string[],
  exactNames: string[] = [],
): { name: string; entry: ZipHttpEntry }[] {
  const picked: { name: string; entry: ZipHttpEntry }[] = [];
  for (const entry of index.entries) {
    const name = index.topDir !== "" && entry.name.startsWith(index.topDir) ? entry.name.slice(index.topDir.length) : entry.name;
    if (name.endsWith("/")) continue;
    if (exactNames.includes(name)) {
      picked.push({ name, entry });
      continue;
    }
    if (prefixes.some((prefix) => name.startsWith(prefix))) picked.push({ name, entry });
  }
  return picked;
}
