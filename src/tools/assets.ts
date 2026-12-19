/**
 * stm32_assets —— 查看 / 校验按需下载的派生事实、SVD 精简表与 .ioc 模板缓存。
 *
 * 这些文件不再随 npm 包发布，只在首次用到某个族 / 产品线 / 系列时下载到
 * <DSH_STM32_CACHE>/assets/<version>/，逐文件 sha256 校验。这个工具不是下载器：
 * list 看当前目录与缓存命中情况；verify 校验已下载内容（未下载不是损坏）；
 * refresh 是 verify 的旧别名；prune 清掉旧版本目录。需要提前下载请让工具用一次，
 * 或走 stm32_cache action=fetch（CMSIS + 当前族的芯片事实）。
 */

import fs from "node:fs";
import path from "node:path";

import {
  dataAssetCacheRoot,
  dataAssetsState,
  ensureDataAsset,
  familiesInRequest,
  readDataAssetCatalog,
  usesLegacyAssetOverride,
} from "../engine/data-assets.js";
import { cacheRootInfo, readCacheIndex, removeCacheEntry } from "../engine/cache.js";
import type { DshContext, JsonSchema, ToolExec } from "../types.js";

export const ASSETS_TOOL = "stm32_assets";

const ON_DEMAND_NOTE =
  "派生事实、SVD 精简表与 .ioc 模板不随包发布：首次用到时自动按需下载到缓存，校验 sha256 后复用。";

const fileSchema: JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    path: { type: "string" },
    bytes: { type: "number" },
    sha256: { type: "string" },
    status: { type: "string" },
    detail: { type: "string" },
  },
  required: ["path", "bytes", "sha256", "status", "detail"],
};

const versionSchema: JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    version: { type: "string" },
    files: { type: "number" },
    bytes: { type: "number" },
    profiles: { type: "array", items: { type: "string" } },
    installedAt: { type: "string" },
    current: { type: "boolean" },
  },
  required: ["version", "files", "bytes", "profiles", "installedAt", "current"],
};

export const outputSchema: JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    action: { type: "string" },
    ok: { type: "boolean" },
    root: { type: "string" },
    origin: { type: "string" },
    version: { type: "string" },
    profile: { type: "string" },
    source: { type: "string" },
    fileCount: { type: "number" },
    totalBytes: { type: "number" },
    files: { type: "array", items: fileSchema },
    versions: { type: "array", items: versionSchema },
    attempts: { type: "array", items: { type: "string" } },
    offlineFallback: { type: "string" },
    message: { type: "string" },
  },
  required: ["action", "ok", "root", "origin", "version", "profile", "source", "fileCount", "totalBytes", "files", "versions", "attempts", "offlineFallback", "message"],
};

interface AssetsArgs {
  action?: string;
  profile?: string;
  version?: string;
  keep?: number;
  mcu?: string;
  family?: string;
}

interface AssetsFileView {
  path: string;
  bytes: number;
  sha256: string;
  status: string;
  detail: string;
}

interface AssetsVersionView {
  version: string;
  files: number;
  bytes: number;
  profiles: string[];
  installedAt: string;
  current: boolean;
}

interface AssetsValue {
  action: string;
  ok: boolean;
  root: string;
  origin: string;
  version: string;
  profile: string;
  source: string;
  fileCount: number;
  totalBytes: number;
  files: AssetsFileView[];
  versions: AssetsVersionView[];
  attempts: string[];
  offlineFallback: string;
  message: string;
}

export interface AssetsToolOptions {
  env?: NodeJS.ProcessEnv;
}

function describeBytes(bytes: number): string {
  if (bytes < 1024) return String(bytes) + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / 1024 / 1024).toFixed(2) + " MB";
}

function pruneOldVersions(root: string, current: string): { removed: string[]; kept: string[] } {
  const removed: string[] = [];
  const kept: string[] = [];
  let entries: fs.Dirent[] = [];
  try { entries = fs.readdirSync(root, { withFileTypes: true }); } catch { return { removed, kept }; }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (entry.name === current) { kept.push(entry.name); continue; }
    try {
      fs.rmSync(path.join(root, entry.name), { recursive: true, force: true });
      removed.push(entry.name);
    } catch {
      kept.push(entry.name);
    }
  }
  return { removed, kept };
}

