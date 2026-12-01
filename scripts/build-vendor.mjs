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
import { statSync } from "node:fs";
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
