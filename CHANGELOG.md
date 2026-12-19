# 更新日志

## 未发布 — Provider 基座与 ESP32 初始支持

### 新增

- 导出公共 `FirmwareProvider` API v1 与 `FirmwareProviderRegistry`，包提供 `dsh-firmware/providers` 子路径。契约覆盖 provider 元数据、能力列表、只读工程识别、工具注册、公共名声明与可回滚卸载。
- 内置 `stm32` provider 接管原有 41 项工具注册，STM32 引擎实现未拆改。新增第二个内置 `esp32` provider（ESP-IDF，实验性）。
- 9 项 ESP32 原生工具：`esp32_env_install`、`esp32_doctor`、`esp32_probe`、`esp32_assets`、`esp32_project_create`、`esp32_project_info`、`esp32_build`、`esp32_flash`、`esp32_logs`。检测/安装、构建、烧录与启动日志由真实 ESP-IDF/esptool 和现有串口桥完成；派生事实缓存写入 `~/.dsh-firmware/esp32`，不混用 STM32 数据。
- ESP32 当前只声明经典 ESP32 + Windows + 串口烧录的首个实证范围；JTAG/GDB、`.sdkconfig` 事务、OTA/安全启动和自动串口选择尚未实现。
- 16 个跨芯片语义成立的工作流新增 `firmware_*` 公共工具名，原 `stm32_*` 继续注册为等价兼容别名：`firmware_doctor`、`firmware_project_export`、`firmware_build`、`firmware_flash`、`firmware_debug_run`、`firmware_debug_session`、`firmware_debug_eval`、`firmware_debug_stop`、`firmware_serial`、`firmware_wave`、`firmware_wave_action`、`firmware_pdf_read`、`firmware_datasheet_fetch`、`firmware_datasheet_list`、`firmware_datasheet_lookup`、`firmware_part_search`。
- `docs/providers.md` 记录契约、命名分类、冲突处理和接入步骤。

### 兼容与边界

- 25 个 STM32 专用工具保留 `stm32_*`，不提供 `firmware_*`：其中 CubeMX、`.ioc`、USER CODE、SVD/寄存器、CMSIS DFP、RTT、画布、资产缓存与原理图对账均未改名为通用能力。
- 公共名与旧别名调用同一实现和同一 schema；STM32 的 57 个名（41 项原生能力 + 16 个兼容别名）保持不变，加上 ESP32 的 9 项原生入口，共注册 66 个工具名。旧 `stm32_*` 名、斜杠命令 `stm32-*` 与既有 API/存储路径继续有效。
- 注册表校验 provider API 版本、唯一 id、工具名全局唯一与公共名格式；注册失败或宿主拒绝时回滚已登记的名字与工具。多个 provider 同时声明同一个 `firmware_*` 的路由尚未实现，当前明确拒绝重名。

### 验收

- 真机：经典 ESP32-D0WDQ6 rev v1.1 / 4 MB Flash / CH340 COM6，ESP-IDF v5.5.7（官方镜像安装：esptool 4.14.0、GCC 14.4.0、CMake 3.30.2、Ninja 1.12.1）。通过打包后的工具定义走通 doctor → probe → project_create → assets refresh → build → flash → logs：构建 88.5 s / 0 error / 0 warning，产物 ELF 2,695,816 B、BIN 161,616 B、MAP 2,278,549 B、分区表 3,072 B；写入后两次 `Hash of data verified`；复位后采集 52 行，有 ROM/2nd stage bootloader/应用启动日志，无 panic、无 IDF 运行警告，实际 `SPI Flash Size : 4MB`。
- 真机验收发现并修复：IDF 生成的默认配置是 2 MB，而探测到 4 MB；`esp32_project_create.flashSize` 可在创建时写入 `sdkconfig.defaults`，重建后 2 MB header warning 消失。
- `npm run build` 通过；`npm test`：120 个离线套件、1597 项通过、0 失败（Provider 原 8 项更新为双 provider 断言；新增 ESP32 9 项测试）。
- `npm run test:pack` 全部通过；`npm run test:size`：包体 2540.1 KB / 解包 9468.9 KB / 377 个文件，护栏通过。

## 0.2.0 — 2026-12-19

### 变更

- **仓库、npm 包与 DSH 插件更名为 `dsh-firmware`**：从“STM32 专用工具”调整为面向多芯片固件的全流程插件；当前唯一完整支持的平台仍是 STM32，ESP32 及 `firmware_*` 统一工具面属于后续版本。Host 导出名、`cordis.patch.yml` 的包引用、客户端模块 ID 与设置页标题（`DSH Firmware 设置`）同步更新，包描述和 README 中英文同步为新的跨芯片定位。
- **旧版兼容层保持不变**：41 个工具继续使用 `stm32_*`，7 条斜杠命令继续使用 `stm32-*`；`cordis` entry id 仍为 `stm32`，HTTP API 仍为 `/dsh-stm32/api/*`，项目元数据与缓存仍使用 `.dsh-stm32`、`%LOCALAPPDATA%\dsh-stm32`、`~/.dsh-stm32`，环境变量仍识别 `DSH_STM32_*`。0.2.0 只改对外身份，不要求用户迁移工程、画布、调试台布局或缓存；不存在的 `firmware_*` 兼容别名不会虚报。
- **MCU 事实输出与内置 Skill 使用新品牌**：`dsh/mcu.json` 的 `generator.plugin` 改为 `dsh-firmware`（schema 仍为 `dsh-mcu/1`）；随包 STM32 Skill 的标题、说明与包安装示例更新为新名称，工具与工作流约束本身不变。
- **新增身份迁移单测**：核对包元数据、Host/loader/客户端名称一致，以及旧 API 前缀、项目清单 kind 与画布存储路径仍稳定。发布版共 118 个离线套件、1580 项通过、0 失败；npm tarball 2510.0 KB / 解包 365 个文件，解包烟测与包体护栏通过。

### 升级

由于 npm 包名变化，已安装的 `dsh-stm32` 不会原地升级。先卸载旧包再安装新包并重启 DSH：

```powershell
dsh plugin --profile desktop remove dsh-stm32
dsh plugin --profile desktop add dsh-firmware@0.2.0
```

仓库地址改为 <https://github.com/JingYu-er/dsh-firmware>；`v0.1.17` 及更早的 `dsh-stm32` 发布记录保留。

