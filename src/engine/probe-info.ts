/**
 * 探针信息（S41）：把「当前插着什么探针」讲清楚——类型、VID:PID、序列号、位置、该用哪份 interface 配置。
 *
 * 数据只来自 `pnputil /enum-devices /connected` 的 ASCII 段（中文系统字段名是 GBK，读出来是乱码，
 * 不参与匹配）。取不到的字段一律留空，由面板显示 `—`，不猜。
 */
import { isSwdProbe, parseProbeDetails, preferredInterfaceConfig, type DetectedProbe } from "./doctor.js";
import { readProbeSelection } from "../data/probe-selection.js";
import { runCapture } from "./subprocess-runner.js";
import type { SubprocessService } from "../types.js";

export { parseProbeInstances } from "./doctor.js";

export interface ProbeDetail extends DetectedProbe {
  serial: string;
  location: string;
  key: string;
  interfaceCfg: string;
  interfaceWhy: string;
}

export interface ProbeInfoReport {
  /** 有可用 SWD 探针（ST-LINK / J-Link / CMSIS-DAP / DAPLink）。 */
  present: boolean;
  probe: ProbeDetail | null;
  /** 当前在线 SWD 探针全集（含同类型多只），供状态页选择。 */
  probes: ProbeDetail[];
  /** 其它 USB 设备（不是 SWD 探针），面板只列前几条。 */
  others: string[];
  interfaceCfg: string;
  interfaceWhy: string;
  /** 探针选择状态。 */
  selection: {
    mode: "auto" | "manual";
    key: string;
    label: string;
    selectedKey: string;
    error: string;
  };
  /** pnputil 跑不了时的原因；正常为空串。 */
  error: string;
}

function toDetail(probe: DetectedProbe): ProbeDetail {
  const choice = preferredInterfaceConfig([probe]);
  return {
    ...probe,
    serial: probe.serial ?? "",
    location: probe.location ?? "",
    key: probe.key ?? (probe.kind + ":" + (probe.serial || probe.location || probe.vid + ":" + probe.pid)),
    interfaceCfg: choice.cfg,
    interfaceWhy: choice.why,
  };
}

/** 文本 → 探针报告（纯函数，单测直接喂样例）。selectedKey 为空表示自动选择。 */
export function probeInfoFromText(text: string, selectedKey = ""): ProbeInfoReport {
  const details = parseProbeDetails(text);
  const probes = details.filter(isSwdProbe).map(toDetail);
  const others = details.filter((probe) => !isSwdProbe(probe)).map((probe) => probe.label);
  const selectionKey = selectedKey.trim();
  const chosen = selectionKey === ""
    ? (() => {
        const preferred = preferredInterfaceConfig(probes).cfg;
        const picked = probes.find((probe) => probe.interfaceCfg === preferred) ?? probes[0] ?? null;
        return picked;
      })()
    : probes.find((probe) => probe.key === selectionKey) ?? null;
  const selectionError = selectionKey !== "" && chosen === null
    ? "已选择的探针不在线：" + selectionKey + "。请重新选择探针或改为自动选择。"
    : "";
  const choice = chosen === null ? { cfg: "", why: "" } : preferredInterfaceConfig([chosen]);
  return {
    present: probes.length > 0,
    probe: chosen,
    probes,
    others,
    interfaceCfg: choice.cfg,
    interfaceWhy: choice.why,
    selection: {
      mode: selectionKey === "" ? "auto" : "manual",
      key: selectionKey,
      label: "",
      selectedKey: chosen?.key ?? "",
      error: selectionError,
    },
    error: "",
  };
}

export interface ProbeInfoDeps {
  subprocess: SubprocessService;
  signal?: AbortSignal;
  env?: Record<string, string | undefined>;
  /** 探针选择按工程保存；缺省为未绑定工程，只按自动选择展示。 */
  projectDir?: string;
}

/** 跑一次 pnputil 再解析；跑不了就返回 error，不抛。 */
export async function readProbeInfo(deps: ProbeInfoDeps): Promise<ProbeInfoReport> {
  const env = deps.env ?? process.env;
  const selection = readProbeSelection(deps.projectDir ?? "", env);
  const failed = (error: string): ProbeInfoReport => ({
    present: false,
    probe: null,
    probes: [],
    others: [],
    interfaceCfg: "",
    interfaceWhy: "",
    selection: { mode: selection.key === "" ? "auto" : "manual", key: selection.key, label: selection.label, selectedKey: "", error: "" },
    error,
  });
  try {
    const outcome = await runCapture(deps.subprocess, {
      argv: ["pnputil", "/enum-devices", "/connected"],
      timeoutMs: 10_000,
      maxBytes: 2 * 1024 * 1024,
      ...(deps.signal === undefined ? {} : { signal: deps.signal }),
    });
    if (outcome.spawnError !== null || outcome.exitCode !== 0) {
      return failed("跑不了 pnputil /enum-devices（" + (outcome.spawnError ?? "退出码 " + String(outcome.exitCode)) + "）");
    }
    const report = probeInfoFromText(outcome.stdout + "\n" + outcome.stderr, selection.key);
    report.selection.label = selection.label;
    if (report.selection.error !== "" && selection.label !== "") {
      report.selection.error = report.selection.error.replace("：" + selection.key, "：" + selection.label);
    }
    return report;
  } catch (error) {
    return failed("探针信息读取异常终止（" + (error instanceof Error ? error.message : String(error)) + "）");
  }
}
