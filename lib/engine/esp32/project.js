/** ESP-IDF 工程只读识别、构建产物体检与编译器诊断整理。 */
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
function fileIfExists(path) {
    try {
        return statSync(path).isFile();
    }
    catch {
        return false;
    }
}
function directoryIfExists(path) {
    try {
        return statSync(path).isDirectory();
    }
    catch {
        return false;
    }
}
function targetFromFile(path) {
    try {
        const text = readFileSync(path, "utf8");
        const match = /^\s*CONFIG_IDF_TARGET\s*=\s*"([^"]+)"/mu.exec(text);
        return match?.[1]?.trim() || null;
    }
    catch {
        return null;
    }
}
function projectNameFromCmake(text) {
    const withoutComments = text.replace(/#[^\r\n]*/gu, "");
    return /\bproject\s*\(\s*([A-Za-z0-9_.-]+)/u.exec(withoutComments)?.[1] ?? null;
}
export function discoverEspBuildArtifacts(projectDir) {
    const build = join(projectDir, "build");
    const artifacts = { elf: [], bin: [], map: [], flashArgs: null, flasherArgs: null, partitionTables: [] };
    if (!directoryIfExists(build))
        return artifacts;
    for (const entry of readdirSync(build, { withFileTypes: true })) {
        if (!entry.isFile())
            continue;
        const path = join(build, entry.name);
        if (entry.name.endsWith(".elf"))
            artifacts.elf.push(path);
        else if (entry.name.endsWith(".bin"))
            artifacts.bin.push(path);
        else if (entry.name.endsWith(".map"))
            artifacts.map.push(path);
        else if (entry.name === "flash_args")
            artifacts.flashArgs = path;
        else if (entry.name === "flasher_args.json")
            artifacts.flasherArgs = path;
    }
    const partitionDir = join(build, "partition_table");
    if (directoryIfExists(partitionDir)) {
        for (const entry of readdirSync(partitionDir, { withFileTypes: true })) {
            if (entry.isFile() && entry.name.endsWith(".bin"))
                artifacts.partitionTables.push(join(partitionDir, entry.name));
        }
    }
    for (const key of ["elf", "bin", "map", "partitionTables"]) {
        artifacts[key].sort();
    }
    return artifacts;
}
export function inspectEsp32Project(inputDir) {
    const projectDir = resolve(inputDir);
    const exists = directoryIfExists(projectDir);
    if (!exists) {
        return {
            projectDir, exists: false, idfProject: false, projectName: null, target: null, targetSource: "none",
            files: [], sdkconfigPresent: false, buildDirPresent: false,
            artifacts: { elf: [], bin: [], map: [], flashArgs: null, flasherArgs: null, partitionTables: [] },
        };
    }
    const names = [
        "CMakeLists.txt", "sdkconfig", "sdkconfig.defaults", "idf_component.yml",
        "dependencies.lock", "partitions.csv", "main/CMakeLists.txt", "main/idf_component.yml",
        "main/main.c", "managed_components", "build",
    ];
    const files = names.filter((name) => existsSync(join(projectDir, name)));
    let rootCmake = "";
    try {
        rootCmake = readFileSync(join(projectDir, "CMakeLists.txt"), "utf8");
    }
    catch { /* 缺失文件由结果说明 */ }
    const idfProject = rootCmake.includes("project.cmake") || rootCmake.includes("$ENV{IDF_PATH}") && /\bproject\s*\(/u.test(rootCmake);
    const sdkconfigPresent = fileIfExists(join(projectDir, "sdkconfig"));
    const targetFromSdk = sdkconfigPresent ? targetFromFile(join(projectDir, "sdkconfig")) : null;
    const targetFromDefaults = targetFromSdk === null ? targetFromFile(join(projectDir, "sdkconfig.defaults")) : null;
    return {
        projectDir,
        exists: true,
        idfProject,
        projectName: projectNameFromCmake(rootCmake),
        target: targetFromSdk ?? targetFromDefaults,
        targetSource: targetFromSdk !== null ? "sdkconfig" : targetFromDefaults !== null ? "sdkconfig.defaults" : "none",
        files,
        sdkconfigPresent,
        buildDirPresent: directoryIfExists(join(projectDir, "build")),
        artifacts: discoverEspBuildArtifacts(projectDir),
    };
}
function cleanLines(text) {
    return text.replace(/\u001b\[[0-9;]*[A-Za-z]/gu, "").split(/\r?\n/u).map((line) => line.trimEnd());
}
/** 只整理编译器常规 file:line[:col]: error/warning 诊断；不推断其它日志为错误。 */
export function parseEspBuildDiagnostics(text) {
    const errors = [];
    const warnings = [];
    const seen = new Set();
    for (const line of cleanLines(text)) {
        const match = /^\s*(.+?):(\d+)(?::(\d+))?:\s+(fatal error|error|warning):\s+(.+)$/u.exec(line);
        if (match === null)
            continue;
        const key = line.trim();
        if (seen.has(key))
            continue;
        seen.add(key);
        const severity = match[4] === "warning" ? "warning" : "error";
        const diagnostic = {
            file: match[1] ?? "",
            line: Number(match[2]),
            column: match[3] === undefined ? null : Number(match[3]),
            severity,
            message: match[5] ?? "",
        };
        (severity === "error" ? errors : warnings).push(diagnostic);
    }
    return { errors: errors.slice(0, 80), warnings: warnings.slice(0, 80), warningCount: warnings.length };
}
export function outputTail(stdout, stderr, maxLines = 36) {
    const combined = [...cleanLines(stdout), ...cleanLines(stderr)].map((line) => line.trimEnd()).filter((line) => line !== "");
    const deduped = [];
    for (const line of combined)
        if (deduped.at(-1) !== line)
            deduped.push(line);
    return deduped.slice(-maxLines);
}
export function artifactLabel(path, projectDir) {
    const normalized = resolve(path);
    const root = resolve(projectDir);
    return normalized.toLowerCase().startsWith(root.toLowerCase()) ? normalized.slice(root.length).replace(/^[\\/]/u, "") : basename(path);
}
