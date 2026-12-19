// Provider 公共契约与首个 STM32 provider：只读探测、唯一注册、兼容别名和失败回滚。
import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  FIRMWARE_PROVIDER_API_VERSION,
  FirmwareProviderRegistry,
  PUBLIC_TOOL_SOURCES,
  STM32_PUBLIC_TOOL_NAMES,
  STM32_PROVIDER_ID,
  STM32_SPECIFIC_TOOLS,
  createBuiltinProviderRegistry,
  detectStm32Project,
  stm32Provider,
} from "../lib/providers/index.js";
import { instrumentContext } from "../lib/engine/tool-events.js";

const root = fileURLToPath(new URL("..", import.meta.url));

function dummyTool(name) {
  return {
    name,
    description: name,
    parameters: { type: "object", additionalProperties: false, properties: {} },
    output: { schema: { type: "object" }, render: () => [] },
    execute: async () => ({}),
  };
}

function captureHost(options = {}) {
  const tools = new Map();
  const removed = [];
  const ctx = new Proxy({
    tools: {
      register(definition) {
        if (options.refuse?.includes(definition.name)) throw new Error("host refused " + definition.name);
        if (tools.has(definition.name)) throw new Error("duplicate " + definition.name);
        tools.set(definition.name, definition);
        return () => {
          if (tools.get(definition.name) === definition) tools.delete(definition.name);
          removed.push(definition.name);
        };
      },
    },
    subprocess: {},
    jobs: {},
    inject() {},
    on() { return () => {}; },
  }, { get(target, key) { return key in target ? target[key] : undefined; } });
  return { ctx, tools, removed };
}

test("内置 registry 声明 STM32 与 ESP32 两个 provider，能力按真实实现列出", () => {
  const registry = createBuiltinProviderRegistry();
  const providers = registry.list();
  assert.equal(FIRMWARE_PROVIDER_API_VERSION, 1);
  assert.equal(providers.length, 2);
  assert.deepEqual(providers.map((provider) => provider.id), ["stm32", "esp32"]);
  assert.equal(providers[0].id, STM32_PROVIDER_ID);
  assert.equal(providers[0].displayName, "STM32");
  assert.ok(providers[0].capabilities.includes("ioc"));
  assert.ok(providers[0].capabilities.includes("build"));
  assert.equal(providers[1].displayName, "Espressif ESP32");
  assert.ok(providers[1].capabilities.includes("build"));
  assert.ok(providers[1].capabilities.includes("toolchain-install"));
  assert.equal(providers[1].capabilities.includes("ioc"), false);
  assert.equal(providers[1].capabilities.includes("debug"), false, "ESP32 JTAG 调试尚未实现，不得虚报");
  assert.equal(registry.get("stm32")?.apiVersion, 1);
  assert.equal(registry.get("esp32")?.apiVersion, 1);
});

test("provider id 唯一、API 版本受检、卸载函数只移除自己", () => {
  const registry = new FirmwareProviderRegistry();
  const first = { ...stm32Provider, id: "example", detectProject: async () => null, register() {} };
  const dispose = registry.use(first);
  assert.equal(registry.get("example")?.id, "example");
  assert.throws(() => registry.use(first), /provider id 已注册：example/);
  assert.throws(() => registry.use({ ...first, id: "future", apiVersion: 2 }), /不支持的 provider API 版本/);
  assert.throws(() => registry.use({ ...first, id: "Bad_ID" }), /provider id 不合法/);
  assert.throws(() => registry.use({ ...first, id: "badmap", publicToolNames: { vendor_op: "vendor_op" } }), /publicToolNames 映射不合法/);
  dispose();
  assert.equal(registry.get("example"), undefined);
  registry.use(first);
  assert.equal(registry.get("example")?.id, "example");
});

