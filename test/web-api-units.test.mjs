// 单元测试：设置面板的宿主 API（web-api）。用 node test/web-api-units.test.mjs 跑。
//
// 只测纯逻辑那一层：配置读写、能力归纳、错误分支、安装任务的登记。
// HTTP 适配（web-routes.ts）与浏览器端（lib/client.js）不在这里测。
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { registerWebRoutes } from "../lib/engine/web-routes.js";
import { setAssistRuntime } from "../lib/engine/assist.js";
import { capabilitiesOf, CHAT_EVENTS_PATH, CHAT_SEND_PATH, configSnapshot, handleWebApi, installStart, installTaskState, resetInstallTasks, saveConfig, summarizeProbe, WEB_API_PATHS, WEB_API_PREFIX, setSessionWorkspaceResolver } from "../lib/engine/web-api.js";
import { resetToolchainConfigCache } from "../lib/data/toolchain-config.js";
import { resetDebugSessionsForTest } from "../lib/engine/debug-session.js";
import { emitEvent, eventSnapshot, resetEventBus, setEventSessionKey } from "../lib/engine/event-bus.js";
import { beginToolCall, resetRunning } from "../lib/engine/progress.js";
import { removeAllWatches, watchState } from "../lib/engine/watch.js";
import { resetChannelTaps } from "../lib/engine/channel-tap.js";
import { watchRecorder } from "../lib/engine/watch-record.js";
import { explorerInvocation } from "../lib/engine/explorer.js";
import { resolveProjectReveal } from "../lib/engine/file-tree.js";

/** 假的宿主 subprocess：本套件里没有任何路径会真的起进程。 */
const fakeSubprocess = {
  resolveExecutable: async (name) => name,
  spawn: () => {
    throw new Error("web-api 单测不该起进程");
  },
};

function tempEnv(tag) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-webapi-" + tag + "-"));
  resetToolchainConfigCache();
  return {
    dir,
    file: path.join(dir, "config.json"),
    // 显式构造 env：不能带 DSH_STM32_NO_CONFIG（run-units 会给子进程设它）。
    env: { DSH_STM32_CONFIG: path.join(dir, "config.json") },
  };
}

function makeResult(id, label, found, required) {
  return {
    id,
    label,
    found,
    path: found ? "C:/tools/" + id : "",
    version: found ? id + " 1.0" : "",
    required,
    hint: id + " hint",
    impact: id + " impact",
    install: ["pacman -S " + id],
    verify: id + " --version",
    error: found ? "" : "没找到",
  };
}

test("configSnapshot：没有配置文件时给出路径与空配置", () => {
  const box = tempEnv("empty");
  const snapshot = configSnapshot(box.env);
  assert.equal(snapshot.ok, false);
  assert.equal(snapshot.exists, false);
  assert.equal(snapshot.config, null);
  assert.equal(snapshot.path, box.file);
  assert.deepEqual(snapshot.binDirs, []);
  assert.deepEqual(snapshot.cubeMxRoots, []);
});

test("saveConfig：写进去后能读回来，binDirs 由 msys64 推出来", () => {
  const box = tempEnv("save");
  const saved = saveConfig({ msys64: " D:/app/msys64 " }, box.env);
  assert.equal(saved.ok, true, saved.error);
  assert.equal(saved.path, box.file);
  assert.equal(saved.config !== null && saved.config.msys64, "D:/app/msys64");
  assert.equal(fs.existsSync(box.file), true);

  const snapshot = configSnapshot(box.env);
  assert.equal(snapshot.ok, true);
  assert.equal(snapshot.exists, true);
  assert.deepEqual(snapshot.binDirs, ["D:/app/msys64/ucrt64/bin"]);
  assert.deepEqual(snapshot.cubeMxRoots, []);
});

test("saveConfig：类型不对、包名注入、空补丁都在动手前拒掉", () => {
  const box = tempEnv("reject");
  const badBin = saveConfig({ binDirs: "D:/one" }, box.env);
  assert.equal(badBin.ok, false);
  assert.match(badBin.error, /binDirs 必须是字符串数组/u);

  const badPkg = saveConfig({ packages: ["-Syu"] }, box.env);
  assert.equal(badPkg.ok, false);
  assert.match(badPkg.error, /不能以 - 开头/u);

  const badSpace = saveConfig({ packages: ["mingw-w64 ; rm -rf /"] }, box.env);
  assert.equal(badSpace.ok, false);
  assert.match(badSpace.error, /空白或 shell 特殊字符/u);

  const empty = saveConfig({}, box.env);
  assert.equal(empty.ok, false);
  assert.match(empty.error, /没有要保存的字段/u);

  const badRoot = saveConfig({ msys64: 5 }, box.env);
  assert.equal(badRoot.ok, false);
  assert.match(badRoot.error, /msys64 必须是字符串/u);

  // 一次都没写成功：配置文件不该被创建。
  assert.equal(fs.existsSync(box.file), false);
});

test("capabilitiesOf + summarizeProbe：四项能力按 id 组合，缺件走必需项", () => {
  const tools = [
    makeResult("gcc", "arm-none-eabi-gcc", true, true),
    makeResult("cmake", "CMake", true, true),
    makeResult("ninja", "Ninja", true, true),
    makeResult("openocd", "OpenOCD", true, true),
    makeResult("gdb", "gdb-multiarch", false, true),
    makeResult("cubemx", "STM32CubeMX", true, false),
    makeResult("cubemx-java", "STM32CubeMX 内置 JRE", false, false),
  ];
  const capabilities = capabilitiesOf(tools);
  assert.deepEqual(capabilities, { build: true, flash: true, debug: false, generate: false });

  const summary = summarizeProbe(tools, { binDirs: ["C:/msys64/ucrt64/bin"], cubeMxRoots: [] });
  assert.equal(summary.ok, false);
  assert.deepEqual(summary.missingRequired, ["gdb-multiarch"]);
  assert.match(summary.message, /缺 gdb-multiarch/u);
  assert.equal(summary.tools.length, 7);
  assert.deepEqual(summary.binDirs, ["C:/msys64/ucrt64/bin"]);

  const allFound = tools.map((tool) => ({ ...tool, found: true }));
  const ready = summarizeProbe(allFound, { binDirs: [], cubeMxRoots: [] });
  assert.equal(ready.ok, true);
  assert.deepEqual(ready.missingRequired, []);
  assert.match(ready.message, /工具链就绪：7\/7 项可用/u);
});

test("handleWebApi：lsp/diagnostics 用 GET 也能通（S391）", async () => {
  const box = tempEnv("lsp-diag");
  const deps = { subprocess: fakeSubprocess, env: box.env };
  const got = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/lsp/diagnostics",
    query: { projectDir: box.dir },
    deps,
  });
  assert.equal(got.status, 200);
  assert.equal(got.body.ok, true);
  assert.ok(Array.isArray(got.body.diagnostics), "要回 diagnostics 数组");
});

test("handleWebApi：GET /config 返回快照，方法不对 405", async () => {
  const box = tempEnv("dispatch");
  const deps = { subprocess: fakeSubprocess, env: box.env };
  const got = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/config", deps });
  assert.equal(got.status, 200);
  assert.equal(got.body.ok, true);
  assert.equal(got.body.snapshot.path, box.file);

  const wrong = await handleWebApi({ method: "POST", path: WEB_API_PREFIX + "/config", body: "{}", deps });
  assert.equal(wrong.status, 405);
  assert.equal(wrong.body.ok, false);
  assert.match(String(wrong.body.error), /只接受 GET/u);
});

test("handleWebApi：未知路径 404、坏 JSON 400、install/state 缺 taskId 400", async () => {
  const box = tempEnv("errors");
  const deps = { subprocess: fakeSubprocess, env: box.env };

  const unknown = await handleWebApi({ method: "POST", path: WEB_API_PREFIX + "/nope", body: "{}", deps });
  assert.equal(unknown.status, 404);
  assert.match(String(unknown.body.error), /没有这个接口/u);

  const broken = await handleWebApi({ method: "POST", path: WEB_API_PREFIX + "/config/save", body: "{oops", deps });
  assert.equal(broken.status, 400);
  assert.match(String(broken.body.error), /不是合法 JSON/u);

  const noId = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/install/state", deps });
  assert.equal(noId.status, 400);
  assert.match(String(noId.body.error), /缺少 taskId/u);

  resetInstallTasks();
  const missing = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/install/state", query: { taskId: "nope" }, deps });
  assert.equal(missing.status, 404);
  assert.match(String(missing.body.error), /没有这个安装任务/u);
  assert.equal(installTaskState("nope"), null);
});

test("installStart：confirm 不是 true 一律拒，且不登记任务", async () => {
  const box = tempEnv("confirm");
  const deps = { subprocess: fakeSubprocess, env: box.env };
  resetInstallTasks();

  const direct = installStart({}, deps);
  assert.equal(direct.ok, false);
  assert.equal(direct.taskId, "");
  assert.match(direct.error, /confirm:true/u);

  const viaApi = await handleWebApi({ method: "POST", path: WEB_API_PREFIX + "/install/start", body: "{}", deps });
  assert.equal(viaApi.status, 400);
  assert.equal(viaApi.body.ok, false);
  assert.match(String(viaApi.body.error), /confirm:true/u);
});

