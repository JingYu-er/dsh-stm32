/**
 * 可选的 ESP32 真机烟测（不进离线测试集）：
 *   node scripts/esp32-live-smoke.mjs <工程目录> <ESP32串口> [--skip-flash]
 *
 * 使用与 DSH 宿主 subprocess 服务同形状的最小 Node 适配器，直接调用打包后的工具
 * 定义，验证的是插件真实参数校验/引擎/返回结构，而不只是手动运行 idf.py。
 * 仅对显式给出的串口执行 probe → flash → logs；不扫描或操作其它串口。
 */

import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { esp32ToolDefinitions } from "../lib/tools/esp32.js";

const args = process.argv.slice(2);
const skipFlash = args.includes("--skip-flash");
const positional = args.filter((arg) => !arg.startsWith("--"));
const projectDir = resolve(positional[0] ?? "../esp32-smoke");
const port = positional[1];
if (port === undefined) {
  process.stderr.write("usage: node scripts/esp32-live-smoke.mjs <projectDir> <COMport> [--skip-flash]\n");
  process.exit(2);
}

function collected(buffer) {
  return { readFrom: () => ({ text: buffer.join("").trimEnd(), lossy: false, nextOffset: buffer.join("").length }) };
}

const subprocessAdapter = {
  resolveExecutable: async (command) => command,
  spawn(spec) {
    const child = spawn(spec.argv[0], spec.argv.slice(1), {
      cwd: spec.cwd,
      env: spec.env ?? process.env,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      shell: false,
    });
    const stdout = [];
    const stderr = [];
    child.stdout?.on("data", (chunk) => stdout.push(String(chunk)));
    child.stderr?.on("data", (chunk) => stderr.push(String(chunk)));
    const done = new Promise((resolveDone, rejectDone) => {
      child.once("error", rejectDone);
      child.once("close", (exitCode, signal) => resolveDone({ exitCode, signal }));
    });
    const abort = () => { try { child.kill(); } catch { /* 已退出 */ } };
    spec.signal?.addEventListener("abort", abort, { once: true });
    return {
      done,
      collected: { stdout: collected(stdout), stderr: collected(stderr) },
      terminate: abort,
      waitForExit: () => done.then(() => undefined),
    };
  },
};

const tools = new Map();
const ctx = {
  tools: { register(tool) { tools.set(tool.name, tool); return () => tools.delete(tool.name); } },
  subprocess: subprocessAdapter,
  get() { return undefined; },
};
for (const definition of esp32ToolDefinitions(ctx)) tools.set(definition.name, definition);

const outputDir = join(projectDir, "..", ".esp32-live");
mkdirSync(outputDir, { recursive: true });
const signal = new AbortController().signal;
const summaries = [];
for (const step of [
  { name: "esp32_doctor", args: { port, target: "esp32" } },
  ...(skipFlash ? [] : [{ name: "esp32_probe", args: { port } }, { name: "esp32_project_create", args: { projectDir, name: "esp32_smoke", target: "esp32", flashSize: "4MB" } }, { name: "esp32_assets", args: { action: "refresh" } }, { name: "esp32_build", args: { projectDir } }, { name: "esp32_flash", args: { projectDir, port, baud: 460800 } }, { name: "esp32_logs", args: { port, seconds: 5, reset: true } }]),
]) {
  const definition = tools.get(step.name);
  process.stdout.write("\n=== " + step.name + " ===\n");
  const value = await definition.execute(step.args, { signal });
  summaries.push({ name: step.name, report: value.report, message: value.message });
  process.stdout.write(value.message + "\n");
  writeFileSync(join(outputDir, step.name + ".json"), JSON.stringify(value, null, 2) + "\n", "utf8");
  if (value.report?.ok !== true) {
    appendFileSync(join(outputDir, "smoke.failed.json"), JSON.stringify({ step: step.name, value }, null, 2) + "\n");
    process.exitCode = 1;
    break;
  }
}
writeFileSync(join(outputDir, "summary.json"), JSON.stringify(summaries.map((step) => ({ name: step.name, ok: step.report.ok, error: step.report.error ?? "" })), null, 2) + "\n", "utf8");
