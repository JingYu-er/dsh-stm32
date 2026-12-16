import assert from "node:assert/strict";
import { test } from "node:test";

import { isCoveredByCompileDb, parseCompileCoverage } from "../lib/engine/lsp-coverage.js";

test("S422：编译数据库覆盖检查区分工程源文件/包含目录与嵌套旧工程文件", () => {
  const text = JSON.stringify([
    {
      directory: "C:/proj",
      file: "Core/Src/main.c",
      command:
        'arm-none-eabi-gcc -IC:/proj/Core/Inc -isystem "C:/proj/Drivers/Inc" -I"C:/Program Files/shared inc" -c Core/Src/main.c',
    },
  ]);
  const coverage = parseCompileCoverage(text);
  assert.notEqual(coverage, null);
  if (coverage === null) return;
  assert.equal(isCoveredByCompileDb(coverage, "C:/proj/Core/Src/main.c"), true, "数据库里的源文件");
  assert.equal(isCoveredByCompileDb(coverage, "C:/proj/Core/Inc/main.h"), true, "工程包含目录下的头文件");
  assert.equal(isCoveredByCompileDb(coverage, "C:/proj/Drivers/Inc/stm32c0xx.h"), true, "isystem 包含目录");
  assert.equal(isCoveredByCompileDb(coverage, "C:/Program Files/shared inc/x.h"), true, "带空格的包含目录");
  assert.equal(
    isCoveredByCompileDb(coverage, "C:/proj/采集板/Hardware/ADC_8/Core/Src/main.c"),
    false,
    "嵌套旧工程不在当前编译数据库里",
  );
  assert.equal(isCoveredByCompileDb(coverage, "C:/proj/Core/Src/main.c.bak"), false, "不在目录边界内的文件不算");
});

test("S422：compile_commands 损坏或非数组时返回 null，调用方不做过滤", () => {
  assert.equal(parseCompileCoverage("not json"), null);
  assert.equal(parseCompileCoverage("{}"), null);
});
