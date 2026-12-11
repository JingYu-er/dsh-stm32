import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

test("S420：框选引用按可见时间窗换算，不用满量程", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("const [quoteRange, setQuoteRange] = React.useState(null);"), "选区要记绝对时间");
  assert.ok(client.includes("win: win"), "起框选时保存当前可见窗口");
  assert.ok(client.includes("const span = Math.max(1e-6, win.t1 - win.t0);"), "按可见窗口跨度换算");
  assert.ok(client.includes("setQuoteRange({ from: win.t0 + span * frac.a, to: win.t0 + span * frac.b });"), "落点存绝对时间");
  assert.ok(client.includes("const from = quoteRange !== null ? quoteRange.from : visible.t0 + span * q.a;"), "选区按钮优先用绝对时间，回退也按可见窗口");
  assert.ok(client.includes("const visible = winNow !== null ? winNow : extent;"), "顶部按钮按当前可见窗口回退");
  assert.ok(client.includes("const from = quoteRange !== null ? Math.round(quoteRange.from) : Math.round(visible.t0 + span * frac.a);"), "回退也按可见窗口换算");
});
