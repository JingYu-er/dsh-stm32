/**
 * Monitor 流程的工程级持久化：保存到 <project>/.dsh-stm32/flow.json。
 * 文档带版本号：v1 顶层 nodes/edges，v2 封装 nodes/edges，v3 增加 definitions（可复用子流程）。
 * 写入采用临时文件 + 原子替换并保留 .bak。
 */

import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createHash } from "node:crypto";

export const PROJECT_FLOW_VERSION = 3;
export const PROJECT_FLOW_MAX_BYTES = 2 * 1024 * 1024;
export const PROJECT_FLOW_MAX_NODES = 500;
export const PROJECT_FLOW_MAX_EDGES = 2000;
export const PROJECT_FLOW_MAX_DEFINITIONS = 64;
export const PROJECT_FLOW_MAX_DEFINITION_NODES = 200;
export const PROJECT_FLOW_MAX_DEFINITION_EDGES = 800;

export interface ProjectFlowNode {
  id: string;
  type: string;
  x: number;
  y: number;
  label?: string;
  config?: Record<string, unknown>;
  width?: number;
  height?: number;
}

export interface ProjectFlowEdge {
  id: string;
  from: { nodeId: string; port: string };
  to: { nodeId: string; port: string };
}

export interface ProjectFlowPort {
  id: string;
  name: string;
  type: "number" | "boolean" | "string" | "any";
}

export interface ProjectFlowParam {
  name: string;
  label: string;
  type: "number" | "boolean" | "string";
  default: number | boolean | string;
}

/** 可复用模块定义。接口是持久化契约，内部连线只引用本定义内的节点。 */
export interface ProjectFlowDefinition {
  id: string;
  name: string;
  description?: string;
  inputs: ProjectFlowPort[];
  outputs: ProjectFlowPort[];
  params: ProjectFlowParam[];
  nodes: ProjectFlowNode[];
  edges: ProjectFlowEdge[];
}

export interface ProjectFlow {
  nodes: ProjectFlowNode[];
  edges: ProjectFlowEdge[];
  definitions: ProjectFlowDefinition[];
}

export interface ProjectFlowDocument {
  version: number;
  savedAt: string;
  flow: ProjectFlow;
}

export interface ProjectFlowReadResult {
  exists: boolean;
  document: ProjectFlowDocument | null;
  migrated: boolean;
  error: string;
  path: string;
  /** 当前持久化文档的并发版本；文件不存在时为空。 */
  revision: string;
}

export interface ProjectFlowWriteResult {
  ok: boolean;
  document?: ProjectFlowDocument;
  error?: string;
  path?: string;
  conflict?: boolean;
  revision?: string;
}

/** 文档含 savedAt 与 node:crypto 摘要，每次成功保存都得到新版本。 */
export function projectFlowRevision(document: ProjectFlowDocument): string {
  return createHash("sha256").update(JSON.stringify(document)).digest("hex");
}

export function projectFlowPath(projectDir: string): string {
  return join(projectDir, ".dsh-stm32", "flow.json");
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function normalizePortList(raw: unknown, label: "输入" | "输出"): ProjectFlowPort[] {
  if (!Array.isArray(raw)) return [];
  const ports: ProjectFlowPort[] = [];
  const taken = new Set<string>();
  for (const item of raw) {
    const port = asRecord(item);
    if (port === null || ports.length >= 64) continue;
    const id = typeof port["id"] === "string" ? port["id"].trim() : "";
    const name = typeof port["name"] === "string" ? port["name"].trim() : "";
    if (id === "" || id.length > 64 || name === "" || name.length > 80 || taken.has(id)) continue;
    const kind = typeof port["type"] === "string" ? port["type"] : "any";
    const type: ProjectFlowPort["type"] = kind === "number" || kind === "boolean" || kind === "string" ? kind : "any";
    taken.add(id);
    ports.push({ id, name, type });
  }
  return ports;
}

function normalizeParams(raw: unknown): ProjectFlowParam[] {
  if (!Array.isArray(raw)) return [];
  const params: ProjectFlowParam[] = [];
  const taken = new Set<string>();
  for (const item of raw) {
    const param = asRecord(item);
    if (param === null || params.length >= 32) continue;
    const name = typeof param["name"] === "string" ? param["name"].trim() : "";
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(name) || taken.has(name)) continue;
    const type = param["type"] === "boolean" || param["type"] === "string" ? param["type"] : "number";
    let value: number | boolean | string;
    if (type === "boolean") value = param["default"] === true;
    else if (type === "string") value = typeof param["default"] === "string" ? String(param["default"]).slice(0, 256) : "";
    else value = Number.isFinite(Number(param["default"])) ? Number(param["default"]) : 0;
    const label = typeof param["label"] === "string" && param["label"].trim() !== "" ? param["label"].trim().slice(0, 80) : name;
    taken.add(name);
    params.push({ name, label, type, default: value });
  }
  return params;
}

