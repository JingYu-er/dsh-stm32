/* 真后端桥：先存下浏览器原生 fetch / EventSource，real=1 时恢复（S389）。 */
window.__realFetch = window.fetch.bind(window);
window.__realEventSource = window.EventSource;
/* real=1 时要在 client.js 启动之前就换回原生实现，否则首屏挂载会先接上假流（S389）。 */
const harnessRealMode = new URLSearchParams(window.location.search).get("real") === "1";
/*
 * 真实渲染对照装置（S263）：在普通浏览器里把 client/client.js 当成宿主插件加载一次。
 *
 * 它替宿主做四件事：
 *   1. 提供 window.__ModuleLoader__.load({ id, factory }) 这条加载契约；
 *   2. 提供插件 apply(ctx) 需要的 ctx（slots / effect / on / config / webServer）；
 *   3. 铺出面板认的那几个 DOM 锚点（[data-conversation-content] 等）；
 *   4. 拦掉 /dsh-stm32/api/* 的请求，回一份固定的假数据。
 *
 * 于是截图里看到的就是真正渲染出来的面板，而不是手写的样张。
 */

const FILES = [
  { path: "Core/Src/main.c", size: 1830 },
  { path: "Core/Src/stm32f1xx_it.c", size: 5210 },
  { path: "Core/Inc/main.h", size: 1420 },
  { path: "CMakeLists.txt", size: 980 },
  { path: "demo.ioc", size: 4120 },
  { path: "openocd.cfg", size: 220 },
  { path: "core/startup_stm32f103xb.s", size: 8100 },
];

const MAIN_C = `#include "main.h"

/* USER CODE BEGIN Includes */
#include <string.h>
/* USER CODE END Includes */

static uint32_t g_work_loops;
UART_HandleTypeDef huart1;

int main(void) {
  HAL_Init();
  SystemClock_Config();
  MX_GPIO_Init();
  MX_USART1_UART_Init();

  /* USER CODE BEGIN 2 */
  demo_uart_init(&huart1);
  demo_uart_say("boot ok\\r\\n");
  /* USER CODE END 2 */

  while (1) {
    g_work_loops++;
    demo_uart_poll();
    HAL_Delay(10);
  }
}
`;

const listsToText = (text) => {
  const lines = text.replace(/\n$/u, "").split("\n");
  return { lines: lines.map((line, index) => ({ line: index + 1, text: line })), totalLines: lines.length, truncated: false };
};

const jsonResponse = (body) =>
  new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

