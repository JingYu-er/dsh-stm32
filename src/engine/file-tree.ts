/**
 * 工程文件清单与读写文本：三栏界面的左侧文件树与中间代码区。
 *
 * 只认工程目录内的路径；目录按白名单剪枝，避免把 HAL 源码与构建产物铺满整棵树。
 * 写入走「备份 → 临时文件 → rename」，并保留原文件的换行风格（S233）。
 */

import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { resolveSourceFile } from "./source-slice.js";

export interface ProjectFile {
  path: string;
  bytes: number;
}

export interface ProjectFileList {
  files: ProjectFile[];
  truncated: boolean;
  total: number;
}

export interface ProjectFileText {
  path: string;
  lines: Array<{ line: number; text: string }>;
  totalLines: number;
  truncated: boolean;
  /** 整篇正文的 sha256：保存时带回来，磁盘被别处改过就不许盲写（S279）。 */
  sha256: string;
}

/** 正文指纹：面板保存时用它确认「我写的就是我读到的那份」。 */
export function textSha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export type ProjectFileRead =
  | { ok: true; file: ProjectFileText }
  | { ok: false; error: string };

export interface ProjectFileWrite {
  path: string;
  bytes: number;
  changed: boolean;
  backup: string;
  /** 改了 USER CODE 之外的区域时给出提示：CubeMX 重新生成会覆盖。 */
  warnings: string[];
  /** 写完之后磁盘上的指纹：客户端据此更新基线，下一次保存用它比对。 */
  sha256: string;
}

export type ProjectFileWritten = { ok: true; write: ProjectFileWrite } | { ok: false; error: string };

/** 构建产物、依赖、IDE 缓存与 HAL 驱动不展开：人不会在树里点它们，列出来只会淹没源码。 */
const SKIP_DIRS = new Set(["build", "node_modules", ".git", ".dsh-stm32", ".vscode", ".history", "out", "dist", "Drivers", "Middlewares"]);
const TEXT_EXT = [".c", ".h", ".s", ".cpp", ".hpp", ".ld", ".ioc", ".json", ".md", ".txt", ".cmake", ".yaml", ".yml", ".cfg", ".py"];
const MAX_DEPTH = 6;
const MAX_FILES = 800;
const MAX_BYTES = 512 * 1024;
const MAX_LINES = 20000;

function wanted(name: string): boolean {
  if (name === "CMakeLists.txt") return true;
  const lower = name.toLowerCase();
  return TEXT_EXT.some((ext) => lower.endsWith(ext));
}

/** 列工程里的文本文件；超过上限就停下并标记 truncated，由面板提示缩小范围。 */
export function listProjectFiles(projectDir: string, limit = MAX_FILES): ProjectFileList {
  const dir = projectDir.trim();
  if (dir === "") return { files: [], truncated: false, total: 0 };
  const base = resolve(dir);
  const files: ProjectFile[] = [];
  let truncated = false;
  const walk = (current: string, depth: number): void => {
    if (truncated || depth > MAX_DEPTH) return;
    let entries;
    try {
      entries = readdirSync(current, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (truncated) return;
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
        walk(full, depth + 1);
        continue;
      }
      if (!wanted(entry.name)) continue;
      let bytes = 0;
      try {
        bytes = statSync(full).size;
      } catch {
        continue;
      }
      files.push({ path: relative(base, full).split(sep).join("/"), bytes });
      if (files.length >= limit) {
        truncated = true;
        return;
      }
    }
  };
  walk(base, 0);
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { files, truncated, total: files.length };
}

/** 读一个工程内文本文件；行号由 1 起，超长文件只给前 MAX_LINES 行并标记 truncated。 */
/** USER CODE 标记段的行号区间（1 起，含两端）。 */
export function userCodeRanges(lines: string[]): Array<{ from: number; to: number }> {
  const ranges: Array<{ from: number; to: number }> = [];
  let from = 0;
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? "";
    if (/\/\*\s*USER CODE BEGIN/u.test(line)) from = index + 1;
    else if (/\/\*\s*USER CODE END/u.test(line) && from > 0) {
      ranges.push({ from, to: index + 1 });
      from = 0;
    }
  }
  return ranges;
}

/** 粗略找出改动行：同位置不同、或多出少掉的行都算改过（只用于提示，不做精细 diff）。 */
export function changedLines(before: string[], after: string[]): number[] {
  const changed: number[] = [];
  const max = Math.max(before.length, after.length);
  for (let index = 0; index < max; index += 1) {
    if ((before[index] ?? "") !== (after[index] ?? "")) changed.push(index + 1);
  }
  return changed;
}

/**
 * 读整篇原始正文（S279）：选区直答按字符偏移定位，必须拿到未截断、未按行拆过的文本。
 * 路径守卫与大小上限跟 readProjectFile 一致。
 */
export function readProjectFileRaw(projectDir: string, file: string): { ok: true; text: string; sha256: string } | { ok: false; error: string } {
  const target = resolveSourceFile(projectDir, file);
  if (target === null) return { ok: false, error: "文件必须是工程目录内的路径" };
  let size = 0;
  try {
    size = statSync(target).size;
  } catch {
    return { ok: false, error: "文件不存在：" + file };
  }
  if (size > MAX_BYTES) return { ok: false, error: "文件太大（" + Math.round(size / 1024) + " KB），面板只读 512 KB 以内的源码" };
  let text = "";
  try {
    text = readFileSync(target, "utf8");
  } catch {
    return { ok: false, error: "读不了这个文件：" + file };
  }
  if (text.includes("\u0000")) return { ok: false, error: "不是文本文件：" + file };
  return { ok: true, text, sha256: textSha256(text) };
}

