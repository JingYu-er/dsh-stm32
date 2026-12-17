/**
 * L2：doctor —— 回答"为什么现在跑不起来"。
 *
 * 只读：探工具链版本、找有没有残留的调试进程占着探针、看 gdb 端口是否被占、
 * 找构建目录与 .elf、把 .ioc 里的致命告警（例如没启用 Serial Wire）汇总成阻塞项。
 * 不烧录、不生成、不写工程。
 */

import { createConnection } from "node:net";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

import { deriveChipPinTable, findMcuDbDir } from "../data/chips.js";
import type { ChipPinSource } from "../data/chips.js";
import { familyProfileOf, chooseOpenocdTarget, type OpenocdTargetChoice } from "../data/family.js";
import { normalizePinName } from "../data/pin-name.js";
import { describeSearchScope, discoverInstalls, discoveryDisabled, resolveSearchConfig } from "../data/search-roots.js";
import { readProbeSelection } from "../data/probe-selection.js";
import { resolveF1Chip } from "../data/stm32f1.js";
import type { F1Chip } from "../data/stm32f1.js";
import type { SubprocessService } from "../types.js";
import { detectBuildDir, findElf } from "./build.js";
import { CUBEMX_CMAKE_REL, deviceDefineFromStartup, isDeviceDefine, listStartupFiles } from "./cmake-sources.js";
import { findIocFile } from "./generate.js";
import { summarizeIoc } from "./ioc.js";
import { buildTargets, probeAll } from "./probe.js";
import type { ProbeResult } from "./probe.js";
import { runCapture } from "./subprocess-runner.js";

export interface DoctorRequest {
  projectDir: string;
  binDirs?: string[];
  cubeMxRoots?: string[];
  /** gdb 端口，默认 3333（与 flash/debug 一致）。 */
  port?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  onProgress?: (line: string) => void;
}

export interface DoctorProcess {
  name: string;
  pid: number;
}

/** USB/探针形态诊断的结论（④：区分"没插"与"这台机器根本没有 USB"）。 */
export type UsbDiagnosis = {
  kind: "no-usb" | "no-dap" | "driver-error" | "ok" | "unknown";
  /** 按 VID:PID 认出的探针清单（2026-11-08 教训：只报"有 DAP"会把 ST-Link 说成 CMSIS-DAP）。 */
  probes: DetectedProbe[];
  /** 逐个 USB 设备实例（含序列号/位置），多探针选择使用这份清单。 */
  probeDetails?: DetectedProbe[];
  detail: string;
};

/**
 * 解析 `pnputil /enum-devices /connected` 的输出，回答"这台机器上 USB 是什么形态"。
 *
 * 为什么要分级：云服务器（阿里云 ECS）物理上没有 USB 口，无论用户怎么插线都进不来探针；
 * 这和"没插板 / 线只供电 / 驱动没装 / 被占"是四种完全不同的回答，混成一句"找不到探针"
 * 会让用户白折腾。诊断只读、失败不阻塞（unknown 也会给一句手查指引）。
 */
/** 一把 USB 探针：VID:PID 实测值 + 类型 + 展示名（型号后缀能拿到就带上）。 */
export interface DetectedProbe {
  vid: string;
  pid: string;
  /** st-link | jlink | cmsis-dap | daplink | ch341-serial | unknown */
  kind: string;
  label: string;
  /** 父设备实例的序列号；带 & 的总线路径不算序列号。 */
  serial?: string;
  location?: string;
  /** 多探针选择的稳定 key（kind:serial 或 kind:location）。 */
  key?: string;
}

/** pnputil 里的一条 USB 设备实例。 */
export interface ProbeInstance {
  vid: string;
  pid: string;
  serial: string;
  location: string;
  instanceId: string;
  isInterface: boolean;
}

