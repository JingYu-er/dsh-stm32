import { createConnection, type Socket } from "node:net";
import { createSocket as createUdpSocket, type Socket as UdpSocket } from "node:dgram";

/**
 * WiFi 来源（S364）：ESP8266/ESP32 这类模块把串口数据透传到 TCP/UDP 端口。
 *
 * 与串口桥的区别：这里是**进程内** socket，收到的字节直接进内存环，
 * 由泵按偏移增量取走；不落临时文件（数据只在会话期间有效，天然跟「连接」同生命周期）。
 */
export type WifiKind = "tcp" | "udp";

export interface WifiStatusInfo {
  ok: boolean;
  open: boolean;
  kind: WifiKind;
  host: string;
  port: number;
  bytes: number;
  message: string;
}

const MAX_BUFFER = 8 * 1024 * 1024;

interface WifiState {
  socket: Socket | UdpSocket | null;
  kind: WifiKind;
  host: string;
  port: number;
  chunks: { offset: number; bytes: Buffer }[];
  total: number;
  dropped: number;
  message: string;
}

const state: WifiState = {
  socket: null,
  kind: "tcp",
  host: "",
  port: 0,
  chunks: [],
  total: 0,
  dropped: 0,
  message: "",
};

export function wifiStatus(): WifiStatusInfo {
  return {
    ok: true,
    open: state.socket !== null,
    kind: state.kind,
    host: state.host,
    port: state.port,
    bytes: state.total,
    message: state.message,
  };
}

function append(bytes: Buffer): void {
  if (bytes.length === 0) return;
  state.chunks.push({ offset: state.total, bytes });
  state.total += bytes.length;
  /* 只留最近 8 MB：超出就把最老的块丢掉。 */
  let held = state.chunks.reduce((sum, item) => sum + item.bytes.length, 0);
  while (held > MAX_BUFFER && state.chunks.length > 1) {
    const head = state.chunks.shift();
    held -= head === undefined ? 0 : head.bytes.length;
    state.dropped += head === undefined ? 0 : head.bytes.length;
  }
}

export function resetWifiBuffer(): void {
  state.chunks = [];
  state.total = 0;
  state.dropped = 0;
}

/** 按偏移取增量；连接重建或缓冲被裁时返回 reset，让调用方把偏移归零。 */
export function readWifiRaw(options: { fromOffset: number }): {
  ok: boolean;
  chunks: { offset: number; bytes: Buffer }[];
  nextOffset: number;
  reset: boolean;
  error?: string;
} {
  const from = Number.isFinite(options.fromOffset) ? Math.max(0, Math.round(options.fromOffset)) : 0;
  const first = state.chunks[0];
  const base = first === undefined ? state.total : first.offset;
  /* 偏移跑到未来了：说明中途清空/重连过，必须让调用方归零，否则会永远等不到数据。 */
  if (from > state.total) {
    return { ok: true, chunks: [], nextOffset: state.total, reset: true };
  }
  if (from < base) {
    const all = state.chunks.map((item) => ({ offset: item.offset, bytes: item.bytes }));
    return { ok: true, chunks: all, nextOffset: state.total, reset: true };
  }
  const chunks = state.chunks.filter((item) => item.offset + item.bytes.length > from);
  return { ok: true, chunks, nextOffset: state.total, reset: false };
}

export function closeWifi(): void {
  const socket = state.socket;
  state.socket = null;
  if (socket === null) return;
  try {
    if (state.kind === "udp") (socket as UdpSocket).close();
    else (socket as Socket).destroy();
  } catch {
    /* 关掉就行 */
  }
}

export function openWifi(options: { host: string; port: number; kind?: WifiKind }): { ok: boolean; error?: string } {
  const host = String(options.host ?? "").trim();
  const port = Math.round(Number(options.port ?? 0));
  const kind: WifiKind = options.kind === "udp" ? "udp" : "tcp";
  if (host === "") return { ok: false, error: "WiFi 地址不能为空（模块的 IP 或主机名）" };
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return { ok: false, error: "端口要 1..65535" };
  closeWifi();
  resetWifiBuffer();
  state.kind = kind;
  state.host = host;
  state.port = port;
  state.message = "";
  try {
    if (kind === "udp") {
      const socket = createUdpSocket("udp4");
      socket.on("message", (msg) => {
        append(Buffer.from(msg));
      });
      socket.on("error", (error) => {
        state.message = "UDP 出错：" + error.message;
      });
      socket.connect(port, host, () => {
        state.message = "UDP 已连 " + host + ":" + String(port);
      });
      state.socket = socket;
    } else {
      const socket = createConnection({ host: host, port: port }, () => {
        state.message = "TCP 已连 " + host + ":" + String(port);
      });
      socket.on("data", (chunk: Buffer) => {
        append(Buffer.from(chunk));
      });
      socket.on("error", (error) => {
        state.message = "TCP 出错：" + error.message;
      });
      socket.on("close", () => {
        if (state.socket === socket) {
          state.socket = null;
          state.message = "TCP 连接已断开";
        }
      });
      state.socket = socket;
    }
  } catch (error) {
    state.message = "连接失败：" + (error instanceof Error ? error.message : String(error));
    return { ok: false, error: state.message };
  }
  return { ok: true };
}