function normalizeFlow(raw: unknown): { flow: ProjectFlow | null; error: string } {
  const source = asRecord(raw);
  if (source === null) return { flow: null, error: "流程文件格式无效：缺少 flow 对象" };
  const rawNodes = Array.isArray(source["nodes"]) ? source["nodes"] : null;
  const rawEdges = Array.isArray(source["edges"]) ? source["edges"] : null;
  if (rawNodes === null || rawEdges === null) return { flow: null, error: "流程文件格式无效：nodes/edges 必须是数组" };
  if (rawNodes.length > PROJECT_FLOW_MAX_NODES) return { flow: null, error: "流程节点过多（最多 " + PROJECT_FLOW_MAX_NODES + " 个）" };
  if (rawEdges.length > PROJECT_FLOW_MAX_EDGES) return { flow: null, error: "流程连线过多（最多 " + PROJECT_FLOW_MAX_EDGES + " 条）" };
  const nodes: ProjectFlowNode[] = [];
  const nodeIds = new Set<string>();
  for (const item of rawNodes) {
    const node = asRecord(item);
    if (node === null) continue;
    const id = typeof node["id"] === "string" ? node["id"].trim() : "";
    const type = typeof node["type"] === "string" ? node["type"].trim() : "";
    const x = Number(node["x"]);
    const y = Number(node["y"]);
    if (id === "" || type === "" || id.length > 128 || !Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (nodeIds.has(id)) continue;
    nodeIds.add(id);
    const config = asRecord(node["config"]);
    const itemOut: ProjectFlowNode = {
      id,
      type: type.length > 64 ? type.slice(0, 64) : type,
      x: Math.round(x),
      y: Math.round(y),
      label: typeof node["label"] === "string" ? node["label"] : "",
      config: config === null ? {} : config,
      ...(Number.isFinite(Number(node["width"]))
        ? { width: Math.min(640, Math.max(120, Math.round(Number(node["width"])))) }
        : {}),
      ...(Number.isFinite(Number(node["height"]))
        ? { height: Math.min(640, Math.max(60, Math.round(Number(node["height"])))) }
        : {}),
    };
    nodes.push(itemOut);
  }
  const edges: ProjectFlowEdge[] = [];
  const edgeIds = new Set<string>();
  for (const item of rawEdges) {
    const edge = asRecord(item);
    const from = asRecord(edge?.["from"]);
    const to = asRecord(edge?.["to"]);
    if (edge === null || from === null || to === null || edge === undefined) continue;
    const id = typeof edge["id"] === "string" ? edge["id"].trim() : "";
    const fromNode = typeof from["nodeId"] === "string" ? from["nodeId"] : "";
    const fromPort = typeof from["port"] === "string" ? from["port"] : "";
    const toNode = typeof to["nodeId"] === "string" ? to["nodeId"] : "";
    const toPort = typeof to["port"] === "string" ? to["port"] : "";
    if (id === "" || edgeIds.has(id)) continue;
    if (!nodeIds.has(fromNode) || !nodeIds.has(toNode)) continue;
    if (fromPort === "" || toPort === "") continue;
    edgeIds.add(id);
    edges.push({ id, from: { nodeId: fromNode, port: fromPort }, to: { nodeId: toNode, port: toPort } });
  }
  const definitions: ProjectFlowDefinition[] = [];
  const definitionIds = new Set<string>();
  const rawDefinitions = Array.isArray(source["definitions"]) ? source["definitions"] : [];
  for (const item of rawDefinitions) {
    if (definitions.length >= PROJECT_FLOW_MAX_DEFINITIONS) break;
    const definition = asRecord(item);
    if (definition === null) continue;
    const id = typeof definition["id"] === "string" ? definition["id"].trim() : "";
    const name = typeof definition["name"] === "string" ? definition["name"].trim().slice(0, 120) : "";
    if (!/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(id) || name === "" || definitionIds.has(id)) continue;
    const rawInnerNodes = Array.isArray(definition["nodes"]) ? definition["nodes"] : [];
    const rawInnerEdges = Array.isArray(definition["edges"]) ? definition["edges"] : [];
    if (rawInnerNodes.length > PROJECT_FLOW_MAX_DEFINITION_NODES || rawInnerEdges.length > PROJECT_FLOW_MAX_DEFINITION_EDGES) continue;
    const inner = normalizeFlow({ nodes: rawInnerNodes, edges: rawInnerEdges });
    if (inner.flow === null) continue;
    const description = typeof definition["description"] === "string" ? definition["description"].slice(0, 1000) : "";
    const out: ProjectFlowDefinition = {
      id,
      name,
      ...(description !== "" ? { description } : {}),
      inputs: normalizePortList(definition["inputs"], "输入"),
      outputs: normalizePortList(definition["outputs"], "输出"),
      params: normalizeParams(definition["params"]),
      nodes: inner.flow.nodes,
      edges: inner.flow.edges,
    };
    definitionIds.add(id);
    definitions.push(out);
  }
  return { flow: { nodes, edges, definitions }, error: "" };
}

/**
 * 把旧版流程文档迁移到当前版本。
 * v1（历史格式）：{ version: 1, nodes, edges }，也可能没有 version 字段。
 * v2：{ version: 2, savedAt, flow: { nodes, edges } }。
 * v3（当前格式）：v2 基础上升级 flow.definitions 可复用模块定义。
 */
export function migrateProjectFlow(raw: unknown, savedAt?: string): { document: ProjectFlowDocument | null; migrated: boolean; error: string } {
  const source = asRecord(raw);
  if (source === null) return { document: null, migrated: false, error: "流程文件不是 JSON 对象" };
  const declared = source["version"];
  const version = Number.isInteger(declared) ? Number(declared) : 1;
  if (version > PROJECT_FLOW_VERSION) {
    return { document: null, migrated: false, error: "流程文件版本 " + String(version) + " 高于当前支持的版本 " + String(PROJECT_FLOW_VERSION) + "，请升级插件" };
  }
  const rawFlow = source["flow"] !== undefined ? source["flow"] : { nodes: source["nodes"], edges: source["edges"] };
  const normalized = normalizeFlow(rawFlow);
  if (normalized.flow === null) return { document: null, migrated: false, error: normalized.error };
  const document: ProjectFlowDocument = {
    version: PROJECT_FLOW_VERSION,
    savedAt: typeof source["savedAt"] === "string" && source["savedAt"] !== "" ? source["savedAt"] : (savedAt ?? new Date().toISOString()),
    flow: normalized.flow,
  };
  return { document, migrated: version < PROJECT_FLOW_VERSION, error: "" };
}

export function readProjectFlow(projectDir: string): ProjectFlowReadResult {
  const path = projectFlowPath(projectDir);
  if (!existsSync(path)) return { exists: false, document: null, migrated: false, error: "", path, revision: "" };
  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as unknown;
    const migrated = migrateProjectFlow(raw);
    return {
      exists: true,
      document: migrated.document,
      migrated: migrated.migrated,
      error: migrated.error,
      path,
      revision: migrated.document === null ? "" : projectFlowRevision(migrated.document),
    };
  } catch (error) {
    return { exists: true, document: null, migrated: false, error: "读取流程文件失败：" + (error instanceof Error ? error.message : String(error)), path, revision: "" };
  }
}

