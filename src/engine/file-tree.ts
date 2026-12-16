/**
 * 工程文件清单与读写文本：三栏界面的左侧文件树与中间代码区。
 *
 * 只认工程目录内的路径；目录按白名单剪枝，避免把 HAL 源码与构建产物铺满整棵树。
 * 写入走「备份 → 临时文件 → rename」，并保留原文件的换行风格（S233）。
 */

import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { homedir } from "node:os";
import { resolveSourceFile } from "./source-slice.js";

export interface ProjectFile {
  path: string;
  bytes: number;
}

export interface ProjectFileList {
  files: ProjectFile[];
  /** 目录单独列出来，空文件夹才能出现在树里；只给可见目录，跳过构建产物与驱动目录。 */
  dirs: string[];
  truncated: boolean;
  total: number;
}

export interface ProjectFileOp {
  path: string;
  kind: "file" | "dir";
  from?: string;
  trash?: string;
}

export type ProjectFileOpResult = { ok: true; op: ProjectFileOp } | { ok: false; error: string };

export interface ProjectReveal {
  /** 工程内相对路径；工程根为空串。 */
  path: string;
  /** 磁盘上的绝对路径。 */
  abs: string;
  kind: "file" | "dir" | "root";
}

export type ProjectRevealResult = { ok: true; reveal: ProjectReveal } | { ok: false; error: string };

export interface FolderBrowse {
  path: string;
  parent: string;
  roots: Array<{ name: string; path: string }>;
  dirs: Array<{ name: string; path: string }>;
}

export type FolderBrowseResult = { ok: true; browse: FolderBrowse } | { ok: false; error: string };

/** 目录选择器用：列出一个绝对路径下的子文件夹与常用根；只列目录，不读文件内容。 */
export function browseFolders(pathRaw: unknown): FolderBrowseResult {
  const raw = String(pathRaw ?? "").trim().replace(/^"|"$/gu, "");
  const targetInput = raw === "" ? homedir() : raw;
  if (!isAbsolute(targetInput)) return { ok: false, error: "路径必须是绝对路径：" + targetInput };
  const target = resolve(targetInput);
  try {
    if (!statSync(target).isDirectory()) return { ok: false, error: "不是文件夹：" + target };
  } catch {
    return { ok: false, error: "文件夹不存在：" + target };
  }
  let entries;
  try {
    entries = readdirSync(target, { withFileTypes: true });
  } catch {
    return { ok: false, error: "读不了这个文件夹：" + target };
  }
  const dirs = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => ({ name: entry.name, path: join(target, entry.name) }))
    .sort((left, right) => left.name.localeCompare(right.name));
  const parentPath = dirname(target);
  const roots: Array<{ name: string; path: string }> = [];
  const home = homedir();
  if (existsSync(home)) roots.push({ name: "主目录", path: home });
  if (process.platform === "win32") {
    for (let code = 65; code <= 90; code += 1) {
      const drive = String.fromCharCode(code) + ":\\";
      if (existsSync(drive)) roots.push({ name: String.fromCharCode(code) + ":", path: drive });
    }
  } else {
    roots.push({ name: "/", path: "/" });
  }
  return { ok: true, browse: { path: target, parent: parentPath === target ? "" : parentPath, roots, dirs } };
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
const MAX_DEPTH = 6;
const MAX_FILES = 800;
const MAX_BYTES = 512 * 1024;
const MAX_LINES = 20000;

function wanted(name: string): boolean {
  // 文件栏当真正的工程文件栏用：只要不是隐藏文件就显示，新建的任意文件不会消失。
  return !name.startsWith(".");
}

/** 列工程里的文本文件；超过上限就停下并标记 truncated，由面板提示缩小范围。 */
export function listProjectFiles(projectDir: string, limit = MAX_FILES): ProjectFileList {
  const dir = projectDir.trim();
  if (dir === "") return { files: [], dirs: [], truncated: false, total: 0 };
  const base = resolve(dir);
  const files: ProjectFile[] = [];
  const dirs: string[] = [];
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
        if (depth < MAX_DEPTH) dirs.push(relative(base, full).split(sep).join("/"));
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
  dirs.sort((a, b) => a.localeCompare(b));
  return { files, dirs, truncated, total: files.length };
}

/** 文件操作只允许落在文件栏里看得到的目录：隐藏目录、构建产物与驱动不碰。 */
function visibleRel(rel: string): boolean {
  const parts = rel.split("/").filter((part) => part !== "");
  if (parts.length === 0) return false;
  return parts.every((part) => !part.startsWith(".") && !SKIP_DIRS.has(part) && !SKIP_DIRS.has(part.toLowerCase()));
}

