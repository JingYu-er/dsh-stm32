/**
 * 用户级探针选择：状态页选择的探针（按 key）对烧录、调试、寄存器读取、Monitor、RTT 等所有入口生效。
 * key 为空串表示自动选择；文件不存在或损坏时按自动选择处理。
 */

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";

import { configReadingDisabled, toolchainConfigPath } from "./toolchain-config.js";
import { envText as envValue, homeDir, toPosixPath as toPosix } from "./user-paths.js";

export interface ProbeSelection {
  /** 选中的探针 key；空串表示自动选择。 */
  key: string;
  /** 选中时的展示名称，用于探针不在线时的提示。 */
  label: string;
}

export function probeSelectionPath(env: Record<string, string | undefined> = process.env): string {
  const override = envValue(env, "DSH_STM32_PROBE_SELECTION");
  if (override !== "") return isAbsolute(override) ? override : toPosix(homeDir(env) + "/" + override);
  const configPath = toolchainConfigPath(env);
  return toPosix(dirname(configPath) + "/probe-selection.json");
}

export function readProbeSelection(env: Record<string, string | undefined> = process.env): ProbeSelection {
  if (configReadingDisabled(env)) return { key: "", label: "" };
  try {
    const text = readFileSync(probeSelectionPath(env), "utf8");
    const raw: unknown = JSON.parse(text);
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return { key: "", label: "" };
    const record = raw as Record<string, unknown>;
    return {
      key: typeof record["key"] === "string" ? record["key"].trim() : "",
      label: typeof record["label"] === "string" ? record["label"].trim() : "",
    };
  } catch {
    return { key: "", label: "" };
  }
}

export function writeProbeSelection(
  selection: ProbeSelection,
  env: Record<string, string | undefined> = process.env,
): { ok: boolean; path: string; error: string } {
  const path = probeSelectionPath(env);
  const body = JSON.stringify({ key: selection.key.trim(), label: selection.label.trim() }, null, 2) + "\n";
  const tmpPath = path + ".tmp-" + String(process.pid) + "-" + randomBytes(4).toString("hex");
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(tmpPath, body, "utf8");
    renameSync(tmpPath, path);
    return { ok: true, path, error: "" };
  } catch (error) {
    try {
      if (existsSync(tmpPath)) unlinkSync(tmpPath);
    } catch {
      // 清理失败不影响主错误
    }
    return { ok: false, path, error: "写探针选择失败：" + (error instanceof Error ? error.message : String(error)) };
  }
}
