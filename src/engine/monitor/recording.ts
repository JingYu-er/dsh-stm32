/**
 * Monitor 采样记录：按会话写入 JSON Lines 文件，支持切段、滚动清理、读取回放与 CSV/JSON 导出。
 * 文件是纯数据格式，回放不依赖探针或当前 ELF。
 */

import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { MonitorSample, MonitorSymbol } from "./types.js";

export const MONITOR_RECORDING_VERSION = 1;
export const MONITOR_RECORDING_MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MONITOR_RECORDING_MAX_SEGMENTS = 10;

export interface MonitorRecordingHeader {
  kind: "header";
  version: number;
  startedAt: number;
  projectDir: string;
  elfPath: string;
  elfMtimeMs: number;
  elfSize: number;
  pointerSize: number;
  endian: string;
  provider: string;
  backend: string;
  target: string;
  intervalMs: number;
  symbols: Array<Pick<MonitorSymbol, "id" | "name" | "address" | "addressHex" | "size" | "typeName" | "kind" | "scalarKind" | "selectable">>;
}

export interface MonitorRecordingFooter {
  kind: "footer";
  endedAt: number;
  samples: number;
  truncated: boolean;
}

export interface MonitorRecordingData {
  file: string;
  header: MonitorRecordingHeader;
  samples: MonitorSample[];
  footer: MonitorRecordingFooter | null;
  invalidLines: number;
  bytes: number;
}

export interface MonitorRecordingFileInfo {
  name: string;
  bytes: number;
  modifiedAt: number;
  startedAt: number;
  endedAt: number;
  samples: number;
}

export interface MonitorRecordingStatus {
  active: boolean;
  directory: string;
  file: string;
  bytes: number;
  samples: number;
  files: number;
  error: string;
  startedAt: number;
  endedAt: number;
}

interface MonitorRecorderOptions {
  now?: () => number;
  maxFileBytes?: number;
  maxSegments?: number;
}

export function monitorRecordingDir(projectDir: string): string {
  return join(projectDir, ".dsh-stm32", "monitor-recordings");
}

function recordingName(now: number, index: number): string {
  const date = new Date(now);
  const pad = (value: number, length = 2): string => String(value).padStart(length, "0");
  return "monitor-" + String(date.getFullYear())
    + pad(date.getMonth() + 1) + pad(date.getDate()) + "-"
    + pad(date.getHours()) + pad(date.getMinutes()) + pad(date.getSeconds())
    + "-" + String(index) + ".jsonl";
}

function recordingFiles(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => /^monitor-[A-Za-z0-9._-]+\.jsonl$/u.test(name));
  } catch {
    return [];
  }
}

function pruneOldRecordings(dir: string, maxSegments: number, keep: string): void {
  try {
    const entries = recordingFiles(dir)
      .map((name) => {
        const path = join(dir, name);
        const info = statSync(path);
        return { name, path, mtimeMs: info.mtimeMs };
      })
      .sort((left, right) => left.mtimeMs - right.mtimeMs || left.name.localeCompare(right.name));
    while (entries.length > Math.max(1, maxSegments)) {
      const oldest = entries.find((entry) => entry.name !== keep);
      if (oldest === undefined) break;
      rmSync(oldest.path, { force: true });
      entries.splice(entries.indexOf(oldest), 1);
    }
  } catch {
    /* 清理失败不影响当前记录 */
  }
}

export interface MonitorRecorder {
  start(projectDir: string, header: MonitorRecordingHeader): MonitorRecordingStatus;
  stop(): MonitorRecordingStatus;
  record(samples: readonly MonitorSample[]): void;
  status(): MonitorRecordingStatus;
}

export function createMonitorRecorder(options: MonitorRecorderOptions = {}): MonitorRecorder {
  const now = options.now ?? (() => Date.now());
  const maxFileBytes = options.maxFileBytes ?? MONITOR_RECORDING_MAX_FILE_BYTES;
  const maxSegments = options.maxSegments ?? MONITOR_RECORDING_MAX_SEGMENTS;
  let active = false;
  let directory = "";
  let file = "";
  let filePath = "";
  let bytes = 0;
  let samples = 0;
  let files = 0;
  let error = "";
  let startedAt = 0;
  let endedAt = 0;
  let currentHeader: MonitorRecordingHeader | null = null;
  let segmentIndex = 1;
  let fileSamples = 0;

  const nextPath = (): { name: string; path: string } => {
    let index = segmentIndex;
    let name = recordingName(now(), index);
    while (existsSync(join(directory, name))) {
      index += 1;
      name = recordingName(now(), index);
    }
    segmentIndex = index + 1;
    return { name, path: join(directory, name) };
  };

  const openSegment = (): void => {
    if (currentHeader === null) return;
    mkdirSync(directory, { recursive: true });
    const next = nextPath();
    file = next.name;
    filePath = next.path;
    fileSamples = 0;
    const headerLine = JSON.stringify({
      ...currentHeader,
      kind: "header",
      version: MONITOR_RECORDING_VERSION,
      startedAt: startedAt,
      projectDir: currentHeader.projectDir,
    }) + "\n";
    writeFileSync(filePath, headerLine, "utf8");
    bytes = Buffer.byteLength(headerLine, "utf8");
    pruneOldRecordings(directory, maxSegments, file);
    files = recordingFiles(directory).length;
  };

  const closeSegment = (): void => {
    if (filePath === "") return;
    const footer: MonitorRecordingFooter = {
      kind: "footer",
      endedAt: now(),
      samples: fileSamples,
      truncated: false,
    };
    const line = JSON.stringify(footer) + "\n";
    try {
      appendFileSync(filePath, line, "utf8");
      bytes += Buffer.byteLength(line, "utf8");
    } catch (writeError) {
      error = writeError instanceof Error ? writeError.message : String(writeError);
    }
  };

  const status = (): MonitorRecordingStatus => ({
    active,
    directory,
    file,
    bytes,
    samples,
    files,
    error,
    startedAt,
    endedAt,
  });

  return {
    start(projectDir, header) {
      if (active) closeSegment();
      active = false;
      directory = monitorRecordingDir(projectDir);
      currentHeader = header;
      startedAt = now();
      endedAt = 0;
      samples = 0;
      segmentIndex = 1;
      error = "";
      try {
        openSegment();
        active = true;
      } catch (startError) {
        error = startError instanceof Error ? startError.message : String(startError);
        active = false;
      }
      return status();
    },
    stop() {
      if (active) {
        closeSegment();
        endedAt = now();
        active = false;
      }
      files = recordingFiles(directory).length;
      return status();
    },
    record(batch) {
      if (!active || currentHeader === null) return;
      for (const sample of batch) {
        const line = JSON.stringify({ kind: "sample", ...sample }) + "\n";
        const length = Buffer.byteLength(line, "utf8");
        try {
          if (fileSamples > 0 && bytes + length > maxFileBytes) {
            closeSegment();
            openSegment();
          }
          appendFileSync(filePath, line, "utf8");
          bytes += length;
          fileSamples += 1;
          samples += 1;
          error = "";
        } catch (writeError) {
          error = writeError instanceof Error ? writeError.message : String(writeError);
          break;
        }
      }
      files = recordingFiles(directory).length;
    },
    status: status,
  };
}

