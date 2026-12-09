import { test } from "node:test";
import assert from "node:assert/strict";
import { readSvdTree, lineOfChip, readIocChip } from "../lib/engine/svd-tree.js";

const projectDir = "D:/JingYu/Desktop/c8t6_vscode_test/demo/program";

test("SVD 树：从 .ioc 型号找到器件行，并裁出外设/寄存器/位域", () => {
  assert.equal(lineOfChip("STM32F103C8T6"), "103");
  assert.equal(lineOfChip("STM32G431CBT6"), "431");
  assert.equal(lineOfChip("nonsense"), "");
  const chip = readIocChip(projectDir);
  assert.equal(chip, "STM32F103C8T6");
  const tree = readSvdTree(projectDir);
  assert.equal(tree.ok, true);
  assert.equal(tree.line, "103");
  assert.ok(tree.peripherals.length >= 40, "F103 的外设数量");
  const gpio = tree.peripherals.find((item) => item.name === "GPIOA");
  assert.ok(gpio !== undefined);
  const odr = gpio.registers.find((item) => item.name === "ODR");
  assert.ok(odr !== undefined);
  assert.equal(odr.address, 0x4001080c);
  assert.ok(odr.fields.length > 0);
});

test("SVD 树：按外设过滤只回一个，未知型号给原因", () => {
  const one = readSvdTree(projectDir, { peripheral: "USART1" });
  assert.equal(one.peripherals.length, 1);
  const unknown = readSvdTree(projectDir.replace("program", "no-such-dir"));
  assert.equal(unknown.ok, false);
  assert.ok(unknown.message.length > 0);
});
