// ESP32 provider 的离线事实解析、只读工程识别、缓存与工具契约。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createBuiltinProviderRegistry, detectEsp32Project, detectStm32Project, ESP32_PROVIDER_ID } from "../lib/providers/index.js";
import { findEspIdf, isEspIdfRoot, mergedEnvironment, esp32CacheRoot } from "../lib/engine/esp32/environment.js";
import { parseEsptoolInfo, normalizeEsp32Targets, writeBoardFacts, readBoardFacts, clearEsp32Cache, writeIdfCatalog, readIdfCatalog, formatBoardFacts } from "../lib/engine/esp32/facts.js";
import { inspectEsp32Project, parseEspBuildDiagnostics, outputTail } from "../lib/engine/esp32/project.js";
import { esp32ToolDefinitions } from "../lib/tools/esp32.js";

const esptoolFixture = `
esptool v5.7.0
Connecting....
Detecting chip type... ESP32
Connected to ESP32 on COM6:
Chip type:          ESP32-D0WDQ6 (revision v1.1)
Features:           Wi-Fi, BT, Dual Core + LP Core, 240MHz, Vref calibration in eFuse, Coding Scheme None
Crystal frequency:  40MHz

MAC:                b8:bb:11:b9:94:d4
Uploading stub flasher...
Running stub flasher...
Stub flasher running...
Flash Memory Information:
=========================
Manufacturer: 46
Device: 4016
Detected flash size: 4MB
Flash voltage set by a strapping pin: 3.3V
Hard resetting via RTS pin...
`;

test("esptool v5 输出解析保留真实目标、MAC、晶振、Flash 容量；无关输出不猜", () => {
  const facts = parseEsptoolInfo(esptoolFixture);
  assert.equal(facts.chip, "ESP32-D0WDQ6");
  assert.equal(facts.revision, "v1.1");
  assert.equal(facts.mac, "b8:bb:11:b9:94:d4");
  assert.equal(facts.crystal, "40MHz");
  assert.equal(facts.flash.sizeMb, 4);
  assert.equal(facts.flash.manufacturer, "46");
  assert.equal(facts.flash.device, "4016");
  assert.ok(facts.features.includes("240MHz"));
  assert.equal(parseEsptoolInfo("Connecting....\nFailed to connect"), null);
  assert.equal(parseEsptoolInfo("Chip type: ESP32 (revision v1.1)\nno mac"), null);
});

test("同时解析 ESP-IDF 托管 esptool v4.14 输出（Chip is / Crystal is / flash_id）", () => {
  const v4 = esptoolFixture
    .replace("Chip type:          ESP32-D0WDQ6 (revision v1.1)", "Chip is ESP32-D0WDQ6 (revision v1.1)")
    .replace("Features:           Wi-Fi, BT, Dual Core + LP Core, 240MHz, Vref calibration in eFuse, Coding Scheme None", "Features: WiFi, BT, Dual Core, 240MHz, VRef calibration in efuse, Coding Scheme None")
    .replace("Crystal frequency:  40MHz", "Crystal is 40MHz")
    .replace("Flash voltage set by a strapping pin: 3.3V", "Flash voltage set by a strapping pin to 3.3V");
  const facts = parseEsptoolInfo(v4);
  assert.equal(facts.chip, "ESP32-D0WDQ6");
  assert.equal(facts.revision, "v1.1");
  assert.equal(facts.crystal, "40MHz");
  assert.equal(facts.flash.sizeMb, 4);
  assert.equal(facts.flash.voltage, "3.3V");
});

