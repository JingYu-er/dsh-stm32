/**
 * probe-rs 后端：调试/烧录主路径（首批只验 DAPLink）+ RTT 字节来源。
 *
 * 实测（v0.32.0）：`gdb --reset-halt` 能停在复位、命中 main 断点；`download --verify --reset`
 * 能在 F103C8T6 上完成写入与校验；`attach --scan-region ram` 能把 RTT 当文本行打到 stdout。
 * 芯片名必须从 .ioc 的 Mcu.CPN 去封装后缀得到，不维护手写型号表。
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pushWaveText, resetWave } from "./wave-bridge.js";
import { readIocCpn } from "./breakpoints.js";

export interface ProbeRsState {
  active: boolean;
  chip: string;
  elf: string;
  pid: number;
  bytes: number;
  lines: number;
  error: string;
  startedAt: number;
}

const state: ProbeRsState = { active: false, chip: "", elf: "", pid: 0, bytes: 0, lines: 0, error: "", startedAt: 0 };
let child: ChildProcess | undefined;

/** 找 probe-rs：环境变量 > PATH > 插件自己的 bin 目录 > 常见安装位置。 */
export function resolveProbeRsBinary(env: NodeJS.ProcessEnv = process.env): string {
  const explicit = typeof env.DSH_STM32_PROBE_RS === "string" ? env.DSH_STM32_PROBE_RS.trim() : "";
  if (explicit !== "" && existsSync(explicit)) return explicit;
  const local = typeof env.LOCALAPPDATA === "string" ? env.LOCALAPPDATA : "";
  const home = typeof env.USERPROFILE === "string" ? env.USERPROFILE : "";
  const candidates = [
    local === "" ? "" : join(local, "dsh-stm32", "bin", "probe-rs.exe"),
    local === "" ? "" : join(local, "Programs", "probe-rs", "probe-rs.exe"),
    home === "" ? "" : join(home, ".cargo", "bin", "probe-rs.exe"),
  ].filter((item) => item !== "" && existsSync(item));
  if (candidates.length > 0) return String(candidates[0]);
  return "probe-rs";
}

/** `probe-rs --version`：能跑就算可用，版本号只用于显示。 */
export async function probeRsAvailability(): Promise<{ available: boolean; version: string; binary: string }> {
  const binary = resolveProbeRsBinary();
  const result = spawnSync(binary, ["--version"], { encoding: "utf8", timeout: 8000, windowsHide: true });
  const text = String(result.stdout ?? "") + String(result.stderr ?? "");
  const version = (text.match(/probe-rs\s+([\d.]+)/u) ?? [])[1] ?? "";
  return { available: result.status === 0 && result.error === undefined, version, binary };
}

/** 在工程 build 目录里找最新的 .elf（两级目录下的第一个 elf）。 */
export function findElf(projectDir: string): string {
  const build = join(projectDir, "build");
  if (!existsSync(build)) return "";
  const found: string[] = [];
  for (const name of readdirSync(build, { withFileTypes: true })) {
    if (name.isDirectory() !== true) continue;
    const dir = join(build, name.name);
    for (const file of readdirSync(dir, { withFileTypes: false })) {
      if (String(file).endsWith(".elf")) found.push(join(dir, String(file)));
    }
  }
  return found.length === 0 ? "" : String(found[found.length - 1]);
}


export interface ProbeRsPreflight {
  ok: boolean;
  reason: string;
  binary: string;
  version: string;
  chip: string;
  cpn: string;
  probeText: string;
  dapLink: boolean;
  probeSelector: string;
}

interface ChipListCache {
  at: number;
  binary: string;
  names: string[];
}

let chipListCache: ChipListCache | null = null;
const CHIP_LIST_TTL_MS = 10 * 60_000;

/** probe-rs 芯片名缓存：chip list 是静态表，启动时没必要每次都跑。 */
function probeRsChipNames(binary: string): string[] {
  const now = Date.now();
  if (chipListCache !== null && chipListCache.binary === binary && now - chipListCache.at < CHIP_LIST_TTL_MS) {
    return chipListCache.names;
  }
  const result = spawnSync(binary, ["chip", "list"], { encoding: "utf8", timeout: 15_000, windowsHide: true });
  const names = String(result.stdout ?? "")
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter((line) => /^[A-Za-z0-9_]+$/u.test(line));
  chipListCache = { at: now, binary, names };
  return names;
}

