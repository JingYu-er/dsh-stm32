import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
/**
 * 弹系统原生的文件夹选择框（S420）：Windows 用 FolderBrowserDialog，
 * 由独立 PowerShell 进程以 STA 方式显示，选中结果通过 UTF-8 base64 回传，避免中文路径编码问题。
 */
export function pickFolderNative(initialPath, options = {}) {
    if (process.platform !== "win32") {
        return Promise.resolve({ ok: false, error: "系统文件夹选择器目前只支持 Windows" });
    }
    const dir = mkdtempSync(join(tmpdir(), "dsh-stm32-pick-"));
    const file = join(dir, "pick-folder.ps1");
    /* 用 IFileOpenDialog + FOS_PICKFOLDERS 打开现代资源管理器式「打开文件夹」对话框；
       FolderBrowserDialog 在旧接口下是树形「浏览文件夹」，不是用户要的外观。 */
    const cs = [
        "using System;",
        "using System.Runtime.InteropServices;",
        "public static class DshFolderPicker {",
        '  [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]',
        '  private static extern void SHCreateItemFromParsingName(string pszPath, IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, [MarshalAs(UnmanagedType.Interface)] out IShellItem ppv);',
        '  [ComImport, Guid("DC1C5A9C-E88A-4dde-A5A1-60F82A20AEF7")]',
        "  public class FileOpenDialog { }",
        '  [ComImport, Guid("61744fc7-85b5-4791-a9b0-272276309b13"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
        "  private interface IFileDialog2 {",
        "    [PreserveSig] int Show(IntPtr parent);",
        "    void SetFileTypes(uint cFileTypes, IntPtr rgFilterSpec);",
        "    void SetFileTypeIndex(uint iFileType);",
        "    void GetFileTypeIndex(out uint piFileType);",
        "    void Advise(IntPtr pfde, out uint pdwCookie);",
        "    void Unadvise(uint dwCookie);",
        "    void SetOptions(uint fos);",
        "    void GetOptions(out uint pfos);",
        "    void SetDefaultFolder(IShellItem psi);",
        "    void SetFolder(IShellItem psi);",
        "    void GetFolder(out IShellItem ppsi);",
        "    void GetCurrentSelection(out IShellItem ppsi);",
        '    void SetFileName([MarshalAs(UnmanagedType.LPWStr)] string pszName);',
        '    void GetFileName([MarshalAs(UnmanagedType.LPWStr)] out string pszName);',
        '    void SetTitle([MarshalAs(UnmanagedType.LPWStr)] string pszTitle);',
        '    void SetOkButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszText);',
        '    void SetFileNameLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);',
        "    void GetResult(out IShellItem ppsi);",
        "    void AddPlace(IShellItem psi, int fdap);",
        '    void SetDefaultExtension([MarshalAs(UnmanagedType.LPWStr)] string pszDefaultExtension);',
        "    void Close(int hr);",
        "    void SetClientGuid(ref Guid guid);",
        "    void ClearClientData();",
        "    void SetFilter(IntPtr pFilter);",
        '    void SetCancelButtonLabel([MarshalAs(UnmanagedType.LPWStr)] string pszLabel);',
        "    void SetNavigationRoot(IShellItem psi);",
        "  }",
        '  [ComImport, Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]',
        "  private interface IShellItem {",
        '    void BindToHandler(IntPtr pbc, [MarshalAs(UnmanagedType.LPStruct)] Guid bhid, [MarshalAs(UnmanagedType.LPStruct)] Guid riid, [MarshalAs(UnmanagedType.Interface)] out object ppv);',
        "    void GetParent(out IShellItem ppsi);",
        '    void GetDisplayName(uint sigdnName, [MarshalAs(UnmanagedType.LPWStr)] out string ppszName);',
        "    void GetAttributes(uint sfgaoMask, out uint psfgaoAttribs);",
        "    void Compare(IShellItem psi, uint hint, out int piOrder);",
        "  }",
        '  public static string Pick(IntPtr owner, string initialPath, string title) {',
        "    var dialog = (IFileDialog2)new FileOpenDialog();",
        "    uint options = 0;",
        "    dialog.GetOptions(out options);",
        "    dialog.SetOptions(options | 0x20u | 0x40u | 0x800u | 0x8u | 0x2000000u);",
        "    if (!string.IsNullOrEmpty(initialPath)) {",
        "      IShellItem folder;",
        "      SHCreateItemFromParsingName(initialPath, IntPtr.Zero, typeof(IShellItem).GUID, out folder);",
        "      dialog.SetFolder(folder);",
        "    }",
        "    dialog.SetTitle(title);",
        '    dialog.SetOkButtonLabel("选择文件夹");',
        '    dialog.SetCancelButtonLabel("取消");',
        "    int hr = dialog.Show(owner);",
        "    if (hr == unchecked((int)0x800704C7)) return string.Empty;",
        "    if (hr < 0) Marshal.ThrowExceptionForHR(hr);",
        "    IShellItem result;",
        "    dialog.GetResult(out result);",
        "    string picked;",
        "    result.GetDisplayName(0x80058000u, out picked);",
        "    return picked;",
        "  }",
        "}",
    ].join("\n");
    const script = [
        "Add-Type -AssemblyName System.Windows.Forms",
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
        "$code = @'",
        cs,
        "'@",
        "Add-Type -TypeDefinition $code -Language CSharp",
        '$initial = $env:DSH_STM32_PICK_INITIAL',
        'if ($initial -and -not (Test-Path -LiteralPath $initial -PathType Container)) { $initial = "" }',
        '$owner = New-Object System.Windows.Forms.Form',
        "$owner.TopMost = $true",
        '$owner.StartPosition = "CenterScreen"',
        '$owner.FormBorderStyle = "None"',
        "$owner.ShowInTaskbar = $false",
        "$owner.Size = New-Object System.Drawing.Size(1, 1)",
        "$owner.Opacity = 0",
        "$owner.Show()",
        "try {",
        '  $picked = [DshFolderPicker]::Pick($owner.Handle, $initial, "选择工程文件夹")',
        "  if ($picked) {",
        "    $bytes = [System.Text.Encoding]::UTF8.GetBytes($picked)",
        "    [Console]::Out.Write([Convert]::ToBase64String($bytes))",
        "  }",
        "} finally {",
        "  $owner.Close()",
        "  $owner.Dispose()",
        "}",
    ].join("\n");
    writeFileSync(file, "\uFEFF" + script, "utf8");
    const timeoutMs = options.timeoutMs ?? 10 * 60 * 1000;
    return new Promise((resolve) => {
        let settled = false;
        const finish = (result) => {
            if (settled)
                return;
            settled = true;
            try {
                rmSync(dir, { recursive: true, force: true });
            }
            catch {
                /* 临时脚本删不掉不影响选择结果。 */
            }
            resolve(result);
        };
        const child = spawn("powershell.exe", ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", file], {
            windowsHide: true,
            env: Object.assign({}, process.env, { DSH_STM32_PICK_INITIAL: String(initialPath ?? "") }),
        });
        let stdout = "";
        let stderr = "";
        const timer = setTimeout(() => {
            try {
                child.kill();
            }
            catch {
                /* 已经退出。 */
            }
            finish({ ok: false, error: "打开系统文件夹选择器超时" });
        }, timeoutMs);
        const onAbort = () => {
            try {
                child.kill();
            }
            catch {
                /* 已经退出。 */
            }
            finish({ ok: false, error: "已取消文件夹选择" });
        };
        if (options.signal !== undefined) {
            if (options.signal.aborted)
                onAbort();
            else
                options.signal.addEventListener("abort", onAbort, { once: true });
        }
        child.stdout?.on("data", (chunk) => {
            stdout += String(chunk);
        });
        child.stderr?.on("data", (chunk) => {
            stderr += String(chunk);
        });
        child.on("error", (error) => {
            clearTimeout(timer);
            finish({ ok: false, error: "启动系统文件夹选择器失败：" + String(error.message) });
        });
        child.on("close", (code) => {
            clearTimeout(timer);
            if (code !== 0) {
                const detail = stderr.trim().split(/\r?\n/u).slice(0, 3).join(" ").slice(0, 300);
                finish({ ok: false, error: "系统文件夹选择器退出异常" + (detail === "" ? "" : "：" + detail) });
                return;
            }
            const encoded = stdout.trim();
            if (encoded === "") {
                finish({ ok: true, path: "", canceled: true });
                return;
            }
            try {
                const picked = Buffer.from(encoded, "base64").toString("utf8");
                finish({ ok: true, path: picked, canceled: picked === "" });
            }
            catch (error) {
                finish({ ok: false, error: "无法解析系统文件夹选择器返回值：" + String(error instanceof Error ? error.message : error) });
            }
        });
    });
}
