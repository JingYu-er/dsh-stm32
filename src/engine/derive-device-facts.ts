/**
 * 从 ST 官方开放引脚数据与官方 CMSIS 设备仓派生出插件使用的芯片事实。
 *
 * 这里只做纯计算，不联网、不读写磁盘。上游文件的下载和缓存由 data-assets.ts 负责。
 * 事实不在本仓库里维护一份：型号与 Flash/RAM 来自 STM32_open_pin_data 的 MCU XML，
 * 容量档、启动文件、设备头来自 STMicroelectronics/cmsis-device-* 的文件清单，
 * F1 的逐档 RAM 来自该官方仓的链接脚本。
 */

export interface UpstreamMcuXml {
  /** STM32_open_pin_data 里的文件名（含 .xml）。 */
  readonly name: string;
  readonly text: string;
}

export interface DerivedChipFacts {
  readonly cpn: string;
  readonly line: string;
  readonly group: string;
  readonly packageName: string;
  readonly pinCount: number;
  readonly flashBytes: number;
  readonly ramBytes: number;
  readonly deviceId: string;
  readonly mcuName: string;
  readonly startup: string;
  readonly deviceHeader: string;
  readonly deviceDefine: string;
  readonly linkerRam?: { readonly origin: number; readonly sizeBytes: number; readonly region?: string };
}

export interface SkippedChip {
  readonly what: string;
  readonly reason: string;
}

export interface DeriveFamilyInput {
  /** F1 / F4 / L4+ / WBA 等族 id。 */
  readonly family: string;
  readonly mcus: readonly UpstreamMcuXml[];
  /** 官方 cmsis-device 仓的 POSIX 相对路径（不带前导 /）。 */
  readonly files: readonly string[];
  /** F1：文件名为 STM32F103XB_FLASH.ld 的官方链接脚本正文。 */
  readonly f1Linkers?: ReadonlyMap<string, string>;
}

export interface DeriveFamilyResult {
  readonly chips: readonly DerivedChipFacts[];
  readonly skipped: readonly SkippedChip[];
}

/** db/mcu 文件名：STM32F103C(8-B)Tx / STM32G431C(6-B)Tx / STM32F030C8Tx。 */
const MCU_FILE_PATTERN = /^STM32([A-Z])([0-9A-Z]{3,4})([A-Z])(?:\(([0-9A-Z]+(?:-[0-9A-Z]+)*)\)|([0-9A-Z]))([A-Z])x\.xml$/u;
const STARTUP_PATTERN = /^startup_stm32([a-z])([0-9a-z]{3,4})((?:x[0-9a-z])|(?:[0-9a-z]x))(_cm[0-9])?\.s$/u;
const PIN_COUNT_FALLBACK: Readonly<Record<string, number>> = { SO8N: 8, SO8: 8, TSSOP14: 14 };

function letterRank(letter: string): number {
  const upper = letter.toUpperCase();
  if (/^[0-9]$/u.test(upper)) return upper.charCodeAt(0) - 48;
  if (/^[A-Z]$/u.test(upper)) return upper.charCodeAt(0) - 65 + 10;
  return -1;
}

export function defineSuffix(group: string): string {
  if (group === "xx") return "xx";
  if (group.charAt(0) === "x") return "x" + group.charAt(1).toUpperCase();
  return group.charAt(0).toUpperCase() + group.charAt(1);
}

export function deriveChipName(family: string, line: string, group: string, deviceId: string): {
  startup: string;
  deviceHeader: string;
  deviceDefine: string;
} {
  const letter = family.charAt(0).toLowerCase();
  const lowerLine = line.toLowerCase();
  return {
    startup: "startup_stm32" + letter + lowerLine + group + ".s",
    deviceHeader: "stm32" + letter + lowerLine + group + ".h",
    deviceDefine: "STM32" + family.charAt(0).toUpperCase() + line + defineSuffix(group),
  };
}