/* 通道工作台（S292）：假 SSE 数据流，每 dt 毫秒推一批 [t, v0, v1, v2]，t 由这里给。 */
const waveStreamResponse = (url, init) => {
  const dt = Math.max(10, Math.min(2000, Number(url.searchParams.get("dt")) || 50));
  const protocol = url.searchParams.get("protocol") || "text";
  const encoder = new TextEncoder();
  let timer = null;
  let tick = 0;
  const stream = new ReadableStream({
    start(controller) {
      const push = (payload) => {
        try {
          controller.enqueue(encoder.encode("data: " + JSON.stringify(payload) + "\n\n"));
        } catch (error) {
          if (timer !== null) clearInterval(timer);
          timer = null;
        }
      };
      const stop = () => {
        if (timer !== null) clearInterval(timer);
        timer = null;
        try {
          controller.close();
        } catch (error) {
          /* 已关闭 */
        }
      };
      push({ type: "meta", channels: 8 });
      timer = setInterval(() => {
        if (protocol === "raw") {
          tick += 1;
          push({ type: "batch", frames: [], lines: ["RAW bytes " + String(tick)] });
          return;
        }
        const frames = [];
        for (let step = 0; step < 4; step += 1) {
          const phase = (tick + step) / 9;
          const row = [Math.round((tick + step) * dt)];
          for (let c = 0; c < 8; c += 1) {
            row.push(Math.round(Math.sin(phase * (1 + c * 0.5) + c) * (120 + c * 10)) / 100);
          }
          frames.push(row);
        }
        tick += 4;
        push({ type: "batch", frames: frames, lines: ["T loops=" + String(tick) + " led=1 mode=1", (tick % 2 === 0 ? "1.00,0.50,-0.50" : "*ADC:1.00,0.50,-0.50")] });
      }, dt);
      if (init && init.signal) {
        if (init.signal.aborted) stop();
        else init.signal.addEventListener("abort", stop);
      }
    },
    cancel() {
      if (timer !== null) clearInterval(timer);
      timer = null;
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
};

/* RTT 与监视（S311）：假服务端状态放在闭包里，让「打开→已打开」「采样→有值」在装置里也走得通。 */
const rttState = { running: false, port: 0, records: 0 };
const watchState = {
  entries: [{ id: 1, expression: "g_led_blink_count", kind: "value" }],
  nextId: 2,
  samples: 0,
};
const monitorMock = (() => {
  const symbols = [
    { id: "g_work_loops", name: "g_work_loops", typeName: "uint32_t", addressHex: "0x20000238", selectable: true },
    { id: "g_led_blink_count", name: "g_led_blink_count", typeName: "uint32_t", addressHex: "0x20000234", selectable: true },
    { id: "g_led_mode", name: "g_led_mode", typeName: "uint8_t", addressHex: "0x2000005c", selectable: true },
    { id: "g_last_command", name: "g_last_command", typeName: "char", addressHex: "0x20000060", selectable: true },
    { id: "g_rtt", name: "g_rtt", typeName: "<anonymous>", addressHex: "0x20000064", selectable: false },
  ];
  const state = {
    mode: "idle",
    intervalMs: 200,
    startedAt: 0,
    seq: 0,
    samples: [],
    variables: [],
  };
  const status = () => ({
    state: state.mode,
    mode: "direct",
    active: state.mode !== "idle",
    intervalMs: state.intervalMs,
    lastReadMs: 7,
    backend: "openocd-tcl",
    provider: "elf-dwarf",
    seq: state.seq,
    sampleCount: state.samples.length,
    totalSamples: state.seq,
    actualIntervalMs: state.intervalMs,
    dropped: 0,
    variables: state.variables,
    armed: false,
    trigger: null,
    accessPort: 0,
    targetName: "",
  });
  const nextSample = () => {
    state.seq += 1;
    const t = Date.now();
    const values = {};
    for (const symbol of symbols) {
      if (!symbol.selectable) continue;
      let value = 0;
      if (symbol.id === "g_work_loops") value = state.seq * 100;
      else if (symbol.id === "g_led_blink_count") value = Math.floor(state.seq / 5);
      else if (symbol.id === "g_led_mode") value = state.seq % 2;
      else if (symbol.id === "g_last_command") value = 32;
      values[symbol.id] = { ok: true, value: value, text: String(value) };
    }
    const sample = { seq: state.seq, t: t, at: t, values: values };
    state.samples.push(sample);
    if (state.samples.length > 1200) state.samples.shift();
  };
  return {
    symbols: symbols,
    state: state,
    status: status,
    nextSample: nextSample,
  };
})();

const answer = (url, requestBody) => {
  let body = null;
  try {
    body = requestBody === undefined || requestBody === "" ? null : JSON.parse(String(requestBody));
  } catch (error) {
    body = null;
  }
  const path = url.pathname.replace(/^.*\/dsh-stm32\/api/gu, "");
  if (path.indexOf("/svd/tree") === 0) {
    return {
      ok: true,
      svd: {
        ok: true, chip: "STM32F103C8T6", line: "103", family: "f1", message: "",
        peripherals: [
          { name: "GPIOA", baseAddress: 1073819648, registers: [{ name: "ODR", address: 1073819660, size: 32, access: "read-write", fields: [{ name: "ODR0", bitOffset: 0, bitWidth: 1 }, { name: "ODR1", bitOffset: 1, bitWidth: 1 }] }] },
        ],
      },
    };
  }
  if (path.indexOf("/lsp/") === 0) {
    const method = body && typeof body.method === "string" ? body.method : "";
    const projectDir = body && typeof body.projectDir === "string" ? body.projectDir : "D:/demo";
    if (path === "/lsp/diagnostics") {
      return {
        ok: true,
        data: {
          diagnostics: [
            {
              uri: "file:///D:/demo/Core/Src/main.c",
              items: [{ range: { start: { line: 2, character: 0 }, end: { line: 2, character: 8 } }, severity: 2, message: "演示：这里少一个分号" }],
            },
          ],
        },
      };
    }
    if (path.indexOf("lsp/apply-workspace-edit") >= 0) {
      return { ok: true, files: ["Core/Src/demo_uart.c"], skipped: [] };
    }

    if (method === "textDocument/completion") {
      return { ok: true, data: { result: [
        { label: "demo_uart_init", detail: "void demo_uart_init(UART_HandleTypeDef *)", kind: 3 },
        { label: "demo_uart_poll", detail: "void demo_uart_poll(void)", kind: 3 },
      ] } };
    }
    if (method === "textDocument/definition") {
      /* 位置敏感桩：列 0 一律找不到，模拟「用了选区头而不是鼠标位置」时失败（S387）。 */
      const at = body && body.params && body.params.position ? body.params.position : {};
      if (Number(at.character) < 4) return { ok: true, result: null };
      const other = projectDir + "\\Core\\Src\\demo_uart.c";
      return { ok: true, result: { uri: "file:///" + other.replace(/\\/g, "/"), range: { start: { line: 18, character: 0 }, end: { line: 18, character: 14 } } } };
    }
    if (method === "textDocument/references") {
      return { ok: true, data: { result: [
        { uri: "file:///D:/demo/Core/Src/main.c", range: { start: { line: 6, character: 15 }, end: { line: 6, character: 27 } } },
        { uri: "file:///D:/demo/Core/Src/main.c", range: { start: { line: 21, character: 4 }, end: { line: 21, character: 16 } } },
        { uri: "file:///D:/demo/Core/Src/demo_uart.c", range: { start: { line: 3, character: 8 }, end: { line: 3, character: 20 } } },
      ] } };
    }

    if (method === "textDocument/rename") {
      return {
        ok: true,
        data: {
          result: {
            changes: {
              "file:///D:/demo/Core/Src/main.c": [
                { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 8 } }, newText: (body && body.params && body.params.newName) || "renamed" },
              ],
              "file:///D:/demo/Core/Src/demo_uart.c": [
                { range: { start: { line: 1, character: 4 }, end: { line: 1, character: 12 } }, newText: (body && body.params && body.params.newName) || "renamed" },
              ],
            },
          },
        },
      };
    }
    if (method === "textDocument/hover") {
      const pos = body && body.params && body.params.position ? body.params.position : {};
      if (Number(pos.line) === 1) return { ok: true, result: null };
      return { ok: true, data: { result: { contents: { kind: "markdown", value: "~~~c\nvoid demo_uart_poll(void)\n~~~\n\n轮询串口，把收到的字节拼成一行。" } } } };
    }
    return { ok: true, data: { result: [{ uri: "file:///D:/proj/Core/Src/main.c", range: { start: { line: 60, character: 2 }, end: { line: 60, character: 8 } } }] } };
  }
  if (path === "/status") {
    return {
      ok: true,
      version: "0.1.12",
      routes: 85,
      self: { version: "0.1.12", libMtimeMs: 0, startedAt: 0, routeCount: 85 },
      project: { dir: "D:/work/demo" },
      session: { active: false },
      toolchain: { available: true },
      evidence: { dir: "~/.dsh-stm32/evidence", sessions: 1, bytes: 156300 },
    };
  }
  if (path === "/monitor/symbols") {
    return {
      ok: true,
      monitor: {
        ok: true,
        elfPath: "D:/work/demo/program.elf",
        symbols: monitorMock.symbols,
        cachedAt: Date.now(),
      },
    };
  }
  if (path === "/monitor/state") {
    if (monitorMock.state.mode === "running") monitorMock.nextSample();
    const since = Number(url.searchParams.get("since")) || 0;
    const fresh = monitorMock.state.samples.filter((sample) => sample.seq > since);
    return {
      ok: true,
      monitor: {
        status: monitorMock.status(),
        samples: fresh,
      },
    };
  }
  if (path === "/monitor/start") {
    monitorMock.state.mode = "running";
    monitorMock.state.startedAt = Date.now();
    monitorMock.state.seq = 0;
    monitorMock.state.samples = [];
    monitorMock.state.intervalMs = Math.max(50, Math.round(Number(body?.intervalMs) || 200));
    monitorMock.state.variables = Array.isArray(body?.variables) ? body.variables.slice() : [];
    return { ok: true, monitor: { status: monitorMock.status() } };
  }
  if (path === "/monitor/pause") {
    if (monitorMock.state.mode === "running") monitorMock.state.mode = "paused";
    return { ok: true, monitor: { status: monitorMock.status() } };
  }
  if (path === "/monitor/resume") {
    if (monitorMock.state.mode === "paused") monitorMock.state.mode = "running";
    return { ok: true, monitor: { status: monitorMock.status() } };
  }
  if (path === "/monitor/stop") {
    monitorMock.state.mode = "idle";
    return { ok: true, monitor: { status: monitorMock.status() } };
  }
  if (path === "/monitor/clear") {
    monitorMock.state.samples = [];
    monitorMock.state.seq = 0;
    return { ok: true, monitor: { status: monitorMock.status() } };
  }
  if (path === "/monitor/probe-test") {
    return {
      ok: true,
      probeTest: { ok: true, message: "OpenOCD Tcl 已就绪", target: "harness.mock", elapsedMs: 12 },
    };
  }
  if (path === "/debug/backends") {
    return {
      ok: true,
      backends: [
        { id: "openocd", label: "OpenOCD", available: true, detail: "内置实现", capabilities: {} },
        { id: "probe-rs", label: "probe-rs", available: true, detail: "probe-rs 0.32.0", capabilities: {} },
        { id: "esp", label: "ESP (esptool)", available: false, detail: "未接入", capabilities: {} },
      ],
      preferred: "auto",
    };
  }
  if (path === "/lsp/status") {
    return {
      ok: true,
      lsp: {
        clangd: { available: false, version: "", path: "" },
        compileCommands: { found: true, path: "program/build/Debug/compile_commands.json" },
        install: { command: "winget install --id LLVM.LLVM -e", hint: "未安装 clangd。" },
        running: false,
        logPath: "",
        error: "",
      },
    };
  }
  if (path === "/debug/eval") {
    const commands = Array.isArray(body?.commands) ? body.commands : [];
    const cmd = String(commands[0] ?? "");
    const reply = (output) => ({ ok: true, debugEval: { ok: true, output, message: "ok" } });
    if (cmd === "-break-list") {
      return reply("Num     Type           Disp Enb Address    What\n1       breakpoint     keep y   enabled=\"y\" 0x08000218 in main at Core/Src/main.c:62\n2       breakpoint     keep y   enabled=\"n\" 0x08000244 in demo_uart_poll at Core/Src/main.c:120");
    }
    if (cmd.startsWith("-stack-list-locals")) return reply("g_work_loops = 4096\nhuart1 = {Instance = 0x40013800}");
    if (cmd.startsWith("-stack-list-frames")) return reply("#0  main () at Core/Src/main.c:62\n#1  0x0800019e in Reset_Handler ()");
    if (cmd.startsWith("-stack-list-arguments")) return reply("0x20005000 {huart1 = {Instance = 0x40013800}}");
    if (cmd.startsWith("-break-enable") || cmd.startsWith("-break-disable")) return reply("OK");
    if (cmd.startsWith("-break-insert")) return reply("Breakpoint 3 at 0x08000260: file Core/Src/main.c, line 62.");
    if (cmd.startsWith("-break-delete")) return reply("Deleted breakpoint 1");
    return reply("Main program body at Core/Src/main.c:62");
  }
  if (path === "/debug") {
    return { ok: true, debug: { active: true, sessionId: "dbg", port: 3333, probe: "DAPLink", stopped: false, breakpoints: [] } };
  }
  if (path === "/watch") {
    const action = String(body?.action ?? "");
    if (action === "sample") return { ok: true, watch: { ok: true, entries: [{ id: 1, expression: "g_work_loops", value: "4096" }] } };
    if (action === "add") return { ok: true, watch: { ok: true, added: [{ id: 1, expression: "g_work_loops" }] } };
    if (action === "clear") return { ok: true, watch: { ok: true, cleared: 1 } };
    return { ok: true, watch: [{ id: 1, expression: "g_led_blink_count", kind: "value" }] };
  }
  if (path === "/projects") {
    return { ok: true, root: "D:/work", entries: [{ name: "demo", dir: "D:/work/demo", ioc: "demo.ioc", kind: "firmware" }] };
  }
  if (path === "/files") {
    return { ok: true, projectDir: "D:/work/demo", list: { files: FILES, truncated: false } };
  }
  if (path === "/file") {
    const file = listsToText(MAIN_C);
    /* GET 读正文、POST 写正文走同一个路径：写回执也要给齐，否则保存后的提示与「未保存」标记走不到（S274）。 */
    return { ok: true, file: { path: "Core/Src/main.c", ...file }, write: { changed: true, warnings: [] } };
  }
  if (path === "/assist") {
    /* 回显问题，便于在装置里分辨「第几轮」，也验证 history 真的带上了（S282）。 */
    const asked = Number(body && body.history ? body.history.length / 2 : 0) + 1;
    const question = String((body && body.instruction) || "");
    return {
      ok: true,
      answer: {
        text: "第 " + String(asked) + " 轮回答：" + question + "（选区 " + String(body && body.file) + "#L" + String(body && body.from) + "-L" + String(body && body.to) + "）",
        model: "harness · fake",
        elapsedMs: 200 + asked * 100,
      },
    };
  }
  if (path === "/debug") {
    return { ok: true, session: { active: false }, breakpoints: [] };
  }
  if (path === "/chat/events") {
    return {
      ok: true,
      messages: [
        { id: "m1", role: "user", text: "帮我把 PA5 配成推挽输出，闪灯 500ms。", time: "20:31" },
        {
          id: "m2",
          role: "assistant",
          text: "改好了：PA5 设为 GPIO_Output，主循环里每 500ms 翻转一次。",
          time: "20:32",
          steps: [
            { seq: 1, step: 1, parts: [{ kind: "reasoning", text: "先看 .ioc 里 PA5 的当前配置，再决定是改 ioc 还是只改代码。" }] },
            { seq: 2, step: 2, parts: [{ kind: "tool", name: "stm32_ioc_inspect", text: "PA5 · GPIO_Output" }] },
          ],
        },
      ],
    };
  }
  /* WiFi 桩（S364）：状态放在闭包里，open/close 会改它，便于验证界面联动。 */
  if (path.indexOf("/wifi/") === 0) {
    const wifiState = ((window.__wifiStub = window.__wifiStub || { open: false, kind: "tcp", host: "", port: 0, bytes: 0 }));
    if (path === "/wifi/open") {
      const body = requestBody !== null && typeof requestBody === "object" ? requestBody : {};
      wifiState.open = true;
      wifiState.kind = String(body.kind || "tcp");
      wifiState.host = String(body.host || "");
      wifiState.port = Number(body.port) || 0;
      wifiState.bytes = 4096;
    }
    if (path === "/wifi/close") {
      wifiState.open = false;
    }
    return {
      ok: true,
      wifi: {
        ok: true,
        open: wifiState.open,
        kind: wifiState.kind,
        host: wifiState.host,
        port: wifiState.port,
        bytes: wifiState.bytes,
        message: wifiState.open ? "" : "未连接",
      },
    };
  }

  if (path.indexOf("/bluetooth/ble/scan") === 0) {
    return {
      ok: true,
      bluetoothBle: {
          ok: true,
          seconds: 6,
          message: "",
          devices: [
            { address: "D1E2F3A4B5C6", name: "BT24", rssi: -46, serviceUuids: ["0000ffe0-0000-1000-8000-00805f9b34fb"] },
            { address: "112233445566", name: "DL01", rssi: -71, serviceUuids: [] },
          ],
      },
    };
  }
  if (path === "/bluetooth/ble/connect") {
    return {
      ok: true,
      bluetoothBle: {
        ok: true,
        services: [{ uuid: "0000fff0-0000-1000-8000-00805f9b34fb", notify: "0000fff1-0000-1000-8000-00805f9b34fb", write: "0000fff2-0000-1000-8000-00805f9b34fb", read: "" }],
        subscribed: ["0000fff1-0000-1000-8000-00805f9b34fb"],
        message: "",
      },
    };
  }
  if (path === "/bluetooth/devices") {
    return {
      ok: true,
      bluetooth: {
        ok: true,
        devices: [
          { port: "COM7", name: "HC-05", description: "Standard Serial over Bluetooth link (COM7)", vid: "", pid: "", kind: "spp" },
        ],
        message: "",
        hint: "经典蓝牙配对后是虚拟串口，波特率不生效；BLE 模块要走「蓝牙 · BLE」。",
      },
    };
  }
  if (path === "/serial/ports") {
    return {
      ok: true,
      serialPorts: {
        ok: true,
        message: "可用端口 2 个",
        ports: [
          { port: "COM3", description: "USB-SERIAL CH340 (COM3)", vid: "1A86", pid: "7523" },
          { port: "COM7", description: "STMicroelectronics STLink Virtual COM Port (COM7)", vid: "0483", pid: "374B" },
        ],
      },
    };
  }
  if (path === "/rtt/status") {
    return { ok: true, rtt: { ok: true, running: rttState.running, port: rttState.port, records: rttState.records } };
  }
  if (path === "/rtt/start") {
    const address = String((body && body.address) || "").trim();
    if (/^0x[0-9a-f]+$/iu.test(address) !== true) {
      return { ok: false, error: "控制块地址要写成 0x 开头的十六进制，例如 0x20000000（收到「" + address + "」）" };
    }
    rttState.running = true;
    rttState.port = 9090;
    return {
      ok: true,
      rtt: { ok: true, opened: true, port: rttState.port, message: "RTT 通道已开，端口 " + String(rttState.port) },
    };
  }
  if (path === "/rtt/stop") {
    rttState.running = false;
    rttState.port = 0;
    return { ok: true, rtt: { ok: true, stopped: true, message: "RTT 通道已停" } };
  }
  if (path === "/watch") {
    /* 四种动作都回一份 watch 对象：面板据此刷新登记表与采样值（S311）。 */
    const action = String((body && body.action) || "");
    if (action === "add") {
      const list = Array.isArray(body.expressions) ? body.expressions : [];
      for (const item of list) {
        const text = String(item || "").trim();
        if (text === "") continue;
        if (watchState.entries.some((entry) => entry.expression === text)) continue;
        watchState.entries.push({ id: watchState.nextId, expression: text, kind: String(body.kind || "value") });
        watchState.nextId += 1;
      }
      return { ok: true, watch: { entries: watchState.entries, message: "登记 " + String(watchState.entries.length) + " 项" } };
    }
    if (action === "sample") {
      watchState.samples += 1;
      const samples = watchState.entries.map((entry, index) => ({
        expression: entry.expression,
        value: entry.kind === "value" ? String(1000 + watchState.samples * 7 + index) : "—",
        ok: true,
      }));
      return {
        ok: true,
        watch: { entries: watchState.entries, samples: samples, message: "采样 " + String(samples.length) + " 项" },
      };
    }
    if (action === "remove") {
      const ids = Array.isArray(body.ids) ? body.ids.map((id) => String(id)) : [];
      watchState.entries = watchState.entries.filter((entry) => ids.includes(String(entry.id)) !== true);
      return { ok: true, watch: { entries: watchState.entries, message: "删除 " + String(ids.length) + " 项" } };
    }
    if (action === "clear") {
      watchState.entries = [];
      return { ok: true, watch: { entries: watchState.entries, message: "登记表已清空" } };
    }
    return { ok: true, watch: { entries: watchState.entries, message: "" } };
  }
  return { ok: true };
};

const originalFetch = window.fetch.bind(window);
/* 记下每次面板接口调用：验证快捷键这类"看不见的动作"只能看它有没有真发请求（S274）。 */
window.__HARNESS_CALLS__ = [];
window.fetch = async (input, init) => {
  const url = new URL(typeof input === "string" ? input : input.url, document.baseURI);
  const method = (init && init.method) || "GET";
  window.__HARNESS_CALLS__.push({ method: method, path: url.pathname + url.search, body: init && init.body ? String(init.body) : "" });
  if (url.pathname.includes("/dsh-stm32/api")) {
    if (url.pathname.endsWith("/wave/stream")) return waveStreamResponse(url, init);
    return jsonResponse(answer(url, init && init.body ? String(init.body) : ""));
  }
  return originalFetch(input, init);
};

const mount = document.getElementById("mount");

/*
 * 宿主加载器：真宿主会给插件一份模块表，这里只给 React 与空的 primitives。
 * 插件导出 apply/inject，宿主负责调 apply(ctx)。
 */
window.__ModuleLoader__ = {
  load({ id, factory }) {
    const requireModule = (name) => {
      if (name === "react") return window.__HARNESS_REACT__;
      if (name === "react/jsx-runtime") return window.__HARNESS_REACT_JSX__;
      if (name.includes("primitives")) return window.__HARNESS_PRIMITIVES__;
      return {};
    };
    const exports = factory(requireModule);
    window.__PLUGIN__ = { id, exports };
  },
};

const viewRegistry = [];
const ctx = {
  effect(run) {
    run();
  },
  on() {},
  config: { get: () => undefined, set: () => undefined, all: () => ({}) },
  webServer: { register: () => ({}) },
  tools: { register: () => ({}) },
  log: { info: () => {}, warn: () => {}, error: () => {} },
  slots: {
    inject(_name, run) {
      run();
    },
    register(definition, Component) {
      viewRegistry.push({ definition, Component });
      return { dispose() {} };
    },
  },
};

const script = document.createElement("script");
script.src = "client.js?v=" + String(Date.now());
script.onload = () => {
  const plugin = window.__PLUGIN__;
  if (plugin === undefined) throw new Error("插件没有注册");
  const { apply, inject } = plugin.exports;
  apply({ ...ctx, inject });
  const view = viewRegistry.find((item) => item.definition.name === "conversation.view");
  if (view === undefined) throw new Error("没有注册 conversation.view");
  /* real=1 时可从 ?session= 传真实会话 id，服务端据此解析工作目录（S390）。 */
  const sessionId = new URLSearchParams(window.location.search).get("session") || "session-harness";
  /* 对话区按 DOM 上的 data-conversation-session 订阅事件流（client.js:10230）；装置里那份写死成
     session-harness，不跟着 ?session= 改就会订阅到不存在的会话，界面上报 HTTP 503（S391）。 */
  document.querySelectorAll("[data-conversation-session]").forEach((el) => {
    el.setAttribute("data-conversation-session", sessionId);
  });
  const props = view.definition.inject === undefined ? {} : view.definition.inject(sessionId);
  /* 真宿主由会话注入 cwd/projectDir；装置里补一份，才能验到诊断这类依赖工程根的功能。 */
  if (props !== null && typeof props === "object" && typeof props.projectDir !== "string") props.projectDir = "D:/work/demo";
  window.__d32ProjectDir = "D:/work/demo";
  window.__HARNESS_ROOT__(mount).render(window.__HARNESS_REACT__.createElement(view.Component, props));

  /*
   * settings.section 单独挂一个容器（S4xx）：真宿主把它摆在设置页的内容列，
   * 装置里用顶部两个按钮切换，才能把「设置 → DSH-STM32 设置」也照出来。
   */
  const settingsEntry = viewRegistry.find((item) => item.definition.name === "settings.section");
  const settingsMount = document.getElementById("mount-settings");
  if (settingsEntry !== undefined && settingsMount !== null) {
    window.__HARNESS_ROOT__(settingsMount).render(
      window.__HARNESS_REACT__.createElement(settingsEntry.Component, {}),
    );
  }
  const switchTo = (which) => {
    const showSettings = which === "settings";
    const debugButton = document.getElementById("sw-debug");
    const settingsButton = document.getElementById("sw-settings");
    if (debugButton !== null) debugButton.dataset.on = showSettings ? "0" : "1";
    if (settingsButton !== null) settingsButton.dataset.on = showSettings ? "1" : "0";
    mount.style.display = showSettings ? "none" : "";
    if (settingsMount !== null) settingsMount.style.display = showSettings ? "" : "none";
  };
  const debugToggle = document.getElementById("sw-debug");
  const settingsToggle = document.getElementById("sw-settings");
  if (debugToggle !== null) debugToggle.onclick = () => switchTo("debug");
  if (settingsToggle !== null) settingsToggle.onclick = () => switchTo("settings");
  if (new URLSearchParams(window.location.search).get("view") === "settings") switchTo("settings");

  /*
   * 图标：面板会按静态路由去取 codicon，file:// 下取不到，所以渲染完再补一份指向本地文件的
   * 字体与类名样式（后注入的生效，覆盖面板自己那条失败的 @font-face）。
   */
  window.setTimeout(() => {
    const style = document.createElement("style");
    style.textContent =
      '@font-face { font-family: "codicon"; font-display: block; src: url("codicon.ttf") format("truetype"); }';
    document.head.appendChild(style);
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = "codicon.css";
    document.head.appendChild(link);
  }, 120);
};
if (harnessRealMode) {
  window.fetch = window.__realFetch;
  window.EventSource = window.__realEventSource;
}
document.head.appendChild(script);

/* 事件流桩：让通道页的收发控制台有东西可看（真实宿主由 /events SSE 提供）。 */
if (!harnessRealMode) {
  let seq = 90000;
  window.EventSource = class {
    constructor() {
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      let index = 0;
      const tick = () => {
        const line = index % 3 === 0 ? "T loops=" + String(1000 + index) + " led=1 mode=1" : index % 3 === 1 ? "S uart tx ok" : "→ 1";
        index += 1;
        if (typeof this.onmessage === "function") {
          this.onmessage({ data: JSON.stringify({ seq: seq++, kind: "channel:serial", payload: { lines: [line] } }) });
        }
      };
      window.setTimeout(() => {
        if (typeof this.onopen === "function") this.onopen({});
        tick();
        this.timer = window.setInterval(tick, 600);
      }, 150);
    }
    close() {
      if (this.timer !== undefined) window.clearInterval(this.timer);
    }
  };
}

/* LSP 功能矩阵自检（S387）：在真实渲染里逐项跑，避免「桩太友好 → 假通过」。
   用法：页面就绪后 `await window.__selfcheck()`，返回 [{name, pass, detail}]。 */
window.__selfcheck = async function () {
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const results = [];
  const add = (name, pass, detail) => results.push({ name, pass: pass === true, detail: String(detail === undefined ? "" : detail) });
  const tabs = () => document.querySelector(".d32-activity button[data-k='file'], .d32-activity button");
  const activity = Array.from(document.querySelectorAll(".d32-activity button"));
  const fileTab = activity.find((b) => b.innerText.indexOf("文件") >= 0);
  if (fileTab) fileTab.click();
  await sleep(900);
  let file = null;
  for (let i = 0; i < 20 && file === null; i += 1) {
    file = document.querySelector('.d32-file[title="Core/Src/main.c"]');
    if (file === null) await sleep(150);
  }
  if (file === null) {
    add("打开文件", false, "找不到 Core/Src/main.c");
    return results;
  }
  file.click();
  await sleep(1500);
  const lines = () => Array.from(document.querySelectorAll(".cm-line"));
  const box = (el) => el.getBoundingClientRect();
  const symLine = lines().find((el) => el.textContent.indexOf("demo_uart_poll") >= 0);
  const blank = lines()[1];
  const popBoxes = () => Array.from(document.querySelectorAll(".d32-lsp-pop")).filter((el) => !el.classList.contains("d32-lsp-menu"));

  /* 1 悬停符号 */
  symLine.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: box(symLine).left + 60, clientY: box(symLine).top + 6 }));
  await sleep(750);
  const hoverText = popBoxes()[0] ? popBoxes()[0].innerText : "";
  add("悬停符号出内容", hoverText.indexOf("demo_uart_poll") >= 0, hoverText.slice(0, 40));
  document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
  await sleep(120);

  /* 2 悬停空白不出框 */
  blank.dispatchEvent(new MouseEvent("mousemove", { bubbles: true, clientX: box(blank).left + 300, clientY: box(blank).top + 6 }));
  await sleep(750);
  add("悬停空白不出框", popBoxes().length === 0, "count=" + String(popBoxes().length));
  document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));

  /* 3 右键菜单项数 */
  symLine.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, clientX: box(symLine).left + 40, clientY: box(symLine).top + 6, button: 2 }));
  await sleep(250);
  const menu = document.querySelector(".d32-lsp-menu");
  add("右键菜单 9 项", menu !== null && menu.querySelectorAll(".d32-lsp-menu-item").length === 9, menu ? String(menu.querySelectorAll(".d32-lsp-menu-item").length) : "无菜单");
  document.body.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));

  /* 4 Ctrl+左键跨文件跳转（桩对列 0 返回 null，只有用鼠标位置才算对） */
  const before = document.querySelector(".d32-editor-tabs").innerText.replace(/\s+/gu, "|");
  symLine.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: box(symLine).left + 2, clientY: box(symLine).top + 6, button: 0 }));
  symLine.dispatchEvent(new MouseEvent("mouseup", { bubbles: true, clientX: box(symLine).left + 2, clientY: box(symLine).top + 6, button: 0 }));
  await sleep(200);
  symLine.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: box(symLine).left + 40, clientY: box(symLine).top + 6, button: 0, ctrlKey: true }));
  await sleep(1500);
  const afterCtrl = document.querySelector(".d32-editor-tabs").innerText.replace(/\s+/gu, "|");
  add("Ctrl+左键跨文件", afterCtrl.indexOf("demo_uart.c") >= 0 && afterCtrl !== before, before + " → " + afterCtrl);

  return results;
};

if (new URLSearchParams(window.location.search).get("real") === "1") {
  window.fetch = window.__realFetch;
  window.EventSource = window.__realEventSource;
}
