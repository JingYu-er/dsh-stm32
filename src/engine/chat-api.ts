/**
 * 会话聊天接口（S242）：面板右栏要与当前会话共用同一条历史。
 *
 * 宿主给 conversation.view 既不给会话 id、也不给自带输入框，所以视图无法内嵌宿主的对话本身。
 * 能做的是共用历史：GET 走宿主留给这条会话的事件日志，POST 走同一个 agent 的 followup ——
 * 正是输入框自己走的那条路。因此右栏与对话页读写的是一条历史，不是两份。
 */

/** 会话 id 是宿主发的不透明串，做个形状校验，别把垃圾塞进 inbox。 */
const SESSION_ID = /^[A-Za-z0-9_-][A-Za-z0-9_.:-]{3,127}$/;

/** 输入框一次只发一条消息；上限挡住误粘进来的文件。 */
const MAX_TEXT = 8000;

/** 右栏要的是尾部，不是归档：长会话不能变成超长响应。 */
const MAX_EVENTS = 80;

/** 一条消息整条显示；一个工具密集的回合不许把别的挤掉。 */
const MAX_EVENT_TEXT = 4000;

/** 一个思考块保留多少。 */
const MAX_PART_TEXT = 2000;

/** 一次工具调用的参数保留多少。 */
const MAX_TOOL_TEXT = 500;

export interface ChatPart {
  kind: "text" | "reasoning" | "tool";
  text: string;
  name?: string;
}

export interface ChatStep {
  seq: number;
  step: number;
  parts: ChatPart[];
}

export interface ChatMessage {
  seq: number;
  role: "user" | "assistant";
  text: string;
  steps?: ChatStep[];
}

/** 宿主 half 读不到时的说明；undefined 表示根本没有这个服务，两者不能混为一谈。 */
export interface ChatMiss {
  readonly miss: string;
}

export interface ChatPrompt {
  send: (text: string) => Promise<{ ok: boolean; error?: string }>;
}

export interface ChatDeps {
  eventsFor?: (sessionId: string) => readonly unknown[] | ChatMiss | undefined;
  promptFor?: (sessionId: string) => ChatPrompt | ChatMiss | undefined;
}

export interface ChatResult {
  status: number;
  body: unknown;
}

function isMiss(value: unknown): value is ChatMiss {
  return value !== null && typeof value === "object" && typeof (value as { miss?: unknown }).miss === "string";
}

function fail(status: number, code: string, message: string): ChatResult {
  return { status, body: { ok: false, error: { code, message } } };
}

function parseBody(body: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(body === "" ? "{}" : body);
    return parsed !== null && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch {
    return undefined;
  }
}

/** 宿主自己注入的上下文（提醒、时钟、批量规则）不是人说的话，右栏不画。 */
function isInjected(data: unknown): boolean {
  if (data === null || typeof data !== "object") return false;
  const source = (data as { source?: { kind?: unknown } }).source;
  const kind = source !== null && typeof source === "object" ? source.kind : undefined;
  return kind !== undefined && kind !== "user";
}

function clip(text: string, limit: number): string {
  return text.length > limit ? text.slice(0, limit) + "…" : text;
}

function partOf(block: unknown): ChatPart | undefined {
  if (block === null || typeof block !== "object") return undefined;
  const record = block as { type?: unknown; text?: unknown; name?: unknown; arguments?: unknown };
  if (record.type === "tool-call") {
    const name = typeof record.name === "string" && record.name !== "" ? record.name : "tool";
    let body = "";
    try {
      body = typeof record.arguments === "string" ? record.arguments : JSON.stringify(record.arguments ?? "");
    } catch {
      body = "";
    }
    const text = clip(body, MAX_TOOL_TEXT);
    return text === "" ? { kind: "tool", text: "", name } : { kind: "tool", text, name };
  }
  if (record.type === "reasoning" && typeof record.text === "string") {
    return { kind: "reasoning", text: clip(record.text, MAX_PART_TEXT) };
  }
  if (record.type === "text" && typeof record.text === "string") {
    return { kind: "text", text: record.text };
  }
  return undefined;
}

/** 一段内容里的纯文本；结构不对就当空串，不让投影抛错。 */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const block of content) {
    if (block === null || typeof block !== "object") continue;
    const record = block as { type?: unknown; text?: unknown };
    if (record.type === "text" && typeof record.text === "string") parts.push(record.text);
  }
  return parts.join("");
}

/**
 * 把会话事件日志投影成右栏要画的消息。
 *
 * 只用两个消息事件：user/message 本身就是 data，assistant/message 把消息包在 data.message 下。
 * 增量与生命周期事件丢掉；助手消息保留思考与工具调用作为 parts，右栏按对话页的方式折叠，
 * 而不是把整段思考当正文糊上去。
 */
