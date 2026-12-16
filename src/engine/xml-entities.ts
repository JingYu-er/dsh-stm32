/**
 * XML 文本的实体解码（单遍，不二次解码）。
 *
 * 三个调用方共用：SVD XML（data/svd-xml.ts）、DFP pdsc（engine/dfp.ts）、
 * pdftotext -bbox（engine/pdf/tables.ts）。支持五个命名实体与 &#十进制; / &#x十六进制;。
 * 单遍解码保证 `&amp;lt;` 得到 `&lt;` 而不是被解成 `<`。
 */
const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

export function decodeXml(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/gu, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}
