// 为什么要有这个套件：官方 zip 的「按需取成员」靠 HTTP Range 读远端 zip，
// 读错偏移/漏了 zip64/CRC 没核都会把坏文件当源码写进工程，最后在编译时才爆。
// 这里用内存里现造的 zip + 假 fetch 逐条钉住：解析、按需取、CRC、404 回退。
import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateRawSync } from "node:zlib";

import { openZipOverHttp, fetchZipEntry, selectZipEntries } from "../lib/engine/zip-http.js";
import { crc32Of } from "../lib/engine/firmware-official.js";

/** 造一个最小 zip（含公共顶层目录），method 可指定 0（store）或 8（deflate）。 */
function buildZip(files, topDir = "PKG/") {
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const file of files) {
    const name = topDir + file.name;
    const raw = Buffer.from(file.data);
    const method = file.method ?? 0;
    const payload = method === 8 ? deflateRawSync(raw) : raw;
    const nameBuf = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32Of(raw), 14);
    local.writeUInt32LE(payload.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    chunks.push(local, nameBuf, payload);

    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(method, 10);
    c.writeUInt32LE(crc32Of(raw), 16);
    c.writeUInt32LE(payload.length, 20);
    c.writeUInt32LE(raw.length, 24);
    c.writeUInt16LE(nameBuf.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, nameBuf);
    offset += 30 + nameBuf.length + payload.length;
  }
  const cd = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, cd, eocd]);
}

/** 把一块 Buffer 当成远端文件，只对 Range 请求返回对应的字节（206）。 */
function fakeFetch(buf) {
  return async (_url, init = {}) => {
    if ((init.method ?? "GET").toUpperCase() === "HEAD") {
      return new Response(null, { status: 200, headers: { "content-length": String(buf.length) } });
    }
    const range = init.headers?.range ?? "";
    const m = /bytes=(\d+)-(\d+)/u.exec(range);
    if (m === null) return new Response(null, { status: 200 });
    const start = Number(m[1]);
    const end = Math.min(Number(m[2]), buf.length - 1);
    const slice = buf.subarray(start, end + 1);
    return new Response(slice, { status: 206, headers: { "content-range": "bytes " + String(start) + "-" + String(end) + "/" + String(buf.length) } });
  };
}

test("openZipOverHttp：HEAD 取总长 → 尾部 EOCD → 中央目录，能列出条目并识别公共顶层目录", async () => {
  const zip = buildZip([
    { name: "Drivers/Inc/a.h", data: "A" },
    { name: "Drivers/Src/a.c", data: "C".repeat(100) },
    { name: "package.xml", data: "<Package/>" },
  ]);
  const opened = await openZipOverHttp("https://example.test/fw.zip", { fetchImpl: fakeFetch(zip) });
  assert.equal(opened.ok, true);
  assert.equal(opened.index.size, zip.length);
  assert.equal(opened.index.topDir, "PKG/");
  assert.equal(opened.index.entries.length, 3);
});

test("fetchZipEntry：store 与 deflate 都能取到原内容并过 CRC", async () => {
  const zip = buildZip([
    { name: "Drivers/Inc/a.h", data: "stored-data" },
    { name: "Drivers/Src/a.c", data: "deflate-data ".repeat(50), method: 8 },
  ]);
  const opened = await openZipOverHttp("https://example.test/fw.zip", { fetchImpl: fakeFetch(zip) });
  assert.equal(opened.ok, true);
  const first = opened.index.entries.find((e) => e.name.endsWith("a.h"));
  const second = opened.index.entries.find((e) => e.name.endsWith("a.c"));
  const gotFirst = await fetchZipEntry(opened.index, first, { fetchImpl: fakeFetch(zip) });
  assert.equal(gotFirst.ok, true);
  assert.equal(gotFirst.data.toString("utf8"), "stored-data");
  const gotSecond = await fetchZipEntry(opened.index, second, { fetchImpl: fakeFetch(zip) });
  assert.equal(gotSecond.ok, true);
  assert.equal(gotSecond.data.toString("utf8"), "deflate-data ".repeat(50));
});

test("fetchZipEntry：内容被改（CRC 不符）时报错而不是照收", async () => {
  const zip = buildZip([{ name: "Drivers/Inc/a.h", data: "good" }]);
  const opened = await openZipOverHttp("https://example.test/fw.zip", { fetchImpl: fakeFetch(zip) });
  assert.equal(opened.ok, true);
  const entry = opened.index.entries[0];
  // 改掉数据区的一个字节（store 模式，偏移 = 30 + 名字长度）
  const broken = Buffer.from(zip);
  broken[30 + Buffer.byteLength(entry.name, "utf8")] ^= 0xff;
  const got = await fetchZipEntry(opened.index, entry, { fetchImpl: fakeFetch(broken) });
  assert.equal(got.ok, false);
  assert.match(got.error, /CRC/u);
});

test("selectZipEntries：只按前缀/精确名挑，去掉公共顶层目录，跳过目录项", async () => {
  const zip = buildZip([
    { name: "Drivers/STM32F1xx_HAL_Driver/Inc/a.h", data: "1" },
    { name: "Drivers/STM32F1xx_HAL_Driver/Src/a.c", data: "2" },
    { name: "Drivers/STM32F1xx_HAL_Driver/_htmresc/logo.png", data: "3" },
    { name: "Drivers/STM32F1xx_HAL_Driver/Manual.chm", data: "4" },
    { name: "Drivers/CMSIS/Device/ST/STM32F1xx/Include/stm32f1xx.h", data: "5" },
    { name: "package.xml", data: "6" },
  ]);
  const opened = await openZipOverHttp("https://example.test/fw.zip", { fetchImpl: fakeFetch(zip) });
  assert.equal(opened.ok, true);
  const picked = selectZipEntries(
    opened.index,
    [
      "Drivers/STM32F1xx_HAL_Driver/Inc/",
      "Drivers/STM32F1xx_HAL_Driver/Src/",
      "Drivers/CMSIS/Device/ST/STM32F1xx/Include/",
    ],
    ["package.xml"],
  );
  const names = picked.map((p) => p.name).sort();
  assert.deepEqual(names, [
    "Drivers/CMSIS/Device/ST/STM32F1xx/Include/stm32f1xx.h",
    "Drivers/STM32F1xx_HAL_Driver/Inc/a.h",
    "Drivers/STM32F1xx_HAL_Driver/Src/a.c",
    "package.xml",
  ]);
});

test("openZipOverHttp：404 返回 ok:false 且不抛异常（调用方据此回退）", async () => {
  const missing = async () => new Response(null, { status: 404 });
  const opened = await openZipOverHttp("https://example.test/none.zip", { fetchImpl: missing });
  assert.equal(opened.ok, false);
  assert.equal(opened.status, 404);
});
