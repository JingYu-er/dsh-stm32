/**
 * ESP-IDF 环境发现与命令执行（Windows）。
 *
 * 工具链路径、编译器与环境变量以已安装的 ESP-IDF 为准：只在本文件定位官方
 * export.ps1 / idf.py，命令本身交给 IDF，不在插件里复刻构建或烧录算法。
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { runCapture } from "../subprocess-runner.js";
import type { RunOutcome } from "../subprocess-runner.js";
import type { SubprocessService } from "../../types.js";

export type EnvRecord = Record<string, string | undefined>;

export interface EspIdfLocation {
  readonly root: string;
  readonly idfPy: string;
  readonly exportScript: string;
  readonly installScript: string;
  readonly source: "explicit" | "IDF_PATH" | "discovered";
}

export interface EspIdfSearchFailure {
  readonly error: string;
  readonly candidates: readonly string[];
}

function isDirectory(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

export function isEspIdfRoot(root: string): boolean {
  return isDirectory(root) && existsSync(join(root, "tools", "idf.py")) && existsSync(join(root, "export.ps1"));
}

/** 只返回实际含 tools/idf.py 与 export.ps1 的根；显式路径无效时回退搜索并保留原因。 */
export function findEspIdf(explicit: string | undefined, env: EnvRecord = process.env): EspIdfLocation | EspIdfSearchFailure {
  const candidates: string[] = [];
  const add = (candidate: string | undefined): void => {
    if (candidate === undefined || candidate.trim() === "") return;
    const normalized = resolve(candidate);
    if (!candidates.includes(normalized)) candidates.push(normalized);
  };
  add(explicit);
  add(env["IDF_PATH"]);
  const home = env["USERPROFILE"] ?? homedir();
  for (const suffix of [
    ["D:\\", "Espressif", "esp-idf"],
    ["C:\\", "Espressif", "esp-idf"],
    [home, ".espressif", "frameworks", "esp-idf"],
    [home, "esp", "esp-idf"],
  ]) add(join(...suffix));

  for (const root of candidates) {
    if (!isEspIdfRoot(root)) continue;
    const source: EspIdfLocation["source"] = explicit !== undefined && resolve(explicit) === root
      ? "explicit"
      : env["IDF_PATH"] !== undefined && resolve(env["IDF_PATH"]) === root ? "IDF_PATH" : "discovered";
    return {
      root,
      idfPy: join(root, "tools", "idf.py"),
      exportScript: join(root, "export.ps1"),
      installScript: join(root, "install.ps1"),
      source,
    };
  }
  return {
    error: explicit !== undefined && explicit.trim() !== ""
      ? "指定的 ESP-IDF 目录无效（需要 tools/idf.py 与 export.ps1）：" + resolve(explicit)
      : "未找到 ESP-IDF。请安装 ESP-IDF 或传入 idfPath / 设置 IDF_PATH。",
    candidates,
  };
}

export function isFound(value: EspIdfLocation | EspIdfSearchFailure): value is EspIdfLocation {
  return "root" in value;
}

/** ESP32 自己的派生缓存，不与 STM32 的 ~/.dsh-stm32 混放。 */
export function esp32CacheRoot(env: EnvRecord = process.env): string {
  const override = env["DSH_ESP32_HOME"];
  return override !== undefined && override.trim() !== "" ? resolve(override) : join(env["USERPROFILE"] ?? homedir(), ".dsh-firmware", "esp32");
}

export function windowsPowerShellPath(env: EnvRecord = process.env): string {
  const root = env["SystemRoot"] ?? env["WINDIR"] ?? "C:\\Windows";
  return join(root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
}

/** 找到与 IDF 配套的工具环境：显式 IDF_TOOLS_PATH → 安装同级 espressif-tools → 默认 ~/.espressif。 */
export function findEspToolsPath(location: EspIdfLocation, env: EnvRecord = process.env): string | null {
  const candidates: string[] = [];
  const add = (path: string | undefined): void => {
    if (path !== undefined && path.trim() !== "") candidates.push(resolve(path));
  };
  add(env["IDF_TOOLS_PATH"]);
  add(join(dirname(location.root), "espressif-tools"));
  add(join(env["USERPROFILE"] ?? homedir(), ".espressif"));
  for (const candidate of candidates) {
    if (isDirectory(candidate) && existsSync(join(candidate, "idf-env.json"))) return candidate;
  }
  return null;
}

const exportedCache = new Map<string, { value: Record<string, string>; at: number }>();
const ENV_CACHE_TTL_MS = 30_000;

export function clearEspEnvironmentCache(): void {
  exportedCache.clear();
}

function parseJsonObject(text: string): Record<string, string> | null {
  const trimmed = text.trim();
  const start = trimmed.lastIndexOf("\n{");
  const json = start >= 0 ? trimmed.slice(start + 1) : trimmed;
  try {
    const value = JSON.parse(json) as unknown;
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    const result: Record<string, string> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (typeof item === "string") result[key] = item;
    }
    return result;
  } catch {
    return null;
  }
}

/**
 * 运行官方 export.ps1 并取回工具注入后的进程环境。
 * 仅读取环境，不执行构建；同一 root 的成功结果短暂缓存。
 */