/**
 * .ioc 的 Mcu.CPN 是带封装/温度后缀的订货号（STM32F103C8T6），
 * probe-rs 的 target 名是去后缀的型号（STM32F103C8）。这里只做可证明的前缀匹配，
 * 不维护「封装字母 → 型号」手写表。
 */
export function resolveProbeRsChip(projectDir: string, binary = resolveProbeRsBinary()): { ok: boolean; chip: string; cpn: string; reason: string } {
  const cpn = readIocCpn(projectDir);
  if (cpn === "") return { ok: false, chip: "", cpn, reason: "工程 .ioc 里没有 Mcu.CPN，无法确定 probe-rs 目标芯片" };
  const names = probeRsChipNames(binary);
  if (names.length === 0) return { ok: false, chip: "", cpn, reason: "probe-rs chip list 为空或执行失败" };
  const chosen = chooseProbeRsChip(cpn, names);
  return chosen.ok ? { ok: true, chip: chosen.chip, cpn, reason: "" } : { ok: false, chip: "", cpn, reason: chosen.reason };
}

/** probe-rs list：返回原始文本与是否看见 CMSIS-DAP/DAPLink。 */
function probeRsList(binary: string): { text: string; count: number; dapLink: boolean } {
  const result = spawnSync(binary, ["list"], { encoding: "utf8", timeout: 10_000, windowsHide: true });
  const text = String(result.stdout ?? "") + String(result.stderr ?? "");
  const count = (text.match(/^\[\d+\]:/gmu) ?? []).length;
  return { text, count, dapLink: /CMSIS-DAP|DAPLink/iu.test(text) };
}


/** 从 probe-rs 的芯片表里选目标：精确匹配优先，否则取 CPN 的最长前缀。 */
export function chooseProbeRsChip(cpn: string, names: readonly string[]): { ok: boolean; chip: string; reason: string } {
  const part = String(cpn ?? "").trim();
  if (part === "") return { ok: false, chip: "", reason: "工程 .ioc 里没有 Mcu.CPN，无法确定 probe-rs 目标芯片" };
  if (names.includes(part)) return { ok: true, chip: part, reason: "" };
  const candidates = names
    .filter((name) => name.length >= 7 && part.startsWith(name))
    .sort((left, right) => right.length - left.length);
  if (candidates.length > 0) return { ok: true, chip: String(candidates[0]), reason: "" };
  return { ok: false, chip: "", reason: "probe-rs 芯片表里找不到 " + part + " 对应的 target" };
}

/** probe-rs list 文本里的第一行探针描述（UI 与烧录 notes 共用）。 */
export function probeRsProbeLabel(text: string): string {
  const line = String(text ?? "").split(/\r?\n/u).map((item) => item.trim()).find((item) => /^\[\d+\]:/u.test(item));
  return line ?? "";
}

/** probe-rs gdb 的参数：与手测命令保持同一套开关。 */
export function buildProbeRsGdbArgs(options: {
  binary: string;
  chip: string;
  port: number;
  elfPath?: string;
  reset?: "none" | "halt" | "run";
  adapterSpeed?: number;
  probeSelector?: string;
}): string[] {
  const argv = [
    options.binary, "gdb", "--chip", options.chip, "--protocol", "swd", "--non-interactive",
    "--gdb-connection-string", "127.0.0.1:" + String(options.port),
  ];
  if (options.reset !== "none") argv.push("--reset-halt");
  if (options.adapterSpeed !== undefined) argv.push("--speed", String(options.adapterSpeed));
  if (options.probeSelector !== undefined && options.probeSelector !== "") argv.push("--probe", options.probeSelector);
  if (options.elfPath !== undefined && options.elfPath !== "") argv.push(options.elfPath);
  return argv;
}

/** probe-rs download 的参数：始终 --verify；reset 只在需要运行的时候加。 */
export function buildProbeRsDownloadArgs(options: {
  binary: string;
  chip: string;
  elfPath: string;
  runAfterReset?: boolean;
  probeSelector?: string;
}): string[] {
  const argv = [
    options.binary, "download", "--chip", options.chip, "--protocol", "swd", "--non-interactive", "--verify",
  ];
  if (options.runAfterReset !== false) argv.push("--reset");
  if (options.probeSelector !== undefined && options.probeSelector !== "") argv.push("--probe", options.probeSelector);
  argv.push(options.elfPath);
  return argv;
}