/** 把客户端传来的相对路径收成 a/b/c 的形式；绝对路径与 .. 一律拒绝。 */
function cleanRel(raw: unknown): { ok: true; rel: string } | { ok: false; error: string } {
  const text = String(raw ?? "").replace(/\\/gu, "/").trim();
  if (text === "") return { ok: true, rel: "" };
  if (text.startsWith("/") || /^[A-Za-z]:/u.test(text)) return { ok: false, error: "路径必须是工程内的相对路径：" + text };
  const parts = text.split("/");
  if (parts.some((part) => part === "" || part === "." || part === "..")) return { ok: false, error: "路径不合法：" + text };
  return { ok: true, rel: parts.join("/") };
}

/** 单个文件名/文件夹名校验；拒绝路径分隔符、Windows 非法字符与保留名。 */
function checkEntryName(raw: unknown): { ok: true; name: string } | { ok: false; error: string } {
  const name = String(raw ?? "").trim();
  if (name === "" || name === "." || name === "..") return { ok: false, error: "名称不能为空" };
  if (/[\\/:*?"<>|\u0000-\u001f]/u.test(name)) return { ok: false, error: "名称不能包含 \\ / : * ? \" < > | 或控制字符" };
  if (name.endsWith(".") || name.endsWith(" ")) return { ok: false, error: "名称不能以空格或点结尾" };
  if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?$/iu.test(name)) return { ok: false, error: "名称是 Windows 保留名：" + name };
  return { ok: true, name };
}

function existingPath(projectDir: string, rel: string): { ok: true; abs: string } | { ok: false; error: string } {
  const target = resolveSourceFile(projectDir, rel);
  if (target === null) return { ok: false, error: "路径必须位于工程目录内：" + rel };
  return { ok: true, abs: target };
}

/** 解析右键「在文件资源管理器中显示」的目标：只允许工程根、可见文件与可见目录。 */
export function resolveProjectReveal(projectDir: string, pathRaw: unknown): ProjectRevealResult {
  const base = resolve(projectDir);
  const clean = cleanRel(pathRaw);
  if (!clean.ok) return { ok: false, error: clean.error };
  if (clean.rel === "") {
    try {
      if (!statSync(base).isDirectory()) return { ok: false, error: "工程目录不存在：" + base };
    } catch {
      return { ok: false, error: "工程目录不存在：" + base };
    }
    return { ok: true, reveal: { path: "", abs: base, kind: "root" } };
  }
  if (!visibleRel(clean.rel)) return { ok: false, error: "不能在文件资源管理器中显示这个路径：" + clean.rel };
  const target = existingPath(projectDir, clean.rel);
  if (!target.ok) return { ok: false, error: target.error };
  try {
    const kind = statSync(target.abs).isDirectory() ? "dir" : "file";
    return { ok: true, reveal: { path: clean.rel, abs: target.abs, kind: kind } };
  } catch {
    return { ok: false, error: "文件或文件夹不存在：" + clean.rel };
  }
}

/** 新建文件或文件夹：不覆盖已有项，父目录必须已经存在。 */
export function createProjectEntry(
  projectDir: string,
  parentRaw: unknown,
  nameRaw: unknown,
  kind: "file" | "dir",
): ProjectFileOpResult {
  const parent = cleanRel(parentRaw);
  if (!parent.ok) return { ok: false, error: parent.error };
  if (parent.rel !== "" && !visibleRel(parent.rel)) return { ok: false, error: "这个目录不在文件栏里，不能在这里新建" };
  const checked = checkEntryName(nameRaw);
  if (!checked.ok) return { ok: false, error: checked.error };
  const rel = parent.rel === "" ? checked.name : parent.rel + "/" + checked.name;
  if (!visibleRel(rel)) return { ok: false, error: "不能创建隐藏目录或构建/驱动目录：" + rel };
  const target = existingPath(projectDir, rel);
  if (!target.ok) return { ok: false, error: target.error };
  const parentRel = parent.rel;
  const parentAbs: { ok: true; abs: string } | { ok: false; error: string } =
    parentRel === "" ? { ok: true, abs: resolve(projectDir) } : existingPath(projectDir, parentRel);
  if (!parentAbs.ok) return { ok: false, error: parentAbs.error };
  try {
    if (!statSync(parentAbs.abs).isDirectory()) return { ok: false, error: "父目录不存在：" + parentRel };
  } catch {
    return { ok: false, error: "父目录不存在：" + parentRel };
  }
  if (existsSync(target.abs)) return { ok: false, error: "已存在同名文件或文件夹：" + rel };
  try {
    if (kind === "dir") mkdirSync(target.abs);
    else writeFileSync(target.abs, "", { encoding: "utf8", flag: "wx" });
  } catch (error) {
    return { ok: false, error: "创建失败：" + rel + "（" + String(error instanceof Error ? error.message : error) + "）" };
  }
  return { ok: true, op: { path: rel, kind: kind } };
}

