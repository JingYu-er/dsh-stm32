# 浏览器桥接：用普通浏览器打开 DSH-STM32 调试台

DSH 0.3.x 的 Web 端口对页面和插件 API 都要求认证 Cookie。调试台的 client 代码依赖宿主页面的 DOM / 会话上下文，不能直接把 `client/client.js` 当独立 HTML 跑；因此用「桥」在另一个端口上提供对照装置页面，再把 `/dsh-stm32/*` 请求代理到正在运行的 DSH。

```
普通浏览器 ──→ http://127.0.0.1:8801/index.html?real=1&session=...
               │  静态：.dsh-stm32/harness（由 client-src/harness/build.mjs 生成）
               └─ /dsh-stm32/* ──→ http://127.0.0.1:<DSH 端口>（真实 client.js + web-api）
```

**`?real=1`** 时页面直接使用真实 `client.js` / `fetch` / `EventSource`，不进入装置自带的假数据模式。
**`?session=session-<id>`** 让服务端按该会话解析当前工程/工作目录；不传时装置默认是 `session-harness`，对话区会订阅不到真实会话。

## 步骤

### 1. 确认 DSH 的端口

DSH 桌面版每次启动可能换端口。看 DSH 窗口标题栏/Web GUI 地址，或者：

```powershell
Get-NetTCPConnection -State Listen | Where-Object { $_.LocalAddress -in @('127.0.0.1','0.0.0.0','::') } |
  Select-Object LocalAddress,LocalPort,OwningProcess
```

本仓库示例里用的是 `http://127.0.0.1:9770`。**API、页面、Cookie 的 authority 必须用同一种主机写法**（`127.0.0.1` 与 `localhost` 是不同 Cookie 名字）。

### 2. 构建插件与对照装置

```powershell
cd D:\JingYu\Desktop\c8t6_vscode_test\demo\dsh-stm32
npm run build
node client-src/harness/build.mjs
```

- `npm run build`：TypeScript → `lib/`，并把 `client/client.js` 复制成 `lib/client.js`。
- `harness/build.mjs`：把 `client/client.js` 拷进 `.dsh-stm32/harness/`（网页真正加载的静态文件）。
- 只改了 `client/client.js` 也要重新跑 `harness/build.mjs` 并刷新页面。
- 改了 `src/**/*.ts`（web-api、gdb-mi、debug-session 等）只 build 不够：**宿主进程不会热加载 ESM，需要重启 DSH 桌面版**才会用新 `lib/`。

### 3. 起桥（保持这个终端开着）

```powershell
node scripts/dev-bridge.cjs --port 8801 --api http://127.0.0.1:9770
```

成功后会打印：

```json
{"ok":true,"port":8801,"api":"http://127.0.0.1:9770","url":"http://127.0.0.1:8801/index.html?real=1"}
```

桥会把 `/dsh-stm32/*` 请求的 `Host` 改成 DSH 的地址，并把来自桥自身源头的 `Origin` / `Referer` 一起改写成 DSH 的源（不做这一步，POST 会被 DSH 判 403 forbidden）。代理不会自动附带登录 Cookie——认证由浏览器自己完成。

### 4. 给浏览器注入 DSH 登录 Cookie

DSH 的本地认证 Cookie 名字是 `dsh-auth-` + `base64url(sha256(authority))`，值由 `~/.dsh/.credentials.yaml` 的 `client-connection/browser-session` 里的 secret 签名（算法见 DSH 源码 `dsh-host-authentication-token/src/browser-auth.ts`；Payload 版本 v1，有效期 30 天）。仓库提供了脚本，读本机凭据并在一次性本地页面上发 `Set-Cookie`，随后重定向到桥页面：

```powershell
node scripts/bridge-login.cjs --api http://127.0.0.1:9770 `
  --target "http://127.0.0.1:8801/index.html?real=1"
```

按提示在**同一个浏览器**里打开脚本打印的地址（如 `http://127.0.0.1:8802/`）一次即可。脚本不会打印 secret 或 Cookie；成功后临时服务自动退出。可用 `--check` 只验证凭据能读出、Cookie 名字/目标正确：

```powershell
node scripts/bridge-login.cjs --check --api http://127.0.0.1:9770
```