test("工程探测只认同可复核的 STM32 文件事实，不按泛指 CMake 工程猜测", async (t) => {
  const base = mkdtempSync(join(tmpdir(), "dsh-firmware-provider-"));
  t.after(() => rmSync(base, { recursive: true, force: true }));
  const iocDir = join(base, "ioc-only");
  const confDir = join(base, "conf-only");
  const markerDir = join(base, "marker-only");
  const genericDir = join(base, "generic-cmake");
  for (const dir of [iocDir, confDir, markerDir, genericDir]) mkdirSync(dir, { recursive: true });
  writeFileSync(join(iocDir, "demo.ioc"), "Mcu.CPN=STM32F103C8Tx\n");
  writeFileSync(join(confDir, "dsh-stm32.conf"), "mcu=STM32F103C8T6\n");
  mkdirSync(join(markerDir, ".dsh-stm32"), { recursive: true });
  writeFileSync(join(markerDir, ".dsh-stm32", "project.json"), JSON.stringify({ schema: 1, kind: "dsh-stm32.project", name: "demo", createdAt: "2026-12-19T00:00:00.000Z" }));
  writeFileSync(join(genericDir, "CMakeLists.txt"), "project(demo)\n");

  assert.deepEqual(await detectStm32Project(iocDir), { providerId: "stm32", confidence: 0.9, evidence: ["demo.ioc"] });
  assert.deepEqual(await detectStm32Project(confDir), { providerId: "stm32", confidence: 1, evidence: ["dsh-stm32.conf"] });
  assert.deepEqual(await detectStm32Project(markerDir), { providerId: "stm32", confidence: 1, evidence: [".dsh-stm32/project.json"] });
  assert.equal(await detectStm32Project(genericDir), null);
  assert.equal(await detectStm32Project(join(base, "missing")), null);
  const aborted = new AbortController();
  aborted.abort();
  assert.equal(await detectStm32Project(confDir, { signal: aborted.signal }), null);
  assert.deepEqual(await createBuiltinProviderRegistry().detectProject(confDir), [{ providerId: "stm32", confidence: 1, evidence: ["dsh-stm32.conf"] }]);
});

test("公共名与 STM32 专用名互斥且完整覆盖 41 个原生工具", async () => {
  const { ctx, tools } = captureHost();
  stm32Provider.register(ctx);
  const raw = [...tools.keys()].sort();
  const neutral = Object.keys(STM32_PUBLIC_TOOL_NAMES);
  assert.equal(neutral.length, 16);
  assert.equal(STM32_SPECIFIC_TOOLS.length, 25);
  assert.equal(raw.length, 41);
  assert.deepEqual([...neutral, ...STM32_SPECIFIC_TOOLS].sort(), raw);
  assert.equal(new Set([...neutral, ...STM32_SPECIFIC_TOOLS]).size, raw.length);
  for (const [legacy, publicName] of Object.entries(STM32_PUBLIC_TOOL_NAMES)) {
    assert.ok(legacy.startsWith("stm32_"));
    assert.ok(publicName.startsWith("firmware_"));
    assert.equal(PUBLIC_TOOL_SOURCES[publicName], legacy);
  }
  for (const name of STM32_SPECIFIC_TOOLS) {
    assert.ok(name.startsWith("stm32_"));
    assert.equal(Object.prototype.hasOwnProperty.call(STM32_PUBLIC_TOOL_NAMES, name), false);
  }
});