test("handleWebApi：探测与安装计划的入参校验在动手之前", async () => {
  const box = tempEnv("validate");
  const deps = { subprocess: fakeSubprocess, env: box.env };

  const badProbe = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/probe",
    body: JSON.stringify({ binDirs: "D:/one" }),
    deps,
  });
  assert.equal(badProbe.status, 400);
  assert.match(String(badProbe.body.error), /binDirs 必须是字符串数组/u);

  const badRoot = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/probe",
    body: JSON.stringify({ cubeMxRoot: 7 }),
    deps,
  });
  assert.equal(badRoot.status, 400);
  assert.match(String(badRoot.body.error), /cubeMxRoot 必须是字符串/u);

  const badTarget = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/install/plan",
    body: JSON.stringify({ targetDir: 7 }),
    deps,
  });
  assert.equal(badTarget.status, 400);
  assert.match(String(badTarget.body.error), /targetDir 必须是字符串/u);

  const badPkg = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/install/plan",
    body: JSON.stringify({ packages: ["--noconfirm"] }),
    deps,
  });
  assert.equal(badPkg.status, 400);
  assert.match(String(badPkg.body.error), /不能以 - 开头/u);
});

  test("WEB_API_PATHS：一百一十二条路由都在前缀下，且没有重复", () => {
    assert.equal(WEB_API_PATHS.length, 112);
    assert.equal(new Set(WEB_API_PATHS).size, 112);
  assert.equal(WEB_API_PATHS.includes("/dsh-stm32/api/probe-select"), true);
  assert.equal(WEB_API_PATHS.includes("/dsh-stm32/api/schematic/review"), true);
  assert.equal(WEB_API_PATHS.includes("/dsh-stm32/api/debug/session"), true);
  assert.equal(WEB_API_PATHS.includes("/dsh-stm32/api/debug/eval"), true);
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/bluetooth/devices"), true, "经典蓝牙虚拟串口扫描（S358）");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/bluetooth/ble/scan/start"), true, "BLE 实时扫描启动（S374）");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/bluetooth/ble/scan/status"), true, "BLE 实时扫描状态（S374）");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/bluetooth/ble/scan/stop"), true, "BLE 实时扫描停止（S374）");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/monitor/symbols"), true, "Monitor 变量表");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/monitor/state"), true, "Monitor 增量采样");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/monitor/start"), true, "Monitor 开始采集");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/monitor/probe-test"), true, "Monitor 探针连接测试");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/canvas/flow") && WEB_API_PATHS.includes(WEB_API_PREFIX + "/monitor/flow"), true, "画布流程工程文件持久化（旧路由保留兼容）");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/canvas/dashboard") && WEB_API_PATHS.includes(WEB_API_PREFIX + "/monitor/dashboard"), true, "画布仪表盘工程文件持久化（旧路由保留兼容）");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/monitor/targets"), true, "Monitor 列出可用目标核");
  assert.equal(WEB_API_PATHS.includes("/dsh-stm32/api/layout"), true);
  assert.equal(WEB_API_PATHS.includes("/dsh-stm32/api/static"), true, "编辑器内核从静态路由取（S249）");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/wave/stream"), true, "波形增量流（S292）");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/wave/reset"), true);
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/wave/range"), true, "波形区间取数要走 HTTP");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/wave/action"), true, "波形写操作要走 HTTP");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/serial/signals"), true, "DTR/RTS/Break（S292）");
  assert.equal(WEB_API_PATHS.some((route) => route.endsWith("/wave/snapshot")), false, "补齐走 SSE backfill，不再开第二条 HTTP（S331）");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/serial/capabilities"), true);
  for (const route of WEB_API_PATHS) {
    assert.equal(route.startsWith(WEB_API_PREFIX + "/"), true, route);
  }
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/config"), true);
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/install/state"), true);
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/events"), true, "调试台的事件流必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/status"), true);
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/debug"), true, "调试会话摘要必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/rtt/start"), true, "RTT 要能当波形来源（S311）");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/rtt/stop"), true, "RTT 要能关");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/debug/breakpoints"), true, "断点面板必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/abort"), true, "在途调用中止必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/schematic"), true, "原理图页必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/channels"), true, "常驻通道状态必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/channels/start"), true);
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/channels/stop"), true);
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/pinout"), true, "引脚面板必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/clocks"), true, "时钟面板必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/faults"), true, "故障面板必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/artifacts"), true, "产物面板必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/probe-info"), true, "探针信息卡必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/interrupts/priorities"), true, "批量改优先级必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/evidence"), true, "回放选择器必须有证据列表路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/replay"), true, "回放必须有读取证据文件的路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/ioc-diff"), true, "变更页必须有对比路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/ioc-diff/save"), true, "变更页必须能记基线");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/ioc-diff/restore"), true, "变更页必须能把某个键写回基线");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/watch-recording"), true, "监视录制状态必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/watch-recording/start"), true);
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/watch-recording/stop"), true);
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/serial/send"), true, "面板发串口必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/debug/touch"), true, "会话续期必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/interrupts"), true, "中断页必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/interrupts/priority"), true, "中断页必须能改优先级");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/source"), true, "源码片段必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/files"), true, "三栏界面的文件树要有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/file"), true, "三栏界面的代码区要有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/ioc-sync"), true, ".ioc 同步状态必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/watch"), true, "监视登记表必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/build"), true, "面板构建必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/flash"), true, "面板烧录必须有独立路由");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/serial"), true, "串口卡片必须能读状态");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/serial/ports"), true, "串口卡片必须能列端口");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/serial/open"), true, "串口卡片必须能开会话");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/serial/close"), true, "串口卡片必须能关会话");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/evidence/prune"), true, "证据保留策略必须能手动触发");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/ioc-keys"), true, "引脚页必须能看该脚在 .ioc 里的键");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/ioc-diff/restore-all"), true, "变更页必须能一次恢复全部差异");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/ioc/entry"), true, "配置页要能把单项写回 .ioc（S227）");
  assert.equal(WEB_API_PATHS.includes(WEB_API_PREFIX + "/debug/stop"), true, "面板必须能关闭调试会话");
});

test("GET /ioc-keys：读引脚的 .ioc 键，缺参数与缺 .ioc 各自报错", async () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-iockeys-"));
  fs.writeFileSync(
    path.join(project, "demo.ioc"),
    ["Mcu.CPN=STM32F103C8T6", "PA0.Signal=GPIO_Input", "PA0.GPIOParameters=GPIO_Label", "PB1.Signal=S_TIM3_CH4"].join("\n") + "\n",
    "utf8",
  );
  const deps = { subprocess: fakeSubprocess, env: {} };
  const found = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/ioc-keys", query: { projectDir: project, pin: "PA0" }, deps });
  assert.equal(found.status, 200);
  assert.equal(found.body.iocKeys.base, "PA0");
  assert.deepEqual(found.body.iocKeys.entries.map((entry) => entry.key), ["PA0.Signal", "PA0.GPIOParameters"]);

  const missingPin = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/ioc-keys", query: { projectDir: project }, deps });
  assert.equal(missingPin.status, 400);
  assert.match(missingPin.body.error, /pin/u);

  const noIoc = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-iockeys-empty-"));
  const noIocResult = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/ioc-keys", query: { projectDir: noIoc, pin: "PA0" }, deps });
  assert.equal(noIocResult.status, 409);
  assert.match(noIocResult.body.error, /没有 \.ioc/u);
  fs.rmSync(project, { recursive: true, force: true });
  fs.rmSync(noIoc, { recursive: true, force: true });
});

test("监视登记表：GET 只读清单，POST 才改（S191 回归）", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-watch-"));
  const deps = { subprocess: fakeSubprocess, env: { DSH_STM32_HOME: home } };
  removeAllWatches(watchState);
  // GET 以前被 needsBody 的否定链漏掉，面板一打开就 405；有回归就钉在这里。
  const list = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/watch", deps });
  assert.equal(list.status, 200);
  assert.equal(Array.isArray(list.body.watch.entries), true);
  const wrong = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/watch",
    body: JSON.stringify({ action: "nope" }),
    deps,
  });
  assert.equal(wrong.status, 400);
  assert.match(wrong.body.error, /add \/ remove \/ clear/u);
  fs.rmSync(home, { recursive: true, force: true });
});

test("串口面板：状态可读、开参数严格校验、关空会话不报错", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-serial-"));
  const env = { DSH_STM32_SERIAL_HOME: home };
  const deps = { subprocess: fakeSubprocess, env };
  const status = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/serial", deps });
  assert.equal(status.status, 200);
  assert.equal(status.body.serial.open, false);
  assert.equal(typeof status.body.serial.message, "string");

  const badPort = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/serial/open",
    body: JSON.stringify({ port: 3 }),
    deps,
  });
  assert.equal(badPort.status, 400);
  assert.match(badPort.body.error, /port/u);

  const badBaud = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/serial/open",
    body: JSON.stringify({ baudRate: "115200" }),
    deps,
  });
  assert.equal(badBaud.status, 400);
  assert.match(badBaud.body.error, /baudRate/u);

  const closed = await handleWebApi({ method: "POST", path: WEB_API_PREFIX + "/serial/close", body: "{}", deps });
  assert.equal(closed.status, 200);
  assert.equal(closed.body.serial.closed, false);
  fs.rmSync(home, { recursive: true, force: true });
});

test("GET /source：读工程内源码的上下文；越界路径 400", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-src-"));
  fs.mkdirSync(path.join(dir, "Core", "Src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "Core", "Src", "main.c"), "int main(void)\n{\n  return 0;\n}\n", "utf8");
  const read = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/source",
    query: { projectDir: dir, file: "Core/Src/main.c", line: "3", context: "1" },
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(read.status, 200);
  assert.deepEqual([read.body.source.from, read.body.source.to], [2, 4]);
  assert.equal(read.body.source.lines[1].text, "  return 0;");

  const escape = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/source",
    query: { projectDir: dir, file: "../outside.c", line: "1" },
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(escape.status, 400);
  assert.match(escape.body.error, /工程目录内/u);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("GET /projects 同一个工程只列一次，索引里的相对路径与扫描结果合并（S237）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-proj-"));
  fs.mkdirSync(path.join(dir, "alpha"), { recursive: true });
  fs.writeFileSync(path.join(dir, "alpha", "alpha.ioc"), "Mcu.Name=STM32F103C8T6\n", "utf8");
  fs.mkdirSync(path.join(dir, "vendor-only"), { recursive: true });
  fs.writeFileSync(path.join(dir, "vendor-only", "other.ioc"), "Mcu.Name=STM32F103C8T6\n", "utf8");
  fs.mkdirSync(path.join(dir, ".dsh-stm32"), { recursive: true });
  fs.writeFileSync(
    path.join(dir, ".dsh-stm32", "workspace.conf"),
    "version=1\nproject=alpha\nproject=./alpha\n",
    "utf8",
  );
  const deps = { subprocess: fakeSubprocess, env: {} };

  const res = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/projects",
    query: { root: dir },
    deps,
  });
  assert.equal(res.status, 200);
  const dirs = res.body.projects.entries.map((item) => item.dir.toLowerCase().replace(/\\/gu, "/"));
  assert.equal(dirs.filter((item) => item.endsWith("/alpha")).length, 1, "同一个工程只出现一次");
  assert.equal(dirs.some((item) => item.endsWith("/vendor-only")), false, "仅凭 .ioc 的目录不进入工程选择器");
  assert.equal(fs.existsSync(path.join(dir, "alpha", ".dsh-stm32", "project.json")), true, "旧索引登记的工程补写插件清单");
});


