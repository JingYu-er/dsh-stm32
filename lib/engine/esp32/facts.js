/**
 * ESP32 板级事实与 ESP-IDF 元数据的本地派生缓存。
 *
 * 板级事实来自真实 esptool 探测输出，不按 USB VID/PID 猜型号；缓存是派生数据，
 * 可验证、可清理，不混入 STM32 的缓存目录。
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { esp32CacheRoot } from "./environment.js";
export function boardsCacheDir(env = process.env) {
    return join(esp32CacheRoot(env), "boards");
}
export function idfCatalogPath(env = process.env) {
    return join(esp32CacheRoot(env), "idf.json");
}
function normalizedLines(text) {
    return text.replace(/\u001b\[[0-9;]*m/gu, "").split(/\r?\n/u).map((line) => line.trim());
}
/** 解析 esptool v5 的 flash-id/read-mac 输出；缺芯片型号或 MAC 返回 null。 */
export function parseEsptoolInfo(text) {
    const flat = text.replace(/\u001b\[[0-9;]*m/gu, "");
    const chipMatch = /(?:Chip type:|Chip is)\s+(.+?)\s+\(revision\s+([^)]+)\)/u.exec(flat);
    const chip = chipMatch?.[1]?.trim() ?? "";
    const revision = chipMatch?.[2]?.trim() ?? "";
    const macs = [...flat.matchAll(/MAC:\s+([0-9a-fA-F]{2}(?::[0-9a-fA-F]{2}){5})/gu)].map((match) => match[1]?.toLowerCase() ?? "");
    const mac = macs.at(-1) ?? "";
    if (chip === "" || mac === "")
        return null;
    const features = /Features:\s+(.+)$/mu.exec(flat)?.[1]?.split(",").map((item) => item.trim()).filter((item) => item !== "") ?? [];
    const crystal = /Crystal (?:frequency:\s*|is\s+)([^\r\n]+)/u.exec(flat)?.[1]?.trim() ?? "";
    const flash = /flash[_-]id|Flash Memory Information|Detected flash size/iu.test(flat)
        ? {
            manufacturer: /Manufacturer:\s+(\S+)/u.exec(flat)?.[1] ?? "",
            device: /Device:\s+(\S+)/u.exec(flat)?.[1] ?? "",
            sizeMb: Number(/Detected flash size:\s+([\d.]+)\s*MB/iu.exec(flat)?.[1] ?? Number.NaN),
            voltage: /Flash voltage[^0-9\r\n]*([0-9.]+V)/u.exec(flat)?.[1]?.trim() ?? "",
        }
        : null;
    return {
        mac,
        chip,
        revision,
        features,
        crystal,
        flash: flash !== null && Number.isFinite(flash.sizeMb) ? flash : null,
    };
}
export function normalizeEsp32Targets(text) {
    return normalizedLines(text)
        // idf.py --list-targets 每个 target 独占一行；只接受 stdout 中的标识符行，不维护手写芯片白名单。
        .map((item) => item.trim())
        .filter((item) => /^[a-z][a-z0-9_]*$/u.test(item))
        .filter((item, index, all) => all.indexOf(item) === index);
}
export function writeBoardFacts(facts, env = process.env) {
    const dir = boardsCacheDir(env);
    mkdirSync(dir, { recursive: true });
    const target = join(dir, facts.mac.replaceAll(":", "") + ".json");
    writeFileSync(target, JSON.stringify(facts, null, 2) + "\n", "utf8");
    return target;
}
export function readBoardFacts(env = process.env) {
    const dir = boardsCacheDir(env);
    const entries = [];
    const errors = [];
    if (!existsSync(dir))
        return { entries, errors };
    for (const name of readdirSync(dir).filter((item) => item.endsWith(".json")).sort()) {
        try {
            const value = JSON.parse(readFileSync(join(dir, name), "utf8"));
            if (value.schema !== 1 || value.kind !== "dsh-firmware.esp32.board" || typeof value.mac !== "string" || typeof value.chip !== "string") {
                errors.push(name + "：不是有效的 ESP32 板级事实");
                continue;
            }
            entries.push(value);
        }
        catch (error) {
            errors.push(name + "：" + (error instanceof Error ? error.message : String(error)));
        }
    }
    return { entries, errors };
}
export function writeIdfCatalog(cache, env = process.env) {
    const target = idfCatalogPath(env);
    mkdirSync(esp32CacheRoot(env), { recursive: true });
    writeFileSync(target, JSON.stringify(cache, null, 2) + "\n", "utf8");
    return target;
}
export function readIdfCatalog(env = process.env) {
    try {
        const value = JSON.parse(readFileSync(idfCatalogPath(env), "utf8"));
        if (value.schema !== 1 || value.kind !== "dsh-firmware.esp32.idf-cache" || typeof value.root !== "string" || typeof value.version !== "string" || !Array.isArray(value.targets))
            return null;
        return value;
    }
    catch {
        return null;
    }
}
export function listEsp32CacheFiles(env = process.env) {
    const root = esp32CacheRoot(env);
    if (!existsSync(root))
        return { root, files: [] };
    const files = [];
    const visit = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const path = join(dir, entry.name);
            if (entry.isDirectory())
                visit(path);
            else if (entry.isFile())
                files.push({ name: entry.name, bytes: statSync(path).size, path });
        }
    };
    visit(root);
    return { root, files: files.sort((a, b) => a.path.localeCompare(b.path)) };
}
export function clearEsp32Cache(env = process.env) {
    const root = esp32CacheRoot(env);
    const existed = existsSync(root);
    const before = existed ? listEsp32CacheFiles(env).files.length : 0;
    if (existed)
        rmSync(root, { recursive: true, force: true });
    return { root, removed: before, existed };
}
export function formatBoardFacts(facts) {
    const lines = [
        facts.chip + (facts.revision === "" ? "" : " rev " + facts.revision) + " · MAC " + facts.mac,
        facts.crystal === "" ? "晶振频率：未报告" : "晶振：" + facts.crystal,
    ];
    if (facts.flash !== null)
        lines.push("Flash：" + facts.flash.sizeMb + " MB（Manufacturer " + facts.flash.manufacturer + ", Device " + facts.flash.device + "）");
    if (facts.features.length > 0)
        lines.push("特性：" + facts.features.join("、"));
    return lines;
}
