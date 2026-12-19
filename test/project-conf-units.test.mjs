// dsh-stm32/conf 单测：工程与工作区自描述文件（S81/S82）
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import {
  CONF_FILE_NAME,
  PROJECT_MARKER_REL,
  ensureProjectMarker,
  parseConf,
  readProjectConf,
  readProjectMarker,
  readWorkspaceIndex,
  registerWorkspaceProject,
  scanWorkspaceProjects,
  writeProjectConf,
} from "../lib/engine/project-conf.js";

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test("parseConf：跳过注释与非法行，单值取第一次，project 可重复", () => {
  const doc = parseConf([
    "# 注释",
    "",
    "version=1",
    "name=demo",
    "name=另一个",
    "没有等号",
    "project=demo",
    "project=board",
  ].join("\n"));
  assert.equal(doc.single.get("version"), "1");
  assert.equal(doc.single.get("name"), "demo", "同名键保留第一次的值");
  assert.deepEqual(doc.multi.get("project"), ["demo", "board"]);
});

test("registerWorkspaceProject：首次写入带表头且用相对路径，重复调用不重复写", () => {
  const root = tempDir("ws-");
  const project = path.join(root, "demo");
  fs.mkdirSync(project);
  assert.equal(registerWorkspaceProject(root, project), true, "首次应写入");
  const conf = path.join(root, ".dsh-stm32", "workspace.conf");
  assert.equal(fs.existsSync(conf), true);
  const text = fs.readFileSync(conf, "utf8");
  assert.match(text, /^# dsh-stm32 工作区索引/m);
  assert.ok(text.includes("project=demo"), "工程路径应相对工作区根");
  assert.equal(registerWorkspaceProject(root, project), false, "重复登记应返回 false");
  assert.equal((fs.readFileSync(conf, "utf8").match(/^project=/gmu) ?? []).length, 1);
});

test("readWorkspaceIndex：缺失的工程目录标 exists=false，不删记录", () => {
  const root = tempDir("ws-miss-");
  fs.mkdirSync(path.join(root, "demo"));
  fs.writeFileSync(path.join(root, CONF_FILE_NAME), "version=1\nproject=demo\nproject=gone\n", "utf8");
  const index = readWorkspaceIndex(root);
  assert.equal(index.exists, true);
  assert.equal(index.projects.length, 2);
  assert.equal(index.projects[0].exists, true);
  assert.equal(index.projects[1].exists, false);
});

test("writeProjectConf/readProjectConf：写最小事实，重写保留 createdAt", () => {
  const project = tempDir("proj-");
  assert.equal(writeProjectConf(project, { name: "demo", mcu: "STM32F103C8T6", ioc: "demo.ioc", build: "Debug" }), true);
  const first = readProjectConf(project);
  assert.equal(first.exists, true);
  assert.equal(first.name, "demo");
  assert.equal(first.mcu, "STM32F103C8T6");
  assert.equal(first.ioc, "demo.ioc");
  assert.equal(first.build, "Debug");
  const confText = fs.readFileSync(path.join(project, CONF_FILE_NAME), "utf8");
  const createdAt = /createdAt=(.+)/u.exec(confText)?.[1] ?? "";
  assert.notEqual(createdAt, "", "应有 createdAt");

  writeProjectConf(project, { name: "demo2" });
  const second = readProjectConf(project);
  assert.equal(second.name, "demo2", "传入的字段应覆盖");
  assert.equal(readProjectMarker(project)?.name, "demo2", "工程清单名称随工程描述同步");
  assert.equal(second.mcu, "STM32F103C8T6", "未传的字段保留旧值");
  const again = /createdAt=(.+)/u.exec(fs.readFileSync(path.join(project, CONF_FILE_NAME), "utf8"))?.[1] ?? "";
  assert.equal(again, createdAt, "createdAt 不应被重写改动");
});

test("工程身份只由 .dsh-stm32/project.json 决定，不依赖 HAL/KiCad 文件", () => {
  const root = tempDir("scan-");
  const a = path.join(root, "alpha");
  const b = path.join(root, "beta", "inner");
  const c = path.join(root, "gamma");
  fs.mkdirSync(a, { recursive: true });
  fs.mkdirSync(b, { recursive: true });
  fs.mkdirSync(c, { recursive: true });
  // 有 CubeMX/KiCad 文件但没有插件清单：只是别人的工程，不能认成我们的工程。
  fs.writeFileSync(path.join(a, "alpha.ioc"), "Mcu.CPN=STM32F103C8T6\n", "utf8");
  fs.writeFileSync(path.join(a, "alpha.kicad_pro"), "{}\n", "utf8");
  fs.writeFileSync(path.join(b, "CMakeLists.txt"), "cmake_minimum_required(VERSION 3.20)\n", "utf8");
  // 寄存器版没有 .ioc、没有 HAL：只要有插件清单就能被找到。
  assert.equal(writeProjectConf(c, { name: "寄存器演示", mcu: "", ioc: "" }), true);
  assert.equal(writeProjectConf(b, { name: "inner" }), true);
  const names = scanWorkspaceProjects(root).map((item) => item.name);
  assert.deepEqual(names.sort(), ["inner", "寄存器演示"]);
  assert.equal(names.includes("alpha"), false, "厂商工程文件不再作为身份依据");
  const marker = readProjectMarker(c);
  assert.equal(marker?.schema, 1);
  assert.equal(marker?.kind, "dsh-stm32.project");
  const text = fs.readFileSync(path.join(c, PROJECT_MARKER_REL), "utf8");
  assert.match(text, /"kind": "dsh-stm32\.project"/u);
});

test("scanWorkspaceProjects：工作区根自己就是工程时不再往下扫（S84 真机噪音）", () => {
  const root = tempDir("scan-root-project-");
  assert.equal(ensureProjectMarker(root, "demo"), true);
  fs.writeFileSync(path.join(root, "demo.ioc"), "Mcu.CPN=STM32F103C8T6\n", "utf8");
  // 工程内部那些带 CMakeLists.txt 的子目录不该被当成独立工程。
  const inner = path.join(root, "cmake", "stm32cubemx");
  fs.mkdirSync(inner, { recursive: true });
  fs.writeFileSync(path.join(inner, "CMakeLists.txt"), "project(x)\n", "utf8");

  const found = scanWorkspaceProjects(root);
  assert.deepEqual(found.map((item) => item.dir), [root], "只有根工程，没有内部假工程");
});

test("project.json 损坏或类型不符时不认工程；合法清单重写保留 createdAt", () => {
  const root = tempDir("scan-bad-");
  const bad = path.join(root, "bad");
  const foreign = path.join(root, "foreign");
  const good = path.join(root, "good");
  fs.mkdirSync(path.join(bad, ".dsh-stm32"), { recursive: true });
  fs.mkdirSync(path.join(foreign, ".dsh-stm32"), { recursive: true });
  fs.mkdirSync(good, { recursive: true });
  fs.writeFileSync(path.join(bad, ".dsh-stm32", "project.json"), "{broken", "utf8");
  fs.writeFileSync(path.join(foreign, ".dsh-stm32", "project.json"), JSON.stringify({ schema: 1, kind: "another-plugin", name: "x", createdAt: "x" }), "utf8");
  assert.equal(scanWorkspaceProjects(root).length, 0);
  assert.equal(ensureProjectMarker(good, "first"), true);
  const first = readProjectMarker(good);
  assert.equal(readProjectMarker(good)?.name, "first");
  assert.equal(ensureProjectMarker(good, "renamed"), true);
  assert.equal(readProjectMarker(good)?.name, "first", "已有合法清单不因调用而改写");
  assert.equal(readProjectMarker(good)?.createdAt, first?.createdAt);
  assert.deepEqual(scanWorkspaceProjects(root).map((item) => item.name), ["first"]);
});
