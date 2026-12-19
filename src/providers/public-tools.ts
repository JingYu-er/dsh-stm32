/**
 * 跨 provider 的公共工具名表。
 *
 * 只收录与芯片无关的工作流动词。CubeMX、.ioc、SVD、CMSIS DFP、USER CODE、
 * STM32 路由规划等仍保留 stm32_*，不把厂商标识伪装成通用能力。
 * 旧名继续注册为兼容别名，二者调用同一份工具定义与实现。
 */

/** STM32 provider 原生工具名 → 公共工具名。只声明可跨芯片复用的工作流。 */
export const STM32_PUBLIC_TOOL_NAMES: Readonly<Record<string, string>> = Object.freeze({
  stm32_doctor: "firmware_doctor",
  stm32_project_export: "firmware_project_export",
  stm32_build: "firmware_build",
  stm32_flash: "firmware_flash",
  stm32_debug_run: "firmware_debug_run",
  stm32_debug_session: "firmware_debug_session",
  stm32_debug_eval: "firmware_debug_eval",
  stm32_debug_stop: "firmware_debug_stop",
  stm32_serial: "firmware_serial",
  stm32_wave: "firmware_wave",
  stm32_wave_action: "firmware_wave_action",
  stm32_pdf_read: "firmware_pdf_read",
  stm32_ds_fetch: "firmware_datasheet_fetch",
  stm32_ds_list: "firmware_datasheet_list",
  stm32_ds_lookup: "firmware_datasheet_lookup",
  stm32_part_search: "firmware_part_search",
});

/** 公共名 → provider 原生工具名；用于反查与重复校验。 */
export const PUBLIC_TOOL_SOURCES: Readonly<Record<string, string>> = Object.freeze(
  Object.fromEntries(Object.entries(STM32_PUBLIC_TOOL_NAMES).map(([source, publicName]) => [publicName, source])),
);

/** 明确保留 STM32 名称的工具：不进入 firmware_* 命名空间。 */
export const STM32_SPECIFIC_TOOLS: readonly string[] = Object.freeze([
  "stm32_env_install",
  "stm32_project_create",
  "stm32_generate",
  "stm32_code_patch",
  "stm32_ioc_inspect",
  "stm32_ioc_plan",
  "stm32_ioc_apply",
  "stm32_ioc_verify",
  "stm32_regs_read",
  "stm32_watch",
  "stm32_rtt",
  "stm32_canvas",
  "stm32_assets",
  "stm32_cache",
  "stm32_dfp",
  "stm32_download",
  "stm32_firmware_install",
  "stm32_layout_fix",
  "stm32_board_info",
  "stm32_route_plan",
  "stm32_sch_read",
  "stm32_sch_pins",
  "stm32_sch_check",
  "stm32_sch_to_ioc",
  "stm32_sch_review",
]);

/** 是否为需要额外公开 provider-neutral 名称的工具。 */
export function publicToolNameFor(vendorToolName: string): string | undefined {
  return STM32_PUBLIC_TOOL_NAMES[vendorToolName];
}
