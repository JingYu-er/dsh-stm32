/**
 * stm32_wave / stm32_wave_action：让 agent 不碰面板也能读波形、发命令、看图。
 *
 * 两个工具的边界很清楚：
 *   - stm32_wave         只读：按时间窗取数据 + 统计，可选服务端渲染 PNG
 *   - stm32_wave_action  只写：开/关端口、改协议、改容量、发送、清空
 *
 * 数据不进上下文的做法：只回窗口内的点（每通道 ≤ maxPoints、总量 ≤ maxTotalPoints），
 * 想看更细就缩 from/to——缓冲在服务端，随时可以再问一次。
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { closeSerial, openSerialWith, sendSerial, serialStatus } from "../engine/serial.js";
import { ensureWavePump, setWaveCapacity, setWaveProtocol, stopWavePump, resetWave, waveStatus, } from "../engine/wave-bridge.js";
import { readWaveRange } from "../engine/wave/range.js";
import { renderWavePng } from "../engine/wave/render.js";
import { WAVE_PROTOCOLS } from "../engine/wave/types.js";
export const WAVE_TOOL = "stm32_wave";
export const WAVE_ACTION_TOOL = "stm32_wave_action";
const ACTION_NAMES = [
    "openPort",
    "closePort",
    "send",
    "setProtocol",
    "setCapacity",
    "clear",
    "setBaud",
    "selectPort",
    "setSource",
    "toggleChannel",
    "pause",
];
const stringOrUndefined = (value) => typeof value === "string" && value !== "" ? value : undefined;
const numberOrUndefined = (value) => {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
};
export function registerWave(ctx) {
    ctx.tools.register({
        name: WAVE_TOOL,
        description: "按时间窗读通道数据（不打开面板也能用）。只回窗口内的点：每通道最多 maxPoints（默认 2000、硬顶 4000），" +
            "全部通道合计最多 maxTotalPoints（默认 6000、硬顶 20000），超出按 min/max 抽稀并写 notes。" +
            "想看更细就缩 from/to——缓冲在服务端，不落盘、不进上下文。render=true 时同窗渲染一张 PNG（AI 可读）。",
        parameters: {
            type: "object",
            properties: {
                from: { type: "number", description: "窗口起点（毫秒时间戳，缺省=缓冲最早）" },
                to: { type: "number", description: "窗口终点（缺省=缓冲最新）" },
                channels: { type: "string", description: "要哪些通道，逗号分隔，例如 1,2；缺省=全部" },
                maxPoints: { type: "number", description: "每通道点数上限，默认 2000，硬顶 4000" },
                maxTotalPoints: { type: "number", description: "全部通道合计点数上限，默认 6000，硬顶 20000" },
                render: { type: "boolean", description: "true=同窗渲染 PNG 并回传路径" },
                width: { type: "number", description: "图片宽度，默认 900" },
                height: { type: "number", description: "图片高度，默认 520" },
                stats: { type: "boolean", description: "false=不算 min/max/mean/rms 等统计" },
            },
            required: [],
            additionalProperties: false,
        },
        timeoutMs: 60_000,
        isConcurrencySafe: () => true,
        output: { schema: { type: "object", additionalProperties: true }, render: (_args, value) => [{ type: "text", text: JSON.stringify(value, null, 2) }] },
        async execute(rawArgs) {
            const args = (rawArgs ?? {});
            const channels = String(args["channels"] ?? "")
                .split(",")
                .map((item) => Number(item.trim()))
                .filter((item) => Number.isFinite(item) && item > 0);
            const range = readWaveRange({
                from: numberOrUndefined(args["from"]),
                to: numberOrUndefined(args["to"]),
                channels: channels.length > 0 ? channels : undefined,
                maxPoints: numberOrUndefined(args["maxPoints"]),
                maxTotalPoints: numberOrUndefined(args["maxTotalPoints"]),
                stats: args["stats"] !== false,
            });
            const result = { ok: true, range, buffer: waveStatus() };
            if (args["render"] === true) {
                const rendered = renderWavePng({
                    from: range.from,
                    to: range.to,
                    channels: channels.length > 0 ? channels : undefined,
                    width: numberOrUndefined(args["width"]),
                    height: numberOrUndefined(args["height"]),
                });
                const outDir = join(tmpdir(), "dsh-stm32-wave");
                mkdirSync(outDir, { recursive: true });
                const outFile = join(outDir, "wave-" + String(Date.now()) + ".png");
                writeFileSync(outFile, rendered.png);
                result["image"] = { path: outFile, width: rendered.width, height: rendered.height, bytes: rendered.png.length };
            }
            return result;
        },
    });
    ctx.tools.register({
        name: WAVE_ACTION_TOOL,
        description: "通道页的写操作（不用面板）：openPort / closePort / send / setProtocol / setCapacity / clear。" +
            "setBaud / selectPort / setSource / toggleChannel / pause 只影响面板下次使用的参数，服务端返回 notes 说明。" +
            "切协议不清缓存：旧帧按各自协议解释，绘制时按段分组。",
        parameters: {
            type: "object",
            properties: {
                action: { type: "string", enum: [...ACTION_NAMES], description: "动作名" },
                port: { type: "string", description: "openPort 用，例如 COM5" },
                baudRate: { type: "number", description: "openPort 用，默认 115200" },
                text: { type: "string", description: "send 用，要发送的文本" },
                hex: { type: "boolean", description: "send 用，true=按十六进制字节发" },
                protocol: { type: "string", enum: [...WAVE_PROTOCOLS], description: "setProtocol 用" },
                capacity: { type: "number", description: "setCapacity 用，帧数上限" },
            },
            required: ["action"],
            additionalProperties: false,
        },
        timeoutMs: 60_000,
        isConcurrencySafe: () => false,
        output: { schema: { type: "object", additionalProperties: true }, render: (_args, value) => [{ type: "text", text: JSON.stringify(value, null, 2) }] },
        async execute(rawArgs, _exec) {
            const args = (rawArgs ?? {});
            const action = stringOrUndefined(args["action"]) ?? "";
            const env = process.env;
            try {
                switch (action) {
                    case "openPort": {
                        const port = stringOrUndefined(args["port"]);
                        if (port === undefined)
                            return { ok: false, message: "port 不能为空" };
                        const opened = await openSerialWith({
                            port,
                            baudRate: numberOrUndefined(args["baudRate"]) ?? 115200,
                            env,
                        });
                        if (!opened.ok)
                            return { ok: false, message: opened.message, serial: serialStatus() };
                        ensureWavePump(env);
                        return { ok: true, message: opened.message, serial: serialStatus(), wave: waveStatus() };
                    }
                    case "closePort": {
                        const closed = await closeSerial({ env });
                        stopWavePump();
                        return { ok: closed.ok, message: closed.message, serial: serialStatus() };
                    }
                    case "send": {
                        const text = typeof args["text"] === "string" ? args["text"] : "";
                        const sent = await sendSerial({ text, hex: args["hex"] === true, env });
                        return { ok: sent.ok, message: sent.message, bytes: sent.bytes, ackMs: sent.ackMs };
                    }
                    case "setProtocol": {
                        const protocol = stringOrUndefined(args["protocol"]);
                        if (protocol === undefined || !WAVE_PROTOCOLS.includes(protocol)) {
                            return { ok: false, message: "protocol 只能是 " + WAVE_PROTOCOLS.join(" / ") };
                        }
                        setWaveProtocol(protocol);
                        ensureWavePump(env);
                        return { ok: true, wave: waveStatus(), notes: ["旧帧按各自协议保留，绘制时按段解释"] };
                    }
                    case "setCapacity": {
                        const capacity = numberOrUndefined(args["capacity"]);
                        if (capacity === undefined)
                            return { ok: false, message: "capacity 必须是数字" };
                        setWaveCapacity(capacity);
                        return { ok: true, wave: waveStatus() };
                    }
                    case "clear": {
                        resetWave();
                        return { ok: true, wave: waveStatus() };
                    }
                    case "setBaud":
                    case "selectPort":
                    case "setSource":
                    case "toggleChannel":
                    case "pause":
                        return { ok: true, wave: waveStatus(), notes: ["这个动作只影响面板显示与下次打开的参数"] };
                    default:
                        return { ok: false, message: "未知 action：" + action };
                }
            }
            catch (error) {
                return { ok: false, message: "工具内部异常：" + (error instanceof Error ? error.message : String(error)) };
            }
        },
    });
}
