import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { filterSvdPeripherals, readSvdTree, readIocMcuName, lineOfChip, readIocChip } from "../lib/engine/svd-tree.js";
import { loadSvdForChip } from "../lib/data/svd.js";

const projectDir = "D:/JingYu/Desktop/c8t6_vscode_test/demo/program";
const noDfpEnv = { ...process.env, DSH_STM32_DFP: join(projectDir, "definitely-not-installed") };

test("SVD 树：从 .ioc 型号找到器件行，并裁出外设/寄存器/位域", () => {
  assert.equal(lineOfChip("STM32F103C8T6"), "103");
  assert.equal(lineOfChip("STM32G431CBT6"), "431");
  assert.equal(lineOfChip("nonsense"), "");
  const chip = readIocChip(projectDir);
  assert.equal(chip, "STM32F103C8T6");
  const tree = readSvdTree(projectDir, { env: noDfpEnv });
  assert.equal(tree.ok, true);
  assert.equal(tree.line, "103");
  assert.equal(readIocMcuName(projectDir), "STM32F103C(8-B)Tx");
  if (tree.filterSource === "db") {
    // 有 CubeMX DB 时必须按这颗型号裁剪：C8T6 没有 GPIOD，但 GPIOC 仍要保留（PC13/14/15）。
    assert.ok(tree.peripherals.length < 40, "整族 SVD 不应原样返回");
    assert.ok(tree.peripherals.some((item) => item.name === "GPIOB"));
    assert.ok(tree.peripherals.some((item) => item.name === "GPIOC"));
    assert.ok(!tree.peripherals.some((item) => item.name === "GPIOD"));
    assert.ok(tree.hidden.includes("GPIOD"));
  } else {
    assert.ok(tree.peripherals.length >= 40, "没有 db 时回退整族 SVD");
  }
  const gpio = tree.peripherals.find((item) => item.name === "GPIOA");
  assert.ok(gpio !== undefined);
  const odr = gpio.registers.find((item) => item.name === "ODR");
  assert.ok(odr !== undefined);
  assert.equal(odr.address, 0x4001080c);
  assert.ok(odr.fields.length > 0);
});

test("SVD 树：纯过滤器只保留芯片真实端口与 IP", () => {
  const facts = {
    pins: new Map([
      ["PA0", { name: "PA0", position: 1, signals: new Map() }],
      ["PA1", { name: "PA1", position: 2, signals: new Map() }],
      ["PA2", { name: "PA2", position: 3, signals: new Map() }],
      ["PB0", { name: "PB0", position: 4, signals: new Map() }],
      ["PB1", { name: "PB1", position: 5, signals: new Map() }],
      ["PB2", { name: "PB2", position: 6, signals: new Map() }],
      ["PC13", { name: "PC13", position: 7, signals: new Map() }],
      ["PC14", { name: "PC14", position: 8, signals: new Map() }],
      ["PC15", { name: "PC15", position: 9, signals: new Map() }],
      ["PD0-OSC_IN", { name: "PD0-OSC_IN", position: 10, signals: new Map() }],
      ["PD1-OSC_OUT", { name: "PD1-OSC_OUT", position: 11, signals: new Map() }],
    ]),
    ips: new Map([
      ["GPIO", { instanceName: "GPIO" }],
      ["DMA", { instanceName: "DMA" }],
      ["USART1", { instanceName: "USART1" }],
    ]),
  };
  const list = ["GPIOA", "GPIOB", "GPIOC", "GPIOD", "DMA1", "DMA2", "USART1", "TIM5", "NVIC"].map((name) => ({ name, baseAddress: 0, registers: [] }));
  const filtered = filterSvdPeripherals(list, facts);
  assert.deepEqual(filtered.peripherals.map((item) => item.name), ["GPIOA", "GPIOB", "GPIOC", "DMA1", "USART1", "NVIC"]);
  assert.deepEqual(filtered.hidden, ["GPIOD", "DMA2", "TIM5"]);
});

test("SVD 树：按外设过滤只回一个，未知型号给原因", () => {
  const one = readSvdTree(projectDir, { peripheral: "USART1", env: noDfpEnv });
  assert.equal(one.peripherals.length, 1);
  const unknown = readSvdTree(projectDir.replace("program", "no-such-dir"), { env: noDfpEnv });
  assert.equal(unknown.ok, false);
  assert.ok(unknown.message.length > 0);
});

test("SVD 树：已缓存 DFP 优先，derivedFrom 与 dim 寄存器都能展开", () => {
  const root = mkdtempSync(join(tmpdir(), "dsh-dfp-svd-"));
  try {
    const dir = join(root, "Keil.STM32F1xx_DFP", "9.9.9");
    mkdirSync(join(dir, "SVD"), { recursive: true });
    writeFileSync(join(dir, "pack.zip"), Buffer.from([0]), "binary");
    writeFileSync(join(dir, "manifest.json"), JSON.stringify({
      schema: 1,
      pack: "Keil.STM32F1xx_DFP",
      version: "9.9.9",
      sourceUrl: "fake",
      packBytes: 1,
      packSha256: "fake",
      pdsc: "pack.pdsc",
      fetchedAt: "2026-01-01T00:00:00.000Z",
      svds: ["SVD/test.svd"],
      algorithms: [],
      dbgconfs: [],
    }), "utf8");
    writeFileSync(join(dir, "pack.pdsc"), '<package><devices><family Dfamily="STM32F1"><device Dname="STM32F103C8"><debug svd="SVD/test.svd"/></device></family></devices></package>', "utf8");
    writeFileSync(join(dir, "SVD", "test.svd"), `<device><name>STM32F103xx</name><peripherals>
  <peripheral><name>GPIOA</name><baseAddress>0x40010800</baseAddress><registers>
    <register><name>ODR</name><addressOffset>0x0C</addressOffset><size>32</size><fields><field><name>ODR5</name><bitOffset>5</bitOffset><bitWidth>1</bitWidth></field></fields></register>
    <register><name>CCR%s</name><addressOffset>0x40</addressOffset><dim>2</dim><dimIncrement>4</dimIncrement><dimIndex>1-2</dimIndex><size>32</size></register>
  </registers></peripheral>
  <peripheral derivedFrom="GPIOA"><name>GPIOB</name><baseAddress>0x40010C00</baseAddress></peripheral>
  <peripheral derivedFrom="GPIOA"><name>GPIOD</name><baseAddress>0x40011400</baseAddress></peripheral>
</peripherals></device>`, "utf8");
    const env = { ...process.env, DSH_STM32_DFP: root, DSH_STM32_ASSETS: join(root, "no-assets") };
    const loaded = loadSvdForChip("STM32F103C8T6", env);
    assert.equal(loaded.source, "dfp");
    assert.equal(loaded.device?.device, "STM32F103xx");
    const gpioB = loaded.device?.byName.get("GPIOB");
    assert.ok(gpioB !== undefined, "GPIOB 必须继承 GPIOA 的寄存器");
    assert.equal(gpioB.registers.find((item) => item.name === "ODR")?.addressOffset, 0x0c);
    assert.deepEqual(loaded.device?.byName.get("GPIOA")?.registers.filter((item) => item.name.startsWith("CCR")).map((item) => item.name), ["CCR1", "CCR2"]);

    const tree = readSvdTree(projectDir, { env });
    assert.equal(tree.source, "dfp");
    const treeB = tree.peripherals.find((item) => item.name === "GPIOB");
    assert.equal(treeB?.registers.find((item) => item.name === "ODR")?.address, 0x40010c0c);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
