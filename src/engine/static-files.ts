/**
 * 面板要用的静态文件（S249）：目前只有 CodeMirror 6 的打包产物。
 *
 * 为什么要单独一条路：客户端插件是手写 bundle，宿主只给它一个模块加载器，没有静态目录可言。
 * CodeMirror 是 ESM 库，必须先从仓库里取出来才能 create。
 *
 * 守卫按"只允许这一个目录 + 这几种扩展名"来写，而不是"排除 .."：
 * 白名单漏一个就是任意文件可读，黑名单漏一个只是多一条 404。
 */

import { readFileSync, statSync } from "node:fs";
import { resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** 随包发布的静态文件根：`<包根>/client/vendor`。 */
export function vendorRoot(): string {
  return fileURLToPath(new URL("../../client/vendor/", import.meta.url));
}

const ALLOWED_EXT = [".js", ".css", ".map", ".ttf", ".woff2"];
const MAX_BYTES = 8 * 1024 * 1024;

export type StaticMiss = { miss: "static.path" | "static.missing" | "static.type" | "static.size" };

export interface StaticFile {
  body: Buffer;
  contentType: string;
  /** 相对 vendor 根的路径（已归一化，只用于日志与测试断言）。 */
  path: string;
}

function within(root: string, target: string): boolean {
  const base = root.endsWith(sep) ? root : root + sep;
  return target === root || target.startsWith(base);
}

/**
 * 把一个请求路径映射成 vendor 目录下的文件。
 *
 * @param requestPath 形如 `cm6/cm6.min.js`，允许带前导 `/`。
 * @param root vendor 根目录（测试里可以指到临时目录）。
 */
export function readStaticFile(requestPath: string, root: string = vendorRoot()): StaticFile | StaticMiss {
  const raw = requestPath.trim();
  if (raw === "") return { miss: "static.path" };
  const normalized = raw.replace(/\\/gu, "/").replace(/^\/+/u, "");
  if (normalized === "" || normalized.includes("\u0000")) return { miss: "static.path" };
  const ext = normalized.slice(normalized.lastIndexOf(".")).toLowerCase();
  if (ALLOWED_EXT.indexOf(ext) < 0) return { miss: "static.type" };
  const base = resolve(root);
  const target = resolve(base, normalized);
  if (within(base, target) === false) return { miss: "static.path" };
  let size = 0;
  try {
    const stat = statSync(target);
    if (stat.isFile() === false) return { miss: "static.missing" };
    size = stat.size;
  } catch {
    return { miss: "static.missing" };
  }
  if (size > MAX_BYTES) return { miss: "static.size" };
  try {
    return {
      body: readFileSync(target),
      contentType:
        ext === ".css"
          ? "text/css; charset=utf-8"
          : ext === ".map"
            ? "application/json; charset=utf-8"
            : ext === ".ttf"
              ? "font/ttf"
              : ext === ".woff2"
                ? "font/woff2"
                : "text/javascript; charset=utf-8",
      path: normalized,
    };
  } catch {
    return { miss: "static.missing" };
  }
}

/** 命中失败时的状态码与说明（都带同一套前缀，客户端按前缀识别）。 */
export function staticMissAnswer(miss: StaticMiss["miss"]): { status: number; message: string } {
  if (miss === "static.path") return { status: 400, message: "静态文件路径不对：只接受 vendor 目录下的相对路径" };
  if (miss === "static.type") return { status: 400, message: "静态文件类型不支持：只发 .js / .css / .map" };
  if (miss === "static.size") return { status: 413, message: "静态文件太大：超过 8 MB" };
  return { status: 404, message: "静态文件不存在" };
}
