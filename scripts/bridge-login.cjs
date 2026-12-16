/**
 * 给浏览器注入 DSH 的本地登录 Cookie（仅 127.0.0.1）。
 *
 *   node scripts/bridge-login.cjs --api http://127.0.0.1:9770 \
 *        --target "http://127.0.0.1:8801/index.html?real=1"
 *
 * 做法：起一个一次性本地页面，响应里带 Set-Cookie（Host 只写 127.0.0.1，不指定端口），
 * 再把浏览器重定向到 --target。Cookie 的算法与 DSH
 * `dsh-host-authentication-token/src/browser-auth.ts` 保持一致：
 *   name  = "dsh-auth-" + base64url(sha256(authority))
 *   value = "v1." + base64url(JSON payload) + "." + base64url(HMAC-SHA256(secret, body))
 * secret 从 ~/.dsh/.credentials.yaml 的 records.client-connection/browser-session 读取。
 * 脚本不会把 secret 或 Cookie 打印到终端。
 */
const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");

const args = process.argv.slice(2);
const valueOf = (name, fallback) => {
  const index = args.indexOf(name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};

const api = valueOf("--api", process.env.DSH_API_BASE || "http://127.0.0.1:9770");
const target = valueOf("--target", "http://127.0.0.1:8801/index.html?real=1");
const port = Number(valueOf("--port", "8802"));
const credentials = valueOf("--credentials", path.join(os.homedir(), ".dsh", ".credentials.yaml"));
const apiUrl = new URL(api);
const authority = apiUrl.host;

function readSecret() {
  const text = fs.readFileSync(credentials, "utf8");
  const start = text.indexOf("  client-connection/browser-session:");
  if (start < 0) throw new Error("没有找到 client-connection/browser-session，先打开一次 DSH 桌面版");
  const rest = text.slice(start);
  const next = rest.search(/\n  (?! )/u);
  const block = next < 0 ? rest : rest.slice(0, next);
  const match = /^\s+secret:\s*([A-Za-z0-9_-]+)\s*$/mu.exec(block);
  if (match === null) throw new Error("browser-session 里没有 secret");
  const secret = Buffer.from(match[1], "base64url");
  if (secret.length !== 32) throw new Error("secret 不是 32 字节，拒绝生成 Cookie");
  return secret;
}

function b64url(value) {
  return Buffer.from(value).toString("base64")
    .replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, "");
}

function cookieHeader(secret, authorityName) {
  const name = "dsh-auth-" + b64url(crypto.createHash("sha256").update(authorityName).digest());
  const now = Date.now();
  const payload = {
    version: 1,
    deviceKind: "browser",
    nonce: b64url(crypto.randomBytes(16)),
    loginAt: now,
    authority: authorityName,
    issuedAt: now,
    expiresAt: now + 30 * 24 * 60 * 60 * 1000,
  };
  const body = b64url(JSON.stringify(payload));
  const signature = b64url(crypto.createHmac("sha256", secret).update(body).digest());
  const value = "v1." + body + "." + signature;
  return name + "=" + value + "; Path=/; HttpOnly; SameSite=Lax; Max-Age=2592000";
}

if (args.includes("--check")) {
  const secret = readSecret();
  const header = cookieHeader(secret, authority);
  console.log("OK " + header.slice(0, header.indexOf("=")) + " authority=" + authority + " target=" + target);
  process.exit(0);
}

const secret = readSecret();
const setCookie = cookieHeader(secret, authority);
const server = http.createServer((req, res) => {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { "content-type": "text/plain; charset=utf-8" });
    res.end("GET only");
    return;
  }
  res.writeHead(302, {
    "Set-Cookie": setCookie,
    "Cache-Control": "no-store",
    Location: target,
  });
  res.end();
  console.log("已注入 Cookie 并重定向；浏览器会打开目标页，本临时服务将退出。");
  setTimeout(() => server.close(() => process.exit(0)), 200);
});

server.on("error", (error) => {
  console.error("临时登录服务启动失败：" + String(error.message) + "（换 --port 或关掉占用端口的进程）");
  process.exit(1);
});

server.listen(port, "127.0.0.1", () => {
  console.log("打开这个地址一次（同一浏览器）：http://127.0.0.1:" + String(port) + "/");
  console.log("Cookie authority=" + authority + "，将重定向到 " + target);
});