> 没有 `bridge-login.cjs` 时的旧做法也是起一个临时端口页，带同样的 `Set-Cookie` 后跳转；用脚本是为了避免手工拼 HMAC、也避免把 secret 写进命令行历史。
>
> Cookie 是 Host 级（`127.0.0.1`，不区分端口），浏览器会把它发给本机的其他端口；它等同于本机 DSH 的登录态，别贴到聊天/仓库里。

### 5. 带上会话与工程

1. 打开桥页面后，先确认接口：

   ```
   http://127.0.0.1:8801/dsh-stm32/api/status
   ```

   应返回 200 JSON；其中 `status.sessionKey` 就是当前会话 id（形如 `session-xxxxxxxx-...`）。404/401 分别看后面的「排查」。
2. 用真实会话 id 打开：

   ```
   http://127.0.0.1:8801/index.html?real=1&session=session-xxxxxxxx-...
   ```

   不知道 session id 时，先开不带 `session` 的页面，只取 `api/status` 返回的 `sessionKey`。
3. 页面右上角「工程：跟随会话」旁的下拉选工程（如 `demo`）。工程根目录映射由 `dsh-stm32.conf` / `.dsh-stm32/workspace.conf` 和 `/files` 决定。
4. 进入「调试台」页签，左侧「调试」→「构建与烧录」→ 先确认探针（DAPLink / ST-Link）在线，再点「调试」。

## 排查

| 现象 | 原因/处理 |
|---|---|
| 整页 401，`/dsh-stm32/api/status` 也 401 | 没注入 Cookie，或 Cookie 的 authority 与当前 DSH 端口/主机不一致。检查 DSH 端口是否重启换过；重跑 `bridge-login.cjs`。 |
| API 401 但页面 HTML 能打开 | 桥是静态服务，页面能开不代表有登录态。看浏览器 Cookie（`dsh-auth-...`）是否存在，authority 是否是当前端口。 |
| POST 403 forbidden | 桥的 Origin/Referer 改写没生效（请求不是来自桥页，或用了旧版 dev-bridge）。用本仓库当前 `scripts/dev-bridge.cjs`，从桥页面发起操作。 |
| 页面 502 / upstream error | `--api` 端口写错或 DSH 没启动；`/dsh-stm32/api/status` 用 curl/浏览器直接打真实地址验证。 |
| 起桥报 `EADDRINUSE 127.0.0.1:8801` | 已有上一次的 dev-bridge 还占着端口。先找到并结束旧 Node 进程，或换 `--port 8802`（同时改 `--target` 和后续 URL）。 |
| 换端口后 `bridge-login` 报端口占用 | 临时登录页默认 8802，换 `--port 8803` 即可。 |
| 页面能开但对话区 503 / 会话不对 | URL 少了 `&session=session-<id>`，或 id 不是 `api/status` 的 `sessionKey`。 |
| 前端像是没更新 | 改完 client 后没跑 `harness/build.mjs`，或浏览器缓存；重建 + 强刷。 |
| 服务端改动没生效（例如断点、外设寄存器、MiSession 行为） | 只 build 了，没重启 DSH；宿主 Node 进程加载的是启动时的 `lib/`。 |
| 调试时外设寄存器全是 `—` | probe-rs 的 GDB stub 不声明外设内存；新 `MiSession.start` 会先发 `set mem inaccessible-by-default off`。仍不行时用 `stm32_debug_eval` 手测 `x/1xw 0x40010800`，确认是否会话版本旧。 |
| 断点命中后页面过一会儿才刷新 | 宿主必须是包含 500 ms 停止轮询与 `stopState` 的新版本；刷新页面后再试。 |

## 测试完的清理

- 关闭调试会话：页面「关闭会话」，或调用 `stm32_debug_stop`；否则探针被占用，VS Code 也连不上。
- 结束 bridge 终端（Ctrl+C）或结束对应 Node 进程。
- 不想保留登录态时，在浏览器里删除 `127.0.0.1` 的 `dsh-auth-*` Cookie（或在 DSH 里退出登录）。
- 不需要把 `bridge-login.cjs` 生成的 Cookie 写到文件；如果手工存了 `cookie.txt`，用完删除，不要提交。