test("板级事实落在 ESP32 专属派生缓存，可读回验证并可清理；clear 不碰兄弟目录", (t) => {
  const home = mkdtempSync(join(tmpdir(), "dsh-esp32-cache-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const env = { USERPROFILE: home, DSH_ESP32_HOME: join(home, "esp32-cache") };
  assert.equal(esp32CacheRoot(env), join(home, "esp32-cache"));
  const facts = {
    schema: 1, kind: "dsh-firmware.esp32.board", ...parseEsptoolInfo(esptoolFixture),
    probedAt: "2026-12-19T15:10:00.000Z", source: { port: "COM6", baud: 115200, tool: "esptool flash-id", rawHash: "ai".repeat(32) },
  };
  const file = writeBoardFacts(facts, env);
  assert.ok(file.endsWith("b8bb11b994d4.json"));
  assert.deepEqual(readBoardFacts(env).entries, [facts]);
  assert.match(formatBoardFacts(facts).join("\n"), /4 MB/);
  const catalog = { schema: 1, kind: "dsh-firmware.esp32.idf-cache", root: "D:/Espressif/esp-idf", version: "v5.5.7", targets: ["esp32"], updatedAt: "2026-12-19T15:10:00.000Z" };
  writeIdfCatalog(catalog, env);
  assert.deepEqual(readIdfCatalog(env), catalog);
  const sibling = join(home, "keep.txt");
  writeFileSync(sibling, "not ours");
  const cleared = clearEsp32Cache(env);
  assert.equal(cleared.removed, 2);
  assert.deepEqual(readBoardFacts(env), { entries: [], errors: [] });
  assert.equal(readIdfCatalog(env), null);
  assert.ok(readFileSync(sibling, "utf8") === "not ours");
});

test("IDF target 列表解析只取官方输出中的 target 名", () => {
  const text = "esp32\nesp32s2\nesp32c3\nesp32s3\nesp32c2\nesp32c6\nesp32h2\nesp32p4\nesp32c5\nesp32c61\n";
  assert.deepEqual(normalizeEsp32Targets(text), ["esp32", "esp32s2", "esp32c3", "esp32s3", "esp32c2", "esp32c6", "esp32h2", "esp32p4", "esp32c5", "esp32c61"]);
  assert.deepEqual(normalizeEsp32Targets("Some warning: not a target\n\n"), []);
});

test("ESP-IDF 工程识别要求 CMake 引用 IDF，普通 CMake 不算；STM32 与 ESP32 相互独立", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "dsh-firmware-esp32-project-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const idf = join(base, "idf-demo");
  const generic = join(base, "generic");
  mkdirSync(idf, { recursive: true });
  mkdirSync(generic, { recursive: true });
  writeFileSync(join(idf, "CMakeLists.txt"), "cmake_minimum_required(VERSION 3.16)\ninclude($ENV{IDF_PATH}/tools/cmake/project.cmake)\nproject(idf_demo)\n");
  writeFileSync(join(idf, "sdkconfig"), 'CONFIG_IDF_TARGET="esp32"\n');
  writeFileSync(join(generic, "CMakeLists.txt"), "project(demo)\n");
  const detected = await detectEsp32Project(idf);
  assert.equal(detected.providerId, ESP32_PROVIDER_ID);
  assert.ok(detected.confidence >= 0.95);
  assert.ok(detected.evidence.some((line) => line.includes("project.cmake")));
  assert.ok(detected.evidence.some((line) => line.includes('CONFIG_IDF_TARGET="esp32"')));
  assert.equal(await detectEsp32Project(generic), null);
  assert.equal(await detectStm32Project(idf), null);
  const aborted = new AbortController(); aborted.abort();
  assert.equal(await detectEsp32Project(idf, { signal: aborted.signal }), null);
  assert.equal(await createBuiltinProviderRegistry().get("esp32").detectProject(idf).then((match) => match.providerId), "esp32");
});

test("工程只读体检识别项目名、target、现有产物，不写文件", (t) => {
  const base = mkdtempSync(join(tmpdir(), "dsh-esp32-inspect-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(base, "build", "partition_table"), { recursive: true });
  writeFileSync(join(base, "CMakeLists.txt"), "include($ENV{IDF_PATH}/tools/cmake/project.cmake)\nproject(my_esp32)\n");
  writeFileSync(join(base, "sdkconfig"), 'CONFIG_IDF_TARGET="esp32"\n');
  for (const name of ["my_esp32.elf", "my_esp32.bin", "my_esp32.map", "flash_args", "flasher_args.json"]) writeFileSync(join(base, "build", name), "x");
  writeFileSync(join(base, "build", "partition_table", "partition-table.bin"), "x");
  const info = inspectEsp32Project(base);
  assert.equal(info.idfProject, true);
  assert.equal(info.projectName, "my_esp32");
  assert.equal(info.target, "esp32");
  assert.equal(info.targetSource, "sdkconfig");
  assert.deepEqual(info.artifacts.elf.map((path) => path.endsWith("my_esp32.elf")), [true]);
  assert.equal(info.artifacts.partitionTables.length, 1);
  assert.equal(info.artifacts.flashArgs.endsWith("flash_args"), true);
});

test("构建诊断保留文件/行/列并去重，尾部摘要不混入 stderr 之外的内容", () => {
  const text = [
    "C:/demo/main/main.c:42:5: error: 'foo' undeclared (first use in this function)",
    "C:/demo/main/main.c:42:5: error: 'foo' undeclared (first use in this function)",
    "C:/demo/main/main.c:50:9: warning: unused variable 'x' [-Wunused-variable]",
    "ninja: build stopped: subcommand failed.",
  ].join("\n");
  const diag = parseEspBuildDiagnostics(text);
  assert.equal(diag.errors.length, 1);
  assert.equal(diag.errors[0].line, 42);
  assert.equal(diag.errors[0].column, 5);
  assert.equal(diag.warningCount, 1);
  assert.deepEqual(outputTail("a\nb\n", "c\nd\n", 2), ["c", "d"]);
});

test("环境定位只接受实际 IDF 根；explicit 无效时 env.IDF_PATH 可发现；路径合并不丢宿主环境", (t) => {
  const base = mkdtempSync(join(tmpdir(), "dsh-esp32-idf-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  mkdirSync(join(base, "tools"), { recursive: true });
  writeFileSync(join(base, "tools", "idf.py"), "# fixture\n");
  writeFileSync(join(base, "export.ps1"), "# fixture\n");
  assert.equal(isEspIdfRoot(base), true);
  assert.equal(isEspIdfRoot(join(base, "nope")), false);
  const found = findEspIdf(join(base, "missing"), { IDF_PATH: base, USERPROFILE: base });
  assert.equal(found.root, base);
  assert.equal(found.source, "IDF_PATH");
  const merged = mergedEnvironment({ PATH: "x", IDF_PATH: base }, { KEEP: "yes", PATH: "old" });
  assert.equal(merged.PATH, "x");
  assert.equal(merged.IDF_PATH, base);
  assert.equal(merged.KEEP, "yes");
});

test("ESP32 工具定义名称唯一、schema 闭合并具备通用输出渲染；原生名不以 firmware_ 冒充", () => {
  const ctx = { tools: { register() {} }, subprocess: {}, get() {} };
  const defs = esp32ToolDefinitions(ctx);
  assert.deepEqual(defs.map((tool) => tool.name), ["esp32_env_install", "esp32_doctor", "esp32_probe", "esp32_assets", "esp32_project_create", "esp32_project_info", "esp32_build", "esp32_flash", "esp32_logs"]);
  assert.equal(new Set(defs.map((tool) => tool.name)).size, defs.length);
  for (const tool of defs) {
    assert.equal(tool.name.startsWith("esp32_"), true);
    assert.equal(tool.parameters.type, "object");
    assert.equal(tool.parameters.additionalProperties, false);
    assert.equal(typeof tool.execute, "function");
    assert.equal(typeof tool.output.render, "function");
    const rendered = tool.output.render({}, { message: "hello", report: {} });
    assert.deepEqual(rendered, [{ type: "text", text: "hello" }]);
  }
  assert.deepEqual(esp32ToolDefinitions(ctx).map((tool) => tool.name), defs.map((tool) => tool.name));
});
