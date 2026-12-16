/**
 * STM32 引脚名归一（data 层共享）：CubeMX db 的 `PA0-WKUP` 与 .ioc 的 `PC13-TAMPER-RTC`
 * 等带功能后缀的写法都取 `-` / `/` 前的 GPIO 名；合法返回 `PA0` 这样的规范形式，否则空串。
 */
export function normalizePinName(raw: string): string {
  const head = (raw.split(/[-/]/u)[0] ?? "").trim().toUpperCase();
  return /^P[A-K]\d{1,2}$/u.test(head) ? head : "";
}