## 0.1.17 — 2026-12-19

### 变更

- **芯片事实与 F1 SVD 改为从官方/上游现场派生，.ioc 族模板保留在仓库并随包分发**：删除对已弃置自建资产仓与静态清单下载器的依赖。首次用到某族时，设备事实从 ST 官方 `STM32_open_pin_data` 的 MCU XML 与官方 `cmsis-device-<族>` 的文件清单/链接脚本现场派生；F1 SVD 从上游原始 ST SVD 现场解析精简。结果写入 `%LOCALAPPDATA%\dsh-stm32\cache\upstream`，记录真实来源 URL、tree sha、sha256 与时间，24 小时复用、坏缓存自动重建、刷新失败可回退有效旧缓存；`DSH_STM32_OFFLINE=1` / `download=false` 禁用联网读取。**非 F1 HAL `.ioc` 族模板仍保存在 `assets/ioc` 并随包发布，建工程直接读取，不再运行时生成模板**。`stm32_assets` 改为运行期派生缓存诊断与清理（不管理仓库模板）；`assets/device`、`assets/templates`、`assets/manifest.json` 等非最终运行时快照只保留在 `test/fixtures/upstream-derived` 供离线兼容测试/旧值比对。新增/重写上游派生单测与解包烟测；包内必须包含 `assets/ioc/family/*.ioc` 与运行时 SVD 转换器 `scripts/assets/svd-f1.mjs`。详见 `docs/data-assets.md`。

## 0.1.16 — 2026-12-19

### 新增

- **Agent 画布工具 `stm32_canvas`**：新增 `get` / `apply` / `undo`。Agent 只需声明要显示的节点、要连接的端口和布局策略，工具会校验真实 ELF 变量、自动管理变量组、按依赖层级排版并持久化到工程；`get` 可检索变量，`undo` 可回滚最近一次 Agent 写入，最多保留 20 个事务。
- **画布乐观锁与自动刷新**：流程写入携带内容哈希 `revision`；浏览器保存与 Agent 写入冲突时返回 409 并保留现场，页面空闲时自动载入后台修改并保留撤销历史。新接口为 `/canvas/flow`、`/canvas/dashboard`，旧 `/monitor/*` 页面接口作为兼容别名保留。
- **插件自有工程清单**：工程身份统一由 `<工程根>/.dsh-stm32/project.json` 识别，不再用 `.ioc`、`CMakeLists.txt`、`.kicad_pro` 或目录名猜测；工作区索引中的旧工程首次列出或使用时自动补写清单。画布、寄存器版、HAL 版及未来芯片工程共享同一发现规则。

### 优化

- **画布页面命名统一**：左侧活动栏和对应页面标题中的 `Monitor` 改为「画布」；页面活动标识改为 `canvas`，组件、DOM 类名、CSS、本地存储键、同步频道与文档同步改名，旧本地键与旧活动值仅用于兼容迁移。后端 `MonitorService` 与探针监视接口仍保留采样引擎名称。
- **文档校准**：中英文 README 更新为 41 个工具、116 个离线单测套件 / 1568 项通过、当前调试台五入口与源码目录结构，并链接画布说明与路线图；`docs/canvas.md` 按 0.1.16 重写采样与暂停/清空、节点与子流程、流程 v3 / revision、仪表盘及新旧 Web API，明确记录与回放 UI 已移除、旧后端保留兼容；路线图标注历史已完成项与版本迁移，源码精读指南顶部标明其为早期快照并给出新增入口。
- **文件编辑器查找替换改为 VS Code 式右上角悬浮面板**：`Ctrl+F` 打开查找，自动带入已选文本；`Ctrl+H` 打开查找与替换并展开替换行。面板支持区分大小写（`Aa` / Alt+C）、全字匹配（`ab` / Alt+W）、正则（`.*` / Alt+R）、在选定内容中查找、保留替换大小写（Alt+P）、当前/总数计数、上一个/下一个（F3 / Shift+F3 / Enter / Shift+Enter）、替换当前与全部替换（Ctrl+Alt+Enter）、单击外部或 Esc 关闭；只读文件自动禁用替换。`Ctrl+/` 显式绑定切换当前行/选中多行的行注释，并与 VS Code 一样保留缩进、支持再次执行取消注释。
- **Monitor 流程节点展示统一**：节点按尺寸分为紧凑、常规与宽节点，头部只保留标题、状态点和必要操作；状态统一为实时/错误/待机，通道节点显示连接状态；变量/类型/地址等次要信息收进摘要行，窄节点隐藏类型/地址，宽节点显示；曲线、雷达图、3D 姿态、多曲线图例与等待占位按可用宽度裁剪，错误信息支持悬停查看完整内容；监视表按容器宽度自动隐藏次要列，仪表盘嵌入节点不再重复显示“节点显示”和地址。
- **Monitor 曲线节点交互与通道图一致**：实时曲线、多曲线及仪表盘嵌入曲线统一显示 X/Y 轴刻度与当前可视范围；支持 Shift+滚轮缩放 X、Ctrl+滚轮缩放 Y、普通滚轮平移、拖动画布平移；底部 X 范围条可拖端点缩放/拖中间平移、右侧 Y 范围条可拖端点缩放/拖中间平移，双击复位；支持 Shift 或点击“引用”后拖拽框选区间，点击“引用到对话”把区间与各曲线统计（点数/最小/最大/平均/RMS）带入对话。
- **Monitor 曲线节点图形类型与通道图一致**：实时曲线与多曲线节点（含仪表盘嵌入）新增与通道图相同的「波形 / 条形图 / 直方图 / 频域」四种图形类型；条形图支持分桶数与平均/最大/最小聚合，直方图支持分箱数，频域支持 FFT 点数、Hann/Hamming/Blackman/矩形窗与线性/dB 幅度单位；图形类型与参数保存在流程节点配置中，属性面板按类型显示对应设置。频域与直方图的 X/Y 轴、可视范围、引用到对话摘要同步按对应量纲显示。
- **多曲线节点输入口合并**：多曲线节点由 8 个独立输入口改为单个多路输入口，最多可接入 8 路数值连线，多路曲线在同一坐标系叠加显示；旧流程中的 v1–v8 连线自动迁移到统一输入口，保留原有曲线顺序与历史数据。
- **Monitor 曲线缓存与历史样本扩容**：Monitor 服务端样本缓冲与初始返回上限由 1200/600 提升到 20000，客户端 Monitor 样本缓存、流程求值历史、多曲线节点和历史时间戳同步提升到 20000；实时曲线节点窗口样本数范围扩到 10–20000、默认 5000，旧流程中默认 120 点的实时曲线自动迁移到 5000；曲线节点渲染按像素宽度做 min/max 降采样，保留统计与引用区间精度，避免大量样本导致 SVG 卡顿。
- **图标按钮居中统一**：流程节点关闭、变量添加、断点编辑/删除、Watch 删除、LSP 引用面板关闭、失败提示关闭以及通道图/画布引用等小按钮统一使用 flex 居中，叉号、加号等改用与界面一致的 Codicon 图标。
- **多曲线节点空输入不再显示提示占位**：未接入输入时只保留节点标题与输入口，不再显示大号「至少连接 1 个输入」提示。
- **Monitor 曲线节点裁剪与频域自适应修复**：曲线节点 SVG 数据统一裁剪在绘图区内，越界曲线不再压到 X 轴刻度；频域 dB 自动范围覆盖全部曲线的最低值（保留 80 dB 最小动态范围、最多下探 120 dB）；容器尺寸变化时补测并重算图表，避免拉伸模糊与坐标错位。
- **Monitor 曲线节点范围条与拖拽全图形支持**：波形、条形图、直方图和频域曲线节点（含仪表盘嵌入）都显示底部 X 范围条与右侧 Y 范围条；可直接拖拽曲线平移 X/Y 范围，范围条支持拖动两端缩放、拖动中间平移、双击复位；直方图与频域的范围条用于选择参与统计/FFT 的样本时间窗。

