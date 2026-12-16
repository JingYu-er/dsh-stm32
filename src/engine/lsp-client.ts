/**
 * S369：clangd 常驻客户端。
 *
 * 只有一个职责：把编辑器的 LSP 请求转成 clangd 的 JSON-RPC，并把诊断缓存下来。
 * 进程按工程常驻（用户要求），关闭工程/停止语言服务时用 stopLsp 回收。
 */
import { spawn } from "node:child_process";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { statSync } from "node:fs";
import { pathToFileURL, fileURLToPath } from "node:url";
import { dirname, extname } from "node:path";
import { lspStatus } from "./lsp.js";
import { isCoveredByCompileDb, readCompileCoverage, type CompileCoverage } from "./lsp-coverage.js";

type Pending = {
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
};

/** 只放行面板会用到的导航/文档类方法，避免变成任意 RPC 通道。 */
const METHOD_ALLOW =
  /^(textDocument\/(hover|definition|declaration|typeDefinition|implementation|references|documentSymbol|formatting|rangeFormatting|documentHighlight|completion|signatureHelp|rename|prepareRename|codeAction|semanticTokens\/(?:full|range))|workspace\/symbol|codeAction\/resolve)$/u;

class Session {
  readonly root: string;
  private readonly compileCommands: string;
  private coverage: CompileCoverage | null = null;
  private coverageStamp = "";
  ready = false;
  private process: ChildProcessWithoutNullStreams;
  private buffer: Buffer = Buffer.alloc(0);
  private nextId = 1;
  private pending = new Map<number, Pending>();
  private diagnostics = new Map<string, unknown[]>();
  private capabilities: any = {};
  private closed = false;

  constructor(root: string, compileCommands: string, clangdPath: string) {
    this.root = root;
    this.compileCommands = compileCommands;
    const args = ["--background-index", "--log=error"];
    if (compileCommands !== "") args.unshift("--compile-commands-dir=" + dirname(compileCommands));
    this.process = spawn(clangdPath, args, { cwd: root, windowsHide: true });
    this.process.stdout.on("data", (chunk: Buffer) => {
      this.feed(chunk);
    });
    this.process.on("exit", () => {
      this.closed = true;
      this.ready = false;
      for (const [, item] of this.pending) {
        clearTimeout(item.timer);
        item.reject(new Error("clangd 已退出"));
      }
      this.pending.clear();
    });
    void this.request("initialize", {
      processId: null,
      rootUri: pathToFileURL(root).href,
      capabilities: {
        textDocument: { hover: { contentFormat: ["markdown", "plaintext"] }, synchronization: { didSave: false } },
        workspace: { symbol: {} },
      },
      initializationOptions: { clangdFileStatus: true },
    })
      .then((result: any) => {
        /* S398：留下 initialize 的 serverCapabilities —— 语义着色要 legend，代码动作要 resolveProvider。 */
        this.capabilities = result && typeof result === "object" ? result.capabilities ?? {} : {};
        this.notify("initialized", {});
        this.ready = true;
      })
      .catch(() => {});
  }

  private feed(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    for (;;) {
      const head = this.buffer.indexOf("\r\n\r\n");
      if (head < 0) return;
      const match = /Content-Length: (\d+)/iu.exec(this.buffer.slice(0, head).toString("utf8"));
      if (match === null) {
        this.buffer = this.buffer.slice(head + 4);
        continue;
      }
      const length = Number(match[1]);
      const start = head + 4;
      if (this.buffer.length < start + length) return;
      const body = this.buffer.slice(start, start + length).toString("utf8");
      this.buffer = this.buffer.slice(start + length);
      let message: any;
      try {
        message = JSON.parse(body);
      } catch {
        continue;
      }
      const id = Number(message?.id);
      if (Number.isFinite(id) && this.pending.has(id)) {
        const item = this.pending.get(id);
        this.pending.delete(id);
        if (item !== undefined) {
          clearTimeout(item.timer);
          if (message.error !== undefined) item.reject(new Error(String(message.error?.message ?? "LSP 错误")));
          else item.resolve(message.result);
        }
        continue;
      }
      if (message?.method === "textDocument/publishDiagnostics" && typeof message.params?.uri === "string") {
        this.diagnostics.set(message.params.uri, Array.isArray(message.params.diagnostics) ? message.params.diagnostics : []);
        continue;
      }
      if (typeof message?.id === "number" && typeof message?.method === "string") {
        this.send({ jsonrpc: "2.0", id: message.id, result: null });
      }
    }
  }

  private send(payload: unknown): void {
    if (this.closed === true) return;
    const body = JSON.stringify(payload);
    this.process.stdin.write("Content-Length: " + Buffer.byteLength(body) + "\r\n\r\n" + body);
  }

  notify(method: string, params: unknown): void {
    this.send({ jsonrpc: "2.0", method, params });
  }

  request(method: string, params: unknown, timeoutMs = 8000): Promise<unknown> {
    if (this.closed === true) return Promise.reject(new Error("clangd 已退出"));
    const id = this.nextId++;
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error("LSP 请求超时：" + method));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  getCapabilities(): any {
    return this.capabilities;
  }

