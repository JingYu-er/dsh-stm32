# ESP32 provider

ESP32 是 `dsh-firmware` 的第二个内置 provider，使用 Espressif 官方 ESP-IDF。
第一版聚焦**经典 ESP32 + Windows + 串口烧录**；其它 ESP32 系列会随真实验收逐个声明，
不把“芯片品牌支持”写成“全系列已支持”。

## 当前能力

| 工具 | 作用 |
| --- | --- |
| `esp32_env_install` | 规划或安装官方 ESP-IDF。默认只出计划，`dryRun:false, confirm:true` 才下载；固定 tag，装到独立目录 |
| `esp32_doctor` | 定位 IDF，运行官方 `export.ps1`，检查 IDF 版本、受管 Python、esptool、目标编译器和 CMake/Ninja；可同时探测板卡 |
| `esp32_probe` | 用 IDF 的 esptool 读取芯片、revision、MAC、晶振、Flash 容量；写入 ESP32 派生缓存 |
| `esp32_assets` | 刷新、校验、查看或清理 ESP32 缓存；`refresh` 从官方 `idf.py --version/--list-targets` 取事实 |
| `esp32_project_create` | 用 `idf.py create-project` 和 `set-target` 创建真实 IDF 工程；空目录限定 |
| `esp32_project_info` | 只读识别工程、target、sdkconfig 与构建产物 |
| `esp32_build` | 调用 `idf.py build`，返回退出码、耗时、编译器诊断、ELF/BIN/MAP/分区表大小 |
| `esp32_flash` | 调用 `idf.py -p PORT -b BAUD flash`；成功需要校验证据，只有退出码 0 不算 |
| `esp32_logs` | 通过共享串口桥抓取启动日志，可选 RTS 复位；识别 ROM/应用/panic 标志 |

ESP-IDF 的工具链（GCC、GDB、OpenOCD、esptool、CMake、Ninja、Python 环境）及
`IDF_TOOLS_PATH` 下的包缓存都由官方 `install.ps1` / `idf_tools.py` 管理。插件不重打包
这些资产，也不手写一套烧录地址表。

## 安装与探测

默认安装位置为 `D:\Espressif\esp-idf`，工具链目录 `D:\Espressif\espressif-tools`。
插件也识别 `idfPath` 参数、`IDF_PATH` 以及常见的 Espressif 安装目录。

先看计划（不下载）：

```json
{ "esp32_env_install": { "targets": ["esp32"] } }
```

确认后：

```json
{ "esp32_env_install": { "targets": ["esp32"], "dryRun": false, "confirm": true } }
```

下载走官方 ESP-IDF installer；在中国网络可通过 `IDF_GITHUB_ASSETS=dl.espressif.cn/github_assets`
使用 Espressif 镜像（工具默认如此，可由环境变量覆盖）。安装完先调用 `esp32_doctor`，
它返回的路径/版本/缺失项才是当前机器的真实状态。

查看缓存：

```json
{ "esp32_assets": { "action": "list" } }
```

ESP32 派生缓存默认在 `%USERPROFILE%\.dsh-firmware\esp32`，可用 `DSH_ESP32_HOME` 覆盖。
它不写入或清理 STM32 的 `.dsh-stm32` / `~/.dsh-stm32` 数据。

## 真机流程

必须显式给出 ESP32 烧录口，例如本机验收板为 **COM6**（不要传 STM32/DAPLink 的 COM4/COM5）：

1. `esp32_probe {port:"COM6"}`：确认芯片和 Flash；写派生事实缓存。
2. `esp32_project_create {projectDir:"...\\esp32-smoke", name:"esp32_smoke", target:"esp32"}`。
3. `esp32_build {projectDir:"...\\esp32-smoke"}`。
4. `esp32_flash {projectDir:"...\\esp32-smoke", port:"COM6"}`：默认 460800；输出中必须看到校验证据。
5. `esp32_logs {port:"COM6", seconds:5, reset:true}`：抓取 ROM/应用启动日志。

