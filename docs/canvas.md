# 画布（原 画布）

画布是调试台左侧活动栏里的独立视图，采用类似 LabVIEW / Simulink 的流程画布：节点读取变量、常量与运算结果，端口之间用连线传递数值或布尔值，右侧面板编辑选中节点属性。

## Agent 工具 `stm32_canvas`

第一阶段让 Agent 用语义声明配置画布，不手写坐标或完整 JSON：

- `get`：读取当前节点、配置摘要、连线与 `revision`；带 `query` 或 `includeSymbols` 时检索 ELF 中可读标量。
- `apply`：声明 `nodes`、`updates`、`remove`、`edges`，支持 `dryRun` 与 `layout=auto|keep`。默认 `merge` 增量修改；`replace` 必须显式传 `allowReplace=true`。写入必须带 `expectedRevision`。
- `undo`：按 `expectedRevision` 撤销最近一次 Agent 事务；浏览器手工保存导致的并发冲突不会悄悄覆盖。服务端保留最近 20 个 Agent 事务快照。
- 变量读取节点只绑定工程 ELF 中真实存在且可读取的标量；猜测的名称、容器变量、非法端口、重复输入和未知配置字段在写盘前拒绝。工具自动维护变量组并把新增变量并入采样范围。
- 工具只配置，默认不启动采样、不写 MCU。页面空闲时轮询 revision 自动刷新 Agent 修改；本地正在编辑或保存时由 revision 冲突保护。
- 页面持久化接口为 `/canvas/flow`、`/canvas/dashboard`；旧 `/monitor/flow`、`/monitor/dashboard` 仅为兼容旧客户端保留别名。`MonitorService`、`/monitor/start`、`/monitor/write` 等属于变量采样引擎，不改名。

## 能力

