import { join, relative, resolve, sep } from "node:path";
import { readFileSync } from "node:fs";
import { writeProjectFile } from "../file-tree.js";
import { applyTextEdits, type LspTextEdit } from "./edits.js";

export interface WorkspaceEditLike {
  changes?: Record<string, LspTextEdit[]>;
  documentChanges?: Array<{ textDocument?: { uri?: string }; edits?: LspTextEdit[] }>;
}

export interface RenameFileResult {
  path: string;
  edits: number;
  bytes: number;
}
export interface RenameApplyResult {
  ok: boolean;
  files: RenameFileResult[];
  skipped: Array<{ path: string; reason: string }>;
  error?: string;
}

/** file:///D:/x/y → 工程内相对路径；不在工程内返回 null。 */
export function uriToProjectPath(projectDir: string, uri: string): string | null {
  if (typeof uri !== "string" || !uri.startsWith("file://")) return null;
  let decoded = uri;
  try {
    decoded = decodeURIComponent(uri);
  } catch {
    return null;
  }
  const path = decoded.replace(/^file:\/\/\/?/u, "").replace(/\//gu, sep);
  const absolute = resolve(path);
  const root = resolve(projectDir);
  const rel = relative(root, absolute);
  if (rel === "" || rel.startsWith("..") || rel.includes(".." + sep)) return null;
  return rel.split(sep).join("/");
}

/** 收集 WorkspaceEdit 里的「文件 → 编辑列表」。 */
export function workspaceChanges(edit: WorkspaceEditLike): Record<string, LspTextEdit[]> {
  const out: Record<string, LspTextEdit[]> = {};
  const changes = edit && typeof edit === "object" ? edit.changes : null;
  if (changes && typeof changes === "object") {
    for (const [uri, edits] of Object.entries(changes)) {
      if (Array.isArray(edits) && edits.length > 0) out[uri] = edits;
    }
  }
  const documents = edit && typeof edit === "object" ? edit.documentChanges : null;
  if (Array.isArray(documents)) {
    for (const item of documents) {
      const uri = item && item.textDocument ? item.textDocument.uri : undefined;
      const edits = item ? item.edits : undefined;
      if (typeof uri === "string" && Array.isArray(edits) && edits.length > 0) out[uri] = edits;
    }
  }
  return out;
}

/** 把 WorkspaceEdit 写进磁盘：每个文件独立校验、独立备份，冲突的文件跳过并报原因。 */
export function applyWorkspaceEdit(projectDir: string, edit: WorkspaceEditLike): RenameApplyResult {
  const changes = workspaceChanges(edit);
  const files: RenameFileResult[] = [];
  const skipped: Array<{ path: string; reason: string }> = [];
  if (Object.keys(changes).length === 0) {
    return { ok: false, files, skipped, error: "clangd 没有返回可应用的编辑" };
  }
  for (const [uri, edits] of Object.entries(changes)) {
    const file = uriToProjectPath(projectDir, uri);
    if (file === null) {
      skipped.push({ path: uri, reason: "不在工程目录内" });
      continue;
    }
    let text = "";
    try {
      text = readFileSync(join(resolve(projectDir), file), "utf8");
    } catch {
      skipped.push({ path: file, reason: "读不到文件" });
      continue;
    }
    let next = "";
    try {
      next = applyTextEdits(text, edits);
    } catch (error) {
      skipped.push({ path: file, reason: String(error instanceof Error ? error.message : error) });
      continue;
    }
    const written = writeProjectFile(projectDir, file, next);
    if (!written.ok) {
      skipped.push({ path: file, reason: written.error ?? "写入被拒绝" });
      continue;
    }
    files.push({ path: file, edits: edits.length, bytes: Buffer.byteLength(next, "utf8") });
  }
  return { ok: skipped.length === 0, files, skipped };
}
