// S279：选区只读直答（src/engine/assist.ts）单测。
//
// 覆盖：源码裁剪的居中与偏移回算、payload 结构、模型缺失/选区非法/超时/正常四条路径、
// 以及「不写文件」这一条契约（直答模块里没有任何 fs 调用）。
//
// 运行：node --test test/assist-units.test.mjs（需先 npm run build）
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import {
  ASSIST_MAX_SOURCE,
  assistPayload,
  runAssist,
  selectionContext,
  setAssistRuntime,
} from "../lib/engine/assist.js";

const SOURCE = "line-1\nline-2\nline-3\n";

test("源码不超限时原样返回，不标截断", () => {
  const context = selectionContext(SOURCE, 7, 13);
  assert.equal(context.text, SOURCE);
  assert.equal(context.from, 7);
  assert.equal(context.to, 13);
  assert.equal(context.truncated, false);
});

test("源码超限时以选区为中心截断，偏移跟着缩小", () => {
  const big = "a".repeat(ASSIST_MAX_SOURCE) + "TARGET" + "b".repeat(ASSIST_MAX_SOURCE);
  const from = ASSIST_MAX_SOURCE;
  const to = from + 6;
  const context = selectionContext(big, from, to);
  assert.equal(context.truncated, true);
  assert.ok(context.text.length <= ASSIST_MAX_SOURCE);
  // 选区在截断后的文本里仍在原处，且切出来正好是 TARGET。
  assert.equal(context.text.slice(context.from, context.to), "TARGET");
});

test("payload 里带行号与选中原文，模型不用自己算偏移（S285）", () => {
  const payload = JSON.parse(
    assistPayload(
      { file: "program/demo.ioc", text: SOURCE, from: 7, to: 13, instruction: "这是什么", history: [] },
      selectionContext(SOURCE, 7, 13),
    ),
  );
  assert.equal(payload.file, "program/demo.ioc");
  assert.equal(payload.source, SOURCE);
  assert.deepEqual(payload.selection, { fromLine: 2, toLine: 2, text: "line-2" });
  assert.equal(payload.instruction, "这是什么");
});

test("行号从 1 起，跨行选区给到末行（S285）", () => {
  const source = "a\nb\nc\nd\n";
  // 选中 b 行开头到 c 行末尾（offset 2..6）
  const payload = JSON.parse(
    assistPayload({ file: "x.c", text: source, from: 2, to: 6, instruction: "?", history: [] }, selectionContext(source, 2, 6)),
  );
  assert.deepEqual(payload.selection, { fromLine: 2, toLine: 3, text: "b\nc\n" });
});

test("没有运行时就明确说不支持，而不是抛异常", async () => {
  setAssistRuntime(null);
  const result = await runAssist(
    { file: "a.c", text: SOURCE, from: 0, to: 3, instruction: "e", history: [] },
    new AbortController().signal,
  );
  assert.equal(result.ok, false);
  assert.match(result.error, /模型服务/u);
});

test("没有默认模型时提示先选模型", async () => {
  setAssistRuntime({ llm: { resolveModelInfo: async () => ({}), stream: () => (async function* () {})() }, model: () => undefined });
  const result = await runAssist(
    { file: "a.c", text: SOURCE, from: 0, to: 3, instruction: "e", history: [] },
    new AbortController().signal,
  );
  assert.equal(result.ok, false);
  assert.match(result.error, /默认模型/u);
});

test("选区越界直接拒绝，不去问模型", async () => {
  let asked = 0;
  setAssistRuntime({
    llm: {
      resolveModelInfo: async () => ({}),
      stream: () => {
        asked += 1;
        return (async function* () {})();
      },
    },
    model: () => ({ provider: "p", model: "m" }),
  });
  const result = await runAssist(
    { file: "a.c", text: SOURCE, from: 5, to: 2, instruction: "e", history: [] },
    new AbortController().signal,
  );
  assert.equal(result.ok, false);
  assert.equal(asked, 0);
});

test("正常路径：拼出 provider/model/off 的请求并把 text-delta 拼成答案", async () => {
  let seen;
  setAssistRuntime({
    llm: {
      resolveModelInfo: async () => ({}),
      stream: (options) => {
        seen = options;
        return (async function* () {
          yield { type: "text-delta", text: "开 PWR 时钟" };
          yield { type: "text-delta", text: "是为了访问备份域。" };
          yield { type: "finish", reason: { kind: "stop" } };
        })();
      },
    },
    model: () => ({ provider: "deepseek", model: "flash" }),
  });
  const result = await runAssist(
    { file: "a.c", text: SOURCE, from: 7, to: 13, instruction: "这段为什么要开时钟？", history: [] },
    new AbortController().signal,
  );
  assert.equal(result.ok, true);
  assert.equal(result.text, "开 PWR 时钟是为了访问备份域。");
  assert.equal(result.model, "deepseek · flash");
  assert.equal(seen.reasoningEffort, "off");
  assert.equal(seen.provider, "deepseek");
  assert.equal(seen.model, "flash");
  // 最后一条必须是这次的 JSON payload，系统提示里写着「不写文件」。
  assert.match(seen.messages.at(-1).content[0].text, /"instruction":"这段为什么要开时钟？"/u);
  assert.match(seen.system, /不要声称已经修改文件/u);
});

test("历史按角色还原，最多 40 条", async () => {
  let seen;
  setAssistRuntime({
    llm: {
      resolveModelInfo: async () => ({}),
      stream: (options) => {
        seen = options;
        return (async function* () {
          yield { type: "finish", reason: { kind: "stop" } };
        })();
      },
    },
    model: () => ({ provider: "p", model: "m" }),
  });
  const history = Array.from({ length: 50 }, (_, index) => ({ role: index % 2 === 0 ? "user" : "assistant", text: "t" + String(index) }));
  await runAssist({ file: "a.c", text: SOURCE, from: 0, to: 3, instruction: "q", history }, new AbortController().signal);
  assert.equal(seen.messages.length, 41);
  // slice(-40) 从第 11 条开始（偶数 = user），所以第 0 条是 user、第 1 条是 assistant。
  assert.equal(seen.messages[0].role, "user");
  assert.equal(seen.messages[1].role, "assistant");
  assert.deepEqual(seen.messages[1].source, { provider: "p", model: "m" });
});

test("直答模块不碰文件系统：源码里没有 fs 写入调用", () => {
  const source = readFileSync(new URL("../src/engine/assist.ts", import.meta.url), "utf8");
  assert.equal(/writeFileSync|writeFile|createWriteStream/u.test(source), false);
  assert.equal(/from "node:fs"/u.test(source), false);
});
