/**
 * 判断源文件是否被当前工程的编译数据库覆盖（S422）。
 *
 * clangd 会用 --compile-commands-dir 指定的数据库；数据库里没有的源文件会退回到
 * 由其它编译命令猜出来的参数。工程里嵌着的旧工程/参考工程因此会冒出大量假报错，
 * 所以在返回诊断前按编译数据库的来源文件与 -I 包含目录做一次覆盖检查。
 */
import { readFileSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
function normalizePath(value) {
    return resolve(value).replace(/\\/gu, "/").toLowerCase();
}
/** 按空白拆命令，支持 Windows 路径里的单双引号。 */
function splitCommand(command) {
    const out = [];
    let current = "";
    let quote = "";
    for (const ch of command) {
        if (quote !== "") {
            if (ch === quote)
                quote = "";
            else
                current += ch;
            continue;
        }
        if (ch === '"' || ch === "'") {
            quote = ch;
            continue;
        }
        if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") {
            if (current !== "") {
                out.push(current);
                current = "";
            }
            continue;
        }
        current += ch;
    }
    if (current !== "")
        out.push(current);
    return out;
}
function collectDirs(args, baseDir, dirs) {
    for (let index = 0; index < args.length; index += 1) {
        const arg = args[index];
        if (arg === undefined)
            continue;
        let value = "";
        if (arg === "-I" || arg === "-isystem" || arg === "-iquote" || arg === "-idirafter") {
            value = args[index + 1] ?? "";
            index += 1;
        }
        else {
            const attached = /^-(?:I|isystem|iquote|idirafter)(.+)$/u.exec(arg);
            if (attached !== null)
                value = attached[1] ?? "";
        }
        if (value === "")
            continue;
        dirs.add(normalizePath(isAbsolute(value) ? value : resolve(baseDir, value)));
    }
}
/** 解析 compile_commands.json：记录参与编译的源文件与 -I 包含目录。 */
export function parseCompileCoverage(text) {
    let parsed;
    try {
        parsed = JSON.parse(text);
    }
    catch {
        return null;
    }
    if (!Array.isArray(parsed))
        return null;
    const sources = new Set();
    const dirs = new Set();
    for (const raw of parsed) {
        if (raw === null || typeof raw !== "object")
            continue;
        const entry = raw;
        const baseDir = typeof entry.directory === "string" && entry.directory !== "" ? entry.directory : ".";
        const file = typeof entry.file === "string" ? entry.file : "";
        if (file !== "") {
            const abs = normalizePath(isAbsolute(file) ? file : resolve(baseDir, file));
            sources.add(abs);
        }
        let args = [];
        if (Array.isArray(entry.arguments))
            args = entry.arguments.map((item) => String(item));
        else if (typeof entry.command === "string")
            args = splitCommand(entry.command);
        collectDirs(args, baseDir, dirs);
    }
    return { sources, dirs: Array.from(dirs) };
}
export function readCompileCoverage(compileCommandsPath) {
    if (compileCommandsPath.trim() === "")
        return null;
    try {
        return parseCompileCoverage(readFileSync(compileCommandsPath, "utf8"));
    }
    catch {
        return null;
    }
}
/** 文件本身在数据库里，或位于数据库源文件目录/包含目录之下，才算被覆盖。 */
export function isCoveredByCompileDb(coverage, filePath) {
    if (filePath.trim() === "")
        return false;
    const target = normalizePath(filePath);
    if (coverage.sources.has(target))
        return true;
    return coverage.dirs.some((dir) => target === dir || target.startsWith(dir.replace(/\/+$/u, "") + "/"));
}
