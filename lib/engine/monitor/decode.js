/**
 * 监视变量的字节解码。
 *
 * 只接受 ELF 解析阶段算出的标量类型；字节序来自 ELF header，不假设目标一定是小端或 32 位。
 */
function readInteger(kind, buffer, little) {
    const raw = "0x" + buffer.toString("hex");
    let value = 0;
    let text = "";
    switch (kind) {
        case "u8":
            value = buffer.readUInt8(0);
            text = String(value);
            break;
        case "i8":
            value = buffer.readInt8(0);
            text = String(value);
            break;
        case "u16":
            value = little ? buffer.readUInt16LE(0) : buffer.readUInt16BE(0);
            text = String(value);
            break;
        case "i16":
            value = little ? buffer.readInt16LE(0) : buffer.readInt16BE(0);
            text = String(value);
            break;
        case "u32":
            value = little ? buffer.readUInt32LE(0) : buffer.readUInt32BE(0);
            text = String(value);
            break;
        case "i32":
            value = little ? buffer.readInt32LE(0) : buffer.readInt32BE(0);
            text = String(value);
            break;
        case "u64":
        case "i64": {
            const big = kind === "u64"
                ? (little ? buffer.readBigUInt64LE(0) : buffer.readBigUInt64BE(0))
                : (little ? buffer.readBigInt64LE(0) : buffer.readBigInt64BE(0));
            value = Number(big);
            text = big.toString();
            break;
        }
        case "f32": {
            const number = little ? buffer.readFloatLE(0) : buffer.readFloatBE(0);
            value = number;
            text = Number.isFinite(number) ? String(Number(number.toPrecision(7))) : "NaN";
            break;
        }
        case "f64": {
            const number = little ? buffer.readDoubleLE(0) : buffer.readDoubleBE(0);
            value = number;
            text = Number.isFinite(number) ? String(Number(number.toPrecision(15))) : "NaN";
            break;
        }
        case "bool":
            value = buffer.readUInt8(0) === 0 ? 0 : 1;
            text = value === 1 ? "true" : "false";
            break;
    }
    return { value, text, raw };
}
export function decodeMonitorValue(symbol, bytes, endian) {
    if (symbol.scalarKind === undefined) {
        return { ok: false, text: "", raw: "", error: "变量不是可解码的标量类型" };
    }
    if (bytes.length < symbol.size) {
        return { ok: false, text: "", raw: "", error: "读到的字节数不足：需要 " + String(symbol.size) + "，实际 " + String(bytes.length) };
    }
    try {
        if (symbol.bitSize !== undefined && symbol.bitSize > 0) {
            const bitSize = Math.min(32, Math.floor(symbol.bitSize));
            const bitOffset = Math.max(0, Math.floor(symbol.bitOffset ?? 0));
            if (bitSize <= 0 || bitOffset + bitSize > symbol.size * 8) {
                return { ok: false, text: "", raw: "", error: "位域范围超出存储单元" };
            }
            let rawValue = 0n;
            for (let index = 0; index < symbol.size; index += 1) {
                const byte = endian === "little" ? bytes[index] : bytes[symbol.size - 1 - index];
                rawValue |= BigInt(byte ?? 0) << BigInt(index * 8);
            }
            let bits = (rawValue >> BigInt(bitOffset)) & ((1n << BigInt(bitSize)) - 1n);
            const signed = symbol.scalarKind.startsWith("i");
            if (signed && (bits & (1n << BigInt(bitSize - 1))) !== 0n)
                bits -= 1n << BigInt(bitSize);
            const value = Number(bits);
            return { ok: true, value, text: String(value), raw: rawValue.toString(16).padStart(symbol.size * 2, "0") };
        }
        const result = readInteger(symbol.scalarKind, bytes.subarray(0, symbol.size), endian === "little");
        return { ok: true, value: result.value, text: result.text, raw: result.raw };
    }
    catch (error) {
        return { ok: false, text: "", raw: "", error: error instanceof Error ? error.message : String(error) };
    }
}