### 修复

- **画布采样控制**：修复清空采样在暂停后无效、通道流在清空后旧样本复活的问题；通道流程暂停时冻结曲线与时间轴，继续后不出现暂停区间的断线；只保留暂停/继续与清空采样，暂停保留当前曲线，继续时从原图接着画。
- **自动布局与节点显示**：自动整理改为按节点真实高度分层，解决 RTT、串口等节点在不同缩放下的重叠；修复通用按钮样式覆盖节点端口、关闭钮与变量添加钮的问题；节点内容改为仅纵向滚动，不再出现横向滚动条遮挡标签。
- **滚轮与图表交互**：修复实时曲线和多曲线节点吞掉普通滚轮、导致画布无法平移的问题；控件上保留原交互，画布与节点上均可正常缩放/平移，图表范围条与选择区间引用保持可用。
- **监视表可见列**：监视表支持逐列显示/隐藏并跨刷新保存，隐藏仅影响表格展示，不停止采样、不影响变量组与其他节点。
- **接口与启动**：修正新画布 GET/POST 路由被通用方法门禁误拦截的问题；修复旧工作区索引条目绕过插件工程清单、路径缺失或清单无效仍被列为工程的问题。

### 验证

- `npm run build`、`node test/run-units.mjs`：**1568 通过，0 失败**；`node scripts/pack-size.mjs`：3552.2 KB（上限 3906.3 KB），通过。首轮有 RTT/会话套件因本机 3333 端口瞬时占用失败，复查端口释放后单独重跑与全量重跑均通过。
- `stm32_canvas` 使用真实 demo ELF 在独立临时工程中验证：真实符号解析、错误变量名拒绝、节点/连线/变量组自动创建与持久化、过期 revision 409、撤销恢复全部通过。
- 画布在真实调试台与重建后的浏览器 harness 中完成 RTT 实时数据、暂停/继续、清空采样、布局、节点尺寸、滚轮、隐藏列等交互回归；宿主重启说明：运行中的 DSH 需要重启/重载才能加载本次构建的宿主工具和新路由。

## 0.1.15 — 2026-12-18

### 新增