export async function exportEspIdfEnvironment(
  subprocess: SubprocessService,
  location: EspIdfLocation,
  options: { signal?: AbortSignal; timeoutMs?: number; env?: EnvRecord } = {},
): Promise<{ ok: true; env: Record<string, string> } | { ok: false; error: string; outcome: RunOutcome }> {
  const toolsPath = findEspToolsPath(location, options.env ?? process.env);
  const cacheKey = location.root + "\0" + String(toolsPath ?? "");
  const cached = exportedCache.get(cacheKey);
  if (cached !== undefined && Date.now() - cached.at < ENV_CACHE_TTL_MS) return { ok: true, env: cached.value };
  const quote = (value: string): string => value.replaceAll("'", "''");
  const command = [
    "$ErrorActionPreference='Stop';",
    ". '" + quote(location.exportScript) + "' | Out-Null;",
    "$h=@{};",
    "foreach($k in [Environment]::GetEnvironmentVariables().Keys){$h[[string]$k]=[Environment]::GetEnvironmentVariable([string]$k)};",
    "$h | ConvertTo-Json -Compress",
  ].join(" ");
  const outcome = await runCapture(subprocess, {
    argv: [windowsPowerShellPath(options.env), "-NoLogo", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", command],
    cwd: location.root,
    timeoutMs: options.timeoutMs ?? 60_000,
    signal: options.signal,
    maxBytes: 4 * 1024 * 1024,
    env: toolsPath === null ? options.env : { ...(options.env ?? process.env), IDF_TOOLS_PATH: toolsPath },
  });
  if (outcome.exitCode !== 0 || outcome.spawnError !== null || outcome.timedOut) {
    return { ok: false, error: "加载 ESP-IDF 环境失败：" + (outcome.spawnError ?? (outcome.stderr.trim() || outcome.stdout.trim() || "export.ps1 非零退出")), outcome };
  }
  const env = parseJsonObject(outcome.stdout);
  if (env === null) return { ok: false, error: "export.ps1 未返回可解析的环境变量", outcome };
  if ((env["IDF_PATH"] ?? "").trim() === "") return { ok: false, error: "export.ps1 后 IDF_PATH 为空", outcome };
  if (idfPython(env) === null) return { ok: false, error: "ESP-IDF Python 环境尚未安装（export.ps1 后 IDF_PYTHON_ENV_PATH 无效），请运行 esp32_env_install。", outcome };
  exportedCache.set(cacheKey, { value: env, at: Date.now() });
  return { ok: true, env };
}

/** 在宿主继承环境上叠加 IDF 导出环境；供子进程直接调用 python/idf.py。 */
export function mergedEnvironment(exported: Record<string, string>, base: EnvRecord = process.env): Record<string, string | undefined> {
  return { ...base, ...exported };
}

/** IDF 管理的 Python；export.ps1 会注入 IDF_PYTHON_ENV_PATH。 */
export function idfPython(exported: Record<string, string>): string | null {
  const envRoot = exported["IDF_PYTHON_ENV_PATH"];
  if (envRoot === undefined || envRoot.trim() === "") return null;
  for (const candidate of [join(envRoot, "Scripts", "python.exe"), join(envRoot, "bin", "python")]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

export interface EspCommandOutcome extends RunOutcome {
  readonly display: string;
}

/** 用 IDF 自己的 Python 启动 idf.py，避免依赖被宿主 PATH 缓存的旧环境。 */
export async function runIdfPy(
  subprocess: SubprocessService,
  location: EspIdfLocation,
  exported: Record<string, string>,
  args: readonly string[],
  options: { cwd: string; timeoutMs?: number; signal?: AbortSignal; maxBytes?: number },
): Promise<EspCommandOutcome> {
  const python = idfPython(exported);
  const display = "idf.py " + args.join(" ");
  if (python === null) {
    return { exitCode: null, signal: null, stdout: "", stderr: "", timedOut: false, aborted: false, spawnError: "IDF_PYTHON_ENV_PATH 未指向可用的 Python 环境；请运行 esp32_env_install 或 ESP-IDF 的 install.ps1", display };
  }
  const outcome = await runCapture(subprocess, {
    argv: [python, location.idfPy, ...args],
    cwd: options.cwd,
    env: mergedEnvironment(exported),
    timeoutMs: options.timeoutMs ?? 120_000,
    signal: options.signal,
    maxBytes: options.maxBytes ?? 4 * 1024 * 1024,
  });
  return { ...outcome, display };
}

export function espIdfVersionText(root: string): string | null {
  try {
    const cmake = readFileSync(join(root, "tools", "cmake", "version.cmake"), "utf8");
    const major = /set\(IDF_VERSION_MAJOR\s+(\d+)/u.exec(cmake)?.[1];
    const minor = /set\(IDF_VERSION_MINOR\s+(\d+)/u.exec(cmake)?.[1];
    const patch = /set\(IDF_VERSION_PATCH\s+(\d+)/u.exec(cmake)?.[1];
    return major !== undefined && minor !== undefined && patch !== undefined ? "v" + major + "." + minor + "." + patch : null;
  } catch {
    return null;
  }
}

export function findExecutableInPath(exported: Record<string, string>, names: readonly string[]): string | null {
  const pathValue = exported["PATH"] ?? exported["Path"] ?? "";
  for (const dir of pathValue.split(delimiter)) {
    if (dir.trim() === "") continue;
    for (const name of names) {
      const file = join(dir, name);
      if (existsSync(file)) return file;
    }
  }
  return null;
}
