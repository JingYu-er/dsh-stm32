/* 控制台文本行的合并规则（S343）：与客户端 client/client.js 的 waveMergeLines 同构。 */
export function mergeLines(previous: string[], fresh: string[], cap = 400): string[] {
  const joined = (Array.isArray(previous) ? previous : []).concat(Array.isArray(fresh) ? fresh : []);
  const limit = Number.isFinite(cap) && cap > 0 ? Math.round(cap) : 400;
  return joined.length > limit ? joined.slice(joined.length - limit) : joined;
}
