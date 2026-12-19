/**
 * stm32_assets —— 查看 / 校验 / 清理运行期从上游现场生成的派生缓存。
 *
 * 插件不再发布事实/SVD 快照：chips.json 来自 ST 官方开放引脚数据与官方 CMSIS 仓，
 * F1 SVD 由上游 ST 原始 SVD 现场解析。非 F1 HAL 的 .ioc 模板保存在仓库 assets/ioc，
 * 是随包源码，不属于运行期派生缓存，本工具不列出也不清理它。
 * 本工具不替代这些上游：fetch 显式触发某族事实生成；缓存默认 24 小时自动刷新。
 */

import {
  dataAssetCacheRoot, dataAssetsState, ensureDeviceFactsFor, familiesInRequest,
  pruneDerivedAssets, usesLegacyAssetOverride,
} from "../engine/data-assets.js";
import type { DshContext, JsonSchema, ToolExec } from "../types.js";

export const ASSETS_TOOL = "stm32_assets";

const fileSchema: JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    path: { type: "string" },
    bytes: { type: "number" },
    sha256: { type: "string" },
    status: { type: "string" },
    detail: { type: "string" },
    source: { type: "string" },
    generatedAt: { type: "string" },
    fresh: { type: "boolean" },
  },
  required: ["path", "bytes", "sha256", "status", "detail"],
};

const versionSchema: JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    version: { type: "string" }, files: { type: "number" }, bytes: { type: "number" },
    profiles: { type: "array", items: { type: "string" } }, installedAt: { type: "string" }, current: { type: "boolean" },
  },
  required: ["version", "files", "bytes", "profiles", "installedAt", "current"],
};

export const outputSchema: JsonSchema = {
  type: "object",
  additionalProperties: false,
  properties: {
    action: { type: "string" }, ok: { type: "boolean" }, root: { type: "string" }, origin: { type: "string" },
    version: { type: "string" }, profile: { type: "string" }, source: { type: "string" }, fileCount: { type: "number" },
    totalBytes: { type: "number" }, files: { type: "array", items: fileSchema },
    versions: { type: "array", items: versionSchema }, attempts: { type: "array", items: { type: "string" } },
    offlineFallback: { type: "string" }, message: { type: "string" },
  },
  required: ["action", "ok", "root", "origin", "version", "profile", "source", "fileCount", "totalBytes", "files", "versions", "attempts", "offlineFallback", "message"],
};

interface AssetsArgs { action?: string; profile?: string; version?: string; keep?: number; mcu?: string; family?: string }
interface AssetsFileView { path: string; bytes: number; sha256: string; status: string; detail: string; source?: string; generatedAt?: string; fresh?: boolean }
interface AssetsValue {
  action: string; ok: boolean; root: string; origin: string; version: string; profile: string; source: string;
  fileCount: number; totalBytes: number; files: AssetsFileView[]; versions: Array<{ version: string; files: number; bytes: number; profiles: string[]; installedAt: string; current: boolean }>;
  attempts: string[]; offlineFallback: string; message: string;
}

export interface AssetsToolOptions { env?: NodeJS.ProcessEnv }

function describeBytes(bytes: number): string {
  if (bytes < 1024) return String(bytes) + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / 1024 / 1024).toFixed(2) + " MB";
}

