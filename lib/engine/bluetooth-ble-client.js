import { spawn } from "node:child_process";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
/** bleak 工作进程：连上设备后订阅所有 notify 特征，把收到的字节按行吐出来。 */
const WORKER_SCRIPT = String.raw `import asyncio
import base64
import json
import sys

from bleak import BleakClient


def emit(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


class Worker:
    def __init__(self) -> None:
        self.client = None
        self.subscribed = []

    async def connect(self, address: str) -> None:
        await self.close()
        client = BleakClient(address, timeout=12)
        await client.connect()
        self.client = client
        services = []
        subscribable = []
        for service in client.services:
            chars = []
            for char in service.characteristics:
                props = [str(prop) for prop in char.properties]
                chars.append({"uuid": str(char.uuid), "properties": props})
                if "notify" in props or "indicate" in props:
                    subscribable.append(str(char.uuid))
            services.append({"uuid": str(service.uuid), "characteristics": chars})
        emit({"type": "services", "address": address, "services": services, "subscribable": subscribable})
        for uuid in subscribable:
            try:
                await client.start_notify(uuid, self.on_data)
                self.subscribed.append(uuid)
            except Exception as error:  # noqa: BLE001
                emit({"type": "log", "message": "订阅失败：" + str(error)})
        emit({"type": "subscribed", "uuids": self.subscribed})

    def on_data(self, _sender, data: bytearray) -> None:
        emit({"type": "data", "data": base64.b64encode(bytes(data)).decode("ascii")})

    async def close(self) -> None:
        if self.client is not None:
            try:
                await self.client.disconnect()
            except Exception:
                pass
        self.client = None
        self.subscribed = []


async def main() -> None:
    work = Worker()
    loop = asyncio.get_running_loop()
    while True:
        line = await loop.run_in_executor(None, sys.stdin.readline)
        if not line:
            break
        try:
            command = json.loads(line)
        except Exception:
            continue
        op = command.get("op")
        if op == "connect":
            try:
                await work.connect(str(command.get("address", "")).upper())
            except Exception as error:  # noqa: BLE001
                emit({"type": "error", "message": str(error)})
        elif op == "disconnect":
            await work.close()
            emit({"type": "closed"})
            break
    await work.close()


asyncio.run(main())
`;
const RING_LIMIT = 8 * 1024 * 1024;
let ring = [];
let total = 0;
let worker;
let services = [];
let subscribed = [];
let lastError = "";
function ringPush(bytes) {
    if (bytes.length === 0)
        return;
    ring.push({ offset: total, bytes });
    total += bytes.length;
    let size = 0;
    let index = ring.length - 1;
    while (index >= 0) {
        size += ring[index]?.bytes.length ?? 0;
        if (size > RING_LIMIT)
            break;
        index -= 1;
    }
    ring = ring.slice(index + 1);
}
/** 按偏移增量取蓝牙收到的字节；偏移比总量还大说明缓冲被清过，回 reset。 */
export function readBtRaw(options) {
    const fromOffset = Math.max(0, Number(options.fromOffset) || 0);
    if (fromOffset > total) {
        ring = [];
        total = 0;
        return { chunks: [], nextOffset: 0, reset: true };
    }
    const chunks = ring
        .filter((chunk) => chunk.offset + chunk.bytes.length > fromOffset)
        .map((chunk) => ({ offset: chunk.offset, bytes: chunk.bytes.slice(Math.max(0, fromOffset - chunk.offset)) }));
    return { chunks, nextOffset: total, reset: false };
}
export function btStatus() {
    return {
        running: worker !== undefined && worker.exitCode === null,
        services: services.length,
        subscribed: subscribed.length,
        bytes: total,
        error: lastError,
    };
}
function handleMessage(message) {
    const type = String(message["type"] ?? "");
    if (type === "services") {
        services = Array.isArray(message["services"]) ? message["services"] : [];
        subscribed = [];
        lastError = "";
    }
    else if (type === "subscribed") {
        subscribed = Array.isArray(message["uuids"]) ? message["uuids"].map((item) => String(item)) : [];
    }
    else if (type === "data") {
        const base64 = String(message["data"] ?? "");
        if (base64 !== "")
            ringPush(Uint8Array.from(Buffer.from(base64, "base64")));
    }
    else if (type === "error") {
        lastError = String(message["message"] ?? "BLE 连接失败");
    }
}
function ensureWorker() {
    if (worker !== undefined && worker.exitCode === null)
        return worker;
    const dir = mkdtempSync(join(tmpdir(), "dsh-ble-worker-"));
    const file = join(dir, "worker.py");
    writeFileSync(file, WORKER_SCRIPT, "utf8");
    const child = spawn("python", ["-u", file], { windowsHide: true, env: process.env });
    let pending = "";
    child.stdout?.on("data", (chunk) => {
        pending += String(chunk);
        const lines = pending.split(/\r?\n/u);
        pending = lines.pop() ?? "";
        for (const line of lines) {
            if (line.trim() === "")
                continue;
            try {
                handleMessage(JSON.parse(line));
            }
            catch {
                /* 半行就丢掉 */
            }
        }
    });
    child.on("exit", () => {
        worker = undefined;
    });
    worker = child;
    return child;
}
function send(command) {
    ensureWorker().stdin?.write(JSON.stringify(command) + "\n");
}
/** 连接并订阅可通知的特征；返回服务表和实际订阅成功的 UUID。 */
export async function btConnect(address, seconds = 12) {
    lastError = "";
    services = [];
    subscribed = [];
    ring = [];
    total = 0;
    send({ op: "connect", address });
    const deadline = Date.now() + Math.max(6, seconds) * 1000;
    while (Date.now() < deadline) {
        if (subscribed.length > 0 || lastError !== "")
            break;
        await new Promise((resolve) => setTimeout(resolve, 200));
    }
    if (lastError !== "")
        return { ok: false, services: [], subscribed: [], message: lastError };
    if (services.length === 0)
        return { ok: false, services: [], subscribed: [], message: "连接超时：设备拒连或不在范围内" };
    const mapped = services.map((service) => {
        const chars = Array.isArray(service["characteristics"]) ? service["characteristics"] : [];
        const pick = (needle) => String(chars.find((char) => String(char["properties"] ?? "").includes(needle))?.["uuid"] ?? "");
        return {
            uuid: String(service["uuid"] ?? ""),
            notify: pick("notify"),
            write: pick("write"),
            read: pick("read"),
        };
    });
    return { ok: true, services: mapped, subscribed, message: "" };
}
export function btDisconnect() {
    if (worker !== undefined && worker.exitCode === null) {
        worker.stdin?.write(JSON.stringify({ op: "disconnect" }) + "\n");
        worker = undefined;
    }
    services = [];
    subscribed = [];
}
