/**
 * 工程文件清单与只读文本：三栏界面的左侧文件树与中间代码区。
 *
 * 只读，且只认工程目录内的路径；目录按白名单剪枝，避免把 HAL 源码与构建产物铺满整棵树。
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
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
}

export type ProjectFileRead =
  | { ok: true; file: ProjectFileText }
  | { ok: false; error: string };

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
export function readProjectFile(projectDir: string, file: string, maxLines = MAX_LINES): ProjectFileRead {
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
  const all = text.split(/\r?\n/u);
  const keep = all.slice(0, Math.max(1, maxLines));
  return {
    ok: true,
    file: {
      path: file,
      lines: keep.map((line, index) => ({ line: index + 1, text: line })),
      totalLines: all.length,
      truncated: all.length > keep.length,
    },
  };
}
