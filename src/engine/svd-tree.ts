/**
 * SVD 外设树：把 DFP 缓存或内置资源里的 SVD 读成「外设 → 寄存器 → 位域」。
 *
 * 数据源优先级：
 *   1. 已缓存的 DFP（stm32_dfp fetch 过）——最贴近芯片真实寄存器；
 *   2. 内置 JSON 资源（assets/device/<family>/svd/<line>.json）——离线兜底。
 *
 * SVD 本身是整族共享的，返回前统一按 CubeMX DB 的 MCU 事实裁剪。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { filterSvdDeviceByMcu, loadSvdForChip } from "../data/svd.js";

export { filterSvdPeripherals, svdPeripheralAvailable } from "../data/svd-filter.js";

export interface SvdField {
  name: string;
  bitOffset: number;
  bitWidth: number;
}

export interface SvdRegister {
  name: string;
  address: number;
  size: number;
  access: string;
  fields: SvdField[];
}

export interface SvdPeripheral {
  name: string;
  baseAddress: number;
  registers: SvdRegister[];
}

export interface SvdTree {
  ok: boolean;
  chip: string;
  line: string;
  family: string;
  peripherals: SvdPeripheral[];
  message: string;
  /** 数据源：dfp=已缓存 DFP；assets=内置 JSON；none=都没读到。 */
  source: "dfp" | "assets" | "none";
  /** 外设清单是否按本机 CubeMX DB 的 IP 事实裁剪过；none = 没找到 db，返回整族 SVD。 */
  filterSource: "db" | "none";
  /** 被裁掉、这颗芯片上不存在的外设名。 */
  hidden: string[];
}

/** .ioc 路径：优先 demo.ioc，否则工程根第一个 .ioc；找不到返回空串。 */
function iocFile(projectDir: string): string {
  const demo = join(projectDir, "demo.ioc");
  if (existsSync(demo)) return demo;
  try {
    const found = readdirSync(projectDir).find((name) => String(name).toLowerCase().endsWith(".ioc"));
    return found === undefined ? "" : join(projectDir, String(found));
  } catch {
    return "";
  }
}

function readIocValue(projectDir: string, key: string): string {
  const file = iocFile(projectDir);
  if (file === "") return "";
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return "";
  }
  const escaped = key.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const matched = new RegExp("^" + escaped + "=(.+)$", "mu").exec(text);
  return matched === null || matched[1] === undefined ? "" : matched[1].trim();
}

/** 从 .ioc 里取 MCU 型号（Mcu.CPN），取不到就返回空串。 */
export function readIocChip(projectDir: string): string {
  return readIocValue(projectDir, "Mcu.CPN");
}

/** .ioc 的 Mcu.Name（例如 STM32F103C(8-B)Tx）——CubeMX DB 的 MCU XML 文件名用它。 */
export function readIocMcuName(projectDir: string): string {
  return readIocValue(projectDir, "Mcu.Name");
}

/** 型号 → CMSIS 器件行号（STM32F103C8T6 → 103）。 */
export function lineOfChip(chip: string): string {
  const matched = /^STM32([A-Z])(\d{3})/u.exec(chip.toUpperCase());
  return matched === null || matched[2] === undefined ? "" : matched[2];
}

/** 资源包根：<插件>/assets/device（开发态与打包后同构）。 */
export function assetsRoot(): string {
  return join(fileURLToPath(new URL("../../", import.meta.url)), "assets", "device");
}

export function svdPathFor(line: string): string {
  const candidates: string[] = [];
  for (const dir of readdirSync(join(assetsRoot()))) {
    const file = join(assetsRoot(), dir, "svd", line + ".json");
    if (existsSync(file)) candidates.push(file);
  }
  return candidates[0] ?? "";
}

/** 读整棵树；寄存器/位域按需裁剪（面板一次展开一个外设也够用）。 */
export function readSvdTree(
  projectDir: string,
  options: { peripheral?: string; register?: string; env?: NodeJS.ProcessEnv } = {},
): SvdTree {
  const chip = readIocChip(projectDir);
  const line = lineOfChip(chip);
  const empty: SvdTree = {
    ok: false, chip, line, family: "", source: "none", peripherals: [], message: "", filterSource: "none", hidden: [],
  };
  if (line === "") return { ...empty, message: "从 .ioc 里没读到型号（需要 Mcu.CPN）" };

  const env = options.env ?? process.env;
  const loaded = loadSvdForChip(chip, env);
  if (loaded.device === null) {
    return { ...empty, message: loaded.failure === null ? loaded.note : loaded.failure.message };
  }

  const mcuName = readIocMcuName(projectDir);
  const filtered = mcuName === ""
    ? { device: loaded.device, hidden: [] as string[], filterSource: "none" as const }
    : filterSvdDeviceByMcu(loaded.device, mcuName, env);
  const device = filtered.device;

  const peripherals: SvdPeripheral[] = [];
  for (const item of device.peripherals) {
    if (options.peripheral !== undefined && options.peripheral !== "" && options.peripheral !== item.name) continue;
    const registers: SvdRegister[] = [];
    for (const reg of item.registers) {
      if (options.register !== undefined && options.register !== "" && options.register !== reg.name) continue;
      registers.push({
        name: reg.name,
        address: (item.baseAddress + reg.addressOffset) >>> 0,
        size: reg.size,
        access: reg.access,
        fields: reg.fields.map((field) => ({ name: field.name, bitOffset: field.bitOffset, bitWidth: field.bitWidth })),
      });
    }
    peripherals.push({ name: item.name, baseAddress: item.baseAddress, registers });
  }

  return {
    ok: true,
    chip,
    line: device.line,
    family: device.family,
    source: loaded.source,
    peripherals,
    message: "",
    filterSource: filtered.filterSource,
    hidden: filtered.hidden,
  };
}
