import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateRawSync } from "node:zlib";

import {
  dfpPackNameForFamily,
  dfpPackNameForPart,
  ensureDfpForPart,
  listZipEntries,
  parsePdscDevices,
  readZipEntry,
  selectDfpDevice,
} from "../lib/engine/dfp.js";

function makeZip(files, deflated = true) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  const names = Object.keys(files);
  for (const name of names) {
    const original = Buffer.from(files[name]);
    const data = deflated ? deflateRawSync(original) : original;
    const method = deflated ? 8 : 0;
    const nameBuf = Buffer.from(name, "utf8");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(0, 10);
    local.writeUInt16LE(0, 12);
    local.writeUInt32LE(0, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(original.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    const localRec = Buffer.concat([local, nameBuf, data]);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(0, 12);
    central.writeUInt16LE(0, 14);
    central.writeUInt32LE(0, 16);
    central.writeUInt32LE(data.length, 20);
    central.writeUInt32LE(original.length, 24);
    central.writeUInt16LE(nameBuf.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centrals.push(Buffer.concat([central, nameBuf]));
    locals.push(localRec);
    offset += localRec.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(names.length, 8);
  eocd.writeUInt16LE(names.length, 10);
  eocd.writeUInt32LE(cd.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);
  return Buffer.concat([...locals, cd, eocd]);
}

const PDSC = `<?xml version="1.0" encoding="UTF-8"?>
<package>
  <vendor>Keil</vendor>
  <name>STM32F1xx_DFP</name>
  <releases><release version="2.4.1" date="2023-05-12">test</release></releases>
  <devices>
    <family Dfamily="STM32F1 Series" Dvendor="STMicroelectronics:13">
      <processor Dcore="Cortex-M3" DcoreVersion="r1p1"/>
      <device Dname="STM32F103C8">
        <processor Dfpu="0" Dmpu="0" Dendian="Little-endian" Dclock="72000000"/>
        <compile header="Device/Include/stm32f10x.h" define="STM32F10X_MD"/>
        <debug svd="SVD/STM32F103xx.svd"/>
        <memory id="IROM1" start="0x08000000" size="0x00010000"/>
        <memory id="IRAM1" start="0x20000000" size="0x00005000"/>
        <algorithm name="Flash/STM32F10x_128.FLM" start="0x08000000" size="0x00020000" default="1"/>
        <book name="Documents/CD00161566.pdf" title="STM32F103x8 STM32F103xB Data Sheet"/>
        <feature type="QFP" n="48"/>
      </device>
    </family>
  </devices>
</package>
<!-- synthetic fixture padding: keep this above the 1 KB minBytes guard used for real pdsc files.
     The real Keil pdsc is ~200 KB; the parser only needs the device block above. -->
`;

test("DFP：型号映射到正确的 pack 名", () => {
  assert.equal(dfpPackNameForPart("STM32F103C8T6"), "Keil.STM32F1xx_DFP");
  assert.equal(dfpPackNameForPart("STM32G431CBT6"), "Keil.STM32G4xx_DFP");
  assert.equal(dfpPackNameForPart("STM32L4P5AG"), "Keil.STM32L4xx_DFP");
  assert.equal(dfpPackNameForPart("STM32WBA55CG"), "Keil.STM32WBAxx_DFP");
  assert.equal(dfpPackNameForPart("STM32H563ZI"), "Keil.STM32H5xx_DFP");
  assert.equal(dfpPackNameForPart("nonsense"), null);
  assert.equal(dfpPackNameForFamily("L4+"), "Keil.STM32L4xx_DFP");
});

test("DFP：ZIP central directory 与 deflate 读取", () => {
  const zip = makeZip({ "a.txt": "hello", "dir/b.txt": "world" }, true);
  const entries = listZipEntries(zip);
  assert.deepEqual(entries.map((entry) => entry.name), ["a.txt", "dir/b.txt"]);
  assert.equal(readZipEntry(zip, entries[0]).toString("utf8"), "hello");
  assert.equal(readZipEntry(zip, entries[1]).toString("utf8"), "world");
});

test("DFP：pdsc 解析与长前缀选器件", () => {
  const devices = parsePdscDevices(PDSC);
  assert.equal(devices.length, 1);
  const device = devices[0];
  assert.equal(device.name, "STM32F103C8");
  assert.equal(device.core, "Cortex-M3");
  assert.equal(device.clockHz, 72_000_000);
  assert.equal(device.memories[0].size, 0x10000);
  assert.equal(device.algorithms[0].name, "Flash/STM32F10x_128.FLM");
  assert.equal(device.svd, "SVD/STM32F103xx.svd");
  assert.equal(selectDfpDevice(PDSC, "STM32F103C8T6").name, "STM32F103C8");
  assert.equal(selectDfpDevice(PDSC, "STM32F103CB"), null);
});

test("DFP：首次下载、解包、二次读缓存不联网", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "dsh-dfp-"));
  const pack = makeZip({
    "Keil.STM32F1xx_DFP.pdsc": PDSC,
    "SVD/STM32F103xx.svd": "<device/>",
    "Flash/STM32F10x_128.FLM": "flm",
  }, true);
  let calls = 0;
  const fetchImpl = async (url) => {
    calls += 1;
    if (String(url).endsWith(".pdsc")) return new Response(PDSC, { status: 200 });
    if (String(url).endsWith(".pack")) return new Response(pack, { status: 200 });
    return new Response("not found", { status: 404 });
  };
  try {
    const first = await ensureDfpForPart("STM32F103C8T6", { root, fetchImpl, minPackBytes: 1 });
    assert.equal(first.pack, "Keil.STM32F1xx_DFP");
    assert.equal(first.version, "2.4.1");
    assert.equal(first.device.name, "STM32F103C8");
    assert.ok(fs.existsSync(path.join(first.dir, "SVD/STM32F103xx.svd")));
    assert.ok(fs.existsSync(path.join(first.dir, "Flash/STM32F10x_128.FLM")));
    assert.deepEqual(first.manifest.svds, ["SVD/STM32F103xx.svd"]);
    assert.ok(calls >= 2);

    const callsBefore = calls;
    const fetchThatMustNotRun = async () => {
      throw new Error("缓存命中时不应联网");
    };
    const second = await ensureDfpForPart("STM32F103C8T6", { root, fetchImpl: fetchThatMustNotRun, minPackBytes: 1 });
    assert.equal(second.version, "2.4.1");
    assert.equal(calls, callsBefore);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
