/**
 * `dsh-stm32.conf`：工程与工作区的自描述文件（S81）。
 *
 * 两处同名文件、两种用途：
 * - 工程根：记录检测这个工程需要的最小事实（型号、.ioc、构建配置名）。
 * - 工作区根：记录这个工作区里有哪些工程，供面板的工程选择器用。
 *
 * 格式是有意的极简 `key=value`：一行一条、`#` 开头是注释、`project=` 可重复。
 * 不用 JSON——这个文件会被人手工改，多一行缩进就多一种改坏的方式。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, statSync, writeFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";

/** 两个位置用同一个文件名。 */
export const CONF_FILE_NAME = "dsh-stm32.conf";
/** 工程身份只认插件自己的清单，不依赖 HAL / CubeMX / KiCad 或任何厂商工具链的文件。 */
export const PROJECT_MARKER_REL = ".dsh-stm32/project.json";
export const PROJECT_MARKER_KIND = "dsh-stm32.project";
const PROJECT_MARKER_SCHEMA = 1;

/**
 * 工作区索引的规范位置（S128）。
 *
 * 索引与工程描述都是 `key=value`，放在同一个文件里就必然出现「这一行属于谁」的歧义；
 * 从 S128 起索引单独放 `<工作区>/.dsh-stm32/workspace.conf`，工程根的
 * `dsh-stm32.conf` 只写工程描述。旧位置仍可读，由 `planLayoutFix()` 迁移。
 */
export const WORKSPACE_CONF_REL = ".dsh-stm32/workspace.conf";

/** 解析后的一对：单值键与可重复键。 */
export interface ConfDocument {
  readonly path: string;
  readonly single: Map<string, string>;
  readonly multi: Map<string, string[]>;
}

/** 工作区索引里的一条工程。 */
export interface WorkspaceProject {
  readonly name: string;
  /** 绝对路径（相对路径按工作区根解析）。 */
  readonly dir: string;
  /** 目录是否真的存在；不存在时面板标灰，不删记录。 */
  readonly exists: boolean;
}

export interface ProjectMarker {
  readonly schema: 1;
  readonly kind: typeof PROJECT_MARKER_KIND;
  readonly name: string;
  readonly createdAt: string;
}

/** 读工程清单；不存在、JSON 损坏、不是本项目类型都返回 null。 */
export function readProjectMarker(projectDir: string): ProjectMarker | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(resolve(projectDir), PROJECT_MARKER_REL), "utf8"));
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const value = parsed as Record<string, unknown>;
    if (value.schema !== PROJECT_MARKER_SCHEMA || value.kind !== PROJECT_MARKER_KIND) return null;
    const name = typeof value.name === "string" ? value.name.trim() : "";
    const createdAt = typeof value.createdAt === "string" ? value.createdAt : "";
    if (name === "" || createdAt === "") return null;
    return { schema: 1, kind: PROJECT_MARKER_KIND, name, createdAt };
  } catch {
    return null;
  }
}

/**
 * 为一个已存在的目录写入工程清单。已有合法清单时原样保留；清单损坏时重建。
 * 这是“发现工程”的唯一扫描依据，元数据、构建方式与芯片族由各自的功能层读取。
 */
export function ensureProjectMarker(projectDir: string, name = ""): boolean {
  const dir = resolve(projectDir);
  try {
    if (!statSync(dir).isDirectory()) return false;
    if (readProjectMarker(dir) !== null) return true;
    const stateDir = join(dir, ".dsh-stm32");
    mkdirSync(stateDir, { recursive: true });
    const marker: ProjectMarker = {
      schema: 1,
      kind: PROJECT_MARKER_KIND,
      name: name.trim() === "" ? basename(dir) : name.trim(),
      createdAt: new Date().toISOString(),
    };
    const target = join(dir, PROJECT_MARKER_REL);
    const temp = target + "." + String(process.pid) + ".tmp";
    writeFileSync(temp, JSON.stringify(marker, null, 2) + "\n", "utf8");
    renameSync(temp, target);
    return true;
  } catch {
    return false;
  }
}

export interface WorkspaceIndex {
  readonly workspaceRoot: string;
  readonly confPath: string;
  readonly exists: boolean;
  readonly projects: readonly WorkspaceProject[];
}

export interface ProjectConf {
  readonly projectDir: string;
  readonly confPath: string;
  readonly exists: boolean;
  readonly name: string;
  readonly mcu: string;
  readonly ioc: string;
  readonly build: string;
  /** 程序目录（相对工程根）；空串表示「按约定自动找」（S95）。 */
  readonly firmware: string;
  /** KiCad 目录（相对工程根）；空串表示「按约定自动找」（S95）。 */
  readonly hardware: string;
}