export function writeProjectFlow(projectDir: string, rawFlow: unknown, options?: { expectedRevision?: string }): ProjectFlowWriteResult {
  const expected = typeof options?.expectedRevision === "string" ? options.expectedRevision : null;
  if (expected !== null) {
    const current = readProjectFlow(projectDir);
    if (current.exists && current.document === null) return { ok: false, error: current.error || "当前画布文档损坏，无法安全写入", conflict: true };
    const actual = current.exists ? current.revision : "";
    if (actual !== expected) {
      return {
        ok: false,
        conflict: true,
        revision: actual,
        error: "画布已被其他修改更新，当前 revision 已过期；请重新读取画布后再操作",
      };
    }
  }
  const normalized = normalizeFlow(rawFlow);
  if (normalized.flow === null) return { ok: false, error: normalized.error };
  const document: ProjectFlowDocument = {
    version: PROJECT_FLOW_VERSION,
    savedAt: new Date().toISOString(),
    flow: normalized.flow,
  };
  const text = JSON.stringify(document, null, 2) + "\n";
  if (Buffer.byteLength(text, "utf8") > PROJECT_FLOW_MAX_BYTES) {
    return { ok: false, error: "流程文件超过 " + String(PROJECT_FLOW_MAX_BYTES) + " 字节上限" };
  }
  const dir = join(projectDir, ".dsh-stm32");
  const path = projectFlowPath(projectDir);
  const temp = path + ".tmp-" + String(process.pid) + "-" + String(Date.now());
  try {
    mkdirSync(dir, { recursive: true });
    if (existsSync(path)) {
      try {
        copyFileSync(path, path + ".bak");
      } catch {
        /* 备份失败不阻断保存 */
      }
    }
    writeFileSync(temp, text, "utf8");
    try {
      renameSync(temp, path);
    } catch {
      rmSync(path, { force: true });
      renameSync(temp, path);
    }
    return { ok: true, document, path, revision: projectFlowRevision(document) };
  } catch (error) {
    try {
      rmSync(temp, { force: true });
    } catch {
      /* 清理临时文件失败忽略 */
    }
    return { ok: false, error: "写入流程文件失败：" + (error instanceof Error ? error.message : String(error)) };
  }
}