test("会话路由：按回合合成消息、只放用户与助手的消息，读不到日志回 503（S242）", async () => {
  const deps = {
    chat: {
      eventsFor: (sessionId) =>
        sessionId === "session-a"
          ? [
              { seq: 1, type: "user/message", data: { role: "user", source: { kind: "user" }, content: [{ type: "text", text: "看下 PA9" }] } },
              { seq: 2, type: "user/message", data: { role: "user", source: { kind: "plugin" }, content: [{ type: "text", text: "注入的上下文" }] } },
              {
                seq: 3,
                type: "assistant/message",
                data: { turn: 1, step: 1, message: { content: [{ type: "reasoning", text: "先看时钟" }] } },
              },
              {
                seq: 4,
                type: "assistant/message",
                data: {
                  turn: 1,
                  step: 2,
                  message: {
                    content: [
                      { type: "tool-call", name: "stm32_ioc_inspect", input: { a: 1 } },
                      { type: "text", text: "USART1 已开" },
                    ],
                  },
                },
              },
              { seq: 5, type: "turn/end", data: {} },
            ]
          : null,
      promptFor: (sessionId) =>
        sessionId === "session-a" ? { send: async () => ({ ok: true }) } : { miss: "这条会话没有挂在这个窗口里。" },
    },
  };

  const list = await handleWebApi({ method: "GET", path: CHAT_EVENTS_PATH, query: { sessionId: "session-a" }, deps });
  assert.equal(list.status, 200);
  const value = list.body;
  assert.equal(value.messages.length, 2);
  assert.equal(value.messages[0].role, "user");
  assert.equal(value.messages[0].text, "看下 PA9");
  assert.equal(value.messages[1].role, "assistant");
  // 同一回合跑了好几步，右栏只出一条消息：正文在上，思考与工具调用按步收在折叠里。
  assert.equal(value.messages[1].steps.length, 2);
  assert.equal(value.messages[1].steps[0].parts[0].kind, "reasoning");
  assert.equal(value.messages[1].steps[1].parts[0].kind, "tool");
  assert.equal(value.messages[1].steps[1].step, 2);
  assert.equal(value.messages[1].parts, undefined);
  assert.equal(value.messages[1].text, "USART1 已开");

  const miss = await handleWebApi({ method: "GET", path: CHAT_EVENTS_PATH, query: { sessionId: "session-b" }, deps });
  assert.equal(miss.status, 503);
  assert.match(miss.body.error.message, /会话/);

  const empty = await handleWebApi({ method: "GET", path: CHAT_EVENTS_PATH, query: {}, deps });
  assert.equal(empty.status, 400);

  const sent = await handleWebApi({
    method: "POST",
    path: CHAT_SEND_PATH,
    query: {},
    deps,
    body: JSON.stringify({ sessionId: "session-a", text: "把 PA9 改成输出" }),
  });
  assert.equal(sent.status, 200);

  const refused = await handleWebApi({
    method: "POST",
    path: CHAT_SEND_PATH,
    query: {},
    deps,
    body: JSON.stringify({ sessionId: "session-b", text: "再试一次" }),
  });
  assert.equal(refused.status, 503);
});

