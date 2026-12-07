import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";

/**
 * 扫描周围的 BLE 设备（S361）。
 *
 * Windows 没有命令行 BLE 扫描工具，且 PowerShell 5.1 **不能订阅 WinRT 事件**
 * （`Register-ObjectEvent` 直接报 "cannot subscribe to Windows RT events"）。
 * 所以这里用 csc 把一小段 C# 编成 DsBle.dll，由 PowerShell 只管调用；
 * csc、Windows.winmd、两个 facade 都从系统路径里找，找不到就把缺失项写进消息。
 */
export interface BleDevice {
  address: string;
  name: string;
  rssi: number;
  serviceUuids: string[];
}

export interface BleScanResult {
  ok: boolean;
  devices: BleDevice[];
  message: string;
  seconds: number;
}

const CS = `using System;
using System.Collections.Generic;
using System.Threading;
using Windows.Devices.Bluetooth.Advertisement;
using Windows.Foundation;

public static class DsBle
{
    public static string Scan(int seconds)
    {
        var found = new Dictionary<ulong, string>();
        var watcher = new BluetoothLEAdvertisementWatcher();
        watcher.ScanningMode = BluetoothLEScanningMode.Active;
        TypedEventHandler<BluetoothLEAdvertisementWatcher, BluetoothLEAdvertisementReceivedEventArgs> handler = (s, e) =>
        {
            var key = e.BluetoothAddress;
            if (found.ContainsKey(key)) return;
            var name = e.Advertisement.LocalName ?? "";
            var uuids = new List<string>();
            var list = e.Advertisement.ServiceUuids;
            if (list != null) { foreach (var u in list) uuids.Add(u.ToString()); }
            var esc = name.Replace("\\\\", "\\\\\\\\").Replace("\\"", "\\\\\\"");
            found[key] = "{\\"address\\":\\"" + key.ToString("X12") + "\\",\\"name\\":\\"" + esc + "\\",\\"rssi\\":" + e.RawSignalStrengthInDBm + ",\\"serviceUuids\\":[\\"" + string.Join("\\",\\"", uuids) + "\\"]}";
        };
        watcher.Received += handler;
        watcher.Start();
        Thread.Sleep(Math.Max(1, seconds) * 1000);
        watcher.Stop();
        return "[" + string.Join(",", found.Values) + "]";
    }
}
`;

const PS = `param([int]$Seconds = 6)
$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$dir = Join-Path $env:LOCALAPPDATA "dsh-stm32\\ble"
New-Item -ItemType Directory -Force -Path $dir | Out-Null
$dll = Join-Path $dir "DsBle.dll"
if (-not (Test-Path $dll)) {
  $csc = "C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe"
  if (-not (Test-Path $csc)) { throw "找不到 csc.exe（.NET Framework 4.x 是系统自带，被删过？）" }
  $kit = Get-ChildItem "C:\\Program Files (x86)\\Windows Kits\\10\\UnionMetadata" -Directory -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -like "10.*" } | Sort-Object Name -Descending | Select-Object -First 1
  if ($null -eq $kit) { throw "找不到 Windows SDK 的 UnionMetadata（需要 Windows 10 SDK）" }
  $winmd = Join-Path $kit.FullName "Windows.winmd"
  $facades = "C:\\Program Files (x86)\\Reference Assemblies\\Microsoft\\Framework\\.NETFramework\\v4.7.2\\Facades"
  if (-not (Test-Path (Join-Path $facades "System.Runtime.dll"))) { throw "找不到 .NET Framework 4.7.2 的 Facades 目录" }
  $cs = Join-Path $dir "DsBle.cs"
  Set-Content -Path $cs -Value $Code -Encoding UTF8
  & $csc /nologo /target:library "/out:$dll" "/r:$(Join-Path $facades 'System.Runtime.dll')" "/r:$(Join-Path $facades 'System.Runtime.InteropServices.WindowsRuntime.dll')" "/r:$winmd" $cs | Out-Null
  if (-not (Test-Path $dll)) { throw "编译 DsBle.dll 失败（csc 报错见上）" }
}
Add-Type -Path $dll
[DsBle]::Scan($Seconds)
`;

export function parseBleScan(stdout: string): BleDevice[] {
  const text = stdout.trim();
  if (text === "") return [];
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  const list = Array.isArray(value) ? value : [value];
  const devices: BleDevice[] = [];
  for (const item of list) {
    if (item === null || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const address = String(row["address"] ?? "").trim();
    if (address === "") continue;
    const uuids = Array.isArray(row["serviceUuids"]) ? (row["serviceUuids"] as unknown[]).map((x) => String(x)).filter((x) => x !== "") : [];
    devices.push({
      address,
      name: String(row["name"] ?? "").trim(),
      rssi: Number(row["rssi"] ?? 0) || 0,
      serviceUuids: uuids,
    });
  }
  return devices.sort((a, b) => b.rssi - a.rssi);
}

export async function scanBleDevices(options: { seconds?: number; env?: Record<string, string | undefined> } = {}): Promise<BleScanResult> {
  const seconds = Math.max(2, Math.min(20, Math.round(Number(options.seconds ?? 6))));
  const dir = mkdtempSync(join(tmpdir(), "dsh-ble-"));
  const file = join(dir, "scan.ps1");
  /* 把 C# 源码塞进 PowerShell 的 here-string，避免转义地狱。 */
  const script = PS.replace("$Code", "@'\n" + CS + "'@");
  /* PowerShell 5.1 按 ANSI 读 .ps1，脚本里有中文就必须带 BOM，否则引号会被吃掉。 */
  writeFileSync(file, "\uFEFF" + script, "utf8");
  const output = await new Promise<{ ok: boolean; stdout: string; stderr: string }>((resolve) => {
    const child = spawn("powershell", ["-NoProfile", "-ExecutionPolicy", "Bypass", "-File", file, "-Seconds", String(seconds)], {
      windowsHide: true,
      env: options.env ?? process.env,
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (chunk) => { stdout += String(chunk); });
    child.stderr?.on("data", (chunk) => { stderr += String(chunk); });
    child.on("error", (error) => resolve({ ok: false, stdout, stderr: stderr + String(error) }));
    child.on("close", (code) => resolve({ ok: code === 0, stdout, stderr }));
  });
  if (!output.ok) {
    const detail = output.stderr.trim().split(/\r?\n/u).slice(0, 3).join(" ").slice(0, 400);
    return { ok: false, devices: [], seconds, message: "BLE 扫描失败：" + (detail === "" ? "PowerShell 退出码非 0" : detail) };
  }
  const devices = parseBleScan(output.stdout);
  return {
    ok: true,
    devices,
    seconds,
    message: devices.length === 0 ? "这 " + String(seconds) + " 秒里没收到任何 BLE 广播；确认模块上电并处于广播状态。" : "",
  };
}

/** 供测试用：把 C# 源码和脚本拿出来看，不需要真的编译。 */
export function bleHelperSource(): { cs: string; ps: string } {
  return { cs: CS, ps: PS };
}

export function bleHelperCachePath(): string {
  return join(process.env["LOCALAPPDATA"] ?? homedir(), "dsh-stm32", "ble", "DsBle.dll");
}

export function bleHelperCached(): boolean {
  try {
    return existsSync(bleHelperCachePath());
  } catch {
    return false;
  }
}

void mkdirSync;
