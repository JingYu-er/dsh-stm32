# 0.3.0 兼容性验收记录（2026-12-14）

对象：`dsh-stm32` 0.1.12（`link:` 源） × DSH Desktop `0.3.0-rc.1`（`ProductVersion 0.3.0.0`，2026-12-12 19:11 安装）

## 一、结论

宿主侧 38 个工具、`stm32-workflow` 技能、Web 路由、4 个事件、6 个服务、客户端 slot 契约全部在 0.3.0 下可用；
`create → build → flash → debug → regs → serial` 与面板（4 页 + 设置节）实机跑通。

未触发任何 0.3.0 破坏性变更：`v0.3.0-alpha.1` 全量只有 `dsh-client-ui-rewind` 删除一条，插件未引用；
`v0.2.3-alpha.1~alpha.4` 的 React 19 / tool-call-parent / sessionPanelActivities / exec-host 改名等条目，
插件要么未使用，要么形状已对得上（React 只 `require("react")`、无 `ReactDOM`/`findDOMNode`/`defaultProps`）。

## 二、过程中修的一个真 bug（与 0.3.0 无关）

`stm32_serial action=list` 在**有 COM 口**的机器上必失败：

```
tool "stm32_serial" returned invalid output:
"value.report.ports[0].pnpId" is not a declared property (additionalProperties: false);
"value.report.ports[0].settings" is not a declared property (additionalProperties: false);
```

原因：`PORT_SCHEMA` 只声明 12 个字段，而引擎 `listPorts()` 每个端口会带 `pnpId` 与 `settings`
（有记忆=记住的线参数，无记忆=默认值）。宿主按 `additionalProperties: false` 硬校验整份报告。

修法（已改）：`src/tools/serial.ts` 的 `PORT_SCHEMA` 补 `pnpId` + `settings`
（`settings` 复用 `SERIAL_SETTINGS_PROPERTIES`，**不写 required**——无记忆时只有 9 个线参数键），
`required` 同步补两项；`lib/tools/serial.js` 同步（tsc 写不进被占用的 lib，直接改产物）。
校验：`tsc --noEmit` 干净；离线核对端口对象 14 键与声明一一对应、默认 settings 9 键全覆盖。

## 三、发现的 UI 缺陷（已修，与版本无关）

设置节（`settings.section`）的输入框、按钮、分隔线**没有边框和底色**。

- `styles.input` 等用 `var(--d32-line)` / `var(--d32-raise)`（client.js:181 起）；
- `--d32-*` 只在 `.d32-page` 作用域定义（client.js:981-982）；
- 设置节根节点是 `{ style: styles.root }`（client.js:732），**没有 `d32-page` class**；
- 于是这些变量在设置页里恒为未定义 → 边框声明失效。调试台里的同类控件正常（它在 `.d32-page` 内）。

修法二选一：根节点加 `className: "d32-page"`（取深色默认值），或把变量提到 `:root`。
**已采用前者**（`client/client.js:732` 改成 `{ style: styles.root, className: "d32-page" }`），
`scripts/copy-client.mjs` 已同步到 `lib/client.js`，装置里复验：卡片、输入框、按钮的边框与底色都回来了。

## 四、桥接（真实渲染对照装置）补的设置节挂载点

- `client-src/harness/build.mjs`：`#view-switch` 两个按钮 + `#mount-settings` 容器 + 对应 CSS；
- `client-src/harness/host.js`：apply 后同时找 `conversation.view` 与 `settings.section` 两个注册项，
  分别挂到 `#mount` / `#mount-settings`；按钮切换，`?view=settings` 可直接进设置节。
- 用法：`node client-src/harness/build.mjs` → 打开 `.dsh-stm32/harness/index.html`。

## 五、实机验收（DAPLink + STM32F103C8T6，COM5=CH340）

