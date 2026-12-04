/**
 * 自定义帧解码器（带 CRC 的定界帧）。
 *
 * 帧格式（小端）：
 *   5A 5A | u8 通道数 count | u16 payloadLength | u8 类型（1 = float32）
 *   | payload（count 个 float32） | u16 CRC16
 *
 * CRC16 = CCITT-FALSE：init 0xFFFF、poly 0x1021、不反射、xorout 0，覆盖
 * 「从第一个 0x5A 起到 payload 末尾」的全部字节（不含 CRC 自身）。
 *
 * 同步策略：任何一次失败（类型不认识、count*4 与 payloadLength 不符、CRC 不符）
 * 都 dropped++ 并从帧头之后的下一个 0x5A 重新找。半包（包括半个帧头）留在 carry 里等下一段。
 */
const SYNC = 0x5a;
const TYPE_FLOAT32 = 1;
/** 帧头（2 同步 + 1 通道数 + 2 长度 + 1 类型）。 */
const HEADER_BYTES = 6;
/** payload 之后的 CRC16 长度。 */
const CRC_BYTES = 2;
/**
 * CRC16 CCITT-FALSE。单独导出：测试构造帧、固件侧对拍都直接用这一个实现，
 * 不在别处各写一份多项式。
 */
export function crc16CcittFalse(data, start = 0, end = data.length) {
    let crc = 0xffff;
    for (let i = start; i < end; i += 1) {
        crc ^= (data[i] ?? 0) << 8;
        for (let bit = 0; bit < 8; bit += 1) {
            crc = (crc & 0x8000) !== 0 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
        }
    }
    return crc & 0xffff;
}
function concat(left, right) {
    if (left.length === 0)
        return right.slice();
    const out = new Uint8Array(left.length + right.length);
    out.set(left, 0);
    out.set(right, left.length);
    return out;
}
/** 从 from 起找帧头 5A 5A；找不到时返回 -1。 */
function indexOfSync(data, from) {
    const limit = data.length - 2;
    for (let i = from; i <= limit; i += 1) {
        if (data[i] === SYNC && data[i + 1] === SYNC)
            return i;
    }
    return -1;
}
function decodeFloats(data, start, length) {
    const view = new DataView(data.buffer, data.byteOffset + start, length);
    const out = [];
    for (let offset = 0; offset < length; offset += 4)
        out.push(view.getFloat32(offset, true));
    return out;
}
export function createFrameDecoder() {
    let carry = new Uint8Array(0);
    let bytes = 0;
    let dropped = 0;
    return {
        reset() {
            carry = new Uint8Array(0);
            bytes = 0;
            dropped = 0;
        },
        push(chunk, atMs) {
            bytes += chunk.length;
            const data = concat(carry, chunk);
            const frames = [];
            let pos = 0;
            for (;;) {
                const frameAt = indexOfSync(data, pos);
                if (frameAt < 0) {
                    // 末尾单独一个 0x5A 可能是被 chunk 切开的帧头，留到下一段。
                    pos = data.length > 0 && data[data.length - 1] === SYNC ? data.length - 1 : data.length;
                    break;
                }
                pos = frameAt;
                if (data.length - pos < HEADER_BYTES)
                    break;
                const count = data[pos + 2] ?? 0;
                const payloadLength = (data[pos + 3] ?? 0) | ((data[pos + 4] ?? 0) << 8);
                const type = data[pos + 5] ?? 0;
                if (type !== TYPE_FLOAT32 || count * 4 !== payloadLength) {
                    dropped += 1;
                    pos += 1;
                    continue;
                }
                const total = HEADER_BYTES + payloadLength + CRC_BYTES;
                if (data.length - pos < total)
                    break;
                const crcStart = pos + HEADER_BYTES + payloadLength;
                const expected = (data[crcStart] ?? 0) | ((data[crcStart + 1] ?? 0) << 8);
                const actual = crc16CcittFalse(data, pos, crcStart);
                if (expected !== actual) {
                    dropped += 1;
                    pos += 1;
                    continue;
                }
                frames.push({ t: atMs, ch: decodeFloats(data, pos + HEADER_BYTES, payloadLength) });
                pos += total;
            }
            carry = data.slice(pos);
            return frames;
        },
        stats() {
            return { bytes, dropped };
        },
    };
}
