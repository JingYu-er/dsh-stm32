# Provider 接口（API v1）

`dsh-firmware` 的核心层只负责装配。芯片平台实现 `FirmwareProvider`，通过注册表接入工具；当前内置 STM32（完整支持）与 ESP32（ESP-IDF，初始实验性支持，细节见 [esp32.md](esp32.md)）。

运行时入口由 `package.json` 导出：

```js
const firmware = await import("dsh-firmware/providers");
const registry = firmware.createBuiltinProviderRegistry();
console.log(registry.list());
console.log(await registry.detectProject("D:/path/to/project"));
```

源码入口是 `src/providers/index.ts`，对应编译产物 `lib/providers/index.js`。

## 契约

`FIRMWARE_PROVIDER_API_VERSION` 当前为 `1`。`FirmwareProvider` 包含：

| 字段或方法 | 说明 |
| --- | --- |
| `apiVersion` | 必须等于 `1`；不兼容版本在注册时拒绝。 |
| `id` | 小写稳定标识，只允许小写字母、数字、连字符，例如 `stm32`。重复 id 拒绝注册。 |
| `displayName` / `vendor` / `description` | 展示用元数据，不允许为空。 |
| `capabilities` | 实现的能力列表，无重复。只声明已实现能力，不预填尚未支持的平台能力。 |
| `publicToolNames` | 可选映射：provider 原生工具名到 `firmware_*` 公共名。只给真正与芯片无关的工作流声明。 |
| `detectProject(projectDir, { signal })` | 只读识别工程。找不到返回 `null`；命中返回 `{ providerId, confidence, evidence }`。不得写文件或启动进程。 |
| `register(ctx)` | 把 provider 的工具注册到 `ctx.tools`。注册表收集定义后统一安装，并按需暴露旧名兼容别名。 |

完整 TypeScript 声明见 `src/providers/contract.ts`。能力值的闭合集合见 `FirmwareCapability`。它只用于展示和后续能力选择；当前模型可见工具以实际注册定义为准。

## STM32 provider

- `id: "stm32"`
- `vendor: "STMicroelectronics"`
- 工程识别证据：
  - `.dsh-stm32/project.json` 为合法插件工程清单，`confidence: 1`
  - `dsh-stm32.conf` 存在，`confidence: 1`
  - 根目录存在 `.ioc` 文件，`confidence: 0.9`
- 只有 CMake 工程不识别成 STM32；目录不存在、不可读或已取消返回 `null`。
- 注册 41 项原生能力，由 `src/providers/stm32.ts` 的 `registerStm32Tools` 集中转交既有 `src/tools/*` 实现；不复制引擎逻辑。

## ESP32 provider

- `id: "esp32"`，`displayName: "Espressif ESP32"`，第一版只声明实际存在的 doctor/toolchain-install/project-create/build/flash/asset-cache/serial 能力。
- `detectProject` 只认引用 ESP-IDF `project.cmake` 的根 CMake 工程（有 sdkconfig 时置信度更高）；普通 CMake 不猜测。
- 注册 9 个原生入口：`esp32_env_install`、`esp32_doctor`、`esp32_probe`、`esp32_assets`、`esp32_project_create`、`esp32_project_info`、`esp32_build`、`esp32_flash`、`esp32_logs`。
- 尚未声明 `publicToolNames`：ESP32 原生入口独立可用，`firmware_*` 公共名仍由 STM32 provider 注册，不能把对 ESP32 工程的调用自动转给 ESP32。自动路由需要处理不同 schema（例如 doctor 的 `port` 语义不同），未在本轮冒充完成。

## 公共工具名

注册表按 provider 的 `publicToolNames` 生成两类定义：

1. `firmware_*`：推荐名称，可见于模型工具列表、帮助和技能提示。
2. 原 `stm32_*`：兼容别名，描述明确标为旧名；与公共名调用同一实现与同一个 schema。

STM32 当前公开 16 个公共名：

| 公共名 | 兼容旧名 |
| --- | --- |
| `firmware_doctor` | `stm32_doctor` |
| `firmware_project_export` | `stm32_project_export` |
| `firmware_build` | `stm32_build` |
| `firmware_flash` | `stm32_flash` |
| `firmware_debug_run` | `stm32_debug_run` |
| `firmware_debug_session` | `stm32_debug_session` |
| `firmware_debug_eval` | `stm32_debug_eval` |
| `firmware_debug_stop` | `stm32_debug_stop` |
| `firmware_serial` | `stm32_serial` |
| `firmware_wave` | `stm32_wave` |
| `firmware_wave_action` | `stm32_wave_action` |
| `firmware_pdf_read` | `stm32_pdf_read` |
| `firmware_datasheet_fetch` | `stm32_ds_fetch` |
| `firmware_datasheet_list` | `stm32_ds_list` |
| `firmware_datasheet_lookup` | `stm32_ds_lookup` |
| `firmware_part_search` | `stm32_part_search` |

以下 25 个 STM32 专用工具不改名，也不提供 `firmware_*`：

`stm32_env_install`、`stm32_project_create`、`stm32_generate`、`stm32_code_patch`、`stm32_ioc_inspect`、`stm32_ioc_plan`、`stm32_ioc_apply`、`stm32_ioc_verify`、`stm32_regs_read`、`stm32_watch`、`stm32_rtt`、`stm32_canvas`、`stm32_assets`、`stm32_cache`、`stm32_dfp`、`stm32_download`、`stm32_firmware_install`、`stm32_layout_fix`、`stm32_board_info`、`stm32_route_plan`、`stm32_sch_read`、`stm32_sch_pins`、`stm32_sch_check`、`stm32_sch_to_ioc`、`stm32_sch_review`。

STM32 实际向 DSH 注册 57 个工具名（41 项能力 + 16 个兼容别名）；加上 ESP32 的 9 项原生入口，内置 provider 共注册 66 个不重名工具。斜杠命令 `stm32-*` 仍保持原名称。命名表在 `src/providers/public-tools.ts`，测试逐项校验 16 + 25 = 41 且无交集。

## 注册、冲突与卸载

`FirmwareProviderRegistry.use(provider)` 校验契约与唯一 id，返回卸载函数。`activate(ctx)` 的行为：

1. 用隔离的收集器执行 provider 注册，不立即把原始定义交给宿主。
2. 为声明的公共名生成 `firmware_*` 与旧名兼容别名；其他工具原样注册。
3. 若 provider 抛错或宿主拒绝注册，撤销本 provider 已登记的全部工具与名字。
4. 不同 provider 不得声明同名工具；冲突即拒绝，已成功的先前 provider 保持不动。

当前只有 STM32 provider 声明 `publicToolNames`，所以这些公共名仍直接由它提供。**多 provider 同时声明同一个 `firmware_*` 的路由策略尚未实现，注册表会拒绝重名。** ESP32 初版使用 `esp32_*` 原生入口，不覆盖 STM32 的 `firmware_*`；将来接入共享路由时必须保留现有旧别名，并把各 provider 的真实 schema/能力边界纳入测试。

## 新增 provider

1. 新建独立模块实现 `FirmwareProvider`，给出真实能力、只读 `detectProject` 与 `register`。
2. 若平台工具调用共享引擎，复用现有纯函数；厂商专有概念保留自己的工具前缀。
3. 只为跨厂商语义成立的工具声明 `publicToolNames`；重名公共能力先设计路由。
4. 在 `src/providers/registry.ts` 的内置列表注册。当前没有外部动态加载或跨插件服务发现。
5. 至少验证：工程识别正反例、注册数量、唯一性、失败回滚、别名与公共名调用结果一致、原有 STM32 工具全部保留。
