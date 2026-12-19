/**
 * ESP32 原生工具：环境、板级事实、工程、构建与烧录。
 *
 * 这些工具的流程由 ESP-IDF 官方脚本/命令完成；插件负责取证、缓存、结构化
 * 输出、错误说明与回归保护，不手写另一套构建或烧录器。
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runCapture } from "../engine/subprocess-runner.js";
import { closeSerial, openSerial, readSerial, setSerialSignals } from "../engine/serial.js";
import { clearEsp32Cache, formatBoardFacts, listEsp32CacheFiles, normalizeEsp32Targets, parseEsptoolInfo, readBoardFacts, readIdfCatalog, writeBoardFacts, writeIdfCatalog, } from "../engine/esp32/facts.js";
import { clearEspEnvironmentCache, espIdfVersionText, exportEspIdfEnvironment, findEspIdf, findExecutableInPath, idfPython, isEspIdfRoot, isFound, mergedEnvironment, runIdfPy, windowsPowerShellPath, } from "../engine/esp32/environment.js";
import { artifactLabel, inspectEsp32Project, outputTail, parseEspBuildDiagnostics, } from "../engine/esp32/project.js";
const genericOutput = {
    schema: {
        type: "object",
        additionalProperties: false,
        properties: {
            message: { type: "string" },
            report: { type: "object", additionalProperties: true },
        },
        required: ["message", "report"],
    },
    render: (_args, value) => [{ type: "text", text: value.message }],
};
function result(message, report) {
    return { message, report };
}
function cleanOutput(text) {
    return text.replace(/\u001b\[[0-9;]*[A-Za-z]/gu, "");
}
async function projectDirFor(ctx, explicit, exec) {
    if (explicit !== undefined && explicit.trim() !== "")
        return resolve(explicit);
    const service = ctx.get("workingDirectory") ?? ctx.workingDirectory;
    if (service !== undefined && typeof service.ensure === "function") {
        try {
            const directory = await service.ensure(exec.agent, exec.signal);
            if (typeof directory === "string" && directory.trim() !== "")
                return resolve(directory);
        }
        catch {
            // 宿主工作目录不可用时退回插件进程 cwd，并在各工具的报告中保留实际路径。
        }
    }
    return process.cwd();
}
async function resolveIdfWithEnvironment(ctx, idfPath, exec, timeoutMs = 60_000) {
    const found = findEspIdf(idfPath);
    if (!isFound(found))
        return { ok: false, error: found.error, candidates: found.candidates };
    const environment = await exportEspIdfEnvironment(ctx.subprocess, found, { signal: exec.signal, timeoutMs });
    if (!environment.ok)
        return { ok: false, error: environment.error };
    return { ok: true, location: found, env: environment.env };
}
async function runInIdfEnvironment(ctx, env, argv, cwd, timeoutMs, signal) {
    const outcome = await runCapture(ctx.subprocess, {
        argv,
        cwd,
        env: mergedEnvironment(env),
        timeoutMs,
        signal,
        maxBytes: 4 * 1024 * 1024,
    });
    return { exitCode: outcome.exitCode, timedOut: outcome.timedOut, aborted: outcome.aborted, spawnError: outcome.spawnError, stdout: outcome.stdout, stderr: outcome.stderr };
}
function esp32DoctorTool(ctx) {
    return {
        name: "esp32_doctor",
        description: "ESP32 环境体检（只读）：定位 ESP-IDF，运行官方 export.ps1，检查 IDF 版本、IDF Python、esptool、CMake/Ninja 与目标编译器；可顺便探测指定串口的真实芯片。不会烧录或改工程。",
        parameters: {
            type: "object",
            additionalProperties: false,
            properties: {
                idfPath: { type: "string", description: "ESP-IDF 根目录；省略时查 IDF_PATH 与常见安装目录。" },
                target: { type: "string", description: "要检查编译器的 IDF target，默认 esp32。" },
                port: { type: "string", description: "可选，例如 COM6；给出时用 esptool flash-id 探测真实芯片。" },
                baud: { type: "number", description: "探测波特率，默认 115200。" },
            },
            required: [],
        },
        output: genericOutput,
        timeoutMs: 120_000,
        isConcurrencySafe: () => true,
        execute: async (args, exec) => {
            const target = (args.target ?? "esp32").trim();
            const found = findEspIdf(args.idfPath);
            if (!isFound(found)) {
                return result("ESP-IDF 尚未安装或目录无效：" + found.error + "\n搜索过：" + found.candidates.join("；"), {
                    ok: false, error: found.error, candidates: [...found.candidates], target,
                });
            }
            const environment = await exportEspIdfEnvironment(ctx.subprocess, found, { signal: exec.signal, timeoutMs: 75_000 });
            if (!environment.ok) {
                return result("找到 ESP-IDF " + found.root + "，但加载环境失败：" + environment.error, {
                    ok: false, error: environment.error, root: found.root, target, exportStderr: outputTail("", environment.outcome.stderr, 16),
                });
            }
            const env = environment.env;
            const python = idfPython(env);
            const version = await runIdfPy(ctx.subprocess, found, env, ["--version"], { cwd: found.root, timeoutMs: 45_000, signal: exec.signal }).catch((error) => ({
                exitCode: null, timedOut: false, aborted: false, spawnError: error instanceof Error ? error.message : String(error), stdout: "", stderr: "", signal: null, display: "idf.py --version",
            }));
            const tools = {};
            if (python !== null) {
                const esptool = await runInIdfEnvironment(ctx, env, [python, "-m", "esptool", "version"], found.root, 30_000, exec.signal);
                tools["esptool"] = {
                    ok: esptool.exitCode === 0 && esptool.spawnError === null,
                    path: findExecutableInPath(env, ["esptool.exe", "esptool.py", "esptool.cmd"]),
                    version: cleanOutput(esptool.stdout + "\n" + esptool.stderr).trim().split(/\r?\n/u)[0] ?? "",
                };
                const compilerNames = target === "esp32" ? ["xtensa-esp32-elf-gcc.exe", "xtensa-esp-elf-gcc.exe"] : ["xtensa-esp32s3-elf-gcc.exe", "xtensa-esp32s2-elf-gcc.exe", "riscv32-esp-elf-gcc.exe", "xtensa-esp-elf-gcc.exe"];
                tools["compiler"] = findExecutableInPath(env, compilerNames);
            }
            else {
                tools["esptool"] = { ok: false, path: null, version: "" };
                tools["compiler"] = null;
            }
            tools["cmake"] = findExecutableInPath(env, ["cmake.exe"]);
            tools["ninja"] = findExecutableInPath(env, ["ninja.exe"]);
            const versionText = cleanOutput(version.stdout + "\n" + version.stderr).trim();
            const idfOk = version.exitCode === 0 && version.spawnError === null && !version.timedOut;
            let board = null;
            if (args.port !== undefined && args.port.trim() !== "" && python !== null) {
                const baud = typeof args.baud === "number" && Number.isFinite(args.baud) && args.baud > 0 ? Math.round(args.baud) : 115200;
                const probed = await runInIdfEnvironment(ctx, env, [python, "-m", "esptool", "--port", args.port.trim(), "--baud", String(baud), "flash_id"], found.root, 45_000, exec.signal);
                const parsed = parseEsptoolInfo(probed.stdout + "\n" + probed.stderr);
                board = { ok: probed.exitCode === 0 && parsed !== null, port: args.port.trim(), facts: parsed, output: outputTail(probed.stdout, probed.stderr, 20) };
            }
            const toolOk = tools["esptool"] !== null && typeof tools["esptool"] === "object" && tools["esptool"].ok === true && tools["compiler"] !== null;
            const ok = idfOk && python !== null && toolOk;
            const lines = [
                ok ? "ESP-IDF 环境就绪。" : "ESP-IDF 环境检查未通过。",
                "IDF：" + found.root + "（" + found.source + "）",
                versionText === "" ? "idf.py --version：无输出" : versionText.split(/\r?\n/u).slice(0, 2).join(" / "),
                "Python：" + (python ?? "缺失（IDF_PYTHON_ENV_PATH 未指向可用环境）"),
                "esptool：" + String(tools["esptool"].version ?? "缺失"),
                "编译器：" + (tools["compiler"] === null ? "未找到适合 " + target + " 的 gcc" : String(tools["compiler"])),
                "CMake：" + (tools["cmake"] === null ? "未找到" : String(tools["cmake"])) + " · Ninja：" + (tools["ninja"] === null ? "未找到" : String(tools["ninja"])),
            ];
            if (board !== null) {
                if (board["facts"] !== null && typeof board["facts"] === "object")
                    lines.push(...formatBoardFacts(board["facts"]));
                else
                    lines.push("板级探测失败：COM " + String(args.port) + " 未返回可识别的 ESP32 信息");
            }
            if (!ok) {
                const detail = outputTail(version.stdout, version.stderr, 8);
                if (detail.length > 0)
                    lines.push(...detail);
            }
            return result(lines.join("\n"), {
                ok,
                error: ok ? "" : "ESP-IDF 环境不完整",
                target,
                idf: { root: found.root, source: found.source, version: versionText.split(/\r?\n/u)[0] ?? "", versionFile: espIdfVersionText(found.root), ok: idfOk },
                python,
                tools,
                board,
                diagnostics: parseEspBuildDiagnostics(version.stdout + "\n" + version.stderr),
                durationMs: 0,
            });
        },
    };
}
function esp32ProbeTool(ctx) {
    return {
        name: "esp32_probe",
        description: "探测指定串口上的真实 ESP32：运行 ESP-IDF 自带 esptool flash-id，记录芯片型号、revision、MAC、晶振、Flash 容量并写入 ESP32 专属派生缓存；不写 flash，不用于 STM32/DAPLink 串口。",
        parameters: {
            type: "object",
            additionalProperties: false,
            properties: {
                port: { type: "string", description: "ESP32 烧录口，例如 COM6。" },
                baud: { type: "number", description: "探测波特率，默认 115200。" },
                idfPath: { type: "string", description: "可选 ESP-IDF 根目录。" },
            },
            required: ["port"],
        },
        output: genericOutput,
        timeoutMs: 90_000,
        isConcurrencySafe: () => false,
        execute: async (args, exec) => {
            const port = typeof args.port === "string" ? args.port.trim() : "";
            if (port === "")
                return result("esp32_probe 需要 port（例如 COM6），不会自动猜测 STM32/DAPLink 端口。", { ok: false, error: "缺少 port" });
            const resolved = await resolveIdfWithEnvironment(ctx, args.idfPath, exec);
            if (!resolved.ok)
                return result("ESP-IDF 环境不可用：" + resolved.error, { ok: false, error: resolved.error });
            const python = idfPython(resolved.env);
            if (python === null)
                return result("IDF Python 环境缺失，请先完成 esp32_env_install。", { ok: false, error: "缺少 IDF Python" });
            const baud = typeof args.baud === "number" && Number.isFinite(args.baud) && args.baud > 0 ? Math.round(args.baud) : 115200;
            const started = Date.now();
            const outcome = await runInIdfEnvironment(ctx, resolved.env, [python, "-m", "esptool", "--port", port, "--baud", String(baud), "flash_id"], resolved.location.root, 60_000, exec.signal);
            const raw = cleanOutput(outcome.stdout + "\n" + outcome.stderr);
            const parsed = parseEsptoolInfo(raw);
            if (outcome.exitCode !== 0 || parsed === null) {
                return result("ESP32 探测失败（" + port + "）。不会把该端口当作已验证的 ESP32。\n" + outputTail(outcome.stdout, outcome.stderr, 16).join("\n"), {
                    ok: false, error: outcome.spawnError ?? (parsed === null ? "esptool 输出未包含芯片型号与 MAC" : "esptool 非零退出"), port, exitCode: outcome.exitCode, timedOut: outcome.timedOut,
                });
            }
            const facts = {
                schema: 1,
                kind: "dsh-firmware.esp32.board",
                ...parsed,
                probedAt: new Date().toISOString(),
                source: { port, baud, tool: "esptool flash_id", rawHash: createHash("sha256").update(raw).digest("hex") },
            };
            const file = writeBoardFacts(facts);
            return result(["ESP32 板级事实："].concat(formatBoardFacts(facts), ["已缓存：" + file]).join("\n"), {
                ok: true, error: "", facts, file, durationMs: Date.now() - started,
            });
        },
    };
}
function esp32AssetsTool(ctx) {
    return {
        name: "esp32_assets",
        description: "ESP32 事实/资产缓存：refresh 从已安装 ESP-IDF 官方命令读取版本与 target 列表写入 ~/.dsh-firmware/esp32；list 查看缓存与已探测板卡；verify 检查缓存一致性；clear 清理派生缓存（不卸载工具链）。",
        parameters: {
            type: "object",
            additionalProperties: false,
            properties: {
                action: { type: "string", enum: ["list", "refresh", "verify", "clear"], description: "默认 list。" },
                idfPath: { type: "string", description: "refresh/verify 可选 ESP-IDF 根目录。" },
            },
            required: [],
        },
        output: genericOutput,
        timeoutMs: 60_000,
        isConcurrencySafe: () => false,
        execute: async (args, exec) => {
            const action = args.action ?? "list";
            const env = process.env;
            if (action === "list") {
                const cached = listEsp32CacheFiles(env);
                const boards = readBoardFacts(env);
                const catalog = readIdfCatalog(env);
                const lines = [cached.files.length === 0 ? "ESP32 缓存为空。" : "ESP32 缓存 " + cached.files.length + " 个文件，" + cached.files.reduce((sum, file) => sum + file.bytes, 0) + " 字节："];
                for (const file of cached.files)
                    lines.push("  " + file.path + "（" + file.bytes + " B）");
                if (catalog !== null)
                    lines.push("IDF 元数据：" + catalog.version + " · targets " + catalog.targets.join(", "));
                for (const board of boards.entries)
                    lines.push(...formatBoardFacts(board));
                if (boards.errors.length > 0)
                    lines.push(...boards.errors.map((error) => "缓存损坏：" + error));
                return result(lines.join("\n"), { ok: boards.errors.length === 0, error: boards.errors.join("; "), root: cached.root, files: cached.files, boards: boards.entries, catalog });
            }
            if (action === "clear") {
                const cleared = clearEsp32Cache(env);
                return result(cleared.existed ? "已清理 ESP32 派生缓存：" + cleared.root + "（删除 " + cleared.removed + " 个文件；未卸载 ESP-IDF 工具链）。" : "ESP32 缓存本来为空：" + cleared.root, { ok: true, error: "", ...cleared });
            }
            if (action !== "refresh" && action !== "verify")
                return result("未知 action：" + String(action), { ok: false, error: "未知 action" });
            if (action === "verify") {
                const catalog = readIdfCatalog(env);
                const boards = readBoardFacts(env);
                const issues = [];
                if (catalog === null)
                    issues.push("尚无 IDF 元数据缓存，先执行 refresh");
                else {
                    if (!isEspIdfRoot(catalog.root))
                        issues.push("缓存的 IDF 根目录已不存在：" + catalog.root);
                    const current = espIdfVersionText(catalog.root);
                    if (current !== null && "v" + catalog.version.replace(/^v/u, "") !== current && !catalog.version.includes(current))
                        issues.push("IDF 版本缓存过期：" + catalog.version + " → " + current);
                }
                issues.push(...boards.errors);
                return result(issues.length === 0 ? "ESP32 缓存校验通过：" + boards.entries.length + " 个板级事实，IDF " + String(catalog?.version ?? "") : issues.join("\n"), {
                    ok: issues.length === 0, error: issues.join("; "), issues, root: cachedRoot(env), catalog, boards: boards.entries,
                });
            }
            const resolved = await resolveIdfWithEnvironment(ctx, args.idfPath, exec);
            if (!resolved.ok)
                return result("刷新失败：" + resolved.error, { ok: false, error: resolved.error });
            const [versionOutcome, targetsOutcome] = await Promise.all([
                runIdfPy(ctx.subprocess, resolved.location, resolved.env, ["--version"], { cwd: resolved.location.root, timeoutMs: 30_000, signal: exec.signal }),
                runIdfPy(ctx.subprocess, resolved.location, resolved.env, ["--list-targets"], { cwd: resolved.location.root, timeoutMs: 30_000, signal: exec.signal }),
            ]);
            const versionText = cleanOutput(versionOutcome.stdout + "\n" + versionOutcome.stderr).trim();
            const targetsText = cleanOutput(targetsOutcome.stdout).trim();
            const targets = normalizeEsp32Targets(targetsText);
            if (versionOutcome.exitCode !== 0 || targetsOutcome.exitCode !== 0 || targets.length === 0) {
                return result("无法读取 IDF 元数据。\n" + outputTail(versionOutcome.stdout + targetsOutcome.stdout, versionOutcome.stderr + targetsOutcome.stderr, 14).join("\n"), {
                    ok: false, error: "IDF 元数据读取失败", version: versionText, targetsRaw: targetsText,
                });
            }
            const versionLine = versionText.split(/\r?\n/u).find((line) => /^ESP-IDF\s+vi?\d/iu.test(line.trim()))?.trim() ?? versionText.split(/\r?\n/u)[0]?.trim() ?? "";
            const version = versionLine.replace(/^ESP-IDF\s+/iu, "").trim() || espIdfVersionText(resolved.location.root) || versionLine;
            const cache = { schema: 1, kind: "dsh-firmware.esp32.idf-cache", root: resolved.location.root, version, targets, updatedAt: new Date().toISOString() };
            const file = writeIdfCatalog(cache, env);
            return result("已刷新 ESP32 IDF 元数据缓存：" + file + "\n版本：" + version + "\nTargets：" + targets.join(", "), { ok: true, error: "", file, catalog: cache });
        },
    };
}
function cachedRoot(env) {
    return listEsp32CacheFiles(env).root;
}
function esp32ProjectCreateTool(ctx) {
    return {
        name: "esp32_project_create",
        description: "创建一个真实 ESP-IDF 工程：调用官方 idf.py create-project，再用 idf.py set-target 设置目标（默认 esp32）。目标目录必须不存在或为空；不会复用 STM32 的 .ioc 或项目标记。",
        parameters: {
            type: "object",
            additionalProperties: false,
            properties: {
                projectDir: { type: "string", description: "要创建的新工程目录；省略时使用会话工作目录下的 esp32-project。" },
                name: { type: "string", description: "ESP-IDF 项目名（CMake project 名）；默认取目录名。" },
                target: { type: "string", description: "IDF target；默认 esp32。" },
                flashSize: { type: "string", description: "可选：1MB/2MB/4MB/8MB/16MB/32MB/64MB/128MB。写入 sdkconfig.defaults 的 CONFIG_ESPTOOLPY_FLASHSIZE_<大小>=y，例如由 esp32_probe 读到 4MB 后传 4MB；省略则用 IDF 生成的默认值。" },
                idfPath: { type: "string", description: "可选 ESP-IDF 根目录。" },
            },
            required: [],
        },
        output: genericOutput,
        timeoutMs: 180_000,
        isConcurrencySafe: () => false,
        execute: async (args, exec) => {
            const base = await projectDirFor(ctx, args.projectDir, exec);
            const projectDir = args.projectDir === undefined ? join(base, "esp32-project") : base;
            const name = args.name ?? projectDir.replace(/[\\/]+$/u, "").split(/[\\/]/u).at(-1) ?? "";
            const target = args.target ?? "esp32";
            if (!/^[A-Za-z0-9_-]+$/u.test(name))
                return result("项目名只能包含字母、数字、下划线、连字符：" + name, { ok: false, error: "非法项目名", projectDir, name });
            if (!/^[a-z0-9]+$/u.test(target))
                return result("target 格式无效：" + target, { ok: false, error: "非法 target", target });
            if (existsSync(projectDir)) {
                let entries = [];
                try {
                    entries = readdirSync(projectDir);
                }
                catch { /* 非目录 */ }
                if (!lstatSync(projectDir).isDirectory() || entries.length > 0)
                    return result("目标目录必须不存在或为空：" + projectDir, { ok: false, error: "目标目录非空", projectDir });
            }
            const resolved = await resolveIdfWithEnvironment(ctx, args.idfPath, exec);
            if (!resolved.ok)
                return result("ESP-IDF 环境不可用：" + resolved.error, { ok: false, error: resolved.error });
            const parent = resolve(projectDir, "..");
            mkdirSync(parent, { recursive: true });
            const started = Date.now();
            const created = await runIdfPy(ctx.subprocess, resolved.location, resolved.env, ["create-project", "-p", projectDir, name], { cwd: parent, timeoutMs: 90_000, signal: exec.signal });
            if (created.exitCode !== 0) {
                return result("idf.py create-project 失败。\n" + outputTail(created.stdout, created.stderr, 18).join("\n"), {
                    ok: false, error: created.spawnError ?? "create-project 失败", exitCode: created.exitCode, projectDir,
                });
            }
            const flashSize = args.flashSize;
            if (flashSize !== undefined) {
                if (!/^(1|2|4|8|16|32|64|128)MB$/u.test(flashSize))
                    return result("flashSize 必须是 1/2/4/8/16/32/64/128 MB，例如 4MB。", { ok: false, error: "非法 flashSize", projectDir });
                writeFileSync(join(projectDir, "sdkconfig.defaults"), "# Set from the board fact observed by esp32_probe.\nCONFIG_ESPTOOLPY_FLASHSIZE_" + flashSize + "=y\n", "utf8");
            }
            const configured = await runIdfPy(ctx.subprocess, resolved.location, resolved.env, ["set-target", target], { cwd: projectDir, timeoutMs: 120_000, signal: exec.signal });
            const info = inspectEsp32Project(projectDir);
            const ok = configured.exitCode === 0 && info.idfProject && info.target === target;
            return result(ok ? "已创建 ESP-IDF 工程并设置目标 " + target + "：" + projectDir : "项目文件已创建，但 set-target 未完成。\n" + outputTail(configured.stdout, configured.stderr, 18).join("\n"), {
                ok, error: ok ? "" : configured.spawnError ?? "set-target 未完成", projectDir, name, target, flashSize: flashSize ?? null, info, exitCode: configured.exitCode, diagnostics: parseEspBuildDiagnostics(configured.stdout + "\n" + configured.stderr), durationMs: Date.now() - started,
            });
        },
    };
}
function esp32ProjectInfoTool(ctx) {
    return {
        name: "esp32_project_info",
        description: "只读检查 ESP32 工程：是否真正的 ESP-IDF CMake 工程、项目名、目标芯片、sdkconfig 文件和现有构建产物。",
        parameters: {
            type: "object",
            additionalProperties: false,
            properties: { projectDir: { type: "string", description: "ESP-IDF 工程目录；省略时取会话工作目录。" } },
            required: [],
        },
        output: genericOutput,
        timeoutMs: 15_000,
        isConcurrencySafe: () => true,
        execute: async (args, exec) => {
            const projectDir = await projectDirFor(ctx, args.projectDir, exec);
            const info = inspectEsp32Project(projectDir);
            if (!info.exists)
                return result("ESP32 工程目录不存在：" + projectDir, { ok: false, error: "目录不存在", info });
            const lines = [info.idfProject ? "识别为 ESP-IDF 工程：" + projectDir : "该目录不是 ESP-IDF 工程：" + projectDir, "项目名：" + (info.projectName ?? "未知") + " · target：" + (info.target ?? "未知")];
            lines.push("sdkconfig：" + (info.sdkconfigPresent ? "存在" : "尚无") + " · build：" + (info.buildDirPresent ? "存在" : "尚无"));
            lines.push("ELF " + info.artifacts.elf.length + " · BIN " + info.artifacts.bin.length + " · MAP " + info.artifacts.map.length);
            return result(lines.join("\n"), { ok: info.idfProject, error: info.idfProject ? "" : "不是 ESP-IDF 工程", info });
        },
    };
}
function esp32BuildTool(ctx) {
    return {
        name: "esp32_build",
        description: "用 ESP-IDF 官方 idf.py build 构建 ESP32 工程；可选 clean 先 fullclean。返回退出码、耗时、编译器错误/警告（file:line:col）、ELF/BIN/MAP 与分区表产物；日志只保留尾部。",
        parameters: {
            type: "object",
            additionalProperties: false,
            properties: {
                projectDir: { type: "string", description: "ESP-IDF 工程目录；省略时取会话工作目录。" },
                clean: { type: "boolean", description: "true 时先 idf.py fullclean 再 build，默认 false。" },
                idfPath: { type: "string", description: "可选 ESP-IDF 根目录。" },
                timeoutMs: { type: "number", description: "单次命令超时毫秒，默认 900000。" },
            },
            required: [],
        },
        output: genericOutput,
        timeoutMs: 1_000_000,
        isConcurrencySafe: () => false,
        execute: async (args, exec) => {
            const projectDir = await projectDirFor(ctx, args.projectDir, exec);
            const info = inspectEsp32Project(projectDir);
            if (!info.idfProject)
                return result("未识别为 ESP-IDF 工程：" + projectDir + "（需要根 CMakeLists.txt 的 project.cmake）", { ok: false, error: "不是 ESP-IDF 工程", projectDir });
            const resolved = await resolveIdfWithEnvironment(ctx, args.idfPath, exec);
            if (!resolved.ok)
                return result("ESP-IDF 环境不可用：" + resolved.error, { ok: false, error: resolved.error, projectDir });
            const timeoutMs = typeof args.timeoutMs === "number" && args.timeoutMs >= 10_000 ? Math.min(args.timeoutMs, 1_800_000) : 900_000;
            const started = Date.now();
            let cleanOutcome = null;
            if (args.clean === true) {
                cleanOutcome = await runIdfPy(ctx.subprocess, resolved.location, resolved.env, ["fullclean"], { cwd: projectDir, timeoutMs: 120_000, signal: exec.signal });
                if (cleanOutcome.exitCode !== 0)
                    return result("idf.py fullclean 失败。\n" + outputTail(cleanOutcome.stdout, cleanOutcome.stderr, 18).join("\n"), { ok: false, error: cleanOutcome.spawnError ?? "fullclean 失败", exitCode: cleanOutcome.exitCode, projectDir });
            }
            const built = await runIdfPy(ctx.subprocess, resolved.location, resolved.env, ["build"], { cwd: projectDir, timeoutMs, signal: exec.signal });
            const diagnostics = parseEspBuildDiagnostics(built.stdout + "\n" + built.stderr);
            const after = inspectEsp32Project(projectDir);
            const ok = built.exitCode === 0 && !built.timedOut && built.spawnError === null && after.artifacts.elf.length > 0 && after.artifacts.bin.length > 0;
            const artifacts = after.artifacts.elf.concat(after.artifacts.bin, after.artifacts.map, after.artifacts.partitionTables).map((path) => ({
                path, label: artifactLabel(path, projectDir), bytes: statSync(path).size,
            }));
            const lines = [
                ok ? "ESP32 构建成功：target " + String(after.target ?? "未知") + " · " + ((Date.now() - started) / 1000).toFixed(1) + " s" : "ESP32 构建失败：" + (built.spawnError ?? (built.timedOut ? "超时" : "退出码 " + String(built.exitCode))),
                "工程：" + projectDir,
                "错误 " + diagnostics.errors.length + " · 警告 " + diagnostics.warningCount + " · 产物 " + artifacts.length,
            ];
            for (const error of diagnostics.errors.slice(0, 12))
                lines.push("  " + error.file + ":" + error.line + (error.column === null ? "" : ":" + error.column) + "  " + error.message);
            for (const artifact of artifacts.slice(0, 8))
                lines.push("  " + artifact.label + "  " + artifact.bytes + " B");
            if (!ok)
                lines.push(...outputTail(built.stdout, built.stderr, 22));
            return result(lines.join("\n"), {
                ok, error: ok ? "" : built.spawnError ?? (built.timedOut ? "构建超时" : "idf.py build 退出码 " + String(built.exitCode)),
                projectDir, target: after.target, exitCode: built.exitCode, timedOut: built.timedOut, aborted: built.aborted,
                durationMs: Date.now() - started, diagnostics, artifacts, logTail: outputTail(built.stdout, built.stderr, 48),
                cleanExitCode: cleanOutcome?.exitCode ?? null,
            });
        },
    };
}
function esp32FlashTool(ctx) {
    return {
        name: "esp32_flash",
        description: "用 ESP-IDF 官方 idf.py -p PORT -b BAUD flash 烧录已构建的 ESP32 工程（串口 ROM bootloader；不用于 JTAG/STM32）。必须显式提供 ESP32 烧录串口；成功要求 idf.py 退出 0 且在输出中观察到校验成功证据，不把“命令退出”单独当成验证通过。",
        parameters: {
            type: "object",
            additionalProperties: false,
            properties: {
                projectDir: { type: "string", description: "已构建的 ESP-IDF 工程目录；省略时取会话工作目录。" },
                port: { type: "string", description: "ESP32 串口，例如 COM6。" },
                baud: { type: "number", description: "烧录波特率，默认 460800。" },
                idfPath: { type: "string", description: "可选 ESP-IDF 根目录。" },
                timeoutMs: { type: "number", description: "烧录超时毫秒，默认 180000。" },
            },
            required: ["port"],
        },
        output: genericOutput,
        timeoutMs: 300_000,
        isConcurrencySafe: () => false,
        execute: async (args, exec) => {
            const projectDir = await projectDirFor(ctx, args.projectDir, exec);
            const info = inspectEsp32Project(projectDir);
            if (!info.idfProject)
                return result("未识别为 ESP-IDF 工程：" + projectDir, { ok: false, error: "不是 ESP-IDF 工程", projectDir });
            if (info.artifacts.elf.length === 0 || info.artifacts.bin.length === 0)
                return result("没有可烧录产物，请先执行 esp32_build：" + projectDir, { ok: false, error: "缺少构建产物", projectDir });
            const port = typeof args.port === "string" ? args.port.trim() : "";
            if (!/^[A-Za-z0-9_.-]+$/u.test(port))
                return result("必须显式给出合法的 ESP32 烧录串口（例如 COM6）；不会自动选 COM 口。", { ok: false, error: "缺少或非法 port" });
            const baud = typeof args.baud === "number" && Number.isFinite(args.baud) && args.baud >= 115200 ? Math.round(args.baud) : 460800;
            const timeoutMs = typeof args.timeoutMs === "number" && args.timeoutMs >= 10_000 ? Math.min(args.timeoutMs, 600_000) : 180_000;
            const resolved = await resolveIdfWithEnvironment(ctx, args.idfPath, exec);
            if (!resolved.ok)
                return result("ESP-IDF 环境不可用：" + resolved.error, { ok: false, error: resolved.error, projectDir });
            const started = Date.now();
            const flashed = await runIdfPy(ctx.subprocess, resolved.location, resolved.env, ["-p", port, "-b", String(baud), "flash"], { cwd: projectDir, timeoutMs, signal: exec.signal });
            const text = cleanOutput(flashed.stdout + "\n" + flashed.stderr);
            const verified = /Hash of data verified/iu.test(text) || /flash.*(?:verified|verification successful)/iu.test(text);
            const ok = flashed.exitCode === 0 && !flashed.timedOut && flashed.spawnError === null && verified;
            const evidence = text.split(/\r?\n/u).map((line) => line.trim()).filter((line) => /Writing at|Wrote |Hash of data verified|verify|verified|Hard resetting|Leaving|Done flashing/iu.test(line)).slice(-24);
            const lines = [
                ok ? "ESP32 烧录完成，已观察到数据校验成功证据：" + port : "ESP32 烧录未确认成功：" + (flashed.spawnError ?? (flashed.timedOut ? "超时" : flashed.exitCode === 0 ? "命令退出 0，但输出没有校验成功证据" : "退出码 " + String(flashed.exitCode))),
                "工程：" + projectDir + " · baud " + baud + " · " + ((Date.now() - started) / 1000).toFixed(1) + " s",
                ...evidence.slice(-12),
            ];
            if (!ok)
                lines.push(...outputTail(flashed.stdout, flashed.stderr, 18));
            return result(lines.join("\n"), {
                ok, error: ok ? "" : flashed.spawnError ?? (flashed.timedOut ? "烧录超时" : "未达到烧录验证标准"),
                projectDir, port, baud, exitCode: flashed.exitCode, timedOut: flashed.timedOut, aborted: flashed.aborted,
                verified, verificationEvidence: evidence, durationMs: Date.now() - started, logTail: outputTail(flashed.stdout, flashed.stderr, 40),
            });
        },
    };
}
function esp32EnvInstallTool(ctx) {
    return {
        name: "esp32_env_install",
        description: "安装 ESP-IDF 与 ESP32 工具链：默认只返回计划；dryRun:false + confirm:true 才真正 git clone 指定官方 tag 到目标目录并运行官方 install.ps1 <target>。下载体积大、耗时较长；不修改系统 Python，不覆盖非空且非 IDF 的目标目录。",
        parameters: {
            type: "object",
            additionalProperties: false,
            properties: {
                root: { type: "string", description: "ESP-IDF 安装目录，默认 D:\\Espressif\\esp-idf。" },
                toolsPath: { type: "string", description: "工具链/Python环境目录，默认 D:\\Espressif\\espressif-tools。" },
                targets: { type: "array", items: { type: "string" }, description: "安装的 IDF targets，默认 [esp32]。" },
                version: { type: "string", description: "官方 stable tag，默认 v5.5.7。" },
                dryRun: { type: "boolean", description: "默认 true 只出计划。" },
                confirm: { type: "boolean", description: "实际下载安装需 true。" },
            },
            required: [],
        },
        output: genericOutput,
        timeoutMs: 2_000_000,
        isConcurrencySafe: () => false,
        execute: async (args, exec) => {
            const root = resolve(args.root ?? "D:\\Espressif\\esp-idf");
            const toolsPath = resolve(args.toolsPath ?? "D:\\Espressif\\espressif-tools");
            const version = (/^v\d+\.\d+(?:\.\d+)?$/u.test(args.version ?? "") ? args.version : "v5.5.7");
            const targets = (Array.isArray(args.targets) ? args.targets : ["esp32"]).filter((item) => typeof item === "string" && /^[a-z0-9]+$/u.test(item));
            if (targets.length === 0)
                return result("至少需要一个合法 IDF target，例如 esp32。", { ok: false, error: "targets 为空" });
            if (isEspIdfRoot(root)) {
                return result("ESP-IDF 已安装在 " + root + "（" + String(espIdfVersionText(root) ?? "版本未知") + "）；无需重新安装。下一步运行 esp32_doctor 检查工具链。", { ok: true, alreadyInstalled: true, root, toolsPath, version, installedVersion: espIdfVersionText(root), targets });
            }
            if (existsSync(root)) {
                let nonEmpty = false;
                try {
                    nonEmpty = statSync(root).isDirectory() && readdirSync(root).length > 0;
                }
                catch {
                    nonEmpty = true;
                }
                if (nonEmpty)
                    return result("目标路径已存在且不是有效 ESP-IDF，拒绝覆盖：" + root, { ok: false, error: "目标目录非空或不是 ESP-IDF", root });
            }
            const plan = [
                { step: "clone-idf", argv: ["git", "clone", "--depth", "1", "--branch", version, "--recursive", "--shallow-submodules", "https://github.com/espressif/esp-idf.git", root], cwd: resolve(root, "..") },
                { step: "install-tools", argv: [windowsPowerShellPath(), "-NoLogo", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(root, "install.ps1"), ...targets], cwd: root, env: { IDF_TOOLS_PATH: toolsPath } },
            ];
            const planView = plan.map((item) => ({ step: item.step, argv: item.argv, cwd: item.cwd }));
            if (args.dryRun !== false || args.confirm !== true) {
                return result("esp32_env_install 计划（未下载）：\n" + planView.map((item) => "  " + item.step + "： " + item.argv.join(" ")).join("\n") + "\n目标：" + version + " · targets " + targets.join(",") + " · tool env " + toolsPath + "\n确认后再传 dryRun:false, confirm:true。", {
                    ok: true, action: "plan", downloaded: false, root, toolsPath, version, targets, plan: planView, estimatedDownload: "约 1–2 GB（随官方工具清单变化）",
                });
            }
            const parent = resolve(root, "..");
            mkdirSync(parent, { recursive: true });
            const clone = await runCapture(ctx.subprocess, { argv: plan[0].argv, cwd: parent, timeoutMs: 1_800_000, signal: exec.signal, maxBytes: 32 * 1024 * 1024 });
            if (clone.exitCode !== 0 || !isEspIdfRoot(root)) {
                return result("git clone ESP-IDF 失败。\n" + outputTail(clone.stdout, clone.stderr, 20).join("\n"), { ok: false, action: "failed", stage: "clone-idf", exitCode: clone.exitCode, root, logTail: outputTail(clone.stdout, clone.stderr, 30) });
            }
            const install = await runCapture(ctx.subprocess, {
                argv: plan[1].argv, cwd: root, timeoutMs: 2_400_000, signal: exec.signal, maxBytes: 32 * 1024 * 1024,
                env: { ...process.env, IDF_TOOLS_PATH: toolsPath, IDF_GITHUB_ASSETS: process.env["IDF_GITHUB_ASSETS"] ?? "dl.espressif.cn/github_assets" },
            });
            clearEspEnvironmentCache();
            const ok = install.exitCode === 0 && isEspIdfRoot(root);
            return result(ok ? "ESP-IDF " + version + " 安装完成：" + root + "\n工具链目录：" + toolsPath + "\n下一步运行 esp32_doctor。" : "ESP-IDF 安装失败，退出码 " + String(install.exitCode) + "。\n" + outputTail(install.stdout, install.stderr, 22).join("\n"), {
                ok, action: "installed", root, toolsPath, version, targets, exitCode: install.exitCode, logTail: outputTail(install.stdout, install.stderr, 36),
            });
        },
    };
}
function esp32LogsTool(_ctx) {
    return {
        name: "esp32_logs",
        description: "通过可复用串口桥采集 ESP32 启动日志：临时打开指定 COM，默认拉 RTS 复位一次后读取若干秒并关闭，返回文本行与是否看到 ROM/IDF 启动标志。不用于固件烧录；若已有其他串口会话使用中会报错而不是抢占。",
        parameters: {
            type: "object",
            additionalProperties: false,
            properties: {
                port: { type: "string", description: "ESP32 串口，例如 COM6。" },
                baudRate: { type: "number", description: "ESP32 控制台波特率，默认 115200。" },
                seconds: { type: "number", description: "复位后采集窗口，默认 4 秒（0.5–30）。" },
                reset: { type: "boolean", description: "默认 true 通过 RTS 复位；已有程序持续输出时可设 false 仅监听。" },
            },
            required: ["port"],
        },
        output: genericOutput,
        timeoutMs: 60_000,
        isConcurrencySafe: () => false,
        execute: async (args, exec) => {
            const port = typeof args.port === "string" ? args.port.trim() : "";
            if (!/^[A-Za-z0-9_.-]+$/u.test(port))
                return result("esp32_logs 需要显式 port（例如 COM6）。", { ok: false, error: "缺少或非法 port" });
            const baudRate = typeof args.baudRate === "number" && Number.isFinite(args.baudRate) && args.baudRate >= 300 ? Math.round(args.baudRate) : 115200;
            const seconds = typeof args.seconds === "number" && Number.isFinite(args.seconds) ? Math.min(30, Math.max(0.5, args.seconds)) : 4;
            const opened = await openSerial({ port, baudRate, dataBits: 8, stopBits: "1", parity: "none", flow: "none", dtr: false, rts: false, persist: false, encoding: "utf8", newline: "crlf", maxLines: 3000, maxBytes: 1024 * 1024, env: process.env, signal: exec.signal });
            if (!opened.ok || opened.session === null) {
                return result("无法打开串口 " + port + "：" + opened.message, { ok: false, error: opened.message, port, baudRate, serialError: opened.serialError });
            }
            let resetEvidence = null;
            try {
                if (args.reset !== false) {
                    const low = await setSerialSignals({ dtr: false, rts: true, env: process.env, signal: exec.signal });
                    await new Promise((resolve) => setTimeout(resolve, 120));
                    const high = await setSerialSignals({ dtr: false, rts: false, env: process.env, signal: exec.signal });
                    resetEvidence = { low, high };
                    if (!low.ok || !high.ok) {
                        return result("已打开串口，但 RTS 复位信号未成功应用：" + String(low.error ?? high.error ?? "未知原因"), { ok: false, error: String(low.error ?? high.error ?? "RTS 信号失败"), port, baudRate, reset: resetEvidence });
                    }
                }
                await new Promise((resolve) => setTimeout(resolve, Math.round(seconds * 1000)));
                const read = await readSerial({ maxLines: 2000, maxBytes: 1024 * 1024, env: process.env, signal: exec.signal });
                const lines = read.records.map((record) => record.d);
                const text = lines.join("\n");
                const rom = /rst:0x|boot:0x|ets\s+\w+\s+v\d|ESP-ROM/iu.test(text);
                const app = /ESP-IDF|app_main|I \(\d+\)/u.test(text);
                const panic = /Guru Meditation|Backtrace:|abort\(\) was called|Brownout detector/iu.test(text);
                const warnings = lines.filter((line) => /^W \(\d+\)/u.test(line.trim()));
                const ok = read.ok && lines.length > 0;
                const preview = lines.slice(-80).join("\n");
                return result(ok ? "已采集 " + lines.length + " 行 ESP32 串口日志（" + (resetEvidence === null ? "未复位，仅监听" : "RTS 复位") + "，窗口 " + seconds + " s）。" + (rom ? " 看到 ROM 启动标志。" : "") + (app ? " 看到应用日志。" : "") + (panic ? " 检测到异常/panic 标志，请检查日志。" : "") + (warnings.length > 0 ? " 含 " + warnings.length + " 条 IDF 运行警告。" : "") + "\n" + preview : "已打开串口并等待 " + seconds + " s，但没有收到可读日志（" + read.message + "）。", {
                    ok, error: ok ? "" : read.message ?? "串口无输出", port, baudRate, seconds, reset: resetEvidence !== null, records: lines.length,
                    romBoot: rom, appLog: app, panic, warnings, truncated: read.truncated ?? false, lines, resetEvidence, serialError: read.serialError,
                });
            }
            finally {
                await closeSerial({ sessionId: opened.session.sessionId, env: process.env });
            }
        },
    };
}
export function esp32ToolDefinitions(ctx) {
    return [
        esp32EnvInstallTool(ctx),
        esp32DoctorTool(ctx),
        esp32ProbeTool(ctx),
        esp32AssetsTool(ctx),
        esp32ProjectCreateTool(ctx),
        esp32ProjectInfoTool(ctx),
        esp32BuildTool(ctx),
        esp32FlashTool(ctx),
        esp32LogsTool(ctx),
    ];
}
export function registerEsp32Tools(ctx) {
    for (const tool of esp32ToolDefinitions(ctx))
        ctx.tools.register(tool);
}
