// dsh-firmware 0.2.0 identity migration：只更名对外身份，保留 0.1.x 的公开 API、工具名与磁盘布局。
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { name as hostPluginName } from "../lib/index.js";
import { WEB_API_PREFIX } from "../lib/engine/web-api.js";
import { projectFlowPath } from "../lib/engine/flow-store.js";
import { CONF_FILE_NAME, PROJECT_MARKER_KIND } from "../lib/engine/project-conf.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

test("包元数据使用 dsh-firmware 0.2.x 与新的仓库地址", () => {
  assert.equal(pkg.name, "dsh-firmware");
  const [major, minor] = String(pkg.version).split(".").map(Number);
  assert.equal(major, 0);
  assert.ok(minor >= 2, "必须进入 0.2.x 及以上的改名版本");
  assert.match(pkg.description, /STM32 完整支持/u);
  assert.match(pkg.description, /ESP32 实验性支持/u);
  assert.equal(pkg.author, "dsh-firmware contributors");
  for (const url of [pkg.repository.url, pkg.homepage, pkg.bugs.url]) {
    assert.ok(url.includes("github.com/JingYu-er/dsh-firmware"), "元数据指向新仓库：" + url);
  }
});

test("loader patch、Host 入口与客户端模块使用新名称，保留稳定 id", () => {
  assert.equal(hostPluginName, "dsh-firmware");
  const patch = readFileSync(join(root, "cordis.patch.yml"), "utf8");
  assert.match(patch, /- id: stm32\s+name: dsh-firmware/u, "entry id 是兼容标识，包名是新名称");
  const client = readFileSync(join(root, "lib", "client.js"), "utf8");
  assert.match(client, /window\.__ModuleLoader__\.load\(\{\s+id: "dsh-firmware"/u);
  assert.ok(!client.includes('id: "dsh-stm32"'));
});

test("0.2.x 保持旧工具命名空间所依赖的 API 前缀、项目清单与画布存储路径", () => {
  assert.equal(WEB_API_PREFIX, "/dsh-stm32/api");
  assert.equal(CONF_FILE_NAME, "dsh-stm32.conf");
  assert.equal(PROJECT_MARKER_KIND, "dsh-stm32.project");
  assert.equal(projectFlowPath("demo"), join("demo", ".dsh-stm32", "flow.json"));
});
