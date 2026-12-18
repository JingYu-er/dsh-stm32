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
/**
 * 合并重叠或相邻的内存区域，减少 OpenOCD mdb 命令数量。
 * maxGap 是两个区域之间允许跳过的最大空闲字节数；默认 0，只合并真正连续或重叠的区域，
 * 避免为了少量收益读取未映射地址。返回的每个 region 都带在合并缓冲区里的偏移。
 */
export function buildMdbBatches(regions, maxGap = 0) {
    const valid = regions
        .filter((region) => Number.isFinite(region.address) && region.address >= 0 && Number.isInteger(region.size) && region.size > 0)
        .slice()
        .sort((left, right) => left.address - right.address || left.size - right.size);
    const batches = [];
    for (const region of valid) {
        const end = region.address + region.size;
        const last = batches[batches.length - 1];
        if (last !== undefined && region.address <= last.address + last.size + Math.max(0, maxGap)) {
            const offset = region.address - last.address;
            const needed = end - last.address;
            if (needed > last.size) {
                last.size = needed;
                last.command = "mdb 0x" + last.address.toString(16) + " " + String(last.size);
            }
            last.regions.push({ name: region.name, offset, size: region.size, address: region.address });
            continue;
        }
        batches.push({
            address: region.address,
            size: region.size,
            command: "mdb 0x" + region.address.toString(16) + " " + String(region.size),
            regions: [{ name: region.name, offset: 0, size: region.size, address: region.address }],
        });
    }
    return batches;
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
/** 按字节生成 OpenOCD 写内存命令；不依赖主机字节序，目标字节序已在编码阶段处理。 */
export function buildWriteCommands(address, data) {
    const commands = [];
    for (let index = 0; index < data.length; index += 1) {
        const value = data[index] ?? 0;
        commands.push("mwb 0x" + (address + index).toString(16) + " 0x" + value.toString(16).padStart(2, "0"));
    }
    return commands;
}
/** 解析 OpenOCD `target names` 的 Tcl 列表回复（目标名可能带大括号或引号）。 */
export function parseTargetNames(reply) {
    const text = reply.trim().replace(/^\{|\}$/gu, "").trim();
    if (text === "")
        return [];
    const names = [];
    for (const token of text.split(/\s+/u)) {
        const name = token.replace(/^[\{"']+|[\}"']+$/gu, "");
        if (name !== "" && !names.includes(name))
            names.push(name);
    }
    return names;
}
/** 解析 target 对象 cget -ap-num 的数字回复；不是数字返回 null。 */
export function parseTargetApNumber(reply) {
    const text = reply.trim();
    if (text === "")
        return null;
    const match = /^(?:0x([0-9a-fA-F]+)|(\d+))$/u.exec(text);
    if (match === null)
        return null;
    const value = match[1] !== undefined ? Number.parseInt(match[1], 16) : Number.parseInt(match[2] ?? "", 10);
    return Number.isFinite(value) ? value : null;
}
/** 把 `target names` 与各目标的 `cget -ap-num` 回复整理为可用目标核列表。 */
export function buildMonitorTargetList(names, probeReplies, current) {
    return names.map((name, index) => ({
        name,
        accessPort: parseTargetApNumber(probeReplies[index] ?? ""),
        current: current !== "" && name === current,
    }));
}
export function targetNameForAccessPort(names, accessPort) {
    if (names.length === 0)
        return "";
    if (accessPort === 0) {
        if (names.length === 1)
            return names[0] ?? "";
        const cpu0 = names.find((name) => /(^|[._-])cpu0$/u.test(name));
        if (cpu0 !== undefined)
            return cpu0;
    }
    const indexed = names.find((name) => new RegExp("(^|[._-])cpu" + String(accessPort) + "$", "u").test(name));
    if (indexed !== undefined)
        return indexed;
    const numericIndexed = names.find((name) => new RegExp("(^|[._-])cpu" + String(accessPort) + "[._-]", "u").test(name));
    return numericIndexed ?? "";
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
        let selectedTarget = "";
        const requestedTarget = typeof context.targetName === "string" ? context.targetName.trim() : "";
        const requestedPort = context.accessPort;
        if (requestedTarget !== "" || requestedPort !== undefined) {
            const namesRound = await tclRoundTrip(tclPort, ["target names"], 2_000, context.signal);
            const targetNames = namesRound.ok ? parseTargetNames(namesRound.replies[0] ?? "") : [];
            if (requestedTarget !== "") {
                if (!/^[A-Za-z0-9_.:-]+$/u.test(requestedTarget)) {
                    await debugSessions.stop("Monitor 目标核名称非法", { requireOwner: MONITOR_OWNER });
                    throw new Error("OpenOCD 目标核名称包含非法字符：" + requestedTarget);
                }
                selectedTarget = requestedTarget;
            }
            else {
                const port = Number(requestedPort);
                if (!Number.isInteger(port) || port < 0) {
                    await debugSessions.stop("Monitor 访问端口非法", { requireOwner: MONITOR_OWNER });
                    throw new Error("访问端口必须是 0–255 的整数");
                }
                let matched = "";
                if (targetNames.length > 0) {
                    const probes = await tclRoundTrip(tclPort, targetNames.map((name) => name + " cget -ap-num"), 2_000, context.signal);
                    if (probes.ok) {
                        for (let index = 0; index < targetNames.length; index += 1) {
                            if (parseTargetApNumber(probes.replies[index] ?? "") === port) {
                                matched = targetNames[index] ?? "";
                                break;
                            }
                        }
                    }
                }
                if (matched === "")
                    matched = targetNameForAccessPort(targetNames, port);
                if (matched === "") {
                    await debugSessions.stop("Monitor 找不到访问端口", { requireOwner: MONITOR_OWNER });
                    throw new Error("找不到访问端口 " + String(port) + " 对应的 OpenOCD 目标核"
                        + (targetNames.length > 0 ? "（可用：" + targetNames.join("、") + "）" : "（没有发现任何 target）")
                        + "；可在探针配置里填写目标核名称");
                }
                selectedTarget = matched;
            }
            const selectRound = await tclRoundTrip(tclPort, ["targets " + selectedTarget, "target current"], 2_000, context.signal);
            const current = selectRound.ok ? (selectRound.replies[1] ?? "").trim() : "";
            if (!selectRound.ok || current === "" || current !== selectedTarget) {
                await debugSessions.stop("Monitor 目标核切换失败", { requireOwner: MONITOR_OWNER });
                throw new Error("切换 OpenOCD 目标核失败：" + selectedTarget + (selectRound.error === null ? "" : "（" + selectRound.error + "）"));
            }
        }
        /* attach 时若目标停在某处，先恢复运行；本来就在跑时 openocd 对这个命令通常只回空串。 */
        await tclRoundTrip(tclPort, ["resume"], 2_000, context.signal).catch(() => undefined);
        const targetCheck = await tclRoundTrip(tclPort, ["target names", "target current"], 2_000, context.signal).catch(() => undefined);
        if (targetCheck?.ok === true) {
            const names = parseTargetNames(targetCheck.replies[0] ?? "");
            const current = (targetCheck.replies[1] ?? "").trim();
            if (names.length === 0 || current === "") {
                await debugSessions.stop("Monitor 目标未识别", { requireOwner: MONITOR_OWNER });
                throw new Error("目标未识别：OpenOCD 没有可用目标（检查探针、目标供电、SWD 连接与芯片配置）");
            }
            if (selectedTarget === "")
                selectedTarget = current;
        }
        const readRegions = async (regions, signal) => {
            if (regions.length === 0)
                return new Map();
            const batches = buildMdbBatches(regions);
            const round = await tclRoundTrip(tclPort, batches.map((item) => item.command), 5_000, signal);
            if (!round.ok)
                throw new Error(round.error ?? "Tcl 内存读取失败");
            const result = new Map();
            for (let index = 0; index < batches.length; index += 1) {
                const batch = batches[index];
                if (batch === undefined)
                    continue;
                const parsed = parseMdbReply(round.replies[index] ?? "", batch.size);
                if (parsed === null) {
                    const names = batch.regions.map((item) => item.name).join("、");
                    throw new Error("读取 " + names + "（0x" + batch.address.toString(16) + "，" + String(batch.size) + " 字节）失败："
                        + (round.replies[index] ?? "").trim().slice(0, 120));
                }
                for (const region of batch.regions) {
                    result.set(region.name, Buffer.from(parsed.subarray(region.offset, region.offset + region.size)));
                }
            }
            debugSessions.touch();
            return result;
        };
        const readSnapshotRegions = async (regions, signal) => {
            if (regions.length === 0)
                return new Map();
            const halt = await tclRoundTrip(tclPort, ["halt"], 3_000, signal);
            if (!halt.ok)
                throw new Error("快照读取：暂停目标失败" + (halt.error === null ? "" : "（" + halt.error + "）"));
            try {
                return await readRegions(regions, signal);
            }
            finally {
                await tclRoundTrip(tclPort, ["resume"], 2_000, signal).catch(() => undefined);
            }
        };
        return {
            backend: "openocd-tcl",
            target: selectedTarget === "" ? context.projectDir : selectedTarget,
            async readMemory(address, size, signal) {
                const map = await readRegions([{ name: "memory", address, size }], signal);
                return map.get("memory") ?? Buffer.alloc(0);
            },
            readRegions,
            readSnapshotRegions,
            async writeMemory(address, data, signal) {
                if (data.length === 0)
                    return;
                const halt = await tclRoundTrip(tclPort, ["halt"], 3_000, signal);
                if (!halt.ok)
                    throw new Error("写入前暂停目标失败" + (halt.error === null ? "" : "（" + halt.error + "）"));
                try {
                    const commands = buildWriteCommands(address, data);
                    const round = await tclRoundTrip(tclPort, commands, 5_000, signal);
                    if (!round.ok)
                        throw new Error(round.error ?? "Tcl 内存写入失败");
                    for (const reply of round.replies) {
                        if (/error|invalid|failed|cannot|not halted|unknown command/iu.test(reply)) {
                            throw new Error("写入失败：" + reply.trim().slice(0, 160));
                        }
                    }
                }
                finally {
                    await tclRoundTrip(tclPort, ["resume"], 2_000, signal).catch(() => undefined);
                }
                debugSessions.touch();
            },
            async listTargets() {
                const namesRound = await tclRoundTrip(tclPort, ["target names"], 2_000);
                if (!namesRound.ok)
                    throw new Error(namesRound.error ?? "读取 OpenOCD 目标核列表失败");
                const names = parseTargetNames(namesRound.replies[0] ?? "");
                const currentRound = await tclRoundTrip(tclPort, ["target current"], 2_000);
                const current = currentRound.ok ? (currentRound.replies[0] ?? "").trim() : "";
                let replies = [];
                if (names.length > 0) {
                    const probes = await tclRoundTrip(tclPort, names.map((name) => name + " cget -ap-num"), 2_000);
                    if (probes.ok)
                        replies = probes.replies;
                }
                return buildMonitorTargetList(names, replies, current);
            },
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
