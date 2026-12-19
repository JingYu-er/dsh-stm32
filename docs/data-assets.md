# 运行期从官方上游派生的数据资产

插件包不发布芯片事实、SVD 精简表或 `.ioc` 模板快照，也不读取任何自建资产仓。
首次真正用到某族时才现场派生，写入本机缓存并记录来源；宿主不负责维护或发布这些数据。

实现入口是 `src/engine/data-assets.ts`（上游下载、派生、缓存）与
`src/engine/ioc-template.ts`（调用本机 CubeMX 生成 HAL 基础模板）。旧 CMSIS 设备头 /
启动文件 / 内核头仍由 `stm32_cache` 与 `register-template` 管理。两类缓存共用根目录，
索引条目不同：运行期派生数据是 `upstream:<逻辑路径>`，CMSIS 模板是 `cmsis:<族>:<line><档>`。

## 取到哪些东西

| 逻辑路径 | 内容 | 真实来源 | 首次触发 |
| --- | --- | --- | --- |
| `upstream/device/<族>/chips.json` | CPN、启动文件、设备宏、设备头、Flash / RAM、引脚数、封装与跳过项 | ST 官方开放引脚数据 `STMicroelectronics/STM32_open_pin_data` 的 `mcu/*.xml` + ST 官方 `STMicroelectronics/cmsis-device-<族>` 的官方文件清单；F1 的逐档 RAM 另从官方 `STM32F1xx_*_FLASH.ld` 读取 | 工具参数或工程 `.ioc` 的型号所属族；`stm32_cache action=fetch` |
| `upstream/device/f1/svd/<line>.json` | F1 各产品线外设 → 寄存器 → 位域精简表 | `cmsis-svd/cmsis-svd-data` 仓库里的 ST 原始 `data/STMicro/STM32F103xx.svd` 等；由随包 `scripts/assets/svd-f1.mjs` 现场解析、精简 | `stm32_regs_read`、`stm32_ioc_plan` 处理 F1；Web API `GET /svd/tree` |
| `upstream/ioc/family/<族>.ioc` | 非 F1 的最小 HAL `.ioc` 基础配置 | **本机已安装的官方 STM32CubeMX 命令行**：从 db 取该族一颗代表芯片的封装/名称，用 SWD 引脚生成并 `config save` | HAL 建工程给非 F1 型号/族 |

没有任何全量预取；没有静态 `device/<族>/chips.json`、`ioc/family/*.ioc` 或 SHA 目录。
CMSIS 原始 XML、头文件、启动文件与链接脚本仍由另一条缓存通道按型号取，不属于派生表。
F1 HAL 的基础模板仍是随插件的 `templates/scaffold/demo.ioc`，不调用 CubeMX 生成。

## 派生规则

- **芯片型号与容量档**从 ST 官方 MCU XML 的 `RefName`、`Package`、`Flash`、`Ram` 展开；
  启动文件、设备头与设备宏必须同时存在于官方 CMSIS 仓的清单，否则记入 `skipped`，不猜。
  F1 的 RAM 以官方链接脚本的 `MEMORY` 为准（低容量 x6 档沿用 XML 的 `<Ram>`），Flash 以 XML 档位为准。
  H7/U5 等按官方链接脚本的已知映射同样只做解析，不把最大值套给所有容量档。
- **运行时严格解析**：芯片事实写 `chips.json`（schema 2，带 `generatedBy`、来源仓库/ref/commit、
  原始文件与跳过原因）；SVD 写紧凑的 53 外设级表，保留上游源名、文件与仓库。写盘后由真实 loader
  / parser 复核；解析不出就直接失败，不编造事实。
- **`.ioc`**：把 Mcu.CPN/Family/Name/Package/UserName、SWD 的 PA13/PA14 信号按本机 db 写入最小 SWS，
  交给本机 CubeMX 的 `config load` / `config save`。输出中的 `ProjectName` 与文件名规范为
  `__PROJECT_NAME__`，建指定工程时由现有 renderer 替换。CubeMX 缺失/启动失败时报明确原因，
  不内置静态模板来兜底。

## 官方上游与获取顺序

- 事实：<https://github.com/STMicroelectronics/STM32_open_pin_data>（ST 官方，BSD-3-Clause）
  与 `https://github.com/STMicroelectronics/cmsis-device-<族>`（ST 官方，Apache-2.0；保留各目录 NOTICE）。
  从 `master` 的 GitHub tree API 读取当前 commit/文件清单，再经 jsDelivr / Fastly / GitHub raw
  取原始 XML 与清单；F1 的官方 linker 文件同样从 CMSIS 仓取。
- SVD：<https://github.com/cmsis-svd/cmsis-svd-data> 的 ST 原始 SVD。这是上游 CMSIS-SVD
  社区数据仓（不是 ST 官网）；本机 Keil DFP 缓存若已存在仍可按旧优先级作为可选来源。
