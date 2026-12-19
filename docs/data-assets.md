# 按需下载的 STM32 数据资产

插件包内只放一份很小的 `assets/manifest.json` 目录。设备事实、寄存器精简表与 `.ioc`
模板在**首次真正用到时**按文件下载到缓存，校验 sha256 后复用；没有全量预取，也不会把
数据塞回源码常量表。

宿主通过 `src/engine/data-assets.ts` 管理这件事，旧 CMSIS 设备头 / 启动文件 / 内核头仍由
`stm32_cache` 与 `register-template` 管理，两者共用缓存根，但索引条目不同：
数据资产是 `assets:<版本>`，CMSIS 模板是 `cmsis:<族>:<line><档>`。

## 取到哪些东西

| 逻辑路径 | 内容 | 数量 | 首次触发 |
| --- | --- | --- | --- |
| `device/<族>/chips.json` | CPN、启动文件名、设备宏、Flash / RAM、引脚数等 | 21 族 | 工具参数或工程 `.ioc` 里的型号所属族，或显式 `stm32_cache action=fetch` |
| `device/f1/svd/<line>.json` | F1 各产品线外设 → 寄存器 → 位域精简表 | 6 | `stm32_regs_read`、`stm32_ioc_plan` 处理 F1；Web API `GET /svd/tree` |
| `ioc/family/<FAM>.ioc` | 非 F1 的 CubeMX 认证基础 `.ioc` 模板 | 20 | HAL 建工程给非 F1 型号/族 |
| `ioc/minimal/<器件>.ioc` | F1 各容量档的参考 `.ioc` | 14 | 当前核心运行路径不读这组文件；写入公开资产仓供显式取用与参考 |

共 61 个清单文件。`profile=core` 与旧的 `full` 同义，均覆盖 `device/**`、`ioc/**`。
上游 SVD 压缩后的精简事实也在资产仓，但原始 SVD XML、厂商头/源码不在包或资产仓里。

`templates/family/` 是仓库 `scripts/assets/` 生成 `ioc/family/` 的输入，不是运行时资产；
它不随 npm 包发布，也不在 manifest 里。仓库的 `assets/device/`、`assets/ioc/` 同样只留作
生成结果、开发夹具和发布到资产仓的来源；`package.json files` 只点名 `assets/manifest.json`。

## 触发与预取

- 所有 `stm32_*` 工具由 `withToolEvents` 统一包一层。执行原工具前，`prefetchDataAssetsForTool`
  从参数中的型号/族与 `projectDir` 的 `.ioc` 找需要的事实，先补当前族的 `chips.json`；
  不预取整包。显式夹具根 `DSH_STM32_ASSETS` 非空时完全跳过预取。
- 指令解析 / 寄存器读取等需要 SVD 的路径在调用同步 loader 前预取对应 F1 line。
  SVD 是可选增强：没网或没缓存时寄存器回退到纯地址，ioc 规划仍可继续。
- `ensureCmsisTemplate`、寄存器工具、Web API SVD 路由与 HAL 建工程有显式预取，直接调用
  引擎/HTTP 也覆盖；同步 loader 本身只读缓存，绝不发网络请求。
- 实测不到型号所需资产或断网时，返回 `ok:false` 与下载失败原因；不编造芯片型号、启动文件
  名或模板内容。

## 来源、校验与缓存

- 远端公开仓：<https://github.com/JingYu-er/dsh-stm32-assets>，托管分支 `lazy-v1`、不可变标签
  `assets-2026.12.19-1`。URL **固定到完整 commit**（`DATA_ASSET_REF`），别名分支只作发布点，
  不直接进 URL。
- 每个文件按顺序尝试 fastly.jsDelivr → jsDelivr → GitHub raw → ghproxy；首选成功即停止。
  所有候选失败会带每条原因；sha256 不符、像 HTML 或过短的响应当场丢弃，不留半成品。
- 缓存位置：`<DSH_STM32_CACHE>/assets/<manifest.version>/<逻辑路径>`；默认缓存根
  `%LOCALAPPDATA%\dsh-stm32\cache`（可用 `DSH_STM32_CACHE` 覆盖）。数据资产版本是
  `2026.12.19-1`，上游版本变化时改 `assets/VERSION`、`assets/manifest.json` 与
  `DATA_ASSET_REF`，旧版本目录可由工具清理。
- 命中前检查文件存在、字节数与 sha256 都一致；同样长度被替换的缓存也会被发现并重下。
  下载后再次复核才登记 `CacheEntry(kind:"data")`。索引里只列当前真正下载过的文件。
- `DSH_STM32_OFFLINE=1` 或 `download:false` 时只读缓存；未缓存就返回明确原因，不联网。
- `DSH_STM32_ASSETS`（开发/测试）非空时沿用旧的 flat/历史布局读取夹具，不触发按需网络。

## 查看、清理与测试

- `stm32_assets action=list`：看 61 项目录及 `ok`（在缓存且校验通过）、`not-cached`
  （尚未用到）、`broken`（缓存被改坏，下次用到会重下）。
- `stm32_assets action=verify`（`refresh` 为兼容别名）：校验已下载内容；未下载不等于损坏。
  `prune` 清旧版目录。`stm32_cache list/verify/purge` 也显示与清理数据资产条目。
- `stm32_cache action=fetch mcu=STM32F407VGT6` 可显式先取该族事实（仍会为该芯片准备 CMSIS
  模板）；日常直接调用需要的工具即可自动触发。
- 离线单测 `test/data-assets-units.test.mjs` 覆盖：目录与默认不回退仓库夹具、只下载一份、
  sha256 错/短响应/离线、缓存命中零请求、坏缓存重下、族解析、按工具预取、HAL 模板与
  `withToolEvents` 执行顺序。`test/run-units.mjs` 只给这些历史夹具套件设置显式
  `DSH_STM32_ASSETS=<仓库>/assets`；按需套件显式清空它进入生产默认。
- `scripts/pack-smoke.mjs` 从 npm tarball 解包、确认只带 manifest、用解包代码下载 F1 事实
  并真实建一次寄存器工程；`scripts/pack-size.mjs` 禁止包内出现 manifest 以外的 `assets/**`。

## 生成物与 manifest

生成文件由 `scripts/assets/` 产出，不手改；写模式与 `--check` 仍会检测旧原始资源残留。

```bash
node scripts/assets/build-assets.mjs --check
node scripts/assets/build-assets.mjs
node scripts/assets/build-assets.mjs --families C0,F4
node scripts/assets/build-assets.mjs --svd path/to/STM32F103.svd --svd-dir path/to/svd-dir
```

总入口、族生成器与 SVD 压缩器分别见 `scripts/assets/build-assets.mjs`、
`family-assets.mjs`、`svd-f1.mjs`。事实只来自本机 CubeMX db、固件包与 ST SVD，缺输入宁可
构建失败也不手写。清单是 v2（版本、profiles、逐文件 bytes/sha256/source）；运行时读它生成
远端地址和校验值。

## 许可与来源

代码模板 `templates/register/`、`templates/scaffold/` 随 npm 包发布；其中 STM32CubeMX 生成的
`Core/Src/syscalls.c`、`sysmem.c` 保留各自头部的许可声明。按需下载的派生设备事实、精简 SVD
事实与 `.ioc` 模板来自本项目的生成流程，随数据仓库公开分发；原始 ST SVD、CMSIS 头/启动文件
不在 npm 包内，原始 CMSIS 文件由寄存器路线另一条缓存通道下载并写上游声明。完整归属见仓库根
`NOTICE`。
