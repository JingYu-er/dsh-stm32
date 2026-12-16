import { test } from "node:test";
import assert from "node:assert/strict";

import { apply } from "../lib/index.js";
import { registerWave } from "../lib/tools/wave.js";

/** 收集工具定义的假宿主上下文（只覆盖 registerWave / apply 注册链路用到的字段）。 */
function collectRegistrations() {
  const definitions = [];
  const ctx = {
    tools: {
      register(definition) {
        definitions.push(definition);
        return () => {};
      },
    },
    subprocess: {},
    jobs: {},
    get: () => undefined,
    inject: () => {},
  };
  return { ctx, definitions };
}

test("stm32_wave / stm32_wave_action 注册：只读查询 + 写操作两个宿主工具", () => {
  const { ctx, definitions } = collectRegistrations();
  registerWave(ctx);
  assert.deepEqual(
    definitions.map((item) => item.name),
    ["stm32_wave", "stm32_wave_action"],
  );
  const wave = definitions[0];
  const action = definitions[1];
  assert.deepEqual(wave.parameters.required, []);
  assert.equal(wave.parameters.additionalProperties, false);
  for (const key of ["from", "to", "channels", "maxPoints", "render", "stats"]) {
    assert.ok(wave.parameters.properties[key] !== undefined, "stm32_wave 缺参数 " + key);
  }
  assert.equal(action.parameters.additionalProperties, false);
  assert.deepEqual(action.parameters.required, ["action"]);
  for (const name of ["openPort", "closePort", "send", "setProtocol", "setCapacity", "clear"]) {
    assert.ok(action.parameters.properties.action.enum.includes(name), "stm32_wave_action 缺动作 " + name);
  }
  assert.equal(typeof wave.execute, "function");
  assert.equal(typeof action.execute, "function");
  assert.equal(wave.isConcurrencySafe(), true, "只读波形查询可并发");
  assert.equal(action.isConcurrencySafe(), false, "写操作不并发");
});

test("插件 apply 会把两个波形工具接进宿主注册表（38 → 40）", () => {
  const { ctx, definitions } = collectRegistrations();
  apply(ctx);
  const names = definitions.map((item) => item.name);
  assert.ok(names.includes("stm32_wave"), "stm32_wave 必须真的注册，不能只 import");
  assert.ok(names.includes("stm32_wave_action"), "stm32_wave_action 必须真的注册");
  assert.equal(new Set(names).size, names.length, "工具名不能重复");
  assert.ok(names.length >= 40, "既有 38 个工具 + 2 个波形工具，实际 " + names.length);
});
