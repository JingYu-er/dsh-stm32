/**
 * dsh-firmware 的 Provider 公共契约（API v1）。
 *
 * 核心层只负责发现与装配；芯片厂商相关的工具、工具链和工程语义由 provider
 * 提供。STM32 是第一个内置实现。契约只描述稳定的元数据、工程识别与注册边界，
 * 不把 CubeMX、.ioc、SVD 等 STM32 专有概念带进公共类型。
 */

import type { DshContext } from "../types.js";

/** Provider 实现需要匹配的契约版本；不兼容的实现必须在注册时拒绝。 */
export const FIRMWARE_PROVIDER_API_VERSION = 1 as const;

/**
 * Provider 可声明自己实现了哪些能力。核心层目前只做展示与兼容校验，
 * 工具选择仍以 provider 实际注册的工具定义为准。
 */
export type FirmwareCapability =
  | "doctor"
  | "toolchain-install"
  | "project-create"
  | "project-export"
  | "build"
  | "flash"
  | "debug"
  | "register-read"
  | "code-patch"
  | "ioc"
  | "generate"
  | "schematic"
  | "datasheet"
  | "serial"
  | "wave"
  | "rtt"
  | "watch"
  | "canvas"
  | "asset-cache"
  | "dfp"
  | "route-plan"
  | "firmware-package"
  | "tool-download";

/** 工程探测结果。evidence 只放可复核的路径或文件事实，不放推断文案。 */
export interface FirmwareProjectMatch {
  readonly providerId: string;
  /** 0..1；1 表示存在 provider 自己的工程清单或配置，0.9 表示仅有通用线索。 */
  readonly confidence: number;
  readonly evidence: readonly string[];
}

/** 可公开列出的只读 provider 描述。 */
export interface FirmwareProviderInfo {
  readonly id: string;
  readonly displayName: string;
  readonly vendor: string;
  readonly description: string;
  readonly capabilities: readonly FirmwareCapability[];
  /**
   * 可选：provider 原生工具名 → 跨平台公共工具名（必须 firmware_*）。
   * 只为语义与芯片无关的工具声明；旧名自动保留为兼容别名。
   * 多个 provider 注册同名公共工具时由 registry 拒绝，路由策略属于后续阶段。
   */
  readonly publicToolNames?: Readonly<Record<string, string>>;
}

/**
 * 一个芯片平台的实现边界。
 *
 * - register：向宿主 tools 服务注册本 provider 的工具；可以同步抛错，registry 会回滚。
 * - detectProject：只读检查工程目录；不写文件、不起进程。无法识别时返回 null。
 * - capabilities：供面板和后续公共工具做能力选择，不把未实现的能力写成已支持。
 */
export interface FirmwareProvider extends FirmwareProviderInfo {
  readonly apiVersion: typeof FIRMWARE_PROVIDER_API_VERSION;
  detectProject(projectDir: string, options?: { readonly signal?: AbortSignal }): Promise<FirmwareProjectMatch | null>;
  register(ctx: DshContext): void;
}

/** register 的返回值，用于卸载时释放本次由 provider 注册的工具。 */
export interface ProviderActivation {
  readonly providerId: string;
  readonly tools: readonly string[];
  dispose(): void;
}