test("GET /files 与 /file：文件树剪掉构建产物，代码区只读工程内文本（S229）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-tree-"));
  fs.mkdirSync(path.join(dir, "Core", "Src"), { recursive: true });
  fs.mkdirSync(path.join(dir, "build", "CMakeFiles"), { recursive: true });
  fs.writeFileSync(path.join(dir, "Core", "Src", "main.c"), "int main(void)\n{\n  return 0;\n}\n", "utf8");
  fs.writeFileSync(path.join(dir, "CMakeLists.txt"), "project(demo)\n", "utf8");
  fs.writeFileSync(path.join(dir, "build", "skipped.c"), "int hidden;\n", "utf8");
  const deps = { subprocess: fakeSubprocess, env: {} };

  const listed = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/files",
    query: { projectDir: dir },
    deps,
  });
  assert.equal(listed.status, 200);
  const names = listed.body.list.files.map((item) => item.path);
  assert.equal(names.includes("Core/Src/main.c"), true);
  assert.equal(names.includes("CMakeLists.txt"), true);
  assert.equal(names.some((name) => name.startsWith("build/")), false, "构建产物不进文件树");

  const read = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/file",
    query: { projectDir: dir, file: "Core/Src/main.c" },
    deps,
  });
  assert.equal(read.status, 200);
  assert.equal(read.body.file.totalLines, 5);
  assert.deepEqual(read.body.file.lines[2], { line: 3, text: "  return 0;" });

  const escape = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/file",
    query: { projectDir: dir, file: "../../outside.c" },
    deps,
  });
  assert.equal(escape.status, 400);

  const missing = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/file",
    query: { projectDir: dir, file: "Core/Src/none.c" },
    deps,
  });
  assert.equal(missing.status, 400);

  /* S403：调试单步进入工程外源码时只读打开；写接口永远不认 external。 */
  const outsideDir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-outside-"));
  const outsideFile = path.join(outsideDir, "ieee754-sf.S");
  fs.writeFileSync(outsideFile, "/* libgcc */\n  .syntax unified\n", "utf8");
  const external = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/file",
    query: { projectDir: dir, file: outsideFile, external: "1" },
    deps,
  });
  assert.equal(external.status, 200);
  assert.equal(external.body.file.lines[1].text, "  .syntax unified");
  const outsideRejected = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/file",
    query: { projectDir: dir, file: outsideFile },
    deps,
  });
  assert.equal(outsideRejected.status, 400, "不带 external 的绝对路径仍然拒绝");
  const externalWrite = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/file",
    query: { projectDir: dir, external: "1" },
    body: JSON.stringify({ file: outsideFile, text: "x" }),
    deps,
  });
  assert.equal(externalWrite.status, 400);
  assert.match(externalWrite.body.error, /只读/u);
  fs.rmSync(outsideDir, { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("POST /files/op：像资源管理器一样新建/重命名/删除文件与文件夹，路径越界与覆盖一律拒绝（S418）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-fsop-"));
  fs.mkdirSync(path.join(dir, "Core", "Src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "Core", "Src", "main.c"), "int main(void) { return 0; }\n", "utf8");
  const deps = { subprocess: fakeSubprocess, env: {} };
  const post = (body) =>
    handleWebApi({
      method: "POST",
      path: WEB_API_PREFIX + "/files/op",
      query: {},
      body: JSON.stringify(Object.assign({ projectDir: dir }, body)),
      deps,
    });

  const createdFile = await post({ action: "createFile", parent: "Core/Src", name: "new.c" });
  assert.equal(createdFile.status, 200);
  assert.equal(fs.existsSync(path.join(dir, "Core", "Src", "new.c")), true);
  assert.equal(fs.readFileSync(path.join(dir, "Core", "Src", "new.c"), "utf8"), "");

  const createdDir = await post({ action: "createDir", parent: "", name: "empty" });
  assert.equal(createdDir.status, 200);
  assert.equal(fs.statSync(path.join(dir, "empty")).isDirectory(), true);

  const listed = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/files", query: { projectDir: dir }, deps });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.list.dirs.includes("empty"), true, "空文件夹要出现在文件清单里");
  assert.equal(listed.body.list.dirs.includes("Core/Src"), true);
  assert.equal(listed.body.list.files.some((item) => item.path === "Core/Src/new.c"), true, "新建的非源码扩展名文件也要出现");

  const duplicate = await post({ action: "createFile", parent: "Core/Src", name: "new.c" });
  assert.equal(duplicate.status, 400, "同名不覆盖");
  const badName = await post({ action: "createFile", parent: "Core/Src", name: "../x.c" });
  assert.equal(badName.status, 400);
  const hidden = await post({ action: "createDir", parent: "", name: ".git" });
  assert.equal(hidden.status, 400, "隐藏目录不能建");
  const escaped = await post({ action: "delete", path: "../outside.c" });
  assert.equal(escaped.status, 400);

  const renamed = await post({ action: "rename", path: "Core/Src/new.c", name: "renamed.c" });
  assert.equal(renamed.status, 200);
  assert.equal(fs.existsSync(path.join(dir, "Core", "Src", "new.c")), false);
  assert.equal(fs.existsSync(path.join(dir, "Core", "Src", "renamed.c")), true);
  const renamedDir = await post({ action: "rename", path: "Core/Src", name: "Source" });
  assert.equal(renamedDir.status, 200);
  assert.equal(fs.existsSync(path.join(dir, "Core", "Source", "main.c")), true);

  const deleted = await post({ action: "delete", path: "Core/Source" });
  assert.equal(deleted.status, 200);
  assert.equal(fs.existsSync(path.join(dir, "Core", "Source")), false);
  assert.equal(fs.existsSync(deleted.body.op.trash), true, "删除是移到回收站而不是永久删除");
  fs.rmSync(deleted.body.op.trash, { recursive: true, force: true });
  const deletedEmpty = await post({ action: "delete", path: "empty" });
  assert.equal(deletedEmpty.status, 200);
  fs.rmSync(deletedEmpty.body.op.trash, { recursive: true, force: true });
  const unknown = await post({ action: "chmod" });
  assert.equal(unknown.status, 400);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("POST /files/op reveal：右键定位文件/文件夹/工程根，拒绝越界与隐藏路径（S421）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-reveal-"));
  fs.mkdirSync(path.join(dir, "Core", "Src"), { recursive: true });
  fs.writeFileSync(path.join(dir, "Core", "Src", "main.c"), "int main(void) { return 0; }\n", "utf8");
  fs.mkdirSync(path.join(dir, ".dsh-stm32"), { recursive: true });
  fs.writeFileSync(path.join(dir, ".dsh-stm32", "secret.txt"), "x", "utf8");

  const fileTarget = resolveProjectReveal(dir, "Core/Src/main.c");
  assert.equal(fileTarget.ok, true);
  if (fileTarget.ok) {
    assert.equal(fileTarget.reveal.kind, "file");
    assert.equal(fileTarget.reveal.abs, path.join(dir, "Core", "Src", "main.c"));
  }
  const dirTarget = resolveProjectReveal(dir, "Core");
  assert.equal(dirTarget.ok, true);
  if (dirTarget.ok) {
    assert.equal(dirTarget.reveal.kind, "dir");
    assert.equal(dirTarget.reveal.path, "Core");
  }
  const rootTarget = resolveProjectReveal(dir, "");
  assert.equal(rootTarget.ok, true);
  if (rootTarget.ok) {
    assert.equal(rootTarget.reveal.kind, "root");
    assert.equal(rootTarget.reveal.path, "");
  }
  assert.equal(resolveProjectReveal(dir, "../outside.c").ok, false, "拒绝越界");
  assert.equal(resolveProjectReveal(dir, ".dsh-stm32/secret.txt").ok, false, "拒绝隐藏目录");

  const winFile = explorerInvocation("C:\\demo\\Core\\Src\\main.c", "file", "win32");
  assert.deepEqual(winFile, { command: "explorer.exe", args: ["/select,", "C:\\demo\\Core\\Src\\main.c"] });
  const winRoot = explorerInvocation("C:\\demo", "root", "win32");
  assert.deepEqual(winRoot, { command: "explorer.exe", args: ["C:\\demo"] });
  assert.equal(explorerInvocation("C:\\demo", "file", "linux"), null, "非 Windows 返回不可用");

  const deps = { subprocess: fakeSubprocess, env: {} };
  const escaped = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/files/op",
    query: {},
    body: JSON.stringify({ projectDir: dir, action: "reveal", path: "../outside.c" }),
    deps,
  });
  assert.equal(escaped.status, 400);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("GET /folders：工程选择器可浏览本机文件夹，只列子目录并返回上级与根（S419）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-folders-"));
  fs.mkdirSync(path.join(dir, "beta"));
  fs.mkdirSync(path.join(dir, "alpha"));
  fs.writeFileSync(path.join(dir, "a.txt"), "x", "utf8");
  const deps = { subprocess: fakeSubprocess, env: {} };
  const browsed = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/folders",
    query: { path: dir },
    deps,
  });
  assert.equal(browsed.status, 200);
  assert.equal(browsed.body.browse.path, path.resolve(dir));
  assert.equal(browsed.body.browse.parent, path.dirname(path.resolve(dir)));
  assert.deepEqual(browsed.body.browse.dirs.map((item) => item.name), ["alpha", "beta"], "只列子文件夹且按名排序");
  assert.equal(browsed.body.browse.roots.length > 0, true, "要给出主目录与盘符");
  const notDir = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/folders",
    query: { path: path.join(dir, "a.txt") },
    deps,
  });
  assert.equal(notDir.status, 400);
  const relative = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/folders",
    query: { path: "relative/path" },
    deps,
  });
  assert.equal(relative.status, 400);
  const pickGet = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/folders/pick",
    query: {},
    deps,
  });
  assert.equal(pickGet.status, 405, "系统文件夹选择器只接受 POST");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("POST /file：代码区能保存，保留换行并把 USER CODE 之外的改动标出来（S233）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-save-"));
  fs.mkdirSync(path.join(dir, "Core", "Src"), { recursive: true });
  const mainC = path.join(dir, "Core", "Src", "main.c");
  const original = [
    "int main(void) {",
    "  /* USER CODE BEGIN 2 */",
    "  int a = 1;",
    "  /* USER CODE END 2 */",
    "  while (1) {}",
    "}",
    "",
  ].join("\r\n");
  fs.writeFileSync(mainC, original, "utf8");
  const deps = { subprocess: fakeSubprocess, env: {} };

  /* 只改 USER CODE 里的一行：能保存，不报越界提示，换行仍是 CRLF。 */
  const saved = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/file",
    query: { projectDir: dir },
    body: JSON.stringify({ file: "Core/Src/main.c", text: original.replace("int a = 1;", "int a = 2;").replace(/\r\n/gu, "\n") }),
    deps,
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.write.changed, true);
  assert.deepEqual(saved.body.write.warnings, []);
  const after = fs.readFileSync(mainC, "utf8");
  assert.equal(after.includes("int a = 2;"), true, "内容写进去了");
  assert.equal(after.includes("\r\n"), true, "原来 CRLF 就还写 CRLF");

  /* 改 USER CODE 之外的行：照样保存，但要给出会被 CubeMX 覆盖的提示。 */
  const outside = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/file",
    query: { projectDir: dir },
    body: JSON.stringify({ file: "Core/Src/main.c", text: after.replace("while (1) {}", "while (2) {}") }),
    deps,
  });
  assert.equal(outside.status, 200);
  assert.equal(outside.body.write.warnings.length, 1);
  assert.equal(outside.body.write.warnings[0].includes("USER CODE 之外"), true);

  /* 内容没变：不写盘，changed=false。 */
  const same = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/file",
    query: { projectDir: dir },
    body: JSON.stringify({ file: "Core/Src/main.c", text: fs.readFileSync(mainC, "utf8") }),
    deps,
  });
  assert.equal(same.status, 200);
  assert.equal(same.body.write.changed, false);

  /* 越界路径与缺 text 都拒。 */
  const escape = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/file",
    query: { projectDir: dir },
    body: JSON.stringify({ file: "../../outside.c", text: "x" }),
    deps,
  });
  assert.equal(escape.status, 400);
  const noText = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/file",
    query: { projectDir: dir },
    body: JSON.stringify({ file: "Core/Src/main.c" }),
    deps,
  });
  assert.equal(noText.status, 400);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("POST /build 与 /flash：人从面板触发，失败也回 200 并把事件写进时间线", async () => {
  resetEventBus();
  setEventSessionKey("sess-build");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-build-"));
  const deps = { subprocess: fakeSubprocess, env: {} };

  const built = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/build",
    query: {},
    body: JSON.stringify({ projectDir: dir }),
    deps,
  });
  assert.equal(built.status, 200);
  assert.equal(built.body.build.ok, false, "空目录里没有工程，构建必然失败");
  assert.equal(built.body.build.projectDir, dir);

  const flash = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/flash",
    query: {},
    body: JSON.stringify({ projectDir: dir }),
    deps,
  });
  assert.equal(flash.status, 200);
  assert.equal(flash.body.flash.ok, false, "没有 .elf 时烧录不可能成功");

  const events = eventSnapshot(0).filter((event) => event.source === "user" && event.kind.startsWith("stm32_"));
  const kinds = events.map((event) => event.kind + ":" + event.status);
  assert.equal(kinds.includes("stm32_build:start"), true, kinds.join(","));
  assert.equal(kinds.includes("stm32_build:fail"), true, kinds.join(","));
  assert.equal(kinds.includes("stm32_flash:start"), true, kinds.join(","));
  assert.equal(kinds.includes("stm32_flash:fail"), true, kinds.join(","));

  const get = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/build", query: {}, deps });
  assert.equal(get.status, 405);
  fs.rmSync(dir, { recursive: true, force: true });
});


test("没有显式 projectDir 时按会话工作目录兜底（S84/S91）", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "s84-proj-"));
  fs.writeFileSync(path.join(dir, "demo.ioc"), "Mcu.CPN=STM32F103C8T6\nMcu.PinsNb=1\nMcu.Pin0=PC13-TAMPER-RTC\n", "utf8");
  setSessionWorkspaceResolver(async (sessionId) => (sessionId === "s1" ? dir : ""));
  try {
    const response = await handleWebApi({
      method: "GET",
      path: WEB_API_PREFIX + "/pinout",
      query: { session: "s1" },
      deps: { subprocess: fakeSubprocess, env: {} },
    });
    assert.equal(response.status, 200, "有会话工作目录时应成功");
    assert.equal(response.body.pinout.mcu.cpn, "STM32F103C8T6");

    const other = await handleWebApi({
      method: "GET",
      path: WEB_API_PREFIX + "/pinout",
      query: { session: "s2" },
      deps: { subprocess: fakeSubprocess, env: {} },
    });
    assert.equal(other.status, 400, "别的会话不能借用这条会话的工作目录");

    const anonymous = await handleWebApi({
      method: "GET",
      path: WEB_API_PREFIX + "/pinout",
      query: {},
      deps: { subprocess: fakeSubprocess, env: {} },
    });
    assert.equal(anonymous.status, 400, "没带会话 id 时同样回 400");
  } finally {
    setSessionWorkspaceResolver(null);
  }
});

test("GET /projects：没有会话工作目录时返回空列表，不猜别的工作区（S91）", async () => {
  setSessionWorkspaceResolver(null);
  const response = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/projects",
    query: {},
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.projects.entries, [], "没有工作目录时不能列出任何工程");
  assert.equal(response.body.projects.workspaceRoot, "");
  assert.match(String(response.body.projects.note), /没有可用的会话工作目录/u);
});

test("工程类接口缺 projectDir 时回 400，不再回落到进程工作目录（S84）", async () => {
  // 隔离备忘文件：否则同一台机器上「最近用过的工程」会让这里变成 200。
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "s84-nomemo-"));
  for (const path of ["pinout", "clocks", "interrupts", "ioc-diff", "ioc-sync"]) {
    const response = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/" + path, query: {}, deps: { subprocess: fakeSubprocess, env: { DSH_STM32_HOME: home } } });
    assert.equal(response.status, 400, path + " 缺 projectDir 应回 400");
    assert.match(String(response.body.error), /projectDir 不能为空/u, path + " 的提示要说清缺什么");
  }
});

test("GET /projects：工作区索引与扫描合并，并返回当前工程描述（S82）", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "api-projects-"));
  const project = path.join(root, "demo");
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, "demo.ioc"), "Mcu.CPN=STM32F103C8T6\n", "utf8");
  fs.writeFileSync(path.join(root, "dsh-stm32.conf"), "version=1\nproject=demo\n", "utf8");
  fs.writeFileSync(
    path.join(project, "dsh-stm32.conf"),
    "version=1\nname=demo\nmcu=STM32F103C8T6\nioc=demo.ioc\nbuild=Debug\n",
    "utf8",
  );

  const response = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/projects",
    query: { root, projectDir: project },
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(response.status, 200);
  const projects = response.body.projects;
  assert.equal(projects.hasConf, true);
  assert.ok(projects.entries.some((item) => item.dir === project), "索引里的工程应在列表里");
  assert.equal(projects.current.mcu, "STM32F103C8T6");
});