/** 把文本解析成 `key=value` 文档；非法行跳过，不抛。 */
export function parseConf(text: string, confPath = ""): ConfDocument {
  const single = new Map<string, string>();
  const multi = new Map<string, string[]>();
  for (const line of text.split(/\r?\n/u)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim();
    if (key === "") continue;
    if (key === "project") {
      const list = multi.get(key) ?? [];
      list.push(value);
      multi.set(key, list);
      continue;
    }
    if (!single.has(key)) single.set(key, value);
  }
  return { path: confPath, single, multi };
}

/** 读文件；不存在或读不了一律返回空文档，由调用方按「没有描述」处理。 */
export function readConf(confPath: string): ConfDocument {
  try {
    return parseConf(readFileSync(confPath, "utf8"), confPath);
  } catch {
    return parseConf("", confPath);
  }
}

/** 工作区根：相对路径解析到这里。 */
function resolveWorkspaceRoot(workspaceRoot: string): string {
  const trimmed = workspaceRoot.trim();
  return resolve(trimmed === "" ? process.cwd() : trimmed);
}

/** 读工作区索引：`project=` 每行一个，可写目录名或相对路径。 */
export function readWorkspaceIndex(workspaceRoot: string): WorkspaceIndex {
  const root = resolveWorkspaceRoot(workspaceRoot);
  const confPath = join(root, WORKSPACE_CONF_REL);
  const legacyPath = join(root, CONF_FILE_NAME);
  // 新位置优先；没有就退回旧位置（工程根的 dsh-stm32.conf）。
  const doc = readConf(existsSync(confPath) ? confPath : legacyPath);
  const names = doc.multi.get("project") ?? [];
  const seen = new Set<string>();
  const projects: WorkspaceProject[] = [];
  for (const raw of names) {
    const dir = resolve(root, raw);
    if (seen.has(dir)) continue;
    seen.add(dir);
    projects.push({ name: basename(dir), dir, exists: existsSync(dir) });
  }
  // exists 表示「索引存在」，新旧两个位置都算；confPath 仍是新位置，写入只写它。
  return { workspaceRoot: root, confPath, exists: existsSync(confPath) || existsSync(legacyPath), projects };
}

/** 把工程登记进工作区索引；已存在则不重复写，返回是否真的追加了。 */
export function registerWorkspaceProject(workspaceRoot: string, projectDir: string): boolean {
  const root = resolveWorkspaceRoot(workspaceRoot);
  const target = resolve(projectDir);
  ensureProjectMarker(target);
  const index = readWorkspaceIndex(root);
  if (index.projects.some((item) => item.dir === target)) return false;
  // 用相对于工作区根的路径，工作区整体搬家后仍然成立。
  const relative = target.startsWith(root + "\\") || target.startsWith(root + "/")
    ? target.slice(root.length + 1).replace(/\\/gu, "/")
    : target.replace(/\\/gu, "/");
  const header = [
    "# dsh-stm32 工作区索引：由插件写入，手工增删也可。",
    "# 一行一个工程，写相对路径或目录名。",
    "version=1",
  ].join("\n");
  const body = index.exists ? readFileSync(index.confPath, "utf8").replace(/\s*$/u, "\n") : header + "\n";
  try {
    mkdirSync(join(root, ".dsh-stm32"), { recursive: true });
    writeFileSync(index.confPath, body + "project=" + relative + "\n", "utf8");
    return true;
  } catch {
    return false;
  }
}

/** 读工程描述；缺字段返回空串，面板据此判断「这个工程还没被插件创建过」。 */
export function readProjectConf(projectDir: string): ProjectConf {
  const dir = resolve(projectDir.trim() === "" ? "." : projectDir);
  const confPath = join(dir, CONF_FILE_NAME);
  const doc = readConf(confPath);
  return {
    projectDir: dir,
    confPath,
    exists: existsSync(confPath),
    name: doc.single.get("name") ?? basename(dir),
    mcu: doc.single.get("mcu") ?? "",
    ioc: doc.single.get("ioc") ?? "",
    build: doc.single.get("build") ?? "",
    firmware: doc.single.get("firmware") ?? "",
    hardware: doc.single.get("hardware") ?? "",
  };
}

/**
 * 写工程描述：只写检测该工程所需的最小事实，写入是覆盖式的。
 *
 * `createdAt` 保留首次创建时间——重写不改变它，便于回答「这个工程什么时候建的」。
 */
