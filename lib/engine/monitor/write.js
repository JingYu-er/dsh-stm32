/**
 * Monitor 变量写入的纯函数：数值范围/类型校验、目标字节序编码、可写区域限制。
 * 真正写内存由内存后端执行；这里不访问硬件。
 */
const SCALAR_BYTES = {
    bool: 1,
    u8: 1,
    i8: 1,
    u16: 2,
    i16: 2,
    u32: 4,
    i32: 4,
    u64: 8,
    i64: 8,
    f32: 4,
    f64: 8,
};
function parseInteger(raw) {
    if (typeof raw === "boolean")
        return raw ? 1n : 0n;
    if (typeof raw === "number") {
        if (!Number.isFinite(raw) || !Number.isInteger(raw))
            return "写入值必须是整数";
        return BigInt(raw);
    }
    const text = raw.trim();
    if (text === "")
        return "写入值不能为空";
    if (!/^[+-]?(?:0x[0-9a-f]+|\d+)$/iu.test(text))
        return "写入值必须是整数";
    try {
        return BigInt(text);
    }
    catch {
        return "写入值必须是整数";
    }
}
export function encodeMonitorValue(symbol, raw, endian) {
    const kind = symbol.scalarKind;
    if (kind === undefined)
        return { ok: false, error: "变量不是可写入的标量类型" };
    const size = SCALAR_BYTES[kind];
    if (symbol.size !== size)
        return { ok: false, error: "变量大小与标量类型不匹配" };
    const little = endian === "little";
    try {
        if (kind === "bool") {
            let value;
            if (typeof raw === "boolean")
                value = raw;
            else if (typeof raw === "number")
                value = raw !== 0;
            else {
                const text = raw.trim().toLowerCase();
                if (text !== "true" && text !== "false" && text !== "1" && text !== "0") {
                    return { ok: false, error: "bool 写入值必须是 true/false/1/0" };
                }
                value = text === "true" || text === "1";
            }
            const bytes = Buffer.from([value ? 1 : 0]);
            return { ok: true, bytes, text: value ? "true" : "false", raw: "0x" + bytes.toString("hex") };
        }
        if (kind === "f32" || kind === "f64") {
            const text = typeof raw === "string" ? raw.trim() : String(raw);
            const value = Number(text);
            if (text === "" || !Number.isFinite(value))
                return { ok: false, error: "浮点写入值必须是有限数字" };
            const bytes = Buffer.alloc(size);
            if (kind === "f32") {
                if (little)
                    bytes.writeFloatLE(value, 0);
                else
                    bytes.writeFloatBE(value, 0);
            }
            else if (little)
                bytes.writeDoubleLE(value, 0);
            else
                bytes.writeDoubleBE(value, 0);
            const stored = kind === "f32"
                ? (little ? bytes.readFloatLE(0) : bytes.readFloatBE(0))
                : (little ? bytes.readDoubleLE(0) : bytes.readDoubleBE(0));
            return {
                ok: true,
                bytes,
                text: String(Number(stored.toPrecision(kind === "f32" ? 7 : 15))),
                raw: "0x" + bytes.toString("hex"),
            };
        }
        const big = parseInteger(raw);
        if (typeof big === "string")
            return { ok: false, error: big };
        let min;
        let max;
        switch (kind) {
            case "u8":
                min = 0n;
                max = 0xffn;
                break;
            case "i8":
                min = -0x80n;
                max = 0x7fn;
                break;
            case "u16":
                min = 0n;
                max = 0xffffn;
                break;
            case "i16":
                min = -0x8000n;
                max = 0x7fffn;
                break;
            case "u32":
                min = 0n;
                max = 0xffffffffn;
                break;
            case "i32":
                min = -0x80000000n;
                max = 0x7fffffffn;
                break;
            case "u64":
                min = 0n;
                max = 0xffffffffffffffffn;
                break;
            case "i64":
                min = -0x8000000000000000n;
                max = 0x7fffffffffffffffn;
                break;
            default: return { ok: false, error: "不支持的标量类型" };
        }
        if (big < min || big > max) {
            return { ok: false, error: kind + " 写入值超出范围：" + big.toString() + "（" + min.toString() + " … " + max.toString() + "）" };
        }
        const bytes = Buffer.alloc(size);
        switch (kind) {
            case "u8":
                bytes.writeUInt8(Number(big), 0);
                break;
            case "i8":
                bytes.writeInt8(Number(big), 0);
                break;
            case "u16":
                little ? bytes.writeUInt16LE(Number(big), 0) : bytes.writeUInt16BE(Number(big), 0);
                break;
            case "i16":
                little ? bytes.writeInt16LE(Number(big), 0) : bytes.writeInt16BE(Number(big), 0);
                break;
            case "u32":
                little ? bytes.writeUInt32LE(Number(big), 0) : bytes.writeUInt32BE(Number(big), 0);
                break;
            case "i32":
                little ? bytes.writeInt32LE(Number(big), 0) : bytes.writeInt32BE(Number(big), 0);
                break;
            case "u64":
                little ? bytes.writeBigUInt64LE(big, 0) : bytes.writeBigUInt64BE(big, 0);
                break;
            case "i64":
                little ? bytes.writeBigInt64LE(big, 0) : bytes.writeBigInt64BE(big, 0);
                break;
        }
        return { ok: true, bytes, text: big.toString(), raw: "0x" + bytes.toString("hex") };
    }
    catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
}
/** 返回空串表示可写；否则返回拒绝原因。Flash/系统存储一律拒绝。 */
export function writeRangeProblem(address, size) {
    if (!Number.isInteger(address) || address < 0 || !Number.isInteger(size) || size <= 0) {
        return "写入地址或大小非法";
    }
    const end = address + size;
    if (address < 0x10000000)
        return "禁止写 Flash / ROM / 启动区域";
    if (address < 0x20000000 && end > 0x1ff00000)
        return "禁止写系统存储 / 选项字节区域";
    if (address >= 0x40000000 || end > 0x40000000)
        return "写入地址不在可写 RAM 范围（0x10000000–0x3FFFFFFF）";
    return "";
}
