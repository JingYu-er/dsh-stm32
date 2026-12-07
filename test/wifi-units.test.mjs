import test from "node:test";
import assert from "node:assert/strict";
import { openWifi, closeWifi, wifiStatus, readWifiRaw, resetWifiBuffer } from "../lib/engine/wifi.js";

test("WiFi 参数不合规要直接拒绝，不能带着空地址去连（S364）", () => {
  const noHost = openWifi({ host: "", port: 8080 });
  assert.equal(noHost.ok, false);
  assert.match(noHost.error ?? "", /地址|host/iu);

  const badPort = openWifi({ host: "192.168.4.1", port: 0 });
  assert.equal(badPort.ok, false);
  assert.match(badPort.error ?? "", /端口|port/iu);

  const tooBig = openWifi({ host: "192.168.4.1", port: 70000 });
  assert.equal(tooBig.ok, false);
});

test("未连接时状态稳定：没开、字节为 0、读不到数据也不抛（S364）", () => {
  closeWifi();
  const status = wifiStatus();
  assert.equal(status.open, false);
  assert.equal(status.bytes, 0);

  const raw = readWifiRaw({ fromOffset: 0 });
  assert.equal(raw.chunks.length, 0);
  assert.equal(raw.reset, false);
  assert.equal(typeof raw.nextOffset, "number");
});

test("清空缓冲后偏移从头开始（S364）", () => {
  resetWifiBuffer();
  const raw = readWifiRaw({ fromOffset: 12345 });
  assert.equal(raw.reset, true);
  assert.equal(raw.chunks.length, 0);
});
