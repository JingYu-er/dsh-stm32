/**
 * 用户目录与配置文件路径（data 层共享）：serial-config / toolchain-config / serial 引擎 /
 * 资源、缓存、DFP、下载目录都用这一份口径。
 *
 * 口径：
 *   - 读环境变量：trim 后为空按未设置处理；
 *   - 用户主目录：USERPROFILE > HOME > os.homedir()；
 *   - 配置文件路径用正斜杠并去掉末尾分隔符（toPosixPath）；
 *   - `~` 只展开开头（`~`、`~/`、`~\`），其余原样返回。
 */

import { homedir } from "node:os";
import { join } from "node:path";

export type EnvMap = Record<string, string | undefined>;

/** 环境变量里的非空字符串（已 trim）。 */
export function envText(env: EnvMap, key: string): string {
  const value = env[key];
  return value === undefined ? "" : value.trim();
}

/** 用户主目录：Windows 上 USERPROFILE 最准，其余退回 HOME / os.homedir()。 */
export function homeDir(env: EnvMap): string {
  const userProfile = envText(env, "USERPROFILE");
  if (userProfile !== "") return userProfile;
  const home = envText(env, "HOME");
  if (home !== "") return home;
  return homedir();
}

/** 正斜杠、去末尾分隔符。 */
export function toPosixPath(value: string): string {
  return value.replace(/\\/gu, "/").replace(/\/+$/u, "");
}

/** 展开开头的 `~`；主目录取 USERPROFILE > HOME > os.homedir()。 */
export function expandHome(value: string, env: EnvMap): string {
  const trimmed = value.trim();
  if (trimmed === "~" || trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    const home = (env.USERPROFILE ?? env.HOME ?? homedir()).trim();
    if (home !== "") return join(home, trimmed.slice(1).replace(/^[\\/]/u, ""));
  }
  return trimmed;
}
