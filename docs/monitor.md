# Monitor（非侵入变量监视）

Monitor 是调试台左侧活动栏里的独立视图，采用类似 LabVIEW / Simulink 的流程画布：节点读取变量、常量与运算结果，端口之间用连线传递数值或布尔值，右侧面板编辑选中节点属性。

## 能力

- 从构建产物读取全局变量表（当前实现：ELF / DWARF，`arm-none-eabi-readelf --debug-dump=info`）。
- 通过 OpenOCD Tcl RPC 批量读取选中变量的内存，采样过程不暂停目标。
- 流程画布：节点库提供变量读取、常量、数学运算（加/减/乘/除/取小/取大）、比较、逻辑运算（与/或/异或）、数值显示、实时曲线；另提供三个配置节点：探针配置（OpenOCD 配置路径、适配器速率）、ELF 配置（显式符号文件路径，留空自动查找构建产物）、变量组（采样变量集合与采样间隔）。支持拖动节点、输出端口拖到输入端口或“点输出再点输入”连线、Delete 删除选中节点/连线、Esc 取消连线。
- 运行流程：存在变量组节点时由变量组决定采样变量和采样间隔；没有变量组节点时沿用旧流程行为，按流程中的变量读取节点汇总。支持暂停/继续/停止、清空采样、CSV 导出；流程结构与节点位置按工程保存到浏览器本地存储，支持导入/导出流程 JSON。
- 示例流程：变量 → 曲线、阈值判断（变量与常量比较 → 数值显示）、线性缩放（变量乘常量 → 数值显示）；示例同时附带探针配置、ELF 配置与变量组节点。
- 运行前校验：至少一个变量读取节点、变量存在于当前 ELF 且可采样、变量节点引用的变量已加入变量组（存在变量组时）、变量组至少选择一个变量、同一类配置节点最多一个、无循环依赖、所有节点输入均已连接。
- 目前只采样标量、枚举与指针；数组、结构体仍出现在变量表里但标为暂不支持。

## 流程求值

- 前端按采样批次对流程做拓扑排序求值（DAG），变量节点读取采样值，其余节点按端口输入计算；存在循环依赖时拒绝运行并标出相关节点。
- 连线与节点配置随流程保存；实时曲线节点保留最近 180 个采样点，按自身量程缩放绘制。
- 求解和采样分离：采样由后端 `MonitorService` 完成，流程节点只消费 `{seq, t, at, values}` 样本，不阻塞探头读取。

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

- `GET /monitor/symbols?projectDir=...&elfPath=...`：解析当前 ELF 变量表，返回 `{monitor: MonitorSymbolImage & {projectDir}}`；`elfPath` 可选，相对程序目录或绝对路径。
- `GET /monitor/state?since=<seq>`：增量拉取采样；返回 `{monitor: {status, samples}}`，`since` 是上次最大序号，清空后 seq 归零。
- `POST /monitor/start`：`{projectDir, variables: string[], intervalMs?, elfPath?, configFile?, adapterSpeed?}`，经 `firmwareProject()` 解析程序目录后打开会话；显式 `elfPath` 覆盖自动查找，`configFile` 传 OpenOCD 配置，`adapterSpeed` 为适配器时钟（kHz）。
- `POST /monitor/pause` / `POST /monitor/resume`：暂停/继续，探针保持连接。
- `POST /monitor/stop`：关闭 monitor 持有的 OpenOCD 会话并释放探针。
- `POST /monitor/clear`：清空服务端缓冲并让序号归零。

## 会话与互斥

- Monitor 复用 `debugSessions` 的探针会话来拿到 OpenOCD 实例，`owner` 固定为 `"monitor"`。
- 空闲 5 分钟、总时长 12 小时；每次读内存都会 `touch()`，运行期间不会因空闲超时被关。
- 打开 `/debug/session`、烧录 `/flash` 前会先停止 Monitor；有调试/RTT/probe-rs 会话占用探针时，Monitor 启动会返回 409 并提示先关闭占用方。
- `turn/end` 不会关掉 `owner === "monitor"` 的会话；会话销毁（`session/disposed`）或插件卸载时才停止。

## 测试

- `test/monitor-units.test.mjs`：解码、mdb 解析、DWARF 变量表解析、服务状态机/可替换 provider 与 backend、显式 ELF 路径与探针配置透传（M5）。
- `test/client-debug-units.test.mjs` S424/S425：Monitor 入口、流程侧栏、流程求值器、节点/画布/连线组件、配置节点、API 调用与 CSV 导出代码存在性。
- harness 内置 Monitor 桩（5 个演示变量、可启动/暂停/停止的合成采样），用于在无硬件环境验证节点添加、连线、示例流程、运行与持久化。
- 真机验证脚本（临时、不进包）：ST-Link + STM32F103C8T6，选中 `g_work_loops`/`g_led_blink_count`，200 ms 周期下固件继续运行、变量递增，暂停/继续/清空/停止均正常。