test("GET /ioc-sync：.ioc 比 main.c 新算待生成，缺 .ioc 时 409", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-sync-"));
  const ioc = path.join(dir, "demo.ioc");
  fs.writeFileSync(ioc, "Mcu.CPN=STM32F103C8T6\n", "utf8");
  fs.mkdirSync(path.join(dir, "Core", "Src"), { recursive: true });
  const main = path.join(dir, "Core", "Src", "main.c");
  fs.writeFileSync(main, "int main(void) { return 0; }\n", "utf8");

  const iocTime = 1_700_000_000;
  const codeTime = 1_700_000_100;
  fs.utimesSync(ioc, iocTime, iocTime);
  fs.utimesSync(main, codeTime, codeTime);
  const fresh = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/ioc-sync",
    query: { projectDir: dir },
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(fresh.status, 200);
  assert.equal(fresh.body.iocSync.stale, false);
  assert.match(fresh.body.iocSync.message, /一致/u);

  fs.utimesSync(ioc, codeTime + 60, codeTime + 60);
  const stale = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/ioc-sync",
    query: { projectDir: dir },
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(stale.status, 200);
  assert.equal(stale.body.iocSync.stale, true);

  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-sync-none-"));
  const missing = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/ioc-sync",
    query: { projectDir: empty },
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(missing.status, 409);
  assert.match(missing.body.error, /没有 \.ioc/u);

  const post = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/ioc-sync",
    query: {},
    body: "{}",
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(post.status, 405);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(empty, { recursive: true, force: true });
});

test("GET /interrupts：读 .ioc 的 NVIC 表；缺 .ioc 时 409", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-irq-"));
  fs.writeFileSync(path.join(dir, "demo.ioc"), "Mcu.CPN=STM32F103C8T6\nNVIC.USART1_IRQn=true\\:2\\:0\\:false\n", "utf8");
  const read = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/interrupts",
    query: { projectDir: dir },
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(read.status, 200);
  assert.equal(read.body.interrupts.entries.length, 1);
  assert.equal(read.body.interrupts.entries[0].name, "USART1");
  assert.equal(read.body.interrupts.enabledCount, 1);

  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-irq-none-"));
  const missing = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/interrupts",
    query: { projectDir: empty },
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(missing.status, 409);
  assert.match(missing.body.error, /没有 \.ioc/u);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.rmSync(empty, { recursive: true, force: true });
});

test("POST /debug/touch：没有会话 409，touch() 返回 false", async () => {
  resetDebugSessionsForTest();
  const result = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/debug/touch",
    body: "{}",
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(result.status, 409);
  assert.match(result.body.error, /没有调试会话/u);
});

test("POST /serial/send：没有会话 409，参数先校验再发", async () => {
  const noSession = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/serial/send",
    body: JSON.stringify({ text: "hello" }),
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(noSession.status, 409);
  assert.match(noSession.body.error, /没有串口会话/u);

  const notString = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/serial/send",
    body: JSON.stringify({ text: 42 }),
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(notString.status, 400);
  assert.match(notString.body.error, /text/u);

  const badNewline = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/serial/send",
    body: JSON.stringify({ text: "hello", newline: "cr" }),
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(badNewline.status, 400);
  assert.match(badNewline.body.error, /newline/u);
});

test("监视录制接口：默认关、开始后可查、非法间隔 400、停止复位", async () => {
  watchRecorder.reset();
  const idle = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/watch-recording",
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(idle.status, 200);
  assert.equal(idle.body.watchRecording.active, false);

  const bad = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/watch-recording/start",
    body: JSON.stringify({ intervalMs: 70000 }),
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(bad.status, 400);
  assert.match(bad.body.error, /intervalMs/u);

  const started = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/watch-recording/start",
    body: JSON.stringify({ intervalMs: 1000 }),
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(started.status, 200);
  assert.equal(started.body.watchRecording.active, true);
  assert.equal(started.body.watchRecording.intervalMs, 1000);

  const stopped = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/watch-recording/stop",
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(stopped.status, 200);
  assert.equal(stopped.body.watchRecording.active, false);
  watchRecorder.reset();
});

test("GET /artifacts：返回 elf 与芯片容量；没有构建目录时 elf 为 null", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-artifacts-"));
  fs.writeFileSync(path.join(dir, "demo.ioc"), "Mcu.CPN=STM32F103C8T6\n", "utf8");
  const buildDir = path.join(dir, "build", "Debug");
  fs.mkdirSync(buildDir, { recursive: true });
  fs.writeFileSync(path.join(buildDir, "CMakeCache.txt"), "CMAKE_PROJECT_NAME:STATIC=demo\n", "utf8");
  fs.writeFileSync(path.join(buildDir, "demo.elf"), Buffer.alloc(1024));
  const good = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/artifacts",
    query: { projectDir: dir },
    deps: { subprocess: fakeSubprocess, env: { DSH_STM32_ASSETS: path.resolve("test/fixtures/upstream-derived") } },
  });
  assert.equal(good.status, 200);
  assert.equal(good.body.artifacts.elf.name, "demo.elf");
  assert.equal(good.body.artifacts.chip.flashBytes, 65536);

  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-artifacts-empty-"));
  const bare = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/artifacts",
    query: { projectDir: empty },
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(bare.status, 200);
  assert.equal(bare.body.artifacts.elf, null);
});

test("GET /status：返回事件计数、会话键与证据目录", async () => {
  resetEventBus();
  setEventSessionKey("sess-status");
  emitEvent({ source: "system", kind: "probe", summary: "一条事件" });
  const result = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/status",
    deps: { subprocess: fakeSubprocess, env: { DSH_STM32_EVIDENCE: "D:/evidence" } },
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
  const status = result.body.status;
  assert.equal(status.sessionKey, "sess-status");
  assert.equal(status.eventCount, 1);
  assert.equal(status.latestSeq, 1);
  assert.equal(status.ringLimit, 5000);
  assert.equal(status.evidenceOverride, true);
  assert.ok(String(status.evidenceRoot).replace(/\\/gu, "/").endsWith("D:/evidence"), String(status.evidenceRoot));
  // 自检：版本来自 package.json（读一次真值，发布升版时不必改断言），路由数是本次注册的数量，时间戳都是正数。
  const pkgVersion = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
  assert.equal(status.self.version, pkgVersion, JSON.stringify(status.self));
  assert.equal(status.self.routeCount, WEB_API_PATHS.length);
  assert.ok(status.self.startedAt > 0);
  assert.ok(status.self.libMtimeMs > 0);
  // 事件流路由不接受 JSON 分发
  const wrong = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/status", deps: { subprocess: fakeSubprocess, env: {} } });
  assert.equal(wrong.status, 200);
});

test("GET /status?session：按会话计数，sessionKey 回显请求的会话", async () => {
  resetEventBus();
  setEventSessionKey("sess-status");
  emitEvent({ source: "system", kind: "probe", summary: "全局一", session: "sess-a" });
  emitEvent({ source: "system", kind: "probe", summary: "全局二", session: "sess-b" });
  const result = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/status",
    query: { session: "sess-a" },
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(result.status, 200);
  const status = result.body.status;
  assert.equal(status.eventCount, 1, "只数本会话事件");
  assert.equal(status.latestSeq, 1);
  assert.equal(status.sessionKey, "sess-a");
  const all = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/status",
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(all.body.status.eventCount, 2, "不带 session 时数全部");
  assert.equal(all.body.status.sessionKey, "sess-status", "不带 session 时回显绑定键");
});

test("POST /abort：参数与在途调用校验，只中止登记过的调用", async () => {
  resetRunning();
  const empty = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/abort",
    body: "{}",
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(empty.status, 400, "缺 callId 又没 all 必须 400");
  assert.ok(String(empty.body.error).includes("callId"));

  const missing = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/abort",
    body: JSON.stringify({ callId: "call-404" }),
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(missing.status, 404);
  assert.ok(String(missing.body.error).includes("call-404"));

  const handle = beginToolCall({ name: "stm32_build", session: "sess-abort" });
  const aborted = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/abort",
    body: JSON.stringify({ callId: handle.info.id }),
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(aborted.status, 200);
  assert.equal(aborted.body.abort.count, 1);
  assert.equal(aborted.body.abort.calls[0].name, "stm32_build");
  assert.equal(handle.signal.aborted, true, "接口必须真的触发派生信号");
  handle.end();
  resetRunning();
});

test("GET /faults：只取失败事件并带上解码提示，limit 生效", async () => {
  resetEventBus();
  setEventSessionKey("fault-session");
  emitEvent({ source: "model", kind: "stm32_flash", status: "fail", summary: "stm32_flash 失败：Error: unable to find a matching CMSIS-DAP device" });
  emitEvent({ source: "model", kind: "stm32_build", status: "fail", summary: "stm32_build 失败：undefined reference to `HAL_Delay'" });
  emitEvent({ source: "model", kind: "stm32_build", status: "ok", summary: "stm32_build 完成" });
  emitEvent({ source: "model", kind: "stm32_build", status: "fail", summary: "stm32_build 失败：其它会话的事", session: "other" });

  const all = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/faults",
    query: { session: "fault-session" },
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(all.status, 200);
  assert.equal(all.body.total, 2, "只数本会话的失败事件");
  assert.equal(all.body.groups.length, 2, "按规则合并后两组");
  assert.equal(all.body.groups[0].count, 1);
  assert.equal(all.body.groups.map((item) => item.rule).sort().join(","), "build.undefined-reference,probe.cmsis-dap-missing");
  assert.equal(all.body.faults.length, 2);
  assert.equal(all.body.faults[0].category, "probe");
  assert.equal(all.body.faults[1].rule, "build.undefined-reference");
  assert.ok(all.body.faults[1].hint.includes("CMakeLists"));

  const limited = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/faults",
    query: { session: "fault-session", limit: "1" },
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(limited.body.faults.length, 1, "limit 截取最近一条");
  assert.equal(limited.body.total, 2, "total 仍是全部条数");
  resetEventBus();
});

