#!/usr/bin/env node
/**
 * 把 client/src/*.js 按文件名顺序拼成单个 client/client.js，再原样复制到 lib/client.js。
 *
 * 为什么要拼：宿主客户端模块加载器只认一个文件（window.__ModuleLoader__.load(...)），
 * 所有源码必须处在同一个 factory 闭包里；为了可维护性，源码按职责拆成多个片段。
 * 每个片段保留原来的缩进层级，拼装后由 00-head.js / 99-tail.js 包住。
 */
import { copyFileSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = resolve(here, "..");
const sourceDir = resolve(projectRoot, "client", "src");
const source = resolve(projectRoot, "client", "client.js");
const target = resolve(projectRoot, "lib", "client.js");
const parts = readdirSync(sourceDir).filter((name) => name.endsWith(".js")).sort();
if (parts.length === 0) throw new Error("client/src 下没有可拼装的 .js 片段");
const bundle = parts.map((name) => readFileSync(resolve(sourceDir, name), "utf8")).join("");
writeFileSync(source, bundle, "utf8");
mkdirSync(dirname(target), { recursive: true });
copyFileSync(source, target);
console.log("client/src/*.js -> client/client.js -> lib/client.js (" + parts.length + " parts)");