- **probe-rs CLI Monitor 后端**：探针配置新增「内存后端」选择（OpenOCD Tcl / probe-rs CLI）；probe-rs CLI 通过 `probe-rs read b8` 直接读内存，不依赖 OpenOCD，适合只有 probe-rs 或没装 OpenOCD 的环境；界面明确标注无侵入/快照/写变量/多核能力不可用，建议采样间隔 ≥500ms，探针连接测试与启动透传后端选择。
- **变量/通道混合采样时间对齐**：Monitor 样本与通道数据源样本统一按真实时间戳合并，通道值在相邻样本间做线性插值，通道独立流程也按各源时间轴插值对齐。
- **客户端源码按职责拆分**：`client/src/*.js` 拆分为接口与基础 UI、流程与通道数据源、监视仪表盘、调试台主界面与包装片段，构建脚本按顺序拼成单文件 `client/client.js` 再输出到 `lib/client.js`，保持宿主单入口加载方式。
- **Monitor 多标签编辑冲突检测**：流程和仪表盘保存成功后通过 BroadcastChannel 广播工程与保存时间；其他标签页收到后显示冲突横幅并暂停自动保存，可选择「重新加载」读取工程最新版本，或「继续编辑并覆盖」保留当前修改。
- **仪表盘嵌入节点内容自适应与提示样式修正**：仪表盘卡片里的实时曲线、多曲线、雷达图、3D 姿态、信号活动、数值显示与日志节点随卡片尺寸重新布局与重绘，图表不再使用固定画布；通道数据源启动成功等提示改用信息样式，不再套用错误框样式。
- **Monitor 通道数据源共享连接与冲突校验**：多个通道数据源节点按物理数据源接口（串口/蓝牙 SPP 共用 serial、蓝牙 BLE、WiFi、RTT）分组，同一接口且配置一致的节点共享一条 SSE 流，样本、通道数与连接状态同步分发到组内全部节点，避免重复的 RTT dump 定时器与协议互相覆盖；同一接口配置不一致时流程校验报错并在节点预览中提示冲突，不再允许多个节点各自建连。
- **Monitor 节点内容随尺寸自适应**：拖拽调整节点宽高后，实时曲线、雷达图、3D 姿态、信号活动、多曲线、监视表、数值显示与日志节点内部内容随可用区域重新布局；图表使用 ResizeObserver 测量容器尺寸并重绘，数值字号按节点尺寸缩放，监视表与日志随高度扩展并滚动。
- **Monitor 通道数据源流程节点**：节点库新增串口、蓝牙（SPP/BLE）、WiFi（TCP/UDP）、RTT 四个流程节点，属性面板复用通道页配置和四种协议（文本 CSV / 二进制浮点 / 自定义帧 / 原始字节），可在检查器内直接打开/关闭数据源；检测到 N 个通道后自动生成 CH1–CHN 输出口并支持接入运算、显示、监视表和曲线节点。纯通道流程无需 ELF 变量采样即可独立运行、暂停/继续/停止/清空，通道样本按时间合并进流程求值，与变量节点混用时按 Monitor 采样时刻对齐。
- **仪表盘插入改用缩略网格并停留在画布**：流程节点右键「插入到仪表盘」后不切换视图，仍停留在流程画布并弹出缩略网格对话框，已占用卡片以灰色块和节点名称显示，占用格不可作为框选起点也不可包含在选区中；在空闲格子拖动框选并释放后仅保留选区，可重新框选，点击左侧「确定」才按所选列/行/跨度插入卡片（右侧为「取消」），插入后可继续在画布右键插入下一张卡片，Esc 或取消关闭。
- **节点库/配置节点拖拽进流程画布**：左侧节点库和配置区按钮均可直接拖拽到流程画布，按鼠标落点创建节点并自动选中；拖拽经过画布时显示虚线高亮，点击按钮快速创建仍保留。
- **Monitor 仪表盘全节点绑定**：仪表盘改为按「节点 + 输出端口」保存卡片（v2 文档，自动迁移旧版按变量保存的布局），同一节点可插入多张卡片；所有非配置数据/显示节点都可通过右键「插入到仪表盘」或从节点库拖入仪表盘。`display`/`log`/`graph`/`curves`/`table`/`radar`/`attitude`/`activity` 直接嵌入对应组件；计算/布尔节点可切换控件并显示只读标识，变量节点仍可写。`evaluateFlow` 新增每个节点的数值/布尔历史 `nodeHistories` 供仪表盘量程与曲线使用。
- **Monitor 仪表盘卡片操作增强**：`Ctrl+Z / Ctrl+Y` 撤销/重做仪表盘操作；单个卡片右键菜单支持编辑属性（列/行/宽/高、锁定/解锁）、复制卡片（自动寻找空位）、从仪表盘移除；网格拖动/缩放与放置检测卡片碰撞并拒绝重叠；节点删除后清理失效卡片；工具栏支持导入/导出仪表盘 JSON，并自动保存到工程 `.dsh-stm32/dashboard.json`（后端 `/monitor/dashboard` GET/POST）。
- **Monitor 仪表盘网格布局**：仪表盘改为 12×8 可调单元格网格（工具栏可设置列/行）。在流程中右键变量节点选择「插入到仪表盘」，然后在网格上拖动框选放置区域，即可决定对应卡片的格子位置与占用格数；Esc 可取消放置。已放置的卡片可拖动标题移动、拖动右下角调整占格数。格子布局按工程保存在 `dsh-stm32:monitor-dashboard-layout:<projectDir>`，网格行列数保存在 `dsh-stm32:monitor-dashboard-grid:<projectDir>`，工具栏提供「重置布局」重新自动排列。控件类型、参数与实时值仍按原配置保存。
- **Monitor 监视表与多曲线节点**：将「监视表」和「多曲线」从独立视图改为流程节点，移除对应页面入口。监视表节点以表格显示流程中所有变量的当前值、变化、最小/最大/平均/RMS、地址、类型和原始字节；多曲线节点提供 8 个可选数值输入（至少连接 1 个），在同一坐标系按共用量程叠加显示各输入最近 180 个样本并显示最新值。
- **Monitor 可视化节点**：将 Radar 雷达图、3D 姿态和信号活动面板做成流程节点，移除独立「可视化」页面。雷达图节点支持 3–8 个数值输入，按各轴最近 120 样本量程归一化绘制；3D 姿态节点用 Roll/Pitch/Yaw 三路输入（度）驱动透视立方体与 XYZ 轴；信号活动节点显示输入最近 40 个样本的跳变热力条和变化次数。节点均可从左侧节点库添加并接入变量节点，预览随采样实时更新。
- **Monitor 顶栏精简与自动保存**：移除顶栏的撤销/重做/保存/删除/清空/导出/导入/CSV 按钮；视图切换移到左侧监视栏下拉；流程每次修改后 300 ms 自动保存到工程 `flow.json`，顶栏仅显示自动保存状态，Ctrl+S 仍可立即保存；撤销、重做、删除选中、清空画布、导入/导出流程与导出采样 CSV 移入画布右键菜单，快捷键继续可用。
- **监视表统计列**：Monitor 监视表新增最小、最大、平均、RMS 四列，按当前缓冲区（或回放记录）样本计算；数值统一保留最多三位小数，空样本显示 —。
- **Monitor 多曲线与变量分组**：新增「多曲线」视图，支持把当前流程变量同图叠加、固定常用变量、保存/应用/删除变量分组；多曲线选择、固定变量与分组按工程保存在本机。配置 `dsh-stm32:monitor-curves:<projectDir>`，与仪表盘布局一样可跨刷新保留。
- **Monitor 仪表盘通用控件**：仪表盘卡片可在数值、仪表盘（Gauge）、开关、进度条、滑块、输入框、按钮、下拉与模板控件间切换，控件类型与量程/选项/模板等参数按工程保存；可写控件调用 Monitor 写变量接口（读取 RAM、仍受 RAM 范围与符号可写校验约束），并显示写入结果。
- **Monitor 公式与统计节点**：流程节点库新增「公式」与「统计」节点。公式节点接收 a/b/c 三路数值输入，支持 + - * / % ^、sin/cos/tan/abs/sqrt/exp/log/log10/min/max/pow、floor/ceil/round、PI/E 及 `a + sin(b)` 形式表达式并拒绝未知标识符/非有限结果；统计节点支持窗口平均、最小、最大、RMS、峰峰值与最新值，窗口样本数 1–600。
- **Monitor 实时曲线完整配置**：实时曲线节点支持窗口样本数（10–600）、Y 轴手动下限/上限、曲线/柱状图类型切换与曲线填充；节点预览按配置窗口和量程绘制，校验下限必须小于上限。
- **ELF 位域成员展开**：DWARF 结构体/联合体中的位域成员不再跳过，解析 `DW_AT_bit_size` / `DW_AT_bit_offset` / `DW_AT_data_bit_offset` 并生成独立可采样符号；解码按字节序截取位域并对有符号位域做符号扩展。
- **附加符号提供器与变量清单导入**：新增 `json-symbols` 符号提供器，支持 `.dsh-stm32/monitor-symbols.json` 与 `monitor-symbols.map`（GNU map 地址+符号名行）；Monitor 左侧「导入清单」支持 exe-config/JSON/CSV 变量名清单，匹配当前 ELF 可采样变量后写入变量组；ELF 配置节点可选择符号提供器。
- **CubeMonitor 专用可视化**：Monitor 新增「可视化」视图，包含 Radar 雷达图（3–8 个变量，按各自历史量程归一化）、3D 姿态控件（Roll/Pitch/Yaw 三变量旋转立方体与坐标轴）、Activity 信号活动面板（最近 40 个样本的跳变热力条、跳变次数与当前值）；选择按工程保存在本机。
- **通道页图形种类补齐**：波形画布新增条形图（按时间分桶，支持平均/最大/最小聚合与分桶数选择）、直方图（按幅值分箱，可调分箱数）与真实频域图（基-2 FFT、Hann/Hamming/Blackman/矩形窗、256–4096 点、线性/dB 幅度）；与波形共用通道隐藏、X/Y 轴小数位、网格、字号、线宽、截图和清空数据等设置。四种图形均可引用到对话：条形图与波形拖拽选区，直方图/频域一键引用当前可见窗口；芯片标签按图形种类显示，摘要带图形种类与当前参数，非波形引用附带同一时间窗的时域波形图。
- **探针接口自动识别**：烧录、调试会话、`stm32_debug_run`、寄存器读取和 Monitor 在启动 OpenOCD 前探测当前 USB 探针，自动把工程 `openocd.cfg` 的 `interface/...` 行覆盖为对应接口（ST-Link → `stlink-dap.cfg`，DAPLink/CMSIS-DAP → `cmsis-dap.cfg`，J-Link → `jlink.cfg` 并补 `transport select swd`），运行时配置写到工程 `.dsh-stm32/tmp/`，工程原 `openocd.cfg` 保持不变；换探针后无需手改配置。
- **多探针选择与工程级优先级**：状态页探针卡片新增「探针选择」，默认自动，也可按序列号选择指定探针；选择按工程保存到 `.dsh-stm32/probe-selection.json`，只对当前工程生效，该工程的烧录、调试会话、`stm32_debug_run`、寄存器读取、Monitor、RTT 等所有探针入口统一读取；OpenOCD 运行时配置写入 `adapter serial`，probe-rs 命令写入 `--probe VID:PID:Serial`。手动选择的探针不在线或缺少序列号时给出明确错误，不会静默切换到别的探针。
- **探针选择器界面统一**：状态页探针选择改为与 DSH 深色/浅色令牌一致的自绘下拉，不再使用 Windows 原生 `select` 的白色弹层和蓝色高亮；支持点击外部关闭、Escape 关闭、方向键/Enter 操作与选中勾选。
- **Monitor 非侵入变量监视（流程画布版）**：调试台左侧 `Monitor` 活动视图改为类似 LabVIEW / Simulink 的流程画布；从 ELF/DWARF 读取全局变量表，未暂停目标的情况下通过 OpenOCD Tcl 批量读 RAM。节点库提供变量读取、常量、数学运算、比较、逻辑运算、数值显示与实时曲线；支持拖动节点、端口连线、选中删除、节点属性面板、三种示例流程、暂停/继续/停止/清空、CSV 导出与流程 JSON 导入导出。流程按工程保存到浏览器本地存储，运行前执行变量、连线与循环依赖校验。
- **可扩展的监视层**：把符号提供器、内存后端、连接、解码与采样服务拆成独立契约；当前内置 `elf-dwarf` + `openocd-tcl`，后续芯片/调试器实现 `MonitorSymbolProvider` / `MonitorBackend` 并注册即可，页面无需改动。文档见 `docs/canvas.md`。
- **Monitor 配置节点**：流程画布新增探针配置（OpenOCD 配置、适配器速率、访问端口/AP、目标核名称）、ELF 配置（显式 ELF 路径与重新解析）、变量组（变量搜索/勾选、采样间隔、采集模式、触发方式、触发变量与阈值）；旧流程无变量组时保持按变量读取节点汇总的兼容行为。
- **Monitor 采集扩展**：支持上升沿/下降沿触发（等待触发期间不记录，命中后从触发样本开始）、snapshot 快照模式（OpenOCD 下短暂 halt/读取/resume）、多核访问端口/目标核选择，以及探针连接测试按钮；测试通过临时 OpenOCD 会话验证连接后立即释放。
- **ELF/DWARF 成员展开**：全局数组与结构体展开为可采样的标量成员（如 `g_rtt.acID[0]`、`g_arr[i].field`），容器本体保留但不可直接采样；位域成员同样展开为独立标量并带位偏移/位宽，按目标字节序解码。
- **流程画布视图操作**：空白处左键拖拽平移画布；空白处滚轮以鼠标指针为中心缩放（40%–250%），网格背景同步移动与缩放，状态栏显示当前缩放比例；节点、连线与属性面板上的鼠标操作不受影响。
- **批量读取优化**：OpenOCD 后端合并连续/重叠内存区域后发送 `mdb`，按原始变量切分返回字节；状态新增平均/最大读取耗时、采样间隔范围与抖动统计，界面状态栏展示。
- **触发增强**：支持高/低电平触发、单次/连续触发、触发保持时间、触发超时与预触发样本；等待触发时显示当前变量值，状态支持「触发超时」，实时曲线绘制触发点虚线标记。
- **探针稳定性**：读取失败自动关闭旧会话并重连 OpenOCD 探针；连续失败停止并给出探针/目标/Tcl/ELF/目标停止错误分类与建议；运行期间 ELF 大小或修改时间变化自动停止并提示刷新变量。
- **写变量**：变量检查器支持写入标量变量（bool/整数/浮点，含 u64/i64），按目标字节序编码；写入前确认，写入时短暂暂停目标并恢复，与采样串行化；拒绝 Flash/系统存储/非 RAM 地址，保留最近 100 次写入记录。
- **自动记录与历史回放**：Monitor 采样自动落盘为 JSONL（含文件头/样本/收尾），单文件 2 MB 切段、最多保留 10 个分段滚动清理；侧栏可浏览记录、游标拖动/播放回放，并导出 CSV（含 raw 字节列）或完整 JSON。
- **监视表与仪表盘**：Monitor 新增「监视表」（当前值/变化/地址/类型/原始字节）与「仪表盘」（数值卡片/开关/进度条，拖拽排序并按工程保存布局）视图，支持回放数据驱动。
- **撤销/重做与未保存保护**：流程编辑支持 Ctrl+Z/Ctrl+Y/Ctrl+Shift+Z/Ctrl+S、撤销/重做/保存按钮、最多 60 步历史与连续修改合并；未保存修改显示标记并在刷新/替换/导入/清空前提示保护。
- **画布操作增强**：Monitor 画布新增缩放/适应/100% 按钮、右上角小地图、Shift 框选多节点、复制粘贴（Ctrl+C/Ctrl+V）、拖动过程平滑跟随并松手后 16px 网格吸附、节点右/下/右下边缘缩放并保存宽高、变量列表限高滚动、自动整理布局与中键拖拽平移。
- **流程节点扩展**：新增线性映射、平滑滤波、上下限判断、取反、选择器、数学函数（sin/cos/abs/clamp）、流程内触发与文本日志显示节点，含配置校验与求值器状态处理。
- **流程持久化到工程**：Monitor 流程保存到工程 `.dsh-stm32/flow.json`（v2 文档 `{version,savedAt,flow}`），原子写入并保留 `.bak`，读取旧版 v1 顶层 nodes/edges 自动迁移并写回 v2；localStorage 保留为离线兜底，读取/保存失败在底部提示。
- **多核/多探针扩展**：探针配置可「列出目标核」并直接选择 OpenOCD target（显示 AP 编号与当前目标）；Monitor 增加控制会话互斥，首个开始采集的会话控制探针，其它会话只读查看并显示提示、禁用控制按钮。
- **Web API**：新增 `/monitor/symbols`、`/monitor/state`、`/monitor/start`、`/monitor/pause`、`/monitor/resume`、`/monitor/stop`、`/monitor/clear`、`/monitor/probe-test`；`/monitor/start` 增加 `mode`、`trigger`、`accessPort`、`targetName` 字段，`/monitor/symbols` 增加 `elfPath`。

