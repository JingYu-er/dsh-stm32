# dsh-firmware

[![GitHub stars](https://img.shields.io/github/stars/JingYu-er/dsh-firmware?color=4a6cf7)](https://github.com/JingYu-er/dsh-firmware)
[![license](https://img.shields.io/github/license/JingYu-er/dsh-firmware)](LICENSE)
[![platform](https://img.shields.io/badge/platform-Windows%2010%2F11-4a6cf7)](#已知限制)
[![MCU](https://img.shields.io/badge/MCU-STM32%20family-4a6cf7)](#已知限制)
[![version](https://img.shields.io/badge/version-0.2.0-orange)](https://github.com/JingYu-er/dsh-firmware/releases)

`dsh-firmware` 是面向多芯片固件开发的 [DeepSeek Harness (DSH)](https://github.com/deepseek-ai/deepseek-harness) 插件。当前完整支持 STM32：41 项原生能力、7 条斜杠命令与 1 个随包下发的 SKILL，把「工具链探测 → 建工程 → 改 `.ioc`（含时钟）→ 生成代码 → 编译 → 烧录 → 调试 → 回读寄存器」这条链交给模型执行，另有串口交互（Windows）与会话内的「调试台」面板。

ESP32 provider 已接入为**实验性支持**：9 项 `esp32_*` 工具覆盖 ESP-IDF 检测/安装、板级事实缓存、工程创建与信息、构建、串口烧录和启动日志。第一版真机验收对象是经典 ESP32（ESP32-D0WDQ6、rev v1.1、4 MB Flash、CH340 COM6）；在 ESP-IDF v5.5.7 上已实际完成建工程、编译、460800 串口校验烧录和 5 秒 RTS 复位启动日志采集。其它 ESP32 系列、JTAG 调试、配置事务与通用工具自动路由尚未完成。详见 [ESP32 provider](docs/esp32.md)。

在支持范围内，同一套工具从 F1 到 H7 用法一致；遇到不支持的芯片或功能，调用时会直接说明缺什么，不会给出一份猜出来的结果。

| 能力面 | 覆盖范围 |
| --- | --- |
| 芯片族 | 27 个族：C0 / F0 / F1 / F2 / F3 / F4 / F7 / G0 / G4 / H5 / H7 / L0 / L1 / L4 / L4+ / L5 / MP1 / MP2 / N6 / U0 / U3 / U5 / WB / WB0 / WBA / WL / WL3 |
| HAL 建工程 | 21 个单核族：C0 / F0 / F1 / F2 / F3 / F4 / F7 / G0 / G4 / H5 / H7 / L0 / L1 / L4 / L4+ / L5 / U0 / U3 / U5 / WBA / WL |
| 寄存器建工程 | 21 族，均通过 create→build 编译矩阵 |
| 时钟规划 | 18 族；其中 PLL1 为 H5 / U5 / WBA / L4+ |
| `.ioc` 外设预设 | 按 CubeMX 官方数据派生：串口 / SPI（全双工、只发、只收）/ I2C / TIM PWM / ADC |
| 寄存器名与位域 | F1 |
| 烧录后端 | probe-rs（CMSIS-DAP / DAPLink 优先）与 OpenOCD / STM32CubeProgrammer 回退 |
| 设备支持包 | `stm32_dfp` 按型号下载并缓存 CMSIS DFP（SVD / 启动文件 / Flash 算法） |
| ESP32（实验性） | 经典 ESP32 + ESP-IDF v5.5.7 + 串口；9 项 `esp32_*` 工具，不声明 JTAG/调试或其它芯片已完成 |

**English:** [README_EN.md](./README_EN.md) · **更新日志：** [CHANGELOG.md](./CHANGELOG.md)

[快速开始](#快速开始最小验证空目录到灯在闪) · [工具参考](#工具参考) · [斜杠命令](#斜杠命令) · [调试台](#调试台面板) · [配置](#配置) · [已知限制](#已知限制) · [排错](#排错) · [规格书](docs/dsh-stm32-plugin-规格.md)

## 拆分说明（0.1.9 起）

硬件侧能力（画原理图、PCB、Gerber、3D、BOM、叠层/阻抗、EMC、机械）已拆到独立插件 **dsh-ecad**，本插件只保留固件侧：工具链、`.ioc` 事务、建工程、编译、烧录、调试、串口/RTT/监视、证据与调试台，另保留「查看 KiCad 原理图、对照引脚、一键评审、导出 `.ioc` 草案」这些固件闭环需要的读图能力。

两个插件通过 `<工程>/dsh/mcu.json`（本插件写，`schema: dsh-mcu/1`，含 `.ioc` 的 sha256 指纹）交换 MCU 事实；同名工具不会重复注册。

## 它能做什么

多数「让 AI 编写 STM32 代码」的方案止于代码层：产出一段 `main.c`，能否编译、烧录后灯是否按预期闪烁，仍要在 CubeMX、终端与调试器之间手工确认。模型看不到板子，也就无法对结果负责。

本插件把硬件侧接入 DSH：`.ioc` 可读可改（事务 + 回滚），代码只写入 `USER CODE` 块，生成与编译返回真实报错行，烧录不与调试器抢占探针，烧录后读回寄存器状态。每一步都有可核对的结果（计划编号、`文件:行:列`、`Verified OK`、`GPIOC.ODR` 的 bit13，有寄存器表时直接给出 `ODR13=1`），模型据此决定下一步。

| 环节 | 手工流程 | 本插件 |
| --- | --- | --- |
| 建工程 | GUI 配置时钟树、引脚与工程参数，生成 CMake，手写 `launch.json` | `stm32_project_create` 约 2 秒产出模板工程（与 CubeMX GUI 产物一致，`.vscode` 内两份配置就位） |
| 改配置 | GUI 修改后重新生成，担心 `USER CODE` 丢失 | `stm32_ioc_plan` 先出差异（不写盘）→ 确认 → `stm32_ioc_apply` 带校验、备份与失败回滚 |
| 写代码 | 整文件编辑，易写入生成区，重新生成后丢失 | `stm32_code_patch` 只写 `USER CODE` 块，块外逐字节保留 |
| 编译 | Keil，或自行维护 CMake 与 VS Code 任务 | `/stm32-build [目录] [--clean]` |
| 烧录 | Keil，或手写 `tasks.json` 调 openocd | `/stm32-flash [目录]` |
| 验证 | 断点调试，手工查看寄存器 | `stm32_regs_read` 回读状态：`GPIOC.ODR` 两次采样确认计数递增，`AFIO.MAPR` 确认 SWD 未被固件关闭 |
| 调试 | 按 F5 手动下断点，结束再关会话 | `firmware_debug_run` 停在 `main` 抓取一次现场后释放探针；连续调试才开 `firmware_debug_session`，空闲自动关闭 |

## 安装

### 安装插件

只需先具备 DSH 本体，工具链可以稍后补。

```powershell
dsh plugin --profile desktop add dsh-firmware
```

`dsh plugin` 等价于在 profile 目录执行 `pnpm add`，并把 `dsh-firmware` 写入该 profile 的 `dsh.profile.bundles`。安装后完全退出 DSH 再启动（插件层只在进程启动时加载）。

- 校验：`dsh plugin --profile desktop why dsh-firmware` 显示 `0.2.0`
- 卸载：`dsh plugin --profile desktop remove dsh-firmware`，随后重启 DSH
- 装到 Web：把 `desktop` 换成 `web`

### 从 dsh-stm32 0.1.x 升级

0.2.0 起仓库、npm 包和 DSH 插件名改为 `dsh-firmware`。旧包不会自动升级为不同包名的新包，请先卸载旧包，再安装新包：

```powershell
dsh plugin --profile desktop remove dsh-stm32
dsh plugin --profile desktop add dsh-firmware@0.2.0
```

此版本只迁移对外身份，**现有工程与用户数据不需要迁移**：工具仍叫 `stm32_*`、斜杠命令仍叫 `stm32-*`，API 仍使用 `/dsh-stm32/api/*`，工程清单与缓存路径仍为 `.dsh-stm32`、`%LOCALAPPDATA%\dsh-stm32`、`~/.dsh-stm32`，环境变量仍识别 `DSH_STM32_*`。这些旧名称属于兼容层，不代表仍只支持 STM32；多厂商工具的 `firmware_*` 命名将在 ESP32 等后续平台落地时统一引入。

### 补齐工具链

插件装好后即可解析 `.ioc`、查看引脚 / 时钟 / 中断、预览计划；真正编译、烧录、调试时才需要编译器与探针工具。

| 要做什么 | 需要什么 | 怎么补 |
| --- | --- | --- |
| 编译 | `arm-none-eabi-gcc`、`cmake`、`ninja` | `/stm32-setup` 一条命令装齐（MSYS2 + 工具链，约 300 MB），或自行安装后由插件自动发现 |
| 烧录、调试 | `openocd`、`arm-none-eabi-gdb`（或 `gdb-multiarch`）、CMSIS-DAP / ST-Link 探针 | 同上；探针驱动由系统识别，无需额外配置 |
| 生成代码、建 HAL 工程 | STM32CubeMX（含内置 JRE）与其固件包 | 从 ST 官网安装 CubeMX（需 ST 账号），插件自动定位安装位置；固件包在 CubeMX 包管理器内安装 |

ESP32 使用独立工具链，不经过上述 STM32 安装器：

```json
{ "esp32_env_install": { "targets": ["esp32"] } }
```

默认只出安装计划；确认后传 `dryRun:false, confirm:true` 才实际下载到 `D:\Espressif\esp-idf` 和 `D:\Espressif\espressif-tools`。随后用 `esp32_doctor` 检查、用 `esp32_probe { "port": "COM6" }` 读取真实板卡事实。不要把 STM32 的 COM4/COM5 传给 ESP32 工具。完整命令与边界见 [ESP32 provider](docs/esp32.md)。

不确定缺什么时，先看诊断：

```text
/stm32-env      # 编译 / 烧录 / 调试 / 生成四项能力逐项列出缺件、安装位置与安装方式
/stm32-setup    # 先出计划，确认后执行安装，结束后自检
```

`/stm32-env` 在没有装任何工具链时也能用：它只执行版本查询，不写盘、不联网。

### 开工前检查

```text
/stm32-doctor
```

只读体检：工具链是否齐备、是否有残留的 openocd / gdb 进程占用探针、gdb 端口是否被占用、工程内 `.elf` 与 `.ioc` 是否就位、`.ioc` 是否存在会导致烧录后失联的配置。

### 运行期从官方上游派生的数据资产

npm 包不发布芯片事实或 SVD 精简表快照，也不依赖任何自建资产仓。首次真正用到某族时现场生成并缓存：芯片事实取自 ST 官方开放引脚数据 `STMicroelectronics/STM32_open_pin_data` 与官方 CMSIS 设备仓，启动文件/设备头/RAM 以官方清单、XML 与链接脚本为准；F1 SVD 从 CMSIS-SVD 上游的 ST 原始 SVD 现场转换。**非 F1 HAL 的 `.ioc` 族模板仍保存在仓库 `assets/ioc/family` 并随 npm 包发布**，创建工程时直接复用，不再调用本机 CubeMX 现场生成模板；`assets/ioc/minimal` 作为参考模板、`assets/templates/family` 作为原始模板输入也只保存在仓库。运行期派生缓存默认位于 `%LOCALAPPDATA%\dsh-stm32\cache\upstream`，24 小时内复用、损坏自动重建；`stm32_assets list/verify` 查看与校验，`stm32_cache purge` 清理。`DSH_STM32_OFFLINE=1` 时不访问网络，只读已缓存的数据，仓库内 `.ioc` 模板照常可用。**CMSIS 设备头、启动文件、内核头和原始链接脚本同样不发布在包内**：寄存器路线按型号从官方上游获取，HAL 路线从本机 CubeMX 固件包取工程文件。细节见[数据资产说明](docs/data-assets.md)。

### 从源码安装

仅开发或需要改代码时使用。`npm install` 与 `npm run build` 的说明见[开发与测试](#开发与测试)。

```powershell
git clone https://github.com/JingYu-er/dsh-firmware.git
cd dsh-firmware
npm install --no-audit --no-fund   # 仅安装 typescript
npm run build                      # tsc -> lib/，提交前必须执行
```

挂载到 profile 时用 `link:`，不要用 `file:`：

```powershell
cd "$env:USERPROFILE\.dsh\profiles\desktop"
pnpm add "link:D:\path\to\dsh-firmware"

# 在同一目录的 package.json 中把 "dsh-firmware" 追加到 dsh.profile.bundles
# 随后重启 dsh（插件层只在进程启动时加载）
```

原因：`nodeLinker: hoisted` 下 `file:` 会被复制成真实目录，重新编译出的 `lib/` 不会被宿主读取，表现为「改完代码、重启仍为旧行为」。`link:` 读取工作区里的 `lib/`，改完仍需重启 DSH 重新加载。

## 快速开始：最小验证（空目录到灯在闪）

这条链路已在真板验证，全程由模型调用工具完成。各步使用同一套工具，闪灯只是最小样例。

| 步 | 动作 | 工具 | 实测耗时 |
| --- | --- | --- | --- |
| 1 | 体检：工具链、被占用探针、端口、`.elf`、`.ioc` 告警 | `firmware_doctor` | 约 2 秒 |
| 2 | 空目录建 CMake 工程骨架（含已配置 SWD 的 `.ioc`） | `stm32_project_create` | 约 2 秒 |
| 3 | 按 `.ioc` 无头运行 CubeMX，产物落到 `Core/` | `stm32_generate` | 首次 130–175 秒；`.ioc` 与产物未变时跳过（小于 1 秒） |
| 4 | 编译（首次自动 `cmake --preset`） | `firmware_build` | 配置约 5 秒 + 编译 3 秒 |
| 5 | 只烧录：program + verify + reset | `firmware_flash` | 2.1–2.6 秒 |
| 6 | 回读 `GPIOC.ODR`（或地址 `0x4001100C`），确认状态翻转 | `stm32_regs_read` | 0.4–1.3 秒 |

第 6 步的符号写法使用首次调用时从上游 ST 原始 SVD 生成的 F1 精简表（缓存复用）。没网或未缓存时可改用地址 `0x4001100C`，报告中不会有寄存器名与位域解释；联网后重试即可恢复符号解释。

模型侧只需一句：「在 `D:\work\blink` 建一个 STM32F103C8T6 的闪灯工程，编译并烧录」。

最小验证覆盖「建工程 → 生成 → 编译 → 烧录 → 回读」整条链路，没有闪灯专用步骤；真实项目走同一链路，差异在于 `.ioc` 里的外设数量、`USER CODE` 块数量与代码规模。

| 完整项目中的操作 | 路径 | 验证状态 |
| --- | --- | --- |
| 外设配置：GPIO / 定时器 / USART / I2C / SPI / ADC / DMA / 中断 | `stm32_ioc_plan`（GPIO 按芯片引脚表校验）→ `stm32_ioc_apply` → `stm32_generate` | GPIO、时钟、SWD 已上板实测；其余外设机制相同，未逐项实测 |
| 新增外设后补 HAL 源 | 在 `cmake/stm32cubemx/CMakeLists.txt` 的 `STM32_Drivers_Src` 中加入 `stm32f1xx_hal_<外设>.c`，或写入 `cmake/user/CMakeLists.txt` | 需手工补齐：插件只放置 `Src/` 与 `Inc/`，CubeMX 生成的 `cmake/**` 不搬运 |
| 多源文件与自定义模块 | 写入 `cmake/user/CMakeLists.txt`，模板已留位置 | 位置就位，未单独实测 |
| 业务代码 | `stm32_code_patch` 按块写入，重新生成时按标签搬回 | 已实测（追加 / 替换；标签写错时会列出全部可用标签） |
| 调参、改时钟 | `.ioc` 事务：先出差异 → 校验 → 备份 → 失败回滚 | 已实测 |
| 确认外设运行 | `stm32_regs_read` 读任意外设寄存器：符号名 `TIM2.CNT` / `USART1.SR` / `ADC1.DR`，或物理地址 `0x40000024`；只写外设名 `GPIOC` 时输出该外设全部寄存器 | 地址写法已上板实测；符号名与位域复测中 |
| 查看现场 | `firmware_debug_run` 停在 `main` 抓取一次；连续调试用 `firmware_debug_session` + `firmware_debug_eval` | 已实测（停在 `main () at main.c:67`） |

边界集中在[已知限制](#已知限制)：HAL 建工程覆盖 21 个单核族，寄存器建工程覆盖 21 族（验证板为 C8T6），宿主仅在 Windows 验证，探针默认 CMSIS-DAP，新增外设需手工补 HAL 源。外设种类不受工具限制：`.ioc` 里能配置的能力都走同一链路；除闪灯外的外设尚未逐项上板实测，正式开工前建议先执行 `/stm32-doctor`。

## 工具参考

STM32 引擎由内置 `stm32` provider 提供。通用工作流现有 16 个 `firmware_*` 公共工具名，旧 `stm32_*` 仍注册为等价兼容别名；CubeMX、`.ioc`、SVD、CMSIS DFP、USER CODE 等 25 个 STM32 专用工具保留 `stm32_*`，不伪装成跨平台能力。同名能力调用同一实现，当前只存在 STM32 provider；新增芯片平台实现 `FirmwareProvider` 契约即可接入。下面的表格以推荐的公共名为准。

公共工具名：`firmware_doctor`、`firmware_project_export`、`firmware_build`、`firmware_flash`、`firmware_debug_run`、`firmware_debug_session`、`firmware_debug_eval`、`firmware_debug_stop`、`firmware_serial`、`firmware_wave`、`firmware_wave_action`、`firmware_pdf_read`、`firmware_datasheet_fetch`、`firmware_datasheet_list`、`firmware_datasheet_lookup`、`firmware_part_search`。

### 环境与工程

| 工具 | 用途 |
| --- | --- |
| `firmware_doctor` | 只读体检：工具链是否齐备、是否有残留 openocd / gdb、gdb 端口是否占用、`.elf` 与 `.ioc` 是否就位；按芯片输出能力与已知问题 |
| `stm32_route_plan` | 按具体工程与需求评估 HAL 路线与寄存器路线的开发代价，并区分可自动安装与需人工安装的缺件 |
| `stm32_env_install` | 安装 MSYS2 与工具链组件（gcc / gdb / openocd / cmake / ninja），默认只出计划，`dryRun:false` + `confirm:true` 才执行；只写用户级 PATH，不请求管理员权限 |
| `stm32_download` | 只下载不安装：J-Link 官方直链 + 校验和；CubeMX / CubeProgrammer 打开官方页或校验本地文件 |
| `stm32_firmware_install` | 下载并组装 STM32Cube 固件包，优先官方压缩包，失败回退 GitHub 拼包；默认只出计划 |
| `stm32_assets` | 查看、校验运行期从官方上游派生的缓存（已生成的族事实、F1 SVD）；清理派生缓存；仓库内 `.ioc` 模板随包保存、不计入派生缓存 |
| `stm32_cache` | 查看、校验、拉取、清理下载缓存（寄存器版 CMSIS 模板，以及 `upstream:*` 运行期派生条目） |
| `stm32_project_create` | 建工程：`route:"hal"` 用模板 + 固件包，`route:"register"` 建不依赖 CubeMX 的寄存器工程；两条路线均生成 `openocd.cfg` |
| `firmware_project_export` | 工程打包为 zip，默认排除 `build/`、`.dsh-stm32/`、`node_modules/`、`.git/`，可附编译产物 |
| `stm32_layout_fix` | 检查并把配置文件归位：工作区索引在 `<工作区>/.dsh-stm32/workspace.conf`、工程描述在工程根；默认只报计划，`apply=true` 才改文件（先备份 `.bak`） |

### `.ioc`：查看与修改

| 工具 | 用途 |
| --- | --- |
| `stm32_ioc_inspect` | 只读解析：型号、引脚、信号、使能外设、中断、时钟树、工程设置与风险提示 |
### 外设预设（S187）

`stm32_ioc_plan` 的 `peripherals` 直接用名字，插件负责写全套键（引脚 `Mode`+`Signal`、`<IP>.IPParameters` 与各参数）：

| 预设 | 引脚 | 备注 |
| --- | --- | --- |
| `USART1` / `USART2` / `USART3` | PA9+PA10 / PA2+PA3 / PB10+PB11 | 默认 115200 8N1 |
| `SPI1` / `SPI2` | SCK+MISO+MOSI（PA5/PA6/PA7、PB13/PB14/PB15） | **全双工三根脚必须齐**；缺一根 CubeMX 会把整个外设静默丢掉，生成结果里没有 `MX_SPI1_Init` |
| `SPI1:tx` / `SPI1:rx` | SCK+MOSI / SCK+MISO | 单向：`SPI_DIRECTION_1LINE` + `TransmitOnly_Master` / `ReceiveOnly_Master` |
| `I2C1` / `I2C2` | SCL+SDA（PB6/PB7、PB10/PB11） | 100 kHz、7 位地址，外部上拉自备 |
| `TIM2:1` … `TIM4:1` | PA0 / PA6 / PB6 | PWM，默认 1 kHz、50% |
| `ADC1` / `ADC2` | PA1 | 单通道单 rank |

生成完如果某个外设「启用了却没出现初始化函数」，`stm32_generate` 会点名提醒——这类丢弃是 CubeMX 的静默行为，不是编译错误。

| `stm32_ioc_plan` | 计算逐键差异（不写盘）：支持外设预设、引脚、中断、调试口、时钟规划与批量置键 |
| `stm32_ioc_apply` | 写入计划：源文件校验 → 备份 → 原子替换；支持按备份回滚 |
| `stm32_ioc_verify` | 由 CubeMX 自己重读 `.ioc`，指出被静默丢弃的外设与缺失的初始化 |

### 流程图规则

`diagram` 是功能框架，不是逐元件原理图：

- 按功能聚合：主控、NFC 天线与标签、光检测、供电、调试接口、按键；模块内部连接不画线。
- 连线只在模块之间，标签归纳为 I2C / SPI / UART / ADC / LED / PWM / SWD 这类总线名。
- 电源网络（VCC、GND）单独列出，不进连线；端点过多的网络同样不进框图。
- 布局由插件生成：主控居中、模块绕环，连线从面对对方的一侧进出，能直不拐。

这些规则同时写在插件的技能文本里，读图与画图用的是同一套口径。

### 原理图（KiCad 10）

| 工具 | 用途 |
| --- | --- |
| `stm32_sch_read` | 只读解析 KiCad 工程：图纸树、元件、网络、电源网络，以及模块框图（哪两块电路相连、走什么总线） |
| `stm32_sch_pins` | 主控引脚矩阵：每个脚的网络名、类型、是否悬空，并按 CubeMX 数据库给出可复用信号候选 |
| `stm32_sch_check` | 检查原理图本身，并与 `.ioc`、`.kicad_pcb` 对账：缺值、缺封装、SWD / BOOT0 / 电源缺失、网络被拆开 |
| `stm32_sch_review` | 原理图一键评审：读图、规则检查、`.ioc` 草案一次跑完，只给结论与需要人决策的脚，不写盘 |
| `stm32_sch_to_ioc` | 把引脚连接转成 `.ioc` 配置草案：每个脚给出建议信号、置信度与候选，纯 GPIO 网络给输入/输出建议；硬件复用对不上时给软件模拟退路与代价；只读，不写 `.ioc` |

版本范围是 KiCad 10（`version 20260306`）。元件库内嵌在图纸里，不要求安装 KiCad，也不读 `sym-lib-table`；只跟随根图纸引用到的子图，`.history/` 与其他历史版本不参与解析。对账判据是连通性：同一 PCB 网络上的焊盘，在原理图里必须属于同一网络；名字不一致只作提示。工具只读，不改原理图，也不改工程配置；`stm32_sch_to_ioc` 的草案要交给 `stm32_ioc_plan` 才落盘，且对不上库信号的脚会列在待确认里。

### 硬件侧（已拆到 `dsh-ecad`）

tscircuit 电路、KiCad 工程与板子、放置与布线、ERC/DRC 与可制造性、Gerber、3D、BOM、叠层与阻抗、EMC、机械与交付打包，都在独立插件 **dsh-ecad** 里，工具名以 `stm32_ecad_*` 与 `stm32_pcb_*` 开头。

本插件只保留上面那五个只读的原理图工具与 `.ioc` 草案——它们是「先看图、再配 `.ioc`、再写代码」这条固件闭环的入口，其余硬件工作不在这一侧。

### 代码与构建

| 工具 | 用途 |
| --- | --- |
| `stm32_code_patch` | 只写 `USER CODE BEGIN/END` 块内内容，块外逐字节保留；写前备份 |
| `stm32_generate` | 无头运行 CubeMX，产物落到 `Core/`，`USER CODE` 按标签搬回；`.ioc` 未变时跳过 |
| `firmware_build` | 编译：自动推断构建目录与 `.elf`，返回错误行、警告数、FLASH / RAM 占用；可转出 hex / bin；构建缓存（CMakeCache）与当前工程对不上时点名原因，`reconfigure: true` 清缓存重配 |

### 烧录、调试与运行时

| 工具 | 用途 |
| --- | --- |
| `firmware_flash` | 只烧录：program + verify + reset，烧完释放探针；烧前检查 Serial Wire；失败时给出探针错误的分类与处理建议 |
| `firmware_debug_run` | 烧录后停在 `main`，抓取寄存器、调用栈与局部变量，随后复位运行并释放探针 |
| `firmware_debug_session` | 开启长调试会话（空闲与总时长受限），供 `firmware_debug_eval` 连续使用 |
| `firmware_debug_eval` | 在调试会话中执行 gdb 命令：读变量、寄存器、调用栈、内存 |
| `firmware_debug_stop` | 关闭调试会话并释放探针 |
| `stm32_regs_read` | 按地址或符号名读寄存器，有寄存器表时解析位域；读取时短暂暂停，读完继续运行，不复位芯片 |
| `stm32_watch` | 登记表达式并采样（含差值）；`kind=write/read/access` 装为硬件观察点，受芯片观察点数量限制 |
| `stm32_rtt` | RTT 通道：固件侧把控制块放在 RAM，主机侧经 openocd 读取，输出带级别与时间戳 |
| `firmware_serial` | 串口交互（Windows）：`list` / `open` / `read` / `send` / `transact` / `status` / `close` |
| `stm32_canvas` | 操控“画布”页面：`get` 读取摘要或检索 ELF 变量；`apply` 按语义节点、连线、自动排版配置并保存；`undo` 撤销上次 Agent 写入。写入带 revision 并发保护，不自动启动采样 |

### 固件中的 RTT 接入（最短示例）

```c
/* USER CODE BEGIN 0 */
static char rtt_buf[3][1024];
static void rtt_init(void) {
  /* 控制块按 SEGGER 约定放在 RAM：acId / acName / 三个环，见 templates/ 中的 rtt.h */
}
/* USER CODE END 0 */
```

完整实现见 `templates/` 内的 RTT 模板；通道数与环大小由 `RTT_UP_CHANNELS` / `RTT_BUF_SIZE` 控制（默认 3×1 KB = 3 KB `.bss`，C8T6 只有 20 KB RAM）。

### PDF 读取（数据手册与原理图）

依赖 poppler（`pdftotext` / `pdfinfo` / `pdftoppm`）：`pacman -S --needed mingw-w64-ucrt-x86_64-poppler` 装进 MSYS2，`firmware_doctor` 会显示版本。

| 用途 | 调法 | 得到什么 |
| --- | --- | --- |
| 判断这份 PDF 能不能读文字 | `mode=info` | 页数、纸张、有无文字层；描边字体的 PDF 会明确提示只能看图 |
| 查参数、读表格 | `mode=text` + `first`/`last` | 保版面的文字，表格按列对齐 |
| 找「第几页有什么图」 | `mode=figures` | 图注清单与页号 |
| 读某个参数表的行与列 | `mode=table` | 列名、行数据、置信度；切不全是 medium，配同页原文核对 |
| 看曲线、框图 | `mode=render` + `page`/`dpi`/`crop` | PNG 路径，交给视觉读图；抠数字用 300–400 dpi 并收紧裁切 |

读图得到的是形态与量级（约 ±0.5 个最小刻度），不是精确数值；精确参数优先查同页表格。

### 数据手册缓存

非 STM32 器件（LDO、运放、传感器、接口芯片）第一次用到时，把厂商手册抓下来存本地：

- `firmware_datasheet_fetch code=C25137` 按立创编号抓；`all=true` 抓本工程 `circuit` 源码里出现的全部 `jlcpcb:` 器件；`file=` 手工导入 PDF（反爬或没有编号时的退路）。
- 缓存位置 `~/.dsh-stm32/datasheets/<编号>/`（`meta.json` + 以内容 sha256 命名的 PDF），可用 `DSH_STM32_DATASHEETS` 改目录。命中缓存时**不联网**；抓取失败记 24 小时负缓存，`refresh=true` 可强制重试。
- 器件编号来自工程里的 `circuit` 源码；手册缓存与 `dsh-ecad` 共用同一目录。
- `firmware_datasheet_lookup code=C25137 kind=electrical` 直接翻到电气特性那一页：先读前 40 页建一次索引（只记页号），之后按页取正文。
- `firmware_datasheet_list` 看已缓存哪几份、占多少空间。
- 手册的引脚表可兜底 `stm32_sch_to_ioc`：`stm32_sch_to_ioc datasheet=C25137`，器件库没有这个脚的信号时，用手册「Pin name / Alternate functions」两列补候选，结果标 `（手册）`。
- 缓存清理：`firmware_datasheet_list remove=C25137` 或 `olderThanDays=180`，返回删了哪些、释放多少字节；面板「手册 x/y（N.N MB）」只读，删除走工具。
- 曲线图不用靠眼睛估：`firmware_pdf_read file=DS14721.pdf mode=curve page=44` 按色相分出每条曲线，用纵/横刻度做线性标定，返回 (x, y) 序列；图例文字认不出，序列按色相命名。
- 抓到之后直接 `firmware_pdf_read file=C25137`（或写型号）就能读，不必再给路径——引脚、电气参数、时序都从这里取，不靠记忆编。
- 按型号、参数或立创编号查件（价格、库存、封装、手册地址）：`firmware_part_search query="SSD1306 I2C"`；结果按查询缓存 24 小时，接口没给封装时如实留空。
- 把 `.ioc` 里的事实写成 `dsh/mcu.json` 供别的插件读：`stm32_board_info write=true`（型号、封装、时钟、调试口、引脚、外设、中断数，附 `.ioc` 的 sha256，改过要重生成）。

## 斜杠命令

| 命令 | 说明 |
| --- | --- |
| `/stm32-doctor` | 体检：工具链、残留进程、端口、`.elf` 与 `.ioc` 告警 |
| `/stm32-env` | 工具链体检：编译 / 烧录 / 调试 / 生成四项能力缺什么、装在哪、如何安装 |
| `/stm32-setup` | 体检 → 安装计划 → 确认后安装 → 自检 |
| `/stm32-build [目录] [--clean]` | 编译（CMake + Ninja，默认 `build/Debug`），`--clean` 先全清 |
| `/stm32-flash [目录]` | 只烧录：program + verify + reset，结束后释放探针 |
| `/stm32-debug [目录]` | 烧录并进入调试，停在 `main`，之后可用 `firmware_debug_eval` |
| `/stm32-stop` | 关闭调试会话、释放探针，之后可在 VS Code 中按 F5 |

## 调试台（面板）

会话页签内的「调试台」按编辑器的方式排：顶部一条标题栏（占位页签先写 demo1 / demo2，右侧是工程选择），左缘活动条提供文件 / 状态 / 通道 / 调试 / 画布五个入口，中间是各活动视图（文件页签与代码打开即可编辑、`Ctrl+S` 保存，写前自动备份），最底下一条状态条，需要时再从右缘拉出会话栏。侧栏与会话栏的宽度都能用鼠标拖，拖过之后记在本机，下次打开还是这个宽度。只在人在旁边时真正会看的东西——工程文件、实时输出、当前构建与烧录、以及「现在能不能干活」（会话、探针、串口状态）。没打开文件时中栏给一句「从左侧打开文件」，不拿串口输出占位。

| 区域 | 内容 | 操作 |
| --- | --- | --- |
| 标题栏（顶部） | `[ 调试台 ]`、两个占位页签 demo1 / demo2、工程选择 | 点页签（暂为空页）、下拉切工程 |
| 活动条（左缘） | 文件 / 状态 / 通道 / 调试 / 画布：文件看工程文本，状态看连接与探针，通道是串口 / RTT / 蓝牙 / WiFi 波形与发送工作台，调试负责构建、调试与烧录，画布是流程与仪表盘 | 点击切换；右缘的会话栏可拖出或收起 |
| 文件（左栏） | 工程内可读文本（源码、.ioc、CMake、链接脚本、文档），按目录分组 | 点文件在中栏打开，宽度可拖 |
| 代码（中栏） | 文件页签 + 编辑器（CodeMirror 6，C/C++ 语法高亮、行号、当前行、括号匹配）；外观取 VS Code 2026 的 Dark/Light Modern 令牌；路径限定在工程内 | 打开即可直接改，`Ctrl+S` 保存、`Ctrl+Z` 撤销、`Ctrl+F` 查找、`Ctrl+H` 查找与替换（右上角悬浮面板）、`Ctrl+/` 切换行注释、`Tab` 缩进；未保存的页签与面包屑打 ● |
| 通道工作台 | 串口 / RTT / 蓝牙 / WiFi 数据源；通道协议、波特率与采样周期，波形 / 条形图 / 直方图 / 频域、暂停、清空、导出与引用到对话 | 选来源、打开或关闭端口、切换图形与参数、发送串口行、截图或引用当前区间 |
| 调试 | 当前构建、调试会话与烧录入口 | 按页面状态构建、启动 / 关闭调试会话或烧录 |
| 画布 | 流程 / 仪表盘两种视图：ELF 变量采样、通道数据源、运算与子流程、曲线 / 监视表 / 3D 姿态等可视化；节点与仪表盘保存到工程 | 运行、暂停 / 继续、清空采样；编辑节点与连线；参见[画布说明](docs/canvas.md) |
| 状态（左栏页） | 连接、事件数、在途调用；调试会话、探针、串口；构建与烧录（体积、elf 校验和、与上次是否同一个文件） | 打开/关闭会话、刷新、开串口、直接构建与烧录 |
| 会话（右栏） | 本会话历史的镜像：用户与助手的消息、思考与工具调用（默认折叠） | 从活动条拉出或「收起」、拖宽度；Enter 发送、Shift+Enter 换行 |
| 状态条（底部） | 连接、工程、事件数、失败数、最近构建、版本 | 只读 |

配色、圆角与按钮形状跟侧栏的「知识库」面板同一套：底 `#14161a`、面板 `#191d24`、按钮 `#232833`、发丝线 `#2a2e36`、强调 `#9cc7ff`，按钮与输入 6 px 圆角、卡片 8 px，界面字体 `system-ui`、代码 `ui-monospace`。

右栏与对话页共用同一条历史：读的是宿主给这条会话的事件日志，发送走会话自己的入口，所以在面板里发的话在对话页同样出现，反之亦然。宿主在会话区下面那个输入框在所有视图间共用，调试台自带输入框，因此把它临时隐藏、切换视图时还原。

保存只写工程里的文本文件（512 KB 以内、保留原换行），写前备份到 `~/.dsh-stm32/file-backups/`；`main.c` 这类有 `USER CODE` 标记的文件，改动落在标记之外时面包屑会提示「下次 CubeMX 重新生成会覆盖」，但不阻止保存。

事件时间线、失败归因、引脚与时钟表、产物清单、`.ioc` 变更都不在面板里：这些内容 AI 读得比人快，对话里也已经逐条报过，面板再列一遍只是请人重读一次。需要时让 AI 调工具、或在对话里要一份汇总即可。
工程身份只认插件自己的清单 **`<工程根>/.dsh-stm32/project.json`**（`schema: 1`、`kind: "dsh-stm32.project"`、名称与创建时间）。HAL、寄存器版、KiCad 或未来其他芯片工程都按这份清单发现；`.ioc`、`CMakeLists.txt`、`.kicad_pro`、`program/` 等只用于判断已知工程内部的布局，不再用来猜“这是不是一个 dsh-stm32 工程”。首次创建工程或首次在已有工程上使用插件时写入清单，已有清单不重复改写。程序目录取 `program/`、`firmware/`、`app/`、`user/`、`fw/`、`code/` 或工程根；这些候选都不命中时在该工程内按深度 2 扫描 `*.ioc`，命中的父目录就是程序目录；KiCad 工程取 `hardware/`、`kicad/`、`hw/`、`pcb/`（都没有时扫描 `*.kicad_pro`）；配置与基线在工程根的 `.dsh-stm32/`。两处位置可写进工程根的 `dsh-stm32.conf`（`firmware=` / `hardware=`），写了 `ioc=` 时以该文件所在的目录为准。工作区索引固定写在 `<工作区>/.dsh-stm32/workspace.conf`，工程描述固定写在工程根，放错时用 `stm32_layout_fix` 一键归位（先备份）。

打开面板会先补齐本会话最近的记录，之后实时追加。事件每 30 秒写入 `~/.dsh-stm32/evidence/<日期>/<会话>/`，可回放、导出；默认保留 7 天、最近 20 个会话，可在配置里调整。面板只展示本插件自己的工具调用，不含其他工具的调用。面板只显示本会话的工程与调试会话：换到另一个工作区的会话时，没有工程就是空面板，不会借用别的会话的工程与调试输出。

## 串口（Windows）

`firmware_serial` 提供七个动作：`list` / `open` / `read` / `send` / `transact` / `status` / `close`。打开端口后由插件持有，一次一个端口，默认 115200 8N1、无流控、DTR / RTS 不拉高，回合结束时自动关闭。

- 平台：仅 Windows；Linux 与 macOS 返回 `unsupported-platform`。
- 端口：`list` 枚举可用端口；端口参数按设备记忆，换 COM 号后可复用。
- 读：`read` 支持游标，只返回游标之后的新行。
- 写入：`send` 发送一行，`transact` 发送并等待匹配回包（正则）。
- 保留：`persist=true` 跨回合保留端口。

参考验证板为 CH340（`1A86:7523`，COM5，115200）。同一板上的 DAPLink 虚拟串口（`c251:f001`，COM4）不承载应用串口数据。

## 设计要点

- **只写自有文件**：`.ioc` 走事务（计划 → 校验 → 备份 → 替换），生成区只写 `USER CODE` 块，其余生成文件不由插件修改。
- **烧录与调试分离**：`firmware_flash` 不建立调试会话，烧完即释放探针；需要调试时才开 `firmware_debug_session`，空闲自动关闭，避免与 VS Code 抢占探针。
- **结论附证据**：失败时给出编译器 `文件:行:列`、探针错误分类、寄存器读数，而不是模糊描述。
- **缺什么就说什么**：芯片、时钟或调试脚本不受支持时，报错直接说明缺哪一项，不猜测、不静默跳过。
- **只改工程里的文本**：面板的编辑器写的是工程内的文本文件（512 KB 以内、写前备份、保留原换行），不碰宿主自身状态，也不做 Git 操作。
- **外观取 VS Code 的默认令牌**：亮暗跟随宿主（读页面底色判断，不猜主题名），配色与圆角取 `dark_modern` / `light_modern` 与 `baseSizes`，图标用官方 Codicons（CC-BY-4.0，随包发布、由插件自己的静态路由供给）。
- **编辑器内核是 CodeMirror 6**（MIT）：产物随插件发布在 `client/vendor/cm6/`，由插件自己的静态路由发出来，不联网、不引 CDN。

## 配置

### 配置文件（`~/.dsh-stm32/config.json`）

工具链位置由插件维护：`stm32_env_install` 安装后写入该文件，后续工具直接读取，无需重启 DSH 或设置环境变量。也可手工编辑：

```json
{
  "version": 1,
  "msys64": "E:/msys64",
  "binDirs": [],
  "packages": ["mingw-w64-ucrt-x86_64-arm-none-eabi-gcc", "mingw-w64-ucrt-x86_64-cmake"],
  "cubeMxRoot": "",
  "updatedAt": "2026-02-01T00:00:00.000Z"
}
```

`binDirs` 为空时由 `msys64` 推导 `<msys64>/ucrt64/bin`。文件损坏（JSON 非法）视为不存在，不影响其他功能。

优先级：工具参数（`binDirs` / `cubeMxRoots`）> 环境变量 > 配置文件 > 内置默认值。内置默认值只含 Windows 常见位置，不含任何机器专属路径。

### 设置面板

DSH 设置内的「STM32 工具链」页提供三张卡片：

- **装在哪**：读取并保存 `msys64` / `cubeMxRoot` / 额外 `binDirs`，保存后下一条工具调用即生效。
- **缺什么**：执行一次探测（只读版本查询），逐项显示路径、版本、缺失原因，以及编译 / 烧录 / 调试 / 生成四项能力徽章。
- **装工具链**：先出计划（步骤、下载体积、PATH 与配置变更），确认后执行；过程显示步骤与日志尾部。

### 下载缓存与固件包

- **运行期派生数据**：芯片事实按族由 ST 官方开放引脚数据与官方 CMSIS 仓现场派生；F1 SVD 从上游原始 SVD 现场转换。结果写入 `cache/upstream` 并记录 sha256/来源，24 小时内复用、坏缓存自动重建。非 F1 HAL `.ioc` 族模板保存在仓库 `assets/ioc/family` 并随包发布，不进入派生缓存。`stm32_assets list/verify` 查看，`stm32_cache purge` 清理。完整口径见[数据资产说明](docs/data-assets.md)。
- 寄存器版 CMSIS 模板首次使用时下载到缓存（默认 `%LOCALAPPDATA%\dsh-stm32\cache`），之后复用；逐文件校验，变更即拒收。`stm32_cache` 可查看、校验、拉取与清理。
- HAL 路线使用本机 CubeMX 固件包：F1 默认 `STM32Cube_FW_F1_V1.8.7`，其他族取已安装的最高版本；可用 `firmwarePackage` 指定。缺失时先在 CubeMX 包管理器中安装，或用 `stm32_firmware_install` 下载组装。
- 可自动组装的族：F1 / F2 / F3 / F4 / F7 / G0 / L1 / L4 / L5 / H5 / H7 / U0 / U3 / U5 / WB / WL / WBA / C0。F4 默认 `STM32Cube_FW_F4_V1.28.0`；不在清单里的族只给手动安装步骤。
- `stm32_download` 只下载或校验安装包（默认目录 `%LOCALAPPDATA%\dsh-stm32\downloads`），不执行安装器，不请求管理员权限。

### 环境变量（可选）

| 变量 | 作用 | 默认 |
| --- | --- | --- |
| `STM32_BIN_DIRS` | 工具链目录候选，`;` 分隔，整份替换内置列表（自动发现仍追加在尾部） | `C:/msys64/ucrt64/bin`、`C:/msys64/mingw64/bin` |
| `STM32_CUBEMX_ROOT` | CubeMX 安装根，整份替换内置列表 | `C:/Program Files/STMicroelectronics/STM32Cube/STM32CubeMX` |
| `STM32_NO_DISCOVER` | 设为 `1` 关闭自动发现（仅用内置列表） | 不设 |
| `DSH_STM32_CONFIG` | 替换配置文件路径 | `%USERPROFILE%\.dsh-stm32\config.json` |
| `DSH_STM32_NO_CONFIG` | 设为 `1` 完全不读配置文件 | 不设 |
| `DSH_STM32_CACHE` | 下载缓存根目录，支持 `~` | `%LOCALAPPDATA%\dsh-stm32\cache` |
| `DSH_STM32_DOWNLOADS` | 安装包下载目录，支持 `~` | `%LOCALAPPDATA%\dsh-stm32\downloads` |
| `DSH_STM32_HOME` | 插件数据根目录（配置、证据、快照、备忘） | `%USERPROFILE%\.dsh-stm32` |
| `DSH_STM32_EVIDENCE` | 证据目录 | `~/.dsh-stm32/evidence` |
| `DSH_STM32_EVIDENCE_FLUSH_SECONDS` | 证据落盘间隔（5–3600 秒） | 30 |
| `DSH_STM32_EVIDENCE_KEEP_DAYS` | 证据保留天数（0–365，0 = 不清理） | 7 |
| `DSH_STM32_EVIDENCE_KEEP_SESSIONS` | 证据保留会话数（1–200） | 20 |
| `DSH_STM32_SNAPSHOTS` | `.ioc` 基线目录 | `~/.dsh-stm32/ioc-snapshots` |
| `DSH_STM32_OFFLINE` | 设为 `1` 禁止联网（运行期派生事实/SVD、CMSIS 模板与固件包仅用本地缓存；缺缓存会明确报错；仓库保存的 `.ioc` 模板照常读取） | 不设 |
| `MSYS2_MIRROR` | 安装包镜像，必须与 `MSYS2_INSTALLER_SHA256` 同时设置 | 官方 → TUNA → NJU → 阿里云 |
| `MSYS2_INSTALLER_URL` / `MSYS2_INSTALLER_SHA256` | 覆盖安装包地址与校验和，必须成对设置 | 官方固定版本 |
| `DSH_STM32_JLINK_URL` / `DSH_STM32_JLINK_SHA256` | 覆盖 J-Link 直链与校验和，必须成对设置 | SEGGER 官方 |

工具参数与上述变量等价：烧录与调试类接受 `binDirs`、`elfPath`、`buildDir`、`configFile`、`adapterSpeed`；生成与建工程类接受 `cubeMxRoots`、`firmwarePackage`。

工具链位置通常无需配置：未指定 `binDirs` / `STM32_BIN_DIRS` 时，插件会在常见位置查找并追加候选——`<盘>/msys64`、`<盘>/msys2`、`<盘>/app/msys64`、`<盘>/tools/msys64`、`%LOCALAPPDATA%/Programs/msys64` 下的 `ucrt64/bin`、`mingw64/bin`、`clang64/bin`，以及 `STM32CubeMX_PATH` 环境变量、CubeMX 卸载登记项、`Program Files\STMicroelectronics\STM32Cube` 等位置下的 CubeMX。找不到时，错误与 `firmware_doctor` 会列出已检查的目录。

### openocd.cfg（工程内优先）

CMSIS-DAP（默认）：

```text
source [find interface/cmsis-dap.cfg]
source [find target/stm32f1x.cfg]
adapter speed 4000
```

ST-Link：

```text
source [find interface/stlink.cfg]
transport select hla_swd
source [find target/stm32f1x.cfg]
```

工程内没有 `openocd.cfg` 时按 `.ioc` 的芯片族选择调试脚本（F1 → `stm32f1x`、F4 → `stm32f4x`、G4 → `stm32g4x`；L4 与 L4+ 共用 `stm32l4x`）。C0 / U0 的脚本随插件提供并在建工程时复制到工程的 `openocd/` 目录；H5 / N6 / U3 / WBA / WB0 / WL3 / MP2 暂无脚本，烧录会被明确拒绝。

### `.ioc` 的两个硬要求

1. **SYS 调试口为 Serial Wire**（PA13 = `SYS_JTMS-SWDIO`、PA14 = `SYS_JTCK-SWCLK`）；缺失时用 `stm32_ioc_plan` 的 `serialWire: true` 补齐。
2. **`ProjectManager.KeepUserCode=true`**；否则重新生成时 `USER CODE` 内容不保留。

## 已知限制

| 限制 | 说明 | 处理方式 |
| --- | --- | --- |
| 仅在 Windows 验证 | 生成代码依赖 CubeMX 的 Windows 安装形态 | 暂无可替代方案；烧录、调试、读寄存器在其他平台理论可用，未验证 |
| 部分芯片暂无官方调试脚本 | C0 / U0 用插件自带的适配脚本（未上板验证）；H5 / N6 / U3 / WBA / WB0 / WL3 / MP2 暂无脚本 | 烧录前会明确说明，不会静默失败 |
| HAL 建工程不覆盖双核与 MPU 系列 | 双核 WB、MP1 / MP2 / N6、WB0 / WL3 不在范围内 | 建工程时直接说明不支持 |
| 深层能力按族分级 | HAL 21 族、寄存器 21 族、时钟 18 族；寄存器名与位域目前只有 F1 | 缺哪项就在调用时说明哪项 |
| 探针按 USB 实见选择 | ST-Link、DAPLink / CMSIS-DAP、J-Link 自动区分；工程内 `openocd.cfg` 优先 | 需要固定选择时手写 `openocd.cfg` |
| 新增外设需手工补 HAL 源 | 插件只放置 `Src/` 与 `Inc/`，CubeMX 生成的 `cmake/**` 不搬运 | 修改 `STM32_Drivers_Src` 或写入 `cmake/user/CMakeLists.txt` |
| 生成与建工程需要 CubeMX 与对应固件包 | F1 默认 `STM32Cube_FW_F1_V1.8.7` | 传 `firmwarePackage`，或先在 CubeMX 内安装固件包 |
| RTT 仅通道 0，帧头为自定义格式 | 13 字节头（长度 + 级别 + 时间戳 + UTF-8 正文） | 用级别过滤；结构化内容写入正文；通道与环大小见 `rtt.h` |
| 串口仅 Windows | 不含推流、自动重连，一次一个端口 | 使用系统串口工具，或等待后续版本 |
| 寄存器名与位域依赖按需缓存的 SVD 精简表 | 目前覆盖 F1 的 100 / 101 / 102 / 103 / 105 / 107 | 使用 `0x` 开头的地址；联网后重试，或 `stm32_assets verify` 查看缓存是否损坏 |

## 排错

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 插件未加载 | profile 的 `dsh.profile.bundles` 未包含 `dsh-firmware`，或未重启 | 重装并重启 DSH；用 `dsh plugin --profile desktop why dsh-firmware` 校验 |
| 修改代码后行为未变 | 用 `file:` 安装，宿主读取的是拷贝 | 改用 `link:`，重新 `npm run build` 并重启 DSH |
| 报缺工具链 | 未安装或路径未收录 | 先跑 `/stm32-env` 看缺什么，再 `/stm32-setup` 安装；或手工设置 `binDirs` |
| 烧录报探针占用 | 其他调试器（VS Code、残留 openocd）持有探针 | `/stm32-stop`，关闭其他调试器后重试；`firmware_doctor` 会列出残留进程 |
| 烧录后 SWD 失联 | `.ioc` 未启用 Serial Wire | 用 `stm32_ioc_plan` 的 `serialWire: true` 补齐后重新生成并烧录 |
| 生成后外设被丢弃 | `.ioc` 键与外设推导不一致 | 用 `stm32_ioc_verify` 让 CubeMX 诊断 |
| 面板空白或数据不更新 | 服务端改动未重启，或 `lib` 比进程新 | 完全退出 DSH 再启动；面板状态条会提示「有新构建」 |
| 串口无数据 | 端口选择错误（如选到 DAPLink 虚拟串口） | `firmware_serial list` 确认端口；应用串口通常在 CH340 等 USB 转串口设备上 |

## 开发与测试

| 命令 | 作用 |
| --- | --- |
| `npm run build` | `tsc` 编译到 `lib/`，并复制客户端与数据资源 |
| `node test/run-units.mjs` | 离线单测：全部套件共 1580 项通过，不需要板子（上游派生用假 fetch，不联网；只有隔离的派生测试读取显式历史夹具） |
| `node .dsh-stm32/acceptance.mjs` | 本机验收脚本：面板 API、事件流、证据、产物、故障、中断、串口与探针 |
| `npm run test:pack` | 打包 tarball、解包、用解包产物实际建一次寄存器工程 |
| `npm run test:size` | 包体与资产护栏 |

发布形态：随包发布的内容限定在 `package.json` 的 `files`（`lib`、`client`、`templates`、仓库保存的 `.ioc` 模板 `assets/ioc`、运行期 SVD 转换器 `scripts/assets/svd-f1.mjs`、`docs/reading-guide.md`、`cordis.patch.yml`、两份 README、`LICENSE`、`NOTICE`）。包内没有 `assets/device`、`assets/templates`、`assets/manifest.json` 或任何事实/SVD 快照；历史全量快照只在 `test/fixtures/upstream-derived` 供离线兼容测试和旧值比对，不参与运行时读取。其余 `docs/`、`test/`、开发脚本不进包。

开发调试用的环境变量（日常使用无需设置）：`DSH_STM32_ASSETS` 仅供离线单测显式指定历史比对夹具；`DSH_STM32_FACTS` 覆盖旧事实夹具目录；`DSH_STM32_REFRESH=1` 强制刷新上游派生缓存，`DSH_STM32_OFFLINE=1` 禁止联网；`DSH_STM32_SERIAL_BRIDGE`、`DSH_STM32_SERIAL_POWERSHELL` 覆盖串口桥路径，`DSH_STM32_PYTHON` 指定解析用的 Python 解释器。

## 目录结构

```text
src/
  index.ts          插件入口：注册工具、斜杠命令、面板 API 与 SKILL
  tools/            41 个工具的注册与参数校验
  engine/           引擎：工程、.ioc、生成、构建、烧录、调试、事件与面板 API
  data/             芯片数据、CubeMX 数据、时钟、搜索根、工具链配置
  commands/         7 条斜杠命令
  skill/            随包下发的 stm32-workflow SKILL
client/src/        调试台前端源码（按职责拆分的 plain JS + React 片段，构建时拼装）
client/client.js   拼装产物；lib/client.js 为最终随包发布的客户端入口
lib/                tsc 产物与复制后的资源（随包发布）
assets/ioc/        仓库保存并随包发布的 .ioc 族模板（family）与 F1 参考模板（minimal）
assets/templates/  .ioc 模板的仓库原始输入，仅开发参考，不进 npm 包
templates/          建工程模板、寄存器模板、串口桥与 RTT 模板
test/               118 个离线 *-units.test.mjs 套件及验收 / e2e 脚本
scripts/            构建、打包、体积与冒烟脚本
docs/               开发笔记、精读指南、规格书、图表
```

## 文档

- [规格书](docs/dsh-stm32-plugin-规格.md)：工具契约、状态机、验收判定标准
- [开发笔记](docs/development-notes.md)：里程碑、宿主契约问题、各工具实现细节与实测数据
- [画布说明](docs/canvas.md)：命名与工程身份、采样、节点与子流程、仪表盘、持久化与 Web API
- [画布路线图](docs/canvas-plan.md)：已完成能力、历史计划与版本迁移说明
- [源码精读指南](docs/reading-guide.md)：早期源码快照的分层阅读顺序与不变量；0.2.0 的包更名与兼容边界、0.1.17 的数据派生入口见更新日志
- [浏览器桥接调试台](docs/browser-bridge.md)：普通浏览器接真实 DSH 后端的步骤、Cookie 注入、会话参数与排查
- 发布说明：按版本随发布页提供，历史见 git 历史与开发笔记
- 可视化：[架构总览](docs/diagrams/dsh-stm32-architecture.html) / [主线旅程](docs/diagrams/dsh-stm32-journey.html)（单文件 HTML，离线可开）

## 致谢

固件侧的设计参考如下（硬件侧的设计参考见 `dsh-ecad` 的致谢）：

硬件侧的工程纪律与工具化思路（oh-my-embedded、PCB-Agent-Teams、kicad-happy、KiCadRoutingTools、tscircuit、ngspice）随这部分能力一起归到 `dsh-ecad`，完整归属见那边的致谢。

- **VS Code / Codicons**：编辑器外观与图标取自其默认主题与 Codicons（CC-BY-4.0，见 `NOTICE`），只随包分发字体与样式，未修改字形。
同时致谢其依赖的上游项目，本插件以依赖或思路借鉴方式使用：

- [KiCad](https://www.kicad.org/)：原理图的只读解析（`kicad-cli` 导出网表用于手绘层校验）。
- [poppler](https://poppler.freedesktop.org/)：PDF 文字、表格与渲染。
- [STM32CubeMX](https://www.st.com/en/development-tools/stm32cubemx.html)：`.ioc` 事务的生成与自检（只驱动，不随包分发）。

## 许可证

[Apache License 2.0](LICENSE)。

随包不发布设备事实或 SVD 快照：它们由运行时从 ST 官方开放引脚数据、官方 CMSIS 仓及上游原始 SVD 派生并缓存在用户本机。非 F1 HAL `.ioc` 族模板保存在仓库 `assets/ioc` 并随包分发。来源与第三方归属见 `NOTICE` 和[数据资产说明](docs/data-assets.md)。包内不含厂商 CMSIS 源文件；寄存器路线按型号从上游取到的设备头、启动文件放在用户缓存并保留上游许可声明，链接脚本由随插件的通用模板按型号渲染到工程。`templates/scaffold/Core/Src/syscalls.c` 与 `sysmem.c`
是保留原文件头许可声明的 STM32CubeMX 生成模板。`templates/openocd/stm32c0x.cfg` 与 `stm32u0x.cfg` 是 OpenOCD 上游
GPL-2.0-or-later 的修改副本，随插件作为配置数据分发、由用户自己的 OpenOCD 进程加载。完整归属见 [NOTICE](NOTICE)。