function chooseGroup(family: string, line: string, letter: string, packageLetter: string, groupsByLine: ReadonlyMap<string, ReadonlySet<string>>): string | null {
  const groups = groupsByLine.get(line) ?? groupsByLine.get(line.toLowerCase());
  if (groups === undefined) return null;
  const direct = "x" + letter.toLowerCase();
  if (groups.has(direct)) return direct;
  if (groups.has("xx")) return "xx";
  const byPackage = packageLetter.toLowerCase() + "x";
  if (groups.has(byPackage)) return byPackage;
  const rank = letterRank(letter);
  if (rank < 0) return null;
  const singles = [...groups].filter((group) => /^x[0-9a-z]$/u.test(group) && group !== "xx").sort((a, b) => letterRank(a.charAt(1)) - letterRank(b.charAt(1)));
  for (const group of singles) {
    if (letterRank(group.charAt(1)) >= rank) return group;
  }
  void family;
  return null;
}

function linkerRamFor(family: string, line: string): { origin: number; sizeBytes: number; region?: string } | null | undefined {
  if (family === "H7") return { origin: 0x20000000, sizeBytes: 128 * 1024, region: "DTCM" };
  if (family === "U5") {
    const table: Record<string, number> = {
      "535": 256, "545": 256, "575": 768, "585": 768, "595": 2496, "599": 2496,
      "5A5": 2496, "5A9": 2496, "5F7": 2496, "5F9": 2496, "5G7": 2496, "5G9": 3008,
    };
    const kb = table[line.toUpperCase()];
    if (kb === undefined) return undefined;
    return { origin: 0x20000000, sizeBytes: kb * 1024, region: "SRAM" };
  }
  return null;
}

function parseF1Ram(text: string): number | null {
  const start = text.indexOf("MEMORY");
  if (start < 0) return null;
  const open = text.indexOf("{", start);
  const close = text.indexOf("}", open);
  if (open < 0 || close < 0) return null;
  const body = text.slice(open + 1, close).split("\n").filter((line) => !/^\s*(?:\*|\/\*|\/\/)/u.test(line)).join("\n");
  const pattern = /([A-Za-z_][A-Za-z0-9_]*)\s*(?:\([^)]*\))?\s*:\s*ORIGIN\s*=\s*(0x[0-9A-Fa-f]+|\d+)\s*,\s*LENGTH\s*=\s*(\d+)\s*([KMGkmg]?)\b/gu;
  for (const match of body.matchAll(pattern)) {
    if ((match[1] ?? "").toUpperCase() !== "RAM") continue;
    const unit = (match[4] ?? "").toUpperCase();
    const scale = unit === "K" ? 1024 : unit === "M" ? 1024 * 1024 : unit === "G" ? 1024 * 1024 * 1024 : 1;
    return Number.parseInt(match[3] ?? "", 10) * scale;
  }
  return null;
}

/**
 * 派生一个族的全部 CPN。认不出容量档、缺启动/设备头、缺 F1 RAM 的候选会进入 skipped，不猜。
 */
