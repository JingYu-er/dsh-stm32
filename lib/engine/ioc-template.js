/**
 * HAL 族模板不再随包内置：首次创建某族工程时，调用用户本机的 STM32CubeMX
 * 对一个实际请求的芯片执行最小配置的 config load / config save，让 CubeMX 自己补全
 * 时钟树、NVIC、RCC 键，再把规范化结果放进 upstream 缓存。
 *
 * 模板不是插件维护的事实，也不依赖外部资产仓库。若本机没有 CubeMX，创建 HAL 工程本来也无法
 * 生成代码；此处给出明确错误并保留已有缓存。DSH_STM32_OFFLINE 只影响网络，不阻止本机 CubeMX。
 */
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { loadFamilyDeviceFacts } from "../data/device-facts.js";
import { resolveSearchConfig } from "../data/search-roots.js";
import { locateCubemxDb, readMcuFacts } from "./cubemx-db.js";
import { dataAssetCachePath, dataAssetMeta, deliverDerived, deviceFactsRel, ensureDeviceFactsFor, usesLegacyAssetOverride } from "./data-assets.js";
import { cubeMxLaunch } from "./generate.js";
import { familyIdOfPart, familyProfileOf } from "../data/family.js";
function familyOf(value) {
    const text = value.trim().toUpperCase();
    const withPrefix = text.startsWith("STM32") ? text : "STM32" + text;
    const id = familyIdOfPart(withPrefix);
    if (id !== "")
        return familyProfileOf(id).line.toUpperCase();
    return text.replace(/^STM32/u, "");
}
function familyIdOf(family) {
    return "STM32" + family.toUpperCase();
}
function pickChip(family, requestedMcu, env) {
    const facts = loadFamilyDeviceFacts(familyIdOf(family), env);
    if (!facts.ok)
        return null;
    const wanted = (requestedMcu ?? "").trim().toUpperCase();
    if (wanted !== "") {
        const exact = facts.byCpn.get(wanted);
        if (exact !== undefined)
            return exact;
        throw new Error("请求的型号 " + wanted + " 不在 " + family + " 的设备事实里，无法用它生成 CubeMX 模板");
    }
    return [...facts.chips].sort((left, right) => right.flashBytes - left.flashBytes || right.pinCount - left.pinCount || right.ramBytes - left.ramBytes || left.cpn.localeCompare(right.cpn))[0] ?? null;
}
function swdSignal(pin, keyword, fallback, signals) {
    return (signals.get(pin) ?? []).find((name) => name.includes(keyword)) ?? fallback;
}
function seedIoc(chip, cubeMxRoots) {
    const db = locateCubemxDb([...cubeMxRoots]);
    const facts = db === null ? null : readMcuFacts(db, chip.mcuName);
    const signals = new Map();
    if (facts !== null)
        for (const [pin, fact] of facts.pins)
            signals.set(pin, [...fact.signals.keys()]);
    const swdio = swdSignal("PA13", "SWDIO", "SYS_JTMS-SWDIO", signals);
    const swclk = swdSignal("PA14", "SWCLK", "SYS_JTCK-SWCLK", signals);
    const lines = [
        "#MicroXplorer Configuration settings - do not modify",
        "File.Version=6",
        "MxCube.Version=6.15.0",
        "MxDb.Version=DB.6.0.150",
        "Mcu.CPN=" + chip.cpn,
        "Mcu.Family=STM32" + familyOf(familyProfileOf(familyIdOfPart(chip.cpn)).line),
        "Mcu.IP0=SYS",
        "Mcu.IPNb=1",
        "Mcu.Name=" + chip.mcuName,
        "Mcu.Package=" + chip.packageName,
        "Mcu.Pin0=PA13",
        "Mcu.Pin1=PA14",
        "Mcu.Pin2=VP_SYS_VS_Systick",
        "Mcu.PinsNb=3",
        "Mcu.UserName=" + chip.deviceId,
        "PA13.Mode=Serial_Wire",
        "PA13.Signal=" + swdio,
        "PA14.Mode=Serial_Wire",
        "PA14.Signal=" + swclk,
        "ProjectManager.DeviceId=" + chip.deviceId,
        "ProjectManager.ProjectFileName=demo.ioc",
        "ProjectManager.ProjectName=__PROJECT_NAME__",
        "ProjectManager.TargetToolchain=CMake",
        "",
    ];
    return lines.join("\n");
}
function normalizeTemplate(text) {
    return text.split(/\r?\n/u).filter((line) => line !== "")
        .map((line) => line.startsWith("ProjectManager.ProjectName=") ? "ProjectManager.ProjectName=__PROJECT_NAME__" : line)
        .join("\n") + "\n";
}
async function runCubeMx(java, jar, scriptPath, cwd, signal, timeoutMs) {
    return await new Promise((resolve, reject) => {
        const child = spawn(java, ["-Dfile.encoding=UTF-8", "-jar", jar, "-q", scriptPath], { cwd, windowsHide: true });
        let output = "";
        const append = (chunk) => {
            output += chunk.toString("utf8");
            if (output.length > 30000)
                output = output.slice(-20000);
        };
        child.stdout?.on("data", append);
        child.stderr?.on("data", append);
        const timeout = setTimeout(() => { output += "\nCubeMX 模板生成超时"; child.kill(); }, timeoutMs);
        const abort = () => { output += "\n调用方已取消"; child.kill(); };
        signal?.addEventListener("abort", abort, { once: true });
        child.on("error", (error) => {
            clearTimeout(timeout);
            signal?.removeEventListener("abort", abort);
            reject(error);
        });
        child.on("close", (code) => {
            clearTimeout(timeout);
            signal?.removeEventListener("abort", abort);
            resolve({ code, output });
        });
    });
}
/** 确保某族 .ioc 模板已有本机 CubeMX 生成的缓存（默认 24 小时刷新）。 */
export async function ensureIocFamily(familyLine, request = {}) {
    const env = request.env ?? process.env;
    const family = familyOf(familyLine);
    const rel = "ioc/family/" + family + ".ioc";
    const file = dataAssetCachePath(rel, env);
    if (usesLegacyAssetOverride(env))
        return { ok: true, path: file, cacheHit: true, bytes: 0, url: "", error: "", attempts: [], message: "使用 DSH_STM32_ASSETS 离线夹具，不调用 CubeMX。" };
    const meta = dataAssetMeta(rel, env);
    let valid = false;
    try {
        const text = fs.readFileSync(file, "utf8");
        valid = /^Mcu\.CPN=/mu.test(text) && /^ProjectManager\.DeviceId=/mu.test(text) && /^Mcu\.Name=/mu.test(text);
    }
    catch {
        valid = false;
    }
    const force = request.refresh === true || (env.DSH_STM32_REFRESH ?? "") === "1";
    if (valid && meta !== undefined && meta.fresh && !force) {
        return { ok: true, path: file, cacheHit: true, bytes: fs.statSync(file).size, url: meta.source, error: "", attempts: [], message: "复用本机 CubeMX 已生成的 " + family + " .ioc 模板：" + file };
    }
    if (request.download === false) {
        if (valid)
            return { ok: true, path: file, cacheHit: true, bytes: fs.statSync(file).size, url: meta?.source ?? "", error: "", attempts: [], message: "已禁止运行期生成，使用已有 " + family + " .ioc 缓存：" + file };
        return { ok: false, path: file, cacheHit: false, bytes: 0, url: "", error: "offline", attempts: [], message: "没有 " + family + " 的已生成 .ioc 缓存，且本次调用禁止运行 CubeMX。" };
    }
    // 先生成芯片事实，因为模板的 Mcu.Name/Package/DeviceId 必须取自请求芯片的官方派生事实。
    const factsRel = deviceFactsRel(family);
    if (factsRel === null)
        return { ok: false, path: file, cacheHit: false, bytes: 0, url: "", error: "unknown-family", attempts: [], message: "认不出要生成的 HAL 族模板：" + familyLine };
    await ensureDeviceFactsFor(family, request);
    let chip;
    try {
        chip = pickChip(family, request.mcu, env);
    }
    catch (error) {
        return { ok: false, path: file, cacheHit: false, bytes: 0, url: "", error: "chip-unknown", attempts: [], message: error instanceof Error ? error.message : String(error) };
    }
    if (chip === null)
        return { ok: false, path: file, cacheHit: false, bytes: 0, url: "", error: "facts-missing", attempts: [], message: "缺少 " + family + " 的设备事实，无法生成 CubeMX .ioc 模板。" };
    const config = resolveSearchConfig(env, request.cubeMxRoots === undefined ? {} : { cubeMxRoots: [...request.cubeMxRoots] });
    const launch = cubeMxLaunch(config.cubeMxRoots);
    if (launch === null) {
        if (valid)
            return { ok: true, path: file, cacheHit: true, bytes: fs.statSync(file).size, url: meta?.source ?? "", error: "generate-failed", attempts: [], message: "找不到本机 STM32CubeMX，继续使用已有 " + family + " 模板缓存：" + file };
        return { ok: false, path: file, cacheHit: false, bytes: 0, url: "", error: "cubemx-missing", attempts: [], message: "找不到本机 STM32CubeMX 的 jre/bin/java.exe 与 STM32CubeMX.exe，无法为 " + family + " 现场生成 .ioc 模板。安装 CubeMX 或指定 STM32_CUBEMX_ROOT 后重试。" };
    }
    const work = path.join(path.dirname(path.dirname(path.dirname(file))), "work", "ioc-" + family.replace(/[^A-Za-z0-9]/gu, "") + "-" + crypto.randomUUID().slice(0, 8));
    fs.mkdirSync(work, { recursive: true });
    try {
        const seed = path.join(work, "seed.ioc");
        const scriptPath = path.join(work, "run.txt");
        fs.writeFileSync(seed, seedIoc(chip, config.cubeMxRoots), "utf8");
        fs.writeFileSync(scriptPath, 'config load "' + seed + '"\nconfig save "' + seed + '"\nexit\n', "utf8");
        request.onProgress?.("首次使用 " + family + " HAL：调用本机 STM32CubeMX 为 " + chip.cpn + " 生成 .ioc 模板（约 1–2 分钟）。");
        const result = await runCubeMx(launch.java, launch.jar, scriptPath, work, request.signal, request.timeoutMs ?? 240_000);
        const text = fs.existsSync(seed) ? fs.readFileSync(seed, "utf8") : "";
        const normalized = normalizeTemplate(text);
        const good = result.code === 0 && /^Mcu\.CPN=/mu.test(normalized) && /^ProjectManager\.DeviceId=/mu.test(normalized) && /^Mcu\.Name=/mu.test(normalized);
        if (!good) {
            const detail = result.output.trim().split(/\r?\n/u).slice(-4).join(" / ");
            if (valid)
                return { ok: true, path: file, cacheHit: true, bytes: fs.statSync(file).size, url: meta?.source ?? "", error: "generate-failed", attempts: [], message: "CubeMX 生成失败（exit=" + String(result.code) + "），继续使用已有 " + family + " 模板缓存：" + detail };
            return { ok: false, path: file, cacheHit: false, bytes: 0, url: "", error: "generate-failed", attempts: [], message: "CubeMX 未能为 " + chip.cpn + " 生成 " + family + " .ioc（exit=" + String(result.code) + "）：" + detail };
        }
        const sources = ["cube-mx://" + chip.cpn + "/config-load-save", "https://www.st.com/en/development-tools/stm32cubemx.html"];
        return await deliverDerived({ rel, file, text: normalized, sources, label: family + " HAL .ioc（本机 CubeMX 现场生成）", family: "STM32" + family, valid: true }, request);
    }
    catch (error) {
        if (valid)
            return { ok: true, path: file, cacheHit: true, bytes: fs.statSync(file).size, url: meta?.source ?? "", error: "generate-failed", attempts: [], message: "CubeMX 生成异常，继续使用已有缓存：" + (error instanceof Error ? error.message : String(error)) };
        return { ok: false, path: file, cacheHit: false, bytes: 0, url: "", error: "generate-failed", attempts: [], message: "调用本机 CubeMX 生成 " + family + " .ioc 失败：" + (error instanceof Error ? error.message : String(error)) };
    }
    finally {
        try {
            fs.rmSync(work, { recursive: true, force: true });
        }
        catch { /* CubeMX 退出后临时目录清理失败不影响结果 */ }
    }
}