/** 预检：能跑、有芯片名、有探针；auto 只把 CMSIS-DAP/DAPLink 当本轮的 probe-rs 主路径。 */
export async function probeRsPreflight(projectDir: string, probeSelector = ""): Promise<ProbeRsPreflight> {
  const availability = await probeRsAvailability();
  const empty = { ok: false, binary: availability.binary, version: availability.version, chip: "", cpn: "", probeText: "", dapLink: false, probeSelector };
  if (!availability.available) return { ...empty, reason: "未安装 probe-rs（DSH_STM32_PROBE_RS 或 %LOCALAPPDATA%/dsh-stm32/bin/probe-rs.exe）" };
  const chip = resolveProbeRsChip(projectDir, availability.binary);
  if (!chip.ok) return { ...empty, cpn: chip.cpn, reason: chip.reason };
  const probes = probeRsList(availability.binary);
  if (probes.count === 0) return { ...empty, chip: chip.chip, cpn: chip.cpn, probeText: probes.text.trim(), reason: "probe-rs 没有发现探针" };
  if (probeSelector !== "") {
    const parts = probeSelector.split(":");
    const serial = parts.length >= 3 ? parts[2] ?? "" : "";
    if (serial !== "" && !probes.text.toLowerCase().includes(serial.toLowerCase())) {
      return { ...empty, chip: chip.chip, cpn: chip.cpn, probeText: probes.text.trim(), reason: "probe-rs 没有发现所选探针（序列号 " + serial + "）" };
    }
  }
  return {
    ok: true, reason: "", binary: availability.binary, version: availability.version,
    chip: chip.chip, cpn: chip.cpn, probeText: probes.text.trim(), dapLink: probes.dapLink, probeSelector,
  };
}

export function probeRsStatus(): ProbeRsState & { versionNote: string } {
  return { ...state, versionNote: "probe-rs 可作调试/烧录主后端；不支持 trace 与 OpenOCD 的 monitor 语义" };
}

/** 起 `probe-rs attach`，把 stdout 按行推进波形总线（source=rtt）。 */
export async function startProbeRsRtt(options: { chip: string; elf?: string; projectDir?: string; probeSelector?: string }): Promise<ProbeRsState> {
  if (state.active) stopProbeRsRtt();
  const chip = String(options.chip ?? "").trim();
  const elf = String(options.elf ?? "").trim() !== "" ? String(options.elf) : options.projectDir ? findElf(String(options.projectDir)) : "";
  if (chip === "") {
    state.error = "probe-rs 需要显式芯片名（例如 STM32F103C8），自动识别在本机不可用";
    return probeRsStatus();
  }
  if (elf === "" || existsSync(elf) !== true) {
    state.error = "找不到 .elf：先构建一次，或在面板里给出路径";
    return probeRsStatus();
  }
  resetWave("rtt");
  state.active = true;
  state.chip = chip;
  state.elf = elf;
  state.bytes = 0;
  state.lines = 0;
  state.error = "";
  state.startedAt = Date.now();
  const attachArgs = ["attach", "--chip", chip, "--scan-region", "ram"];
  if (options.probeSelector !== undefined && options.probeSelector !== "") attachArgs.push("--probe", options.probeSelector);
  attachArgs.push(elf);
  child = spawn(resolveProbeRsBinary(), attachArgs, { windowsHide: true });
  state.pid = child.pid ?? 0;
  let carry = "";
  const onData = (chunk: Buffer) => {
    state.bytes += chunk.length;
    carry += chunk.toString("utf8");
    const parts = carry.split(/\r?\n/u);
    carry = parts.pop() ?? "";
    for (const line of parts) {
      const text = line.replace(/^\d{2}:\d{2}:\d{2}\.\d{3}:\s*/u, "").replace(/\s+$/u, "");
      if (text === "") continue;
      state.lines += 1;
      pushWaveText(text + "\n", "rtt");
    }
  };
  child.stdout?.on("data", onData);
  child.stderr?.on("data", (chunk: Buffer) => {
    const text = chunk.toString("utf8").trim();
    if (/error|failed|not found/iu.test(text)) state.error = text.slice(0, 200);
  });
  child.on("exit", (code) => {
    if (state.active === true) state.error = "probe-rs 退出（code=" + String(code ?? "?") + "）" + (state.error === "" ? "" : "：" + state.error);
    state.active = false;
    child = undefined;
  });
  return probeRsStatus();
}

export function stopProbeRsRtt(): ProbeRsState {
  if (child !== undefined) {
    try {
      child.kill();
    } catch {
      /* 已退出 */
    }
    child = undefined;
  }
  state.active = false;
  return probeRsStatus();
}
