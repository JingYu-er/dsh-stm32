# 画布（原 Monitor）

画布是调试台左侧活动栏里的流程与仪表盘工作区，采用类似 LabVIEW / Simulink 的节点—连线模型：节点读取变量、常量或运算结果，端口之间传递数值、布尔值或文本，选中节点后在右侧属性面板编辑配置。

> 本文描述 **0.1.16** 的画布。活动标识为 `canvas`，页面组件、DOM 类名、CSS、本地存储键、同步频道与文档统一使用「画布 / Canvas」；变量采样引擎、探针接口和历史数据仍使用 `MonitorService`、`/monitor/state` 等名称。

## 命名与工程身份

- 工程身份只由 `<工程根>/.dsh-stm32/project.json` 决定：`{ schema: 1, kind: "dsh-stm32.project", name, createdAt }`。`ensureProjectMarker()` 只为已存在的项目补齐清单，已有合法清单不重复改写；`writeProjectConf()` 改名时同步更新 `name` 并保留 `createdAt`。
- `.ioc`、`CMakeLists.txt`、`.kicad_pro`、`program/` 只描述一个已识别工程的内部布局，不再参与“这是不是一个工程”的判断。HAL、寄存器、KiCad 与后续芯片工程共用同一清单。
- 工作区索引在 `<工作区>/.dsh-stm32/workspace.conf`。旧索引中的工程首次列出或使用时自动补写清单；目录不存在或清单缺失的旧条目不会继续出现在工程选择器中。

## Agent 工具 `stm32_canvas`

Agent 用语义声明配置画布，不手写坐标或完整流程 JSON：

- `get`：读取当前节点、配置摘要、连线与 `revision`；带 `query` 或 `includeSymbols` 时检索 ELF 中可读标量，未知变量会返回候选或明确拒绝。
- `apply`：声明 `nodes`、`updates`、`remove`、`edges`，支持 `dryRun` 与 `layout=auto|keep`。默认 `merge` 增量修改，保留未提及的节点；`replace` 必须显式传 `allowReplace=true`。写入必须携带 `expectedRevision`；`revision` 过期时返回冲突，页面与 Agent 都不会偷偷覆盖对方的修改。
- `undo`：按 `expectedRevision` 撤销最近一次 Agent 事务。服务端保留最近 **20** 个 Agent 事务快照；浏览器手工保存造成的并发冲突不会被撤销操作覆盖。
- 变量读取节点只绑定工程 ELF 中真实存在且可读取的标量；猜测的名称、容器变量、非法端口、重复输入、多曲线超限、未知配置字段均在写盘前拒绝。工具自动维护变量组，把新增变量并入采样范围。
- 自动排版按依赖层级与节点真实宽高放置，不依赖书写顺序；同一列的高节点不会压到下一张卡。
- 工具只配置画布，**不启动采样、不写 MCU**。页面空闲时轮询 revision 自动载入 Agent 修改；本地正在编辑或保存时由 revision 冲突保护并提示重新加载或显式覆盖。

## 运行与采样

- 变量来源是工程构建产物中的全局变量表（ELF / DWARF，`arm-none-eabi-readelf --debug-dump=info`）。数组、结构体等容器会展开成可采样标量成员（如 `g_rtt.acID[0]`）；位域按 DWARF 偏移/位宽展开并做字节序与符号扩展。
- 探针配置（OpenOCD 配置、速率、访问端口/AP、目标核）、ELF 配置与变量组决定采样。存在变量组时由变量组决定变量集合与间隔；旧流程没有变量组时兼容地汇总变量读取节点。变量组为空或变量不在组内会在运行前拒绝。
- 读取走 OpenOCD Tcl 批量合并的 `mdb`，或 probe-rs CLI 后端；`direct` 默认非侵入读取，`snapshot` 在每次读取时短暂 halt / resume。状态栏展示读取耗时、实际间隔与抖动；读取失败会重连，连续失败与运行期间 ELF 变化会停止并给出分类建议。
- 支持触发方式 `off / rising / falling / high / low`，单次或连续、保持时间、超时与预触发样本。等待触发时显示当前值，曲线用标记线标出触发时刻。
- 变量检查器可写标量（bool、整数、f32/f64）：写入前确认，短暂暂停目标并恢复，按 ELF 字节序编码；只允许写 RAM，拒绝 Flash/系统区/选项字节，保留最近 100 条写入结果。旧 HTTP 接口为 `/monitor/write` 与 `/monitor/writes`。
- 通道数据源节点包括串口、蓝牙（SPP/BLE）、WiFi（TCP/UDP）与 RTT；属性面板复用通道页的协议配置，检测到 N 路后生成 CH1–CHN 输出口。纯通道流程不依赖 ELF / 探针，变量与通道混用时按真实时间戳对齐。
- 同一物理接口且配置一致的多个通道节点共享一条连接；同接口但配置冲突时在保存/运行前报错。
- **运行、暂停/继续、清空采样**：暂停冻结当前曲线与时间轴；继续后从原图接着画，不出现暂停区间的断线；清空丢弃历史并继续接收新样本，清空后从新样本重新开始编号。
- **记录与回放 UI 已移除**：0.1.16 画布不提供「开始记录」、历史列表、时间轴回放或采样 CSV/JSON 导出按钮。后端 `src/engine/monitor/recording.ts` 与旧 `/monitor/recording(s)` 接口保留以兼容旧客户端，画布页面不会再自动启动记录。主机自身的工具调用证据仍在调试台会话中维护，与采样记录无关。

