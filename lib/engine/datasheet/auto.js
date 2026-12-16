/**
 * 工程里出现的立创编号扫描（S120）。
 *
 * 判据只有一个：circuit 源码里出现过 `footprint="jlcpcb:C…"`，这颗器件就该有手册。
 * 面板与工具用 projectJlcpcbCodes 决定要补哪些手册。
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { resolveProjectLayout } from "../project-layout.js";
import { isLcscCode } from "./store.js";
/** 本工程里出现的全部立创编号（去重、排序）：扫 circuit 源码里的 jlcpcb:C… 与 circuit.json 的供应商编号。 */
export function projectJlcpcbCodes(projectDir) {
    const layout = resolveProjectLayout(projectDir);
    const roots = [join(layout.projectDir, "hardware", "circuit"), join(layout.projectDir, "circuit")];
    const found = new Set();
    const codeOf = /jlcpcb:(C\d+)/gu;
    for (const root of roots) {
        if (!existsSync(root))
            continue;
        for (const name of readdirSync(root)) {
            if (!name.endsWith(".tsx"))
                continue;
            const text = readFileSync(join(root, name), "utf8");
            let match;
            const re = new RegExp(codeOf.source, "gu");
            while ((match = re.exec(text)) !== null)
                found.add(match[1] ?? "");
        }
    }
    return [...found].filter((code) => isLcscCode(code)).sort();
}