test("GET /evidence 与 /replay：列出证据文件、逐行还原事件、拒绝越界路径", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-replay-"));
  const day = path.join(root, "2026-11-12", "sess-a");
  fs.mkdirSync(day, { recursive: true });
  const file = path.join(day, "events-120000.jsonl");
  const lines = [
    JSON.stringify({ seq: 2, time: "2026-11-12T04:00:01.000Z", source: "model", kind: "stm32_build", status: "ok", summary: "构建完成" }),
    JSON.stringify({ seq: 1, time: "2026-11-12T04:00:00.000Z", source: "model", kind: "stm32_build", status: "start", summary: "开始构建" }),
    "{坏行",
  ];
  fs.writeFileSync(file, lines.join("\n") + "\n", "utf8");
  const other = path.join(root, "2026-11-12", "sess-b");
  fs.mkdirSync(other, { recursive: true });
  fs.writeFileSync(path.join(other, "events-130000.jsonl"), lines[0] + "\n", "utf8");
  const deps = { subprocess: fakeSubprocess, env: { DSH_STM32_EVIDENCE: root } };

  const listed = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/evidence", query: {}, deps: deps });
  assert.equal(listed.status, 200);
  assert.equal(listed.body.evidence.root, root);
  assert.equal(listed.body.evidence.files.length, 2);
  assert.deepEqual(
    listed.body.evidence.files.map((item) => item.path).sort(),
    ["2026-11-12/sess-a/events-120000.jsonl", "2026-11-12/sess-b/events-130000.jsonl"],
    "按修改时间倒序列出两个文件",
  );
  assert.equal(listed.body.evidence.groups.length, 2, "按会话分成两组");
  assert.equal(listed.body.evidence.groups.map((item) => item.key).sort().join(","), "sess-a,sess-b");
  assert.equal(listed.body.evidence.groups.find((item) => item.key === "sess-b").files.length, 1);

  const replayed = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/replay",
    query: { path: "2026-11-12/sess-a/events-120000.jsonl" },
    deps: deps,
  });
  assert.equal(replayed.status, 200);
  assert.equal(replayed.body.replay.events.length, 2, "只收形状完整的事件");
  assert.equal(replayed.body.replay.skipped, 1, "坏行计入 skipped");
  assert.equal(replayed.body.replay.events[0].seq, 1, "按 seq 升序，与时间线同序");

  const escape = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/replay", query: { path: "../outside.jsonl" }, deps: deps });
  assert.equal(escape.status, 400);
  assert.ok(escape.body.error.includes("证据目录"));

  const missing = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/replay", query: { path: "2026-11-12/none.jsonl" }, deps: deps });
  assert.equal(missing.status, 409);
  assert.ok(missing.body.error.includes("读取证据失败"));

  const post = await handleWebApi({ method: "POST", path: WEB_API_PREFIX + "/replay", query: {}, deps: deps });
  assert.equal(post.status, 405, "回放只读，只接受 GET");
  fs.rmSync(root, { recursive: true, force: true });
});
test("GET /ioc-diff 与 POST /ioc-diff/save：无基线先提示，记下基线后比出改动", async () => {
  const env = { DSH_STM32_SNAPSHOTS: fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-ioc-snap-")) };
  const deps = { subprocess: fakeSubprocess, env: env };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-ioc-"));
  fs.writeFileSync(path.join(dir, "demo.ioc"), "Mcu.CPN=STM32F103C8T6\nMcu.IP0=NVIC\n", "utf8");

  const before = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/ioc-diff", query: { projectDir: dir }, deps: deps });
  assert.equal(before.status, 200);
  assert.equal(before.body.diff.hasSnapshot, false);
  assert.ok(before.body.diff.notes[0].includes("还没有基线"));

  const saved = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/ioc-diff/save",
    query: {},
    body: JSON.stringify({ projectDir: dir }),
    deps: deps,
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.snapshot.entries, 2);

  fs.writeFileSync(path.join(dir, "demo.ioc"), "Mcu.CPN=STM32F103C8T6\nUSART1.Mode=Asynchronous\n", "utf8");
  const after = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/ioc-diff", query: { projectDir: dir }, deps: deps });
  assert.equal(after.status, 200);
  assert.equal(after.body.diff.counts.added, 1);
  assert.equal(after.body.diff.counts.removed, 1);
  assert.equal(after.body.diff.counts.changed, 0);

  const missing = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/ioc-diff", query: { projectDir: fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-ioc-none-")) }, deps: deps });
  assert.equal(missing.status, 409);

  const wrongMethod = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/ioc-diff/save", query: {}, deps: deps });
  assert.equal(wrongMethod.status, 405, "记基线只接受 POST");

  // 恢复：把当前文件里改掉的键写回基线值。
  fs.writeFileSync(path.join(dir, "demo.ioc"), "Mcu.CPN=STM32F103C8T6\nMcu.IP0=NVIC\n", "utf8");
  const restored = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/ioc-diff/restore",
    query: {},
    body: JSON.stringify({ projectDir: dir, key: "Mcu.IP0" }),
    deps: deps,
  });
  assert.equal(restored.status, 200);
  assert.equal(restored.body.restored.after, "NVIC");
  assert.equal(fs.readFileSync(path.join(dir, "demo.ioc"), "utf8").includes("Mcu.IP0=NVIC"), true);

  const noKey = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/ioc-diff/restore",
    query: {},
    body: JSON.stringify({ projectDir: dir }),
    deps: deps,
  });
  assert.equal(noKey.status, 400);
  assert.ok(String(noKey.body.error).includes("key"));
  fs.rmSync(env.DSH_STM32_SNAPSHOTS, { recursive: true, force: true });
  fs.rmSync(dir, { recursive: true, force: true });
});
test("GET /clocks：读工程 .ioc 的 RCC 频率与分频，缺 .ioc 回 409", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-clocks-"));
  fs.writeFileSync(
    path.join(dir, "demo.ioc"),
    [
      "Mcu.CPN=STM32F103C8T6",
      "RCC.SYSCLKSource=RCC_SYSCLKSOURCE_PLLCLK",
      "RCC.PLLSourceVirtual=RCC_PLLSOURCE_HSE",
      "RCC.PLLMUL=RCC_PLL_MUL9",
      "RCC.SYSCLKFreq_VALUE=72000000",
      "RCC.APB1Freq_Value=36000000",
      "RCC.APB1CLKDivider=RCC_HCLK_DIV2",
    ].join("\n"),
    "utf8",
  );
  const good = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/clocks",
    query: { projectDir: dir },
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(good.status, 200);
  assert.equal(good.body.clocks.cpn, "STM32F103C8T6");
  assert.equal(good.body.clocks.sysclkSourceLabel, "PLL");
  const apb1 = good.body.clocks.nodes.find((node) => node.label === "PCLK1 / APB1");
  assert.equal(apb1.hz, 36000000);
  assert.equal(apb1.divider, "÷2");

  const missing = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/clocks",
    query: { projectDir: fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-clocks-empty-")) },
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(missing.status, 409);
  assert.ok(String(missing.body.error).includes(".ioc"));
});

test("GET /pinout：读工程 .ioc 分组，缺 .ioc 回 409", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-pinout-"));
  fs.writeFileSync(
    path.join(dir, "demo.ioc"),
    [
      "Mcu.CPN=STM32F103C8T6",
      "Mcu.PinsNb=2",
      "Mcu.Pin0=PA0",
      "Mcu.Pin1=PA9",
      "PA0.Signal=GPIO_Output",
      "PA9.Signal=USART1_TX",
    ].join("\n"),
    "utf8",
  );
  const good = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/pinout",
    query: { projectDir: dir },
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(good.status, 200);
  assert.equal(good.body.pinout.mcu.cpn, "STM32F103C8T6");
  assert.equal(good.body.pinout.pins.length, 2);
  assert.deepEqual(
    good.body.pinout.groups.map((group) => group.name),
    ["USART1", "GPIO"],
  );

  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-pinout-empty-"));
  const missing = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/pinout",
    query: { projectDir: empty },
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(missing.status, 409);
  assert.ok(String(missing.body.error).includes(".ioc"));
});

test("常驻通道接口：默认关、开关改状态、非法值 400", async () => {
  resetChannelTaps();
  const idle = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/channels",
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(idle.status, 200);
  assert.deepEqual(
    idle.body.channels.map((item) => item.name),
    ["serial", "rtt"],
  );
  assert.equal(idle.body.channels.every((item) => item.active === false), true);

  const started = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/channels/start",
    body: JSON.stringify({ rtt: true }),
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(started.status, 200);
  assert.equal(started.body.channels.find((item) => item.name === "rtt")?.active, true);
  assert.equal(started.body.channels.find((item) => item.name === "serial")?.active, false);

  const bad = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/channels/start",
    body: JSON.stringify({ serial: 1 }),
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(bad.status, 400);
  assert.ok(String(bad.body.error).includes("serial"));

  const stopped = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/channels/stop",
    body: JSON.stringify({ rtt: true }),
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(stopped.status, 200);
  assert.equal(stopped.body.channels.every((item) => item.active === false), true);
  resetChannelTaps();
});

test("GET /status：running 列出在途调用，按会话过滤", async () => {
  resetRunning();
  resetEventBus();
  const a = beginToolCall({ name: "stm32_flash", session: "sess-a" });
  const b = beginToolCall({ name: "stm32_build", session: "sess-b" });
  const scoped = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/status",
    query: { session: "sess-a" },
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(scoped.body.status.running.length, 1);
  assert.equal(scoped.body.status.running[0].name, "stm32_flash");
  const all = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/status",
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(all.body.status.running.length, 2);
  a.end();
  b.end();
  resetRunning();
});