export function deriveFamilyChips(input: DeriveFamilyInput): DeriveFamilyResult {
  const groups: Array<{
    refName: string; packageName: string; line: string; packageLetter: string;
    letters: string[]; suffixLetter: string; flashKb: number[]; ramKb: number;
  }> = [];
  for (const item of input.mcus) {
    const match = MCU_FILE_PATTERN.exec(item.name);
    if (match === null) continue;
    const line = match[2] ?? "";
    const xmlFamily = /\bFamily="([^"]+)"/u.exec(item.text)?.[1] ?? "";
    const familyMatched = xmlFamily !== "" ? xmlFamily === "STM32" + input.family : (match[1] ?? "") + line.charAt(0) === input.family;
    if (!familyMatched) continue;
    groups.push({
      refName: /RefName="([^"]+)"/u.exec(item.text)?.[1] ?? item.name.slice(0, -4),
      packageName: /(?:^|\s)Package="([^"]+)"/u.exec(item.text)?.[1] ?? "",
      line,
      packageLetter: match[3] ?? "",
      letters: match[4] === undefined ? [match[5] ?? ""] : match[4].split("-"),
      suffixLetter: match[6] ?? "",
      flashKb: [...item.text.matchAll(/<Flash>(\d+)<\/Flash>/gu)].map((found) => Number(found[1])),
      ramKb: Number.parseInt(/<Ram>(\d+)<\/Ram>/u.exec(item.text)?.[1] ?? "", 10),
    });
  }

  const groupsByLine = new Map<string, Set<string>>();
  for (const file of input.files) {
    const name = file.split("/").pop() ?? "";
    if (!file.endsWith("/" + name)) continue;
    const match = STARTUP_PATTERN.exec(name);
    if (match === null) continue;
    const line = match[2] ?? "";
    const groupsForLine = groupsByLine.get(line) ?? new Set<string>();
    groupsForLine.add((match[3] ?? "").toLowerCase());
    groupsByLine.set(line, groupsForLine);
  }

  const f1Ram = new Map<string, number>();
  for (const [name, text] of input.f1Linkers ?? []) {
    const match = /^STM32F1(\d{2})(X[0-9A-Z]{1,2})_FLASH\.ld$/iu.exec(name);
    if (match === null) continue;
    const ram = parseF1Ram(text);
    if (ram !== null) f1Ram.set("1" + (match[1] ?? "") + ":" + (match[2] ?? "").toLowerCase(), ram);
  }

  const fileSet = new Set(input.files.map((file) => file.replace(/^\/+/u, "")));
  const chips: DerivedChipFacts[] = [];
  const skipped: SkippedChip[] = [];
  for (const group of groups) {
    for (const letter of group.letters) {
      const capacity = chooseGroup(input.family, group.line, letter, group.packageLetter, groupsByLine);
      if (capacity === null) {
        skipped.push({ what: group.refName + " 的容量字母 " + letter, reason: input.family + " 的 line " + group.line + " 没有匹配的启动文件档位" });
        continue;
      }
      const index = group.letters.indexOf(letter);
      const flashKb = group.flashKb.length === group.letters.length ? group.flashKb[index] : group.flashKb[0];
      if (flashKb === undefined) {
        skipped.push({ what: group.refName + " 的容量字母 " + letter, reason: "MCU XML 里没有 <Flash> 值" });
        continue;
      }
      const deviceId = "STM32" + input.family.charAt(0).toUpperCase() + group.line + group.packageLetter + letter + group.suffixLetter + "x";
      const cpn = deviceId.slice(0, -1) + "6";
      const naming = deriveChipName(input.family, group.line, capacity, deviceId);
      const startupPath = input.files.find((file) => file.endsWith("/Source/Templates/gcc/" + naming.startup)) ??
        (fileSet.has("Source/Templates/gcc/" + naming.startup) ? "Source/Templates/gcc/" + naming.startup : "");
      const headerPath = input.files.find((file) => file.endsWith("/Include/" + naming.deviceHeader)) ??
        (fileSet.has("Include/" + naming.deviceHeader) ? "Include/" + naming.deviceHeader : "");
      if (startupPath === "") {
        skipped.push({ what: cpn, reason: "官方 CMSIS 仓里没有启动文件 " + naming.startup });
        continue;
      }
      if (headerPath === "") {
        skipped.push({ what: cpn, reason: "官方 CMSIS 仓里没有设备头 " + naming.deviceHeader });
        continue;
      }
      const match = /(\d{2,3})/u.exec(group.packageName);
      const pinCount = match === null ? PIN_COUNT_FALLBACK[group.packageName] : Number(match[1]);
      if (pinCount === undefined) {
        skipped.push({ what: cpn, reason: "封装 " + group.packageName + " 里认不出引脚数" });
        continue;
      }
      const linkerRam = linkerRamFor(input.family, group.line);
      if (linkerRam === undefined) {
        skipped.push({ what: cpn, reason: input.family + " 的 line " + group.line + " 没收录连续 RAM 窗口" });
        continue;
      }
      let ramBytes = (Number.isFinite(group.ramKb) ? group.ramKb : 0) * 1024;
      if (input.family === "F1") {
        const fromLinker = f1Ram.get(group.line + ":" + capacity);
        if (fromLinker === undefined) {
          skipped.push({ what: cpn, reason: "官方 F1 链接脚本里没有 STM32F1" + group.line + capacity.toUpperCase() + "_FLASH.ld 的 RAM 值" });
          continue;
        }
        ramBytes = index === 0 && group.letters.length > 1 ? group.ramKb * 1024 : fromLinker;
      }
      chips.push({
        cpn, line: group.line, group: capacity, packageName: group.packageName, pinCount,
        flashBytes: flashKb * 1024, ramBytes, deviceId, mcuName: group.refName,
        startup: naming.startup, deviceHeader: naming.deviceHeader, deviceDefine: naming.deviceDefine,
        ...(linkerRam === null ? {} : { linkerRam }),
      });
    }
  }
  chips.sort((a, b) => (a.cpn < b.cpn ? -1 : a.cpn > b.cpn ? 1 : 0));
  return { chips, skipped };
}
