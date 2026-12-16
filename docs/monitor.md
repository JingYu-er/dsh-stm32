# Monitor（非侵入变量监视）

Monitor 是调试台左侧活动栏里的独立视图，默认仿照 STM32CubeMonitor 的固定监视界面，不引入流程编辑器。

## 能力

- 从构建产物读取全局变量表（当前实现：ELF / DWARF，`arm-none-eabi-readelf --debug-dump=info`）。
- 通过 OpenOCD Tcl RPC 批量读取选中变量的内存，采样过程不暂停目标。
- 实时数值卡、每条变量按自身量程缩放的折线图、采样暂停/继续/停止/清空、CSV 导出。
- 目前只采样标量、枚举与指针；数组、结构体仍出现在变量表里但标为暂不支持。

## 分层与扩展点

| 层 | 文件 | 职责 |
| --- | --- | --- |
| 契约 | `src/engine/monitor/types.ts` | 符号、内存连接、变量提供器、内存后端、采样与状态类型 |
| 注册表 | `src/engine/monitor/registry.ts` | `registerMonitorSymbolProvider` / `registerMonitorBackend` |
| 符号 | `src/engine/monitor/elf-dwarf.ts` | ELF/DWARF 变量提供器，可替换为 map、其它调试信息格式 |
| 连接 | `src/engine/monitor/openocd.ts` | OpenOCD Tcl 后端，一次 `tclRoundTrip` 批量 `mdb` |
| 采样 | `src/engine/monitor/service.ts` | 轮询、环形缓冲、状态机；与页面无关 |
| 解码 | `src/engine/monitor/decode.ts` | 按 ELF 字节序解码标量 |

新增芯片/工具链时：

1. 实现 `MonitorSymbolProvider`：`id`、`label`、可选 `locate(projectDir, context)` 定位符号文件、`load(file, context)` 返回 `MonitorSymbolImage`；返回的标量必须带 `scalarKind`。
2. 如目标不是 OpenOCD，实现 `MonitorBackend`：`open(context)` 返回 `MonitorConnection`，至少实现 `readRegions(regions, signal)`（一次读取多个 `{name,address,size}`，返回 `Map<name, Buffer>`）与 `isAlive`/`close`。
3. 在插件启动时调用注册函数；`MonitorService.start()` / `listSymbols()` 已支持传入 `provider` / `backend`，缺省仍是 `elf-dwarf` + `openocd-tcl`。
4. 页面与采样服务只依赖 `MonitorSymbolKind`、`scalarKind` 与采样数据契约，不需要为每颗芯片改界面。

> 当前默认的工程目录解析仍走 STM32 工程布局（`program/`、`firmware/` 等）；非 STM32 工程可让 `locate` 自行定位产物，或给服务传入已解析的程序目录。

## Web API

所有路径在 `/dsh-stm32/api` 下，面板通过 `callApi` 访问：

- `GET /monitor/symbols?projectDir=...`：解析当前 ELF 变量表，返回 `{monitor: MonitorSymbolImage & {projectDir}}`。
- `GET /monitor/state?since=<seq>`：增量拉取采样；返回 `{monitor: {status, samples}}`，`since` 是上次最大序号，清空后 seq 归零。
- `POST /monitor/start`：`{projectDir, variables: string[], intervalMs?}`，经 `firmwareProject()` 解析程序目录后打开会话。
- `POST /monitor/pause` / `POST /monitor/resume`：暂停/继续，探针保持连接。
- `POST /monitor/stop`：关闭 monitor 持有的 OpenOCD 会话并释放探针。
- `POST /monitor/clear`：清空服务端缓冲并让序号归零。

## 会话与互斥

- Monitor 复用 `debugSessions` 的探针会话来拿到 OpenOCD 实例，`owner` 固定为 `"monitor"`。
- 空闲 5 分钟、总时长 12 小时；每次读内存都会 `touch()`，运行期间不会因空闲超时被关。
- 打开 `/debug/session`、烧录 `/flash` 前会先停止 Monitor；有调试/RTT/probe-rs 会话占用探针时，Monitor 启动会返回 409 并提示先关闭占用方。
- `turn/end` 不会关掉 `owner === "monitor"` 的会话；会话销毁（`session/disposed`）或插件卸载时才停止。

## 测试

- `test/monitor-units.test.mjs`：解码、mdb 解析、DWARF 变量表解析、服务状态机/可替换 provider 与 backend。
- `test/client-debug-units.test.mjs` S424：Monitor 入口、变量侧栏、工作区、API 调用与 CSV 导出代码存在性。
- 真机验证脚本（临时、不进包）：ST-Link + STM32F103C8T6，选中 `g_work_loops`/`g_led_blink_count`，200 ms 周期下固件继续运行、变量递增，暂停/继续/清空/停止均正常。