export function writeProjectConf(
  projectDir: string,
  facts: { name?: string; mcu?: string; ioc?: string; build?: string; firmware?: string; hardware?: string },
): boolean {
  const dir = resolve(projectDir.trim() === "" ? "." : projectDir);
  const confPath = join(dir, CONF_FILE_NAME);
  const existing = readConf(confPath);
  const createdAt = existing.single.get("createdAt") ?? new Date().toISOString();
  // 工作区根与工程根可能是同一个目录（工程即工作区）：同一份文件里既有
  // `project=` 索引，也有工程事实。重写时保留所有非本函数管辖的行，
  // 否则每写一次工程描述就会把工作区索引删掉（S96）。
  const managed = new Set(["version", "name", "mcu", "ioc", "build", "firmware", "hardware", "createdAt"]);
  const kept: string[] = [];
  try {
    for (const raw of readFileSync(confPath, "utf8").split(/\r?\n/u)) {
      const line = raw.trim();
      if (line === "" || line.startsWith("#")) continue;
      const eq = line.indexOf("=");
      if (eq <= 0) continue;
      const key = line.slice(0, eq).trim();
      if (managed.has(key)) continue;
      kept.push(line);
    }
  } catch {
    /* 首次写入：没有可保留的行 */
  }
  const lines = [
    "# dsh-stm32 工程描述：由插件写入，手工改也可。",
    "version=1",
    "name=" + (facts.name ?? existing.single.get("name") ?? basename(dir)),
    "mcu=" + (facts.mcu ?? existing.single.get("mcu") ?? ""),
    "ioc=" + (facts.ioc ?? existing.single.get("ioc") ?? ""),
    "build=" + (facts.build ?? existing.single.get("build") ?? ""),
    "firmware=" + (facts.firmware ?? existing.single.get("firmware") ?? ""),
    "hardware=" + (facts.hardware ?? existing.single.get("hardware") ?? ""),
    "createdAt=" + createdAt,
    ...kept,
  ];
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(confPath, lines.join("\n") + "\n", "utf8");
    const name = facts.name ?? existing.single.get("name") ?? "";
    if (!ensureProjectMarker(dir, name)) return false;
    const marker = readProjectMarker(dir);
    const desired = name.trim() === "" ? basename(dir) : name.trim();
    if (marker !== null && marker.name !== desired) {
      writeFileSync(join(dir, PROJECT_MARKER_REL), JSON.stringify({ ...marker, name: desired }, null, 2) + "\n", "utf8");
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * 扫描工作区里的工程：只看插件写入的 `.dsh-stm32/project.json`。
 *
 * HAL、寄存器库、KiCad 或未来其他芯片工程都按同一身份发现；`.ioc`、CMakeLists.txt、
 * `.kicad_pro` 等厂商文件只供各功能层解析布局，不再作为“是不是工程”的判据。
 * 结果与工作区索引合并展示，不写回索引。
 */
export function scanWorkspaceProjects(workspaceRoot: string, maxDepth = 2): WorkspaceProject[] {
  const root = resolveWorkspaceRoot(workspaceRoot);
  const found: WorkspaceProject[] = [];

  const isProjectDir = (dir: string): boolean => {
    return readProjectMarker(dir) !== null;
  };

  /** 往下扫时跳过的目录：构建产物、工具链源码、插件自有数据。 */
  const skip = new Set(["build", "drivers", "node_modules", ".dsh-stm32", "cmake", "gerber", "bom", "core"]);

  // 工作区根自己就是工程时只列它一个：再往下扫必然扫到工程内部构件（S84 的教训）。
  if (isProjectDir(root)) return [{ name: readProjectMarker(root)?.name ?? basename(root), dir: root, exists: true }];

  const walk = (dir: string, depth: number): void => {
    if (depth > maxDepth) return;
    let entries: string[] = [];
    try {
      entries = readdirSync(dir, { withFileTypes: true })
        .filter((item) => item.isDirectory() && !item.name.startsWith(".") && !skip.has(item.name.toLowerCase()))
        .map((item) => item.name);
    } catch {
      return;
    }
    for (const name of entries) {
      const child = join(dir, name);
      if (isProjectDir(child)) {
        found.push({ name: readProjectMarker(child)?.name ?? name, dir: child, exists: true });
        // 工程内部不再下钻：里面的 program/、hardware/ 是它的组成部分，不是兄弟工程。
        continue;
      }
      walk(child, depth + 1);
    }
  };
  walk(root, 1);
  return found;
}
