/** 内置 ESP32（ESP-IDF）provider：读写隔离，先提供原生 esp32_* 工具。 */

import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { inspectEsp32Project } from "../engine/esp32/project.js";
import { registerEsp32Tools } from "../tools/esp32.js";
import type { FirmwareCapability, FirmwareProjectMatch, FirmwareProvider } from "./contract.js";
import { FIRMWARE_PROVIDER_API_VERSION } from "./contract.js";

export const ESP32_PROVIDER_ID = "esp32";

/** 只认同目录 ESP-IDF 工程线索；仅有普通 CMake 工程不算 ESP32。 */
export async function detectEsp32Project(projectDir: string, options: { readonly signal?: AbortSignal } = {}): Promise<FirmwareProjectMatch | null> {
  if (options.signal?.aborted === true) return null;
  const dir = resolve(projectDir);
  const rootFile = join(dir, "CMakeLists.txt");
  const evidence: string[] = [];
  let confidence = 0;
  if (existsSync(rootFile)) {
    try {
      const root = readFileSync(rootFile, "utf8");
      if (root.includes("project.cmake") || root.includes("$ENV{IDF_PATH}")) {
        evidence.push("CMakeLists.txt 引用 ESP-IDF project.cmake");
        confidence = existsSync(join(dir, "sdkconfig")) ? 0.99 : 0.95;
      }
    } catch { /* 不可读目录不猜测 */ }
  }
  if (existsSync(join(dir, "sdkconfig.defaults")) && readFileSync(join(dir, "sdkconfig.defaults"), "utf8").includes("CONFIG_IDF_TARGET=")) {
    evidence.push("sdkconfig.defaults: CONFIG_IDF_TARGET");
    confidence = Math.max(confidence, 0.85);
  }
  if (existsSync(join(dir, "main", "idf_component.yml"))) {
    evidence.push("main/idf_component.yml");
  }
  if (confidence === 0) return null;
  const info = inspectEsp32Project(dir);
  if (info.target !== null) evidence.push("sdkconfig*: CONFIG_IDF_TARGET=\"" + info.target + "\"");
  return { providerId: ESP32_PROVIDER_ID, confidence, evidence };
}

const capabilities: readonly FirmwareCapability[] = [
  "doctor",
  "toolchain-install",
  "project-create",
  "build",
  "flash",
  "asset-cache",
  "serial",
];

export const esp32Provider: FirmwareProvider = {
  apiVersion: FIRMWARE_PROVIDER_API_VERSION,
  id: ESP32_PROVIDER_ID,
  displayName: "Espressif ESP32",
  vendor: "Espressif Systems",
  description: "ESP-IDF 工具链检测/安装、工程创建、构建、串口烧录与板级事实缓存。首批为经典 ESP32。",
  capabilities,
  detectProject: detectEsp32Project,
  register: registerEsp32Tools,
};
