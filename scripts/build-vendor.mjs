/**
 * Builds the CodeMirror 6 vendor bundle.
 *
 *   node scripts/build-vendor.mjs
 *
 * esbuild is a devDependency and is used only here: the normal `npm run build`
 * must never depend on it, and the generated file is committed so runtime never
 * needs node_modules or network access.
 */

import { build } from "esbuild";
import { copyFileSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const outfile = "client/vendor/cm6/cm6.min.js";

// The esbuild options below are kept exactly as specified, so they are all
// cwd-relative; pin the cwd to the repo root to make invocation path-independent.
process.chdir(root);

const started = Date.now();

await build({
  entryPoints: ["client-src/cm6-entry.js"],
  bundle: true,
  format: "iife",
  minify: true,
  target: "es2020",
  outfile,
  legalComments: "none",
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "info",
});

const bytes = statSync(resolve(root, outfile)).size;
const kb = (bytes / 1024).toFixed(1);

console.log(
  `[build-vendor] ${outfile}  ${bytes} bytes (${kb} KB)  in ${Date.now() - started} ms`,
);

// Codicons（VS Code 的图标字体，CC-BY-4.0）：字体与样式一起 vendor，运行时零依赖。
const codiconDir = resolve(root, "client/vendor/codicons");
mkdirSync(codiconDir, { recursive: true });
// 字体直接拷；样式去掉它自己的 @font-face（字体 URL 由客户端按运行时的静态路由写）。
copyFileSync(
  resolve(root, "node_modules/@vscode/codicons/dist/codicon.ttf"),
  resolve(codiconDir, "codicon.ttf"),
);
const codiconCss = readFileSync(
  resolve(root, "node_modules/@vscode/codicons/dist/codicon.css"),
  "utf8",
).replace(/@font-face\s*\{[^}]*\}/u, "/* 字体由插件在运行时注册，见 loadCodicons()。 */");
writeFileSync(resolve(codiconDir, "codicon.css"), codiconCss, "utf8");
console.log(
  `[build-vendor] client/vendor/codicons/  ttf ${statSync(resolve(codiconDir, "codicon.ttf")).size} bytes, css ${codiconCss.length} bytes`,
);