- 从构建产物读取全局变量表（当前实现：ELF / DWARF，`arm-none-eabi-readelf --debug-dump=info`）。
- 通过 OpenOCD Tcl RPC 批量读取选中变量的内存；连续或重叠区域会合并成单条 `mdb`，读取后按原始变量切分。默认 direct 模式不暂停目标，snapshot 模式读取时短暂暂停目标；状态栏提供平均/最大读取耗时、采样间隔范围与抖动统计。
- 流程画布：节点库提供变量读取、常量、数学运算（加/减/乘/除/取小/取大）、比较、逻辑运算（与/或/异或）、数值显示、实时曲线，以及串口 / 蓝牙 / WiFi / RTT 四个通道数据源节点；另提供三个配置节点：探针配置（OpenOCD 配置路径、适配器速率、访问端口/AP、可选目标核名称）、ELF 配置（显式符号文件路径，留空自动查找构建产物）、变量组（采样变量集合、采样间隔、采集模式 direct/snapshot、触发方式 off/rising/falling/high/low、触发变量与阈值、单次/连续触发、保持时间、超时、预触发样本数）。节点库和配置类节点均可从左侧按钮拖拽进画布，按落点创建节点（拖拽时画布高亮）；点击按钮仍可在空位快速创建。支持拖动节点、输出端口拖到输入端口或“点输出再点输入”连线、在画布空白处按住鼠标左键拖拽平移、在空白处滚动滚轮以鼠标指针为中心缩放（40%–250%，状态栏显示当前缩放）、Delete 删除选中节点/连线、Esc 取消连线。
- 通道数据源节点：串口 / 蓝牙（SPP/BLE）/ WiFi（TCP/UDP）/ RTT 节点在属性面板中复用通道页配置与四种协议（文本 CSV / 二进制浮点 / 自定义帧 / 原始字节），在检查器内直接打开/关闭数据源；检测到 N 个通道后自动生成 CH1–CHN 输出口并可接入运算、显示、曲线等节点。纯通道流程无需 ELF/探针采样即可点「运行流程」独立运行，支持暂停/继续/停止/清空，通道样本按时间合并进流程求值；与变量节点混用时以 画布 采样时刻对齐通道值。
- 运行流程：存在变量组节点时由变量组决定采样变量和采样间隔；没有变量组节点时沿用旧流程行为，按流程中的变量读取节点汇总。支持暂停/继续/停止、清空采样、CSV 导出；流程结构与节点位置按工程保存到 `.dsh-stm32/flow.json`（浏览器 localStorage 作为离线兜底），支持导入/导出流程 JSON。
- 示例流程：变量 → 曲线、阈值判断（变量与常量比较 → 数值显示）、线性缩放（变量乘常量 → 数值显示）；示例同时附带探针配置、ELF 配置与变量组节点。
- 运行前校验：至少一个变量读取节点或通道数据源节点；有变量读取节点时变量须存在于当前 ELF 且可采样、变量节点引用的变量已加入变量组（存在变量组时）、变量组至少选择一个变量、触发变量属于变量组且可采样、触发阈值是数字；通道数据源节点检查端口/BLE 设备/WiFi 地址与端口/RTT 芯片或控制块地址；同一类配置节点最多一个、无循环依赖、所有节点输入均已连接。
- ELF/DWARF 变量表中的数组、结构体会展开为标量成员（例如 `g_arr[0]`、`g_rtt.acID[0]`、`g_buf[i].field`）；容器本身仍保留在变量表里但不可直接采样，标量/枚举/指针成员可接入流程。每棵容器最多展开 4000 个成员；位域成员按 `DW_AT_bit_size` / `DW_AT_bit_offset` / `DW_AT_data_bit_offset` 展开为独立标量并记录 `bitOffset/bitSize`，解码时按 ELF 字节序截取并做有符号扩展。
- 附加符号提供器 `json-symbols`：读取工程 `.dsh-stm32/monitor-symbols.json`（`{pointerSize?, endian?, symbols:[{name,address|addressHex,size?,scalarKind?,typeName?,id?,bitOffset?,bitSize?}]}`）或 `monitor-symbols.map`（`0x地址 符号名` 行，按 32 位 u32 占位）；可在 ELF 配置节点切换符号提供器。画布 左侧「导入清单」可导入 exe-config / JSON / CSV 变量名清单，匹配当前 ELF 可采样变量后写入变量组。
- 触发：上升沿为“前值 < 阈值且当前值 ≥ 阈值”，下降沿为“前值 > 阈值且当前值 ≤ 阈值”，高/低电平为当前值持续 ≥/≤ 阈值并满足保持时间。支持单次/连续触发（连续触发在条件复位后重新等待）、触发超时（0 表示不超时，超时后停止采集）和预触发样本（命中时保留触发前最近 N 个样本，时间 t 为负，触发样本 t=0）。等待触发时界面显示当前变量值；实时曲线用虚线标记触发点。触发变量必须已加入变量组。
- 快照模式：`direct` 为常规非侵入读取；`snapshot` 在 OpenOCD 后端每次采样时短暂 `halt` 目标、读取后 `resume`，适合需要一致快照的场合。它不复用 CubeMonitor 的 ST Snapshot FW，也不需要 Header 地址。
- 稳定性：读取失败会自动关闭旧会话并尝试重新打开 OpenOCD 探针会话，成功后继续采集；连续失败会停止并给出错误分类（探针未连接、目标未识别、Tcl 未就绪、ELF 不匹配/已变更、目标停止或低功耗）与建议。运行期间检测到 ELF 文件大小/mtime 变化会停止采样并提示刷新变量。
- 写变量：运行中的 画布 可通过变量检查器写入标量变量（bool/u8/i8/u16/i16/u32/i32/u64/i64/f32/f64），按 ELF 字节序编码；写入前确认，写入时短暂暂停目标并立即恢复，与采样 tick 串行化。只允许写 RAM 范围，Flash/ROM/系统存储与选项字节地址一律拒绝；保留最近 100 次写入记录（含失败），通过 `/monitor/write` 与 `/monitor/writes` 访问。
- 自动记录与历史回放：运行中的 画布 可点「开始记录」把每个采样写成 JSONL（文件头含 ELF/符号/间隔/目标，样本行含 seq/t/at 与每个变量的解码值及原始字节，footer 含终止时间）；单文件 2 MB 自动切段，按修改时间最多保留 10 个分段（滚动删除最旧记录），限制磁盘占用。记录落在 `<projectDir>/.dsh-stm32/monitor-recordings/monitor-*.jsonl`；侧栏可停止记录、刷新列表、打开任意记录拖动游标或按原采样间隔播放回放，并导出 CSV（含每个变量的解码值与 raw 列）或完整 JSON。
- 监视表、多曲线与仪表盘：画布 视图切换位于左侧监视栏「视图」下拉（流程/仪表盘）。监视表和多曲线已改为流程节点：**监视表节点**显示流程中所有变量的当前值、变化、最小/最大/平均/RMS、地址、类型和原始字节；**多曲线节点**提供单个多路数值输入口，可连接 1–8 个来源（至少连接 1 路），将各输入最近 20000 样本按共用量程叠加绘制并显示最新值；旧流程的 v1–v8 输入口连线自动迁移到统一输入口。仪表盘卡片控件可在数值/仪表盘（Gauge）/开关/进度条/滑块/输入框/按钮/下拉/模板之间切换；仪表盘采用可调网格（默认 12 列 × 8 行，单元格 64×56 px）：在流程中右键变量节点选择「插入到仪表盘」后，在网格上拖动框选放置区域（Esc 取消）；已放置卡片可拖动标题移动、拖动右下角调整占用格数。格子布局（col/row/colSpan/rowSpan）保存在 `dsh-stm32:canvas-dashboard-layout:<projectDir>`，网格行列数保存在 `dsh-stm32:canvas-dashboard-grid:<projectDir>`，工具栏可「重置布局」；控件配置仍保存在 `dsh-stm32:canvas-dashboard-config:<projectDir>`，可写控件经 画布 写变量接口写回；回放模式下均使用记录样本。
- 可视化节点：不再有独立「可视化」页面。雷达图节点提供 8 个可选数值输入（至少连接 3 个），按各轴最近 120 样本量程归一化绘制雷达图；3D 姿态节点提供 Roll/Pitch/Yaw 三个输入（单位度，未连接按 0 度），驱动旋转立方体与 XYZ 轴；信号活动节点提供 1 个输入，显示最近 40 个样本的跳变热力条、跳变次数与当前值。三个节点均在左侧节点库「节点库」中，可连接变量读取节点或运算节点输出。
- 撤销/重做、自动保存与画布右键菜单：流程节点、连线、属性与移动操作进入最多 60 步历史栈（拖动/连续改属性 800 ms 内合并为一步）；支持 Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z / Ctrl+S 快捷键。流程每次修改后 300 ms 自动保存到工程 `.dsh-stm32/flow.json`，顶栏仅显示「自动保存中… / 待自动保存 / 已自动保存」状态；保存失败或未写入前仍保留未保存保护（刷新/关闭页面提示、替换示例/导入/清空前确认）。顶栏不放操作按钮，撤销/重做、删除选中、清空画布、导入流程、导出流程 JSON、导出采样 CSV 放在画布右键菜单中；流程视图切换在左侧监视栏。
- 画布操作增强：画布浮动工具条提供缩小/放大/适应/100%/整理；小地图位于画布右上角，显示节点分布与当前视口并可点击居中；Shift+左键空白拖拽框选多个节点，Delete 删除选中节点，Ctrl+C / Ctrl+V 复制粘贴节点及内部连线；节点拖动过程平滑跟随（不逐格跳动），松开鼠标后自动吸附到 16 px 网格；节点支持拖拽右/下/右下边缘调整大小并持久保存宽高；左侧变量列表限制高度并独立滚动；自动整理按依赖层级排布；鼠标中键可在任意位置拖拽平移。
- 节点内容自适应：调整节点宽高时，前置实时曲线、雷达图、3D 姿态、信号活动、多曲线、监视表、数值显示与日志节点内部内容随可用区域重新布局；图表通过 `ResizeObserver` 测量容器尺寸并重绘，数值字号按节点尺寸缩放，监视表与日志按高度扩展并滚动。
- 曲线节点交互：实时曲线、多曲线与仪表盘内嵌曲线使用同一套交互——显示 X/Y 轴刻度与当前可视范围；Ctrl+滚轮缩放 Y、Shift+滚轮缩放 X、普通滚轮或拖拽平移；底部 X 范围条与右侧 Y 范围条可拖动端点缩放、拖动中间平移，双击复位；Shift+拖拽或点击“引用”后框选区间，点击“引用到对话”写入区间摘要与曲线统计（点数/最小/最大/平均/RMS），不会触发节点选中或遮挡图表。
- 通道数据源共享连接：串口/蓝牙/WiFi/RTT 流程节点按物理数据源接口分组（蓝牙 SPP 与串口共用 serial 接口），同组同配置节点只建立一条 SSE 流，样本、通道数与连接状态分发给组内全部节点；同接口配置不一致时流程校验报错并在节点预览提示冲突，避免重复 RTT dump 定时器与 source 级协议互相覆盖。
- 仪表盘嵌入节点自适应：仪表盘卡片内嵌的实时曲线、多曲线、雷达图、3D 姿态、信号活动、数值显示与日志组件随卡片宽高重新布局与绘制；通道数据源启动成功等提示使用信息样式。
- 多标签编辑冲突检测：流程与仪表盘保存成功后通过 BroadcastChannel 广播（带工程目录、保存时间、标签页标识）；其他标签页收到同工程事件后暂停自动保存并显示冲突横幅，可重新加载工程最新版本或继续编辑覆盖。
- 流程节点扩展：节点库新增线性映射（x × 缩放 + 偏移）、平滑滤波（一阶指数滤波 alpha）、上下限判断（范围内布尔）、取反（逻辑非）、选择器（条件 ? A : B）、数学函数（sin/cos/abs/clamp）、公式（a/b/c 三个输入与安全表达式求值）、统计（窗口平均/最小/最大/RMS/峰峰值/最新值，窗口 1–600）、流程内触发（上升沿/下降沿阈值脉冲）、日志显示（最近 8 条带时间文本，最多显示 5 条）；流程校验检查缩放/偏移/alpha/上下限/阈值/表达式/窗口合法性，求值器按样本序列维护滤波、统计与触发状态。实时曲线节点支持窗口样本数 10–20000（默认 5000）、Y 轴手动上下限、图形填充；实时曲线与多曲线节点均支持与通道图一致的四种图形类型：波形、条形图（分桶数与平均/最大/最小聚合）、直方图（分箱数）、频域（FFT 点数、Hann/Hamming/Blackman/矩形窗、线性/dB 幅度单位）。
- 多核访问端口：探针配置可填 `accessPort`（AP 编号 0–255）或直接填 OpenOCD 目标核名称；目标核名称优先，否则通过 target 的 `-ap-num` 匹配，匹配不到时按 `cpuN` 命名回退，仍找不到会把可用 target 列表报出来。
- 探针连接测试：属性面板的「测试连接」会起一个临时 OpenOCD 会话验证配置/探针/Tcl/目标核，完成后立即释放；画布 正在运行时不可测试。
- 探针接口自动覆盖：工程自带的 `openocd.cfg` 保留 target / transport / speed 等设置；启动 OpenOCD 前按当前 USB 实见探针把 `interface` 行替换为对应接口（ST-Link → `stlink-dap.cfg`、CMSIS-DAP/DAPLink → `cmsis-dap.cfg`、J-Link → `jlink.cfg` 并补 `transport select swd`），运行时副本写到 `.dsh-stm32/tmp/`，不改工程原文件。换探针后无需手改工程配置；直接用 VSCode OpenOCD 启动时仍以工程 `openocd.cfg` 的 interface 为准。

