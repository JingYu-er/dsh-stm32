/**
 * CMSIS SVD XML → 中性结构。
 *
 * 为什么不用 XML 库：插件不在运行时引入第三方解析器（供应链与包体都敏感），
 * SVD 的结构又足够规整；这里只实现消费方真正需要的子集：
 *   - peripheral / baseAddress / registers / register / addressOffset / size / access / fields；
 *   - 常见的 derivedFrom 继承（GPIOB/GPIOC… 只写名字和基址）；
 *   - register 的 dim / dimIncrement / dimIndex 数组（DMA、TIM 常见）。
 *
 * 解析失败不抛：返回空外设列表，由调用方决定回退到内置 JSON SVD。
 * 注意：SVD 文本可能带注释与命名空间前缀，这里按标签名匹配，不依赖前缀。
 */

export interface XmlSvdField {
  readonly name: string;
  readonly bitOffset: number;
  readonly bitWidth: number;
  readonly description: string;
}

export interface XmlSvdRegister {
  readonly name: string;
  readonly addressOffset: number;
  readonly size: number;
  readonly access: string;
  readonly fields: readonly XmlSvdField[];
}

export interface XmlSvdPeripheral {
  readonly name: string;
  readonly baseAddress: number;
  readonly registers: readonly XmlSvdRegister[];
}

export interface XmlSvdInterrupt {
  readonly name: string;
  readonly value: number;
}

export interface XmlSvdDocument {
  readonly device: string;
  readonly peripherals: readonly XmlSvdPeripheral[];
  readonly interrupts: readonly XmlSvdInterrupt[];
}

interface RawRegister extends XmlSvdRegister {
  readonly derivedFrom: string;
}

interface RawPeripheral {
  readonly name: string;
  readonly baseAddress: number | null;
  readonly derivedFrom: string;
  readonly registers: readonly RawRegister[];
}

interface XmlBlock {
  readonly attrs: string;
  readonly body: string;
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

function decodeXml(text: string): string {
  return text.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/gu, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const code = Number.parseInt(body.slice(2), 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    if (body.startsWith("#")) {
      const code = Number.parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole;
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole;
  });
}

function textOfTag(body: string, tag: string): string {
  const matched = new RegExp("<" + tag + "\\b[^>]*>([\\s\\S]*?)</" + tag + ">", "u").exec(body);
  if (matched === null) return "";
  return decodeXml((matched[1] ?? "").replace(/<[^>]*>/gu, " ")).replace(/\s+/gu, " ").trim();
}

function blocksOf(xml: string, tag: string): XmlBlock[] {
  const out: XmlBlock[] = [];
  const re = new RegExp("<" + tag + "\\b([^>]*)>([\\s\\S]*?)</" + tag + ">", "gu");
  for (const matched of xml.matchAll(re)) out.push({ attrs: matched[1] ?? "", body: matched[2] ?? "" });
  return out;
}

function firstBlock(xml: string, tag: string): XmlBlock | null {
  return blocksOf(xml, tag)[0] ?? null;
}

function attrValue(attrs: string, name: string): string {
  const matched = new RegExp(name + "\\s*=\\s*[\"']([^\"']*)[\"']", "iu").exec(attrs);
  return matched === null ? "" : decodeXml(matched[1] ?? "").trim();
}

/** SVD 数字：十六进制（0x…）与十进制都接受；空串返回 null，不把 0 当成“缺省”。 */
export function parseSvdXmlNumber(text: string): number | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  if (/^0[xX][0-9a-fA-F]+$/u.test(trimmed)) return Number.parseInt(trimmed.slice(2), 16);
  if (/^[0-9]+$/u.test(trimmed)) return Number.parseInt(trimmed, 10);
  return null;
}

function validFields(body: string): XmlSvdField[] {
  const fields: XmlSvdField[] = [];
  for (const fieldBlock of blocksOf(body, "field")) {
    const fieldBody = fieldBlock.body;
    const name = textOfTag(fieldBody, "name");
    if (name === "") continue;
    const bitOffset = parseSvdXmlNumber(textOfTag(fieldBody, "bitOffset"));
    const bitWidth = parseSvdXmlNumber(textOfTag(fieldBody, "bitWidth"));
    if (bitOffset === null || bitWidth === null) continue;
    if (bitOffset < 0 || bitWidth < 1 || bitOffset + bitWidth > 32) continue;
    fields.push({
      name,
      bitOffset,
      bitWidth,
      description: textOfTag(fieldBody, "description"),
    });
  }
  return fields;
}

function parseDimIndex(text: string, dim: number): string[] {
  const trimmed = text.trim();
  if (dim <= 1) return ["0"];
  if (trimmed !== "") {
    const numericRange = /^(\d+)\s*-\s*(\d+)$/u.exec(trimmed);
    if (numericRange !== null) {
      const start = Number(numericRange[1]);
      const end = Number(numericRange[2]);
      const count = Math.min(Math.max(end - start + 1, 0), dim);
      return Array.from({ length: count }, (_, index) => String(start + index));
    }
    const alphaRange = /^([A-Za-z])\s*-\s*([A-Za-z])$/u.exec(trimmed);
    if (alphaRange !== null) {
      const start = (alphaRange[1] ?? "A").toUpperCase().charCodeAt(0);
      const end = (alphaRange[2] ?? "A").toUpperCase().charCodeAt(0);
      const count = Math.min(Math.max(end - start + 1, 0), dim);
      return Array.from({ length: count }, (_, index) => String.fromCharCode(start + index));
    }
    const parts = trimmed.split(",").map((part) => part.trim()).filter((part) => part !== "");
    if (parts.length > 0) return parts.slice(0, dim);
  }
  return Array.from({ length: dim }, (_, index) => String(index));
}

