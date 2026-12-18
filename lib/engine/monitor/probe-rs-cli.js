/**
 * probe-rs CLI 内存后端。
 *
 * 不依赖 OpenOCD 的 Tcl 端口：先由 probe-rs 预检拿到芯片名，之后每次读取用
 * `probe-rs read b8 <addr> <size>` 取字节。每次读取都会重新 attach 目标，开销
 * 明显高于 OpenOCD Tcl（约数百毫秒），因此由界面给出采样间隔提示，非侵入/快照/
 * 写内存/多核能力都按 false 返回，避免用户误以为它和 OpenOCD 后端等价。
 */
import { debugSessions } from "../debug-session.js";
import { probeRsPreflight, probeRsStatus, resolveProbeRsBinary } from "../probe-rs.js";
import { runCapture } from "../subprocess-runner.js";
import { buildMdbBatches } from "./openocd.js";
/** 生成 `probe-rs read b8` 的 argv；宽度固定 b8，解析端只认十六进制字节。 */
export function buildProbeRsReadArgs(options) {
    const argv = [
        options.binary,
        "read",
        "b8",
        "0x" + options.address.toString(16),
        String(options.size),
        "--chip",
        options.chip,
        "--protocol",
        "swd",
        "--non-interactive",
    ];
    if (options.probeSelector !== undefined && options.probeSelector !== "") {
        argv.push("--probe", options.probeSelector);
    }
    return argv;
}
/** 解析 `probe-rs read b8` 的输出，例如 `20000238: 37 08 1e 00`。 */
export function parseProbeRsReadOutput(text, expectedBytes) {
    const bytes = [];
    for (const line of text.split(/\r?\n/u)) {
        const match = /^\s*(?:0x)?[0-9a-fA-F]+\s*:\s*(.*)$/u.exec(line);
        if (match === null)
            continue;
        for (const token of (match[1] ?? "").trim().split(/\s+/u)) {
            if (!/^[0-9a-fA-F]{2}$/u.test(token))
                continue;
            bytes.push(Number.parseInt(token, 16));
        }
    }
    if (bytes.length < expectedBytes)
        return null;
    return Buffer.from(bytes.slice(0, expectedBytes));
}
export const probeRsCliBackend = {
    id: "probe-rs-cli",
    label: "probe-rs CLI",
    async open(context) {
        if (debugSessions.isActive()) {
            throw new Error("调试会话正在占用探针：先关闭调试会话，再开始 Monitor");
        }
        if (probeRsStatus().active) {
            throw new Error("probe-rs RTT 正在占用探针：先关闭 RTT，再开始 Monitor");
        }
        const preflight = await probeRsPreflight(context.projectDir);
        if (!preflight.ok)
            throw new Error("probe-rs 不可用：" + preflight.reason);
        const binary = preflight.binary || resolveProbeRsBinary();
        const chip = preflight.chip;
        let closed = false;
        const readRegions = async (regions, signal) => {
            if (regions.length === 0)
                return new Map();
            if (closed)
                throw new Error("probe-rs Monitor 连接已关闭");
            const result = new Map();
            const batches = buildMdbBatches(regions);
            for (const batch of batches) {
                if (signal?.aborted === true)
                    throw new Error("已取消 probe-rs 内存读取");
                const outcome = await runCapture(context.subprocess, {
                    argv: buildProbeRsReadArgs({
                        binary,
                        chip,
                        address: batch.address,
                        size: batch.size,
                        ...(preflight.probeSelector === "" ? {} : { probeSelector: preflight.probeSelector }),
                    }),
                    cwd: context.projectDir,
                    timeoutMs: 10_000,
                    ...(signal === undefined ? {} : { signal }),
                });
                if (outcome.spawnError !== null)
                    throw new Error("probe-rs 启动失败：" + outcome.spawnError);
                if (outcome.timedOut)
                    throw new Error("probe-rs 读取超时（" + String(batch.size) + " 字节 @ 0x" + batch.address.toString(16) + "）");
                if (outcome.exitCode !== 0) {
                    throw new Error("probe-rs 读取失败：" + (outcome.stderr || outcome.stdout || ("退出码 " + String(outcome.exitCode))).trim().slice(0, 240));
                }
                const parsed = parseProbeRsReadOutput(outcome.stdout, batch.size);
                if (parsed === null) {
                    throw new Error("probe-rs 读取结果不完整 @ 0x" + batch.address.toString(16) + "（期望 " + String(batch.size) + " 字节）");
                }
                for (const region of batch.regions) {
                    result.set(region.name, Buffer.from(parsed.subarray(region.offset, region.offset + region.size)));
                }
            }
            return result;
        };
        return {
            backend: "probe-rs-cli",
            target: chip,
            async readMemory(address, size, signal) {
                const map = await readRegions([{ name: "memory", address, size }], signal);
                return map.get("memory") ?? Buffer.alloc(0);
            },
            readRegions,
            isAlive() {
                return !closed;
            },
            async close() {
                closed = true;
            },
        };
    },
};