  listDiagnostics(): Array<{ uri: string; items: unknown[] }> {
    const coverage = this.coverageOf();
    return Array.from(this.diagnostics.entries())
      .filter(([uri]) => coverage === null || isCoveredByCompileDb(coverage, uriToPath(uri)))
      .map(([uri, items]) => ({ uri, items }));
  }

  /** 编译数据库在构建后会更新：按 mtime+大小重读，避免一直用旧覆盖范围。 */
  private coverageOf(): CompileCoverage | null {
    if (this.compileCommands === "") return null;
    try {
      const stat = statSync(this.compileCommands);
      const stamp = String(stat.mtimeMs) + ":" + String(stat.size);
      if (stamp !== this.coverageStamp) {
        this.coverage = readCompileCoverage(this.compileCommands);
        this.coverageStamp = stamp;
      }
      return this.coverage;
    } catch {
      return this.coverage;
    }
  }

  dispose(): void {
    this.closed = true;
    try {
      this.send({ jsonrpc: "2.0", id: this.nextId++, method: "shutdown", params: null });
      this.notify("exit", null);
    } catch {
      /* 进程已退出 */
    }
    try {
      this.process.kill();
    } catch {
      /* 已在退出 */
    }
  }
}

const sessions = new Map<string, Session>();
const docs = new Map<string, number>();

export function uriToPath(uri: string): string {
  try {
    return fileURLToPath(uri);
  } catch {
    return "";
  }
}

function languageOf(filePath: string): string {
  const ext = extname(filePath).toLowerCase();
  return ext === ".cpp" || ext === ".cc" || ext === ".cxx" || ext === ".hpp" || ext === ".hh" ? "cpp" : "c";
}

function ensureSession(projectDir: string): { session?: Session; error?: string } {
  const existing = sessions.get(projectDir);
  if (existing !== undefined) return { session: existing };
  const status = lspStatus(projectDir);
  if (status.clangd.available !== true || status.clangd.path === "") {
    return { error: "clangd 未安装：先点「安装 clangd」或按提示装一次" };
  }
  const session = new Session(projectDir, status.compileCommands.path, status.clangd.path);
  sessions.set(projectDir, session);
  return { session };
}

/** 面板每次请求都带最新全文，这里按 uri 做一次 didOpen / didChange。 */
function syncDocument(session: Session, uri: string, filePath: string, text: string): void {
  const version = (docs.get(uri) ?? 0) + 1;
  if (version === 1) {
    session.notify("textDocument/didOpen", {
      textDocument: { uri, languageId: languageOf(filePath), version, text },
    });
  } else {
    session.notify("textDocument/didChange", { textDocument: { uri, version }, contentChanges: [{ text }] });
  }
  docs.set(uri, version);
}

export async function lspRequest(
  projectDir: string,
  method: string,
  params: Record<string, unknown>,
  text?: string,
): Promise<{ ok: true; result: unknown } | { ok: false; error: string }> {
  if (METHOD_ALLOW.test(method) !== true) return { ok: false, error: "不支持的 LSP 方法：" + method };
  const ensured = ensureSession(projectDir);
  if (ensured.session === undefined) return { ok: false, error: ensured.error ?? "clangd 未就绪" };
  const session = ensured.session;
  const document = params.textDocument;
  const uri =
    typeof document === "object" && document !== null && typeof (document as { uri?: unknown }).uri === "string"
      ? String((document as { uri: string }).uri)
      : "";
  if (uri !== "" && typeof text === "string") {
    const filePath = uriToPath(uri);
    try {
      syncDocument(session, uri, filePath, text);
    } catch {
      /* 同步失败就让请求自己报错 */
    }
  }
  try {
    const result = await session.request(method, params);
    return { ok: true, result };
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) };
  }
}

export function stopLsp(projectDir: string): { ok: boolean } {
  const session = sessions.get(projectDir);
  if (session === undefined) return { ok: true };
  session.dispose();
  sessions.delete(projectDir);
  return { ok: true };
}

export function lspDiagnostics(projectDir: string): Array<{ uri: string; items: unknown[] }> {
  const session = sessions.get(projectDir);
  return session === undefined ? [] : session.listDiagnostics();
}

/** S398：把面板要用的服务端能力整理成稳定形状（没有会话/未初始化时返回空能力）。 */
export function lspServerCapabilities(projectDir: string): {
  semanticTokensLegend: { tokenTypes: string[]; tokenModifiers: string[] } | null;
  codeActionResolve: boolean;
} {
  const session = sessions.get(projectDir);
  const caps = session === undefined ? {} : session.getCapabilities();
  const st = caps && typeof caps === "object" ? caps.semanticTokensProvider : undefined;
  const legend =
    st && typeof st === "object" && st.legend && Array.isArray(st.legend.tokenTypes)
      ? {
          tokenTypes: st.legend.tokenTypes.map((item: unknown) => String(item)),
          tokenModifiers: Array.isArray(st.legend.tokenModifiers)
            ? st.legend.tokenModifiers.map((item: unknown) => String(item))
            : [],
        }
      : null;
  const ca = caps && typeof caps === "object" ? caps.codeActionProvider : undefined;
  const resolve = ca && typeof ca === "object" && ca.resolveProvider === true;
  return { semanticTokensLegend: legend, codeActionResolve: resolve === true };
}