## 流程求值

- 前端按采样批次对流程做拓扑排序求值（DAG），变量节点读取采样值，其余节点按端口输入计算；存在循环依赖时拒绝运行并标出相关节点。
- 连线与节点配置随流程保存；实时曲线节点窗口上限 20000 点（默认 5000），多曲线节点与流程求值历史保留最近 20000 个采样点；客户端 画布 样本缓存与服务端样本缓冲均为 20000，按自身量程缩放绘制并按可视宽度做 min/max 降采样。
- 求解和采样分离：变量采样由后端 `MonitorService` 完成，通道数据源通过 `/wave/stream` SSE 单独读取；流程节点消费包含 `{seq, t, at, values, channels}` 的样本，不阻塞探头读取。

## 分层与扩展点

| 层 | 文件 | 职责 |
| --- | --- | --- |
| 契约 | `src/engine/monitor/types.ts` | 符号、内存连接、变量提供器、内存后端、采样与状态类型 |
| 注册表 | `src/engine/monitor/registry.ts` | `registerMonitorSymbolProvider` / `registerMonitorBackend` |
| 符号 | `src/engine/monitor/elf-dwarf.ts` | ELF/DWARF 变量提供器，可替换为 map、其它调试信息格式 |
| 连接 | `src/engine/monitor/openocd.ts` | OpenOCD Tcl 后端，一次 `tclRoundTrip` 批量 `mdb` |
| 连接 | `src/engine/monitor/probe-rs-cli.ts` | probe-rs CLI 后端，通过 `probe-rs read b8` 读取；不支持快照/写入/多核/无侵入 |
| 采样 | `src/engine/monitor/service.ts` | 轮询、环形缓冲、状态机；与页面无关 |
| 解码 | `src/engine/monitor/decode.ts` | 按 ELF 字节序解码标量 |
| 写入 | `src/engine/monitor/write.ts` | 标量范围校验、按字节序编码、可写地址限制 |
| 记录 | `src/engine/monitor/recording.ts` | JSONL 记录、切段滚动、列表/读取、CSV/JSON 导出文本 |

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
- `POST /monitor/start`：`{projectDir, variables: string[], intervalMs?, backend?, elfPath?, provider?, configFile?, adapterSpeed?, mode?, trigger?, accessPort?, targetName?}`，经 `firmwareProject()` 解析程序目录后打开会话；`backend` 缺省 `openocd-tcl`，可选 `probe-rs-cli`；`mode` 为 `direct`/`snapshot`，`trigger` 为 `{variable, mode:"rising"|"falling"|"high"|"low", threshold, ...}`，`accessPort` 为 AP 编号，`targetName` 覆盖 AP 匹配。
- `POST /monitor/probe-test`：`{projectDir, backend?, configFile?, adapterSpeed?, elfPath?, accessPort?, targetName?}`，按所选后端测试连接，返回 `{probeTest:{ok,message,target,elapsedMs}}`。
- `POST /monitor/targets`：`{projectDir, backend?, configFile?, elfPath?, adapterSpeed?}`，OpenOCD 下用临时会话列出可用目标核；probe-rs CLI 不支持多核目标列表。
- `POST /monitor/pause` / `POST /monitor/resume`：暂停/继续，探针保持连接。
- `POST /monitor/stop`：关闭 monitor 持有的 OpenOCD 会话并释放探针。
- `POST /monitor/clear`：清空服务端缓冲并让序号归零。
- `GET /monitor/flow?projectDir=...` / `POST /monitor/flow`：读取/保存工程 `.dsh-stm32/flow.json`；GET 返回 `{exists, migrated, version, document, flow, savedAt}`，POST body `{projectDir, flow}`。文档格式 v2 为 `{version:2, savedAt, flow:{nodes, edges}}`，读取旧版 v1（顶层 `nodes/edges`）时返回 `migrated:true` 并由面板写回 v2；版本高于当前版本时明确拒绝。写入采用临时文件原子替换并保留 `.bak` 备份，文件上限 2 MB、节点 500、连线 2000。
- `POST /monitor/targets`：OpenOCD 下返回可用目标核 `{name, accessPort, current}`，查询后立即释放探针；probe-rs CLI 不支持多核目标列表。
- 多会话只读：`/monitor/state` 返回 `access:{role,readOnly,controllerSession,viewerCount}`；首个开始采集的会话成为控制者，其它会话可读取状态/采样/流程，但暂停/继续/停止/写变量/记录等控制接口返回 409，面板显示「只读查看 · 另一个会话正在控制探针」并禁用控制按钮；控制者停止后释放控制权。

