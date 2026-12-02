import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { readStaticFile, staticMissAnswer } from "../lib/engine/static-files.js";

function tempVendor() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-stm32-vendor-"));
  fs.mkdirSync(path.join(dir, "cm6"), { recursive: true });
  fs.writeFileSync(path.join(dir, "cm6", "cm6.min.js"), "window.__DSH_STM32_CM6__ = {};\n", "utf8");
  fs.writeFileSync(path.join(dir, "cm6", "theme.css"), ".x{color:#fff}\n", "utf8");
  fs.writeFileSync(path.join(dir, "cm6", "secret.json"), "{}", "utf8");
  fs.writeFileSync(path.join(dir, "outside.txt"), "nope", "utf8");
  return dir;
}

test("静态文件：只发 vendor 目录里的 js/css/map，类型与越界都拒（S249）", () => {
  const dir = tempVendor();
  const ok = readStaticFile("cm6/cm6.min.js", dir);
  assert.equal("miss" in ok, false);
  assert.match(String(ok.body.toString("utf8")), /__DSH_STM32_CM6__/u);
  assert.match(ok.contentType, /text\/javascript/u);

  const css = readStaticFile("/cm6/theme.css", dir);
  assert.equal("miss" in css, false);
  assert.match(css.contentType, /text\/css/u);

  assert.deepEqual(readStaticFile("", dir), { miss: "static.path" });
  assert.deepEqual(readStaticFile("cm6/../../outside.js", dir), { miss: "static.path" });
  assert.deepEqual(readStaticFile("/etc/passwd", dir), { miss: "static.type" });
  assert.deepEqual(readStaticFile("cm6/secret.json", dir), { miss: "static.type" });
  assert.deepEqual(readStaticFile("cm6/nope.js", dir), { miss: "static.missing" });

  const answers = ["static.path", "static.type", "static.missing", "static.size"].map((miss) => staticMissAnswer(miss));
  assert.deepEqual(answers.map((item) => item.status), [400, 400, 404, 413]);
});

test("静态文件：超过 8 MB 的直接拒，不往内存里读（S249）", () => {
  const dir = tempVendor();
  const big = path.join(dir, "cm6", "big.js");
  fs.writeFileSync(big, Buffer.alloc(8 * 1024 * 1024 + 1, 0x20));
  assert.deepEqual(readStaticFile("cm6/big.js", dir), { miss: "static.size" });
});
test("静态文件：图标字体也走同一条路由，MIME 是 font/ttf（S256）", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-stm32-static-font-"));
  fs.mkdirSync(path.join(dir, "codicons"), { recursive: true });
  fs.writeFileSync(path.join(dir, "codicons", "codicon.ttf"), Buffer.from([0, 1, 0, 0, 0, 0, 0, 0]));
  fs.writeFileSync(path.join(dir, "codicons", "codicon.css"), ".codicon { font-family: codicon; }");
  const font = readStaticFile("codicons/codicon.ttf", dir);
  assert.equal("miss" in font, false);
  assert.equal(font.contentType, "font/ttf");
  const style = readStaticFile("codicons/codicon.css", dir);
  assert.equal("miss" in style, false);
  assert.equal(style.contentType, "text/css; charset=utf-8");
});

