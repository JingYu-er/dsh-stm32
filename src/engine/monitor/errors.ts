/**
 * Monitor 探针/目标错误分类。
 *
 * 只负责把原始错误文本归到用户能行动的一类，不猜测硬件状态；
 * 真正重连与状态切换由 MonitorService 负责。
 */

export type MonitorErrorCode =
  | "probe-not-connected"
  | "target-not-identified"
  | "target-stopped"
  | "tcl-not-ready"
  | "elf-mismatch"
  | "elf-changed"
  | "unknown";

export interface MonitorErrorInfo {
  code: MonitorErrorCode;
  label: string;
  advice: string;
}

const ERROR_INFO: Record<MonitorErrorCode, { label: string; advice: string }> = {
  "probe-not-connected": {
    label: "探针未连接",
    advice: "检查 USB 数据线、探针驱动与占用情况，重新插拔后重试",
  },
  "target-not-identified": {
    label: "目标未识别",
    advice: "检查 SWD 接线与目标供电，确认芯片型号和 OpenOCD 配置匹配",
  },
  "target-stopped": {
    label: "目标停止或低功耗",
    advice: "确认固件没有进入低功耗/关闭调试口，必要时复位目标后再试",
  },
  "tcl-not-ready": {
    label: "Tcl 未就绪",
    advice: "确认没有其它 openocd/调试会话占用探针，稍后重试",
  },
  "elf-mismatch": {
    label: "ELF 不匹配",
    advice: "重新编译工程后刷新变量表，确认变量地址与类型来自当前固件",
  },
  "elf-changed": {
    label: "ELF 已变更",
    advice: "点击「刷新变量」重新解析符号，再重新运行流程",
  },
  unknown: {
    label: "读取失败",
    advice: "查看错误详情，确认探针、目标与 ELF 配置后重试",
  },
};

const RULES: Array<{ code: MonitorErrorCode; pattern: RegExp }> = [
  { code: "elf-changed", pattern: /ELF (?:文件)?(?:已变更|已更新|changed)|文件已更新|ELF changed/iu },
  { code: "elf-mismatch", pattern: /ELF|符号文件|符号表|变量不可采样|不在当前 ELF|No symbol table is loaded|no symbols/iu },
  { code: "tcl-not-ready", pattern: /Tcl|ECONNREFUSED|往返超时|connect.*127\.0\.0\.1|telnet|tcl port/iu },
  {
    code: "probe-not-connected",
    pattern: /unable to find a matching|CMSIS-DAP|ST-LINK|ST-Link|no device found|LIBUSB|找不到.*探针|没有.*探针|no probe| USB |无法打开.*USB/iu,
  },
  {
    code: "target-not-identified",
    pattern: /Error connecting DP|cannot read IDR|No target responded|target not examined|unable to connect|target not found|unknown (?:device|chip)|device id|目标未识别|target current/iu,
  },
  {
    code: "target-stopped",
    pattern: /target not halted|target.*halted|低功耗|low power|sleep mode|standby|target.*stopped|目标.*停止/iu,
  },
];

export function classifyMonitorError(message: string): MonitorErrorInfo {
  const text = message.trim();
  for (const rule of RULES) {
    if (rule.pattern.test(text)) {
      return { code: rule.code, ...ERROR_INFO[rule.code] };
    }
  }
  return { code: "unknown", ...ERROR_INFO.unknown };
}

export function monitorErrorText(message: string): string {
  const info = classifyMonitorError(message);
  return info.label + "：" + message + "；建议：" + info.advice;
}
