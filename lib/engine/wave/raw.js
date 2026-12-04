/**
 * 原始字节解码器：不做任何解析，只数字节。
 *
 * 用途：用户只想拿到串口全量字节（hex dump / 转发给别的工具），不关心怎么切帧。
 * 与其它三个协议保持同一接口，Hub 仍然能给出 bytes / rate。
 */
export function createRawDecoder() {
    let bytes = 0;
    return {
        reset() {
            bytes = 0;
        },
        push(chunk, _atMs) {
            bytes += chunk.length;
            return [];
        },
        stats() {
            return { bytes, dropped: 0 };
        },
    };
}