## 节点与子流程

- 数据与输入：变量读取、常量、手动注入。
- 运算与定时：数学运算、公式（a/b/c 与安全表达式）、统计（含总体标准差）、平滑滤波、线性映射、数学函数、变化检测（RBE）、延时与定时。
- 逻辑与控制：比较、上下限判断、逻辑运算、取反、选择器、流程内触发。
- 显示与提示：数值显示、日志显示、实时曲线、多曲线、监视表、雷达图、3D 姿态、信号活动、LED 状态灯、告警提示、注释。可视化不再有独立页面，均为流程节点或仪表盘可嵌入控件。
- **可复用子流程（v3）**：支持从选区封装模块、模块编辑器、自定义输入/输出端口与参数；同一定义的多个实例参数可不同、内部动态状态互相隔离。支持模块多层嵌套、模块库导入导出；递归、嵌套深度、节点/连线预算与悬空引用在运行前校验。
- **监视表节点**显示当前值、变化、最小/最大/平均/RMS、地址、类型与原始字节；每张表可逐列隐藏变量并随流程保存。隐藏只影响该表的展示，不停止采样、不改变量组、不影响其他节点。
- **实时曲线与多曲线**：实时曲线窗口默认 5000、上限 20000 点；多曲线是单个多路输入口，可接 1–8 路，按共用量程叠加。节点支持波形 / 条形图 / 直方图 / 频域与对应分桶、分箱、FFT 点数、窗函数、幅度单位设置。
- 曲线与仪表盘内嵌图表显示 X/Y 刻度与可视范围；支持图表范围条、拖拽平移、Shift 滚轮缩 X、Ctrl 滚轮缩 Y、双击复位；Shift 或点击「引用」后框选区间，可把点数、最小、最大、平均、RMS 等摘要引用到对话。
- 节点可拖动、吸附 16 px 网格、调整宽高并保存；支持框选、多选、复制粘贴、撤销/重做、自动整理、小地图、中键平移及空白处滚轮以指针为中心缩放。节点内容随尺寸重排，只做纵向滚动。

## 流程求值

- 前端按采样批次对流程做拓扑求值（DAG）；循环依赖、缺失输入、未知端口与非法参数导致运行前校验失败。
- 变量采样由后端 `MonitorService` 完成，通道数据源通过 `/wave/stream` SSE 独立读取；流程消费 `{seq, t, at, values, channels}` 样本，不阻塞探针读取。每个节点的历史供仪表盘量程与嵌入曲线使用，样本总量上限 20000。
- 流程每次编辑后约 300 ms 自动保存到工程 `.dsh-stm32/flow.json`；页面使用 localStorage 仅作离线兜底。关闭/刷新前的未保存保护、流程导入导出与快捷键继续可用。

## 文档格式、并发与仪表盘

- **流程 v3**：`{ version: 3, savedAt, flow: { nodes, edges, definitions } }`。`definitions` 是可复用子流程；旧 v1（顶层 `nodes/edges`）与 v2（仅有 `nodes/edges`）读取时迁移到 v3，更高版本明确拒绝。上限为文件 2 MB、主流程 500 节点 / 2000 连线、64 个定义，单定义 200 节点 / 800 连线。
- 读取返回 `{ exists, migrated, version, document, flow, savedAt, revision }`。`revision` 是规范化文档 JSON 的 SHA-256；每次成功保存得到新 revision，缺失文件为空串。
- 写入是临时文件 + 原子替换并保留 `.bak`。POST 带 `expectedRevision`；与磁盘当前值不相等时不写入并返回 HTTP 409，新 revision 随错误或读取结果返回。只有显式 `force: true` 才跳过期望值检查。
- 仪表盘文档保存在 `.dsh-stm32/dashboard.json`，v2 按「节点 + 输出端口」记录卡片，同一节点可插入多张；旧版按变量的本地布局自动迁移。支持可调行列网格（默认 12×8，单元 64×56 px）、插入前缩略网格框选、拖动移动/缩放、碰撞拒绝、复制、锁定、属性修改、右键移除、撤销/重做、重置、导入/导出。
- 仪表盘卡片可嵌入数值、仪表盘（Gauge）、开关、进度条、滑块、输入框、按钮、下拉、模板等控件；变量与可写控件复用 Monitor 写变量接口，计算/显示节点只读并标明。节点删除后对应卡片自动清理。

## 分层与扩展点

