/**
 * 二进制解码器：小端 float32 流，帧之间用固定尾标分隔。
 *
 * 尾标 = 00 00 80 7F（小端 0x7F800000，即 +Inf；正常采样不会是 Inf，所以能当哨兵）。
 * 一个帧是「若干 float32 + 尾标」；帧内长度必须是 4 的倍数且至少 4 字节，否则整帧丢弃。
 *
 * 跨 chunk：没扫到尾标时把整段剩余字节留到下一次 push（包括那 3 个可能是半个尾标的字节）。
 * 只保留「最后 3 字节」会丢掉前面尚未遇到尾标的 payload，因此这里保留全部剩余。
 *
 * 通道数守卫：串口里除了样本还可能有别的字节（切模式的回显、上电日志、别的命令的回复），
 * 它们会被当成浮点数塞进下一帧，把通道数撑到几百。因此第一次解出帧之后记住通道数，
 * 通道数对不上的帧直接丢弃；连续 3 帧都对不上才认为设备换了通道数（重新锁定）。
 */
/** 帧尾标记（小端 0x7F800000）。 */
export const BINARY_TAIL = Uint8Array.of(0x00, 0x00, 0x80, 0x7f);
/** 一帧最多允许多少通道：超过这个数只可能是字节错位。 */
const MAX_CHANNELS = 4096;
/** 连续多少帧通道数不一致才重新锁定通道数。 */
const RELOCK_AFTER = 3;
function concat(left, right) {
    if (left.length === 0)
        return right.slice();
    const out = new Uint8Array(left.length + right.length);
    out.set(left, 0);
    out.set(right, left.length);
    return out;
}
function indexOfTail(data, from) {
    const limit = data.length - BINARY_TAIL.length;
    for (let i = from; i <= limit; i += 1) {
        if (data[i] === 0x00 &&
            data[i + 1] === 0x00 &&
            data[i + 2] === 0x80 &&
            data[i + 3] === 0x7f) {
            return i;
        }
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
export function createBinaryDecoder() {
    let carry = new Uint8Array(0);
    let bytes = 0;
    let dropped = 0;
    let lockedChannels = 0;
    let mismatch = 0;
    return {
        reset() {
            carry = new Uint8Array(0);
            bytes = 0;
            dropped = 0;
            lockedChannels = 0;
            mismatch = 0;
        },
        push(chunk, atMs) {
            bytes += chunk.length;
            const data = concat(carry, chunk);
            const frames = [];
            let start = 0;
            for (;;) {
                const tail = indexOfTail(data, start);
                if (tail < 0)
                    break;
                const length = tail - start;
                const count = length / 4;
                const aligned = length >= 4 && length % 4 === 0 && count <= MAX_CHANNELS;
                if (!aligned) {
                    dropped += 1;
                }
                else if (lockedChannels === 0) {
                    lockedChannels = count;
                    mismatch = 0;
                    frames.push({ t: atMs, ch: decodeFloats(data, start, length) });
                }
                else if (count === lockedChannels) {
                    mismatch = 0;
                    frames.push({ t: atMs, ch: decodeFloats(data, start, length) });
                }
                else {
                    dropped += 1;
                    mismatch += 1;
                    if (mismatch >= RELOCK_AFTER) {
                        lockedChannels = count;
                        mismatch = 0;
                        frames.push({ t: atMs, ch: decodeFloats(data, start, length) });
                    }
                }
                start = tail + BINARY_TAIL.length;
            }
            carry = data.slice(start);
            return frames;
        },
        stats() {
            return { bytes, dropped };
        },
    };
}