export function registerAssets(ctx: DshContext, options: AssetsToolOptions = {}): void {
  ctx.tools.register({
    name: ASSETS_TOOL,
    description:
      "查看 / 校验按需下载的 STM32 派生事实与模板缓存：device/<族>/chips.json、device/f1/svd/<line>.json、ioc/family/<族>.ioc。"
      + "这些文件不再随 npm 包发布，只随包一张 manifest 索引；首次用到某颗芯片/寄存器视图/工程模板时自动按文件下载并校验 sha256，之后复用缓存（DSH_STM32_CACHE）。"
      + "action=list 看目录与当前缓存命中；verify 校验已下载文件（未下载只表示还没用到，不算损坏）；refresh 是 verify 的旧别名；prune 清旧版本缓存。"
      + "不认识的型号/没网时返回明确原因，原始 CMSIS 设备头/启动文件/链接脚本仍由 stm32_cache 管理。",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        action: { type: "string", enum: ["list", "refresh", "verify", "prune", "fetch"], description: "list（默认）/ verify（校验已下载）/ refresh（=verify）/ prune（清旧版本缓存）/ fetch（显式预取某个族/型号的 chips.json）" },
        profile: { type: "string", enum: ["core", "full"], description: "保留兼容：core/full 同义，目录包含 device/ 与 ioc/。" },
        version: { type: "string", description: "保留兼容；当前只支持随包目录版本，传别的版本会返回不存在。" },
        keep: { type: "number", description: "保留兼容（旧版本清理由 prune 按当前目录版本执行）。" },
        mcu: { type: "string", description: "fetch 用：例如 STM32F407VGT6。" },
        family: { type: "string", description: "fetch 用：例如 F4。" },
      },
      required: [],
    },
    timeoutMs: 5 * 60_000,
    isConcurrencySafe: () => false,
    output: {
      schema: outputSchema,
      render: (_args, value) => {
        const typed = value as AssetsValue;
        const lines: string[] = [typed.message];
        lines.push("数据资产缓存：" + typed.root + "（来源：" + typed.origin + "）；profile=" + typed.profile);
        if (typed.files.length > 0) {
          const head = typed.files.slice(0, 12);
          for (const file of head) lines.push("· " + file.path + "（" + describeBytes(file.bytes) + "）→ " + file.status + (file.detail === "" ? "" : "：" + file.detail));
          if (typed.files.length > head.length) lines.push("… 还有 " + String(typed.files.length - head.length) + " 个文件（action=list 看全量）");
          lines.push("合计 " + String(typed.fileCount) + " 个随包目录文件，整包约 " + describeBytes(typed.totalBytes));
        }
        if (typed.offlineFallback !== "") lines.push("提示：" + typed.offlineFallback);
        return [{ type: "text", text: lines.join("\n") }];
      },
    },
    async execute(rawArgs: AssetsArgs | undefined, _exec: ToolExec): Promise<AssetsValue> {
      const args = rawArgs ?? {};
      const action = (args.action ?? "list").trim().toLowerCase();
      const env = options.env ?? process.env;
      const catalog = readDataAssetCatalog();
      const profile = (args.profile ?? "core").trim().toLowerCase();
      const root = dataAssetCacheRoot(env);
      const base = (): AssetsValue => ({
        action, ok: false, root, origin: "cache（按需下载，sha256 校验）", version: catalog.version, profile,
        source: usesLegacyAssetOverride(env) ? "legacy override（DSH_STM32_ASSETS 显式夹具根）" : "on-demand cache",
        fileCount: 0, totalBytes: 0, files: [], versions: [], attempts: [], offlineFallback: "", message: "",
      });
      if (catalog.version === "" || catalog.files.length === 0) {
        return { ...base(), offlineFallback: "随包只应有 assets/manifest.json；读不到说明插件安装不完整，重装插件修复。", message: "读不到随包的资产目录 assets/manifest.json。" };
      }
      if (profile !== "core" && profile !== "full") return { ...base(), message: "不认识的 profile：" + String(args.profile) + "（只有 core / full）。什么都没做。" };
      if (args.version !== undefined && args.version !== catalog.version) {
        return { ...base(), message: "缓存按随包目录版本 " + catalog.version + " 管理，找不到版本 " + JSON.stringify(args.version) + "；不另下载旧版。" };
      }
      const state = dataAssetsState(env);
      const totalBytes = state.files.reduce((sum, file) => sum + file.bytes, 0);
      if (action === "list" || action === "refresh" || action === "verify") {
        const verify = action !== "list";
        const files: AssetsFileView[] = state.files.map((file) => {
          const status = !file.present ? "not-cached" : file.valid ? "ok" : "broken";
          return {
            path: file.path, bytes: file.bytes, sha256: file.sha256, status,
            detail: status === "ok" ? "已在按需缓存里，sha256 校验通过"
              : status === "not-cached" ? (verify ? "还没用到，尚未下载（不是损坏；首次用到时自动下载）" : "尚未下载；首次用到时自动下载")
                : "缓存文件大小或 sha256 不对；下次用到时会重新按规定值下载",
          };
        });
        const broken = files.filter((file) => file.status === "broken").length;
        const ok = !verify || broken === 0;
        return {
          ...base(), ok, version: catalog.version, fileCount: files.length, totalBytes, files,
          message: "按需资产目录 " + catalog.version + "：共 " + String(files.length) + " 个文件、完整约 " + describeBytes(totalBytes) +
            "；当前缓存已有 " + String(state.cached) + " 个，校验通过 " + String(state.valid) + " 个" +
            (broken > 0 ? "，损坏 " + String(broken) + " 个（下次用到自动重下）" : "") + "。未下载的文件在首次使用对应芯片/寄存器视图/系列工程时自动获取。" +
            (action === "refresh" ? " refresh 为兼容旧名，只做校验，不再整体刷新。" : ""),
        };
      }
      if (action === "prune") {
        if (args.keep !== undefined && (typeof args.keep !== "number" || !Number.isFinite(args.keep) || Math.floor(args.keep) < 1)) {
          return { ...base(), message: "keep 必须是 ≥1 的整数（实际 " + JSON.stringify(args.keep) + "）。什么都没删。" };
        }
        const pruned = pruneOldVersions(path.join(cacheRootInfo(env).root, "assets"), catalog.version);
        for (const entry of readCacheIndex(env).index.entries) {
          if (entry.kind === "data" && pruned.removed.includes(path.basename(entry.root))) removeCacheEntry(entry.id, env);
        }
        return {
          ...base(), ok: true, version: catalog.version,
          message: pruned.removed.length === 0 ? "没有旧版按需资产缓存需要清理（当前 " + catalog.version + " 保留）。" : "已清理旧版按需资产缓存：" + pruned.removed.join("、") + "；当前版本 " + catalog.version + " 保留。",
        };
      }
      if (action === "fetch") {
        // 兼容方便：可显式预取一个族/型号所需的芯片事实（通常由工具首次使用自动触发）。
        const families = familiesInRequest({ ...(args as Record<string, unknown>) });
        if (families.length === 0) return { ...base(), message: "fetch 需要 mcu 或 family，例如 STM32F407VGT6 / F4；本次什么都没下载。" };
        const results = [];
        for (const family of families) results.push(await ensureDataAsset("device/" + family.replace(/^STM32/u, "").toLowerCase() + "/chips.json", { env }));
        const ok = results.every((item) => item.ok);
        return { ...base(), ok, attempts: results.flatMap((item) => item.attempts), message: results.map((item) => item.message).join(" ") };
      }
      return { ...base(), message: "不认识的 action：" + action + "（只有 list / verify / refresh / prune / fetch）。什么都没做。" };
    },
  });
}