### 修复

- **probe-rs 后端能力与测试**：新增 M12（probe-rs read 参数/输出解析）与 M13（后端注册与能力区分）单测；探针连接测试、目标核列表按所选后端分发。
- **移除 Monitor 画布「网格」开关与复制/粘贴按钮**：网格按钮只控制松开鼠标后是否把节点坐标吸附到 16px 网格，视觉差异很小；现移除工具栏的网格、复制、粘贴按钮（复制/粘贴仍保留 Ctrl+C/Ctrl+V 快捷键），节点拖动后固定自动吸附 16px 网格。
- **Monitor 画布滚轮缩放**：鼠标停在流程节点或连线上时滚轮缩放曾被事件过滤忽略；现仅跳过按钮、输入框等控件，节点、连线与画布空白处均可滚轮缩放。
- **通道页引用与 RTT 状态**：修复 probe-rs RTT 打开后左侧仍显示「RTT 未打开」且关闭按钮不可用的问题（启动响应 `started` 视为已打开）；条形图引用芯片不再误写「波形」，直方图/频域图也可直接引用到对话。

### 验证

- `npm run build`、`node test/run-units.mjs` 通过（TOTAL pass=1521 fail=0；新增 `dashboard-store-units.test.mjs` D1–D2、`client-debug-units.test.mjs` S448 仪表盘 v2、S449 缩略网格放置、S450 停留在画布连续插入、S451 确定后插入/可重新框选/确定在左取消在右与 S452 节点库拖拽进画布；全量首次运行时 `wave-buckets-units.test.mjs` S357 时序断言失败，单独重跑与随后全量重跑均通过）。`node scripts/pack-size.mjs` 通过（包体 3086.9 KB，上限 3906.3 KB）。
- `node scripts/pack-size.mjs` 通过：包体 3054.2 KB（上限 3906.3 KB），447 个文件。
- harness 重建后在浏览器验证 Monitor P4 新界面：监视表统计列、仪表盘控件类型切换（含仪表盘 Gauge 弧线）、多曲线视图、可视化视图（Radar / 3D 姿态 / Activity 卡片）、流程节点库公式/统计节点与公式属性面板均能渲染；mock 数据下可运行流程并显示仪表盘实时数值。后端位域/json-symbols 与 provider 参数通过单元测试验证；接入真实 DSH 需重启宿主加载新 `lib/`。
- 仪表盘 v2 经 mock harness 与插件浏览器桥接真实调试台验证：右键节点/节点库拖拽插入、框选放置、显示节点（实时曲线/监视表/多曲线/雷达图/3D 姿态/信号活动/日志显示/数值显示）嵌入、计算节点只读、卡片复制/锁定/移除、撤销/重做、网格布局与 v2 localStorage 持久化均正常；节点拖拽插入修复了事件挂到旧版 Legacy 组件的问题。后端 `dashboard.json` 持久化以单元测试与真实宿主重启后的接口为准。
- harness 内置 Monitor 桩验证：变量读取 → 实时曲线、阈值判断、变量/常量/数学运算/数值显示手工连线、运行/暂停、示例替换与刷新后流程持久化均通过。
- 通道页图形种类已通过插件浏览器桥接真实调试台 + RTT（ST-Link / STM32F103C8）实测：波形、条形图、直方图、频域切换正常，RTT 实时数据约 4 Hz 更新；四种图形引用到对话的芯片标签分别为波形/条形图/直方图/频域，提要带图形参数和统计表；probe-rs RTT 打开/关闭按钮状态正常。
- 真机（ST-Link + STM32F103C8T6）：探针连接测试成功（target `stm32f1x.cpu`）；ELF 变量表展开 858 个符号（852 个可采样），含 `g_rtt.acID[0]`；快照模式采样时 `g_work_loops`/`g_led_blink_count` 递增，触发模式在阈值穿越后命中并开始记录；`g_work_loops` 在读取时继续运行，快照读取后目标恢复运行。
- 文件操作与界面验证所用的临时脚本不入库；正式界面/后端改动已通过 harness 重建与包体护栏检查。
- 探针选择器已在插件浏览器桥接调试台实测：深色自绘下拉外观、选择指定探针、切回自动与 Escape 关闭均正常；探针选择按工程 `.dsh-stm32/probe-selection.json` 保存并通过单元测试验证工程隔离。

