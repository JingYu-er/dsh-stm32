import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const ROOT = new URL("../", import.meta.url);
const read = (path) => readFileSync(new URL(path, ROOT), "utf8");

test("parseBleScan：空名/无 UUID/乱序都能处理，并按信号强度排序（S361）", async () => {
  const { parseBleScan } = await import("../lib/engine/bluetooth-ble.js");
  const devices = parseBleScan(
    JSON.stringify([
      { address: "AABBCCDDEEFF", name: "", rssi: -80, serviceUuids: [] },
      { address: "112233445566", name: "BT24", rssi: -40, serviceUuids: ["0000ffe0-0000-1000-8000-00805f9b34fb"] },
      { address: "998877665544", name: "HC-05", rssi: -60, serviceUuids: ["", "0000ffe1-0000-1000-8000-00805f9b34fb"] },
    ]),
  );
  assert.equal(devices.length, 3);
  assert.deepEqual(devices.map((item) => item.address), ["112233445566", "998877665544", "AABBCCDDEEFF"]);
  assert.equal(devices[0].name, "BT24");
  assert.deepEqual(devices[1].serviceUuids, ["0000ffe1-0000-1000-8000-00805f9b34fb"]);
  assert.equal(devices[2].name, "");
});

test("parseBleScan：不是 JSON 或没有有效地址时给空数组（S361）", async () => {
  const { parseBleScan } = await import("../lib/engine/bluetooth-ble.js");
  assert.deepEqual(parseBleScan(""), []);
  assert.deepEqual(parseBleScan("not json"), []);
  assert.deepEqual(parseBleScan(JSON.stringify([{ name: "x", rssi: -1 }])), []);
});

test("BLE 扫描脚本靠 csc 编 DsBle.dll，并且 .ps1 必须带 BOM（S361）", () => {
  const engine = read("src/engine/bluetooth-ble.ts");
  assert.ok(engine.includes("csc.exe"), "要用 csc 编译 WinRT 助手");
  assert.ok(engine.includes("Windows.winmd"), "要引用 Windows.winmd");
  assert.ok(engine.includes("System.Runtime.InteropServices.WindowsRuntime.dll"), "要引用 WinRT interop facade");
  assert.ok(engine.includes("System.Runtime.WindowsRuntime.dll"), "要引用 AsTask 所在的运行时程序集");
  assert.ok(engine.indexOf("uFEFF") >= 0, "PowerShell 5.1 读中文脚本必须带 BOM");
});

test("客户端：BLE 模式能扫描并列设备，SPP 仍是虚拟串口（S361）", () => {
  const client = read("client/client.js");
  assert.ok(client.includes("const [bleDevices, setBleDevices] = useState([])"), "要有 BLE 设备状态");
  assert.ok(client.includes('"bluetooth/ble/scan/start"'), "要走 BLE 实时扫描接口");
  assert.ok(client.includes("bleAddress"), "要记住选中设备的地址");
  assert.ok(client.includes("dBm"), "设备条目要显示信号强度");
  assert.ok(client.includes("经典蓝牙（SPP）"), "SPP 模式仍保留");
});

test("服务端：路由表里有 /bluetooth/ble/scan（S361）", () => {
  const api = read("src/engine/web-api.ts");
  assert.ok(api.includes('WEB_API_PREFIX + "/bluetooth/ble/scan"'), "BLE 扫描路由要登记");
  assert.ok(api.includes('WEB_API_PREFIX + "/bluetooth/ble/scan/start"'), "实时扫描启动路由要登记");
  assert.ok(api.includes('WEB_API_PREFIX + "/bluetooth/ble/scan/status"'), "实时扫描状态路由要登记");
  assert.ok(api.includes('WEB_API_PREFIX + "/bluetooth/ble/scan/stop"'), "实时扫描停止路由要登记");
});

test("BLE 实时扫描：20 秒、逐个出现、按钮扫描中、去掉旧提示（S374）", () => {
  const client = read("client/client.js");
  assert.ok(client.includes('"bluetooth/ble/scan/start"'), "要先启动扫描");
  assert.ok(client.includes('"bluetooth/ble/scan/status"'), "要轮询增量结果");
  assert.ok(client.includes('"bluetooth/ble/scan/stop"'), "离开面板要能停");
  assert.ok(client.includes("seconds: 20"), "默认扫 20 秒");
  assert.ok(client.includes("扫描中…"), "扫描时按钮要变成扫描中");
  assert.ok(client.includes("setBleDevices(list)"), "每次状态回来都要刷新列表");
  assert.ok(!client.includes("低功耗蓝牙：点扫描列出附近广播"), "旧 BLE 提示文案要删掉");
  const engine = read("src/engine/bluetooth-ble.ts");
  assert.ok(engine.includes("export function startBleScan"), "服务端要能开扫描会话");
  assert.ok(engine.includes("export function bleScanStatus"), "服务端要能返回增量结果");
  assert.ok(engine.includes("BleakScanner(detection_callback=on_detect)"), "bleak 要逐设备回调");
  assert.ok(engine.includes("public static void ScanStream"), "WinRT 要有实时输出");
});

test('扫描优先走 bleak 侧车，并对无名设备读 GAP 名字（S368）', () => {
  const engine = readFileSync(new URL('../src/engine/bluetooth-ble.ts', import.meta.url), 'utf8');
  assert.ok(engine.includes('BleakScanner.discover'), '要调用 bleak 扫描');
  assert.ok(engine.includes('return_adv=True'), '要带扫描响应，否则名字缺失');
  assert.ok(engine.includes('00002a00-0000-1000-8000-00805f9b34fb'), '要读 GAP 设备名');
  assert.ok(engine.includes('asyncio.gather'), '补名要并发');
  assert.ok(engine.includes('DSH_BLE_SKIP_BLEAK'), '留出强制走 winrt 的开关');
});

test('BLE 连接与订阅搬到 bleak worker（S372）', () => {
  const worker = readFileSync(new URL('../src/engine/bluetooth-ble-client.ts', import.meta.url), 'utf8');
  assert.ok(worker.includes('start_notify'), '要订阅通知');
  assert.ok(worker.includes('base64.b64encode'), '数据要按 base64 回传');
  assert.ok(worker.includes('export function readBtRaw'), '要能给总线按偏移取字节');
  assert.ok(worker.includes('export async function btConnect'), '对外要有 btConnect');
  const api = readFileSync(new URL('../src/engine/web-api.ts', import.meta.url), 'utf8');
  assert.ok(api.includes('/bluetooth/ble/disconnect'), '要有断开路由');
  assert.ok(api.includes('asWaveSource(options.source)'), '波形流要认 bt/wifi 来源');
});

test('RTT 提供原始字节模式，供波形总线使用（S373）', () => {
  const rtt = readFileSync(new URL('../src/engine/rtt.ts', import.meta.url), 'utf8');
  assert.ok(rtt.includes('export function readRttRaw'), '要能按偏移取原始字节');
  assert.ok(rtt.includes('export async function startRttRaw'), '要有原始模式启动');
  assert.ok(rtt.includes('RTT_RAW_LIMIT'), '原始模式要有限流');
  const bridge = readFileSync(new URL('../src/engine/wave-bridge.ts', import.meta.url), 'utf8');
  assert.ok(bridge.includes('readRttRaw({ fromOffset: buckets.rtt.offset })'), 'rtt 桶要吃原始字节');
  const api = readFileSync(new URL('../src/engine/web-api.ts', import.meta.url), 'utf8');
  assert.ok(api.includes('startRttRaw('), 'rtt/start 走原始模式');
});