function readTextFile(target: string, file: string, maxLines = MAX_LINES): ProjectFileRead {
  let size = 0;
  try {
    size = statSync(target).size;
  } catch {
    return { ok: false, error: "文件不存在：" + file };
  }
  if (size > MAX_BYTES) return { ok: false, error: "文件太大（" + Math.round(size / 1024) + " KB），面板只读 512 KB 以内的源码" };
  let text = "";
  try {
    text = readFileSync(target, "utf8");
  } catch {
    return { ok: false, error: "读不了这个文件：" + file };
  }
  if (text.includes("\u0000")) return { ok: false, error: "不是文本文件：" + file };
  const all = text.split(/\r?\n/u);
  const keep = all.slice(0, Math.max(1, maxLines));
  return {
    ok: true,
    file: {
      path: file,
      lines: keep.map((line, index) => ({ line: index + 1, text: line })),
      totalLines: all.length,
      truncated: all.length > keep.length,
      sha256: textSha256(text),
    },
  };
}

export function readProjectFile(projectDir: string, file: string, maxLines = MAX_LINES): ProjectFileRead {
  const target = resolveSourceFile(projectDir, file);
  if (target === null) return { ok: false, error: "文件必须是工程目录内的路径" };
  return readTextFile(target, file, maxLines);
}

/**
 * 只读打开工程外的文本文件（S403）：调试单步进入 libgcc / CMSIS 这类系统源码时，
 * VS Code 会开一个只读页签，而不是弹「工程目录外打不开」。这里只允许绝对路径，
 * 大小与二进制检查跟工程文件一致；写入接口永远不接受 external。
 */
export function readExternalFile(file: string, maxLines = MAX_LINES): ProjectFileRead {
  const wanted = file.trim();
  if (wanted === "" || !isAbsolute(wanted)) return { ok: false, error: "外部文件必须是绝对路径：" + file };
  return readTextFile(resolve(wanted), file, maxLines);
}

/** 覆盖写：保留原换行（CRLF/LF），先备份再写，写完 rename 原子替换。 */
export function writeProjectFile(projectDir: string, file: string, text: string, baseSha = ""): ProjectFileWritten {
  if (file.trim() === "") return { ok: false, error: "file 不能为空" };
  const target = resolveSourceFile(projectDir, file);
  if (target === null) return { ok: false, error: "文件必须是工程目录内的路径" };
  if (Buffer.byteLength(text, "utf8") > MAX_BYTES) return { ok: false, error: "内容超过 512 KB，面板不写这么大的文件" };
  let before = "";
  try {
    before = readFileSync(target, "utf8");
  } catch {
    return { ok: false, error: "文件不存在：" + file };
  }
  if (before.includes("\u0000")) return { ok: false, error: "不是文本文件：" + file };
  // 对照读到的版本：磁盘内容变了就拒绝，避免把上一份文件的内容写进来（S279）。
  const beforeSha = textSha256(before);
  if (baseSha !== "" && baseSha !== beforeSha) {
    return { ok: false, error: "文件在打开之后被改过，已拒绝覆盖：" + file + "（重新打开再改）" };
  }
  const eol = before.includes("\r\n") ? "\r\n" : "\n";
  const normalized = text.replace(/\r\n/gu, "\n").split("\n").join(eol);
  const unchanged = normalized === before;
  const warnings: string[] = [];
  const beforeLines = before.split(/\r?\n/u);
  const afterLines = normalized.split(/\r?\n/u);
  const ranges = userCodeRanges(beforeLines);
  if (ranges.length > 0) {
    const outside = changedLines(beforeLines, afterLines).filter(
      (line) => !ranges.some((range) => line >= range.from && line <= range.to),
    );
    if (outside.length > 0) {
      warnings.push(
        "改了 USER CODE 之外的 " + String(outside.length) + " 行（第 " + outside.slice(0, 5).join("、") +
          (outside.length > 5 ? "…" : "") + " 行）：下次 CubeMX 重新生成会覆盖这些改动",
      );
    }
  }
  let backup = "";
  if (!unchanged) {
    try {
      const backupDir = join(homedir(), ".dsh-stm32", "file-backups");
      const backupPath = join(backupDir, String(Date.now()) + "-" + basename(target).replace(/[^\w.-]+/gu, "_"));
      mkdirSync(backupDir, { recursive: true });
      writeFileSync(backupPath, before, "utf8");
      backup = backupPath;
    } catch {
      backup = "";
    }
    const temp = target + ".dsh-tmp";
    try {
      writeFileSync(temp, normalized, "utf8");
      renameSync(temp, target);
    } catch (error) {
      return { ok: false, error: "写不了这个文件：" + file + "（" + String(error instanceof Error ? error.message : error) + "）" };
    }
  }
  return {
    ok: true,
    write: {
      path: file,
      bytes: Buffer.byteLength(normalized, "utf8"),
      changed: !unchanged,
      backup,
      warnings,
      sha256: textSha256(normalized),
    },
  };
}
