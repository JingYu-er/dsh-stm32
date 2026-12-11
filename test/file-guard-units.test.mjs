import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readExternalFile, readProjectFile, writeProjectFile, textSha256 } from "../lib/engine/file-tree.js";

function sandbox() {
  const dir = mkdtempSync(join(tmpdir(), "dsh-stm32-guard-"));
  writeFileSync(join(dir, "demo.ioc"), "#ioc\nMcu.Name=STM32F103C8\n", "utf8");
  return dir;
}

test("读文件回传指纹，写文件带指纹能挡住覆盖（S279）", () => {
  const dir = sandbox();
  try {
    const read = readProjectFile(dir, "demo.ioc");
    assert.equal(read.ok, true);
    assert.equal(read.file.sha256, textSha256("#ioc\nMcu.Name=STM32F103C8\n"), "指纹就是正文的 sha256");

    /* 打开之后磁盘被别的进程改了：拿旧指纹去写必须拒绝，且盘上内容不变。 */
    writeFileSync(join(dir, "demo.ioc"), "#ioc\nMcu.Name=别的芯片\n", "utf8");
    const blocked = writeProjectFile(dir, "demo.ioc", "改坏的内容", read.file.sha256);
    assert.equal(blocked.ok, false);
    assert.match(blocked.error, /文件在打开之后被改过/u);
    assert.equal(readFileSync(join(dir, "demo.ioc"), "utf8"), "#ioc\nMcu.Name=别的芯片\n", "拒绝时一个字节都不写");

    const fresh = readProjectFile(dir, "demo.ioc");
    const saved = writeProjectFile(dir, "demo.ioc", "#ioc\nMcu.Name=新的\n", fresh.file.sha256);
    assert.equal(saved.ok, true);
    assert.equal(saved.write.sha256, textSha256("#ioc\nMcu.Name=新的\n"), "写完回传新指纹，下回继续比对");
    assert.equal(readFileSync(join(dir, "demo.ioc"), "utf8"), "#ioc\nMcu.Name=新的\n");

    /* 不带指纹的调用维持老行为（脚本、测试、迁移路径都在用）。 */
    const legacy = writeProjectFile(dir, "demo.ioc", "#ioc\nMcu.Name=脚本写的\n");
    assert.equal(legacy.ok, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});


test("工程外绝对路径只读打开；相对路径与二进制仍然拒绝（S403）", () => {
  const dir = sandbox();
  const outside = mkdtempSync(join(tmpdir(), "dsh-stm32-outside-"));
  try {
    const system = join(outside, "ieee754-sf.S");
    writeFileSync(system, "/* libgcc */\n  .syntax unified\n", "utf8");
    const read = readExternalFile(system);
    assert.equal(read.ok, true);
    assert.equal(read.file.path, system);
    assert.equal(read.file.lines[1].text, "  .syntax unified");
    assert.equal(readExternalFile("Core/Src/main.c").ok, false, "外部读只认绝对路径");
    writeFileSync(join(outside, "bin.S"), "a\u0000b", "utf8");
    assert.equal(readExternalFile(join(outside, "bin.S")).ok, false, "二进制不打开");
    assert.equal(writeProjectFile(dir, system, "x").ok, false, "写接口不接受工程外路径");
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(outside, { recursive: true, force: true });
  }
});