export function registerAssets(ctx: DshContext, options: AssetsToolOptions = {}): void {
  ctx.tools.register({
    name: ASSETS_TOOL,
    description:
      "查看 / 校验 / 清理运行期现场派生的 STM32 事实与 SVD 缓存。插件不发布或维护 chips.json 与 SVD 精简表快照："
      + "设备事实首次使用时从 ST 官方开放引脚数据与官方 CMSIS 仓现算；F1 SVD 从上游 ST 原始 SVD 现解析。.ioc 族模板保存在仓库 assets/ioc 并随包发布，不在此缓存。"
      + "缓存位于 DSH_STM32_CACHE/upstream，默认 24 小时自动刷新，失败可沿用旧缓存。"
      + "action=list/verify 查看已生成缓存（尚未用到不算损坏）；prune 清空派生缓存；fetch 显式生成某族/型号的芯片事实。",
    parameters: {
      type: "object", additionalProperties: false, properties: {
        action: { type: "string", enum: ["list", "refresh", "verify", "prune", "fetch"], description: "list（默认）/ verify（校验已生成缓存）/ refresh（兼容别名，等同 verify）/ prune（清空派生缓存）/ fetch（显式生成某族芯片事实）" },
        profile: { type: "string", enum: ["core", "full"], description: "保留兼容：两者现在同义。" },
        version: { type: "string", description: "保留兼容；当前缓存为 upstream 动态派生，无静态版本号。" },
        keep: { type: "number", description: "保留兼容；prune 总是清空全部 upstream 派生缓存。" },
        mcu: { type: "string", description: "fetch 用：例如 STM32F407VGT6。" },
        family: { type: "string", description: "fetch 用：例如 F4。" },
      }, required: [],
    },
    timeoutMs: 5 * 60_000,
    isConcurrencySafe: () => false,
    output: {
      schema: outputSchema,
      render: (_args, value) => {
        const typed = value as AssetsValue;
        const lines: string[] = [typed.message, "运行期派生缓存：" + typed.root + "（" + typed.origin + "）"];
        for (const file of typed.files.slice(0, 12)) {
          lines.push("· " + file.path + "（" + describeBytes(file.bytes) + "，" + file.status + "）" + (file.detail === "" ? "" : "：" + file.detail));
        }
        if (typed.files.length > 12) lines.push("… 还有 " + String(typed.files.length - 12) + " 个已生成文件（list 看全量）");
        return [{ type: "text", text: lines.join("\n") }];
      },
    },
    async execute(rawArgs: AssetsArgs | undefined, _exec: ToolExec): Promise<AssetsValue> {
      const args = rawArgs ?? {};
      const action = (args.action ?? "list").trim().toLowerCase();
      const env = options.env ?? process.env;
      const profile = (args.profile ?? "core").trim().toLowerCase();
      const base = (): AssetsValue => ({
        action, ok: false, root: dataAssetCacheRoot(env), origin: "ST 官方开放引脚数据 / 官方 CMSIS 仓 / 上游 CMSIS-SVD 现场派生；非下载的静态资产包",
        version: "upstream", profile, source: usesLegacyAssetOverride(env) ? "legacy fixture override（DSH_STM32_ASSETS）" : "runtime upstream derivation",
        fileCount: 0, totalBytes: 0, files: [], versions: [], attempts: [], offlineFallback: "", message: "",
      });
      if (profile !== "core" && profile !== "full") return { ...base(), message: "不认识的 profile：" + String(args.profile) + "（只有 core / full）。" };
      if (args.version !== undefined && args.version !== "upstream") return { ...base(), message: "运行期派生缓存不按静态版本保存；找不到版本 " + JSON.stringify(args.version) + "。" };
      if (action === "prune") {
        if (usesLegacyAssetOverride(env)) return { ...base(), ok: true, message: "当前使用离线夹具根，不清理 DSH_STM32_ASSETS。" };
        const pruned = pruneDerivedAssets(env);
        return { ...base(), ok: true, message: pruned.removed === 0 ? "派生缓存本来就是空的。" : "已清空 upstream 派生缓存（顶层 " + String(pruned.removed) + " 项）；下次使用会重新从官方上游现场派生。仓库 .ioc 模板不受影响。" };
      }
      if (action === "fetch") {
        const families = familiesInRequest({ ...(args as Record<string, unknown>) });
        if (families.length === 0) return { ...base(), message: "fetch 需要 mcu 或 family，例如 STM32F407VGT6 / F4；本次什么都没生成。" };
        const results = [];
        for (const family of families) results.push(await ensureDeviceFactsFor(family, { env }));
        return { ...base(), ok: results.every((item) => item.ok), attempts: results.flatMap((item) => item.sources ?? []), message: results.map((item) => item.message).join(" ") };
      }
      if (action === "list" || action === "verify" || action === "refresh") {
        if (usesLegacyAssetOverride(env)) return { ...base(), ok: true, message: "当前使用 DSH_STM32_ASSETS 离线夹具；生产默认不读取该目录。" };
        const state = dataAssetsState(env);
        const files: AssetsFileView[] = state.files.map((file) => ({
          path: file.path, bytes: file.bytes, sha256: file.sha256,
          status: !file.present ? "missing-source" : file.valid ? "ok" : "broken",
          detail: !file.present ? "索引有记录但文件已不在，下次使用会重新生成" : file.valid ? (file.fresh ? "现场派生缓存有效；位于 24 小时刷新窗口内" : "缓存有效但已超过刷新窗口，下次使用会尝试从上游刷新") : "文件大小/sha256 与生成登记不符，下次使用会重新生成",
          source: file.source, generatedAt: file.generatedAt, fresh: file.fresh,
        }));
        const totalBytes = files.reduce((sum, file) => sum + file.bytes, 0);
        const broken = files.filter((file) => file.status !== "ok").length;
        return {
          ...base(), ok: action !== "verify" || broken === 0, fileCount: files.length, totalBytes, files,
          message: "运行期派生缓存已有 " + String(files.filter((file) => file.status === "ok").length) + " 项有效结果，约 " + describeBytes(totalBytes) + "。未出现的族尚未使用，不是损坏；默认 24 小时自动刷新。"
            + (broken > 0 ? " 异常项 " + String(broken) + " 个，下次使用自动重建。" : "") + (action === "refresh" ? " refresh 为旧别名，只校验；需要强制刷新可设 DSH_STM32_REFRESH=1 后调用具体工具。" : ""),
        };
      }
      return { ...base(), message: "不认识的 action：" + action + "（只有 list / verify / refresh / prune / fetch）。" };
    },
  });
}
