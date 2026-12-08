/**
 * 后端注册表（P0，S376）：只登记「叫什么、有什么能力、怎么判断可用」，不接管任何现有路径。
 * 现有 openocd 路径仍是唯一实现；probe-rs / esp 先登记能力与可用性，等 P1/P4 再接命令。
 */
import type { BackendCapabilities, ProbeBackend, ProbeBackendId } from "./types.js";

const OPENOCD_CAPABILITIES: BackendCapabilities = {
  flash: true,
  rtt: true,
  trace: true,
  fastRegisters: true,
  monitor: true,
  gdbServer: true,
};

const PROBE_RS_CAPABILITIES: BackendCapabilities = {
  flash: true,
  rtt: true,
  // probe-rs 目前不做 SWO/ETM 跟踪：这里必须是 false，别让它悄悄顶替 openocd 的 trace。
  trace: false,
  // 没有 Tcl RPC 快路径；寄存器只能走 gdb / probe-rs API。
  fastRegisters: false,
  // probe-rs 的 gdb stub 只实现了部分 monitor 命令，不能按 openocd 的语义承诺。
  monitor: false,
  gdbServer: true,
};

const ESP_CAPABILITIES: BackendCapabilities = {
  flash: true,
  // ESP32 没有 SEGGER RTT；串口日志走 UART。
  rtt: false,
  trace: false,
  fastRegisters: false,
  monitor: false,
  gdbServer: true,
};

/** 纯数据描述：不含可执行部分，测试与 UI 都能直接用。 */
export interface BackendDescriptor {
  id: ProbeBackendId;
  label: string;
  capabilities: BackendCapabilities;
}

export const BACKEND_DESCRIPTORS: readonly BackendDescriptor[] = [
  { id: "openocd", label: "OpenOCD", capabilities: OPENOCD_CAPABILITIES },
  { id: "probe-rs", label: "probe-rs", capabilities: PROBE_RS_CAPABILITIES },
  { id: "esp", label: "ESP (esptool)", capabilities: ESP_CAPABILITIES },
];

const REGISTRY = new Map<ProbeBackendId, ProbeBackend>();

/** 注册一个真正可用的后端实现（P1 起用）。同 id 重复注册以最后一次为准。 */
export function registerBackend(backend: ProbeBackend): void {
  REGISTRY.set(backend.id, backend);
}

export function getBackend(id: ProbeBackendId): ProbeBackend | null {
  return REGISTRY.get(id) ?? null;
}

export function listBackends(): ProbeBackend[] {
  return Array.from(REGISTRY.values());
}

/** 有实现才算「可启动」；只有能力描述的后端（P0 的 probe-rs/esp）不在此列。 */
export function isRunnable(id: ProbeBackendId): boolean {
  return REGISTRY.has(id);
}

/**
 * 选择顺序：用户显式指定 > 能力命中 > 默认 openocd。
 * 返回的 reason 用于 UI 如实说明「为什么没选它」，不允许静默改选。
 */
export function chooseBackend(request: {
  preferred?: ProbeBackendId;
  needsRtt?: boolean;
  needsFlash?: boolean;
  needsTrace?: boolean;
}): { id: ProbeBackendId; reason: string } {
  const order: ProbeBackendId[] = [];
  if (request.preferred !== undefined) order.push(request.preferred);
  for (const id of ["openocd", "probe-rs", "esp"] as ProbeBackendId[]) {
    if (!order.includes(id)) order.push(id);
  }
  const need = (cap: BackendCapabilities): boolean => {
    if (request.needsRtt === true && !cap.rtt) return false;
    if (request.needsFlash === true && !cap.flash) return false;
    if (request.needsTrace === true && !cap.trace) return false;
    return true;
  };
  for (const id of order) {
    const descriptor = BACKEND_DESCRIPTORS.find((item) => item.id === id);
    if (descriptor === undefined) continue;
    if (!need(descriptor.capabilities)) continue;
    // openocd 是内置实现（代码在 probe-session/debug-session 里，尚未迁到本注册表），
    // 因此它永远可启动；其余后端必须先 registerBackend 才算可启动。
    if (id !== "openocd" && !isRunnable(id)) continue;
    if (request.preferred !== undefined && request.preferred !== id) {
      // 用户想要的和实际给的不同，必须说清「为什么没按你选的来」。
      return { id: id, reason: "回退：指定的 " + request.preferred + " 不满足能力要求" };
    }
    return { id: id, reason: request.preferred === id ? "用户指定" : "按能力表选择" };
  }
  // 没有任何后端满足：明确报默认值，由调用方给用户错误，而不是假装成功。
  return { id: "openocd", reason: "没有后端同时满足能力要求，回退默认实现并需报错" };
}
