/**
 * Monitor 层的公共契约。
 *
 * 监视页只依赖这里的接口，不直接绑定 STM32 或 OpenOCD：
 * - `MonitorSymbolProvider` 负责把可执行文件变成变量表（当前实现 ELF/DWARF，后续可接 map/其它目标格式）；
 * - `MonitorBackend` 负责打开一次目标连接并读写内存（当前实现 OpenOCD Tcl，后续可接 probe-rs 或其它调试器）；
 * - 值解码只依赖符号里的标量类型与 ELF 字节序，因此换芯片时不需要改采样与界面层。
 */
export {};