注意：IDF 新工程的默认 Flash 配置可能是 2 MB，而 `esp32_probe` 的板卡事实可能读到 4 MB。创建时显式传 `flashSize:"4MB"` 会把 `CONFIG_ESPTOOLPY_FLASHSIZE_4MB=y` 写入 `sdkconfig.defaults`，避免烧录后启动时出现 “Detected size(4096k) larger than … (2048k)” 警告。插件不自动猜 Flash 大小。

串口日志工具和现有串口桥共享会话，但它不会自动替用户找 ESP32 端口。烧录工具在启动
`idf.py flash` 前要求已有 ELF/BIN；不会先全片擦除，也不使用 STM32 调试探针。

## 2026-12-19 真机验收

验收板通过 CH340 连接；**COM6 是这次验收的 ESP32 口，COM4/COM5 是 STM32/DAPLink 的既有连接，没有用于 ESP32 操作。**

| 项目 | 插件实际报告 |
| --- | --- |
| 芯片 | ESP32-D0WDQ6 rev v1.1，MAC b8:bb:11:b9:94:d4 |
| 晶振 / Flash | 40 MHz；4 MB（Manufacturer 46, Device 4016） |
| 工具链 | ESP-IDF v5.5.7；esptool 4.14.0；xtensa-esp32-elf-gcc 14.4.0；CMake 3.30.2；Ninja 1.12.1 |
| 构建 | 退出码 0，88.5 s，错误 0，警告 0，4 个产物 |
| 产物 | ELF 2,695,816 B；BIN 161,616 B；MAP 2,278,549 B；分区表 3,072 B |
| 烧录 | COM6，460800，退出码 0，7.8 s；观察到 `Hash of data verified`，返回 verified |
| 日志 | RTS 复位，5 s 采集 52 行；识别 ROM / 2nd stage bootloader / app_main；panic=false，无运行警告 |

关键启动证据（从插件采集结果截取）：

```text
rst:0x1 (POWERON_RESET),boot:0x13 (SPI_FAST_FLASH_BOOT)
I (...) boot: ESP-IDF v5.5.7 2nd stage bootloader
I (...) boot.esp32: SPI Flash Size : 4MB
I (...) app_init: Project name:     esp32_smoke
I (...) main_task: Calling app_main()
I (...) main_task: Returned from app_main()
```

第一次创建未传 `flashSize` 时，真实日志出现 `W (238) spi_flash: Detected size(4096k) larger than ... (2048k)`；这不是工具链安装问题，而是工程默认 Kconfig。加上 `flashSize:"4MB"` 重新生成、编译、烧录后该警告消失，验收由此闭合。

## 命名边界

- ESP32 原生工具使用 `esp32_*`；不把尚未共享的能力伪装成 `firmware_*`。
- ESP32 的 JTAG/GDB、watch/canvas/RTT、`.ioc` 等价配置编辑、OTA/安全启动/加密烧录尚未实现，不声明这些能力。
- `firmware_doctor/build/flash` 等 STM32 公共名暂时仍指向 STM32 provider；共享通用路由是下一项工作。
  ESP32 当前使用上面的 `esp32_*` 入口。`firmware_serial` 的串口桥实现本身不依赖芯片，可用同一套方式读写，
  但当前 provider 归属仍在 STM32 兼容层，文档不把它描述成已完成自动路由的公共工具。
- STM32 的 41 项原生工具、16 个旧兼容别名和专用 `stm32_ioc_*` 等保持不变。

## 已知限制

- 仅 Windows 10/11。
- 第一版实证目标为经典 ESP32（ESP32-D0WDQ6 rev1.1，4 MB Flash）；其它芯片支持需要分别做实机验收。
- 当前只验证串口 ROM bootloader 烧录；不验证板载 USB-JTAG 或外部调试器。
- `esp32_env_install` 安装一个 target 会下载官方该 target 所需工具集合，体积约 GB 级；网络慢时优先官方镜像。
- 本 provider 不修改 Kconfig；`sdkconfig` 编辑、备份、回滚是后续事务专项。
