/**
 * dsh-firmware 的 Provider 公共契约（API v1）。
 *
 * 核心层只负责发现与装配；芯片厂商相关的工具、工具链和工程语义由 provider
 * 提供。STM32 是第一个内置实现。契约只描述稳定的元数据、工程识别与注册边界，
 * 不把 CubeMX、.ioc、SVD 等 STM32 专有概念带进公共类型。
 */
/** Provider 实现需要匹配的契约版本；不兼容的实现必须在注册时拒绝。 */
export const FIRMWARE_PROVIDER_API_VERSION = 1;
