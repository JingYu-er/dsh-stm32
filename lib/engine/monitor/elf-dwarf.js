/**
 * ELF/DWARF 变量表提供器。
 *
 * 用工具链自带的 readelf 导出 `.debug_info`，解析全局变量 DIE 的 DW_OP_addr 与类型链。
 * 事实全部来自 ELF，不写死任何芯片/地址；指针宽度与字节序从 ELF header 读取。
 */
import { readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";
import { envWithBinDirs } from "../tool-env.js";
import { resolveToolIn } from "../probe.js";
import { runCapture } from "../subprocess-runner.js";
function attributeName(value) {
    if (value === undefined)
        return "";
    const text = value.trim();
    /* readelf 对字符串属性会打印 "(indirect string, offset: 0x...): name"。 */
    const indirect = /^\(.*?\):\s*(.*)$/u.exec(text);
    return indirect === null ? text : (indirect[1] ?? "").trim();
}
function attributeNumber(value) {
    if (value === undefined)
        return null;
    const match = /^\s*(0x[0-9a-fA-F]+|\d+)/u.exec(value);
    if (match === null)
        return null;
    const parsed = Number.parseInt(match[1] ?? "", match[1]?.toLowerCase().startsWith("0x") === true ? 16 : 10);
    return Number.isFinite(parsed) ? parsed : null;
}
function attributeOffset(value) {
    if (value === undefined)
        return null;
    const match = /0x([0-9a-fA-F]+)/u.exec(value);
    if (match === null)
        return null;
    return Number.parseInt(match[1] ?? "", 16);
}
export function parseReadelfDies(text) {
    const roots = [];
    const stack = [];
    let current = null;
    for (const line of text.split(/\r?\n/u)) {
        const header = /^\s*<(\d+)><([0-9a-fA-F]+)>:\s+Abbrev Number:\s+\d+\s+\(([^)]+)\)/u.exec(line);
        if (header !== null) {
            const depth = Number(header[1]);
            const die = {
                depth,
                offset: Number.parseInt(header[2] ?? "0", 16),
                tag: header[3] ?? "",
                attrs: new Map(),
                children: [],
            };
            while (stack.length > 0 && (stack[stack.length - 1]?.depth ?? 0) >= depth)
                stack.pop();
            const parent = stack[stack.length - 1];
            if (parent === undefined)
                roots.push(die);
            else
                parent.children.push(die);
            stack.push(die);
            current = die;
            continue;
        }
        if (current === null)
            continue;
        const attr = /^\s*<[0-9a-fA-F]+>\s+(DW_AT_\w+)\s*:\s*(.*)$/u.exec(line);
        if (attr !== null) {
            const name = attr[1] ?? "";
            if (!current.attrs.has(name))
                current.attrs.set(name, (attr[2] ?? "").trim());
        }
    }
    return roots;
}
function flattenDies(roots) {
    const out = [];
    const visit = (die) => {
        out.push(die);
        for (const child of die.children)
            visit(child);
    };
    for (const root of roots)
        visit(root);
    return out;
}
function scalarKindFor(encoding, size) {
    if (encoding === 2)
        return "bool";
    if (encoding === 4)
        return size === 8 ? "f64" : size === 4 ? "f32" : undefined;
    const signed = encoding === 5 || encoding === 6;
    if (size === 1)
        return signed ? "i8" : "u8";
    if (size === 2)
        return signed ? "i16" : "u16";
    if (size === 4)
        return signed ? "i32" : "u32";
    if (size === 8)
        return signed ? "i64" : "u64";
    return undefined;
}
export function parseElfSymbolsFromReadelf(text, pointerSize) {
    const roots = parseReadelfDies(text);
    const all = flattenDies(roots);
    const byOffset = new Map();
    for (const die of all)
        byOffset.set(die.offset, die);
    const describeType = (offset, seen = new Set()) => {
        if (offset === null || seen.has(offset))
            return { kind: "unknown", typeName: "", size: 0 };
        const die = byOffset.get(offset);
        if (die === undefined)
            return { kind: "unknown", typeName: "", size: 0 };
        const nextSeen = new Set(seen);
        nextSeen.add(offset);
        const name = attributeName(die.attrs.get("DW_AT_name"));
        const typeOffset = attributeOffset(die.attrs.get("DW_AT_type"));
        switch (die.tag) {
            case "DW_TAG_base_type": {
                const size = attributeNumber(die.attrs.get("DW_AT_byte_size")) ?? 0;
                const encoding = attributeNumber(die.attrs.get("DW_AT_encoding"));
                const scalarKind = scalarKindFor(encoding, size);
                return { kind: scalarKind === undefined ? "unknown" : "scalar", typeName: name, size, ...(scalarKind === undefined ? {} : { scalarKind }) };
            }
            case "DW_TAG_typedef": {
                const inner = describeType(typeOffset, nextSeen);
                return { ...inner, typeName: name !== "" ? name : inner.typeName };
            }
            case "DW_TAG_const_type":
            case "DW_TAG_volatile_type":
            case "DW_TAG_restrict_type":
            case "DW_TAG_atomic_type": {
                return describeType(typeOffset, nextSeen);
            }
            case "DW_TAG_pointer_type": {
                const inner = describeType(typeOffset, nextSeen);
                const size = attributeNumber(die.attrs.get("DW_AT_byte_size")) ?? pointerSize;
                const scalarKind = size === 8 ? "u64" : "u32";
                return {
                    kind: "pointer",
                    typeName: inner.typeName === "" ? "void *" : inner.typeName + " *",
                    size,
                    scalarKind,
                };
            }
            case "DW_TAG_array_type": {
                const element = describeType(typeOffset, nextSeen);
                let count = 0;
                for (const child of die.children) {
                    if (child.tag !== "DW_TAG_subrange_type")
                        continue;
                    const explicit = attributeNumber(child.attrs.get("DW_AT_count"));
                    const upper = attributeNumber(child.attrs.get("DW_AT_upper_bound"));
                    if (explicit !== null)
                        count = Math.max(0, explicit);
                    else if (upper !== null)
                        count = Math.max(0, upper + 1);
                }
                if (count === 0) {
                    const byteSize = attributeNumber(die.attrs.get("DW_AT_byte_size"));
                    if (byteSize !== null && element.size > 0)
                        count = Math.floor(byteSize / element.size);
                }
                const size = element.size * count;
                return {
                    kind: "array",
                    typeName: element.typeName + "[" + String(count) + "]",
                    size,
                };
            }
            case "DW_TAG_structure_type":
            case "DW_TAG_union_type":
            case "DW_TAG_class_type": {
                const size = attributeNumber(die.attrs.get("DW_AT_byte_size")) ?? 0;
                return { kind: "struct", typeName: name === "" ? "<anonymous>" : name, size };
            }
            case "DW_TAG_enumeration_type": {
                const size = attributeNumber(die.attrs.get("DW_AT_byte_size")) ?? 4;
                const encoding = attributeNumber(die.attrs.get("DW_AT_encoding"));
                const scalarKind = scalarKindFor(encoding, size) ?? (size === 8 ? "i64" : size === 2 ? "i16" : "i32");
                return { kind: "scalar", typeName: name === "" ? "<enum>" : name, size, scalarKind };
            }
            default:
                return { kind: "unknown", typeName: name, size: 0 };
        }
    };
    const MAX_LEAF_SYMBOLS = 4000;
    const collectLeaves = (typeOffset, baseOffset, suffix, out, depth, seen, typeHint = "") => {
        if (typeOffset === null || out.length >= MAX_LEAF_SYMBOLS || depth > 8 || seen.has(typeOffset))
            return;
        const die = byOffset.get(typeOffset);
        if (die === undefined)
            return;
        const nextSeen = new Set(seen);
        nextSeen.add(typeOffset);
        const tag = die.tag;
        if (tag === "DW_TAG_typedef" || tag === "DW_TAG_const_type" || tag === "DW_TAG_volatile_type" || tag === "DW_TAG_restrict_type" || tag === "DW_TAG_atomic_type") {
            const typedefName = tag === "DW_TAG_typedef" ? attributeName(die.attrs.get("DW_AT_name")) : "";
            collectLeaves(attributeOffset(die.attrs.get("DW_AT_type")), baseOffset, suffix, out, depth, nextSeen, typedefName !== "" ? typedefName : typeHint);
            return;
        }
        if (tag === "DW_TAG_base_type" || tag === "DW_TAG_enumeration_type" || tag === "DW_TAG_pointer_type") {
            const description = describeType(typeOffset, seen);
            if (description.scalarKind === undefined || description.size <= 0)
                return;
            out.push({
                suffix,
                offset: baseOffset,
                size: description.size,
                typeName: tag === "DW_TAG_pointer_type" ? description.typeName : (typeHint !== "" ? typeHint : description.typeName),
                kind: tag === "DW_TAG_pointer_type" ? "pointer" : "scalar",
                scalarKind: description.scalarKind,
            });
            return;
        }
        if (tag === "DW_TAG_array_type") {
            const elementOffset = attributeOffset(die.attrs.get("DW_AT_type"));
            const element = describeType(elementOffset, nextSeen);
            if (element.size <= 0)
                return;
            const dimensions = [];
            for (const child of die.children) {
                if (child.tag !== "DW_TAG_subrange_type")
                    continue;
                const explicit = attributeNumber(child.attrs.get("DW_AT_count"));
                const upper = attributeNumber(child.attrs.get("DW_AT_upper_bound"));
                const count = explicit !== null ? Math.max(0, explicit) : upper !== null ? Math.max(0, upper + 1) : 0;
                if (count > 0)
                    dimensions.push(count);
            }
            if (dimensions.length === 0) {
                const byteSize = attributeNumber(die.attrs.get("DW_AT_byte_size"));
                if (byteSize !== null && byteSize > 0)
                    dimensions.push(Math.floor(byteSize / element.size));
            }
            if (dimensions.length === 0)
                return;
            let total = 1;
            for (const dimension of dimensions) {
                if (total > MAX_LEAF_SYMBOLS || dimension > MAX_LEAF_SYMBOLS)
                    return;
                total *= dimension;
            }
            const limit = Math.min(total, MAX_LEAF_SYMBOLS - out.length);
            for (let linear = 0; linear < limit; linear += 1) {
                let remainder = linear;
                const indices = new Array(dimensions.length).fill(0);
                for (let index = dimensions.length - 1; index >= 0; index -= 1) {
                    const dimension = dimensions[index] ?? 1;
                    indices[index] = remainder % dimension;
                    remainder = Math.floor(remainder / dimension);
                }
                const part = indices.map((index) => "[" + String(index) + "]").join("");
                collectLeaves(elementOffset, baseOffset + linear * element.size, suffix + part, out, depth + 1, nextSeen);
            }
            return;
        }
        if (tag === "DW_TAG_structure_type" || tag === "DW_TAG_union_type" || tag === "DW_TAG_class_type") {
            for (const child of die.children) {
                if (child.tag !== "DW_TAG_member")
                    continue;
                const memberName = attributeName(child.attrs.get("DW_AT_name"));
                if (memberName === "")
                    continue;
                const location = child.attrs.get("DW_AT_data_member_location") ?? "";
                let memberOffset = attributeNumber(location);
                if (memberOffset === null) {
                    const expression = /DW_OP_plus_uconst:\s*([0-9a-fA-F]+)/u.exec(location);
                    if (expression !== null)
                        memberOffset = Number.parseInt(expression[1] ?? "", 16);
                }
                if (memberOffset === null)
                    memberOffset = 0;
                const memberType = attributeOffset(child.attrs.get("DW_AT_type"));
                const bitSize = attributeNumber(child.attrs.get("DW_AT_bit_size"));
                if (bitSize !== null) {
                    const description = describeType(memberType, seen);
                    if (description.scalarKind === undefined || description.size <= 0 || bitSize <= 0 || bitSize > description.size * 8)
                        continue;
                    const dataBitOffset = attributeNumber(child.attrs.get("DW_AT_data_bit_offset"));
                    const bitOffsetAttr = attributeNumber(child.attrs.get("DW_AT_bit_offset"));
                    let byteOffset = memberOffset;
                    let bitOffset = 0;
                    if (dataBitOffset !== null) {
                        byteOffset = Math.floor(dataBitOffset / 8);
                        bitOffset = dataBitOffset % 8;
                    }
                    else if (bitOffsetAttr !== null) {
                        bitOffset = Math.max(0, description.size * 8 - bitOffsetAttr - bitSize);
                    }
                    const memberTypeName = attributeName(byOffset.get(memberType ?? -1)?.attrs.get("DW_AT_name"));
                    out.push({
                        suffix: suffix + "." + memberName,
                        offset: baseOffset + byteOffset,
                        size: description.size,
                        typeName: (memberTypeName !== "" ? memberTypeName : description.typeName) + " : " + String(bitSize),
                        kind: "scalar",
                        scalarKind: description.scalarKind,
                        bitOffset: bitOffset,
                        bitSize: bitSize,
                    });
                    continue;
                }
                collectLeaves(memberType, baseOffset + memberOffset, suffix + "." + memberName, out, depth + 1, nextSeen);
            }
        }
    };
    const found = [];
    const rootEntries = [];
    const nameCount = new Map();
    const seen = new Set();
    for (const die of all) {
        if (die.tag !== "DW_TAG_variable")
            continue;
        const name = attributeName(die.attrs.get("DW_AT_name"));
        if (name === "" || name.startsWith("__"))
            continue;
        const location = die.attrs.get("DW_AT_location") ?? "";
        const addressMatch = /DW_OP_addr:\s*([0-9a-fA-F]+)/u.exec(location);
        if (addressMatch === null)
            continue;
        const address = Number.parseInt(addressMatch[1] ?? "", 16);
        if (!Number.isFinite(address))
            continue;
        const typeOffset = attributeOffset(die.attrs.get("DW_AT_type"));
        const description = describeType(typeOffset);
        if (description.size <= 0 || description.kind === "unknown")
            continue;
        const addressHex = "0x" + address.toString(16).padStart(pointerSize * 2, "0");
        const key = name + "@" + addressHex;
        if (seen.has(key))
            continue;
        seen.add(key);
        nameCount.set(name, (nameCount.get(name) ?? 0) + 1);
        const declLine = attributeNumber(die.attrs.get("DW_AT_decl_line"));
        const selectable = (description.kind === "scalar" || description.kind === "pointer") && description.scalarKind !== undefined;
        const symbol = {
            id: "",
            name,
            address,
            addressHex,
            size: description.size,
            typeName: description.typeName,
            kind: description.kind,
            ...(description.scalarKind === undefined ? {} : { scalarKind: description.scalarKind }),
            selectable,
            ...(declLine === null ? {} : { declLine }),
        };
        found.push(symbol);
        rootEntries.push({ symbol, typeOffset, declLine });
    }
    for (const symbol of found) {
        const duplicate = (nameCount.get(symbol.name) ?? 0) > 1;
        symbol.id = duplicate ? symbol.name + "@" + symbol.addressHex : symbol.name;
        if (duplicate)
            symbol.name = symbol.name + "@" + symbol.addressHex.slice(-6);
    }
    const expanded = [];
    for (const root of rootEntries) {
        const description = describeType(root.typeOffset);
        if (description.kind !== "array" && description.kind !== "struct")
            continue;
        const leaves = [];
        collectLeaves(root.typeOffset, root.symbol.address, "", leaves, 0, new Set());
        for (const leaf of leaves) {
            const address = leaf.offset;
            expanded.push({
                id: root.symbol.id + leaf.suffix,
                name: root.symbol.name + leaf.suffix,
                address,
                addressHex: "0x" + address.toString(16).padStart(pointerSize * 2, "0"),
                size: leaf.size,
                typeName: leaf.typeName,
                kind: leaf.kind,
                scalarKind: leaf.scalarKind,
                ...(leaf.bitOffset === undefined ? {} : { bitOffset: leaf.bitOffset, bitSize: leaf.bitSize }),
                selectable: true,
                ...(root.declLine === null ? {} : { declLine: root.declLine }),
            });
        }
    }
    found.push(...expanded);
    found.sort((left, right) => left.address - right.address || left.name.localeCompare(right.name));
    return found;
}
function elfHeader(elfPath) {
    const header = readFileSync(elfPath).subarray(0, 16);
    if (header.length < 6 || header.subarray(0, 4).toString("latin1") !== "\u007fELF") {
        throw new Error("不是 ELF 文件：" + elfPath);
    }
    const pointerSize = header[4] === 2 ? 8 : 4;
    const endian = header[5] === 2 ? "big" : "little";
    return { pointerSize, endian };
}
export const elfDwarfProvider = {
    id: "elf-dwarf",
    label: "ELF / DWARF",
    async load(elfPath, context) {
        const info = statSync(elfPath);
        const header = elfHeader(elfPath);
        const readelf = await resolveToolIn(context.subprocess, ["arm-none-eabi-readelf", "readelf", "llvm-readelf"], context.binDirs, context.signal);
        if (readelf === null) {
            throw new Error("找不到 readelf（arm-none-eabi-readelf / readelf / llvm-readelf），无法解析 ELF 变量");
        }
        const outcome = await runCapture(context.subprocess, {
            argv: [readelf, "--debug-dump=info", elfPath],
            cwd: dirname(elfPath),
            timeoutMs: 20_000,
            maxBytes: 64 * 1024 * 1024,
            env: envWithBinDirs(context.binDirs),
            ...(context.signal === undefined ? {} : { signal: context.signal }),
        });
        if (outcome.timedOut || outcome.exitCode !== 0 || outcome.stdout.trim() === "") {
            const detail = outcome.spawnError || outcome.stderr.trim() || outcome.stdout.trim() || "没有输出";
            throw new Error("readelf 解析失败：" + detail.slice(-400));
        }
        const symbols = parseElfSymbolsFromReadelf(outcome.stdout, header.pointerSize);
        return {
            provider: "elf-dwarf",
            elfPath,
            elfMtimeMs: info.mtimeMs,
            elfSize: info.size,
            pointerSize: header.pointerSize,
            endian: header.endian,
            symbols,
        };
    },
};