## 会话与互斥

- 画布 复用 `debugSessions` 的探针会话来拿到 OpenOCD 实例，`owner` 固定为 `"monitor"`。
- 空闲 5 分钟、总时长 12 小时；每次读内存都会 `touch()`，运行期间不会因空闲超时被关。
- 打开 `/debug/session`、烧录 `/flash` 前会先停止 画布；有调试/RTT/probe-rs 会话占用探针时，画布 启动会返回 409 并提示先关闭占用方。
- `turn/end` 不会关掉 `owner === "monitor"` 的会话；会话销毁（`session/disposed`）或插件卸载时才停止。

## 仪表盘 v2（节点 + 端口）

- 仪表盘卡片按「节点 + 输出端口」保存，而不是按变量名保存；同一节点可插入多张卡片，变量读取节点可选不同变量，计算/逻辑/统计/公式节点取指定输出端口，显示型节点（数值显示、日志显示、实时曲线、多曲线、监视表、雷达图、3D 姿态、信号活动）作为只读组件整体嵌入。
- 数据文档存放在工程 `.dsh-stm32/dashboard.json`，旧版按变量保存的本地布局会在首次打开时自动迁移。文档结构与流程相同：`{ version, grid, widgets }`，支持复制卡片、锁定位置、单个卡片属性（列/行/宽/高）、右键菜单、撤销/重做（Ctrl+Z / Ctrl+Y）、导入/导出 JSON 和重置布局。
- 布局以固定像素网格（64×56）保存，拖动与缩放按格子吸附；框选放置和卡片移动/缩放都会检查碰撞并拒绝重叠；删除流程节点后对应卡片自动清理。
- 插入方式：流程节点右键「插入到仪表盘」后停留在流程画布并弹出缩略网格，已占用卡片以灰色块显示且不能被框选；在空闲格子上拖动框选位置后点击「确定」才插入（「确定」在左、「取消」在右），插入前可重新框选修改；插入后仍停留在画布，可连续插入多个节点。也可从左侧节点库拖入仪表盘；配置类节点（探针/ELF/变量组）不进入仪表盘。
- 读写权限：变量节点可写；计算/逻辑/显示节点只读，卡片会标明「只读」。内部有 `evaluateFlow` 的 `nodeHistories` 提供最新历史值供仪表盘量程和嵌入显示节点使用。