- HAL `.ioc`：`cube-mx://<代表型号>/config-load-save`（本机官方 CubeMX，属于本地生成，
  `DSH_STM32_OFFLINE=1` 不会阻止这一步）。
- 下载失败时记录每条候选原因并对 403/429/临时网络错误退避重试；并发限制为每族两颗/两路。
  上游没有固定到我们维护的不可变标签：使用官方当前 `master`，缓存与索引记录实际取得的
  tree sha / 各文件 URL 和 sha256 供复核。上游变化后最多 24 小时刷新到新数据。

## 校验、缓存与离线

- 缓存位置 `<DSH_STM32_CACHE>/upstream`，默认根 `%LOCALAPPDATA%\dsh-stm32\cache`。
- 生成完成后先写缓存临时文件，再登记 `CacheEntry(kind:"data")`：包含逻辑路径、字节数、
  真实 sha256、每个源 URL、生成时间、来源与许可说明。`state.fresh` 为 24 小时有效。
- 每次使用读取缓存文件、最后修改时间、字节数与 sha256；损坏则重建，命中且新鲜时不联网。
  `DSH_STM32_REFRESH=1` 或请求 `refresh:true` 强制刷新；刷新失败但旧缓存有效时继续用旧缓存，
  返回信息说明是回退，不把它伪装成新生成。文件成功落盘后由 loader / parser 实装验证。
- `DSH_STM32_OFFLINE=1` 或 `download:false` 时不联网：仅可复用已经存在且校验通过的 SVD/事实；
  无缓存明确失败（`offline` / `missing` 等）。`DSH_STM32_OFFLINE` 不禁止本机 CubeMX 生成 `.ioc`。
- `DSH_STM32_ASSETS` 只保留给离线测试显式指定历史夹具；生产默认值为空，忽略仓库里的任何快照。

## 触发、查看与清理

- `withToolEvents` 在执行工具前调用 `prefetchDataAssetsForTool`：从型号/族与工程 `.ioc`
  找所需族，只补当前族事实；只有 `stm32_regs_read` / `stm32_ioc_plan` 才补 F1 SVD；
  不再为了预取而访问 `.ioc` 模板。直接调用引擎/HTTP 的显式路径同样预取，同步 loader 本身只读缓存。
- `stm32_assets action=list`：列出已生成的族/SVD/模板记录及状态（valid / broken）、来源、
  生成时间、是否新鲜；空缓存是尚未使用，不是缺安装。
- `stm32_assets action=verify`（`refresh` 为兼容别名）：校验已生成文件；`prune` 清空
  `cache/upstream` 与对应索引。`stm32_cache list/verify/purge` 同样能显示与清理这些条目。
- `stm32_cache action=fetch mcu=...` 可显式提前生成该族事实（仍会为该芯片准备 CMSIS 模板）。

## 测试、发布与历史夹具

- `test/data-assets-units.test.mjs`：离线假 fetch 覆盖官方模型派生、F1 XML+官方 linker、
  缓存命中零请求、坏缓存重建、刷新失败回退、离线零请求、SVD 上游 XML 严格解析、
  按工具预取、CubeMX 模板缓存/prune、输出不访问自建仓。
- `test/assets-units.test.mjs`：历史资产引擎兼容测试与 `stm32_assets` 工具契约；
  历史比对快照仅在 `test/fixtures/upstream-derived`，由 `run-units.mjs` 显式指给旧测试，
  不是运行时资产。默认生产路径不读取它。
- 真实验收（开发时手动）：真实网络生成 F4/F1 事实与 F1 SVD；本机 CubeMX 生成 F4 `.ioc`；
  用新事实真实建 F1 寄存器工程与 F4 HAL 骨架。不把这些缓慢网络测试放进离线套件。
- `scripts/pack-smoke.mjs` 从 npm tarball 解包：包内必须没有 `assets/`，必须包含运行时
  `scripts/assets/svd-f1.mjs`；用解包代码对官方假上游派生 F1 事实并建一次寄存器工程。
  `scripts/pack-size.mjs` 拒绝任何 `assets/**` 进入 tarball。
- `scripts/assets/build-assets.mjs`、`family-assets.mjs` 只是历史上的离线生成器/研究脚本，
  不参与运行时、发布与构建；旧的 `assets/` 输出已移到测试夹具，不再维护更新。

## 许可与第三方归属

代码模板 `templates/register/`、`templates/scaffold/` 随 npm 包发布；CubeMX 生成的
`Core/Src/syscalls.c`、`sysmem.c` 保留各自头部的许可声明。运行期向官方上游取到的 XML、
CMSIS 头/启动文件/链接脚本和 SVD 原始文件不进入 npm 包，落在用户本机缓存；来源 URL、
sha256、许可与生成器版本写入缓存索引和 NOTICE 对应说明。事实与 `.ioc` 的派生逻辑属于
本项目代码，不复制厂商源码；完整归属见仓库根 `NOTICE`。