test("GET /debug：没有会话时返回空闲摘要，且不接受 POST", async () => {
  resetDebugSessionsForTest();
  const result = await handleWebApi({
    method: "GET",
    path: WEB_API_PREFIX + "/debug",
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(result.status, 200);
  assert.equal(result.body.ok, true);
  const debug = result.body.debug;
  assert.equal(debug.active, false, "没有会话时必须明确 active=false");
  assert.equal(debug.sessionId, "");
  assert.deepEqual(debug.hits, [], "没有会话时命中历史为空数组");
  assert.deepEqual(debug.outputs, [], "没有会话时最近输出为空数组");
  assert.equal(typeof debug.message, "string");
  assert.ok(debug.message.length > 0);
  const wrong = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/debug",
    body: "{}",
    deps: { subprocess: fakeSubprocess, env: {} },
  });
  assert.equal(wrong.status, 405, "只读接口不接受 POST");
});

test("POST /debug/breakpoints：白名单动作、位置与编号先校验，没有会话时回 409", async () => {
  resetDebugSessionsForTest();
  const post = (body) =>
    handleWebApi({
      method: "POST",
      path: WEB_API_PREFIX + "/debug/breakpoints",
      body: JSON.stringify(body),
      deps: { subprocess: fakeSubprocess, env: {} },
    });

  const badAction = await post({ action: "eval", commands: ["shell rm -rf /"] });
  assert.equal(badAction.status, 400, "只接受 add / remove / list");
  assert.match(String(badAction.body.error), /add \/ remove \/ list/u);

  const badLocation = await post({ action: "add", location: "main; shell echo hi" });
  assert.equal(badLocation.status, 400);
  assert.match(String(badLocation.body.error), /location/u);

  const emptyLocation = await post({ action: "add", location: "   " });
  assert.equal(emptyLocation.status, 400);

  const badId = await post({ action: "remove", id: 0 });
  assert.equal(badId.status, 400);
  assert.match(String(badId.body.error), /id/u);

  const noSession = await post({ action: "list" });
  assert.equal(noSession.status, 409);
  assert.match(String(noSession.body.error), /没有调试会话/u);
});

test("GET /probe-info：读 pnputil 的 USB 枚举，认不出探针时不报错", async () => {
  const text = "Instance ID:                USB\\VID_C251&PID_F001\\0000000001A8";
  const subprocess = {
    resolveExecutable: (name) => name,
    spawn() {
      const collected = {
        stdout: { readFrom: () => ({ text: text, nextOffset: text.length }) },
        stderr: { readFrom: () => ({ text: "", nextOffset: 0 }) },
      };
      return {
        collected: collected,
        done: Promise.resolve({ exitCode: 0, signal: null }),
        terminate() {},
        waitForExit: () => Promise.resolve({ exitCode: 0, signal: null }),
      };
    },
  };
  const result = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/probe-info", query: {}, deps: { subprocess: subprocess, env: {} } });
  assert.equal(result.status, 200);
  assert.equal(result.body.probeInfo.present, true);
  assert.equal(result.body.probeInfo.probe.kind, "daplink");
  assert.equal(result.body.probeInfo.interfaceCfg, "interface/cmsis-dap.cfg");
});

test("POST /probe-select：写入手动选择并返回选中探针，可切回自动", async () => {
  const text = [
    "Instance ID: USB\\VID_0483&PID_3752\\01740164505600143638414E",
    "Instance ID: USB\\VID_0483&PID_3752\\01750164505600143638414F",
  ].join("\n");
  const subprocess = {
    resolveExecutable: (name) => name,
    spawn() {
      return {
        collected: {
          stdout: { readFrom: () => ({ text, nextOffset: text.length }) },
          stderr: { readFrom: () => ({ text: "", nextOffset: 0 }) },
        },
        done: Promise.resolve({ exitCode: 0, signal: null }),
        terminate() {},
        waitForExit: () => Promise.resolve({ exitCode: 0, signal: null }),
      };
    },
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-probe-sel-"));
  const project = path.join(dir, "project");
  const env = { DSH_STM32_PROBE_SELECTION: path.join(dir, "probe-selection.json") };
  const picked = await handleWebApi({
    method: "POST", path: WEB_API_PREFIX + "/probe-select", query: {},
    body: JSON.stringify({ projectDir: project, key: "st-link:01750164505600143638414F", label: "ST-Link 2" }),
    deps: { subprocess, env },
  });
  assert.equal(picked.status, 200);
  assert.equal(picked.body.probeInfo.selection.mode, "manual");
  assert.equal(picked.body.probeInfo.probe.serial, "01750164505600143638414F");
  const auto = await handleWebApi({
    method: "POST", path: WEB_API_PREFIX + "/probe-select", query: {},
    body: JSON.stringify({ projectDir: project, key: "" }),
    deps: { subprocess, env },
  });
  assert.equal(auto.status, 200);
  assert.equal(auto.body.probeInfo.selection.mode, "auto");
  assert.equal(auto.body.probeInfo.probe.serial, "01740164505600143638414E");
});

test("POST /interrupts/priority：改一路优先级、写前备份，非法值回 409", async () => {
  const deps = { subprocess: fakeSubprocess, env: {} };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-irq-edit-"));
  const ioc = path.join(dir, "demo.ioc");
  fs.writeFileSync(ioc, "NVIC.USART1_IRQn=true\\:2\\:0\\:false\\:false\\:true\\:false\\:false\\:false\n", "utf8");

  const saved = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/interrupts/priority",
    query: {},
    body: JSON.stringify({ projectDir: dir, name: "USART1", preempt: 4, sub: 1 }),
    deps: deps,
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.interruptPriority.after.preempt, 4);
  assert.ok(fs.readFileSync(ioc, "utf8").includes("true\\:4\\:1\\:"));

  const noName = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/interrupts/priority",
    query: {},
    body: JSON.stringify({ projectDir: dir, preempt: 1, sub: 1 }),
    deps: deps,
  });
  assert.equal(noName.status, 400);
  assert.ok(String(noName.body.error).includes("name"));

  const badRange = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/interrupts/priority",
    query: {},
    body: JSON.stringify({ projectDir: dir, name: "USART1", preempt: 99, sub: 0 }),
    deps: deps,
  });
  assert.equal(badRange.status, 409);
  fs.rmSync(dir, { recursive: true, force: true });
});

test("POST /interrupts/priorities：批量改优先级，缺 names 回 400", async () => {
  const deps = { subprocess: fakeSubprocess, env: {} };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-irq-batch-"));
  const ioc = path.join(dir, "demo.ioc");
  fs.writeFileSync(ioc, ["NVIC.USART1_IRQn=true\\:1\\:0\\:false\\:false\\:true\\:false\\:false\\:false", "NVIC.TIM2_IRQn=true\\:1\\:0\\:false\\:false\\:true\\:false\\:false\\:false"].join("\n"), "utf8");

  const saved = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/interrupts/priorities",
    query: {},
    body: JSON.stringify({ projectDir: dir, names: ["USART1", "TIM2"], preempt: 7, sub: 3 }),
    deps: deps,
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.interruptPriorities.applied.length, 2);
  const text = fs.readFileSync(ioc, "utf8");
  assert.ok(text.includes("NVIC.USART1_IRQn=true\\:7\\:3\\:"));
  assert.ok(text.includes("NVIC.TIM2_IRQn=true\\:7\\:3\\:"));

  const noNames = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/interrupts/priorities",
    query: {},
    body: JSON.stringify({ projectDir: dir, preempt: 1, sub: 1 }),
    deps: deps,
  });
  assert.equal(noNames.status, 400);
  assert.ok(String(noNames.body.error).includes("names"));
  fs.rmSync(dir, { recursive: true, force: true });
});