| 层 | 文件 | 职责 |
| --- | --- | --- |
| Agent 工具 | `src/tools/canvas.ts` | `get / apply / undo`、真实 ELF 变量绑定、自动变量组、事务快照 |
| 语义场景 | `src/engine/canvas-scene.ts` | 语义节点/连线规范化、配置校验、拓扑分层与尺寸排版 |
| 流程存储 | `src/engine/flow-store.ts` | v1/v2 → v3 迁移、revision、原子写入、`.bak`、子流程边界 |
| 子流程求值 | `client/src/02-flow.js` | 模块展开、参数绑定、实例状态隔离、DAG 求值与绘图 |
| 仪表盘 | `client/src/03-canvas-dashboard.js` | 视图切换、卡片布局、编辑与撤销 |
| 采样引擎 | `src/engine/monitor/service.ts` | 轮询、环形缓冲、状态机；与页面命名解耦 |
| 符号/连接/解码 | `src/engine/monitor/elf-dwarf.ts`、`openocd.ts`、`probe-rs-cli.ts`、`decode.ts` | DWARF 符号、批量读取与标量解码 |
| 写入 | `src/engine/monitor/write.ts` | 范围校验、字节序编码、可写地址限制 |
| 旧记录兼容 | `src/engine/monitor/recording.ts` | JSONL 记录库与历史读取，旧 API 仍可调用；当前画布无 UI 入口 |

新增芯片或后端时实现 `MonitorSymbolProvider` / `MonitorBackend` 并注册即可；对外服务不依赖新页面命名。非 STM32 工程可通过 provider 的 `locate()` 定位自己的构建产物。

## Web API

所有路由在 `/dsh-stm32/api` 下；`projectDir` 可由请求显式给出，否则由真实会话的工程解析链得到，解析不到返回 400。

- **`GET /canvas/flow?projectDir=...`**：读取流程与 revision；旧 `GET /monitor/flow` 为兼容别名。
- **`POST /canvas/flow`**：请求体 `{ projectDir, flow, expectedRevision, force? }`，返回 `{ document, migrated:false, path, revision }` 或 409 冲突；旧 `POST /monitor/flow` 为别名。
- **`GET /canvas/dashboard?projectDir=...`** / **`POST /canvas/dashboard`**：读取/保存仪表盘；旧 `/monitor/dashboard` 为别名。
- 运行控制仍由采样引擎提供：`POST /monitor/start`（`projectDir, variables, intervalMs?, backend?, elfPath?, provider?, mode?, trigger?, accessPort?, targetName?`）、`pause`、`resume`、`stop`、`clear`、`probe-test`、`targets`，`GET /monitor/state?since=<seq>` 增量读取。
- **`GET /monitor/symbols?projectDir=...&elfPath=...`**：解析当前 ELF 可采样变量表。
- `POST /monitor/write` / `GET /monitor/writes`：写入变量与最近写入记录。
- `GET /monitor/recording`、`GET /monitor/recordings`、`GET /monitor/recording?file=...` 等旧记录接口保留兼容；当前页面不调用。
- 多会话只读：首个启动采集的会话成为控制者，后续会话只读查看并禁用控制按钮。

## 会话与互斥

- 画布变量采样复用 `debugSessions` 的 OpenOCD 探针会话，owner 为 `"monitor"`；空闲 5 分钟、总时长 12 小时，读内存会 `touch()`。
- 打开 `/debug/session`、烧录 `/flash` 前先停止采样；其他调试 / RTT / probe-rs 会话占用探针时启动返回 409 并提示先释放占用方。
- `turn/end` 不关闭 owner 为 `"monitor"` 的会话；会话销毁或插件卸载时才清理。

## 测试

- `test/canvas-agent-units.test.mjs` **C1–C7**：revision 与过期写入、真实变量声明成图、自动变量组/分层排版、严格拒绝、增量更新与完整 replace、工具注册/get/dryRun/冲突/undo、真实符号解析回退、高节点防重叠。
- `test/flow-store-units.test.mjs`：v1/v2 → v3 迁移、损坏/未来版本拒绝、规范化、原子读写与 `.bak`、revision。
- `test/subflow-units.test.mjs` **S481**、`test/subflow-advanced-units.test.mjs` **S482**：定义/动态端口/参数绑定/实例隔离、选区封装与编辑器；多层嵌套、递归/深度/预算校验、接口/参数管理、模块库导入导出。
- `test/client-debug-units.test.mjs`：画布入口、流程求值、曲线/图表、监视表隐藏列、普通滚轮与样式回归等界面断言（含 S483–S488 等）；子流程前端断言在 S481 / S482。
- `test/monitor-*units.test.mjs`：采样状态机、触发、重连、写变量、旧记录库与只读访问；`test/project-conf-units.test.mjs`：工程清单身份、原子写入、改名与旧索引处理。
- `node test/run-units.mjs`：0.1.16 全量 **1568 通过，0 失败**（116 个 `*-units.test.mjs` 套件及 schema 守卫）；`npm run build` 与 `node scripts/pack-size.mjs` 通过（3552.2 KB / 上限 3906.3 KB）。
- 真实硬件回归（ST-Link + STM32F103C8T6）：RTT 实时数据、暂停/继续、清空、自动排版与曲线交互；真实 demo ELF 验证 Agent 工具及其 undo。测试结束应停止采样并确认无残留 `openocd` 进程。