/** 原位置重命名文件或文件夹；保留扩展名由调用方自己决定，改名后不覆盖已有项。 */
export function renameProjectEntry(projectDir: string, pathRaw: unknown, nameRaw: unknown): ProjectFileOpResult {
  const from = cleanRel(pathRaw);
  if (!from.ok) return { ok: false, error: from.error };
  if (from.rel === "" || !visibleRel(from.rel)) return { ok: false, error: "不能重命名这个路径：" + from.rel };
  const checked = checkEntryName(nameRaw);
  if (!checked.ok) return { ok: false, error: checked.error };
  const slash = from.rel.lastIndexOf("/");
  const parent = slash < 0 ? "" : from.rel.slice(0, slash);
  const rel = parent === "" ? checked.name : parent + "/" + checked.name;
  if (!visibleRel(rel)) return { ok: false, error: "不能改名为隐藏名或构建/驱动目录：" + checked.name };
  const source = existingPath(projectDir, from.rel);
  const target = existingPath(projectDir, rel);
  if (!source.ok) return { ok: false, error: source.error };
  if (!target.ok) return { ok: false, error: target.error };
  let kind: "file" | "dir" = "file";
  try {
    kind = statSync(source.abs).isDirectory() ? "dir" : "file";
  } catch {
    return { ok: false, error: "文件或文件夹不存在：" + from.rel };
  }
  if (from.rel === rel) return { ok: true, op: { path: rel, kind: kind, from: from.rel } };
  if (existsSync(target.abs) && source.abs.toLowerCase() !== target.abs.toLowerCase()) {
    return { ok: false, error: "已存在同名文件或文件夹：" + rel };
  }
  try {
    renameSync(source.abs, target.abs);
  } catch (error) {
    return { ok: false, error: "重命名失败：" + from.rel + "（" + String(error instanceof Error ? error.message : error) + "）" };
  }
  return { ok: true, op: { path: rel, kind: kind, from: from.rel } };
}

/** 删除文件/文件夹：移进本机插件回收站（~/.dsh-stm32/trash），不直接永久删除。 */
export function deleteProjectEntry(projectDir: string, pathRaw: unknown): ProjectFileOpResult {
  const from = cleanRel(pathRaw);
  if (!from.ok) return { ok: false, error: from.error };
  if (from.rel === "" || !visibleRel(from.rel)) return { ok: false, error: "不能删除这个路径：" + from.rel };
  const source = existingPath(projectDir, from.rel);
  if (!source.ok) return { ok: false, error: source.error };
  let kind: "file" | "dir" = "file";
  try {
    kind = statSync(source.abs).isDirectory() ? "dir" : "file";
  } catch {
    return { ok: false, error: "文件或文件夹不存在：" + from.rel };
  }
  const trashRoot = join(homedir(), ".dsh-stm32", "trash");
  const base = basename(source.abs);
  let trash = "";
  try {
    mkdirSync(trashRoot, { recursive: true });
    const stamp = String(Date.now()) + "-" + Math.random().toString(36).slice(2, 8) + "-" + base.replace(/[^\w.-]+/gu, "_");
    trash = join(trashRoot, stamp);
    try {
      renameSync(source.abs, trash);
    } catch (error) {
      // 工程在 D:、回收站在 C: 时 rename 跨卷会 EXDEV：复制过去再删原项。
      try {
        if (kind === "dir") cpSync(source.abs, trash, { recursive: true });
        else copyFileSync(source.abs, trash);
        rmSync(source.abs, { recursive: true, force: true });
      } catch (fallback) {
        try {
          if (existsSync(trash)) rmSync(trash, { recursive: true, force: true });
        } catch {
          /* 回滚清理失败不覆盖原始错误。 */
        }
        return {
          ok: false,
          error: "删除失败：" + from.rel + "（" + String(error instanceof Error ? error.message : error) + " / " + String(fallback instanceof Error ? fallback.message : fallback) + "）",
        };
      }
    }
  } catch (error) {
    return { ok: false, error: "删除失败：" + from.rel + "（" + String(error instanceof Error ? error.message : error) + "）" };
  }
  return { ok: true, op: { path: from.rel, kind: kind, trash: trash } };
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
