/**
 * probe-rs 后端（M1 只做 RTT）。
 *
 * 实测（v0.32.0）：`probe-rs attach --chip STM32F103C8 --scan-region ram <elf>` 能把 RTT 当文本行
 * 打到 stdout；自动识别芯片在本机失败，所以 chip 必须显式给（从 .ioc 的 Mcu.CPN 或面板输入）。
 * 与 openocd 的 RTT 一样，最终只是「字节来源」——这里把 stdout 文本按行喂进 hrt 桶。
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { pushWaveText, resetWave } from "./wave-bridge.js";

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

/** `probe-rs --version`：能跑就算可用，版本号只用于显示。 */
export async function probeRsAvailability(): Promise<{ available: boolean; version: string }> {
  const result = spawnSync("probe-rs", ["--version"], { encoding: "utf8", timeout: 8000, windowsHide: true });
  const text = String(result.stdout ?? "") + String(result.stderr ?? "");
  const version = (text.match(/probe-rs\s+([\d.]+)/u) ?? [])[1] ?? "";
  return { available: result.status === 0, version };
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

export function probeRsStatus(): ProbeRsState & { versionNote: string } {
  return { ...state, versionNote: "probe-rs 只做 RTT；断点/变量/栈仍走 OpenOCD" };
}

/** 起 `probe-rs attach`，把 stdout 按行推进波形总线（source=rtt）。 */
export async function startProbeRsRtt(options: { chip: string; elf?: string; projectDir?: string }): Promise<ProbeRsState> {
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
  child = spawn("probe-rs", ["attach", "--chip", chip, "--scan-region", "ram", elf], { windowsHide: true });
  state.pid = child.pid ?? 0;
  let carry = "";
  const onData = (chunk: Buffer) => {
    state.bytes += chunk.length;
    carry += chunk.toString("utf8");
    const parts = carry.split(/\r?\n/u);
    carry = parts.pop() ?? "";
    for (const line of parts) {
      const text = line.replace(/\s+$/u, "");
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
