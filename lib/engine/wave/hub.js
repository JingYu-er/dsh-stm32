/**
 * 波形 Hub：把解码器的输出攒进每通道一个环形缓冲，并给 SSE 推增量留一个取件口。
 *
 * 两个读口分工明确：
 *   - take()     —— 自上次 take 以来新解出的帧，取走并清空。SSE 每 50 ms 推一次增量用这个，
 *                   不能每次推整个窗口（通道多的时候整窗口是几十万个点）。
 *   - snapshot() —— 整段窗口（最旧 → 最新），给重连/回放一次性补齐用。
 *
 * 环形缓冲只保留最近 capacity 帧；通道数随帧长大（后出现的通道，历史样本补 NaN）。
 */
import { createBinaryDecoder } from "./binary.js";
import { createFrameDecoder } from "./frame.js";
import { createRawDecoder } from "./raw.js";
import { createTextDecoder } from "./text.js";
/** 默认保留 50000 帧。 */
export const WAVE_HUB_DEFAULT_CAPACITY = 50_000;
/** 容量上下限：1 帧（只留最新）到 200 万帧（约 8 MB/通道的 float32）。 */
export const WAVE_HUB_MIN_CAPACITY = 1;
export const WAVE_HUB_MAX_CAPACITY = 2_000_000;
function createDecoder(protocol) {
    switch (protocol) {
        case "text":
            return createTextDecoder();
        case "binary":
            return createBinaryDecoder();
        case "frame":
            return createFrameDecoder();
        case "raw":
            return createRawDecoder();
        default: {
            const impossible = protocol;
            throw new Error("不认识的波形协议：" + String(impossible));
        }
    }
}
function clampCapacity(capacity) {
    if (!Number.isFinite(capacity))
        return WAVE_HUB_DEFAULT_CAPACITY;
    const rounded = Math.floor(capacity);
    if (rounded < WAVE_HUB_MIN_CAPACITY)
        return WAVE_HUB_MIN_CAPACITY;
    if (rounded > WAVE_HUB_MAX_CAPACITY)
        return WAVE_HUB_MAX_CAPACITY;
    return rounded;
}
function makeStore(capacity) {
    return { capacity, head: 0, count: 0, times: new Float64Array(capacity), columns: [] };
}
/** 升序取出环形缓冲里的 [时刻, 各通道值]。 */
function drainStore(store) {
    const out = [];
    if (store.count === 0)
        return out;
    const start = (store.head - store.count + store.capacity) % store.capacity;
    for (let i = 0; i < store.count; i += 1) {
        const index = (start + i) % store.capacity;
        const ch = [];
        for (const column of store.columns)
            ch.push(column[index] ?? Number.NaN);
        out.push({ t: store.times[index] ?? 0, ch });
    }
    return out;
}
function writeStore(store, frame) {
    while (store.columns.length < frame.ch.length) {
        const column = new Float32Array(store.capacity);
        column.fill(Number.NaN);
        store.columns.push(column);
    }
    const index = store.head;
    store.times[index] = frame.t;
    for (let i = 0; i < store.columns.length; i += 1) {
        const column = store.columns[i];
        if (column === undefined)
            continue;
        column[index] = frame.ch[i] ?? Number.NaN;
    }
    store.head = (store.head + 1) % store.capacity;
    if (store.count < store.capacity)
        store.count += 1;
}
export function createWaveHub(options) {
    let protocol = options.protocol;
    let decoder = createDecoder(protocol);
    let store = makeStore(clampCapacity(options.capacity ?? WAVE_HUB_DEFAULT_CAPACITY));
    let pending = [];
    let bytes = 0;
    let frames = 0;
    let dropped = 0;
    let recent = [];
    let lastPushAt = 0;
    /**
     * 同一块字节里解出的多帧其实来自不同时刻：泵每 40 ms 读一次，一块里常有 8–10 帧。
     * 若整块共用一个时间戳，画布会把它们堆在同一个 x 上，看起来像竖直锯齿。
     * 这里按「距上次读数的间隔」均分到每一帧，间隔异常时退回按 200 fps 估。
     */
    function spreadFrames(decoded, atMs) {
        if (decoded.length <= 1 || lastPushAt <= 0)
            return decoded;
        const span = atMs - lastPushAt;
        if (!(span > 0) || span > 5000)
            return decoded;
        const step = span / decoded.length;
        return decoded.map((frame, index) => ({
            t: atMs - (decoded.length - 1 - index) * step,
            ch: frame.ch,
        }));
    }
    function append(frame) {
        writeStore(store, frame);
        pending.push(frame);
        frames += 1;
        recent.push(frame.t);
    }
    return {
        setProtocol(next) {
            if (next === protocol)
                return;
            protocol = next;
            decoder = createDecoder(protocol);
            /* 换协议清缓存（S337）：旧帧按旧协议解出、列宽与新通道数未必一致，留着只会画出错图；
               但读偏移不回退（S336），否则旧字节会被按新协议重解一遍。 */
            store = makeStore(store.capacity);
            pending = [];
            frames = 0;
            dropped = 0;
            recent = [];
        },
        getProtocol() {
            return protocol;
        },
        setCapacity(next) {
            const capacity = clampCapacity(next);
            if (capacity === store.capacity)
                return;
            const kept = drainStore(store);
            const keep = kept.slice(Math.max(0, kept.length - capacity));
            store = makeStore(capacity);
            for (const frame of keep)
                writeStore(store, frame);
        },
        getCapacity() {
            return store.capacity;
        },
        pushBytes(chunk, atMs) {
            bytes += chunk.length;
            const decoded = spreadFrames(decoder.push(chunk, atMs), atMs);
            lastPushAt = atMs;
            dropped = decoder.stats().dropped;
            for (const frame of decoded)
                append(frame);
            const floor = atMs - 1000;
            recent = recent.filter((t) => t > floor);
        },
        take() {
            const taken = pending;
            pending = [];
            return taken;
        },
        snapshot() {
            const frames = drainStore(store);
            const channels = store.columns.length;
            const series = [];
            for (let i = 0; i < channels; i += 1)
                series.push([]);
            for (const frame of frames) {
                for (let i = 0; i < channels; i += 1)
                    series[i]?.push(frame.ch[i] ?? Number.NaN);
            }
            const t0 = frames.length > 0 ? (frames[0]?.t ?? 0) : 0;
            let dt = 0;
            if (frames.length >= 2) {
                const first = frames[0]?.t ?? 0;
                const last = frames[frames.length - 1]?.t ?? 0;
                dt = (last - first) / (frames.length - 1);
            }
            return { t0, dt, channels, series };
        },
        reset() {
            decoder.reset();
            store = makeStore(store.capacity);
            pending = [];
            bytes = 0;
            frames = 0;
            dropped = 0;
            recent = [];
        },
        stats() {
            return {
                bytes,
                frames,
                dropped,
                channels: store.columns.length,
                rate: recent.length,
            };
        },
    };
}