/** `USB\VID_C251&PID_F001\ABCDEF` → {vid,pid,serial,location}。 */
export function parseProbeInstances(text: string): ProbeInstance[] {
  const out: ProbeInstance[] = [];
  const seen = new Set<string>();
  for (const matched of text.matchAll(/USB\\VID_([0-9A-Fa-f]{4})&PID_([0-9A-Fa-f]{4})(&MI_[0-9A-Fa-f]{2})?\\([^\s"']+)/giu)) {
    const vid = (matched[1] ?? "").toLowerCase();
    const pid = (matched[2] ?? "").toLowerCase();
    const iface = (matched[3] ?? "").toUpperCase();
    const suffix = (matched[4] ?? "").trim();
    const instanceId = "USB\\VID_" + vid.toUpperCase() + "&PID_" + pid.toUpperCase() + iface + "\\" + suffix;
    if (seen.has(instanceId)) continue;
    seen.add(instanceId);
    const isPath = suffix.includes("&");
    out.push({
      vid,
      pid,
      serial: isPath ? "" : suffix,
      location: isPath ? suffix : "",
      instanceId,
      isInterface: iface !== "",
    });
  }
  return out;
}

/** ST-LINK 全系 VID_0483 的这些 PID（openocd interface/stlink.cfg 的 hla_vid_pid 实测同一张表）。 */
const STLINK_PIDS = new Set(["3744", "3748", "374b", "374d", "374e", "374f", "3752", "3753", "3754"]);
/**
 * SEGGER 的 USB VID（J-Link / J-Trace 全系共用，PID 随型号变：靠 VID 认，不列举 PID）。
 * openocd 的 interface/jlink.cfg 只有 `adapter driver jlink`——没有 vid_pid 表、也不选 transport，
 * 所以 J-Link 必须由调用方追加 `-c "transport select swd"`（否则默认 jtag，SWD 目标连不上）。
 */
const SEGGER_VID = "1366";

/**
 * 从 pnputil 输出解析所有 USB 设备的 VID:PID 并分类。
 * 只依赖 ASCII（USB\VID_xxxx&PID_yyyy），中文系统的本地化字段不参与匹配（历史教训）。
 */
export function parseProbeVidPid(text: string): DetectedProbe[] {
  const out: DetectedProbe[] = [];
  const seen = new Set<string>();
  for (const m of text.matchAll(/USB\\VID_([0-9A-Fa-f]{4})&PID_([0-9A-Fa-f]{4})/gi)) {
    const vid = (m[1] ?? "").toLowerCase();
    const pid = (m[2] ?? "").toLowerCase();
    const key = vid + ":" + pid;
    if (seen.has(key)) continue;
    seen.add(key);
    let kind = "unknown";
    let label = "USB 设备 " + key;
    if (vid === "0483") {
      if (STLINK_PIDS.has(pid)) { kind = "st-link"; label = "ST-Link（VID:PID " + key + "）"; }
      else { kind = "unknown"; label = "ST 设备 " + key + "（不在 ST-LINK PID 表，多半是串口/DFU）"; }
    } else if (vid === SEGGER_VID) { kind = "jlink"; label = "J-Link（VID:PID " + key + "，SEGGER）"; }
    else if (vid === "0d28") { kind = "cmsis-dap"; label = "CMSIS-DAP（VID:PID " + key + "）"; }
    else if (vid === "c251") { kind = "daplink"; label = "DAPLink（VID:PID " + key + "，走 CMSIS-DAP 协议）"; }
    else if (vid === "1a86") { kind = "ch341-serial"; label = "CH341 串口桥（VID:PID " + key + "，不是 SWD 探针）"; }
    out.push({ vid, pid, kind, label });
  }
  return out;
}

/** 实见探针 → openocd 该用哪个 interface 配置。ST-LINK 优先（官方探针，且 hla 与 cmsis-dap 互斥）。 */
export function preferredInterfaceConfig(probes: DetectedProbe[]): { cfg: string; why: string } {
  if (probes.some((p) => p.kind === "st-link")) {
    return { cfg: "interface/stlink-dap.cfg", why: "USB 里实见 ST-LINK（0483:37xx）；走 dapdirect 而不是 hla——C0/U0 这类新族的 target 脚本用的是 swj-dp.tcl 那一套，hla 会报 transport 不支持" };
  }
  if (probes.some((p) => p.kind === "jlink")) {
    return { cfg: "interface/jlink.cfg", why: "USB 里实见 SEGGER J-Link（1366:xxxx）；openocd 的 jlink 驱动默认选 jtag，SWD 目标必须再跟一条 -c \"transport select swd\"" };
  }
  if (probes.some((p) => p.kind === "cmsis-dap" || p.kind === "daplink")) return { cfg: "interface/cmsis-dap.cfg", why: "USB 里实见 CMSIS-DAP/DAPLink" };
  return { cfg: "interface/cmsis-dap.cfg", why: "没认出已知探针，维持历史默认 cmsis-dap" };
}

export function isSwdProbe(probe: DetectedProbe): boolean {
  return probe.kind === "st-link" || probe.kind === "jlink" || probe.kind === "cmsis-dap" || probe.kind === "daplink";
}

function classifyProbeId(vid: string, pid: string): { kind: string; label: string } {
  let kind = "unknown";
  let label = "USB 设备 " + vid + ":" + pid;
  if (vid === "0483") {
    if (STLINK_PIDS.has(pid)) { kind = "st-link"; label = "ST-Link（VID:PID " + vid + ":" + pid + "）"; }
    else { kind = "unknown"; label = "ST 设备 " + vid + ":" + pid + "（不在 ST-LINK PID 表，多半是串口/DFU）"; }
  } else if (vid === SEGGER_VID) { kind = "jlink"; label = "J-Link（VID:PID " + vid + ":" + pid + "，SEGGER）"; }
  else if (vid === "0d28") { kind = "cmsis-dap"; label = "CMSIS-DAP（VID:PID " + vid + ":" + pid + "）"; }
  else if (vid === "c251") { kind = "daplink"; label = "DAPLink（VID:PID " + vid + ":" + pid + "，走 CMSIS-DAP 协议）"; }
  else if (vid === "1a86") { kind = "ch341-serial"; label = "CH341 串口桥（VID:PID " + vid + ":" + pid + "，不是 SWD 探针）"; }
  return { kind, label };
}

/** 逐个 USB 父设备实例解析探针（同一 VID:PID 的两个探针也能区分）。 */
export function parseProbeDetails(text: string): DetectedProbe[] {
  const instances = parseProbeInstances(text);
  const parentKeys = new Set(instances.filter((item) => !item.isInterface).map((item) => item.vid + ":" + item.pid));
  const seenKeys = new Set<string>();
  const out: DetectedProbe[] = [];
  const add = (instance: ProbeInstance): void => {
    const info = classifyProbeId(instance.vid, instance.pid);
    const baseKey = info.kind + ":" + (instance.serial !== "" ? instance.serial : instance.location !== "" ? instance.location : instance.vid + ":" + instance.pid);
    let key = baseKey;
    let n = 1;
    while (seenKeys.has(key)) {
      n += 1;
      key = baseKey + "#" + String(n);
    }
    seenKeys.add(key);
    out.push({
      vid: instance.vid, pid: instance.pid, kind: info.kind, label: info.label,
      serial: instance.serial, location: instance.location, key,
    });
  };
  for (const instance of instances) {
    if (!instance.isInterface) add(instance);
  }
  const emittedDeviceKeys = new Set(out.map((probe) => probe.vid + ":" + probe.pid));
  for (const instance of instances) {
    if (!instance.isInterface) continue;
    if (parentKeys.has(instance.vid + ":" + instance.pid)) continue;
    if (emittedDeviceKeys.has(instance.vid + ":" + instance.pid)) continue;
    emittedDeviceKeys.add(instance.vid + ":" + instance.pid);
    add(instance);
  }
  return out;
}

/** 自动模式选中的具体探针：沿用 interface 优先级，同类型取枚举到的第一个。 */
export function pickAutoProbe(probes: DetectedProbe[]): DetectedProbe | null {
  if (probes.length === 0) return null;
  const preferred = preferredInterfaceConfig(probes).cfg;
  return probes.find((probe) => preferredInterfaceConfig([probe]).cfg === preferred) ?? probes[0] ?? null;
}

export function diagnoseUsb(pnputilText: string): UsbDiagnosis {
  const probeDetails = parseProbeDetails(pnputilText);
  // 不依赖本地化字段名（中文系统的 pnputil 字段名是 GBK，读出来是乱码）：
  // 只要任意一行里出现 USB\VID_、USB\ROOT_HUB、或 VID_xxxx&PID 形态的 USB 实例，
  // 就认定这台机器有 USB 控制器/设备；纯 ASCII 部分不受编码影响。
  const hasUsbController =
    /USB\\(?:VID_|ROOT_HUB|VID\w{4}&PID)/iu.test(pnputilText) ||
    /\\USB\\/u.test(pnputilText);
  const probes = parseProbeVidPid(pnputilText);
  const swdProbes = probes.filter((p) => p.kind === "st-link" || p.kind === "jlink" || p.kind === "cmsis-dap" || p.kind === "daplink");
  // CH341/CH340 串口桥：2a 扩表的历史契约——"板载探针走串口透传"的形态真实存在，算在线；
  // 但该文件不是 SWD 驱动，不参与 interface 选择（preferredInterfaceConfig 同样不识别）。
  const serialBridges = probes.filter((p) => p.kind === "ch341-serial");
  const hasDriverProblem = /(?:Problem Code|问题代码)\s*[:：]?\s*(?:1[0-9]|2[0-8]|3[0-9]|4[0-3]|5[0-2])/iu.test(pnputilText);
  const list = swdProbes.map((p) => p.label).join("、");
  if (!hasUsbController) {
    return {
      kind: "no-usb",
      probes,
      probeDetails,
      detail:
        "系统里枚举不到任何 USB 控制器：这台机器多半是云服务器/虚拟机，物理上没有 USB 口，" +
        "插线、换线、装驱动都解决不了。要么换一台有 USB 的物理机，要么用 USB over IP（usbipd/USBIP）把探针从别的机器转发过来" +
        "（注意 SWD 对延迟敏感，转发方案只建议实验用）。",
    };
  }
  if ((swdProbes.length > 0 || serialBridges.length > 0) && hasDriverProblem) {
    const jlink = swdProbes.some((p) => p.kind === "jlink");
    return {
      kind: "driver-error",
      probes,
      probeDetails,
      detail: "能看到探针/桥设备（" + (list || serialBridges.map((p) => p.label).join("、")) + "）但驱动状态异常（Problem Code 非 0）：" +
        (jlink
          ? "J-Link 必须装 SEGGER 的 USB 驱动（J-Link 安装器里选 USB Driver；现代探针用 WinUSB，老探针要 legacy 驱动），只装 OpenOCD 不够；"
          : "") +
        "设备管理器里重装/回退驱动（CMSIS-DAP 与 ST-Link 走 WinUSB/HID 通用驱动即可）。",
    };
  }
  if (swdProbes.length > 0) {
    // 文案必须报出具体类型：ST-Link 说成 CMSIS-DAP 会让人写错 openocd interface（2026-11-08 实测教训）
    const iface = preferredInterfaceConfig(swdProbes);
    return { kind: "ok", probes, probeDetails, detail: "探针在线：" + list + "；openocd 应用 " + iface.cfg + "。" };
  }
  if (serialBridges.length > 0) {
    return {
      kind: "ok",
      probes,
      probeDetails,
      detail: "USB 里只有串口桥（" + serialBridges.map((p) => p.label).join("、") + "）：串口烧录/bootloader 通路可用；" +
        "若指望 SWD，需要探针本身（ST-LINK / J-Link / CMSIS-DAP / DAPLink）出现在枚举里，或板载 DAP 的 USB 口接好。",
    };
  }
  return {
    kind: "no-dap",
    probes,
    probeDetails,
    detail:
      "有 USB 控制器但没看到 SWD 探针（ST-LINK 0483:3744-54 / J-Link 1366 / CMSIS-DAP 0D28 / DAPLink C251）" +
      (probes.length > 0 ? "；看到的其他 USB 设备：" + probes.map((p) => p.label).join("、") : "") +
      "：检查探针有没有插好（有的线只能供电不能传数据）、板上调试器的跳线/开关位置、以及 BOOT0 是否接错（BOOT0=1 会进系统 bootloader，SWD 不响应）。",
  };
}

export async function usbDiagnosis(subprocess: SubprocessService, signal?: AbortSignal): Promise<UsbDiagnosis> {
  // 只读枚举；pnputil 不存在（旧系统）或被组策略拦截时返回 unknown，诊断异常不得导致 doctor 失败。
  try {
    const outcome = await runCapture(subprocess, {
      argv: ["pnputil", "/enum-devices", "/connected"],
      timeoutMs: 10_000,
      maxBytes: 2 * 1024 * 1024,
      ...(signal === undefined ? {} : { signal }),
    });
    if (outcome.spawnError !== null || outcome.exitCode !== 0) {
      return {
        kind: "unknown",
        probes: [],
        detail: "跑不了 pnputil /enum-devices（" +
          (outcome.spawnError !== null ? outcome.spawnError : "退出码 " + String(outcome.exitCode)) +
          "），无法判断 USB/探针形态；可在设备管理器里人工核对。",
      };
    }
    return diagnoseUsb(outcome.stdout + "\n" + outcome.stderr);
  } catch (error) {
    return {
      kind: "unknown",
      probes: [],
      detail: "USB/探针诊断异常终止（" + (error instanceof Error ? error.message : String(error)) + "），可忽略；设备管理器里人工核对。",
    };
  }
}

/**
 * 引擎各处（flash / debug / regs / 会话）回退 interface 的统一入口。
 *
 * 刻意**不做模块级缓存**：第一版把 60 s 的结果缓存在模块里，同进程连烧两颗不同芯片时
 * 第二颗会拿到第一颗的探针结论（重试方向还会因此算反），测试里表现为用例互相污染。
 * 现在一次工具调用只探一次（调用方自己复用返回值），跨调用永远重新看。
 */
export async function liveProbeChoice(
  subprocess: SubprocessService,
  signal?: AbortSignal,
  projectDir = "",
): Promise<{
  cfg: string;
  why: string;
  probes: DetectedProbe[];
  swdProbes: DetectedProbe[];
  allSwdProbes: DetectedProbe[];
  selectedProbe: DetectedProbe | null;
  selectedKey: string;
  selectionMode: "auto" | "manual";
  selectionError: string;
  adapterSerial: string;
}> {
  const usb = await usbDiagnosis(subprocess, signal);
  const allSwd = (usb.probeDetails ?? usb.probes).filter(isSwdProbe);
  const selection = readProbeSelection(projectDir);
  let selected: DetectedProbe | null = null;
  let selectionError = "";
  if (selection.key !== "") {
    selected = allSwd.find((probe) => probe.key === selection.key) ?? null;
    if (selected === null) {
      selectionError = "已选择的探针不在线：" + (selection.label === "" ? selection.key : selection.label) + "。请在调试台状态页重新选择探针或改为自动选择。";
    } else if ((selected.serial ?? "") === "" && allSwd.length > 1) {
      selectionError = "已选择的探针缺少序列号，无法在多探针环境中确定设备：" + selected.label + "。请只保留同类型的一只探针，或选择有序列号的探针。";
    }
  } else {
    selected = pickAutoProbe(allSwd);
  }
  const swd = selected === null ? [] : [selected];
  const pref = preferredInterfaceConfig(swd);
  return {
    ...pref,
    probes: usb.probes,
    swdProbes: swd,
    allSwdProbes: allSwd,
    selectedProbe: selected,
    selectedKey: selected?.key ?? "",
    selectionMode: selection.key !== "" ? "manual" : "auto",
    selectionError,
    adapterSerial: selected?.serial ?? "",
  };
}

/**
 * interface 配置决定的额外 openocd 参数（插在 interface 与 target 之间）。
 *
 * 只有 J-Link 需要：interface/jlink.cfg 不选 transport，openocd 会默认 jtag，
 * 结果是「No J-Link device found」或者连上了却读不到 SWD 目标。其余 interface
 * 自带 transport（cmsis-dap 走 dapdirect_swd、stlink-dap 同理），多写一条反而报错。
 */
export function openocdTransportArgs(interfaceConfig: string): string[] {
  return /jlink/iu.test(interfaceConfig) ? ["-c", "transport select swd"] : [];
}

/** probe-rs 的 --probe 标识：VID:PID[:序列号]。 */
export function probeSelectorFor(probe: DetectedProbe | null | undefined): string {
  if (probe === null || probe === undefined) return "";
  const serial = probe.serial !== undefined ? probe.serial.trim() : "";
  return probe.vid.toUpperCase() + ":" + probe.pid.toUpperCase() + (serial === "" ? "" : ":" + serial);
}

/** 探测结果压成「能干什么」的四项能力（只由 found 决定，与 required 无关）。 */
export interface Capabilities {
  build: boolean;
  /** 有任何一条烧录后端可用（openocd 或 CubeProgrammer）。 */
  flash: boolean;
  debug: boolean;
  generate: boolean;
  /** 两个烧录后端分开报：只有 CubeProgrammer 时能烧 ST-LINK，但不能调试、也覆盖不了非 ST 探针。 */
  flashOpenocd: boolean;
  flashCubeProgrammer: boolean;
  /** 调试服务端只有 openocd 这一条腿。 */
  debugOpenocd: boolean;
  /** 语言服务：悬停/跳转/诊断/补全，依赖 clangd。 */
  lsp: boolean;
}

export interface DoctorReport {
  ok: boolean;
  projectDir: string;
  message: string;
  durationMs: number;
  missingRequired: string[];
  tools: ProbeResult[];
  /** 四项能力：以前由 stm32_doctor 报，现在并进 doctor（同一个 probeAll 结果，没必要两个工具各查一遍）。 */
  capabilities: Capabilities;
  /** 装什么、按什么顺序装、装完怎么自检。 */
  recommendations: string[];
  /** 工具链/CubeMX 的搜索范围（报「明明装了却找不到」时看这个）。 */
  searched: string[];
  processes: DoctorProcess[];
  port: number;
  portBusy: boolean;
  buildDir: string;
  elfPath: string;
  elfSize: number;
  iocPath: string;
  iocWarnings: string[];
  /** USB/探针形态诊断（④）：no-usb / no-dap / driver-error / ok / unknown。 */
  usb: UsbDiagnosis;
  blockers: string[];
  notes: string[];
}

export function capabilitiesOf(tools: ProbeResult[]): Capabilities {
  const found = new Set(tools.filter((tool) => tool.found).map((tool) => tool.id));
  const has = (id: string): boolean => found.has(id);
  const flashOpenocd = has("openocd");
  const flashCubeProgrammer = has("cubeprogrammer");
  return {
    build: has("gcc") && has("cmake") && has("ninja"),
    flash: flashOpenocd || flashCubeProgrammer,
    debug: flashOpenocd && has("gdb"),
    generate: has("cubemx") && has("cubemx-java"),
    flashOpenocd,
    flashCubeProgrammer,
    debugOpenocd: flashOpenocd,
    lsp: has("clangd"),
  };
}


/**
 * 检查本机 openocd 安装里有没有这族要用的 target 脚本。
 *
 * 不能只凭「openocd 在 PATH 里」就说能烧：xpack / 精简发行版可能只带 interface、
 * 不带 target；插件内置脚本（C0/U0）也要确认模板文件真的在包里。找不到 scripts
 * 根目录时返回空串（无法判断，不误报）。
 */
function openocdTargetProblem(openocdPath: string, choice: OpenocdTargetChoice): string {
  if (choice.error !== "") return choice.error;
  const target = choice.targetConfig.trim();
  if (target === "") return "";
  if (target.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(target)) {
    return existsSync(target) ? "" : "插件内置的 openocd target 脚本不存在：" + target;
  }
  const base = dirname(openocdPath);
  const roots = [
    join(base, "..", "share", "openocd", "scripts"),
    join(base, "..", "..", "share", "openocd", "scripts"),
    join(base, "scripts"),
  ];
  const root = roots.find((candidate) => existsSync(candidate));
  if (root === undefined) return "";
  return existsSync(join(root, ...target.split("/"))) ? "" : "本机 openocd 缺少 " + target;
}

export function recommendationsOf(tools: ProbeResult[], missingRequired: string[], capabilities: Capabilities): string[] {
  const lines: string[] = [];
  const missing = tools.filter((tool) => tool.required && !tool.found);
  if (missing.length === 0) {
    lines.push(
      "必需组件齐全：" + (capabilities.build ? "可以编译" : "但编译还缺组件") + "；" +
        (capabilities.flashOpenocd
          ? "openocd 可以烧录"
          : capabilities.flashCubeProgrammer
            ? "只有 CubeProgrammer 可烧录（仅 ST-LINK，不能调试）"
            : "烧录还缺后端（openocd 或 STM32CubeProgrammer）") + "；" +
        (capabilities.debug ? "可以烧录并调试" : "调试还缺 openocd+gdb") +
        (capabilities.lsp ? "；语言服务可用" : "；语言服务缺 clangd（不影响编译与烧录）") +
        "。",
    );
  } else {
    lines.push("缺 " + missingRequired.join("、") + "。按下面的顺序装，装一项就少一项：");
    for (const item of missing) {
      const step = item.install[0] ?? item.hint;
      lines.push(item.label + "：" + step + "（自检：" + item.verify + "）");
    }
    lines.push("如需安装，回复「装 gcc」「装 openocd」或「把缺的都装上」，将按上面的命令在本机安装，安装完成后再次运行 stm32_doctor 复测；也可自行安装后再次运行。");
  }
  // gdb/openocd 不再恒为 required（仅编译的机器不应被这两个组件拦截），但缺失时需明确说明影响的功能。
  const gdb = tools.find((item) => item.id === "gdb");
  if (!capabilities.flashOpenocd) {
    const openocd = tools.find((item) => item.id === "openocd");
    if (!capabilities.flash) {
      lines.push("烧录没有可用后端：openocd 与 CubeProgrammer 都没找到。只编译不受影响；要烧录至少装一个。");
      if (openocd !== undefined) lines.push("openocd：" + (openocd.install[0] ?? openocd.hint) + "（自检：" + openocd.verify + "）");
    } else {
      lines.push("烧录只能使用 CubeProgrammer：该后端只认 ST-LINK，DAPLink/J-Link 与非 ST 探针仍需 openocd。");
    }
  }
  if (!capabilities.debug) {
    if (!capabilities.flashOpenocd) {
      lines.push("调试用不了：调试服务端只有 openocd，CubeProgrammer 不能替代。");
    } else if (gdb !== undefined && !gdb.found) {
      lines.push("调试还缺 GDB（能烧录、不能 F5）：" + (gdb.install[0] ?? gdb.hint) + "（自检：" + gdb.verify + "）");
    }
  }
  const cubeMx = tools.find((item) => item.id === "cubemx");
  const cubeMxJava = tools.find((item) => item.id === "cubemx-java");
  if (cubeMx !== undefined && !cubeMx.found) {
    lines.push("CubeMX 是可选的：不影响编译、烧录、调试和改 USER CODE，只影响建工程（stm32_project_create）与改 .ioc 后的重新生成（stm32_generate）。要建工程时再装，步骤见上面 cubemx / cubemx-java 两条。");
  } else if (cubeMx !== undefined && cubeMx.found && cubeMxJava !== undefined && !cubeMxJava.found) {
    lines.push("CubeMX 装上了但找不到内置 JRE：无头生成（stm32_generate / stm32_project_create）会失败，建议用官网安装包重装一次（只拷 exe 不够）。");
  }
  return lines;
}

/** 会占着探针/端口的进程名（小写比较）。 */
const PROBE_PROCESS_NAMES = ["openocd.exe", "gdb-multiarch.exe", "arm-none-eabi-gdb.exe", "stm32cubemx.exe"];

/** 解析 `tasklist /NH /FO CSV` 的输出，只留下关心的进程。 */
export function parseTasklistCsv(text: string, wanted: string[] = PROBE_PROCESS_NAMES): DoctorProcess[] {
  const wantedLower = new Set(wanted.map((name) => name.toLowerCase()));
  const seen = new Set<string>();
  const found: DoctorProcess[] = [];
  for (const line of text.split(/\r?\n/u)) {
    const match = /^"([^"]+)","([^"]+)"/u.exec(line.trim());
    if (match === null) continue;
    const name = match[1] ?? "";
    const pidText = (match[2] ?? "").replace(/[^0-9]/gu, "");
    if (pidText === "") continue;
    if (!wantedLower.has(name.toLowerCase())) continue;
    const key = name.toLowerCase() + ":" + pidText;
    if (seen.has(key)) continue;
    seen.add(key);
    found.push({ name, pid: Number(pidText) });
  }
  return found;
}

/** 端口上有没有人在监听。 */
export function checkPortBusy(port: number, timeoutMs = 600): Promise<boolean> {
  return new Promise<boolean>((resolvePort) => {
    const socket = createConnection({ host: "127.0.0.1", port });
    const finish = (busy: boolean): void => {
      socket.removeAllListeners();
      socket.destroy();
      resolvePort(busy);
    };
    socket.setTimeout(timeoutMs, () => finish(false));
    socket.once("connect", () => finish(true));
    socket.once("error", () => finish(false));
  });
}

// ── 芯片 ↔ 启动文件 ↔ 设备宏 ↔ 链接脚本 ↔ .elf 的一致性 ─────────────────────
//
// 换芯片最容易漏的四处：工程根还是旧启动文件、cmake 源清单里还是旧设备宏、
// 链接脚本 MEMORY 还是旧容量、产物早就超出 Flash。这四处任何一处不自洽，
// 现象均为"编译通过、烧录后运行异常"，因此 doctor 需对这些项两两核对一遍。
// 分级：会让固件直接跑不起来的进 blockers，只是浪费/可疑的进 notes。

/** 链接脚本 MEMORY 里的容量（字节）；没写或写成算式时对应字段为 null。 */
export interface LinkerMemory {
  ramBytes: number | null;
  flashBytes: number | null;
}

/** Gnu ld 的容量写法：20K / 0x5000 / 65536 / 64M；带 +/- 的算式不猜，返回 null。 */
function parseByteLength(raw: string): number | null {
  const matched = /^(0x[0-9a-f]+|\d+)\s*(k|m)?$/iu.exec(raw.trim());
  if (matched === null) return null;
  const literal = matched[1] ?? "";
  const base = literal.toLowerCase().startsWith("0x") ? Number.parseInt(literal, 16) : Number.parseInt(literal, 10);
  if (!Number.isFinite(base)) return null;
  const unit = (matched[2] ?? "").toLowerCase();
  if (unit === "k") return base * 1024;
  if (unit === "m") return base * 1024 * 1024;
  return base;
}

/**
 * 从链接脚本读 MEMORY 的 RAM/FLASH 容量。
 *
 * 只认 MEMORY 行（`RAM (xrw) : ORIGIN = 0x20000000, LENGTH = 20K`）。
 * `LENGTH = 20K - 1` 这类算式返回 null：算错了不如说不知道。
 */
export function parseLinkerMemory(text: string): LinkerMemory {
  const out: LinkerMemory = { ramBytes: null, flashBytes: null };
  const withoutComments = text.replace(/\/\*[\s\S]*?\*\//gu, " ").replace(/\/\/[^\n]*/gu, " ");
  const regionRe = /^[ \t]*([A-Za-z_][\w.]*)\s*(?:\([^)]*\))?\s*:\s*ORIGIN\s*=\s*[^,\n]+,\s*LENGTH\s*=\s*([^,\n;]+)/gmu;
  for (const matched of withoutComments.matchAll(regionRe)) {
    const region = (matched[1] ?? "").toUpperCase();
    const bytes = parseByteLength(matched[2] ?? "");
    if (bytes === null) continue;
    if (region.includes("RAM")) {
      if (out.ramBytes === null) out.ramBytes = bytes;
    } else if (region.includes("FLASH")) {
      if (out.flashBytes === null) out.flashBytes = bytes;
    }
  }
  return out;
}

/** cmake 源清单里的 STM32 设备宏（`set(MX_Defines_Syms ... STM32F103xB ...)` 那一行）。 */
export function deviceDefinesIn(cmakeText: string): string[] {
  // 去掉注释，并把 -DSTM32F103xB 这种带 -D 的写法还原成裸宏名（-D 紧贴 S 会顶住左边界）。
  const withoutComments = cmakeText.replace(/#[^\n]*/gu, " ").replace(/-D(?=STM32[A-Z]\d{3}[A-Za-z])/gu, " ");
  const out: string[] = [];
  for (const token of withoutComments.match(/(?<![A-Za-z0-9_])STM32[A-Z]\d{3}[A-Za-z][A-Za-z0-9]?(?![A-Za-z0-9_])/gu) ?? []) {
    if (!isDeviceDefine(token)) continue;
    if (!out.includes(token)) out.push(token);
  }
  return out;
}

function kib(bytes: number): string {
  return String(Math.round((bytes / 1024) * 10) / 10) + " KiB";
}

/**
 * ELF 里真正要烧进 Flash 的字节数：只算 p_paddr 落在 F1 Flash 区间（0x08000000 起 1 MiB）的 PT_LOAD。
 *
 * 为什么不用文件大小：开了 -g3 的工程 .elf 里塞着几百 KiB 调试信息，文件大小和 Flash 占用能差一个数量级，
 * 拿文件大小判"超 Flash"会在正经工程上误报。看不懂 program header 时返回 null，调用方退回文件大小并说明。
 */
export function elfFlashBytes(elfPath: string): number | null {
  let buf: Buffer;
  try {
    buf = readFileSync(elfPath);
  } catch {
    return null;
  }
  if (buf.length < 52) return null;
  if (buf[0] !== 0x7f || buf[1] !== 0x45 || buf[2] !== 0x4c || buf[3] !== 0x46) return null;
  const isElf32 = buf[4] === 1;
  if (buf[4] !== 1 && buf[4] !== 2) return null;
  if (buf[5] !== 1) return null; // ARM 目标一律小端
  const u16 = (at: number): number => buf.readUInt16LE(at);
  const u32 = (at: number): number => buf.readUInt32LE(at);
  const u64 = (at: number): number => Number(buf.readBigUInt64LE(at));
  const phoff = isElf32 ? u32(28) : u64(32);
  const phentsize = isElf32 ? u16(42) : u16(54);
  const phnum = isElf32 ? u16(44) : u16(56);
  if (phoff <= 0 || phentsize === 0 || phnum === 0) return null;
  const flashBase = 0x08000000;
  const flashTop = flashBase + 1024 * 1024;
  let total = 0;
  let seen = false;
  for (let index = 0; index < phnum; index += 1) {
    const at = phoff + index * phentsize;
    if (at + phentsize > buf.length) break;
    if (u32(at) !== 1) continue; // PT_LOAD
    const paddr = isElf32 ? u32(at + 12) : u64(at + 24);
    const filesz = isElf32 ? u32(at + 16) : u64(at + 32);
    if (paddr < flashBase || paddr >= flashTop) continue;
    total += filesz;
    seen = true;
  }
  return seen ? total : null;
}

/** 工程根下的 *_FLASH.ld 文件名（按名字排序）。 */
export function linkerScriptNames(projectDir: string): string[] {
  if (!existsSync(projectDir)) return [];
  try {
    return readdirSync(projectDir).filter((name) => /_FLASH\.ld$/iu.test(name)).sort();
  } catch {
    return [];
  }
}

export interface LinkerScriptFacts {
  path: string;
  /** 文件名（报告中仅使用文件名，不附带绝对路径）。 */
  name: string;
  text: string;
}

/** 工程根那个链接脚本：多个时优先按芯片命名的（旧通用名 STM32F103XX_FLASH.ld 排最后）。 */
export function findLinkerScript(projectDir: string): LinkerScriptFacts | null {
  const names = linkerScriptNames(projectDir);
  if (names.length === 0) return null;
  const preferred = names.find((name) => name.toUpperCase() !== "STM32F103XX_FLASH.LD") ?? (names[0] as string);
  try {
    return { path: join(projectDir, preferred), name: preferred, text: readFileSync(join(projectDir, preferred), "utf8") };
  } catch {
    return null;
  }
}

export interface ChipConsistencyInput {
  /** .ioc 里的 Mcu.CPN；没有 .ioc 传空串。 */
  cpn: string;
  /** .ioc 里的 Mcu.Name（CubeMX db 的分组名，例如 STM32F103C(8-B)Tx）。 */
  mcuName?: string | undefined;
  /** 工程根上的 startup_stm32*.s（listStartupFiles 的结果）。 */
  startupFiles?: readonly string[] | undefined;
  /** cmake 源清单的文本；读不到传 null。 */
  cmakeText?: string | null | undefined;
  /** 工程根链接脚本的文本；没有传 null。 */
  linkerText?: string | null | undefined;
  /** 链接脚本文件名（报告中仅使用文件名）。 */
  linkerName?: string | undefined;
  /** 构建产出的 .elf 路径；未提供时传空串（提供该路径时按 program header 计算真实 Flash 占用）。 */
  elfPath?: string | undefined;
  /** .elf 的文件字节数；未提供时传 0（无法解析 program header 时用于粗算）。 */
  elfSize?: number | undefined;
  /** 本机 CubeMX 的 db/mcu 目录；没有传 null。 */
  dbMcuDir?: string | null | undefined;
  /** .ioc 里用到的引脚名（含 VP_*，内部会过滤）。 */
  iocPins?: readonly string[] | undefined;
}

export interface ChipConsistencyResult {
  blockers: string[];
  notes: string[];
  /** 型号反推结果；认不出为 null。 */
  chip: F1Chip | null;
  /** 链接脚本 MEMORY；没有链接脚本为 null。 */
  memory: LinkerMemory | null;
  /** 引脚表来源（db / unknown：插件不内置引脚表，没 db 就只查引脚名）。 */
  pins: ChipPinSource;
}

/**
 * 四项一致性检查（纯函数，runDoctor 与单测共用）：
 *   ① 芯片型号 ↔ 工程根启动文件；
 *   ② 启动文件/芯片 ↔ cmake 源清单里的设备宏；
 *   ③ 链接脚本 MEMORY 的 FLASH/RAM ↔ 芯片真实容量（大了致命，小了只浪费）；
 *   ④ .elf 实际大小 ↔ Flash 容量。
 * 另外把引脚表来源（本机 db 还是 unknown、有没有校验过）写进 notes。
 */
export function checkChipConsistency(input: ChipConsistencyInput): ChipConsistencyResult {
  const blockers: string[] = [];
  const notes: string[] = [];
  const cpn = input.cpn.trim();
  const mcuName = (input.mcuName ?? "").trim();
  const pins = deriveChipPinTable({ cpn, mcuName, dbMcuDir: input.dbMcuDir ?? null });
  if (cpn !== "") notes.push(...pins.notes);

  let chip: F1Chip | null = null;
  if (cpn !== "") {
    const resolved = resolveF1Chip(cpn);
    chip = resolved.chip;
    if (chip === null) {
      notes.push("芯片型号 " + cpn + " 没法按 F1 反推（" + resolved.reason + "）：跳过型号↔启动文件/链接脚本校验");
    }
  }

  // ① 型号 ↔ 启动文件
  const startupFiles = [...(input.startupFiles ?? [])];
  const startup = startupFiles[0] ?? "";
  const startupDefine = startup === "" ? "" : deviceDefineFromStartup(startup);
  if (startup === "") {
    notes.push("工程根没有 startup_stm32*.s：判断不了启动文件跟芯片是否配套（CubeMX 布局的 HAL 工程根上应该有一个）");
  } else {
    if (startupFiles.length > 1) {
      notes.push(
        "工程根有多个启动文件（" + startupFiles.join("、") + "）：按 " + startup +
          " 判断；换过芯片请删掉旧的，否则链接期会撞重复的中断向量表",
      );
    }
    if (chip !== null && startup.toLowerCase() !== chip.startup.toLowerCase()) {
      blockers.push(
        "芯片 " + chip.cpn + " 的启动文件应是 " + chip.startup + "，工程根却是 " + startup +
          "（中断向量表还是别的容量档，烧进去会跑飞）",
      );
    }
  }

  // ② 启动文件/芯片 ↔ 设备宏（cmake 源清单）
  const cmakeText = input.cmakeText ?? null;
  const cmakeDefines = cmakeText === null ? [] : deviceDefinesIn(cmakeText);
  if (cmakeText === null) {
    notes.push("没有 " + CUBEMX_CMAKE_REL + "：跳过设备宏一致性检查（可能不是 ST 的 CMake 布局）");
  } else if (cmakeDefines.length === 0) {
    notes.push(CUBEMX_CMAKE_REL + " 里没有 STM32 设备宏（set(MX_Defines_Syms ...)）：跳过设备宏一致性检查");
  } else if (startupDefine !== "" && !cmakeDefines.includes(startupDefine)) {
    blockers.push(
      "启动文件 " + startup + " 对应设备宏 " + startupDefine + "，但 " + CUBEMX_CMAKE_REL + " 里是 " +
        cmakeDefines.join(" / ") +
        "（设备宏决定 CMSIS 头的容量档与中断表，错配编出来的是不相干的工程；换芯片后重跑 stm32_generate 让 CubeMX 重写这份清单）",
    );
  }
  const startupMatchesChip = chip !== null && (startup === "" || startup.toLowerCase() === chip.startup.toLowerCase());
  if (chip !== null && startupMatchesChip && cmakeDefines.length > 0 && !cmakeDefines.includes(chip.deviceDefine)) {
    blockers.push("芯片 " + chip.cpn + " 的设备宏应是 " + chip.deviceDefine + "，" + CUBEMX_CMAKE_REL + " 里是 " + cmakeDefines.join(" / "));
  }

  // ③ 链接脚本 MEMORY ↔ 芯片容量
  const linkerText = input.linkerText ?? null;
  const memory = linkerText === null ? null : parseLinkerMemory(linkerText);
  const linkerLabel = (input.linkerName ?? "").trim() === "" ? "链接脚本" : (input.linkerName as string).trim();
  if (linkerText === null) {
    notes.push("工程根没有 *_FLASH.ld：跳过 MEMORY 容量校验（链接脚本缺失或命名不同）");
  } else if (memory !== null) {
    if (memory.flashBytes === null) {
      notes.push(linkerLabel + " 里读不到 FLASH 区的 LENGTH（可能不是 MEMORY 写法）：未校验 Flash 容量");
    } else if (chip !== null && chip.flashBytes !== null) {
      if (memory.flashBytes > chip.flashBytes) {
        blockers.push(
          linkerLabel + " 的 FLASH 是 " + kib(memory.flashBytes) + "，超过芯片 " + chip.cpn + " 的 " + kib(chip.flashBytes) +
            "（链接器按该值放置代码，超出物理容量的部分无法写入）",
        );
      } else if (memory.flashBytes < chip.flashBytes) {
        notes.push(
          linkerLabel + " 只给了 " + kib(memory.flashBytes) + " Flash，芯片 " + chip.cpn + " 有 " + kib(chip.flashBytes) +
            "：能用，但浪费了 " + kib(chip.flashBytes - memory.flashBytes) + "（按芯片重渲染 <DeviceId>_FLASH.ld 才能用满）",
        );
      }
    }
    if (chip !== null && chip.ramBytes === null) {
      notes.push("芯片 " + chip.cpn + " 的 RAM 大小未收录：没校验链接脚本的 RAM 上限");
    } else if (chip !== null && chip.ramBytes !== null && memory.ramBytes !== null) {
      if (memory.ramBytes > chip.ramBytes) {
        blockers.push(
          linkerLabel + " 的 RAM 是 " + kib(memory.ramBytes) + "，超过芯片 " + chip.cpn + " 的 " + kib(chip.ramBytes) +
            "（栈/堆一涨就踩到不存在的内存）",
        );
      } else if (memory.ramBytes < chip.ramBytes) {
        notes.push(linkerLabel + " 只给了 " + kib(memory.ramBytes) + " RAM，芯片 " + chip.cpn + " 有 " + kib(chip.ramBytes) + "：浪费了 " + kib(chip.ramBytes - memory.ramBytes));
      }
    }
  }

  // ④ .elf ↔ Flash
  const elfSize = input.elfSize ?? 0;
  const headerBytes = input.elfPath === undefined || input.elfPath === "" ? null : elfFlashBytes(input.elfPath);
  const elfUsed = headerBytes ?? elfSize;
  const flashLimit = chip?.flashBytes ?? (memory === null ? null : memory.flashBytes);
  if (elfUsed > 0 && flashLimit !== null) {
    const usage = headerBytes === null ? ".elf 的 program header 读不出来，按文件大小 " + kib(elfUsed) + " 粗算" : ".elf 要占 " + kib(elfUsed) + " Flash";
    if (elfUsed > flashLimit) {
      blockers.push(
        usage + "，超过 Flash 容量 " + kib(flashLimit) +
          (chip === null ? "（按链接脚本算）" : "（芯片 " + chip.cpn + "）") +
          (headerBytes === null
            ? "：文件大小含调试信息时会偏大，跑一次 stm32_build 看 FLASH 占用再确认；真的超了就别烧"
            : "：链接器本该拦下，多半是 .ld 跟芯片错配，别烧"),
      );
    } else if (elfUsed / flashLimit >= 0.9) {
      notes.push(".elf 已用 " + String(Math.round((elfUsed / flashLimit) * 100)) + "% Flash（" + kib(elfUsed) + " / " + kib(flashLimit) + "），快满了");
    }
  }

  // 引脚表 ↔ .ioc 用到的引脚（只有真拿到本机 db 时才比：没有内置表可退，没 db 就不判引脚存在性）
  const iocPins = [...new Set((input.iocPins ?? []).map((pin) => normalizePinName(pin)).filter((pin) => pin !== ""))];
  if (pins.kind === "db" && iocPins.length > 0) {
    const unknown = iocPins.filter((pin) => !pins.pins.includes(pin));
    if (unknown.length > 0) {
      notes.push(
        ".ioc 里这些引脚不在本机 db 的 " + (mcuName === "" ? cpn : mcuName) + " 封装里：" + unknown.join("、") + "（型号或封装可能选错）",
      );
    }
  }

  return { blockers, notes, chip, memory, pins };
}

/** 从工程读取事实后判定：runDoctor 通过该函数把四项一致性检查接入报告（不 spawn、不写盘）。 */
export function collectChipConsistency(
  projectDir: string,
  options: {
    cpn: string;
    mcuName?: string | undefined;
    elfPath?: string | undefined;
    elfSize?: number | undefined;
    dbMcuDir?: string | null | undefined;
    iocPins?: readonly string[] | undefined;
  },
): ChipConsistencyResult {
  const startupFiles = listStartupFiles(projectDir);
  let cmakeText: string | null = null;
  try {
    cmakeText = readFileSync(join(projectDir, CUBEMX_CMAKE_REL), "utf8");
  } catch {
    cmakeText = null;
  }
  const linker = findLinkerScript(projectDir);
  const result = checkChipConsistency({
    cpn: options.cpn,
    mcuName: options.mcuName,
    startupFiles,
    cmakeText,
    linkerText: linker === null ? null : linker.text,
    linkerName: linker === null ? "" : linker.name,
    elfPath: options.elfPath ?? "",
    elfSize: options.elfSize ?? 0,
    dbMcuDir: options.dbMcuDir ?? null,
    iocPins: options.iocPins,
  });
  const names = linkerScriptNames(projectDir);
  if (names.length > 1) {
    result.notes.push(
      "工程根有多个链接脚本（" + names.join("、") + "）：按 " + (linker === null ? (names[0] ?? "") : linker.name) + " 校验；多余的删掉，免得 -T 指错",
    );
  }
  return result;
}

async function listProcesses(subprocess: SubprocessService, signal?: AbortSignal): Promise<DoctorProcess[]> {
  const outcome = await runCapture(subprocess, {
    argv: ["tasklist", "/NH", "/FO", "CSV"],
    timeoutMs: 10_000,
    maxBytes: 512 * 1024,
    ...(signal === undefined ? {} : { signal }),
  });
  if (outcome.spawnError !== null || outcome.exitCode !== 0) return [];
  return parseTasklistCsv(outcome.stdout + "\n" + outcome.stderr);
}

export async function runDoctor(subprocess: SubprocessService, request: DoctorRequest): Promise<DoctorReport> {
  const projectDir = resolve(request.projectDir);
  const startedAt = Date.now();
  const progress = request.onProgress ?? ((): void => undefined);
  const config = resolveSearchConfig(process.env, {
    ...(request.binDirs === undefined ? {} : { binDirs: request.binDirs }),
    ...(request.cubeMxRoots === undefined ? {} : { cubeMxRoots: request.cubeMxRoots }),
  });
  const port = request.port ?? 3333;

  progress("探测工具链…");
  const tools = await probeAll(subprocess, buildTargets(config), config, {
    timeoutMs: Math.min(request.timeoutMs ?? 15_000, 15_000),
    ...(request.signal === undefined ? {} : { signal: request.signal }),
  });
  const missingRequired = tools.filter((tool) => tool.required && !tool.found).map((tool) => tool.label);

  progress("检查残留的调试进程与端口…");
  const [processes, portBusy, usb] = await Promise.all([
    listProcesses(subprocess, request.signal),
    checkPortBusy(port),
    usbDiagnosis(subprocess, request.signal),
  ]);

  const buildDir = detectBuildDir(projectDir) ?? "";
  const elfInfo = buildDir === "" ? null : findElf(buildDir);
  const iocPath = findIocFile(projectDir) ?? "";
  const iocWarnings: string[] = [];
  let iocMcu: { cpn: string; name: string } | null = null;
  let iocPins: string[] = [];
  if (iocPath !== "") {
    try {
      const summary = summarizeIoc(readFileSync(iocPath, "utf8"), iocPath);
      iocWarnings.push(...summary.warnings);
      iocMcu = { cpn: summary.mcu.cpn, name: summary.mcu.name };
      iocPins = summary.pins.map((pin) => pin.pin);
    } catch (error) {
      iocWarnings.push("读不了 .ioc：" + (error instanceof Error ? error.message : String(error)));
    }
  }

  const blockers: string[] = [];
  const notes: string[] = [];
  for (const tool of tools) {
    if (!tool.required || tool.found) continue;
    blockers.push("缺少必需组件：" + tool.label + (tool.hint === "" ? "" : "（" + tool.hint + "）"));
  }
  if (missingRequired.length > 0) {
    notes.push("工具搜索范围：" + describeSearchScope(config.binDirs, "PATH") + "（缺失时按上面的 hint 装好后重跑）");
  }
  if (!discoveryDisabled()) {
    const discovered = discoverInstalls();
    const found: string[] = [];
    if (discovered.binDirs.length > 0) found.push("工具链 " + discovered.binDirs.join("、"));
    if (discovered.cubeMxRoots.length > 0) found.push("CubeMX " + discovered.cubeMxRoots.join("、"));
    if (found.length > 0) notes.push("自动发现（已追加到候选尾部）：" + found.join("；"));
  }
  const cubeMxTool = tools.find((tool) => tool.id === "cubemx");
  if (cubeMxTool !== undefined && !cubeMxTool.found) {
    notes.push("CubeMX 搜索范围：" + describeSearchScope(config.cubeMxRoots) + "（只有生成工程需要）");
  }
  const openOcdProcesses = processes.filter((process) => process.name.toLowerCase() === "openocd.exe");
  if (openOcdProcesses.length > 0) {
    blockers.push(
      "有 openocd 正在运行（PID " + openOcdProcesses.map((process) => String(process.pid)).join(", ") +
        "），该进程很可能占用 CMSIS-DAP 探针；先结束这些进程再烧录/调试",
    );
  }
  if (portBusy) {
    blockers.push("gdb 端口 " + String(port) + " 已被监听（可能是上一次调试会话没退干净），debug_run/flash 会顺延或失败");
  }
  if (elfInfo === null) notes.push(buildDir === "" ? "找不到构建目录：先跑 stm32_build" : "构建目录里还没有 .elf：先跑 stm32_build");
  if (usb.kind === "no-usb") {
    blockers.push("USB：" + usb.detail);
  } else if (usb.kind !== "ok" && usb.kind !== "unknown") {
    notes.push("USB：" + usb.detail);
  } else if (usb.kind === "ok") {
    const swd = usb.probes.filter((item) => item.kind === "st-link" || item.kind === "jlink" || item.kind === "cmsis-dap" || item.kind === "daplink");
    notes.push("USB：" + (swd.length > 0 ? "探针在线：" + swd.map((item) => item.label).join("、") : usb.detail));
  }
  const openocdTool = tools.find((tool) => tool.id === "openocd");
  const cubePrgTool = tools.find((tool) => tool.id === "cubeprogrammer");
  if (iocMcu !== null && iocMcu.cpn !== "" && openocdTool !== undefined && openocdTool.found) {
    const targetProblem = openocdTargetProblem(openocdTool.path, chooseOpenocdTarget(familyProfileOf(iocMcu.cpn)));
    if (targetProblem !== "") {
      if (cubePrgTool !== undefined && cubePrgTool.found) {
        notes.push("openocd target 脚本：" + targetProblem + "；ST-LINK 可改用 CubeProgrammer 烧录，调试仍不可用。");
      } else {
        blockers.push("openocd target 脚本：" + targetProblem);
      }
    }
  }
  if (iocPath === "") notes.push("工程根目录里没有 .ioc：generate/ioc_inspect 用不了");
  for (const warning of iocWarnings) blockers.push(".ioc：" + warning);
  // 芯片一致性：型号 ↔ 启动文件 ↔ 设备宏 ↔ .ld MEMORY ↔ .elf（没有 .ioc 就没有芯片主张，跳过）。
  if (iocMcu !== null && iocMcu.cpn !== "") {
    progress("核对芯片/启动文件/设备宏/链接脚本是否配套…");
    const chipCheck = collectChipConsistency(projectDir, {
      cpn: iocMcu.cpn,
      mcuName: iocMcu.name,
      elfPath: elfInfo === null ? "" : elfInfo.path,
      elfSize: elfInfo === null ? 0 : elfInfo.size,
      dbMcuDir: findMcuDbDir(config.cubeMxRoots),
      iocPins,
    });
    blockers.push(...chipCheck.blockers);
    notes.push(...chipCheck.notes);
  }
  if (blockers.length === 0) notes.push("环境就绪：工具链齐全、探针没被占、.ioc 没有致命告警");

  const message = blockers.length === 0
    ? "环境就绪（工具链 " + String(tools.filter((tool) => tool.found).length) + "/" + String(tools.length) + " 项可用）"
    : "发现 " + String(blockers.length) + " 个阻塞项";

  return {
    ok: blockers.length === 0,
    projectDir,
    message,
    durationMs: Date.now() - startedAt,
    missingRequired,
    tools,
    capabilities: capabilitiesOf(tools),
    recommendations: recommendationsOf(tools, missingRequired, capabilitiesOf(tools)),
    searched: [
      "工具链搜索范围：" + describeSearchScope(config.binDirs, "PATH"),
      "CubeMX 搜索范围：" + describeSearchScope(config.cubeMxRoots),
    ],
    processes,
    port,
    portBusy,
    buildDir,
    elfPath: elfInfo === null ? "" : elfInfo.path,
    elfSize: elfInfo === null ? 0 : elfInfo.size,
    iocPath,
    iocWarnings,
    usb,
    blockers,
    notes,
  };
}
