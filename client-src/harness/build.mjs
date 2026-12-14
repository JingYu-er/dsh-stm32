import { build } from "esbuild";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/*
 * 生成「真实渲染对照装置」的静态目录（S263）。
 *
 * 产物落在 .dsh-stm32/harness/，不进包、不进 git：
 *   index.html   宿主外壳 + 面板认的 DOM 锚点
 *   react.js     React 与 ReactDOM 的浏览器产物
 *   host.js      加载器桩、ctx 桩、假接口、挂载
 *   client.js    被对照的真面板（从 client/client.js 原样复制）
 */

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../..");
const stamp = String(Date.now());
const out = join(root, ".dsh-stm32", "harness");

mkdirSync(out, { recursive: true });

await build({
  entryPoints: [join(here, "react-boot.js")],
  bundle: true,
  format: "iife",
  minify: true,
  target: "es2020",
  outfile: join(out, "react.js"),
  legalComments: "none",
  define: { "process.env.NODE_ENV": '"production"' },
});

copyFileSync(join(here, "host.js"), join(out, "host.js"));
copyFileSync(join(root, "client", "client.js"), join(out, "client.js"));
// 静态资源在宿主里走 /api/static 路由；file:// 下没法带 query，直接拷到旁边由 html 引用。
copyFileSync(join(root, "client", "vendor", "cm6", "cm6.min.js"), join(out, "cm6.min.js"));
copyFileSync(join(root, "client", "vendor", "codicons", "codicon.css"), join(out, "codicon.css"));
copyFileSync(join(root, "client", "vendor", "codicons", "codicon.ttf"), join(out, "codicon.ttf"));
// uPlot 走 <script>/<link> 直接引，file:// 下由 loader 先看 window.uPlot（S322）。
copyFileSync(join(root, "client", "vendor", "uplot", "uPlot.iife.min.js"), join(out, "uplot.js"));
copyFileSync(join(root, "client", "vendor", "uplot", "uPlot.min.css"), join(out, "uplot.css"));

const html = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<title>调试台 · 真实渲染</title>
<style>
  /* 宿主外壳的最小复刻：只提供面板认的锚点与宿主令牌，不参与面板样式。 */
  :root { color-scheme: dark; }
  html, body { margin: 0; height: 100%; background: #14161a; color: #e6e6e6;
    font: 13px/1.6 "Segoe UI", system-ui, "Microsoft YaHei", sans-serif; }
  .host { display: flex; flex-direction: column; height: 100%; }
  .host-tabs { flex: 0 0 34px; display: flex; align-items: stretch; gap: 2px;
    background: #14161a; border-bottom: 1px solid #2a2e36; padding: 0 8px; }
  .host-tab { display: flex; align-items: center; padding: 0 14px; font-size: 13px; color: #8b96a8; }
  .host-tab[data-on="1"] { color: #e6e6e6; box-shadow: inset 0 -2px 0 #0078d4; }
  .host-body { flex: 1 1 auto; min-height: 0; display: flex; }
  [data-conversation-scroll] { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column;
    overflow: hidden; }
  [data-conversation-content] { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
  #mount { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; }
  #mount-settings { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; overflow: auto; }
  #view-switch { flex: 0 0 auto; display: flex; gap: 2px; padding: 5px 8px; background: #14161a;
    border-bottom: 1px solid #2a2e36; }
  #view-switch button { font: inherit; font-size: 12px; padding: 2px 12px; color: #8b96a8; background: transparent;
    border: 1px solid transparent; border-radius: 3px; cursor: pointer; }
  #view-switch button[data-on="1"] { color: #e6e6e6; background: #21252c; border-color: #343a44; }
  [data-composer-seat] { flex: 0 0 64px; border-top: 1px solid #2a2e36; padding: 10px 12px; }
  [data-composer-input] { min-height: 28px; outline: none; color: #e6e6e6; }
</style>
</head>
<body>
<div class="host">
  <div class="host-tabs">
    <div class="host-tab">对话</div>
    <div class="host-tab">上下文</div>
    <div class="host-tab" data-on="1">调试台</div>
    <div class="host-tab">知识库</div>
  </div>
  <div class="host-body">
    <div data-conversation-scroll data-conversation-session="session-harness">
        <div data-conversation-content>
          <div id="view-switch">
            <button id="sw-debug" data-on="1">调试台</button>
            <button id="sw-settings">设置节（settings.section）</button>
          </div>
          <div id="mount"></div>
          <div id="mount-settings" style="display:none"></div>
        </div>
      <div data-composer-seat><div data-composer-input contenteditable="true" role="textbox" aria-multiline="true"></div></div>
    </div>
  </div>
</div>
<script src="react.js?v=${stamp}"></script>
<link rel="stylesheet" href="uplot.css">
<script src="uplot.js"></script>
<script src="cm6.min.js"></script>
<script>
  /* 宿主那个输入框是 Lexical：DOM 上直接改文字会被它的模型覆盖，只有 paste 事件才算数（S253）。
     真实宿主已经验证过；这里补一个最小等价物，让对照装置的写入路径和线上一致。 */
  const seatInput = document.querySelector("[data-composer-input]");
  window.__PASTES__ = [];
  /* 真实宿主是 Lexical：paste 排到微任务里落地，隐藏元素还拿不到选区（会变成追加）。
     这里照抄这两个特征，否则「连续两次写就翻倍」在装置里永远复现不出来（S275）。 */
  seatInput.addEventListener("paste", (event) => {
    event.preventDefault();
    const text = event.clipboardData ? event.clipboardData.getData("text/plain") : "";
    const visible = seatInput.offsetParent !== null && seatInput.getClientRects().length > 0;
    window.__PASTES__.push({ text, visible });
    const apply = () => {
      seatInput.textContent = visible ? text : String(seatInput.textContent || "") + text;
    };
    setTimeout(apply, 0);
  });
  seatInput.addEventListener("keydown", (event) => {
    if (event.key !== "Backspace") return;
    event.preventDefault();
    seatInput.textContent = "";
  });
  /* 刷新后还想模拟「对话页已经打了字」：内容存 localStorage，否则每次导航都被清空（S273 验证用）。 */
  const storedComposer = localStorage.getItem("harness:composer");
  if (storedComposer) seatInput.textContent = storedComposer;
  const saveComposer = () => localStorage.setItem("harness:composer", seatInput.textContent || "");
  seatInput.addEventListener("paste", () => setTimeout(saveComposer, 0));
  seatInput.addEventListener("keydown", () => setTimeout(saveComposer, 0));
</script>
<script src="host.js?v=${stamp}"></script>
</body>
</html>
`;

writeFileSync(join(out, "index.html"), html, "utf8");
console.log("harness ->", out);