## 0.1.14 — 2026-12-16

### 新增

- **调试台文件栏管理（S418）**：新建文件/文件夹、重命名、删除到回收站（`~/.dsh-stm32/trash`，带未保存草稿提示）、在文件资源管理器中显示；支持右键菜单、顶部工具栏、行内输入与 Esc 取消；文件/文件夹/工程根行都有悬停高亮与键盘聚焦反馈。
- **工程文件夹选择器**：工程下拉增加「选择文件夹…」，使用 Windows 原生 `IFileDialog2` 文件夹对话框，按钮与标题为中文；取消不改工程，失败回退到内置目录选择弹窗。
- **浏览器桥接文档**：新增 `docs/browser-bridge.md` 与 `scripts/bridge-login.cjs`，说明普通浏览器通过 dev bridge 连接真实 DSH 后端、注入认证 Cookie、带真实会话 id 打开调试台及排查方式；`scripts/dev-bridge.cjs` 同时改写 Origin / Referer，避免 POST 被宿主判 403。

### 优化

- **调试体验**：调试台改为单一继续/暂停按钮；GDB/MI 开启异步模式并串行化命令队列，轮询 `stopState` 捕获等待窗口之后才命中的断点；停止后切换到对应文件行，并按「局部变量/调用栈/寄存器 → 全局量与已展开外设」的优先级刷新；暂停命令走真正的 `-exec-interrupt`；补充 `backendNote` 字段输出契约。
- **编译诊断**：CodeMirror lint 浮层适配调试台深色主题；clangd 诊断按 `compile_commands.json` 的源文件与头文件包含目录过滤，嵌套的旧 Keil 工程文件不再产生假报错，根工程诊断保持正常。
- **工程文件浏览**：文件树支持浏览子文件夹、在资源管理器中定位、选择工程目录；文件操作路径校验拒绝越界与隐藏目录。

