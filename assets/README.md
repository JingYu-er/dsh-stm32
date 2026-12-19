# STM32 内置事实资源（assets/）

随 npm 包发布的只有**派生的设备事实与 `.ioc` 模板**。`assets/` 不预置任何系列的
CMSIS 设备头、启动文件或原始链接脚本：F1 与其它 20 个系列一样，寄存器工程首次使用
时从上游下载所需文件到用户缓存，此后复用缓存（`stm32_cache` 可查看与校验）。

运行时按 **flat 布局**读：`assets/manifest.json` 与 `device/`、`ioc/` 同层。
`lib/engine/assets.js` 从包根解析 `assets/`；`DSH_STM32_ASSETS` 仍可指向外部目录
（开发与测试用），可保持 flat 或旧的 `<版本>/install.json` 多版本布局。

## 目录

| 路径 | 内容 | 数量 |
| --- | --- | --- |
| `device/<族>/chips.json` | 设备事实：CPN、启动文件名、设备宏、Flash/RAM、引脚数等 | 21 族 |
| `device/f1/svd/<line>.json` | F1 六条产品线的外设 → 寄存器 → 位域精简表 | 6 |
| `ioc/family/<FAM>.ioc` | 每族一份 CubeMX 认证过的最小工程模板 | 20 |
| `ioc/minimal/` | F1 每条产品线各容量档的最小 `.ioc` | 14 |
| `templates/family/` | 生成 `ioc/family/` 的源模板（不在 manifest 里） | 21 |
| `manifest.json` | 资产清单 v2：版本、profiles、逐文件 sha256 | — |
| `VERSION` | 资产版本号 `YYYY.MM.DD-N` | — |

`assets/` 里共 61 个 manifest 条目：27 个 `device/**`（含 6 个 SVD 精简事实）
加 34 个 `ioc/**`。`profiles.core` 与 `profiles.full` 都指向 `device/**`、`ioc/**`；
`full` 仅作为旧调用的兼容别名保留，两者内容相同。

旧的 `assets/ld/`、`assets/startup/`、`assets/headers/` 不再存在，也不能通过
`stm32_assets list/verify --profile full` 取回。生成器的托管目录清单仍保留这三个旧目录：
写模式会清掉残留，`--check` 遇到它们会报“多余文件”。

## 生成物，不要手改

这些文件全部由 `scripts/assets/` 下的脚本生成。手改会在下一次 `--check` 时暴露为哈希不一致。

```bash
# 校验现有资产与生成结果是否一致（不写盘）
node scripts/assets/build-assets.mjs --check

# 全量重建（需要本机 CubeMX db 与固件包，用来核对事实；不会把固件文件复制进 assets/）
node scripts/assets/build-assets.mjs

# 只重建指定族 / 指定 SVD
node scripts/assets/build-assets.mjs --families C0,F4
node scripts/assets/build-assets.mjs --svd path/to/STM32F103.svd --svd-dir path/to/svd-dir
```

`--firmware <dir>` 只是固件包位置（读取 F1 容量档与官方链接脚本中的 RAM 数值），不是让插件
分发这些文件。常用参数还有 `--plugin <dir>`、`--cube-mx <dir>`、`--family-templates <dir>`、
`--check`、`--help`。生成脚本：

- `build-assets.mjs`：总入口，写 `manifest.json` / `VERSION`、F1 `chips.json`、`ioc/minimal/` 与 SVD 事实；
- `family-assets.mjs`：从 CubeMX db 与固件包生成其它族的 `device/<族>/chips.json` 与 `ioc/family/<FAM>.ioc`；
- `svd-f1.mjs`：SVD XML → `device/f1/svd/<line>.json`。

数据来源与降级：芯片事实只从本机 CubeMX `db/mcu` 的 XML 与固件包算，**不手写事实表**；
缺 CubeMX / 固件包 / SVD 时宁可构建失败，也不产出半份资产。SVD 只保留编译后的寄存器与位域事实，
不复制 ST 的说明文字（原始 SVD 受 ST EULA 约束，不入库）。

## manifest.json（v2）

```jsonc
{
  "name": "dsh-stm32-assets",
  "version": "2026.12.19-1",          // = VERSION
  "schema": 2,
  "generatedBy": "scripts/assets/build-assets.mjs",
  "profiles": {
    "core": ["device/**", "ioc/**"],
    "full": ["device/**", "ioc/**"]
  },
  "files": [
    { "path": "device/f1/chips.json", "bytes": 0, "sha256": "…", "source": "…", "profile": "core" }
  ]
}
```

运行时用 `stm32_assets` 的 `list` / `verify` 查看与逐文件校验；`prune` 只清理
`DSH_STM32_ASSETS` 下遗留的历史版本目录，**不会删除包内资源**。

## 许可与来源

- `assets/` 只随包分发从 CubeMX db、固件包与 CMSIS-SVD 推导出的**事实数据**及 `.ioc` 模板。
  原始 CMSIS 设备头、启动文件、链接脚本由寄存器路线按需下载到用户缓存，下载时会把上游
  许可声明写入缓存的 `THIRD_PARTY_NOTICES`；它们不是 npm 包内的预置资产。详见插件根的 `NOTICE`。
- 代码生成模板（`templates/register/`、`templates/scaffold/` 等）是插件自身工程骨架的一部分；
  其中 STM32CubeMX 生成的 `Core/Src/syscalls.c`、`sysmem.c` 保留各自文件头的许可声明。
- 架构图在插件 `docs/diagrams/`，不属于本目录。
