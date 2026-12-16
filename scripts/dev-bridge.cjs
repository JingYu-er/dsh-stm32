/**
 * 真后端桥（S389）：把「对照装置」的前端和真实 DSH 的插件 API 接到同一个源上。
 *
 *   node scripts/dev-bridge.cjs [--port 8801] [--api http://127.0.0.1:8940]
 *
 * - 静态：.dsh-stm32/harness/（index.html 访问时自动追加 ?real=1）
 * - 代理：/dsh-stm32/* → 真实 DSH（插件 API 不鉴权；页面 401 不影响这里）
 * - 页面里的 host.js 在 real=1 时不再拦截 fetch，于是跑的是真 client.js + 真 web-api + 真 clangd。
 */
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");

const args = process.argv.slice(2);
const valueOf = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const port = Number(valueOf("--port", "8801"));
const api = valueOf("--api", process.env.DSH_API_BASE || "http://127.0.0.1:8940");
const root = path.resolve(__dirname, "..", ".dsh-stm32", "harness");
const target = new URL(api);

const types = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".ttf": "font/ttf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".png": "image/png",
};

const server = http.createServer((req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  if (url.pathname.startsWith("/dsh-stm32/")) {
    const headers = Object.assign({}, req.headers, { host: target.host });
    // DSH 的写请求会校验 Origin/Referer 与 Host 同源；桥页的源是桥端口，
    // 不改成目标源会被 403 forbidden。只改写确实来自桥自身的源，保留跨站请求。
    const bridgeOrigin = "http://" + (req.headers.host || ("127.0.0.1:" + port));
    if (headers.origin === bridgeOrigin) headers.origin = target.origin;
    if (typeof headers.referer === "string" && headers.referer.startsWith(bridgeOrigin)) {
      headers.referer = target.origin + headers.referer.slice(bridgeOrigin.length);
    }
    const upstream = http.request(
      {
        host: target.hostname,
        port: target.port,
        method: req.method,
        path: req.url,
        headers,
      },
      (answer) => {
        res.writeHead(answer.statusCode || 502, answer.headers);
        answer.pipe(res);
      },
    );
    upstream.on("error", (error) => {
      res.writeHead(502, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: false, error: "upstream " + String(error.message) }));
    });
    req.pipe(upstream);
    return;
  }
  const rel = url.pathname === "/" ? "/index.html" : url.pathname;
  const file = path.join(root, decodeURIComponent(rel).replace(/^[/\\]+/u, ""));
  if (!file.startsWith(root) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    res.end("not found: " + rel);
    return;
  }
  const ext = path.extname(file).toLowerCase();
  res.writeHead(200, { "content-type": types[ext] || "application/octet-stream", "cache-control": "no-store" });
  fs.createReadStream(file).pipe(res);
});

server.listen(port, "127.0.0.1", () => {
  console.log(JSON.stringify({ ok: true, port, api, root, url: "http://127.0.0.1:" + port + "/index.html?real=1" }));
});