| 环节 | 结果 |
| --- | --- |
| 烧录 | probe-rs 0.32.0，8.7 s，写入=是 校验=是 |
| 调试快照 | 停在 `main`（main.c:529），pc=0x8004406 sp=0x20004f30 lr=0x800482b；收尾 `reset run + detach` |
| 寄存器回读 | Tcl 直读 77 ms；`GPIOC.ODR=0x2000` → ODR13=1；`RCC.CFGR=0x001d040a` → SW=2/SWS=2/PPRE1=4/PLLSRC=1/PLLMUL=7（×9=72 MHz）；位域来自 DFP 2.4.1 |
| 串口 | COM5 115200 发 `M`，收 164 行，命中 `T loops=13600 led=544 mode=1 stream=1 wf=13600`，8 通道波形帧在流 |

## 六、补验（2026-12-14 下午）

- **RTT**：在 `demo/_scratch/compat103`（寄存器版）打开 `rtt_init()` 并每 500 ms 打一条 tick，重编译（RAM 1576→5232 B，3 KB 控制块进 .bss）→ 烧录 → `nm` 得 `_SEGGER_RTT=0x20000de0` →
  `stm32_rtt start addr=0x20000de0` 读到控制块首三字 `SEGGER RTT\0` → dump 4 s 收 26 条（`boot: sysclk=72000000 Hz` + tick=1..25）→ 固件侧 `s_dropped=0` → stop 后会话释放。
- **HAL 全链路**（在建：`demo/_scratch/f3gen`，STM32F303CBT6）：`project_create` 15 个工程文件 + 634 个固件文件 →
  `generate` 70.5 s（CubeMX 无头，6 个文件落位，cmake 源清单 +3/−1，噪音 26 条已忽略）→ `build` 1.7 s，0 错误 0 警告（Flash 5.27% / RAM 4.83%）。
- **`.ioc` 事务**（`demo/_scratch/iocgen` 副本）：`ioc_plan` 出 12 键变更 → `ioc_apply` 写入并备份、报 SHA-256 前后值、给回滚命令。
- **`part_search`**：`C8734` 命中 58 条（含阶梯价）。**`ds_fetch`**：`C8734` 手册 2029 KB 落进缓存。
- **`project_export`**：`program` 导出 927 文件 / 68.8 MB，`build/` 按预期排除。
- **面板**：文件 / 状态 / 调试 / 通道配置四页 + 设置节，全部在装置里渲染通过（设置节已加挂载点）。

## 七、收尾（权限放开后）

- **单元测试跑通**：`node test/run-units.mjs` → **1422 pass / 0 fail**（40 个套件，含 `firmware-units` 52 项、`serial-units` 24 项）；`npm run typecheck` 干净；`lib/` 已重建。
- **固件包哈希重钉**：`node scripts/firmware/pin-firmware.mjs` 全量重测成功，**10 个归档漂移**：`stm32f1xx-hal-driver`、`stm32f4xx-hal-driver`、`stm32f7xx-hal-driver`、`cmsis-device-c0`、`cmsis-device-f4`、`cmsis-device-f7`、`cmsis_device_h7`、`cmsis_device_wb`、`cmsis_device_wba`、`cmsis-device-u3`。`src/data/firmware-pins.ts` 已更新（26 行增删），`lib/data/firmware-pins.js` 同步。
- **F1 安装剩余阻塞**：只剩 FW.F1.1.8.7 的许可协议（CubeMX 里点 I Agree），哈希这一半已解决。重启 DSH 后生效。
- **固件包 ref 已冻成提交 SHA**（54 个仓库）：`FIRMWARE_FAMILIES` 的 `ref`/`coreRef` 全是 40 位 SHA，`archiveUrls` 与 `pin-firmware.mjs` 去掉 `refs/heads/` 前缀，pins 已按 SHA 包重钉（36 归档 + 91 内核头）。分支包与 SHA 包字节不同（1,086,613 vs 1,086,657 B），所以必须重钉。
- 为什么不直接换 tag：tag 要能和"这个固件版本里到底是哪个 HAL/CMSIS 版本"对上才算对，目前没有那份对照表；SHA 至少保证"内容与实测一致且永不移动"。等有了版本对照表再换 tag（改 `ref` + 重钉即可）。
- 发布前仍需在宿主外/宿主内跑 `npm run build && npm test && npm run test:pack`。