### 修复

- 修复 `stm32_wave` / `stm32_wave_action` 仅导入未注册的问题；`apply` 现在真正注册两个波形工具，工具总数 38 → 40，并新增 `wave-tools-register-units`。
- 修复 GDB 批处理读取内存受 `inaccessible-by-default` 影响的问题；`normalizeHexAddress` 统一地址解析，移除了重复的 word-address 实现。

### 维护

- 清理无调用导出与重复实现：删除 `src/engine/datasheet/price.ts`、`src/engine/schematic/edit.ts` 及对应的旧路由/入口；抽出 `pin-name`、`user-paths`、`fd-io`、`hex-address`、`xml-entities`、`wave/bytes`、`wave/decoder` 等共享模块。
- 新增 `lsp-coverage-units`、`wave-tools-register-units`，补充文件树、文件夹选择器、右键菜单与调试停止状态的 client/web-api 用例。

### 验证

- `npm run typecheck`、`npm run build` 通过；harness 重建成功。
- `node test/run-units.mjs`：1449 pass / 0 fail（连续复跑通过）。
- `node scripts/pack-size.mjs` 包体护栏通过。
- 实机（ST-Link + STM32F103C8T6，`program/openocd.cfg` 使用 `interface/stlink-dap.cfg`）：编译 0 error，烧录并校验 3.3 s，调试快照停在 `main`，调试会话/断点/单步/变量/监视/寄存器读取（`GPIOC.IDR`、`RCC.CFGR`）通过。

### 已知限制

- 调试台 RTT 工具要求 `[4B 长度][1B 级别][8B 时间戳][UTF-8]` 帧格式；demo 固件 `rtt_write()` 目前输出纯文本，RTT dump 会报帧长度错误。该问题与 ST-Link 无关，需同步修改固件 RTT 输出。
- 工程自带 `openocd.cfg` 时按文件里的 interface 为准；切换 DAPLink / ST-Link 后需同步修改该文件，或删除它让插件按实插探针自动选择。
- 桌面版宿主需完全退出再启动才会加载新插件与客户端 bundle；只刷新页面不够。

## 0.1.13 — 2026-12-14

### 兼容

- **官方固件包按需取（L2，新）**：从 ST 官方 zip 里按 HTTP Range 只取需要的目录（HAL 驱动 Inc/Src、CMSIS 器件 Include/Source、CMSIS 内核头、package.xml），不下载整包、不经过 CubeMX 安装器（不需要点许可）。实测 F1 1.8.7（54 MB 包）只下约 16 MB 解压内容、`installFirmware` 9.6 s 装好；H7 1.11.0（1063 MB / 68,267 条）打开索引 4.2 s，单条目按需取正常。失败自动回退官网整包 → GitHub 拼装。
- 适配 DSH 0.3.0（实测 0.3.0-rc.1）：38 个工具、`stm32-workflow` 技能、Web 路由、4 个事件、6 个服务、客户端槽位全部可用；0.3.0 的破坏性变更（React 19 客户端运行时、ToolCallParent、exec-host 改名、sessionPanelActivities、tool-registry-roots）都没有命中本插件，无需改代码。
- 新增 `engines.dsh`：`>=0.2.3 <0.4.0-0 || >=0.3.0-rc.1 <0.4.0`。前半段覆盖 0.2.3+ 的稳定版，后半段单独放行 0.3.0 的预发布版（semver 里预发布版必须由同号比较器放行，`^0.3.0-rc.1` 单写会拒掉 0.2.x）。

### 修复

- `stm32_serial action=list` 只要识别到串口就整条工具失败：端口对象带 `pnpId` 与 `settings`，但工具声明的 `PORT_SCHEMA` 没写这两项，宿主按 `additionalProperties: false` 判成无效输出。两项已补进 schema 与 `required`；`settings` 的子字段不设 required（无记忆时只有 9 个线参数键，默认值另由引擎补）。
- 设置节（设置 → DSH-STM32 设置）的输入框、按钮、卡片没有边框和底色：`styles.input` 等用 `var(--d32-line)`，而 `--d32-*` 只在 `.d32-page` 作用域里定义，设置节的根节点偏偏没有这个 class。根节点现在带 `className: "d32-page"`。

