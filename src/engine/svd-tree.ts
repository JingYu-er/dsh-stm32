/**
 * SVD 外设树：把 assets/device/<family>/svd/<line>.json 读成「外设 → 寄存器 → 位域」。
 *
 * 为什么不解析 .svd：资源包里已经是预处理好的 JSON（`schema: "cmsis-svd-json"`），
 * 再引一个 XML 解析器只为重复劳动；这里只做「找对文件」与「裁剪成面板能吃的形状」。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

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
}

/** 从 .ioc 里取 MCU 型号（`Mcu.CPN`），取不到就返回空串。 */
export function readIocChip(projectDir: string): string {
  const ioc = join(projectDir, "demo.ioc");
  const alt = existsSync(ioc) ? ioc : "";
  if (alt === "") {
    try {
      const found = readdirSync(projectDir).find((name) => String(name).endsWith(".ioc"));
      if (found === undefined) return "";
      return readIocChipFile(join(projectDir, String(found)));
    } catch {
      return "";
    }
  }
  return readIocChipFile(alt);
}

function readIocChipFile(file: string): string {
  let text = "";
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return "";
  }
  const matched = /^Mcu\.CPN=(.+)$/mu.exec(text);
  return matched === null || matched[1] === undefined ? "" : matched[1].trim();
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
export function readSvdTree(projectDir: string, options: { peripheral?: string; register?: string } = {}): SvdTree {
  const chip = readIocChip(projectDir);
  const line = lineOfChip(chip);
  const empty = { ok: false, chip, line, family: "", peripherals: [] as SvdPeripheral[], message: "" };
  if (line === "") return { ...empty, message: "从 .ioc 里没读到型号（需要 Mcu.CPN）" };
  let file = "";
  try {
    file = svdPathFor(line);
  } catch {
    file = "";
  }
  if (file === "") return { ...empty, message: "资源包里没有 " + line + " 的 SVD（只覆盖内置的 21 族）" };
  let raw: { family?: string; peripherals?: Array<{ name?: string; baseAddress?: string | number; registers?: Array<{ name?: string; addressOffset?: string | number; size?: number; access?: string; fields?: Array<{ name?: string; bitOffset?: number; bitWidth?: number }> }> }> };
  try {
    raw = JSON.parse(readFileSync(file, "utf8")) as typeof raw;
  } catch (error) {
    return { ...empty, message: "SVD JSON 读不动：" + (error instanceof Error ? error.message : String(error)) };
  }
  const peripherals: SvdPeripheral[] = [];
  for (const item of raw.peripherals ?? []) {
    const name = typeof item.name === "string" ? item.name : "";
    if (name === "") continue;
    if (options.peripheral !== undefined && options.peripheral !== "" && options.peripheral !== name) continue;
    const base = Number(item.baseAddress ?? 0);
    const registers: SvdRegister[] = [];
    for (const reg of item.registers ?? []) {
      const regName = typeof reg.name === "string" ? reg.name : "";
      if (regName === "") continue;
      if (options.register !== undefined && options.register !== "" && options.register !== regName) continue;
      registers.push({
        name: regName,
        address: base + Number(reg.addressOffset ?? 0),
        size: Number(reg.size ?? 32),
        access: typeof reg.access === "string" ? reg.access : "read-write",
        fields: (reg.fields ?? [])
          .filter((field) => typeof field.name === "string")
          .map((field) => ({ name: String(field.name), bitOffset: Number(field.bitOffset ?? 0), bitWidth: Number(field.bitWidth ?? 1) })),
      });
    }
    peripherals.push({ name, baseAddress: base, registers });
  }
  return { ok: true, chip, line, family: typeof raw.family === "string" ? raw.family : "", peripherals, message: "" };
}
