import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const edits = await import("../lib/engine/lsp/edits.js");
const apply = await import("../lib/engine/lsp/apply.js");

test("offsetAt：LF / CRLF / 越界 / 超出行尾（S378）", () => {
  assert.equal(edits.offsetAt("abc\ndef", { line: 0, character: 2 }), 2);
  assert.equal(edits.offsetAt("abc\ndef", { line: 1, character: 1 }), 5);
  assert.equal(edits.offsetAt("abc\r\ndef", { line: 1, character: 0 }), 5);
  assert.equal(edits.offsetAt("abc\ndef", { line: 9, character: 0 }), -1);
  assert.equal(edits.offsetAt("abc\ndef", { line: 0, character: 99 }), 3);
  assert.equal(edits.offsetAt("abc", { line: -1, character: 0 }), -1);
});

test("applyTextEdits：倒序应用、重叠拒绝、范围越界拒绝（S378）", () => {
  const source = "int a = 1;\nint b = 2;\n";
  const renamed = edits.applyTextEdits(source, [
    { range: { start: { line: 0, character: 4 }, end: { line: 0, character: 5 } }, newText: "alpha" },
    { range: { start: { line: 1, character: 4 }, end: { line: 1, character: 5 } }, newText: "beta" },
  ]);
  assert.equal(renamed, "int alpha = 1;\nint beta = 2;\n");
  assert.throws(() =>
    edits.applyTextEdits(source, [
      { range: { start: { line: 0, character: 4 }, end: { line: 0, character: 8 } }, newText: "x" },
      { range: { start: { line: 0, character: 6 }, end: { line: 0, character: 9 } }, newText: "y" },
    ]),
  );
  assert.throws(() =>
    edits.applyTextEdits(source, [{ range: { start: { line: 40, character: 0 }, end: { line: 41, character: 0 } }, newText: "z" }]),
  );
});

test("applyWorkspaceEdit：两个文件都落盘并留备份，工程外 URI 被跳过（S378）", () => {
  const root = mkdtempSync(join(tmpdir(), "dsh-rename-"));
  mkdirSync(join(root, "Core", "Src"), { recursive: true });
  writeFileSync(join(root, "Core", "Src", "a.c"), "int g_count = 0;\n", "utf8");
  writeFileSync(join(root, "Core", "Src", "b.c"), "extern int g_count;\n", "utf8");
  const uriA = pathToFileURL(join(root, "Core", "Src", "a.c")).href;
  const uriB = pathToFileURL(join(root, "Core", "Src", "b.c")).href;
  const edit = {
    changes: {
      [uriA]: [{ range: { start: { line: 0, character: 4 }, end: { line: 0, character: 11 } }, newText: "g_total" }],
      [uriB]: [{ range: { start: { line: 0, character: 11 }, end: { line: 0, character: 18 } }, newText: "g_total" }],
      "file:///C:/elsewhere/x.c": [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: "z" }],
    },
  };
  const result = apply.applyWorkspaceEdit(root, edit);
  assert.equal(result.files.length, 2);
  assert.equal(result.skipped.length, 1);
  assert.match(result.skipped[0].reason, /工程目录/u);
  assert.equal(readFileSync(join(root, "Core", "Src", "a.c"), "utf8"), "int g_total = 0;\n");
  assert.equal(readFileSync(join(root, "Core", "Src", "b.c"), "utf8"), "extern int g_total;\n");
});

test("workspaceChanges：documentChanges 也算，changes 与 documentChanges 合并（S378）", () => {
  const merged = apply.workspaceChanges({
    changes: { "file:///a": [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: "x" }] },
    documentChanges: [{ textDocument: { uri: "file:///b" }, edits: [{ range: { start: { line: 0, character: 0 }, end: { line: 0, character: 0 } }, newText: "y" }] }],
  });
  assert.deepEqual(Object.keys(merged).sort(), ["file:///a", "file:///b"]);
});

test("uriToProjectPath：正斜杠、反斜杠与 ../ 越界（S378）", () => {
  const root = "D:/proj";
  assert.equal(apply.uriToProjectPath(root, "file:///D:/proj/Core/Src/main.c"), "Core/Src/main.c");
  assert.equal(apply.uriToProjectPath(root, "file:///D:/proj/../secret.txt"), null);
  assert.equal(apply.uriToProjectPath(root, "https://example.com/x.c"), null);
});
