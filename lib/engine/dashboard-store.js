/**
 * Monitor 仪表盘工程级持久化：保存到 <project>/.dsh-stm32/dashboard.json。
 * 只做结构校验与原子写入；仪表盘组件、配置和格子布局都由客户端保存。
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
export const PROJECT_DASHBOARD_VERSION = 1;
export const PROJECT_DASHBOARD_MAX_BYTES = 2 * 1024 * 1024;
export const PROJECT_DASHBOARD_MAX_WIDGETS = 500;
function asRecord(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}
function normalizeDashboard(raw) {
    const source = asRecord(raw);
    if (source === null)
        return { dashboard: null, error: "仪表盘文件格式无效：需要对象" };
    const grid = asRecord(source["grid"]);
    const rawWidgets = Array.isArray(source["widgets"]) ? source["widgets"] : null;
    if (rawWidgets === null)
        return { dashboard: null, error: "仪表盘文件格式无效：widgets 必须是数组" };
    if (rawWidgets.length > PROJECT_DASHBOARD_MAX_WIDGETS) {
        return { dashboard: null, error: "仪表盘组件过多（最多 " + PROJECT_DASHBOARD_MAX_WIDGETS + " 个）" };
    }
    const widgets = [];
    for (const item of rawWidgets) {
        const widget = asRecord(item);
        if (widget === null)
            continue;
        const nodeId = typeof widget["nodeId"] === "string" ? widget["nodeId"].trim() : "";
        if (nodeId === "" || nodeId.length > 128)
            continue;
        widgets.push(widget);
    }
    return {
        dashboard: {
            version: PROJECT_DASHBOARD_VERSION,
            grid: {
                cols: Math.min(32, Math.max(4, Math.round(Number(grid?.["cols"]) || 12))),
                rows: Math.min(32, Math.max(4, Math.round(Number(grid?.["rows"]) || 8))),
            },
            widgets,
        },
        error: "",
    };
}
export function projectDashboardPath(projectDir) {
    return join(projectDir, ".dsh-stm32", "dashboard.json");
}
export function readProjectDashboard(projectDir) {
    const path = projectDashboardPath(projectDir);
    if (!existsSync(path))
        return { exists: false, document: null, error: "", path };
    try {
        const raw = JSON.parse(readFileSync(path, "utf8"));
        const item = asRecord(raw);
        if (item === null)
            return { exists: true, document: null, error: "读取仪表盘文件失败：不是 JSON 对象", path };
        const dashboard = item["dashboard"] !== undefined ? item["dashboard"] : raw;
        const normalized = normalizeDashboard(dashboard);
        if (normalized.dashboard === null)
            return { exists: true, document: null, error: normalized.error, path };
        return {
            exists: true,
            document: {
                version: PROJECT_DASHBOARD_VERSION,
                savedAt: typeof item["savedAt"] === "string" ? item["savedAt"] : new Date().toISOString(),
                dashboard: normalized.dashboard,
            },
            error: "",
            path,
        };
    }
    catch (error) {
        return { exists: true, document: null, error: "读取仪表盘文件失败：" + (error instanceof Error ? error.message : String(error)), path };
    }
}
export function writeProjectDashboard(projectDir, rawDashboard) {
    const normalized = normalizeDashboard(rawDashboard);
    if (normalized.dashboard === null)
        return { ok: false, error: normalized.error };
    const document = {
        version: PROJECT_DASHBOARD_VERSION,
        savedAt: new Date().toISOString(),
        dashboard: normalized.dashboard,
    };
    const text = JSON.stringify(document, null, 2) + "\n";
    if (Buffer.byteLength(text, "utf8") > PROJECT_DASHBOARD_MAX_BYTES) {
        return { ok: false, error: "仪表盘文件超过 " + String(PROJECT_DASHBOARD_MAX_BYTES) + " 字节上限" };
    }
    const dir = join(projectDir, ".dsh-stm32");
    const path = projectDashboardPath(projectDir);
    const temp = path + ".tmp-" + String(process.pid) + "-" + String(Date.now());
    try {
        mkdirSync(dir, { recursive: true });
        if (existsSync(path)) {
            try {
                copyFileSync(path, path + ".bak");
            }
            catch { /* 备份失败不阻断 */ }
        }
        writeFileSync(temp, text, "utf8");
        try {
            renameSync(temp, path);
        }
        catch {
            rmSync(path, { force: true });
            renameSync(temp, path);
        }
        return { ok: true, document, path };
    }
    catch (error) {
        try {
            rmSync(temp, { force: true });
        }
        catch { /* 清理失败忽略 */ }
        return { ok: false, error: "写入仪表盘文件失败：" + (error instanceof Error ? error.message : String(error)) };
    }
}