### 验证

- 实机（DAPLink CMSIS-DAP + STM32F103C8T6，串口走 COM5/CH340）：烧录（probe-rs 8.7 s，写入=是 校验=是）、调试快照（停在 `main` main.c:529）、寄存器回读（`GPIOC.ODR=0x2000`、`RCC.CFGR=0x001d040a` → 72 MHz，Tcl 直读 77 ms）、串口收发（发 `M` 收 164 行）、RTT（控制块 `0x20000de0`，26 条记录，固件侧丢帧 0）。
- HAL 全链路：`stm32_project_create`（STM32F303CBT6 + STM32Cube_FW_F3_V1.11.6）→ `stm32_generate`（CubeMX 70.5 s，6 个文件落位，cmake 源清单自动更新）→ `stm32_build`（1.7 s，0 错误 0 警告）。
- `.ioc` 事务：`stm32_ioc_plan` → `stm32_ioc_apply`（12 键变更、写入前后 SHA-256、自动备份、给出回滚命令）。
- `stm32_part_search`（C8734，58 条匹配）、`stm32_ds_fetch`（C8734 手册 2029 KB）、`stm32_project_export`（927 文件 / 68.8 MB，`build/` 未进包）。
- 面板四个页签 + 设置节在真实渲染对照装置（`client-src/harness`，已加设置节挂载点）里全部通过。
- `npm run typecheck` 干净。

### 已知限制

- `stm32_firmware_install` 装 F1 包现在只差许可协议：pins 已重钉（见下），FW.F1.1.8.7 的许可还要在 CubeMX 里点一次 I Agree（Help → Manage embedded software packages → STM32Cube_FW_F1 → Install）。
- 单元测试需在 DSH 外跑：沙箱禁子进程管道，`node test/run-units.mjs` 全部套件拿不到退出码。
- 桌面宿主加载新插件与客户端 bundle 仍要完全退出再启动，只刷新页面不够。

### 维护

- 固件包的 `ref` 从 `master`/`main` **冻成提交 SHA**（54 个仓库，`FIRMWARE_FAMILIES` 的 `ref`/`coreRef` 全部改为 40 位 SHA）：`archiveUrls` 与 `pin-firmware.mjs` 同步去掉 `refs/heads/` 前缀（codeload 的 `tar.gz/<ref>` 同时接受分支、tag 与 SHA）。分支会移动、SHA 不会，固件包的哈希从此不会因上游提交而失效。
- 重跑 `scripts/firmware/pin-firmware.mjs` 重钉：36 个归档 + 91 个内核头全部实测；漂移的 10 个 `master`/`main` 归档（`stm32f1xx/4xx/7xx-hal-driver`、`cmsis-device-c0/f4/f7`、`cmsis_device_h7/wb/wba/u3`）已更新。
- 注意：同一个 commit 的分支包与 SHA 包**字节不同**（实测 `cmsis-device-f1`：`refs/heads/master` 1,086,613 B / `491ff97b…`，`tar.gz/<sha>` 1,086,657 B / `a48369b6…`，顶层目录名从 `<repo>-master` 变成 `<repo>-<sha>`），所以钉 SHA 必须**重新钉一遍**，不能沿用分支包的哈希；解包靠 `stripComponents: 1`，顶层目录名变了也不影响。
- 单元测试与 `tsc` 在放开权限后本地跑通：`node test/run-units.mjs` **1427 pass / 0 fail**（41 个套件，含新增 `zip-http-units` 5 项），`npm run typecheck` 干净，`lib/` 已重建。

## 0.1.12 — 2026-12-11

### 新增

- `stm32_dfp`：按型号下载并缓存 CMSIS Device Family Pack（SVD、启动文件、Flash 算法、调试配置），供调试台、SVD 与烧录复用；DFP 不打进 npm 包。
- 烧录后端 `probe-rs`：`stm32_flash` 的 `backend=auto` 在检测到 CMSIS-DAP / DAPLink 时优先用 probe-rs，预检失败按既有规则回退 OpenOCD；也可显式指定 `backend=probe-rs`。
- 调试台通道扩展：BLE 扫描 / 连接与 Wi-Fi 打开 / 关闭 / 状态路由，波形来源与串口 / RTT 共用同一套采样、统计与导出。
- 寄存器版工程也能识别 MCU：没有 `.ioc` 时从 `dsh-stm32.conf` 的 `mcu=` 取型号，probe-rs 预检、SVD 符号名与断点预算不再退化成“只能读地址”。

### 修复

- 波形首次打开全空、切出再切入才恢复：重连不再清空本地帧；meta 报 0 通道不再覆盖已确认通道；x 轴遇到 0 / 1970 脏首帧时忽略，避免所有点挤到最右。
- 波形引用区间按当前可见窗口换算，不再拿整段历史量程乘选区占比（框几秒却引用几十秒）。
- 引用波形的统计与 PNG 显式按 `source` 取对应来源桶，多个来源同时开流时不会取错桶。
- 换来源 / 协议时清掉旧框选；点一下不拖动不再复活上一次选区。
- 波形引用按钮不再被 uPlot 盖层吞掉指针；帧队列原地追加，extent 随帧更新。
- 波形区间统计与出图在单次请求内锁定同一来源，避免快照与统计分别取到不同桶；重建 `lib` 后 wave-buckets 1/1、全量 1422 pass（S423）。

### 验证

- `npm run build` 通过。
- `node test/run-units.mjs`：1422 pass / 0 fail（连续两次）。
- `npm run test:pack` / `npm run test:size` 通过；包体 2,861.7 KB（护栏 3,906.3 KB）。
- 新建 `release-smoke-0112`（STM32F103C8T6，寄存器版）跑通 create → build → flash → debug → 寄存器回读；LED 计数从 152 → 154。

### 已知限制

- 寄存器版工程没有 `.ioc`、且 `dsh-stm32.conf` 也没有 `mcu=` 时，probe-rs / SVD 仍会退回 OpenOCD / 裸地址。
- SVD 只覆盖 F1 六条线；其他族仍可用地址读取。
- 桌面宿主需完全退出再启动才能加载新插件与客户端 bundle；只刷新页面不够。
