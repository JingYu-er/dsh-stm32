/**
 * SVD 外设过滤：同族 SVD 是整族共享的，必须按这颗芯片的 CubeMX IP/引脚事实裁剪。
 *
 * 为什么单独一层：SVD 有两条消费路径——寄存器面板（engine/svd-tree）与
 * stm32_regs_read（data/svd）——两边的数据结构不同，但“哪些外设属于这颗芯片”的判据
 * 只能有一份；否则面板里没有 GPIOD、regs_read 却认得 GPIOD，用户会以为读到了别的芯片。
 */
import type { CubemxMcuFacts } from "../engine/cubemx-db.js";

export interface NamedPeripheral {
  readonly name: string;
}

/** 不依赖时钟/引脚配置也一定存在的内核与系统外设。 */
const SYSTEM_PERIPHERALS = new Set(["PWR", "AFIO", "EXTI", "BKP", "FLASH", "DBG", "NVIC"]);
const GPIO_NAME = /^GPIO([A-Z])$/u;
const GPIO_PIN = /^P([A-Z])\d/u;

export function gpioPortsOf(facts: CubemxMcuFacts): Map<string, number> {
  const ports = new Map<string, number>();
  for (const pinName of facts.pins.keys()) {
    const matched = GPIO_PIN.exec(pinName);
    if (matched === null || matched[1] === undefined) continue;
    const port = matched[1];
    ports.set(port, (ports.get(port) ?? 0) + 1);
  }
  return ports;
}

/**
 * 一个端口至少要有多根普通 GPIO 脚才当成可操作外设。
 *
 * C8T6 的 LQFP48 只有 PC13/14/15 三根 C 口脚、PD0/PD1 两根 D 口脚（OSC_IN/OSC_OUT），
 * SVD 却给了整个 GPIOD；面板把 GPIOD 当完整端口列出来只会误导。3 根是 C8 的 C 口下限，
 * 所以阈值取 3：保留 GPIOC，裁掉只有晶振脚的 GPIOD。100/144 脚封装的 D/E/F/G 有完整 16 根，照常保留。
 */
const GPIO_MIN_PINS = 3;

export function svdPeripheralAvailable(
  name: string,
  facts: CubemxMcuFacts,
  gpioPorts: ReadonlyMap<string, number> = gpioPortsOf(facts),
): boolean {
  const upper = name.toUpperCase();
  if (SYSTEM_PERIPHERALS.has(upper)) return true;
  const gpio = GPIO_NAME.exec(upper);
  if (gpio !== null) {
    if (gpioPorts.size === 0) return true;
    return gpio[1] !== undefined && (gpioPorts.get(gpio[1]) ?? 0) >= GPIO_MIN_PINS;
  }
  if (facts.ips.has(upper)) return true;
  // F1 的 C8/R8 等型号在 db 里只有通用 DMA，SVD 侧叫 DMA1；DMA2 不应因此放行。
  if (upper === "DMA1" && facts.ips.has("DMA")) return true;
  return false;
}

/** 按 DB 事实裁剪外设清单，保留 SVD 原顺序。 */
export function filterSvdPeripherals<T extends NamedPeripheral>(
  peripherals: readonly T[],
  facts: CubemxMcuFacts,
): { peripherals: T[]; hidden: string[] } {
  const gpioPorts = gpioPortsOf(facts);
  const kept: T[] = [];
  const hidden: string[] = [];
  for (const peripheral of peripherals) {
    if (svdPeripheralAvailable(peripheral.name, facts, gpioPorts)) kept.push(peripheral);
    else hidden.push(peripheral.name);
  }
  return { peripherals: kept, hidden };
}
