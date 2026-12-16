/**
 * Monitor 的扩展点注册表。
 *
 * 当前只内置 ELF/DWARF 变量提供器与 OpenOCD Tcl 后端；以后接其它芯片或调试器时，
 * 注册新的 `MonitorSymbolProvider` / `MonitorBackend` 即可，采样服务与页面不需要改。
 */
const symbolProviders = new Map();
const backends = new Map();
export function registerMonitorSymbolProvider(provider) {
    symbolProviders.set(provider.id, provider);
}
export function getMonitorSymbolProvider(id) {
    return symbolProviders.get(id);
}
export function listMonitorSymbolProviders() {
    return [...symbolProviders.values()].map((item) => ({ id: item.id, label: item.label }));
}
export function registerMonitorBackend(backend) {
    backends.set(backend.id, backend);
}
export function getMonitorBackend(id) {
    return backends.get(id);
}
export function listMonitorBackends() {
    return [...backends.values()].map((item) => ({ id: item.id, label: item.label }));
}
