/**
 * 十六进制地址规范化（gdb 打印值 / openocd mdw 回包 / 用户输入统一走这一份）。
 *
 * "0x4001100c" / "4001100C" → "0x4001100c"（8 位小写 0x 形式）；解析不了返回 null。
 */
export function normalizeHexAddress(text: string): string | null {
  const body = text.trim().replace(/^0x/iu, "");
  if (!/^[0-9a-f]{1,8}$/iu.test(body)) return null;
  return "0x" + body.toLowerCase().padStart(8, "0");
}
