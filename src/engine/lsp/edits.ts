/**
 * LSP 文本编辑在「整篇文本」上的应用。位置按行/列（UTF-16 码元）算，和 clangd 的约定一致。
 * 单文件内多条编辑必须倒序应用，否则前一次替换会让后面的行列偏移。
 */
export interface LspPosition {
  line: number;
  character: number;
}
export interface LspRange {
  start: LspPosition;
  end: LspPosition;
}
export interface LspTextEdit {
  range: LspRange;
  newText: string;
}

/** 行列 → 字符偏移；行号越界返回 -1，列超出行尾按行尾算（编辑器里常见）。 */
export function offsetAt(text: string, position: LspPosition): number {
  if (
    typeof position !== "object" ||
    position === null ||
    !Number.isInteger(position.line) ||
    !Number.isInteger(position.character) ||
    position.line < 0 ||
    position.character < 0
  ) {
    return -1;
  }
  let line = 0;
  let index = 0;
  while (line < position.line) {
    const next = text.indexOf("\n", index);
    if (next < 0) return -1;
    index = next + 1;
    line += 1;
  }
  const end = text.indexOf("\n", index);
  const lineEnd = end < 0 ? text.length : end;
  return Math.min(index + position.character, lineEnd);
}

/** 应用一组编辑；任何一条范围非法就整组拒绝（抛错），不做部分写入。 */
export function applyTextEdits(text: string, edits: LspTextEdit[]): string {
  const prepared: Array<{ from: number; to: number; newText: string }> = [];
  for (const edit of edits) {
    const from = offsetAt(text, edit.range.start);
    const to = offsetAt(text, edit.range.end);
    if (from < 0 || to < 0 || to < from) {
      throw new Error("编辑范围越界：" + JSON.stringify(edit.range));
    }
    prepared.push({ from: from, to: to, newText: typeof edit.newText === "string" ? edit.newText : "" });
  }
  prepared.sort((left, right) => right.from - left.from || right.to - left.to);
  let output = text;
  let lastFrom = text.length + 1;
  for (const item of prepared) {
    if (item.to > lastFrom) throw new Error("编辑范围重叠");
    output = output.slice(0, item.from) + item.newText + output.slice(item.to);
    lastFrom = item.from;
  }
  return output;
}