test("registry 暴露 STM32 的 16 个 firmware_* 与旧别名，以及 9 个 ESP32 原生工具", () => {
  const { ctx, tools } = captureHost();
  const activations = createBuiltinProviderRegistry().activate(instrumentContext(ctx));
  assert.equal(activations.length, 2);
  assert.equal(activations[0].providerId, "stm32");
  assert.equal(activations[1].providerId, "esp32");
  assert.equal(activations[0].tools.length, 57);
  assert.equal(activations[1].tools.length, 9);
  assert.equal(tools.size, 66);
  const esp32Names = ["esp32_env_install", "esp32_doctor", "esp32_probe", "esp32_assets", "esp32_project_create", "esp32_project_info", "esp32_build", "esp32_flash", "esp32_logs"];
  for (const name of esp32Names) assert.equal(tools.has(name), true, "缺少 ESP32 工具：" + name);
  for (const [legacy, publicName] of Object.entries(STM32_PUBLIC_TOOL_NAMES)) {
    const current = tools.get(publicName);
    const alias = tools.get(legacy);
    assert.ok(current !== undefined, "缺少公共名 " + publicName);
    assert.ok(alias !== undefined, "缺少旧名 " + legacy);
    assert.ok(!current.description.includes(legacy), publicName + " 描述不应仍把旧名当主名称");
    assert.ok(alias.description.startsWith("旧工具名 " + legacy), legacy + " 应明确标为兼容别名");
    assert.ok(alias.description.includes(publicName));
    assert.notEqual(current.execute, alias.execute, "实际安装时两者各自带调用事件包装");
  }
  for (const name of STM32_SPECIFIC_TOOLS) {
    assert.ok(tools.has(name), "专用工具必须保留：" + name);
    assert.equal(tools.has(name.replace(/^stm32_/u, "firmware_")), false, "专用工具不能伪装为通用名：" + name);
  }
  for (const publicName of ["firmware_ioc_plan", "firmware_generate", "firmware_assets", "firmware_rtt", "firmware_watch", "firmware_canvas", "firmware_sch_review"]) {
    assert.equal(tools.has(publicName), false, "未公开的 STM32 专用能力：" + publicName);
  }
  for (const activation of activations) activation.dispose();
  assert.equal(tools.size, 0);
  assert.equal(activations[0].tools.length, 57);
  assert.equal(activations[1].tools.length, 9);
});

test("别名调用真实逻辑：公共名加载手册缓存，旧名得到同一结果", async () => {
  const { ctx, tools } = captureHost();
  createBuiltinProviderRegistry().activate(instrumentContext(ctx));
  const signal = new AbortController().signal;
  const a = await tools.get("firmware_datasheet_list").execute({}, { signal });
  const b = await tools.get("stm32_ds_list").execute({}, { signal });
  assert.equal(a.ok, b.ok);
  assert.deepEqual(a.entries, b.entries);
  assert.equal(typeof a.cacheDir, "string");
});

test("provider 注册抛错会回滚；host 拒绝时释放前面已注册工具；跨 provider 重名被拒", () => {
  const boom = {
    ...stm32Provider,
    id: "boom",
    async detectProject() { return null; },
    register(ctx) {
      ctx.tools.register(dummyTool("test_alpha"));
      throw new Error("registration aborted");
    },
  };
  const { ctx: ctx1, tools: tools1 } = captureHost();
  assert.throws(() => new FirmwareProviderRegistry([boom]).activate(ctx1), /provider boom 注册失败：registration aborted/);
  assert.equal(tools1.size, 0);

  const partial = {
    ...boom,
    id: "partial",
    register(ctx) {
      ctx.tools.register(dummyTool("test_good_1"));
      ctx.tools.register(dummyTool("test_refuse"));
      ctx.tools.register(dummyTool("test_never"));
    },
  };
  const { ctx: ctx2, tools: tools2, removed } = captureHost({ refuse: ["test_refuse"] });
  assert.throws(() => new FirmwareProviderRegistry([partial]).activate(ctx2), /host refused test_refuse/);
  assert.equal(tools2.size, 0);
  assert.deepEqual(removed, ["test_good_1"]);

  const left = { ...boom, id: "left", register(ctx) { ctx.tools.register(dummyTool("test_same")); } };
  const right = { ...boom, id: "right", register(ctx) { ctx.tools.register(dummyTool("test_same")); } };
  const { ctx: ctx3, tools: tools3 } = captureHost();
  assert.throws(() => new FirmwareProviderRegistry([left, right]).activate(ctx3), /工具名已被其他 provider 注册：test_same/);
  assert.equal(tools3.has("test_same"), true, "先前成功的 provider 不应因后来者失败而被拆掉");
});

test("包导出提供稳定 ./providers 子路径，不泄露内部实现模块", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  assert.equal(pkg.exports["./providers"], "./lib/providers/index.js");
  assert.equal(pkg.exports["."], "./lib/index.js");
  assert.equal(pkg.exports["./client"], "./lib/client.js");
});
