import { spawn } from "node:child_process";
/**
 * 构造资源管理器命令：文件/子文件夹用 /select, 定位并选中；工程根直接打开目录。
 * 仅 Windows 支持，其他平台返回 null，由调用方给出明确提示。
 */
export function explorerInvocation(absPath, kind, platform = process.platform) {
    if (platform !== "win32")
        return null;
    if (kind === "root")
        return { command: "explorer.exe", args: [absPath] };
    return { command: "explorer.exe", args: ["/select,", absPath] };
}
/** 在系统文件资源管理器中显示指定文件/文件夹，不等待资源管理器退出。 */
export function revealInExplorer(absPath, kind) {
    const invocation = explorerInvocation(absPath, kind);
    if (invocation === null)
        return { ok: false, error: "在文件资源管理器中显示目前只支持 Windows" };
    try {
        const child = spawn(invocation.command, invocation.args, { detached: true, stdio: "ignore" });
        child.on("error", () => {
            /* 资源管理器启动失败由用户感知窗口未出现；这里不再阻塞请求。 */
        });
        child.unref();
        return { ok: true };
    }
    catch (error) {
        return { ok: false, error: "打开文件资源管理器失败：" + String(error instanceof Error ? error.message : error) };
    }
}
