/**
 * 把 web-api 的分发器接到宿主的 webServer 服务上。
 *
 * 这一层刻意只做四件事：拼 URL、读请求体、调分发给、写 JSON 响应。
 * 参数校验、配置读写、探测、安装调度全在 web-api.ts 里，那边可以离线单测。
 *
 * 注册是"锦上添花"的层：宿主没组合 webServer 服务（例如纯 CLI 组合）时直接跳过，
 * 工具与斜杠命令照常可用。
 */
import { EVENT_STREAM_PATH, WAVE_STREAM_PATH, STATIC_PATH, handleWebApi, openEventStream, openWaveStream, WEB_API_PATHS, } from "./web-api.js";
import { readStaticFile, staticMissAnswer } from "./static-files.js";
/** 请求体上限：面板最大的请求是配置对象，1 MB 已经非常宽松。 */
const MAX_BODY_BYTES = 1_000_000;
const chatServices = {};
function rememberChatServices(scope) {
    if (scope === null || typeof scope !== "object")
        return;
    const get = scope.get;
    if (typeof get !== "function")
        return;
    for (const name of ["sessions", "agents"]) {
        try {
            const service = get.call(scope, name);
            if (service !== undefined && service !== null)
                chatServices[name] = service;
        }
        catch {
            // 服务可能还没就绪：下次再试。
        }
    }
}
/** 会话 id 在同一个窗口里有两种写法，两种都试；DOM 读到的那个优先。 */
function idCandidates(sessionId) {
    return [
        sessionId,
        sessionId.startsWith("session-") ? sessionId.slice("session-".length) : "session-" + sessionId,
    ];
}
const CHAT_MISS_SESSIONS = "这一版够不到宿主的会话表（没有 sessions 服务）：重启 DSH 后新宿主侧才生效。";
const CHAT_MISS_AGENTS = "这一版够不到宿主的 agent 表（没有 agents 服务）：重启 DSH 后新宿主侧才生效。";
function chatDeps() {
    return {
        eventsFor: (sessionId) => {
            const sessions = chatServices.sessions;
            if (sessions === undefined)
                return { miss: CHAT_MISS_SESSIONS };
            for (const id of idCandidates(sessionId)) {
                try {
                    const live = sessions.get?.(id);
                    if (live === undefined || live === null)
                        continue;
                    if (typeof live.snapshotEvents !== "function") {
                        return { miss: "会话 " + id + " 没有暴露事件日志：重启 DSH 后新宿主侧才生效。" };
                    }
                    return live.snapshotEvents();
                }
                catch {
                    // 换个写法再试。
                }
            }
            return { miss: "这个窗口里没有与 " + sessionId + " 对应的活会话：先切过去一次，再发。" };
        },
        promptFor: (sessionId) => {
            const agents = chatServices.agents;
            if (agents === undefined)
                return { miss: CHAT_MISS_AGENTS };
            for (const id of idCandidates(sessionId)) {
                let found;
                try {
                    found = agents.get?.(id);
                }
                catch {
                    found = undefined;
                }
                if (found === undefined || found === null)
                    continue;
                const followup = found.followup;
                if (typeof followup !== "function")
                    continue;
                const send = followup.bind(found);
                return {
                    send: async (text) => {
                        try {
                            // 一条完整消息：role 必须带上。store 在下次加载时校验 data.role，缺了会让整条会话读不出来。
                            send({ role: "user", content: [{ type: "text", text }], source: { kind: "user" } });
                            return { ok: true };
                        }
                        catch (error) {
                            return { ok: false, error: error instanceof Error ? error.message : String(error) };
                        }
                    },
                };
            }
            return { miss: "这个窗口里没有挂着 " + sessionId + " 的 agent：先把那条会话切过来一次，再发。" };
        },
    };
}
function readBody(request) {
    return new Promise((resolve) => {
        let text = "";
        let done = false;
        const finish = (value) => {
            if (done)
                return;
            done = true;
            resolve(value);
        };
        if (typeof request.on !== "function") {
            finish("");
            return;
        }
        request.on("data", (chunk) => {
            text += String(chunk);
            if (text.length > MAX_BODY_BYTES) {
                text = text.slice(0, MAX_BODY_BYTES);
                finish(text);
            }
        });
        request.on("end", () => finish(text));
        request.on("error", () => finish(text));
    });
}
function parseUrl(rawUrl) {
    const url = typeof rawUrl === "string" && rawUrl !== "" ? rawUrl : "/";
    try {
        const parsed = new URL(url, "http://127.0.0.1");
        const query = {};
        parsed.searchParams.forEach((value, key) => {
            query[key] = value;
        });
        return { path: parsed.pathname, query };
    }
    catch {
        return { path: url, query: {} };
    }
}
/** 静态文件（S249）：二进制走自己的头，别让 JSON 那条路掺进来。 */
function sendBytes(response, status, body, contentType) {
    if (typeof response.writeHead === "function") {
        response.writeHead(status, {
            "content-type": contentType,
            /* 插件升级后文件名不变、内容变，缓存住就是老代码，所以不让长缓存。 */
            "cache-control": "no-cache",
            "content-length": body.length,
        });
    }
    if (typeof response.end === "function")
        response.end(body);
}
function send(response, status, body) {
    const text = JSON.stringify(body);
    if (typeof response.writeHead === "function") {
        response.writeHead(status, {
            "content-type": "application/json; charset=utf-8",
            "cache-control": "no-store",
            "content-length": Buffer.byteLength(text),
        });
    }
    if (typeof response.end === "function")
        response.end(text);
}
export function registerWebRoutes(ctx) {
    if (typeof ctx.inject !== "function")
        return;
    ctx.inject(["webServer"], (scope) => {
        const server = scope.get("webServer");
        const subprocess = scope.get("subprocess");
        if (server === undefined || server === null || typeof server.register !== "function")
            return;
        if (subprocess === undefined || subprocess === null)
            return;
        rememberChatServices(scope);
        try {
            // 聊天服务不在 inject 列表里（缺了也要能用），这里单独问一次。
            scope.inject?.(["sessions", "agents"], (child) => {
                rememberChatServices(child);
            });
        }
        catch {
            // 宿主没有这两个服务：右栏会说明读不到，插件其余部分照常。
        }
        const deps = { subprocess, chat: chatDeps() };
        for (const path of WEB_API_PATHS) {
            if (path === STATIC_PATH) {
                /* 静态文件是一条 exact 路由 + query 带路径：不依赖 prefix 路由的宿主支持（S249）。 */
                server.register({
                    kind: "exact",
                    path,
                    handler: (request, response) => {
                        const url = parseUrl(request?.url);
                        const file = readStaticFile(String(url.query.path ?? ""));
                        if ("miss" in file) {
                            const answer = staticMissAnswer(file.miss);
                            send(response, answer.status, { ok: false, error: answer.message });
                            return;
                        }
                        sendBytes(response, 200, file.body, file.contentType);
                    },
                });
                continue;
            }
            if (path === EVENT_STREAM_PATH) {
                // 事件流是长连接，直接写原始 response；响应头与心跳都在 openEventStream 里。
                server.register({
                    kind: "exact",
                    path,
                    handler: (request, response) => {
                        const url = parseUrl(request?.url);
                        const since = Number(url.query.since ?? "0");
                        const session = typeof url.query.session === "string" ? url.query.session : "";
                        openEventStream(request, response, {
                            since: Number.isFinite(since) ? since : 0,
                            session,
                        });
                    },
                });
                continue;
            }
            if (path === WAVE_STREAM_PATH) {
                // 波形流也是长连接：按 dt 推增量帧，响应头与心跳在 openWaveStream 里。
                server.register({
                    kind: "exact",
                    path,
                    handler: (request, response) => {
                        const url = parseUrl(request?.url);
                        const dt = Number(url.query.dt ?? "50");
                        const source = String(url.query.source ?? "serial");
                        const protocol = typeof url.query.protocol === "string" ? url.query.protocol : "";
                        const since = Number(url.query.since ?? "0");
                        openWaveStream(request, response, { dt: Number.isFinite(dt) ? dt : 50, source, protocol, since: Number.isFinite(since) ? since : 0 });
                    },
                });
                continue;
            }
            server.register({
                kind: "exact",
                path,
                handler: async (request, response) => {
                    const url = parseUrl(request?.url);
                    const body = request?.method === "GET" ? "" : await readBody(request);
                    try {
                        const result = await handleWebApi({
                            method: String(request?.method ?? "GET"),
                            path: url.path,
                            query: url.query,
                            body,
                            deps,
                        });
                        send(response, result.status, result.body);
                    }
                    catch (error) {
                        const message = error instanceof Error ? error.message : String(error);
                        send(response, 500, { ok: false, error: "面板接口异常：" + message });
                    }
                },
            });
        }
    });
}
