/**
 * C/C++ 语言服务（clangd）检测与安装引导（M6 第一步）。
 *
 * 不打包 clangd（约 150 MB）；本机缺就给出可执行的安装命令，Windows 上可以一键调 winget。
 * 真正的 LSP 客户端（诊断/悬停/跳转/补全）在下一步接，本模块只负责「能不能用、怎么装」。
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, openSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";

export interface LspStatus {
  clangd: { available: boolean; version: string; path: string };
  compileCommands: { found: boolean; path: string };
  install: { command: string; hint: string };
  running: boolean;
  logPath: string;
  error: string;
}

let installChild: ReturnType<typeof spawn> | undefined;
let logPath = "";

function whichClangd(): { path: string; version: string; available: boolean } {
  const result = spawnSync("clangd", ["--version"], { encoding: "utf8", timeout: 8000, windowsHide: true });
  const text = String(result.stdout ?? "") + String(result.stderr ?? "");
  const version = (text.match(/clangd version\s+([\d.]+)/u) ?? [])[1] ?? "";
  if (result.status === 0) return { path: "clangd", version, available: true };
  for (const candidate of [
    join(process.env.ProgramFiles ?? "C:\\Program Files", "LLVM", "bin", "clangd.exe"),
    join(process.env.LOCALAPPDATA ?? "", "Programs", "LLVM", "bin", "clangd.exe"),
  ]) {
    if (existsSync(candidate) === true) return { path: candidate, version: "", available: true };
  }
  return { path: "", version: "", available: false };
}

/** 找 compile_commands.json：先工程 build 目录，再 firmware 子目录。 */
export function findCompileCommands(projectDir: string): string {
  const candidates = [
    join(projectDir, "build", "Debug", "compile_commands.json"),
    join(projectDir, "program", "build", "Debug", "compile_commands.json"),
    join(projectDir, "build", "compile_commands.json"),
  ];
  for (const item of candidates) if (existsSync(item) === true) return item;
  return "";
}

export function lspStatus(projectDir: string): LspStatus {
  const clangd = whichClangd();
  const compile = findCompileCommands(projectDir);
  return {
    clangd,
    compileCommands: { found: compile !== "", path: compile },
    install: {
      command: "winget install --id LLVM.LLVM -e --accept-package-agreements --accept-source-agreements",
      hint:
        clangd.available === true
          ? "已检测到 clangd；语言功能（诊断/悬停/跳转）在下一步接入。"
          : "未安装 clangd。可点「安装 clangd」用 winget 装 LLVM，装完重启 DSH；也可以自己装 LLVM 后把它加入 PATH。",
    },
    running: installChild !== undefined,
    logPath,
    error: "",
  };
}

/** 一键安装：调 winget，日志落盘；不阻塞请求。 */
export function installClangd(): { started: boolean; message: string; logPath: string } {
  if (installChild !== undefined) return { started: false, message: "已经在装了，看日志", logPath };
  const dir = join(homedir(), ".dsh-stm32");
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    /* 已存在 */
  }
  logPath = join(dir, "lsp-install.log");
  try {
    const fd = openSync(logPath, "a");
    installChild = spawn(
      "winget",
      ["install", "--id", "LLVM.LLVM", "-e", "--accept-package-agreements", "--accept-source-agreements", "--silent"],
      { windowsHide: true, stdio: ["ignore", fd, fd] },
    );
    installChild.on("exit", () => {
      installChild = undefined;
    });
    return { started: true, message: "已开始安装（winget LLVM.LLVM），日志：" + logPath, logPath };
  } catch (error) {
    installChild = undefined;
    return { started: false, message: "起不来 winget：" + String(error), logPath };
  }
}
