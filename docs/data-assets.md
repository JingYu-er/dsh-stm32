# 官方上游派生的数据资产与仓库保存的 .ioc 模板

插件不依赖自建资产仓，也不维护芯片事实或 SVD 快照。首次真正用到某族时，设备事实与
F1 SVD 从官方/上游现场生成并写入本机缓存。**非 F1 HAL 的 `.ioc` 族模板仍保存在
仓库 `assets/ioc/family/` 并随 npm 包发布**，直接于创建工程时使用，不再现场调用 CubeMX 生成模板。

运行期派生入口是 `src/engine/data-assets.ts`，纯派生逻辑在
`src/engine/derive-device-facts.ts`。`assets/ioc` 的读取入口是 `src/engine/scaffold.ts`
的 `assetsFamilyIocText`。旧 CMSIS 设备头 / 启动文件 / 内核头仍由 `stm32_cache` 与
`register-template` 管理。两类缓存共用根目录，索引条目不同：运行期派生数据是
`upstream:<逻辑路径>`，CMSIS 模板是 `cmsis:<族>:<line><档>`。

## 发布与运行时读取的内容

| 位置 | 内容 | 来源 | 何时读取 |
| --- | --- | --- | --- |
| `assets/ioc/family/<族>.ioc` | 20 个非 F1 HAL 族的已验证基础 `.ioc` 模板 | 本仓库保存的历史真实 CubeMX 生成模板，小体积源码资产 | 创建非 F1 HAL 工程时直接读取；fs 读取，无网络、无缓存写入 |
| `assets/ioc/minimal/<器件>.ioc` | F1 的 14 个参考模板 | 本仓库保存 | 参考/测试用途，核心运行路径不必读取 |
| `assets/templates/family/*.ioc` | 模板的仓库原始输入（21 个，含 WB 等） | 本仓库保存 | 仅开发查看；不在 npm 包内 |
| `assets/device/**`、`assets/manifest.json`、`assets/device/f1/svd/**` | 不发布、不读取 | 旧快照已移到 `test/fixtures/upstream-derived` | 仅离线测试兼容/旧值比对，运行时忽略 |
| `upstream/device/<族>/chips.json` | CPN、启动文件、设备宏、设备头、Flash / RAM、引脚数、封装与跳过项 | 运行时从 ST 官方上游派生 | 首次实际使用该族 |
| `upstream/device/f1/svd/<line>.json` | F1 各产品线外设 → 寄存器 → 位域精简表 | 运行时从上游原始 ST SVD 解析 | `stm32_regs_read`、`stm32_ioc_plan` 处理 F1；Web API `GET /svd/tree` |

运行时没有全量事实预取，也没有静态 `chips.json` 或 SVD 精简表。CMSIS 原始 XML、头文件、
启动文件与链接脚本仍由另一条缓存通道按型号取，不属于派生表。F1 HAL 的专用基础模板仍在
`templates/scaffold/demo.ioc`；非 F1 直接使用仓库 `assets/ioc/family`。

## 上游事实与 SVD 的派生规则

- **芯片型号与容量档**从 ST 官方 MCU XML 的 `RefName`、`Package`、`Flash`、`Ram` 展开；
  启动文件、设备头与设备宏必须同时存在于官方 CMSIS 仓的清单，否则记入 `skipped`，不猜。
  F1 的 RAM 以官方链接脚本的 `MEMORY` 为准（低容量 x6 档沿用 XML 的 `<Ram>`），Flash 以 XML 档位为准。
  H7/U5 等按官方链接脚本的已知映射同样只做解析，不把最大值套给所有容量档。
- **运行时严格解析**：芯片事实写 `chips.json`（schema 2，带 `generatedBy`、来源仓库/ref/commit、
  原始文件与跳过原因）；SVD 写紧凑的 53 外设级表，保留上游源名、文件与仓库。写盘后由真实 loader
  / parser 复核；解析不出就直接失败，不编造事实。
- **`.ioc`** 是仓库内可审查、可更新的模板，不再由运行时临时生成；缺模板时直接报插件缺件，
  不拿 F1 模板改型号，也不回退网络下载。

## 上游来源与获取顺序

- 事实：<https://github.com/STMicroelectronics/STM32_open_pin_data>（ST 官方，BSD-3-Clause）
  与 `https://github.com/STMicroelectronics/cmsis-device-<族>`（ST 官方，Apache-2.0；保留各目录 NOTICE）。
  从 `master` 的 GitHub tree API 读取当前 commit/文件清单，再经 jsDelivr / Fastly / GitHub raw
  取原始 XML 与清单；F1 的官方 linker 文件同样从 CMSIS 仓取。
- SVD：<https://github.com/cmsis-svd/cmsis-svd-data> 的 ST 原始 SVD。这是上游 CMSIS-SVD
  社区数据仓（不是 ST 官网）；本机 Keil DFP 缓存若已存在仍可按旧优先级作为可选来源。
