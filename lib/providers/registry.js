/**
 * Provider 注册表：核心层唯一了解 provider 的地方。
 *
 * 注册表校验契约版本与工具名唯一性，并在某个 provider 注册失败时回滚它已注册
 * 的工具。它不解释芯片相关问题；识别交给各 provider 的 detectProject。
 */
import { FIRMWARE_PROVIDER_API_VERSION } from "./contract.js";
import { stm32Provider } from "./stm32.js";
import { esp32Provider } from "./esp32.js";
const PROVIDER_ID = /^[a-z][a-z0-9-]*$/u;
function assertProvider(provider) {
    if (provider === null || typeof provider !== "object")
        throw new TypeError("provider 必须是对象");
    if (provider.apiVersion !== FIRMWARE_PROVIDER_API_VERSION) {
        throw new TypeError("不支持的 provider API 版本：" + String(provider.apiVersion));
    }
    if (!PROVIDER_ID.test(provider.id))
        throw new TypeError("provider id 不合法：" + String(provider.id));
    for (const key of ["displayName", "vendor", "description"]) {
        if (typeof provider[key] !== "string" || provider[key].trim() === "")
            throw new TypeError("provider." + key + " 不能为空");
    }
    if (!Array.isArray(provider.capabilities) || new Set(provider.capabilities).size !== provider.capabilities.length) {
        throw new TypeError("provider.capabilities 必须是无重复数组");
    }
    if (typeof provider.detectProject !== "function")
        throw new TypeError("provider.detectProject 必须是函数");
    if (typeof provider.register !== "function")
        throw new TypeError("provider.register 必须是函数");
    if (provider.publicToolNames !== undefined) {
        if (provider.publicToolNames === null || typeof provider.publicToolNames !== "object" || Array.isArray(provider.publicToolNames)) {
            throw new TypeError("provider.publicToolNames 必须是对象");
        }
        for (const [source, publicName] of Object.entries(provider.publicToolNames)) {
            if (typeof source !== "string" || source === "" || typeof publicName !== "string" || !/^firmware_[a-z][a-z0-9_]*$/u.test(publicName)) {
                throw new TypeError("provider.publicToolNames 映射不合法：" + source + " → " + String(publicName));
            }
        }
    }
}
export class FirmwareProviderRegistry {
    #providers = new Map();
    constructor(initial = []) {
        for (const provider of initial)
            this.use(provider);
    }
    /** 注册一个 provider；同 id 冲突直接拒绝，避免静默覆盖。返回卸载函数。 */
    use(provider) {
        assertProvider(provider);
        if (this.#providers.has(provider.id))
            throw new Error("provider id 已注册：" + provider.id);
        this.#providers.set(provider.id, provider);
        return () => {
            if (this.#providers.get(provider.id) === provider)
                this.#providers.delete(provider.id);
        };
    }
    get(id) {
        return this.#providers.get(id);
    }
    /** 只返回可序列化的公开描述，不泄露内部闭包。 */
    list() {
        return [...this.#providers.values()].map((provider) => Object.freeze({
            id: provider.id,
            displayName: provider.displayName,
            vendor: provider.vendor,
            description: provider.description,
            capabilities: Object.freeze([...provider.capabilities]),
            ...(provider.publicToolNames === undefined ? {} : { publicToolNames: Object.freeze({ ...provider.publicToolNames }) }),
        }));
    }
    /** 并发探测所有 provider，按置信度降序返回；上层按需选最高者。 */
    async detectProject(projectDir, options = {}) {
        if (options.signal?.aborted === true)
            return [];
        const providers = [...this.#providers.values()];
        const matches = await Promise.all(providers.map(async (provider) => provider.detectProject(projectDir, options)));
        return matches
            .filter((match) => match !== null)
            .sort((a, b) => b.confidence - a.confidence || a.providerId.localeCompare(b.providerId));
    }
    /**
     * 激活全部 provider 并向 DSH 注册工具。
     * 每个 provider 先在隔离的收集器里执行注册，再统一落盘；这样可在注册前按公共名表
     * 暴露 firmware_*，并保留 stm32_* 兼容别名。失败时回滚该 provider 已注册的工具。
     * 工具名全局唯一，重复即抛错，防止某家的工具覆盖另一家的实现。
     */
    activate(ctx) {
        const registered = new Set();
        const activations = [];
        for (const provider of this.#providers.values()) {
            const names = [];
            const disposers = [];
            const pending = [];
            const collector = {
                register(tool) {
                    pending.push(tool);
                    return () => {
                        const index = pending.indexOf(tool);
                        if (index >= 0)
                            pending.splice(index, 1);
                    };
                },
            };
            const scoped = new Proxy(ctx, {
                get(target, property) {
                    if (property === "tools")
                        return collector;
                    const value = Reflect.get(target, property, target);
                    return typeof value === "function" ? value.bind(target) : value;
                },
                set(target, property, value) {
                    return Reflect.set(target, property, value, target);
                },
            });
            try {
                provider.register(scoped);
                for (const tool of pending) {
                    const mapping = provider.publicToolNames ?? {};
                    const publicName = Object.prototype.hasOwnProperty.call(mapping, tool.name) ? mapping[tool.name] : undefined;
                    const definitions = publicName === undefined
                        ? [tool]
                        : [
                            {
                                ...tool,
                                name: publicName,
                                description: Object.entries(mapping)
                                    .sort(([a], [b]) => b.length - a.length)
                                    .reduce((text, [source, target]) => text.replaceAll(source, target), tool.description),
                            },
                            {
                                ...tool,
                                description: "旧工具名 " + tool.name + " 的兼容别名，等价于 " + publicName + "。\n\n" + tool.description,
                            },
                        ];
                    for (const definition of definitions) {
                        if (registered.has(definition.name))
                            throw new Error("工具名已被其他 provider 注册：" + definition.name);
                        registered.add(definition.name);
                        names.push(definition.name);
                        const dispose = ctx.tools.register(definition);
                        disposers.push(dispose);
                    }
                }
            }
            catch (error) {
                for (const name of names)
                    registered.delete(name);
                for (const dispose of disposers.reverse()) {
                    try {
                        dispose();
                    }
                    catch { /* 回滚继续释放其余工具 */ }
                }
                throw new Error("provider " + provider.id + " 注册失败：" + (error instanceof Error ? error.message : String(error)), { cause: error });
            }
            let active = true;
            activations.push({
                providerId: provider.id,
                tools: Object.freeze(names),
                dispose: () => {
                    if (!active)
                        return;
                    active = false;
                    for (const name of names)
                        registered.delete(name);
                    for (const dispose of disposers.reverse()) {
                        try {
                            dispose();
                        }
                        catch { /* 卸载时单个注销失败不阻断其他工具 */ }
                    }
                },
            });
        }
        return activations;
    }
}
/** 内置 registry：STM32 与 ESP32。新增芯片平台从独立 provider 包接入，不修改此表结构。 */
export function createBuiltinProviderRegistry() {
    return new FirmwareProviderRegistry([stm32Provider, esp32Provider]);
}