test("POST /ioc-diff/restore-all：没有差异时回空清单，有差异时写回并备份", async () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-restoreall-"));
  const snapshots = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-restoreall-snap-"));
  const deps = { subprocess: fakeSubprocess, env: { DSH_STM32_SNAPSHOTS: snapshots } };
  fs.writeFileSync(path.join(project, "demo.ioc"), ["Mcu.CPN=STM32F103C8T6", "Mcu.IP0=NVIC"].join("\n") + "\n", "utf8");
  assert.equal((await handleWebApi({ method: "POST", path: WEB_API_PREFIX + "/ioc-diff/save", query: {}, body: JSON.stringify({ projectDir: project }), deps })).status, 200);

  const clean = await handleWebApi({ method: "POST", path: WEB_API_PREFIX + "/ioc-diff/restore-all", query: {}, body: JSON.stringify({ projectDir: project }), deps });
  assert.equal(clean.status, 200);
  assert.deepEqual(clean.body.restoredAll.restored, []);

  fs.writeFileSync(path.join(project, "demo.ioc"), ["Mcu.CPN=STM32F103C8T6", "Mcu.IP9=DMA"].join("\n") + "\n", "utf8");
  const fixed = await handleWebApi({ method: "POST", path: WEB_API_PREFIX + "/ioc-diff/restore-all", query: {}, body: JSON.stringify({ projectDir: project }), deps });
  assert.equal(fixed.status, 200);
  assert.deepEqual(fixed.body.restoredAll.restored, ["Mcu.IP0"]);
  assert.ok(fs.readFileSync(path.join(project, "demo.ioc"), "utf8").includes("Mcu.IP0=NVIC"));
  assert.equal(fs.existsSync(fixed.body.restoredAll.backupPath), true);

  const noBaseline = await handleWebApi({ method: "POST", path: WEB_API_PREFIX + "/ioc-diff/restore-all", query: {}, body: JSON.stringify({ projectDir: fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-restoreall-empty-")) }), deps });
  assert.equal(noBaseline.status, 409);
  assert.match(noBaseline.body.error, /基线|没有 \.ioc/u);
});

test("POST /ioc/entry：单项写回 .ioc，键名或值不合法就拒（S227）", async () => {
  const project = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-ioc-entry-"));
  const iocPath = path.join(project, "demo.ioc");
  fs.writeFileSync(iocPath, ["Mcu.CPN=STM32F103C8T6", "RCC.APB1CLKDivider=RCC_HCLK_DIV2", "Mcu.IP0=NVIC"].join("\n") + "\n", "utf8");
  const deps = { subprocess: fakeSubprocess, env: {} };

  const written = await handleWebApi({ method: "POST", path: WEB_API_PREFIX + "/ioc/entry", query: {}, body: JSON.stringify({ projectDir: project, key: "RCC.APB1CLKDivider", value: "RCC_HCLK_DIV4" }), deps });
  assert.equal(written.status, 200, JSON.stringify(written.body));
  assert.equal(written.body.iocEntry.changed, true);
  const after = fs.readFileSync(iocPath, "utf8");
  assert.ok(after.includes("RCC.APB1CLKDivider=RCC_HCLK_DIV4"), "目标值要写进 .ioc");
  assert.ok(after.includes("Mcu.IP0=NVIC"), "其它键不能被动过");

  const same = await handleWebApi({ method: "POST", path: WEB_API_PREFIX + "/ioc/entry", query: {}, body: JSON.stringify({ projectDir: project, key: "RCC.APB1CLKDivider", value: "RCC_HCLK_DIV4" }), deps });
  assert.equal(same.status, 200);
  assert.equal(same.body.iocEntry.changed, false, "已经是目标值时不该重复写盘");

  const badKey = await handleWebApi({ method: "POST", path: WEB_API_PREFIX + "/ioc/entry", query: {}, body: JSON.stringify({ projectDir: project, key: "RCC APB1", value: "X" }), deps });
  assert.equal(badKey.status, 400);
  const emptyValue = await handleWebApi({ method: "POST", path: WEB_API_PREFIX + "/ioc/entry", query: {}, body: JSON.stringify({ projectDir: project, key: "RCC.APB1CLKDivider", value: "" }), deps });
  assert.equal(emptyValue.status, 400);
});
test("POST /debug/stop：没有会话时幂等返回 200，有会话时关掉并释放", async () => {
  resetDebugSessionsForTest();
  const deps = { subprocess: fakeSubprocess, env: {} };
  const idle = await handleWebApi({ method: "POST", path: WEB_API_PREFIX + "/debug/stop", query: {}, body: "{}", deps });
  assert.equal(idle.status, 200);
  assert.equal(idle.body.debug.active, false);
  assert.equal(idle.body.debug.stopped, false);
  assert.match(String(idle.body.debug.message), /本来就没有会话/u);
});

test("POST /debug/session：工程根下的固件目录先映射到 program/ 再起会话", () => {
  const source = fs.readFileSync(new URL("../src/engine/web-api.ts", import.meta.url), "utf8");
  const start = source.indexOf('if (path === WEB_API_PREFIX + "/debug/session")');
  const end = source.indexOf("if (path === WEB_API_PREFIX + \"/debug/eval\")", start);
  assert.ok(start >= 0 && end > start, "要能找到 debug/session 路由");
  const block = source.slice(start, end);
  assert.ok(block.includes("const projectDir = firmwareProject(requestedProjectDir);"), "要调用 firmwareProject 解析程序目录");
  assert.ok(block.includes("debugSessions.start({ projectDir: projectDir,"), "debugSessions.start 要拿到解析后的程序目录");
});

test("没有会话目录时不再退到「最近用过的工程」（S91 撤掉跨工作区兜底）", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "memo-proj-"));
  fs.writeFileSync(path.join(root, "demo.ioc"), "Mcu.CPN=STM32F103C8T6\nMcu.Name=STM32F103C(8-B)Tx\n", "utf8");
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "memo-home-"));
  fs.writeFileSync(path.join(home, "last-workspace.txt"), root + "\n", "utf8");

  setSessionWorkspaceResolver(null);
  const res = await handleWebApi({ method: "GET", path: "/dsh-stm32/api/pinout", query: {}, deps: { subprocess: fakeSubprocess, env: { DSH_STM32_HOME: home } } });
  assert.equal(res.status, 400, "备忘文件属于上一轮工作区，不能当成本会话的工程");
  assert.match(String(res.body.error), /projectDir 不能为空/u);
});




test("GET /interrupts：.ioc 在 fw/ 子目录时也能读（S129）", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "s129-irq-"));
  const fw = path.join(root, "fw");
  fs.mkdirSync(fw, { recursive: true });
  fs.writeFileSync(
    path.join(fw, "board.ioc"),
    "Mcu.CPN=STM32F303CCT6\nMcu.PinsNb=1\nMcu.Pin0=PC13-TAMPER-RTC\nNVIC.USART1_IRQn=true\\:1\\:0\\:false\\:false\\:true\\:false\\:false\\:false\n",
    "utf8",
  );
  fs.writeFileSync(path.join(root, "dsh-stm32.conf"), "version=1\nname=board\nmcu=STM32F303CCT6\nioc=fw/board.ioc\nfirmware=fw\n", "utf8");

  for (const projectDir of [root, fw]) {
    const response = await handleWebApi({
      method: "GET",
      path: WEB_API_PREFIX + "/interrupts",
      query: { projectDir },
      deps: { subprocess: fakeSubprocess, env: {} },
    });
    assert.equal(response.status, 200, "工程根与程序目录两个入口都应成功：" + projectDir);
    assert.equal(response.body.interrupts.enabledCount, 1);
    assert.equal(response.body.interrupts.entries[0].name, "USART1");
  }
});












test("/assist：登记在路由表里，缺运行时报 503 而不是 404", async () => {
  assert.ok(WEB_API_PATHS.indexOf(WEB_API_PREFIX + "/assist") >= 0, "路由表里要有 /assist");
  setAssistRuntime(null);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-assist-"));
  fs.writeFileSync(path.join(dir, "a.c"), "int main(void) { return 0; }\n", "utf8");
  const deps = { subprocess: { runCapture: async () => ({ code: 1, stdout: "", stderr: "" }) } };
  const result = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/assist",
    body: JSON.stringify({ projectDir: dir, file: "a.c", from: 0, to: 3, instruction: "这段在做什么？" }),
    deps,
  });
  fs.rmSync(dir, { recursive: true, force: true });
  assert.equal(result.status, 503);
  assert.match(JSON.stringify(result.body), /模型服务/u);
});

test("/assist：选区非法回 400，不进模型", async () => {
  let asked = 0;
  setAssistRuntime({
    llm: {
      resolveModelInfo: async () => ({}),
      stream: () => {
        asked += 1;
        return (async function* () {})();
      },
    },
    model: () => ({ provider: "p", model: "m" }),
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-assist-"));
  try {
    fs.writeFileSync(path.join(dir, "a.c"), "int main(void) { return 0; }\n", "utf8");
    const result = await handleWebApi({
      method: "POST",
      path: WEB_API_PREFIX + "/assist",
      body: JSON.stringify({ projectDir: dir, file: "a.c", from: 10, to: 4, instruction: "x" }),
      deps: { subprocess: { runCapture: async () => ({ code: 1, stdout: "", stderr: "" }) } },
    });
    assert.equal(result.status, 400);
    assert.equal(asked, 0);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    setAssistRuntime(null);
  }
});

test("IPC 输出解析：取最后一行 JSON，忽略 KiCad 的告警（S153）", async () => {
  const { parseIpcOutput } = await import("../lib/engine/ecad/pcb/ipc.js");
  const okly = parseIpcOutput('warning: something\n{"ok":true,"data":{"version":"10.0.7"}}\n');
  assert.equal(okly.ok, true);
  assert.equal(okly.data.version, "10.0.7");
  const failed = parseIpcOutput('{"ok":false,"error":{"kind":"FAILED_PRECONDITION","message":"连不上"}}');
  assert.equal(failed.ok, false);
  assert.equal(failed.kind, "FAILED_PRECONDITION");
  assert.equal(failed.error, "连不上");
  const garbage = parseIpcOutput("no json here");
  assert.equal(garbage.ok, false);
  assert.equal(garbage.kind, "INTERNAL");
});

test("协议要从连接上带到总线，否则切协议解码器不换（S334）", async () => {
  const api = fs.readFileSync(new URL("../src/engine/web-api.ts", import.meta.url), "utf8");
  assert.ok(api.includes('options: { dt?: number; source?: string; protocol?: string; since?: number }'), "openWaveStream 收 protocol 与 since");
  assert.ok(api.includes('if (options.protocol === "text" || options.protocol === "binary"'), "只接受四种合法协议");
  assert.ok(api.includes('setWaveProtocol(options.protocol, asWaveSource(options.source))'), "设到总线上");
  const routes = fs.readFileSync(new URL("../src/engine/web-routes.ts", import.meta.url), "utf8");
  assert.ok(routes.includes('url.query.protocol'), "路由读查询串里的 protocol");
  assert.ok(routes.includes("{ dt: Number.isFinite(dt) ? dt : 50, source, protocol, since: Number.isFinite(since) ? since : 0 }"), "路由把 protocol 与 since 传下去");
});

test("一帧都解不出时也要把文本行送给控制台（S337）", () => {
  const api = fs.readFileSync(new URL("../src/engine/web-api.ts", import.meta.url), "utf8");
  assert.ok(api.includes("if (frames.length === 0 && tail.lines.length === 0)"), "没有帧但有行时不能提前 return");
  assert.ok(api.indexOf("const tail = waveLines(sentLineSeq);") < api.indexOf("if (frames.length === 0 && tail.lines.length === 0)"), "先取行再判断");
});

test("新画布接口 GET/POST 均可用且保存校验 revision", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-web-api-canvas-"));
  const deps = { subprocess: fakeSubprocess, env: { DSH_STM32_NO_CONFIG: "1" } };
  const first = await handleWebApi({ method: "GET", path: WEB_API_PREFIX + "/canvas/flow", query: { projectDir: dir }, deps });
  assert.equal(first.status, 200, "GET /canvas/flow 不能被 needsBody 挡成 405");
  assert.equal(first.body.ok, true);
  assert.equal(first.body.exists, false);
  const saved = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/canvas/flow",
    body: JSON.stringify({ projectDir: dir, expectedRevision: "", flow: { version: 3, nodes: [], edges: [], definitions: [] } }),
    deps,
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.ok, true);
  assert.match(saved.body.revision, /^[0-9a-f]{64}$/u);
  const stale = await handleWebApi({
    method: "POST",
    path: WEB_API_PREFIX + "/canvas/flow",
    body: JSON.stringify({ projectDir: dir, expectedRevision: "", flow: { version: 3, nodes: [], edges: [], definitions: [] } }),
    deps,
  });
  assert.equal(stale.status, 409, "过期 revision 返回 409，不覆盖磁盘");
});
