# 更新日志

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