export function projectChatEvents(raw: readonly unknown[]): ChatMessage[] {
  const messages: ChatMessage[] = [];
  // 一个回合会跑很多 step，每个 step 只有思考与工具调用，正文几乎都在最后一步。
  // 按回合聚合成一条消息，右栏才不会把同一句话拆成几十行折叠。
  let open: ChatMessage | undefined;
  let openTurn: unknown = undefined;
  const close = (): void => {
    if (open === undefined) return;
    const hasText = open.text !== "";
    const hasSteps = open.steps !== undefined && open.steps.length > 0;
    if (hasText || hasSteps) messages.push(open);
    open = undefined;
    openTurn = undefined;
  };

  for (let index = 0; index < raw.length; index += 1) {
    const event = raw[index] as { type?: unknown; seq?: unknown; data?: unknown } | null;
    if (event === null || typeof event !== "object") continue;
    const seq = typeof event.seq === "number" ? event.seq : index;
    const data = event.data as { content?: unknown; turn?: unknown; step?: unknown; message?: { content?: unknown } } | undefined;

    if (event.type === "user/message") {
      if (isInjected(data)) continue;
      close();
      const text = clip(textOf(data?.content ?? data).trim(), MAX_EVENT_TEXT);
      if (text !== "") messages.push({ seq, role: "user", text });
      continue;
    }
    if (event.type !== "assistant/message") continue;

    const turn = data?.turn ?? null;
    if (open !== undefined && turn !== openTurn) close();
    if (open === undefined) {
      open = { seq, role: "assistant", text: "" };
      openTurn = turn;
    }

    const content = data?.message?.content;
    const body = textOf(content).trim();
    if (body !== "") open.text = open.text === "" ? clip(body, MAX_EVENT_TEXT) : open.text + "\n\n" + clip(body, MAX_EVENT_TEXT);

    if (Array.isArray(content)) {
      const parts: ChatPart[] = [];
      for (const block of content) {
        const part = partOf(block);
        // 正文已经进 text，parts 只留思考与工具调用，否则同一段话会画两遍。
        if (part !== undefined && part.kind !== "text") parts.push(part);
      }
      if (parts.length > 0) {
        const step = typeof data?.step === "number" ? data.step : (open.steps?.length ?? 0) + 1;
        if (open.steps === undefined) open.steps = [];
        open.steps.push({ seq, step, parts });
      }
    }
  }
  close();

  // 太长就只留最近的：右栏是看最新进展的地方，不是归档。
  return messages.length > MAX_EVENTS ? messages.slice(messages.length - MAX_EVENTS) : messages;
}

function eventsRoute(query: string, deps: ChatDeps): ChatResult {
  const search = new URLSearchParams(query);
  const sessionId = search.get("sessionId") ?? "";
  if (!SESSION_ID.test(sessionId)) {
    return fail(400, "chat.session", "先选一个会话：右栏需要会话 id 才能读同一条历史。");
  }
  // undefined 不是「空历史」，而是宿主那一半够不到日志；报成空历史会和「还没说过话」混为一谈。
  const raw = deps.eventsFor?.(sessionId);
  if (raw === undefined) {
    return fail(503, "chat.unbound", "宿主这一半读不到会话日志：装好新版本后重启 DSH。");
  }
  if (isMiss(raw)) return fail(503, "chat.unbound", raw.miss);
  // 拿到的不是数组就等于没拿到：宁可报「读不到」，也不把空历史当成「还没说过话」。
  if (!Array.isArray(raw)) return fail(503, "chat.unbound", "宿主返回的会话日志不是事件列表：重启一次 DSH 再试。");
  return { status: 200, body: { ok: true, sessionId, messages: projectChatEvents(raw) } };
}

/**
 * 两条路由：POST /send 把问题交给会话并说明收没收；GET /events 把那条会话读回来。
 * 拒收时带上原因，右栏才能把字留在输入框里，而不是假装发出去了。
 */
export async function handleChatApi(input: {
  method: string;
  route: string;
  query?: string;
  body?: string;
  deps?: ChatDeps;
}): Promise<ChatResult> {
  const deps = input.deps ?? {};
  const method = input.method.toUpperCase();
  const route = input.route;
  if (route === "/events") {
    if (method !== "GET") return fail(405, "chat.method", "GET /chat/events。");
    return eventsRoute(input.query ?? "", deps);
  }
  if (route !== "/send") return fail(404, "chat.unknown", "没有这个聊天接口：" + route);
  if (method !== "POST") return fail(405, "chat.method", "POST /chat/send。");

  const record = parseBody(input.body ?? "");
  if (record === undefined) return fail(400, "chat.json", "请求体不是 JSON。");
  const sessionId = typeof record.sessionId === "string" ? record.sessionId : "";
  const text = typeof record.text === "string" ? record.text.trim() : "";
  if (!SESSION_ID.test(sessionId)) return fail(400, "chat.session", "先选一个会话：右栏需要会话 id。");
  if (text === "") return fail(400, "chat.empty", "先写一句话再发送。");
  if (text.length > MAX_TEXT) return fail(413, "chat.too-long", "一条消息不要超过 " + MAX_TEXT + " 字。");

  const prompt = deps.promptFor?.(sessionId);
  if (prompt === undefined) {
    return fail(503, "chat.unavailable", "这条会话现在没有挂在这个窗口里：先切过去一次再发。");
  }
  if (isMiss(prompt)) return fail(503, "chat.unavailable", prompt.miss);
  const result = await prompt.send(text);
  if (!result.ok) return fail(409, "chat.send", result.error ?? "会话拒收了这条消息。");
  return { status: 200, body: { ok: true } };
}