- 下载失败时记录每条候选原因并对 403/429/临时网络错误退避重试；并发限制为两路。
  上游没有固定到我们维护的不可变标签：使用官方当前 `master`，缓存与索引记录实际取得的
  tree sha / 各文件 URL 和 sha256 供复核。上游变化后最多 24 小时刷新到新数据。

## 校验、缓存与离线

- 运行期缓存位置 `<DSH_STM32_CACHE>/upstream`，默认根 `%LOCALAPPDATA%\dsh-stm32\cache`。
  `.ioc` 模板不在这个缓存里，它是仓库/包内源码，不需要也不接受 `stm32_assets prune` 管理。
- 生成完成后先写缓存临时文件，再登记 `CacheEntry(kind:"data")`：包含逻辑路径、字节数、
  真实 sha256、源 URL、生成时间、来源与许可说明。`fresh` 有效期为 24 小时。
- 每次使用读取缓存文件、最后修改时间、字节数与 sha256；损坏则重建，命中且新鲜时不联网。
  `DSH_STM32_REFRESH=1` 或请求 `refresh:true` 强制刷新；刷新失败但旧缓存有效时继续用旧缓存，
  返回信息说明是回退，不把它伪装成新生成。文件成功落盘后由 loader / parser 实装验证。
- `DSH_STM32_OFFLINE=1` 或 `download:false` 时不联网：仅可复用已经存在且校验通过的事实/SVD；
  无缓存明确失败（`offline` / `missing` 等）。仓库保存的 `.ioc` 模板离线照常可用。
- `DSH_STM32_ASSETS` 只保留给离线测试显式指定历史夹具；生产默认值为空，运行时忽略仓库里的任何快照。

## 触发、查看与清理

- `withToolEvents` 在执行工具前调用 `prefetchDataAssetsForTool`：从型号/族与工程 `.ioc`
  找所需族，只补当前族事实；只有 `stm32_regs_read` / `stm32_ioc_plan` 才补 F1 SVD；
  不预取 `.ioc` 模板。直接调用引擎/HTTP 的显式路径同样预取，同步 loader 本身只读缓存。
- `stm32_assets action=list`：列出已生成的事实/SVD、状态（valid / broken）、来源、
  生成时间、是否新鲜；空缓存是尚未使用，不是缺安装，也不列仓库 `.ioc` 模板。
- `stm32_assets action=verify`（`refresh` 为兼容别名）：校验已生成文件；`prune` 清空
  `cache/upstream` 与对应索引。`stm32_cache list/verify/purge` 同样能显示与清理这些条目。
- `stm32_cache action=fetch mcu=...` 可显式提前生成该族事实（仍会为该芯片准备 CMSIS 模板）。

## 测试、发布与历史夹具

- `test/data-assets-units.test.mjs`：离线假 fetch 覆盖官方模型派生、F1 XML+官方 linker、
  缓存命中零请求、坏缓存重建、刷新失败回退、离线零请求、SVD 上游 XML 严格解析、
  按工具预取，以及 `.ioc` 模板直接从仓库读取且不进入运行期缓存。
- `test/assets-units.test.mjs`：历史资产引擎兼容测试与 `stm32_assets` 工具契约；
  历史完整快照仅在 `test/fixtures/upstream-derived`，由 `run-units.mjs` 显式指给旧测试，
  不是运行时资产。默认生产路径不读取它。
- 真实验收（开发时手动）：真实网络生成 F4/F1 事实与 F1 SVD；用新事实真实建 F1 寄存器工程
  与 F4 HAL 骨架（读取仓库 `assets/ioc/family/F4.ioc`）。不把这些缓慢网络测试放进离线套件。
- `scripts/pack-smoke.mjs` 从 npm tarball 解包：包内必须有 `assets/ioc/family/*.ioc` 与运行时
  `scripts/assets/svd-f1.mjs`，但不得有 `assets/device`、`assets/templates`、`assets/manifest.json`
  或现场生成器；用解包代码对官方假上游派生 F1 事实并建一次寄存器工程。
  `scripts/pack-size.mjs` 只允许 `assets/ioc/**`，拒绝其他 `assets/**` 进入 tarball。
- `scripts/assets/build-assets.mjs`、`family-assets.mjs` 是历史上的离线生成器/研究脚本，
  不参与运行时与发布构建；`.ioc` 模板原样随仓库保存，不要求反复生成或更新。

## 许可与第三方归属

仓库 `assets/ioc` 中保存的 CubeMX 生成 `.ioc` 模板随 npm 包发布；代码模板
`templates/register/`、`templates/scaffold/` 亦随包。CubeMX 生成的 `Core/Src/syscalls.c`、
`sysmem.c` 保留各自头部的许可声明。运行期向官方上游取到的 XML、CMSIS 头/启动文件/链接脚本
和 SVD 原始文件不进入 npm 包，落在用户本机缓存；来源 URL、sha256、许可与生成器版本写入
缓存索引和 NOTICE 对应说明。完整归属见仓库根 `NOTICE`。
