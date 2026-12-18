/**
 * 附加符号提供器：JSON 变量清单或链接器 .map 文件。
 *
 * 不猜芯片与类型：JSON 必须显式给出 name/address（或 addressHex），map 文件只取地址符号，
 * 按 32 位无符号整数占位，使用者需在 JSON 里补充真实类型与大小。
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

import type { MonitorScalarKind, MonitorSymbol, MonitorSymbolImage, MonitorSymbolProvider } from "./types.js";

const SCALAR_KINDS: MonitorScalarKind[] = ["u8", "i8", "u16", "i16", "u32", "i32", "u64", "i64", "f32", "f64", "bool"];

function parseAddress(item: Record<string, unknown>): number | null {
  const address = Number(item.address);
  if (Number.isFinite(address) && address >= 0) return address;
  const hex = typeof item.addressHex === "string" ? item.addressHex.trim() : "";
  if (/^0x[0-9a-fA-F]+$/u.test(hex)) return Number.parseInt(hex.slice(2), 16);
  return null;
}

export function parseJsonSymbolsText(text: string): { pointerSize: 4 | 8; endian: "little" | "big"; symbols: MonitorSymbol[] } {
  const parsed = JSON.parse(text) as unknown;
  const file = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : {};
  const list = Array.isArray(file.symbols) ? file.symbols : (Array.isArray(parsed) ? parsed : []);
  if (list.length === 0) throw new Error("JSON 变量清单为空：需要 symbols 数组");
  const pointerSize: 4 | 8 = file.pointerSize === 8 ? 8 : 4;
  const endian: "little" | "big" = file.endian === "big" ? "big" : "little";
  const seen = new Set<string>();
  const symbols: MonitorSymbol[] = [];
  for (const raw of list) {
    if (raw === null || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const name = typeof item.name === "string" ? item.name.trim() : "";
    const address = parseAddress(item);
    if (name === "" || address === null) continue;
    const scalarKind = SCALAR_KINDS.includes(item.scalarKind as MonitorScalarKind) ? item.scalarKind as MonitorScalarKind : "u32";
    const size = Number.isInteger(Number(item.size)) && Number(item.size) > 0 ? Math.min(8, Math.floor(Number(item.size))) : 4;
    const addressHex = "0x" + address.toString(16).padStart(pointerSize * 2, "0");
    const key = name + "@" + addressHex;
    if (seen.has(key)) continue;
    seen.add(key);
    const bitSize = Number.isInteger(Number(item.bitSize)) && Number(item.bitSize) > 0 ? Math.min(size * 8, Math.floor(Number(item.bitSize))) : undefined;
    const bitOffset = bitSize === undefined ? undefined : Math.max(0, Math.floor(Number(item.bitOffset) || 0));
    symbols.push({
      id: typeof item.id === "string" && item.id.trim() !== "" ? item.id.trim() : name,
      name,
      address,
      addressHex,
      size,
      typeName: typeof item.typeName === "string" && item.typeName.trim() !== "" ? item.typeName.trim() : scalarKind,
      kind: "scalar",
      scalarKind,
      ...(bitSize === undefined ? {} : { bitOffset, bitSize }),
      selectable: true,
    });
  }
  if (symbols.length === 0) throw new Error("JSON 变量清单里没有有效变量（需要 name + address/addressHex）");
  symbols.sort((left, right) => left.address - right.address || left.name.localeCompare(right.name));
  return { pointerSize, endian, symbols };
}

export function parseMapSymbolsText(text: string): MonitorSymbol[] {
  const symbols: MonitorSymbol[] = [];
  const seen = new Set<string>();
  for (const line of text.split(/\r?\n/u)) {
    const match = /^\s*(?:0x)?([0-9a-fA-F]{8,16})\s+([A-Za-z_][A-Za-z0-9_.$]*)\s*$/u.exec(line);
    if (match === null) continue;
    const address = Number.parseInt(match[1] ?? "", 16);
    const name = match[2] ?? "";
    if (!Number.isFinite(address) || name === "" || seen.has(name)) continue;
    seen.add(name);
    symbols.push({
      id: name,
      name,
      address,
      addressHex: "0x" + address.toString(16).padStart(8, "0"),
      size: 4,
      typeName: "u32 (map)",
      kind: "scalar",
      scalarKind: "u32",
      selectable: true,
    });
  }
  if (symbols.length === 0) throw new Error("map 文件里没有找到 地址 + 符号名 的行");
  return symbols;
}

export const jsonSymbolsProvider: MonitorSymbolProvider = {
  id: "json-symbols",
  label: "JSON / map 符号表",
  async locate(projectDir: string): Promise<string | null> {
    const json = join(projectDir, ".dsh-stm32", "monitor-symbols.json");
    if (existsSync(json)) return json;
    const map = join(projectDir, ".dsh-stm32", "monitor-symbols.map");
    if (existsSync(map)) return map;
    return null;
  },
  async load(filePath: string): Promise<MonitorSymbolImage> {
    const info = statSync(filePath);
    const text = readFileSync(filePath, "utf8");
    const base = {
      provider: "json-symbols",
      elfPath: filePath,
      elfMtimeMs: info.mtimeMs,
      elfSize: info.size,
    };
    if (/\.map$/iu.test(filePath)) {
      return { ...base, pointerSize: 4, endian: "little", symbols: parseMapSymbolsText(text) };
    }
    const parsed = parseJsonSymbolsText(text);
    return { ...base, pointerSize: parsed.pointerSize, endian: parsed.endian, symbols: parsed.symbols };
  },
};

