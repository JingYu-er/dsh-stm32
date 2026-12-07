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
  assert.ok(engine.indexOf("uFEFF") >= 0, "PowerShell 5.1 读中文脚本必须带 BOM");
});

test("客户端：BLE 模式能扫描并列设备，SPP 仍是虚拟串口（S361）", () => {
  const client = read("client/client.js");
  assert.ok(client.includes("const [bleDevices, setBleDevices] = useState([])"), "要有 BLE 设备状态");
  assert.ok(client.includes('callApi("GET", "bluetooth/ble/scan?seconds=6")'), "要走 BLE 扫描接口");
  assert.ok(client.includes("bleAddress"), "要记住选中设备的地址");
  assert.ok(client.includes("dBm"), "设备条目要显示信号强度");
  assert.ok(client.includes("经典蓝牙（SPP）"), "SPP 模式仍保留");
});

test("服务端：路由表里有 /bluetooth/ble/scan（S361）", () => {
  const api = read("src/engine/web-api.ts");
  assert.ok(api.includes('WEB_API_PREFIX + "/bluetooth/ble/scan"'), "BLE 扫描路由要登记");
});