function expandRegisterName(name: string, index: string): string {
  if (name.includes("%s")) return name.replace(/%s/gu, index);
  return name + index;
}

function registersOf(body: string): RawRegister[] {
  const registers: RawRegister[] = [];
  for (const registerBlock of blocksOf(body, "register")) {
    const registerBody = registerBlock.body;
    const name = textOfTag(registerBody, "name");
    if (name === "") continue;
    const addressOffset = parseSvdXmlNumber(textOfTag(registerBody, "addressOffset"));
    if (addressOffset === null || addressOffset < 0) continue;
    const size = parseSvdXmlNumber(textOfTag(registerBody, "size")) ?? 32;
    if (size < 1 || size > 64) continue;
    const dim = parseSvdXmlNumber(textOfTag(registerBody, "dim"));
    const increment = parseSvdXmlNumber(textOfTag(registerBody, "dimIncrement")) ?? 0;
    const dimIndex = dim !== null && dim > 1 ? parseDimIndex(textOfTag(registerBody, "dimIndex"), dim) : ["0"];
    const derivedFrom = attrValue(registerBlock.attrs, "derivedFrom");
    const fields = validFields(registerBody);
    const access = textOfTag(registerBody, "access") || "read-write";
    const count = dim !== null && dim > 1 ? Math.min(dim, dimIndex.length) : 1;
    for (let index = 0; index < count; index += 1) {
      registers.push({
        name: count > 1 ? expandRegisterName(name, dimIndex[index] ?? String(index)) : name,
        addressOffset: addressOffset + increment * index,
        size,
        access,
        fields,
        derivedFrom,
      });
    }
  }
  return registers;
}

function rawPeripheral(block: XmlBlock): RawPeripheral | null {
  const name = textOfTag(block.body, "name");
  if (name === "") return null;
  const baseAddress = parseSvdXmlNumber(textOfTag(block.body, "baseAddress"));
  const registersBlock = firstBlock(block.body, "registers");
  return {
    name,
    baseAddress,
    derivedFrom: attrValue(block.attrs, "derivedFrom"),
    registers: registersBlock === null ? [] : registersOf(registersBlock.body),
  };
}

function resolveRegisters(own: readonly RawRegister[], parent: readonly XmlSvdRegister[]): XmlSvdRegister[] {
  const byName = new Map(parent.map((register) => [register.name, register]));
  const merged: RawRegister[] = [];
  for (const register of own) {
    if (register.derivedFrom !== "" && register.fields.length === 0) {
      const base = byName.get(register.derivedFrom);
      if (base !== undefined) {
        const clone = { ...base, name: register.name, addressOffset: register.addressOffset, derivedFrom: "", fields: base.fields };
        merged.push(clone);
        byName.set(clone.name, clone);
        continue;
      }
    }
    merged.push(register);
    byName.set(register.name, register);
  }
  // 没有自有寄存器（GPIOB derivedFrom=GPIOA）时才整段继承；有自有寄存器则按名字覆盖。
  if (merged.length === 0) return parent.map((register) => ({ ...register, derivedFrom: "" }));
  return merged.map((register) => ({
    name: register.name,
    addressOffset: register.addressOffset,
    size: register.size,
    access: register.access,
    fields: register.fields,
  }));
}

/**
 * 解析一份 SVD。解析不了的外设/寄存器直接跳过（不是整份失败）：
 * 调用方拿到的是一份“能显示的部分”，不会因为某个厂商私有字段把整棵寄存器树打空。
 */
export function parseSvdXml(xml: string): XmlSvdDocument {
  const rawPeripherals: RawPeripheral[] = [];
  for (const block of blocksOf(xml, "peripheral")) {
    const peripheral = rawPeripheral(block);
    if (peripheral !== null) rawPeripherals.push(peripheral);
  }
  const byName = new Map(rawPeripherals.map((peripheral) => [peripheral.name, peripheral]));
  const resolved = new Map<string, XmlSvdPeripheral>();
  const resolving = new Set<string>();

  const resolvePeripheral = (raw: RawPeripheral): XmlSvdPeripheral => {
    const cached = resolved.get(raw.name);
    if (cached !== undefined) return cached;
    if (resolving.has(raw.name)) return { name: raw.name, baseAddress: raw.baseAddress ?? 0, registers: [] };
    resolving.add(raw.name);
    const parent = raw.derivedFrom !== "" ? byName.get(raw.derivedFrom) : undefined;
    const inherited = parent === undefined ? null : resolvePeripheral(parent);
    const registers = resolveRegisters(raw.registers, inherited?.registers ?? []);
    const peripheral: XmlSvdPeripheral = {
      name: raw.name,
      baseAddress: raw.baseAddress ?? inherited?.baseAddress ?? 0,
      registers,
    };
    resolving.delete(raw.name);
    resolved.set(raw.name, peripheral);
    return peripheral;
  };

  const peripherals: XmlSvdPeripheral[] = [];
  for (const raw of rawPeripherals) {
    const peripheral = resolvePeripheral(raw);
    if (peripheral.registers.length > 0) peripherals.push(peripheral);
  }

  const interrupts: XmlSvdInterrupt[] = [];
  const seenInterrupts = new Set<string>();
  for (const block of blocksOf(xml, "interrupt")) {
    const name = textOfTag(block.body, "name");
    const value = parseSvdXmlNumber(textOfTag(block.body, "value"));
    if (name === "" || value === null || seenInterrupts.has(name)) continue;
    seenInterrupts.add(name);
    interrupts.push({ name, value });
  }

  return {
    device: textOfTag(xml, "name"),
    peripherals,
    interrupts,
  };
}
