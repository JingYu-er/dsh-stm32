/**
 * OpenOCD Tcl 内存后端。
 *
 * 采样只发 `mdb <addr> <count>`，不 halt / resume。ST-Link 实测目标运行时可直接读 RAM，
 * 单次 Tcl 往返约 10-15 ms；这样 Monitor 采样不会改变固件运行时序。
 * 采样命令和解析都是纯函数，方便离线测试与后续替换其它调试器后端。
 */
import { debugSessions } from "../debug-session.js";
import { tclRoundTrip } from "../probe-session.js";
import { existsSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
export const MONITOR_OWNER = "monitor";
export function buildMdbCommands(regions) {
    return regions.map((region) => ({
        name: region.name,
        address: region.address,
        size: region.size,
        command: "mdb 0x" + region.address.toString(16) + " " + String(region.size),
    }));
}
export function parseMdbReply(reply, expectedBytes) {
    const bytes = [];
    for (const line of reply.split(/\r?\n/u)) {
        const match = /(?:0x)?[0-9a-fA-F]+\s*:\s*(.*)$/u.exec(line);
        if (match === null)
            continue;
        for (const token of (match[1] ?? "").trim().split(/\s+/u)) {
            if (!/^[0-9a-fA-F]{1,2}$/u.test(token))
                continue;
            bytes.push(Number.parseInt(token, 16));
        }
    }
    if (bytes.length < expectedBytes)
        return null;
    return Buffer.from(bytes.slice(0, expectedBytes));
}
function errorMessage(error) {
    return error instanceof Error ? error.message : String(error);
}
export const openOcdTclBackend = {
    id: "openocd-tcl",
    label: "OpenOCD Tcl",
    async open(context) {
        debugSessions.configure(context.subprocess, [...context.binDirs]);
        const current = debugSessions.status();
        if (current.active && current.owner !== MONITOR_OWNER) {
            throw new Error("调试会话正在占用探针：先关闭调试会话，再开始 Monitor");
        }
        if (current.active) {
            await debugSessions.stop("Monitor 重新连接", { requireOwner: MONITOR_OWNER });
        }
        const configFile = typeof context.configFile === "string" ? context.configFile.trim() : "";
        let resolvedConfigFile = "";
        if (configFile !== "") {
            resolvedConfigFile = isAbsolute(configFile) ? configFile : resolve(context.projectDir, configFile);
            if (!existsSync(resolvedConfigFile)) {
                throw new Error("指定的 OpenOCD 配置不存在：" + resolvedConfigFile);
            }
        }
        const started = await debugSessions.start({
            projectDir: context.projectDir,
            elfPath: context.elfPath,
            backend: "openocd",
            owner: MONITOR_OWNER,
            reset: "none",
            idleTtlMs: 5 * 60_000,
            hardTtlMs: 12 * 60 * 60_000,
            ...(resolvedConfigFile === "" ? {} : { configFile: resolvedConfigFile }),
            ...(typeof context.adapterSpeed === "number" && Number.isFinite(context.adapterSpeed) && context.adapterSpeed > 0
                ? { adapterSpeed: context.adapterSpeed }
                : {}),
        });
        if (!started.ok || !started.active) {
            throw new Error(started.message || "Monitor 无法打开调试会话");
        }
        if (started.tclPort <= 0) {
            await debugSessions.stop("Monitor 需要 Tcl 端口", { requireOwner: MONITOR_OWNER });
            throw new Error("OpenOCD 没有暴露 Tcl RPC 端口，无法非侵入读取内存");
        }
        const tclPort = started.tclPort;
        /* 实测：openocd 打印 Listening 后 Tcl 口还要约 200 ms 才真正 accept；
         * 立即 tick 会被 ECONNREFUSED 判成三次失败而把刚开的会话停掉。先等 Tcl 口就绪再放行。 */
        const readyDeadline = Date.now() + 2_000;
        let tclReady = false;
        while (Date.now() < readyDeadline) {
            const ping = await tclRoundTrip(tclPort, ["version"], 400, context.signal).catch(() => undefined);
            if (ping?.ok === true && ping.replies.length > 0) {
                tclReady = true;
                break;
            }
            await new Promise((resolve) => setTimeout(resolve, 50));
        }
        if (!tclReady) {
            await debugSessions.stop("Monitor Tcl 未就绪", { requireOwner: MONITOR_OWNER });
            throw new Error("OpenOCD Tcl 口 " + String(tclPort) + " 在 2 秒内没有就绪");
        }
        /* attach 时若目标停在某处，先恢复运行；本来就在跑时 openocd 对这个命令通常只回空串。 */
        await tclRoundTrip(tclPort, ["resume"], 2_000, context.signal).catch(() => undefined);
        const readRegions = async (regions, signal) => {
            if (regions.length === 0)
                return new Map();
            const commands = buildMdbCommands(regions);
            const round = await tclRoundTrip(tclPort, commands.map((item) => item.command), 5_000, signal);
            if (!round.ok)
                throw new Error(round.error ?? "Tcl 内存读取失败");
            const result = new Map();
            for (let index = 0; index < commands.length; index += 1) {
                const item = commands[index];
                if (item === undefined)
                    continue;
                const parsed = parseMdbReply(round.replies[index] ?? "", item.size);
                if (parsed === null) {
                    throw new Error("读取 " + item.name + "（0x" + item.address.toString(16) + "）失败：" + (round.replies[index] ?? "").trim().slice(0, 120));
                }
                result.set(item.name, parsed);
            }
            debugSessions.touch();
            return result;
        };
        return {
            backend: "openocd-tcl",
            target: context.projectDir,
            async readMemory(address, size, signal) {
                const map = await readRegions([{ name: "memory", address, size }], signal);
                return map.get("memory") ?? Buffer.alloc(0);
            },
            readRegions,
            isAlive() {
                const status = debugSessions.status();
                return status.active && status.owner === MONITOR_OWNER && status.tclPort > 0;
            },
            async close() {
                await debugSessions.stop("Monitor 停止", { requireOwner: MONITOR_OWNER });
            },
        };
    },
};
