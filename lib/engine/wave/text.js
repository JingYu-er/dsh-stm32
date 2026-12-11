/**
 * 文本行解码器：一行一帧。
 *
 * 约定：
 *   - 以 \n 切行（\r 去掉）；
 *   - 行首可带可选的名字前缀（"*ADC:" 或 "adc:"，例如 "adc:1,2,3"），前缀不参与取值；
 *   - 逗号或空白分隔；含非有限数（NaN / Inf / 非数字 token）的整行丢弃并计 dropped；
 *   - 空行忽略（不计数）；
 *   - 单行超 8 KB 截断（防止没有换行的垃圾数据把内存拖爆）。
 *
 * 半行跨 chunk 用 carry 保留；UTF-8 多字节字符被切开也由 TextDecoder 的 stream 模式兜住。
 */
/** 单行上限（字符数）。 */
export const TEXT_MAX_LINE_CHARS = 8192;
function parseLine(raw, atMs) {
    let text = raw;
    if (text.length > TEXT_MAX_LINE_CHARS)
        text = text.slice(0, TEXT_MAX_LINE_CHARS);
    if (text.endsWith("\r"))
        text = text.slice(0, -1);
    const label = /^\*?[A-Za-z_][A-Za-z0-9_]*\s*:/u.exec(text);
    if (label !== null)
        text = text.slice(label[0].length);
    text = text.trim();
    if (text === "")
        return { kind: "empty" };
    const tokens = text.split(/[\s,]+/u).filter((token) => token !== "");
    if (tokens.length === 0)
        return { kind: "empty" };
    const ch = [];
    for (const token of tokens) {
        const value = Number(token);
        if (!Number.isFinite(value))
            return { kind: "bad" };
        ch.push(value);
    }
    return { kind: "frame", frame: { t: atMs, ch } };
}
export function createTextDecoder() {
    let decoder = new TextDecoder("utf-8");
    let carry = "";
    let bytes = 0;
    let dropped = 0;
    return {
        reset() {
            decoder = new TextDecoder("utf-8");
            carry = "";
            bytes = 0;
            dropped = 0;
        },
        push(chunk, atMs) {
            bytes += chunk.length;
            const text = decoder.decode(chunk, { stream: true });
            const buffer = carry + text;
            const frames = [];
            let start = 0;
            for (;;) {
                const index = buffer.indexOf("\n", start);
                if (index < 0)
                    break;
                const result = parseLine(buffer.slice(start, index), atMs);
                if (result.kind === "frame")
                    frames.push(result.frame);
                else if (result.kind === "bad")
                    dropped += 1;
                start = index + 1;
            }
            let rest = buffer.slice(start);
            if (rest.length > TEXT_MAX_LINE_CHARS)
                rest = rest.slice(0, TEXT_MAX_LINE_CHARS);
            carry = rest;
            return frames;
        },
        stats() {
            return { bytes, dropped };
        },
    };
}