export function listMonitorRecordings(projectDir: string): MonitorRecordingFileInfo[] {
  const dir = monitorRecordingDir(projectDir);
  const result: MonitorRecordingFileInfo[] = [];
  for (const name of recordingFiles(dir)) {
    const path = join(dir, name);
    try {
      const info = statSync(path);
      const text = readFileSync(path, "utf8");
      let startedAt = info.mtimeMs;
      let endedAt = 0;
      let samples = 0;
      for (const line of text.split(/\r?\n/u)) {
        if (line.trim() === "") continue;
        try {
          const value = JSON.parse(line) as { kind?: string; startedAt?: number; endedAt?: number };
          if (value.kind === "header" && typeof value.startedAt === "number") startedAt = value.startedAt;
          if (value.kind === "footer" && typeof value.endedAt === "number") endedAt = value.endedAt;
          if (value.kind === "sample") samples += 1;
        } catch {
          /* 跳过坏行 */
        }
      }
      result.push({ name, bytes: info.size, modifiedAt: info.mtimeMs, startedAt, endedAt, samples });
    } catch {
      /* 文件正在变化或权限不足时跳过 */
    }
  }
  return result.sort((left, right) => left.startedAt - right.startedAt || left.name.localeCompare(right.name));
}

export function readMonitorRecording(projectDir: string, name: string): { ok: boolean; data: MonitorRecordingData | null; error: string } {
  const safeName = typeof name === "string" ? name.trim() : "";
  if (safeName === "" || basename(safeName) !== safeName || !/^monitor-[A-Za-z0-9._-]+\.jsonl$/u.test(safeName)) {
    return { ok: false, data: null, error: "记录文件名非法" };
  }
  const path = join(monitorRecordingDir(projectDir), safeName);
  try {
    const text = readFileSync(path, "utf8");
    let header: MonitorRecordingHeader | null = null;
    let footer: MonitorRecordingFooter | null = null;
    const samples: MonitorSample[] = [];
    let invalidLines = 0;
    for (const line of text.split(/\r?\n/u)) {
      if (line.trim() === "") continue;
      try {
        const value = JSON.parse(line) as Partial<MonitorRecordingHeader> & Partial<MonitorSample> & Partial<MonitorRecordingFooter> & { kind?: string };
        if (value.kind === "header" && Array.isArray(value.symbols)) {
          header = value as MonitorRecordingHeader;
        } else if (value.kind === "sample" && value.values !== undefined && typeof value.seq === "number") {
          samples.push({ seq: value.seq, t: Number(value.t ?? 0), at: Number(value.at ?? 0), values: value.values });
        } else if (value.kind === "footer") {
          footer = value as MonitorRecordingFooter;
        } else {
          invalidLines += 1;
        }
      } catch {
        invalidLines += 1;
      }
    }
    if (header === null) return { ok: false, data: null, error: "记录缺少文件头，无法回放" };
    return {
      ok: true,
      data: { file: safeName, header, samples, footer, invalidLines, bytes: Buffer.byteLength(text, "utf8") },
      error: "",
    };
  } catch (readError) {
    return { ok: false, data: null, error: readError instanceof Error ? readError.message : String(readError) };
  }
}

function csvCell(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/u.test(text) ? '"' + text.replace(/"/gu, '""') + '"' : text;
}

export function monitorRecordingToCsv(data: MonitorRecordingData): string {
  const symbols = data.header.symbols;
  const header = ["seq", "t", "at"];
  for (const symbol of symbols) {
    header.push(symbol.id, symbol.id + ".raw");
  }
  const rows = [header.map(csvCell).join(",")];
  for (const sample of data.samples) {
    const row: unknown[] = [sample.seq, sample.t, sample.at];
    for (const symbol of symbols) {
      const value = sample.values[symbol.id];
      row.push(value?.text ?? "", value?.raw ?? "");
    }
    rows.push(row.map(csvCell).join(","));
  }
  return rows.join("\n") + "\n";
}

export function monitorRecordingToJson(data: MonitorRecordingData): string {
  return JSON.stringify({
    version: data.header.version,
    header: data.header,
    samples: data.samples,
    footer: data.footer,
  }, null, 2) + "\n";
}
