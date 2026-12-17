/**
 * 工程 openocd.cfg 的运行时接口覆盖。
 *
 * 生成的 openocd.cfg 里会写死一条 interface；用户换探针（例如 DAPLink → ST-Link）
 * 后 OpenOCD 会因 interface 不匹配直接连不上。OpenOCD 本身一次只能配置一种 adapter，
 * 所以不在 cfg 里堆多个 interface，而是在每次启动 OpenOCD 前按当前 USB 实见探针
 * 生成一份运行时副本，只替换 interface 行，target / transport / speed 等设置保持原样。
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** 探针接口覆盖后的工程配置。 */
export interface PreparedOpenOcdConfig {
  /** 实际交给 OpenOCD 的配置路径；没改写时就是原路径。 */
  path: string;
  /** 给用户看的说明；没改写时为空串。 */
  note: string;
  /** 实际使用的 interface 配置；没改写时为空串。 */
  interfaceConfig: string;
}

/** 作为 OpenOCD 命令行参数追加探针序列号（工程配置里则由 rewrite 写入）。 */
export function adapterSerialArgs(serial: string): string[] {
  const value = serial.trim().replace(/"/gu, "");
  return value === "" ? [] : ["-c", "adapter serial \"" + value + "\""];
}

/**
 * 把配置文本中的 interface source 行替换成指定接口。
 * 只处理 `source [find interface/...]`；找不到这行时保持原文不动，避免误改手写配置。
 */
export function rewriteOpenOcdInterface(text: string, interfaceConfig: string, adapterSerial = ""): { text: string; rewritten: boolean } {
  const iface = interfaceConfig.trim();
  if (iface === "") return { text, rewritten: false };
  const interfaceLine = /^[ \t]*source[ \t]+\[find[ \t]+interface\/[^\]\r\n]+\][^\r\n]*$/mu;
  let replaced = false;
  let hasTransport = false;
  const lines: string[] = [];
  for (const line of text.split(/\r?\n/u)) {
    if (interfaceLine.test(line)) {
      if (!replaced) {
        lines.push("source [find " + iface + "]");
        replaced = true;
      } else {
        // 手写配置里出现多个 interface 行时只保留第一条；否则运行时覆盖后仍会冲突。
        lines.push("# dsh-stm32: ignored duplicate interface: " + line.trim());
      }
      continue;
    }
    lines.push(line);
    if (/^[ \t]*transport[ \t]+select[ \t]+/u.test(line)) hasTransport = true;
  }
  if (!replaced) return { text, rewritten: false };
  const index = lines.findIndex((line) => line.includes("source [find " + iface + "]"));
  if (/jlink/iu.test(iface) && !hasTransport && index >= 0) {
    lines.splice(index + 1, 0, "transport select swd");
  }
  const serial = adapterSerial.trim();
  if (serial !== "") {
    const serialLine = "adapter serial \"" + serial.replace(/"/gu, "") + "\"";
    const where = lines.findIndex((line) => line.includes("source [find " + iface + "]"));
    if (where >= 0) lines.splice(where + 1, 0, serialLine);
  }
  return { text: lines.join("\n"), rewritten: true };
}

/** 为当前探针生成运行时 openocd 配置；写入失败或没有 interface 行时回退原配置。 */
export function prepareProjectOpenOcdConfig(
  projectDir: string,
  configPath: string,
  interfaceConfig: string,
  adapterSerial = "",
): PreparedOpenOcdConfig {
  const interfaceName = interfaceConfig.trim();
  if (interfaceName === "") return { path: configPath, note: "", interfaceConfig: "" };
  try {
    const original = readFileSync(configPath, "utf8");
    const rewritten = rewriteOpenOcdInterface(original, interfaceName, adapterSerial);
    if (!rewritten.rewritten) return { path: configPath, note: "", interfaceConfig: "" };
    const tmpDir = join(projectDir, ".dsh-stm32", "tmp");
    mkdirSync(tmpDir, { recursive: true });
    const safeName = interfaceName.replace(/\.cfg$/iu, "").replace(/[^a-zA-Z0-9_.-]/gu, "_");
    const runtimePath = join(tmpDir, "openocd." + safeName + ".cfg");
    writeFileSync(runtimePath, rewritten.text, "utf8");
    return {
      path: runtimePath,
      note: "探针实见后自动覆盖 openocd.cfg 的 interface：" + interfaceName,
      interfaceConfig: interfaceName,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { path: configPath, note: "无法生成探针运行时配置（继续使用工程 openocd.cfg）：" + message, interfaceConfig: "" };
  }
}
