/**
 * 内置 STM32 provider。
 *
 * 第一阶段的边界迁移：把原先散落在插件入口的 41 个工具注册集中到这里，
 * 引擎实现保持不动。工具暂沿用 stm32_* 名称；需要跨平台公共工具时由
 * registry 的公共工具层统一暴露，provider 不复制工具实现。
 */

import { existsSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { readProjectMarker } from "../engine/project-conf.js";
import type { DshContext } from "../types.js";
import { registerAssets } from "../tools/assets.js";
import { registerBuild } from "../tools/build.js";
import { registerCache } from "../tools/cache.js";
import { registerCanvas } from "../tools/canvas.js";
import { registerCodePatch } from "../tools/code-patch.js";
import { registerDatasheetTools } from "../tools/datasheet.js";
import { registerDebugRun } from "../tools/debug.js";
import { registerDebugSession } from "../tools/debug-session.js";
import { registerDfp } from "../tools/dfp.js";
import { registerDoctor } from "../tools/doctor.js";
import { registerDownload } from "../tools/download.js";
import { registerEnvInstall } from "../tools/env-install.js";
import { registerFirmwareInstall } from "../tools/firmware-install.js";
import { registerFlash } from "../tools/flash.js";
import { registerGenerate } from "../tools/generate.js";
import { registerIocApply } from "../tools/ioc-apply.js";
import { registerIocInspect } from "../tools/ioc-inspect.js";
import { registerIocPlan } from "../tools/ioc-plan.js";
import { registerIocVerify } from "../tools/ioc-verify.js";
import { registerLayoutTools } from "../tools/layout.js";
import { registerMcuInfoTools } from "../tools/mcu-info.js";
import { registerPdfTools } from "../tools/pdf.js";
import { registerProjectCreate } from "../tools/project-create.js";
import { registerProjectExport } from "../tools/project-export.js";
import { registerRegsRead } from "../tools/regs.js";
import { registerRoutePlan } from "../tools/route-plan.js";
import { registerRtt } from "../tools/rtt.js";
import { registerSchematicTools } from "../tools/schematic.js";
import { registerSerial } from "../tools/serial.js";
import { registerWatchTool } from "../tools/watch.js";
import { registerWave } from "../tools/wave.js";
import type { FirmwareCapability, FirmwareProjectMatch, FirmwareProvider } from "./contract.js";
import { FIRMWARE_PROVIDER_API_VERSION } from "./contract.js";
import { STM32_PUBLIC_TOOL_NAMES } from "./public-tools.js";

export const STM32_PROVIDER_ID = "stm32";

/** provider 对一个已存在目录的识别规则；只读且确定性。 */
export async function detectStm32Project(projectDir: string, options: { readonly signal?: AbortSignal } = {}): Promise<FirmwareProjectMatch | null> {
  if (options.signal?.aborted === true) return null;
  const dir = resolve(projectDir);
  const evidence: string[] = [];
  let confidence = 0;

  if (readProjectMarker(dir) !== null) {
    evidence.push(".dsh-stm32/project.json");
    confidence = 1;
  }
  if (existsSync(join(dir, "dsh-stm32.conf"))) {
    evidence.push("dsh-stm32.conf");
    confidence = 1;
  }
  try {
    const iocs = readdirSync(dir).filter((name) => name.toLowerCase().endsWith(".ioc")).sort();
    for (const name of iocs) evidence.push(name);
    if (iocs.length > 0) confidence = Math.max(confidence, 0.9);
  } catch {
    // 目录不存在或不可读时没有可报告的工程事实。
  }
  if (confidence === 0) return null;
  return { providerId: STM32_PROVIDER_ID, confidence, evidence };
}

const STM32_CAPABILITIES: readonly FirmwareCapability[] = [
  "doctor",
  "toolchain-install",
  "project-create",
  "project-export",
  "build",
  "flash",
  "debug",
  "register-read",
  "code-patch",
  "ioc",
  "generate",
  "schematic",
  "datasheet",
  "serial",
  "wave",
  "rtt",
  "watch",
  "canvas",
  "asset-cache",
  "dfp",
  "route-plan",
  "firmware-package",
  "tool-download",
];

/** 原插件入口里的全部工具注册；顺序沿用既有行为，不改变各工具生命周期。 */
function registerStm32Tools(ctx: DshContext): void {
  registerEnvInstall(ctx);
  registerDownload(ctx);
  registerFirmwareInstall(ctx);
  registerProjectCreate(ctx);
  registerProjectExport(ctx);
  registerCodePatch(ctx);
  registerGenerate(ctx);
  registerIocInspect(ctx);
  registerIocPlan(ctx);
  registerIocApply(ctx);
  registerIocVerify(ctx);
  registerBuild(ctx);
  registerFlash(ctx);
  registerDebugRun(ctx);
  registerDebugSession(ctx);
  registerRegsRead(ctx);
  registerRoutePlan(ctx);
  registerSchematicTools(ctx);
  registerMcuInfoTools(ctx);
  registerLayoutTools(ctx);
  registerDatasheetTools(ctx);
  registerPdfTools(ctx);
  registerRtt(ctx);
  registerWatchTool(ctx);
  registerAssets(ctx);
  registerCache(ctx);
  registerDfp(ctx);
  registerDoctor(ctx);
  registerSerial(ctx);
  registerWave(ctx);
  registerCanvas(ctx);
}

export const stm32Provider: FirmwareProvider = Object.freeze({
  apiVersion: FIRMWARE_PROVIDER_API_VERSION,
  id: STM32_PROVIDER_ID,
  displayName: "STM32",
  vendor: "STMicroelectronics",
  description: "STM32CubeMX / STM32Cube 工具链与基于 ARM 调试探针的 STM32 工程工作流",
  capabilities: Object.freeze([...STM32_CAPABILITIES]),
  publicToolNames: STM32_PUBLIC_TOOL_NAMES,
  detectProject: detectStm32Project,
  register: registerStm32Tools,
});