## 测试

- `test/monitor-units.test.mjs`：解码、mdb 解析与区域合并（M2b）、DWARF 变量表解析与成员展开（M3）、服务状态机/可替换 provider 与 backend（M4）、显式 ELF 路径与探针配置透传（M5）、触发（M6，含电平/保持/超时/连续/预触发）、快照与多核配置透传（M7）、多核 target 解析（M8）、位域展开与解码（M10）、JSON/map 附加符号提供器（M11）。
- `test/monitor-stability-units.test.mjs`：错误分类（S1）、读取失败自动重连并继续采样（S2）、重连失败停止并给出分类建议（S3）、运行期间 ELF 变更检测（S4）。
- `test/monitor-write-units.test.mjs`：编码/范围校验/写地址限制/OpenOCD 写命令/服务写入记录（W1–W4）。
- `test/monitor-recording-units.test.mjs`：记录 JSONL 往返/CSV/JSON 导出（R1）、切段与磁盘上限滚动清理（R2）、服务运行中自动写入并收尾（R3）。
- `test/flow-store-units.test.mjs`：v1→v2 迁移与节点/连线规范化（F1）、未来版本/损坏文档拒绝（F2）、工程文件读写/原子替换/.bak（F3）、旧版工程文件读取迁移标记（F4）。
- `test/dashboard-store-units.test.mjs`：仪表盘工程文件原子读写与 `.bak`（D1）、非法结构与超量卡片拒绝（D2）。
- `test/monitor-access-units.test.mjs`：控制会话唯一性与只读查看（A1）、控制权释放与查看者 TTL（A2）；`test/monitor-units.test.mjs` M9：可用目标核列表（名称/AP/当前目标）。
- `test/client-debug-units.test.mjs` S424–S460：画布 入口、流程侧栏、流程求值器、节点/画布/连线组件、配置节点、触发/快照/多核/连接测试、空白拖拽平移与滚轮缩放、触发面板与触发标记、重连与错误建议、变量写入、记录回放、监视表与仪表盘、撤销/重做与未保存保护、画布操作增强、流程节点扩展求值测试、工程文件保存与迁移界面代码、目标核列表与只读查看界面、小地图位置/平滑拖动/变量滚动/节点缩放、公式与统计节点求值（S442）、仪表盘通用控件/多曲线/可视化/监视表节点（S443）、实时曲线配置与位域/附加符号提供器前端入口（S444）、可视化节点求值（S446）、多曲线与监视表节点求值（S447）、仪表盘 v2 节点+端口模型与嵌入节点（S448）、串口/蓝牙/WiFi/RTT 数据源节点与动态输出口（S453）、节点尺寸调整后图表与内容自适应（S454）、通道数据源共享连接与配置冲突校验（S455）、仪表盘嵌入节点自适应与成功提示样式（S456）、多标签编辑广播冲突与自动保存暂停（S457）、曲线节点交互与区间引用到对话（S460）。
- `test/monitor-probe-rs-units.test.mjs`：M12（probe-rs read 参数与输出解析）、M13（probe-rs CLI 后端注册与能力区分）。
- `test/client-debug-units.test.mjs` S458：混合采样时间戳线性插值、probe-rs 后端配置透传、客户端分片拼装仍保持单入口。
- harness 内置 画布 桩（5 个演示变量、可启动/暂停/停止的合成采样），用于在无硬件环境验证节点添加、连线、示例流程、运行与持久化。
- 真机验证脚本（临时、不进包）：ST-Link + STM32F103C8T6，选中 `g_work_loops`/`g_led_blink_count`，200 ms 周期下固件继续运行、变量递增，暂停/继续/清空/停止均正常。
