/**
 * Monitor 的扩展点注册表。
 *
 * 当前只内置 ELF/DWARF 变量提供器与 OpenOCD Tcl 后端；以后接其它芯片或调试器时，
 * 注册新的 `MonitorSymbolProvider` / `MonitorBackend` 即可，采样服务与页面不需要改。
 */

import type { MonitorBackend, MonitorSymbolProvider } from "./types.js";

const symbolProviders = new Map<string, MonitorSymbolProvider>();
const backends = new Map<string, MonitorBackend>();

export function registerMonitorSymbolProvider(provider: MonitorSymbolProvider): void {
  symbolProviders.set(provider.id, provider);
}

export function getMonitorSymbolProvider(id: string): MonitorSymbolProvider | undefined {
  return symbolProviders.get(id);
}

export function listMonitorSymbolProviders(): Array<{ id: string; label: string }> {
  return [...symbolProviders.values()].map((item) => ({ id: item.id, label: item.label }));
}

export function registerMonitorBackend(backend: MonitorBackend): void {
  backends.set(backend.id, backend);
}

export function getMonitorBackend(id: string): MonitorBackend | undefined {
  return backends.get(id);
}

export function listMonitorBackends(): Array<{ id: string; label: string }> {
  return [...backends.values()].map((item) => ({ id: item.id, label: item.label }));
}
