window.__ModuleLoader__.load({
  id: "dsh-stm32",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
    Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });

    /*
     * dsh-stm32 浏览器端设置面板（手写纯 JS，不经 tsc）。
     *
     * 为什么文件第一行就是 load({：宿主客户端模块加载器按这个自执行包装取走并执行本文件，
     * 注释放在包装外面会被当成"包装前有其他语句"，与 dsh-client-ui-* 的产物形状不一致。
     *
     * 为什么是纯 JS：本文件由宿主加载器直接执行，不经过插件的 TS 构建链；
     * 写成 TS/JSX 会多出一份由 tsc 决定产物路径的中间层，而面板的正确产物就是
     * client/client.js 原文（scripts/copy-client.mjs 将其原样复制到 lib/client.js）。
     * 所以这里只用手写 React.createElement，且只 require 外壳种子词：
     * react / react/jsx-runtime / primitives。
     *
     * 面板只做三件事：读配置、跑探测、走安装（出计划 → 确认 → 轮询日志）。
     * 数据全部来自 src/engine/web-api.ts 暴露的 /dsh-stm32/api/*；路径按
     * document.baseURI 相对解析（与 web-api 的注释同一口径），宿主把 Web
     * 部署在子路径下也能用。
     */

    const React = require("react");
    const { useCallback, useEffect, useState } = React;

    /* ------------------------------ 接口层 ------------------------------ */

    /** 与 web-api.ts 的 WEB_API_PREFIX 对应，去掉前导 / 以便相对 baseURI 解析。 */
    const API_RELATIVE = "dsh-stm32/api/";
    const POLL_INTERVAL_MS = 1200;

    function describeError(error) {
      if (error instanceof Error) return error.message;
      return String(error);
    }

    function apiUrl(path) {
      const base = typeof document === "object" && document !== null && typeof document.baseURI === "string"
        ? document.baseURI
        : "http://127.0.0.1/";
      try {
        return new URL(API_RELATIVE + path, base).toString();
      } catch {
        // 极早的加载时机（document 还没就位）：退回根路径，避免面板整体失效。
        return "/dsh-stm32/api/" + path;
      }
    }

    /**
     * 调一次面板接口。返回值刻意统一成 { ok, value } / { ok:false, error }：
     * 面板上每个操作只需关心"是否成功、失败原因"，无需各自解析 HTTP 语义。
     */
    /**
     * 请求附带当前会话 id（S91）：服务端按它解析会话工作目录，
     * 不再用「最近一个 agent」兜底，避免在别的工作区看到本工作区的工程。
     */
    let apiSessionId = "";

    function setApiSessionId(sessionId) {
      apiSessionId = typeof sessionId === "string" ? sessionId : "";
    }

    function withSessionParam(path) {
      if (apiSessionId === "" || path.includes("session=")) return path;
      return path + (path.includes("?") ? "&" : "?") + "session=" + encodeURIComponent(apiSessionId);
    }

    async function callApi(method, path, body) {
      const url = apiUrl(withSessionParam(path));
      const init = { method: method, credentials: "same-origin", headers: {} };
      if (body !== undefined) {
        init.headers["content-type"] = "application/json";
        init.body = JSON.stringify(body);
      }
      let response;
      try {
        response = await fetch(url, init);
      } catch (error) {
        return { ok: false, error: "请求接口失败（" + url + "）：" + describeError(error) };
      }
      let text = "";
      try {
        text = await response.text();
      } catch (error) {
        return { ok: false, error: "读取接口响应失败：" + describeError(error) };
      }
      let payload;
      try {
        payload = text === "" ? {} : JSON.parse(text);
      } catch {
        return {
          ok: false,
          error: "接口返回的不是 JSON（HTTP " + String(response.status) + "）：" + text.slice(0, 200),
        };
      }
      if (payload !== null && typeof payload === "object" && payload.ok === true) return { ok: true, value: payload };
      const message =
        payload !== null && typeof payload === "object" && typeof payload.error === "string" && payload.error !== ""
          ? payload.error
          : "接口返回失败（HTTP " + String(response.status) + "）";
      return { ok: false, error: message };
    }

    /* ------------------------------ 小工具 ------------------------------ */

    /** 每行一个目录，空行与重复项丢掉；空数组等于"不覆盖"。 */
    function parseBinDirs(text) {
      const out = [];
      for (const line of String(text ?? "").split(/\r?\n/gu)) {
        const trimmed = line.trim();
        if (trimmed === "") continue;
        if (!out.includes(trimmed)) out.push(trimmed);
      }
      return out;
    }

    function formatBytes(bytes) {
      const value = typeof bytes === "number" && Number.isFinite(bytes) ? bytes : 0;
      if (value <= 0) return "0 B";
      const mb = value / (1024 * 1024);
      if (mb >= 1) return mb.toFixed(1) + " MB";
      return (value / 1024).toFixed(0) + " KB";
    }

    function toolSummaryLine(tool) {
      if (tool === null || typeof tool !== "object") return "";
      if (tool.found !== true) return String(tool.hint ?? "");
      const version = typeof tool.version === "string" ? tool.version : "";
      if (version !== "") return version;
      const where = typeof tool.path === "string" ? tool.path : "";
      return where;
    }

    const CAPABILITIES = [
      ["build", "编译"],
      ["flash", "烧录"],
      ["debug", "调试"],
      ["generate", "生成代码"],
    ];

    const STEP_ICONS = {
      done: "✔",
      running: "…",
      failed: "✘",
      skipped: "–",
      pending: "·",
    };

    /* ------------------------------ 样式 ------------------------------ */

    // 样式全部内联：客户端插件没有外部 CSS 通道（宿主不加载插件的 .css），
    // 颜色尽量跟随 currentColor，深浅主题都不至于看不清。
    const styles = {
      root: {
        display: "flex",
        flexDirection: "column",
        gap: "16px",
        padding: "20px 24px 32px",
        maxWidth: "960px",
        color: "inherit",
        fontSize: "13px",
        lineHeight: "1.7",
      },
      title: { margin: "0", fontSize: "34px", fontWeight: 300, letterSpacing: "-0.02em", lineHeight: 1.15 },
      lead: { margin: "0", maxWidth: "620px", opacity: 0.72 },
      card: {
        display: "flex",
        flexDirection: "column",
        gap: "10px",
        padding: "14px 16px",
        border: "1px solid var(--d32-line)",
      },
      cardHead: { display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: "12px" },
      cardTitle: { margin: "0", fontSize: "13px", fontWeight: 600 },
      cardNote: { margin: "0", opacity: 0.62, fontSize: "12px" },
      row: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
      label: { minWidth: "104px", opacity: 0.8 },
      input: {
        flex: "1 1 320px",
        minWidth: "220px",
        padding: "6px 8px",
        font: "inherit",
        color: "inherit",
        background: "transparent",
        border: "1px solid var(--d32-line)",
      },
      textarea: {
        width: "100%",
        boxSizing: "border-box",
        minHeight: "62px",
        padding: "6px 8px",
        font: "inherit",
        color: "inherit",
        background: "transparent",
        border: "1px solid var(--d32-line)",
        resize: "vertical",
      },
      button: {
        padding: "5px 12px",
        font: "inherit",
        color: "inherit",
        background: "transparent",
        border: "1px solid var(--d32-line-2)",
        cursor: "pointer",
      },
      buttonPrimary: {
        padding: "5px 12px",
        font: "inherit",
        color: "var(--d32-bg)",
        background: "var(--d32-text)",
        border: "1px solid var(--d32-text)",
        cursor: "pointer",
      },
      buttonDanger: {
        padding: "5px 12px",
        font: "inherit",
        color: "var(--d32-bg)",
        background: "var(--d32-err)",
        border: "1px solid var(--d32-err)",
        cursor: "pointer",
      },
      mono: { fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace", fontSize: "12px", wordBreak: "break-all" },
      chips: { display: "flex", gap: "8px", flexWrap: "wrap" },
      chipOk: {
        padding: "2px 8px",
        border: "1px solid var(--d32-line-2)",
      },
      chipBad: {
        padding: "2px 8px",
        border: "1px solid var(--d32-line-2)",
      },
      list: { display: "flex", flexDirection: "column", gap: "4px", margin: "0", padding: "0", listStyle: "none" },
      toolRow: { display: "flex", gap: "8px", alignItems: "baseline" },
      toolLabel: { minWidth: "220px" },
      toolDetail: { opacity: 0.66 },
      note: { margin: "0", fontSize: "12px", opacity: 0.86, whiteSpace: "pre-wrap" },
      pre: {
        margin: "0",
        padding: "8px 10px",
        maxHeight: "220px",
        overflow: "auto",
        fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace",
        fontSize: "12px",
        border: "1px solid var(--d32-line)",
        whiteSpace: "pre-wrap",
      },
      error: { margin: "0", fontSize: "12px", color: "var(--d32-err)", whiteSpace: "pre-wrap" },
      ok: { margin: "0", fontSize: "12px", color: "var(--d32-ok)", whiteSpace: "pre-wrap" },
      muted: { margin: "0", fontSize: "12px", opacity: 0.62 },
    };

    const e = React.createElement;

    /* ------------------------------ 纯渲染件 ------------------------------ */

    function toolRow(tool, index) {
      const found = tool !== null && typeof tool === "object" && tool.found === true;
      const error = tool !== null && typeof tool === "object" && typeof tool.error === "string" ? tool.error : "";
      return e(
        "li",
        { key: String(tool?.id ?? index), style: { display: "flex", flexDirection: "column", gap: "2px" } },
        e(
          "div",
          { style: styles.toolRow },
          e("span", { "aria-hidden": "true" }, found ? "✔" : "✘"),
          e("span", { style: styles.toolLabel }, String(tool?.label ?? tool?.id ?? "")),
          e("span", { style: { opacity: 0.66, wordBreak: "break-all" } }, toolSummaryLine(tool)),
        ),
        error === "" ? null : e("div", { style: styles.muted }, error),
      );
    }

    function capabilityChips(capabilities) {
      return e(
        "div",
        { style: styles.chips },
        CAPABILITIES.map(([id, label]) => {
          const ok = capabilities !== null && typeof capabilities === "object" && capabilities[id] === true;
          return e("span", { key: id, style: ok ? styles.chipOk : styles.chipBad }, (ok ? "✔ " : "✘ ") + label);
        }),
      );
    }

    function stepList(steps) {
      if (!Array.isArray(steps) || steps.length === 0) return null;
      return e(
        "ul",
        { style: styles.list },
        steps.map((step, index) =>
          e(
            "li",
            { key: String(step?.id ?? index) },
            e(
              "div",
              null,
              (STEP_ICONS[step?.status] ?? "·") + " " + String(step?.label ?? step?.id ?? ""),
            ),
            String(step?.detail ?? "") === ""
              ? null
              : e("div", { style: styles.muted }, String(step.detail)),
          ),
        ),
      );
    }

    /* ------------------------------ 面板主体 ------------------------------ */

    /**
     * 设置页里的「DSH-STM32 设置」一节（S238）：工具链 + 调试台。
     * 组件自己取数据：注册时不传 locale、不传 inject，宿主只负责把这块内容
     * 摆进设置面板的内容列（settings.section 的所有者只保证一个 close 回调）。
     */
    function Stm32Section() {
      const [snapshot, setSnapshot] = useState(null);
      const [configError, setConfigError] = useState("");
      const [loadingConfig, setLoadingConfig] = useState(true);

      const [msys64, setMsys64] = useState("");
      const [cubeMxRoot, setCubeMxRoot] = useState("");
      const [binDirsText, setBinDirsText] = useState("");
      const [saving, setSaving] = useState(false);
      const [saveNote, setSaveNote] = useState(null);

      /* 调试台设置（S238）：快捷键清单是只读展示，可改的只有 Tab 宽度与布局复位。 */
      const [wbKeys, setWbKeys] = useState(readWbKeys);
      const [layoutNote, setLayoutNote] = useState("");
      const [probing, setProbing] = useState(false);
      const [probe, setProbe] = useState(null);
      const [probeError, setProbeError] = useState("");

      const [planning, setPlanning] = useState(false);
      const [plan, setPlan] = useState(null);
      const [planError, setPlanError] = useState("");
      const [confirmInstall, setConfirmInstall] = useState(false);
      const [starting, setStarting] = useState(false);

      const [taskId, setTaskId] = useState("");
      const [installState, setInstallState] = useState(null);
      const [installError, setInstallError] = useState("");

      const applySnapshot = useCallback((next) => {
        if (next === null || typeof next !== "object") return;
        setSnapshot(next);
        const config = next.config !== null && typeof next.config === "object" ? next.config : null;
        setMsys64(config === null ? "" : String(config.msys64 ?? ""));
        setCubeMxRoot(config === null ? "" : String(config.cubeMxRoot ?? ""));
        const dirs = Array.isArray(next.binDirs) ? next.binDirs : [];
        setBinDirsText(dirs.map((item) => String(item)).join("\n"));
      }, []);

      const loadConfig = useCallback(async () => {
        setLoadingConfig(true);
        const result = await callApi("GET", "config");
        setLoadingConfig(false);
        if (!result.ok) {
          setConfigError(result.error);
          return;
        }
        setConfigError("");
        applySnapshot(result.value.snapshot);
      }, [applySnapshot]);

      // 打开面板读一次配置：配置是唯一"用户已经决定的"状态，其余都是探测结果。
      useEffect(() => {
        void loadConfig();
      }, [loadConfig]);

      // 安装任务轮询：宿主把安装跑在后台，面板只读状态。任务结束就停表并重读配置
      // （安装器成功时会把 msys64 / binDirs 写回配置文件）。
      useEffect(() => {
        if (taskId === "") return undefined;
        let cancelled = false;
        let timer = null;
        const tick = async () => {
          const result = await callApi("GET", "install/state?taskId=" + encodeURIComponent(taskId));
          if (cancelled) return;
          if (!result.ok) {
            setInstallError(result.error);
            setTaskId("");
            return;
          }
          const state = result.value.state;
          setInstallState(state);
          setInstallError("");
          if (state !== null && typeof state === "object" && state.status === "running") {
            timer = setTimeout(tick, POLL_INTERVAL_MS);
            return;
          }
          setTaskId("");
          void loadConfig();
        };
        timer = setTimeout(tick, 300);
        return () => {
          cancelled = true;
          if (timer !== null) clearTimeout(timer);
        };
      }, [taskId, loadConfig]);

      const save = async () => {
        setSaving(true);
        setSaveNote(null);
        const result = await callApi("POST", "config/save", {
          msys64: msys64.trim(),
          cubeMxRoot: cubeMxRoot.trim(),
          binDirs: parseBinDirs(binDirsText),
        });
        setSaving(false);
        if (!result.ok) {
          setSaveNote({ ok: false, text: result.error });
          return;
        }
        if (result.value.snapshot !== undefined) applySnapshot(result.value.snapshot);
        setSaveNote({ ok: true, text: "已保存到 " + String(result.value.path ?? "") });
      };

      const runProbe = async () => {
        setProbing(true);
        setProbeError("");
        const result = await callApi("POST", "probe", {
          binDirs: parseBinDirs(binDirsText),
          cubeMxRoot: cubeMxRoot.trim(),
        });
        setProbing(false);
        if (!result.ok) {
          setProbeError(result.error);
          return;
        }
        setProbe(result.value.summary);
      };

      const runPlan = async () => {
        setPlanning(true);
        setPlanError("");
        setConfirmInstall(false);
        const result = await callApi("POST", "install/plan", {});
        setPlanning(false);
        if (!result.ok) {
          setPlanError(result.error);
          return;
        }
        setPlan(result.value.plan);
      };

      const startInstall = async () => {
        setStarting(true);
        setInstallError("");
        const body = { confirm: true, writePath: true };
        if (plan !== null && typeof plan === "object" && typeof plan.msys64 === "string" && plan.msys64 !== "") {
          body.targetDir = plan.msys64;
        }
        const result = await callApi("POST", "install/start", body);
        setStarting(false);
        setConfirmInstall(false);
        if (!result.ok) {
          setInstallError(result.error);
          return;
        }
        setInstallState(null);
        setTaskId(String(result.value.taskId ?? ""));
      };

      const configPath = snapshot !== null && typeof snapshot === "object" ? String(snapshot.path ?? "") : "";
      const configExists = snapshot !== null && typeof snapshot === "object" && snapshot.exists === true;
      const configDisabled = snapshot !== null && typeof snapshot === "object" && snapshot.readingDisabled === true;
      const configProblems = snapshot !== null && typeof snapshot === "object" && Array.isArray(snapshot.errors) ? snapshot.errors : [];

      const configCard = e(
        "section",
        { style: styles.card },
        e(
          "div",
          { style: styles.cardHead },
          e("h3", { style: styles.cardTitle }, "工具链路径配置"),
          e("p", { style: styles.cardNote }, loadingConfig ? "读取配置中…" : configExists ? "配置文件已加载" : "暂无配置文件，保存时自动生成"),
        ),
        e("p", { style: styles.mono }, configPath === "" ? "（配置路径未知）" : "配置： " + configPath),
        configDisabled
          ? e("p", { style: styles.muted }, "当前进程用 DSH_STM32_NO_CONFIG 关掉了配置读取，这里的保存仍然会写文件，但本次运行不会生效。")
          : null,
        configProblems.length === 0 ? null : e("p", { style: styles.error }, "配置里有问题：" + configProblems.join("；")),
        configError === "" ? null : e("p", { style: styles.error }, configError),
        e(
          "div",
          { style: styles.row },
          e("label", { style: styles.label, htmlFor: "dsh-stm32-msys64" }, "MSYS2 根"),
          e("input", {
            id: "dsh-stm32-msys64",
            style: styles.input,
            type: "text",
            value: msys64,
            spellCheck: false,
            placeholder: "示例：C:/msys64，留空表示不指定",
            onChange: (event) => setMsys64(event.target.value),
          }),
        ),
        e(
          "div",
          { style: styles.row },
          e("label", { style: styles.label, htmlFor: "dsh-stm32-cubemx" }, "CubeMX 根"),
          e("input", {
            id: "dsh-stm32-cubemx",
            style: styles.input,
            type: "text",
            value: cubeMxRoot,
            spellCheck: false,
            placeholder: "示例：C:/STM32CubeMX，留空自动检索",
            onChange: (event) => setCubeMxRoot(event.target.value),
          }),
        ),
        e(
          "div",
          { style: { display: "flex", flexDirection: "column", gap: "4px" } },
          e("label", { style: { opacity: 0.8 }, htmlFor: "dsh-stm32-bindirs" }, "附加 Bin 目录（每行一条，留空将基于 MSYS2 自动推导）"),
          e("textarea", {
            id: "dsh-stm32-bindirs",
            style: styles.textarea,
            value: binDirsText,
            spellCheck: false,
            placeholder: "C:/msys64/ucrt64/bin",
            onChange: (event) => setBinDirsText(event.target.value),
          }),
        ),
        e(
          "div",
          { style: styles.row },
          e("button", { type: "button", style: styles.buttonPrimary, disabled: saving, onClick: () => void save() }, saving ? "保存中…" : "保存配置"),
          saveNote === null ? null : e("p", { style: saveNote.ok ? styles.ok : styles.error }, String(saveNote.text)),
        ),
        e("p", { style: styles.cardNote }, "配置修改后即时生效，无需重启 DSH。"),
      );

      const tools = probe !== null && typeof probe === "object" && Array.isArray(probe.tools) ? probe.tools : [];
      const probeCard = e(
        "section",
        { style: styles.card },
        e(
          "div",
          { style: styles.cardHead },
          e("h3", { style: styles.cardTitle }, "工具链探测"),
          e("p", { style: styles.cardNote }, "依据上方配置路径执行探测，路径留空时启用自动检索。"),
        ),
        e(
          "div",
          { style: styles.row },
          e("button", { type: "button", style: styles.button, disabled: probing, onClick: () => void runProbe() }, probing ? "探测中…" : "探测工具链"),
        ),
        probeError === "" ? null : e("p", { style: styles.error }, probeError),
        probe === null
          ? e("p", { style: styles.muted }, "尚未执行探测。探测仅读取工具版本信息，不会执行安装操作。")
          : e(
              "div",
              { style: { display: "flex", flexDirection: "column", gap: "8px" } },
              e("p", { style: styles.note }, String(probe.message ?? "")),
              capabilityChips(probe.capabilities),
              e("ul", { style: styles.list }, tools.map((tool, index) => toolRow(tool, index))),
            ),
      );

      const planSteps = plan !== null && typeof plan === "object" ? plan.steps : null;
      const planDownload = plan !== null && typeof plan === "object" ? plan.download : null;
      const installLines =
        installState !== null && typeof installState === "object" && Array.isArray(installState.lines) ? installState.lines : [];
      const installSteps = installState !== null && typeof installState === "object" ? installState.steps : null;

      const installCard = e(
        "section",
        { style: styles.card },
        e(
          "div",
          { style: styles.cardHead },
          e("h3", { style: styles.cardTitle }, "工具链安装"),
          e("p", { style: styles.cardNote }, "首先生成安装方案（不会下载或写入文件），确认后再执行安装。"),
        ),
        e(
          "div",
          { style: styles.row },
          e("button", { type: "button", style: styles.button, disabled: planning, onClick: () => void runPlan() }, planning ?"生成方案中…" : "生成安装方案"),
          plan !== null && !confirmInstall && taskId === ""
            ? e("button", { type: "button", style: styles.buttonDanger, onClick: () => setConfirmInstall(true) }, "执行安装")
            : null,
        ),
        planError === "" ? null : e("p", { style: styles.error }, planError),
        plan === null
          ? null
          : e(
              "div",
              { style: { display: "flex", flexDirection: "column", gap: "8px" } },
              e("p", { style: styles.note }, String(plan.message ?? "")),
              // 没有可做的步骤时（工具链已完整）仅保留该说明：不再画"目标/包/下载"与七行"已跳过"，
              // 否则一张"无需安装"的卡片会显得比需要安装的还长。
              Array.isArray(planSteps) && planSteps.length > 0
                ? e(
                    "p",
                    { style: styles.muted },
                    "目标：" + String(plan.msys64 ?? "（未知）") +
                      " · 包：" + (Array.isArray(plan.packages) ? plan.packages.join(" ") : "") +
                      " · 下载：" + formatBytes(planDownload !== null && typeof planDownload === "object" ? planDownload.bytes : 0) +
                      (planDownload !== null && typeof planDownload === "object" && planDownload.cached === true ? "（已缓存）" : ""),
                  )
                : null,
              Array.isArray(planSteps) && planSteps.length > 0 ? stepList(planSteps) : null,
              String(plan.nextStep ?? "") === "" ? null : e("p", { style: styles.muted }, "下一步：" + String(plan.nextStep)),
              Array.isArray(plan.notes) && plan.notes.length > 0
                ? e("ul", { style: styles.list }, plan.notes.map((note, index) => e("li", { key: index, style: styles.muted }, String(note))))
                : null,
            ),
        confirmInstall
          ? e(
              "div",
              { style: { ...styles.row, gap: "10px" } },
              e("p", { style: styles.note }, "在本机执行安装：系统将下载安装包并解压至目标目录，该过程需要数分钟。"),
              e("button", { type: "button", style: styles.buttonDanger, disabled: starting, onClick: () => void startInstall() }, starting ? "启动中…" : "确认安装"),
              e("button", { type: "button", style: styles.button, disabled: starting, onClick: () => setConfirmInstall(false) }, "取消"),
            )
          : null,
        installError === "" ? null : e("p", { style: styles.error }, installError),
        // 结果块用 installState 而不是 taskId 做判据：轮询结束时组件会清掉 taskId 去重读配置，
        // 只看 taskId 的话「安装成功 / 失败」会连同日志一起从面板上消失，用户看不到最终结论。
        taskId === "" && installState === null
          ? null
          : e(
              "div",
              { style: { display: "flex", flexDirection: "column", gap: "8px" } },
              taskId === ""
                ? null
                : e(
                    "p",
                    { style: styles.muted },
                    "安装任务ID： " + taskId + " · " +
                      (installState !== null && typeof installState === "object" ? String(installState.status ?? "running") : "running"),
                  ),
              installState !== null && typeof installState === "object" && String(installState.message ?? "") !== ""
                ? e("p", { style: styles.note }, String(installState.message))
                : null,
              stepList(installSteps),
              installLines.length === 0
                ? null
                : e("pre", { style: styles.pre }, installLines.slice(-60).join("\n")),
            ),
      );

      /* 调试台设置（S238）：快捷键一览 + Tab 宽度 + 布局复位。 */
      const shortcutRow = (item) =>
        e(
          "div",
          {
            key: item.keys,
            style: {
              display: "grid",
              gridTemplateColumns: "190px minmax(0, 1fr)",
              alignItems: "baseline",
              gap: "10px",
              padding: "5px 0",
              borderBottom: D32_HAIR,
            },
          },
          e(
            "span",
            {
              style: {
                fontFamily: D32_FONT_CODE,
                fontSize: "11.5px",
                whiteSpace: "nowrap",
                color: "var(--d32-text-2)",
                border: "1px solid var(--d32-line-2)",
                borderRadius: "4px",
                padding: "1px 6px",
                justifySelf: "start",
              },
            },
            item.keys,
          ),
          e("span", { style: { fontSize: "12px", color: "var(--d32-text-2)", minWidth: 0, lineHeight: "1.6" } }, item.action),
        );

      const debugCard = e(
        "section",
        { style: styles.card },
        e("h3", { style: styles.cardTitle }, "调试台"),
        e(
          "p",
          { style: styles.lead },
          "调试台的代码区是可编辑的，快捷键沿用 VSCode 的习惯；下面列出当前生效的全部按键。",
        ),
        e(
          "div",
          { style: { marginTop: "4px" } },
          e("div", { style: styles.cardTitle }, "快捷键"),
          WB_SHORTCUTS.map(shortcutRow),
        ),
        e(
          "div",
          { style: { marginTop: "14px", display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" } },
          e("span", { style: styles.muted }, "Tab 缩进宽度"),
          e(
            "select",
            {
              value: String(wbKeys.tabSize),
              onChange: (event) => {
                const next = Object.assign({}, wbKeys, { tabSize: Number(event.target.value) });
                setWbKeys(next);
                writeWbKeys(next);
              },
            },
            WB_TAB_SIZES.map((size) => e("option", { key: String(size), value: String(size) }, String(size) + " 空格")),
          ),
          e(
            "button",
            {
              type: "button",
              title: "侧栏、底部面板与会话栏的宽度存不住时，用这个回到默认值",
              onClick: () => {
                try {
                  window.localStorage.removeItem(WB_LAYOUT_KEY);
                  setLayoutNote("布局已重置：重新打开调试台后生效");
                } catch {
                  setLayoutNote("清不掉浏览器存档：检查是否禁用了 localStorage");
                }
              },
            },
            "重置调试台布局",
          ),
        ),
        layoutNote === "" ? null : e("p", { style: styles.note }, layoutNote),
      );

      return e(
        "div",
        { style: styles.root },
        e("h2", { style: styles.title }, "DSH-STM32 设置"),
        e(
          "p",
          { style: styles.lead },
          "本面板仅管理本机 STM32 工具链的位置、缺失检测与安装流程。项目编译、烧录、调试请继续使用斜杠命令，面板不会修改用户工程文件。",
        ),
        configCard,
        probeCard,
        installCard,
        debugCard,
      );
    }

    /* ------------------------------ 调试台 ------------------------------ */

    /*
     * 调试台（conversation.view 标签，id: stm32-debug）。
     *
     * 数据只有一个来源：宿主侧事件总线的 SSE 流 /dsh-stm32/api/events。
     * 面板自己不留第二份账本，重连时按 lastSeq 续播，断线不会丢段。
     *
     * 布局是停靠网格：左时间线、中详情、右通道，面板可收起进抽屉、可拖分隔条改宽，
     * 宽度与收起状态存 localStorage，下次打开保持原样。
     */

    const DEBUG_LAYOUT_KEY = "dsh-stm32.debug.layout.v1";
    /** 工程选择的记忆键：一个会话一份，换会话不串（S82）。 */
    const DEBUG_PROJECT_KEY = (session) => "dsh-stm32.debug.project.v1:" + (session === "" ? "unbound" : session);
    const DEBUG_EVENT_CAP = 2000;
    const DEBUG_RECONNECT_MS = 1500;

    /**
     * 视觉基调（S89）：瑞士国际主义。
     *
     * 版式取自 guizang-ppt-skill 风格 B：全无衬线、单一强调色、直角、发丝线、
     * 等宽大写小标、极大的字号对比。底色与文字色一律取宿主设计令牌，深的浅的
     * 都交给宿主切换，面板不写死任何底色（用户 m07178）。
     */
    const D32_FONT_CODE = "var(--ds-font-family-code, ui-monospace, SFMono-Regular, Menlo, monospace)";
    /** 界面字体：与知识库面板一致的系统字体栈（S231）。 */
    const D32_UI_FONT = 'system-ui, "Segoe UI", "Microsoft YaHei", sans-serif';
    /** 警告色：宿主 light/dark 各自有对应值（S88）。 */
    const D32_WARN = "var(--d32-warn)";
    /** 强调色（S89）：只用于选中的页签、关键数值、焦点环与选中行。 */
    const D32_ACCENT = "var(--d32-accent)";
    /** 错误色（S229）：只用于「读不了 / 写不了」这类必须看见的失败。 */
    const D32_ERR = "var(--d32-err)";
    const D32_HAIR = "1px solid var(--d32-line)";
    /** 面板里的小按钮（S170.1）：与分段控件同一套令牌，别在每处内联重复。 */
    const D32_BUTTON = {
      background: "var(--d32-raise)",
      border: "1px solid var(--d32-line-2)",
      borderRadius: "6px",
      color: "var(--d32-text-2)",
      fontFamily: D32_UI_FONT,
      fontSize: "12px",
      padding: "4px 10px",
      cursor: "pointer",
    };
    /** 等宽大写小标：栏目标题、状态项、元数据（S89）。 */
    const D32_LABEL_MONO = {
      fontFamily: D32_UI_FONT,
      fontSize: "11.5px",
      letterSpacing: "0",
      lineHeight: "16px",
      textTransform: "none",
    };
    const debugStyles = {
      main: {
        display: "flex",
        flexDirection: "column",
        gap: "0",
        flex: "1 1 auto",
        minWidth: "0",
        minHeight: "0",
        padding: "0",
        overflow: "hidden",
      },
      navItem: { display: "flex", alignItems: "center", gap: "6px", width: "100%", height: "30px", padding: "0 8px", border: 0, background: "transparent", color: "var(--d32-text-2)", fontFamily: "inherit", fontSize: "13px", textAlign: "left", cursor: "pointer" },
      navItemOn: { background: "var(--d32-text)", color: "var(--d32-bg)" },
      navLabel: { flex: "1 1 auto", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
      navBadge: Object.assign({}, D32_LABEL_MONO, { opacity: 0.85 }),
      page: {
        display: "grid",
        /* 单页（S228）：左栏已撤，只剩一列；两列会让内容挤进原来 176px 的导航位。 */
        gridTemplateColumns: "minmax(0, 1fr)",
        gridTemplateRows: "minmax(0, 1fr)",
        height: "100%",
        minHeight: "0",
        overflow: "hidden",
        gap: "0",
        padding: "0",
        color: "var(--d32-text)",
        fontSize: "13px",
        lineHeight: "1.5",
        boxSizing: "border-box",
      },
      /** 报头：等宽大写小标 + 发丝线收尾（S89）。 */
      header: {
        display: "flex",
        flexDirection: "column",
        gap: "12px",
        padding: "0 0 16px",
        borderBottom: "1px solid var(--d32-text)",
      },
      eyebrow: Object.assign({}, D32_LABEL_MONO, {
        display: "flex",
        alignItems: "baseline",
        gap: "12px",
        flexWrap: "wrap",
        color: "var(--d32-text-3)",
      }),
      eyebrowTag: { color: "var(--d32-text)", fontWeight: 600 },
      title: { margin: 0, fontSize: "28px", fontWeight: 300, letterSpacing: "-0.02em", lineHeight: 1.15 },
      lead: {
        margin: 0,
        maxWidth: "620px",
        fontSize: "13px",
        lineHeight: 1.7,
        color: "var(--d32-text-2)",
      },
      /** 统计条：外框一条线，格子之间只靠竖线分。 */
      stats: { display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 1fr))", border: D32_HAIR },
      stat: { padding: "10px 12px 12px", borderLeft: "1px solid var(--d32-line)", minWidth: "0" },
      statLabel: Object.assign({}, D32_LABEL_MONO, { color: "var(--d32-text-3)" }),
      statValue: {
        marginTop: "2px",
        fontSize: "26px",
        fontWeight: 300,
        lineHeight: 1.2,
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      },
      statValueSmall: {
        marginTop: "4px",
        fontFamily: D32_FONT_CODE,
        fontSize: "12px",
        lineHeight: 1.5,
        color: "var(--d32-text-2)",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      },
      statNote: { marginTop: "2px", fontSize: "12px", color: "var(--d32-text-3)" },
      spacer: { flex: "1 1 auto" },
      panel: {
        display: "flex",
        flexDirection: "column",
        minWidth: "0",
        minHeight: "0",
        border: "1px solid var(--d32-line)",
        background: "transparent",
        overflow: "hidden",
      },
      panelHead: {
        display: "flex",
        alignItems: "center",
        gap: "8px",
        padding: "8px 12px 6px",
        borderBottom: "1px solid var(--d32-text)",
        fontSize: "13px",
        fontWeight: 600,
        color: "var(--d32-text)",
        cursor: "default",
        userSelect: "none",
      },
      panelBody: { flex: "1 1 auto", overflow: "auto", minHeight: "0" },
      row: {
        display: "flex",
        gap: "10px",
        padding: "8px 12px",
        cursor: "pointer",
        borderBottom: "1px solid var(--d32-line-2)",
        alignItems: "baseline",
      },
      rowTime: {
        color: "var(--d32-text-3)",
        fontVariantNumeric: "tabular-nums",
        flex: "0 0 auto",
        fontFamily: D32_FONT_CODE,
        fontSize: "11px",
      },
      rowKind: {
        color: "var(--d32-text-2)",
        fontFamily: D32_FONT_CODE,
        fontSize: "11px",
        letterSpacing: "0.02em",
        flex: "0 0 auto",
        maxWidth: "150px",
        overflow: "hidden",
        textOverflow: "ellipsis",
        whiteSpace: "nowrap",
      },
      rowText: { flex: "1 1 auto", minWidth: "0", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
      // 空态是人话，不是标签：不用等宽大写，读起来像一句说明（S220）。
      empty: {
        padding: "22px 14px",
        color: "var(--d32-text-3)",
        textAlign: "center",
        fontSize: "12.5px",
        lineHeight: "1.7",
      },
      mono: { fontFamily: D32_FONT_CODE, fontSize: "11px" },
      pre: {
        margin: 0,
        padding: "10px 12px",
        whiteSpace: "pre-wrap",
        wordBreak: "break-word",
        fontFamily: D32_FONT_CODE,
        fontSize: "11px",
        lineHeight: "1.7",
        color: "var(--d32-text-2)",
        background: "var(--d32-panel)",
        border: "1px solid var(--d32-line)",
      },
      input: {
        height: "30px",
        padding: "0 8px",
        font: "inherit",
        fontSize: "12px",
        color: "var(--d32-text)",
        background: "transparent",
        border: D32_HAIR,
        minWidth: "140px",
        outline: "none",
      },
      button: {
        height: "30px",
        padding: "0 12px",
        font: "inherit",
        fontSize: "12px",
        fontWeight: 500,
        color: "var(--d32-text)",
        background: "transparent",
        border: "1px solid var(--d32-line)",
        cursor: "pointer",
      },
    };

    /**
     * 面板样式表（S85 建、S88 对齐编队页、S89 改瑞士国际主义）。
     *
     * 内联样式做不了 hover、焦点环、页签下划线、直角与滚动条；
     * `--d32-accent` 在这里落到宿主强调色上，深浅色由宿主给值。
     */
    const DEBUG_CSS = [
  /* 外观令牌：VS Code 2026 的 Dark Modern / Light Modern（S262） */
  ".d32-page { --d32-bg: #1f1f1f; --d32-panel: #181818; --d32-raise: #2b2b2b; --d32-line: #2b2b2b; --d32-line-2: #3c3c3c; --d32-text: #cccccc; --d32-text-2: #9d9d9d; --d32-text-3: #868686; --d32-accent: #0078d4; --d32-sel: #04395e; --d32-hover: #2a2d2e; --d32-ok: #89d185; --d32-warn: #cca700; --d32-err: #f85149; --d32-r: 2px; --d32-font: \"Segoe UI\", system-ui, sans-serif; --d32-mono: Consolas, \"Courier New\", monospace; --d32-syn-comment: #6a9955; --d32-syn-keyword: #c586c0; --d32-syn-type: #4ec9b0; --d32-syn-function: #dcdcaa; --d32-syn-variable: #9cdcfe; --d32-syn-constant: #4fc1ff; --d32-syn-string: #ce9178; --d32-syn-number: #b5cea8; --d32-syn-preproc: #d7ba7d; --d32-syn-operator: #d4d4d4; }",
  ".d32-page[data-scheme=\"light\"] { --d32-bg: #ffffff; --d32-panel: #f8f8f8; --d32-raise: #e5e5e5; --d32-line: #e5e5e5; --d32-line-2: #cecece; --d32-text: #3b3b3b; --d32-text-2: #616161; --d32-text-3: #717171; --d32-accent: #005fb8; --d32-sel: #e8e8e8; --d32-hover: #f2f2f2; --d32-ok: #008000; --d32-warn: #8a6d00; --d32-err: #cd3131; --d32-syn-comment: #008000; --d32-syn-keyword: #0000ff; --d32-syn-type: #267f99; --d32-syn-function: #795e26; --d32-syn-variable: #001080; --d32-syn-constant: #0070c1; --d32-syn-string: #a31515; --d32-syn-number: #098658; --d32-syn-preproc: #af00db; --d32-syn-operator: #3b3b3b; }",
  /* 壳 */
  ".d32-page { background: var(--d32-bg); color: var(--d32-text); font-family: var(--d32-font); font-size: 13px; line-height: 1.45; }",
  ".d32-page *, .d32-page *::before, .d32-page *::after { box-sizing: border-box; }",
  ".d32-main { display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; }",
  ".d32-page { display: flex; flex-direction: column; flex: 1 1 auto; min-width: 0; min-height: 0; height: 100%; }",
  ".d32-app { position: relative; display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden; background: var(--d32-bg); color: var(--d32-text); }",
  ".d32-workbench { display: flex; flex-direction: row; flex: 1 1 auto; min-height: 0; min-width: 0; overflow: hidden; }",
  /* 按钮与输入：VS Code 的形状是 2px 直角感 */
  ".d32-page button { font-family: var(--d32-font); font-size: 12px; color: var(--d32-text); background: var(--d32-raise); border: 1px solid var(--d32-line-2); border-radius: var(--d32-r); padding: 3px 10px; cursor: pointer; }",
  ".d32-page button:hover:not(:disabled) { background: var(--d32-hover); }",
  ".d32-page button:active:not(:disabled) { background: var(--d32-line); }",
  ".d32-page button:disabled { opacity: 0.45; cursor: default; }",
  ".d32-page button[data-variant=\"primary\"] { background: var(--d32-accent); border-color: var(--d32-accent); color: #ffffff; }",
  ".d32-page button[data-variant=\"primary\"]:hover:not(:disabled) { filter: brightness(1.08); }",
  ".d32-page button:focus-visible { outline: 1px solid var(--d32-accent); outline-offset: 1px; }",
  ".d32-page input:not([class*=\"cm-\"]), .d32-page textarea:not([class*=\"cm-\"]), .d32-page select { font-family: var(--d32-font); font-size: 12px; color: var(--d32-text); background: var(--d32-raise); border: 1px solid var(--d32-line-2); border-radius: var(--d32-r); padding: 3px 8px; }",
  ".d32-page input:not([class*=\"cm-\"]):focus, .d32-page textarea:not([class*=\"cm-\"]):focus, .d32-page select:focus { outline: none; border-color: var(--d32-accent); }",
  ".d32-page [data-clickable-row]:hover { background: var(--d32-hover); }",
  /* 标题栏与页签 */
  ".d32-titlebar { display: flex; align-items: center; gap: 8px; border-bottom: 1px solid var(--d32-line); background: var(--d32-panel); }",
  ".d32-titlebar [data-tab] { color: var(--d32-text-2); border-right: 1px solid var(--d32-line); }",
  ".d32-titlebar [data-on=\"1\"] { color: var(--d32-text); background: var(--d32-bg); }",
  ".d32-page .d32-chat-toggle[data-on=\"1\"] { background: var(--d32-accent); border-color: var(--d32-accent); color: #ffffff; }",
  /* 活动条 */
  ".d32-dbg-backend { display: flex; align-items: center; gap: 6px; padding: 6px 8px; border-bottom: 1px solid color-mix(in srgb, currentColor 8%, transparent); }",
  ".d32-dbg-section { border-bottom: 1px solid color-mix(in srgb, currentColor 8%, transparent); }",
  ".d32-dbg-head { display: flex; align-items: center; gap: 4px; padding: 4px 8px; font-size: 11px; letter-spacing: 0.02em; }",
  ".d32-dbg-chev { display: inline-flex; align-items: center; justify-content: center; width: 16px; height: 16px; padding: 0; border: 0; background: transparent; color: var(--d32-fg); opacity: 0.75; cursor: pointer; }",
  ".d32-dbg-chev .codicon { font-size: 12px; }",
  ".d32-dbg-title { flex: 1 1 auto; text-transform: none; }",
  ".d32-dbg-actions { display: flex; align-items: center; gap: 4px; }",
  ".d32-dbg-body { padding: 0 8px 6px 20px; display: flex; flex-direction: column; gap: 3px; }",
  ".d32-dbg-list { display: flex; flex-direction: column; gap: 1px; }",
  ".d32-dbg-row { display: flex; align-items: center; gap: 6px; }",
  ".d32-dbg-row input[type=checkbox] { width: 12px; height: 12px; margin: 0; }",
  ".d32-dbg-link { padding: 0; border: 0; background: transparent; color: var(--vscode-textLink-foreground, #4daafc); font-family: ui-monospace, monospace; font-size: 11px; text-align: left; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
  ".d32-dbg-link:hover { text-decoration: underline; }",
  ".d32-debug-icon { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 22px; padding: 0; border: 0; border-radius: 3px; background: transparent; color: var(--vscode-foreground); cursor: pointer; }",
  ".d32-debug-icon:hover { background: var(--vscode-toolbar-hoverBackground, var(--d32-hover)); }",
  ".d32-debug-icon .codicon { font-size: 16px; }",
  ".d32-debug-toolbar { position: absolute; top: 30px; right: 12px; z-index: 5; display: flex; align-items: center; gap: 4px; padding: 3px 6px; border-radius: 4px; background: color-mix(in srgb, var(--d32-bg) 88%, transparent); border: 1px solid var(--d32-hair); }",
  ".d32-debug-status { margin-left: 6px; font-family: var(--d32-ui-font); font-size: 11px; opacity: 0.75; }",
  ".d32-editor-tabs .d32-tab-close { display: flex; align-items: center; justify-content: center; width: 16px; height: 16px; padding: 0; border: 0; border-radius: 2px; background: transparent; color: inherit; opacity: 0; }",
  ".d32-editor-tabs [data-on=\"1\"] .d32-tab-close { opacity: 0.78; }",
  ".d32-editor-tabs [data-tab=\"1\"]:hover .d32-tab-close { opacity: 0.78; }",
  ".d32-editor-tabs .d32-tab-close:hover { background: var(--d32-hover); opacity: 1; }",
  ".d32-editor-tabs .d32-tab-close .codicon { font-size: 14px; }",
  ".d32-activity { display: flex; flex-direction: column; align-items: stretch; border-right: 1px solid var(--d32-line); background: var(--d32-bg); padding: 2px 0 6px; }",
  ".d32-activity button { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 4px; height: 54px; padding: 0 2px; border: 0; border-left: 2px solid transparent; border-radius: 0; background: transparent; color: var(--d32-text-3); font-family: var(--d32-font); cursor: pointer; }",
  ".d32-activity button span { font-family: var(--d32-font); font-size: 10.5px; line-height: 1.15; letter-spacing: 0; white-space: nowrap; }",
  ".d32-activity button[data-on=\"1\"] { color: #ffffff; border-left-color: var(--d32-accent); background: transparent; }",
  ".d32-activity button:hover { color: var(--d32-text-2); }",
  ".d32-activity button[data-on=\"1\"]:hover { color: var(--d32-text); }",
  ".d32-activity .codicon { font-size: 24px; }",
  /* 右栏活动条（S282）：和左栏同款，只是更窄、强调条在左侧贴边 */
  ".d32-right-activity { flex: 0 0 48px; width: 48px; min-width: 48px; max-width: 48px; border-right: 0; border-left: 1px solid var(--d32-line); padding: 2px 0 6px; }",
  ".d32-right-activity .d32-ract { position: relative; height: 52px; gap: 3px; }",
  ".d32-right-activity .codicon { font-size: 20px; }",
  ".d32-right-activity .d32-ract-label { font-size: 10px; line-height: 12px; white-space: nowrap; }",
  ".d32-right-activity .d32-ract-count { position: absolute; top: 4px; right: 5px; min-width: 14px; height: 14px; padding: 0 3px; box-sizing: border-box; border-radius: 7px; background: var(--d32-accent); color: #ffffff; font-family: var(--d32-font); font-size: 9px; line-height: 14px; text-align: center; letter-spacing: 0; }",
  ".d32-assist-select { outline: none; }",
  ".d32-assist-select:focus { border-color: var(--d32-accent); }",
  /* 侧栏与文件树 */
  ".d32-sidebar { border-right: 1px solid var(--d32-line); background: var(--d32-panel); }",
  ".d32-page .d32-file, .d32-page .d32-group { display: flex; align-items: center; gap: 6px; width: 100%; border: 0; border-radius: 0; background: transparent; padding: 3px 8px 3px 22px; color: var(--d32-text); font-size: 12px; text-align: left; }",
  ".d32-file { font-size: 12px; padding: 3px 8px 3px 22px; }",
  ".d32-group { font-size: 12px; padding: 3px 8px; color: var(--d32-text); }",
  ".d32-file:hover, .d32-group:hover { background: var(--d32-hover); }",
  ".d32-file[data-on=\"1\"] { background: var(--d32-sel); color: #ffffff; }",
  ".d32-file .codicon, .d32-group .codicon { font-size: 14px; flex: 0 0 auto; }",
  /* 编辑器页签 */
  ".d32-editor-tabs { display: flex; align-items: stretch; border-bottom: 1px solid var(--d32-line); background: var(--d32-panel); scrollbar-width: none; overflow-y: hidden; }",
  ".d32-editor-tabs::-webkit-scrollbar { height: 0; width: 0; display: none; }",
  ".d32-editor-tabs [data-tab] { align-self: stretch; }",
  ".d32-editor-tabs [data-tab] { display: flex; align-items: center; gap: 6px; border: 0; border-right: 1px solid var(--d32-line); border-top: 1px solid transparent; border-radius: 0; background: var(--d32-panel); color: var(--d32-text-2); font-size: 12px; padding: 0 10px; }",
  ".d32-editor-tabs [data-tab]:hover { background: var(--d32-hover); }",
  ".d32-editor-tabs [data-tab][data-on=\"1\"] { background: var(--d32-bg); color: var(--d32-text); border-top-color: var(--d32-accent); }",
  ".d32-editor-tabs .codicon { font-size: 13px; }",
  /* 编辑内核 */
  ".d32-cm6 { flex: 1 1 auto; min-height: 0; min-width: 0; overflow: hidden; }",
  ".d32-lsp-pop { position: fixed; z-index: 60; max-width: 520px; padding: 6px 8px; background: var(--vscode-editorHoverWidget-background, #252526); background-color: var(--d32-raise, #252526); color: var(--vscode-editorHoverWidget-foreground, var(--d32-text)); border: 1px solid var(--vscode-editorHoverWidget-border, var(--d32-line)); border-radius: 3px; box-shadow: 0 4px 16px rgba(0,0,0,.45); font-family: var(--d32-mono); font-size: 12px; white-space: pre-wrap; }",
  ".d32-lsp-pop-hint { margin-top: 4px; opacity: .55; font-size: 11px; }",
  ".d32-cm-toast { position: absolute; left: 50%; bottom: 18px; transform: translateX(-50%); max-width: 70%; padding: 6px 10px; border: 1px solid var(--d32-line); background: var(--d32-raise, #252526); color: var(--d32-text); font-size: 11px; border-radius: 3px; z-index: 6; pointer-events: none; }",
  ".d32-lsp-code { margin: 4px 0; padding: 6px 8px; background: rgba(255,255,255,.06); border-radius: 2px; overflow-x: auto; }",
  ".d32-lsp-head { margin-top: 6px; font-weight: 600; color: var(--d32-text); }",
  ".d32-lsp-menu { padding: 4px; min-width: 220px; font-family: var(--d32-ui-font); }",
  ".d32-lsp-menu-item { display: flex; align-items: center; gap: 12px; width: 100%; padding: 4px 8px; background: transparent; border: 0; color: var(--d32-text); font-family: var(--d32-ui-font); font-size: 12px; text-align: left; border-radius: 2px; cursor: pointer; }",
  ".d32-lsp-menu-item:hover { background: var(--vscode-menu-selectionBackground, var(--d32-hover)); }",
  ".d32-lsp-menu-key { margin-left: auto; opacity: .6; font-size: 11px; }",
  ".d32-lsp-refs { position: absolute; right: 8px; top: 8px; bottom: 8px; width: 320px; z-index: 40; display: flex; flex-direction: column; background: var(--d32-panel); border: 1px solid var(--d32-line); border-radius: 3px; box-shadow: 0 6px 18px rgba(0,0,0,.45); overflow: hidden; }",
  ".d32-lsp-refs-head { display: flex; align-items: center; gap: 6px; padding: 4px 8px; font-size: 12px; border-bottom: 1px solid var(--d32-line); }",
  ".d32-lsp-refs-close { background: transparent; border: 0; color: var(--d32-text); cursor: pointer; }",
  ".d32-lsp-ref { background: transparent; border: 0; border-bottom: 1px solid color-mix(in srgb, currentColor 8%, transparent); color: var(--d32-text); font-family: var(--d32-mono); font-size: 11px; text-align: left; padding: 3px 8px; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
  ".d32-lsp-ref:hover { background: var(--d32-hover); }",
  ".d32-cm6 .cm-editor { height: 100%; background: var(--d32-bg); color: var(--d32-text); font-family: var(--d32-mono); font-size: 12px; }",
  ".d32-cm6 .cm-editor.cm-focused { outline: none; }",
  ".d32-cm6 .cm-gutters, .d32-page .cm-gutters { background: var(--d32-bg); color: var(--d32-text-3); border-right: 1px solid var(--d32-line); }",
  ".d32-page .cm-lineNumbers .cm-gutterElement { padding: 0 10px 0 12px; min-width: 44px; }",
  ".d32-page .cm-lineNumbers .cm-gutterElement.cm-activeLineGutter { color: var(--d32-text); }",
  ".d32-page .cm-selectionBackground, .d32-page .cm-content ::selection { background: var(--d32-sel) !important; }",
  ".d32-page .cm-content { caret-color: var(--d32-text); }",
  /* 底栏 */
  ".d32-dock { display: flex; flex-direction: column; border-top: 1px solid var(--d32-line); background: var(--d32-panel); }",
  ".d32-dock [data-tab] { display: flex; align-items: center; gap: 6px; border: 0; border-bottom: 1px solid transparent; border-radius: 0; background: transparent; color: var(--d32-text-2); font-size: 12px; padding: 0 10px; }",
  ".d32-dock [data-tab]:hover { background: var(--d32-hover); }",
  ".d32-dock [data-tab][data-on=\"1\"] { color: var(--d32-text); border-bottom-color: var(--d32-accent); }",
  ".d32-dock .codicon { font-size: 13px; }",
  /* 通道工作台（S292）：左栏配置、黑底画布、底栏两行工具栏 */
  ".d32-wave-config { display: flex; flex-direction: column; gap: 10px; height: 100%; min-height: 0; overflow: auto; padding: 8px 12px 12px; }",
  ".d32-wave-block { border: 1px solid var(--d32-hair); border-radius: 4px; background: var(--vscode-sideBar-background, var(--vscode-editor-background)); }",
  ".d32-wave-block-head-actions { display: flex; align-items: center; gap: 4px; }",
  ".d32-wave-block-title { flex: 1 1 auto; }",
  ".d32-wave-block-head { display: flex; align-items: center; gap: 8px; padding: 6px 10px; font-family: var(--d32-ui-font); font-size: 11px; font-weight: 600; letter-spacing: 0.04em; color: var(--vscode-foreground); border-bottom: 1px solid var(--d32-hair); }",
  ".d32-wave-block-body { display: flex; flex-direction: column; gap: 6px; padding: 8px 10px; }",
  ".d32-wave-field { display: flex; align-items: center; gap: 8px; min-width: 0; }",
  ".d32-wave-label { flex: 0 0 58px; font-family: var(--d32-ui-font); font-size: 11px; color: var(--vscode-descriptionForeground); }",
  ".d32-wave-combo { display: flex; flex: 1 1 auto; min-width: 0; gap: 4px; }",
  ".d32-wave-input::-webkit-calendar-picker-indicator { opacity: 0.75; cursor: pointer; }",
  ".d32-wave-combo .d32-wave-input { flex: 1 1 auto; min-width: 0; font-family: var(--d32-font-code); }",
  ".d32-wave-source-tabs { display: flex; align-items: stretch; gap: 0; margin: 0 0 8px; border: 1px solid var(--d32-hair); border-radius: 3px; overflow: hidden; }",
  ".d32-wave-source-tab { flex: 1 1 0; height: 24px; font-family: var(--d32-ui-font); font-size: 11px; color: var(--d32-text-3); background: transparent; border: 0; cursor: pointer; }",
  ".d32-wave-source-tab + .d32-wave-source-tab { border-left: 1px solid var(--d32-hair); }",
  ".d32-wave-source-tab[data-on=\"true\"] { color: #ffffff; background: var(--vscode-button-background, #0e639c); }",
  ".d32-wave-radio { display: flex; flex: 1 1 auto; gap: 10px; align-items: center; min-width: 0; flex-wrap: wrap; }",
  ".d32-wave-select { flex: 1 1 auto; min-width: 0; height: 22px; padding: 0 4px; font-family: var(--d32-ui-font); font-size: 11px; color: var(--vscode-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--d32-hair)); border-radius: 3px; }",
  ".d32-wave-radio-item { display: inline-flex; align-items: center; gap: 4px; font-family: var(--d32-ui-font); font-size: 11px; color: var(--d32-text); white-space: nowrap; }",
  ".d32-wave-radio-item input { width: 12px; height: 12px; margin: 0; }",
  ".d32-wave-params.is-off { opacity: .45; pointer-events: none; }",
  ".d32-wave-select, .d32-wave-input { flex: 1 1 auto; min-width: 0; height: 22px; padding: 0 6px; font-family: var(--d32-ui-font); font-size: 11px; color: var(--vscode-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--d32-hair)); border-radius: 3px; outline: none; }",
  ".d32-wave-select:focus, .d32-wave-input:focus { border-color: var(--vscode-focusBorder, #3f8cff); }",
  ".d32-wave-number { flex: 0 0 92px; font-family: var(--d32-font-code); }",
  ".d32-wave-inline { display: flex; flex: 1 1 auto; align-items: center; gap: 6px; min-width: 0; }",
  ".d32-wave-mini { flex: 0 0 auto; height: 22px; padding: 0 8px; font-family: var(--d32-ui-font); font-size: 11px; color: var(--vscode-foreground); background: var(--vscode-button-secondaryBackground, var(--vscode-input-background)); border: 1px solid var(--d32-hair); border-radius: 3px; cursor: pointer; }",
  ".d32-wave-mini:hover { background: var(--vscode-toolbar-hoverBackground); }",
  ".d32-wave-row { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }",
  ".d32-wave-btn { height: 22px; padding: 0 8px; font-family: var(--d32-ui-font); font-size: 11px; color: var(--vscode-foreground); background: var(--vscode-button-secondaryBackground, var(--vscode-input-background)); border: 1px solid var(--d32-hair); border-radius: 3px; cursor: pointer; }",
  ".d32-wave-btn:hover:not(:disabled) { background: var(--vscode-toolbar-hoverBackground); }",
  ".d32-wave-btn:disabled { opacity: 0.45; cursor: default; }",
  ".d32-wave-toggle { height: 22px; min-width: 44px; padding: 0 8px; font-family: var(--d32-ui-font); font-size: 11px; color: var(--vscode-descriptionForeground); background: transparent; border: 1px solid var(--d32-hair); border-radius: 3px; cursor: pointer; }",
  ".d32-wave-toggle[data-on='1'] { color: var(--vscode-button-foreground, #ffffff); background: var(--vscode-button-background, #0e639c); border-color: transparent; }",
  ".d32-wave-port-desc { margin: 0 0 2px 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
  ".d32-wave-hint { font-family: var(--d32-ui-font); font-size: 10.5px; color: var(--vscode-descriptionForeground); line-height: 1.45; }",
  ".d32-wave-proto { display: flex; flex-direction: column; gap: 6px; }",

  ".d32-wave-note { padding: 6px 8px; font-family: var(--d32-ui-font); font-size: 10.5px; color: var(--vscode-inputValidation-infoForeground, var(--vscode-foreground)); background: var(--vscode-inputValidation-infoBackground, transparent); border: 1px solid var(--vscode-inputValidation-infoBorder, var(--d32-hair)); border-radius: 3px; }",
  ".d32-wave-seg { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; }",
  ".d32-wave-seg > button { height: 24px; padding: 0 4px; font-family: var(--d32-ui-font); font-size: 11px; color: var(--vscode-descriptionForeground); background: transparent; border: 1px solid var(--d32-hair); border-radius: 3px; cursor: pointer; }",
  ".d32-wave-seg > button:hover { background: var(--vscode-toolbar-hoverBackground); }",
  ".d32-wave-seg > button[data-on='1'] { color: var(--vscode-foreground); border-color: var(--d32-accent); background: var(--vscode-list-activeSelectionBackground, rgba(63,140,255,0.16)); }",
  ".d32-wave { background: #0b0f14; }",
  ".d32-wave-canvas { display: block; cursor: crosshair; }",
  ".d32-wave-tb-note { font-size: 11px; color: var(--d32-text-3); margin-left: 8px; }",
  ".d32-wave-quote { border-left: 2px solid var(--d32-accent, #4e94ff); border-right: 2px solid var(--d32-accent, #4e94ff); background: rgba(78,148,255,0.14); }",
  ".d32-wave-quote-btn { position: absolute; right: 4px; top: 4px; height: 22px; padding: 0 8px; font-size: 11px; border-radius: 3px; border: 1px solid var(--d32-accent, #4e94ff); background: var(--d32-accent, #4e94ff); color: #fff; cursor: pointer; }",
  ".d32-wave-uplot { cursor: crosshair; }",
  ".d32-wave-uplot .u-over, .d32-wave-uplot .u-under { background: transparent; }",
  ".d32-wave-topright { position: absolute; top: 8px; right: 10px; display: flex; align-items: center; gap: 6px; z-index: 4; }",
  ".d32-wave-badge { padding: 2px 7px; font-family: var(--d32-font-code); font-size: 10.5px; color: rgba(255,255,255,0.72); background: rgba(20,26,34,0.86); border: 1px solid rgba(255,255,255,0.12); border-radius: 10px; white-space: nowrap; }",
  ".d32-wave-badge[data-tone='ok'] { color: #7fd7a4; border-color: rgba(127,215,164,0.4); }",
  ".d32-wave-badge[data-tone='warn'] { color: #ffcf7f; border-color: rgba(255,207,127,0.4); }",
  ".d32-wave-badge[data-tone='err'] { color: #ff8f8f; border-color: rgba(255,143,143,0.45); }",
  ".d32-wave-gear { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; color: rgba(255,255,255,0.72); background: rgba(20,26,34,0.86); border: 1px solid rgba(255,255,255,0.12); border-radius: 4px; cursor: pointer; }",
  ".d32-wave-gear:hover { color: #ffffff; border-color: rgba(255,255,255,0.3); }",
  ".d32-wave-channels { gap: 2px; }",
  ".d32-wave-channel { display: flex; align-items: center; gap: 8px; width: 100%; height: 24px; padding: 0 6px; background: transparent; border: 1px solid transparent; border-radius: 3px; cursor: pointer; font-family: var(--d32-font-code); font-size: 11px; color: var(--vscode-foreground); text-align: left; }",
  ".d32-wave-channel:hover { background: var(--vscode-list-hoverBackground, rgba(255,255,255,0.06)); border-color: var(--d32-hair); }",
  ".d32-wave-channel[data-off='1'] { opacity: 0.45; }",
  ".d32-wave-channel[data-off='1'] .d32-wave-channel-dot { background: rgba(255,255,255,0.3) !important; }",
  ".d32-wave-channel-dot { flex: 0 0 8px; width: 8px; height: 8px; border-radius: 50%; }",
  ".d32-wave-channel-name { flex: 0 0 auto; min-width: 34px; }",
  ".d32-wave-channel-value { flex: 1 1 auto; text-align: right; font-variant-numeric: tabular-nums; color: var(--vscode-descriptionForeground); }",
  ".d32-watch { display: flex; flex-direction: column; gap: 10px; min-width: 0; }",
  ".d32-watch-row { display: flex; align-items: center; gap: 6px; min-width: 0; height: 22px; }",
  ".d32-watch-expr { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--d32-mono); font-size: 11.5px; }",
  ".d32-watch-value { flex: 0 0 auto; max-width: 46%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--d32-mono); font-size: 11.5px; font-variant-numeric: tabular-nums; color: var(--vscode-descriptionForeground); }",
  ".d32-watch-del { flex: 0 0 auto; width: 18px; height: 18px; padding: 0; font-family: var(--d32-font); font-size: 13px; line-height: 1; color: var(--d32-text-3); background: transparent; border: 0; border-radius: 3px; cursor: pointer; }",
  ".d32-watch-del:hover { color: var(--d32-err); background: var(--vscode-toolbar-hoverBackground); }",
  ".d32-wave-legend { position: absolute; top: 8px; left: 54px; display: flex; gap: 4px; flex-wrap: wrap; max-width: calc(100% - 220px); z-index: 3; }",
  ".d32-wave-legend-item { display: inline-flex; align-items: center; gap: 5px; height: 20px; padding: 0 7px; font-family: var(--d32-font-code); font-size: 10.5px; color: rgba(255,255,255,0.8); background: rgba(20,26,34,0.8); border: 1px solid rgba(255,255,255,0.1); border-radius: 3px; cursor: pointer; }",
  ".d32-wave-legend-item:hover { border-color: rgba(255,255,255,0.28); }",
  ".d32-wave-legend-item[data-off='1'] { opacity: 0.4; }",
  ".d32-wave-legend-item[data-off='1'] .d32-wave-legend-dot { background: rgba(255,255,255,0.3) !important; }",
  ".d32-wave-legend-dot { width: 7px; height: 7px; border-radius: 50%; flex: 0 0 auto; }",
  ".d32-wave-legend-name { letter-spacing: 0.02em; }",
  ".d32-wave-legend-value { color: rgba(255,255,255,0.55); }",
  ".d32-wave-brush { position: absolute; left: 46px; right: 48px; bottom: 0; height: 18px; z-index: 5; cursor: pointer; }",
  ".d32-wave-brush-track { position: absolute; left: 0; right: 0; top: 7px; height: 4px; border-radius: 2px; background: rgba(255,255,255,0.12); }",
  ".d32-wave-brush-window { position: absolute; top: 4px; height: 10px; border-radius: 3px; background: rgba(90,175,255,0.32); border: 1px solid rgba(90,175,255,0.7); cursor: grab; }",
  ".d32-wave-brush-handle { position: absolute; top: 2px; width: 6px; height: 14px; margin-left: -3px; border-radius: 2px; background: rgba(90,175,255,0.95); cursor: ew-resize; }",
  ".d32-wave-ybar { position: absolute; right: 6px; top: 16px; bottom: 30px; width: 8px; z-index: 5; border-radius: 4px; background: rgba(255,255,255,0.08); cursor: ns-resize; }",
  ".d32-wave-ybar-window { position: absolute; left: 0; right: 0; border-radius: 4px; background: rgba(90,175,255,0.5); border: 1px solid rgba(90,175,255,0.8); }",
  ".d32-wave-menu-shade { position: absolute; inset: 0; z-index: 8; background: transparent; }",
  ".d32-wave-menu { position: absolute; top: 38px; right: 10px; z-index: 9; width: 224px; display: flex; flex-direction: column; padding: 6px; background: var(--vscode-menu-background, #1b222b); border: 1px solid var(--vscode-menu-border, rgba(255,255,255,0.14)); border-radius: 5px; box-shadow: 0 8px 22px rgba(0,0,0,0.45); }",
  ".d32-wave-menu-tabs { display: flex; gap: 2px; padding-bottom: 6px; margin-bottom: 4px; border-bottom: 1px solid rgba(255,255,255,0.09); }",
  ".d32-wave-menu-tabs > button { flex: 1 1 0; height: 22px; font-family: var(--d32-ui-font); font-size: 11px; color: rgba(255,255,255,0.55); background: transparent; border: 0; border-radius: 3px; cursor: pointer; }",
  ".d32-wave-menu-tabs > button:hover { background: rgba(255,255,255,0.06); }",
  ".d32-wave-menu-tabs > button[data-on='1'] { color: #ffffff; background: rgba(63,140,255,0.24); }",
  ".d32-wave-menu-body { display: flex; flex-direction: column; gap: 6px; min-height: 60px; }",
  ".d32-wave-menu-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; }",
  ".d32-wave-menu-label { font-family: var(--d32-ui-font); font-size: 11px; color: rgba(255,255,255,0.7); }",
  ".d32-wave-menu-row .d32-wave-select { flex: 0 0 100px; height: 20px; }",
  ".d32-wave-menu-sub { margin-bottom: 4px; font-family: var(--d32-ui-font); font-size: 10.5px; color: rgba(255,255,255,0.5); }",
  ".d32-wave-menu-channels { display: grid; grid-template-columns: 1fr 1fr; gap: 2px 8px; }",
  ".d32-wave-menu-check { display: flex; align-items: center; gap: 5px; font-family: var(--d32-font-code); font-size: 10.5px; color: rgba(255,255,255,0.72); cursor: pointer; }",
  ".d32-wave-check { width: 12px; height: 12px; margin: 0; accent-color: var(--d32-accent); }",
  ".d32-wave-menu-actions { display: flex; gap: 6px; margin-top: 2px; }",
  ".d32-wave-menu-actions > button { flex: 1 1 0; height: 22px; font-family: var(--d32-ui-font); font-size: 11px; color: rgba(255,255,255,0.75); background: rgba(255,255,255,0.06); border: 1px solid rgba(255,255,255,0.12); border-radius: 3px; cursor: pointer; }",
  ".d32-wave-menu-actions > button:hover { background: rgba(255,255,255,0.12); }",
  ".d32-wave-toolbar { display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; min-width: 0; }",
  ".d32-wave-toolbar-row { display: flex; align-items: center; flex-wrap: wrap; gap: 6px; row-gap: 4px; min-height: 30px; padding: 3px 10px; border-bottom: 1px solid var(--d32-hair); white-space: nowrap; overflow: visible; }",
  ".d32-wave-toolbar-row:last-child { border-bottom: 0; }",
  ".d32-wave-diag { flex: 0 0 auto; font-family: var(--d32-mono); font-size: 10px; letter-spacing: 0.02em; color: var(--d32-text-3); }",
  ".d32-wave-diag.warn { color: #e8b339; }",
  ".d32-wave-diag.err { color: #f48771; }",
  ".d32-wave-tb-label { font-family: var(--d32-ui-font); font-size: 11px; color: var(--vscode-descriptionForeground); }",
  ".d32-wave-tb-input { width: 64px; height: 20px; padding: 0 5px; font-family: var(--d32-font-code); font-size: 11px; color: var(--vscode-foreground); background: var(--vscode-input-background); border: 1px solid var(--vscode-input-border, var(--d32-hair)); border-radius: 3px; outline: none; }",
  ".d32-wave-tb-input:focus { border-color: var(--vscode-focusBorder, #3f8cff); }",
  ".d32-wave-tb-wide { width: 76px; }",
  ".d32-wave-tb-text { flex: 1 1 auto; width: auto; min-width: 120px; font-family: var(--d32-font-code); }",
  ".d32-wave-tb-unit { font-family: var(--d32-font-code); font-size: 10.5px; color: var(--vscode-descriptionForeground); }",
  ".d32-wave-tb-sep { width: 1px; height: 14px; margin: 0 4px; background: var(--d32-hair); flex: 0 0 auto; }",
  ".d32-wave-select.d32-wave-tb-select { flex: 0 0 72px; width: 72px; height: 20px; }",
  ".d32-wave-tb-btn { height: 20px; padding: 0 7px; font-family: var(--d32-ui-font); font-size: 11px; color: var(--vscode-foreground); background: transparent; border: 1px solid var(--d32-hair); border-radius: 3px; cursor: pointer; }",
  ".d32-wave-tb-btn:hover { background: var(--vscode-toolbar-hoverBackground); }",
  ".d32-wave-tb-btn[data-on='1'] { color: #ffcf7f; border-color: rgba(255,207,127,0.5); }",
  ".d32-wave-tb-send { color: var(--vscode-button-foreground, #ffffff); background: var(--vscode-button-background, #0e639c); border-color: transparent; }",
  ".d32-wave-tb-send:hover { background: var(--vscode-button-hoverBackground, #1177bb); }",
  ".d32-wave-tb-hint { font-family: var(--d32-ui-font); font-size: 10.5px; color: var(--vscode-descriptionForeground); overflow: hidden; text-overflow: ellipsis; }",
  ".d32-wave-progress { position: relative; flex: 0 0 150px; height: 16px; border: 1px solid var(--d32-hair); border-radius: 3px; background: var(--vscode-input-background); overflow: hidden; }",
  ".d32-wave-progress-fill { position: absolute; left: 0; top: 0; bottom: 0; background: rgba(63,140,255,0.28); }",
  ".d32-wave-progress-text { position: relative; display: block; line-height: 14px; text-align: center; font-family: var(--d32-font-code); font-size: 10px; color: var(--vscode-foreground); }",
  /* 右栏与对话 */
  ".d32-right-pane { border-left: 1px solid var(--d32-line); background: var(--d32-panel); }",
  ".d32-page .d32-quote-chip { display: inline-flex; align-items: center; gap: 6px; border: 1px solid var(--d32-line-2); border-radius: var(--d32-r); background: var(--d32-raise); color: var(--d32-text-2); font-size: 11px; padding: 2px 6px; }",
  ".d32-page .d32-quote { border: 1px solid var(--d32-line-2); border-radius: var(--d32-r); background: var(--d32-raise); color: var(--d32-text); font-size: 12px; padding: 4px 10px; }",
  ".d32-page .d32-fold { border: 1px solid var(--d32-line); border-radius: var(--d32-r); background: var(--d32-panel); }",
  /* 状态条 */
  ".d32-statusstrip { display: flex; align-items: center; gap: 0; border-top: 1px solid var(--d32-line); background: var(--d32-panel); color: var(--d32-text-2); font-family: var(--d32-font); }",
  ".d32-page .d32-statusstrip button { border: 0; border-radius: 0; background: transparent; color: inherit; padding: 0 8px; }",
  /* 分隔条 */
  ".d32-resizer { flex: 0 0 3px; background: transparent; }",
  ".d32-resizer:hover, .d32-resizer:active { background: var(--d32-accent); }",
  /* 提示与空态 */
  ".d32-page .d32-empty { color: var(--d32-text-3); }",
  ".d32-page .codicon { font-family: codicon; font-size: 16px; line-height: 1; }",
  /* 滚动条 */
  ".d32-page ::-webkit-scrollbar, .d32-page .d32-app ::-webkit-scrollbar { width: 12px; height: 12px; }",
  ".d32-page ::-webkit-scrollbar-track, .d32-page .d32-app ::-webkit-scrollbar-track { background: transparent; }",
  ".d32-page ::-webkit-scrollbar-thumb, .d32-page .d32-app ::-webkit-scrollbar-thumb { background: var(--d32-line-2); border: 3px solid transparent; background-clip: content-box; }",
  ".d32-page ::-webkit-scrollbar-thumb:hover, .d32-page .d32-app ::-webkit-scrollbar-thumb:hover { background: var(--d32-text-3); background-clip: content-box; border: 3px solid transparent; }",
];

function ensureDebugStyleTag() {
      if (typeof document !== "object" || document === null) return;
      if (document.getElementById("dsh-stm32-debug-css") !== null) return;
      const style = document.createElement("style");
      style.id = "dsh-stm32-debug-css";
      style.textContent = DEBUG_CSS.join("\n");
      document.head.appendChild(style);
    }

    function debugStorage() {
      try {
        return typeof window === "object" && window !== null ? window.localStorage : null;
      } catch {
        return null;
      }
    }

    function readDebugLayout() {
      const store = debugStorage();
      const fallback = { left: 300, right: 300, collapsed: {} };
      if (store === null) return fallback;
      try {
        const raw = store.getItem(DEBUG_LAYOUT_KEY);
        if (raw === null) return fallback;
        const parsed = JSON.parse(raw);
        const left = Number(parsed.left);
        const right = Number(parsed.right);
        return {
          left: Number.isFinite(left) && left >= 180 ? Math.min(left, 720) : fallback.left,
          right: Number.isFinite(right) && right >= 180 ? Math.min(right, 720) : fallback.right,
          collapsed: parsed.collapsed !== null && typeof parsed.collapsed === "object" ? parsed.collapsed : {},
        };
      } catch {
        return fallback;
      }
    }

    function writeDebugLayout(layout) {
      const store = debugStorage();
      if (store === null) return;
      try {
        store.setItem(DEBUG_LAYOUT_KEY, JSON.stringify(layout));
      } catch {
        // 隐私模式或配额满：布局存不下不影响使用。
      }
    }

    function clockText(iso) {
      const date = new Date(iso);
      if (Number.isNaN(date.getTime())) return String(iso);
      const pad = (value, width) => String(value).padStart(width, "0");
      return pad(date.getHours(), 2) + ":" + pad(date.getMinutes(), 2) + ":" + pad(date.getSeconds(), 2) + "." + pad(date.getMilliseconds(), 3);
    }

    const DEBUG_STATUS_SIGN = { start: "▶", ok: "✔", fail: "✘", info: "·" };
    const DEBUG_LABELS = { channels: "实时通道" };

    /** 一条事件的对话引用：单行，贴进对话后模型能对上调试台的序号。 */
    function eventRefLine(event) {
      return "- #" + String(event.seq) + " " + clockText(event.time) + " " + String(event.kind) + " " + String(event.status) + "：" + String(event.summary);
    }

    /** 多条事件的引用块：首行给条数，其余每行一条，顺序按传入顺序（时间线自上而下）。 */
    function eventRefBlock(events) {
      if (!Array.isArray(events) || events.length === 0) return "";
      return ["调试台事件（" + String(events.length) + " 条）："].concat(events.map(eventRefLine)).join("\n");
    }

    /** 事件流地址：带上会话键，多标签页同时开着时只收本会话的事件。 */
    function debugEventsPath(lastSeq, sessionId) {
      const since = "events?since=" + String(lastSeq);
      if (typeof sessionId !== "string" || sessionId === "") return since;
      return since + "&session=" + encodeURIComponent(sessionId);
    }

    /** SSE 订阅：首连只补发本会话快照，断线按 lastSeq 续播。 */
    function useDebugEvents(sessionId) {
      const [events, setEvents] = useState([]);
      const [connection, setConnection] = useState("connecting");
      useEffect(() => {
        let closed = false;
        let source = null;
        let timer = null;
        let lastSeq = 0;
        const scheduleReconnect = () => {
          if (closed) return;
          setConnection("retry");
          timer = setTimeout(connect, DEBUG_RECONNECT_MS);
        };
        const connect = () => {
          if (closed) return;
          if (typeof EventSource !== "function") {
            setConnection("unsupported");
            return;
          }
          setConnection(lastSeq === 0 ? "connecting" : "retry");
          source = new EventSource(apiUrl(debugEventsPath(lastSeq, sessionId)));
          source.onopen = () => {
            if (!closed) setConnection("open");
          };
          source.onmessage = (message) => {
            if (closed) return;
            let event;
            try {
              event = JSON.parse(message.data);
            } catch {
              return;
            }
            if (event === null || typeof event !== "object" || typeof event.seq !== "number") return;
            lastSeq = event.seq;
            setEvents((previous) => {
              const next = previous.concat([event]);
              return next.length > DEBUG_EVENT_CAP ? next.slice(next.length - DEBUG_EVENT_CAP) : next;
            });
          };
          source.onerror = () => {
            if (source !== null) source.close();
            source = null;
            scheduleReconnect();
          };
        };
        connect();
        return () => {
          closed = true;
          if (timer !== null) clearTimeout(timer);
          if (source !== null) source.close();
        };
      }, [sessionId]);
      return { events, connection };
    }

    function DebugPanel(props) {
      const header = e(
        "div",
        { style: debugStyles.panelHead },
        props.title,
        e("span", { style: debugStyles.spacer }),
        props.onCollapse === undefined
          ? null
          : e(
              "button",
              {
                style: debugStyles.button,
                title: "收起到抽屉",
                onClick: (event) => {
                  event.stopPropagation();
                  props.onCollapse();
                },
              },
              "–",
            ),
      );
      return e(
        "div",
        { style: Object.assign({}, debugStyles.panel, { flex: props.flex === undefined ? "1 1 auto" : props.flex }) },
        header,
        e("div", { style: debugStyles.panelBody }, props.children),
      );
    }

    const PAGE_LEADS = {
      channels: "串口、RTT 与监视变量的实时输出；上面一行是工程与工具链的现状。",
      faults: "失败与异常按规则合并，右边是事件流：先修能修的那几条。",
      config: "引脚、时钟、中断三张静态配置表：看占用，也看能改哪一项。",
      artifacts: "产物与校验和，外加 .ioc 的变更记录：交付前看这一页。",
    };

    function StatusBar(props) {
      const connectionText = {
        connecting: "连接中",
        open: "已连接",
        retry: "重连中",
        unsupported: "浏览器不支持事件流",
      }[props.connection] ?? props.connection;
      const lastEvent = props.events.length === 0 ? null : props.events[props.events.length - 1];
      const self = props.status === null || props.status === undefined ? null : (props.status.self ?? null);
      // lib 比进程新说明磁盘上是新构建、内存里跑的仍是旧模块：路由与面板都不会出现。
      const staleLib = self !== null && Number(self.libMtimeMs) > Number(self.startedAt) + 1000;
      const evidenceRoot = props.status === null || props.status === undefined ? "" : String(props.status.evidenceRoot);
      const evidenceTail = evidenceRoot === "" ? "—" : evidenceRoot.replace(/\\/gu, "/").split("/").slice(-2).join("/");
      const statCell = (label, value, note, small) =>
        e(
          "div",
          { style: debugStyles.stat, className: "d32-stat" },
          e("div", { style: debugStyles.statLabel }, label),
          e("div", { style: small === true ? debugStyles.statValueSmall : debugStyles.statValue, title: String(value) }, value),
          note === null ? null : e("div", { style: debugStyles.statNote }, note),
        );
      return e(
        "header",
        { style: debugStyles.header },
        e(
          "div",
          { style: debugStyles.eyebrow },
          e("span", { style: debugStyles.eyebrowTag }, "[ 调试台 ]"),
          self === null
            ? null
            : e("span", { title: String(self.routeCount) + " 条接口路由" }, "v" + self.version + (staleLib ? " · 有新构建" : "")),
          e("span", { style: debugStyles.spacer }),
          e("span", null, "只读"),
        ),
        e("h1", { style: debugStyles.title }, props.page),
        e("p", { style: debugStyles.lead }, PAGE_LEADS[props.pageKey] ?? PAGE_LEADS.overview),
        e(
          "div",
          { style: debugStyles.stats },
          statCell("连接", connectionText, null),
          statCell("事件", String(props.events.length), "本次会话"),
          statCell("序号", lastEvent === null ? "—" : String(lastEvent.seq), "最近一条"),
          statCell("证据目录", evidenceTail, null, true),
        ),
      );
    }

    /** 按 kind 统计出现次数（S57）：用来点工具名快速筛一类事件。 */
    function kindCounts(events, limit) {
      const counts = new Map();
      for (const event of events) {
        const kind = String(event.kind ?? "");
        if (kind === "") continue;
        counts.set(kind, (counts.get(kind) ?? 0) + 1);
      }
      return [...counts.entries()]
        .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
        .slice(0, limit)
        .map((pair) => ({ kind: pair[0], count: pair[1] }));
    }

    /** 超过这个耗时的工具调用在时间线上标黄（S47）。 */
    const TOOL_SLOW_MS = 5000;

    /**
     * 按 callId 把 start 与 ok/fail 配成一对，算每次调用的耗时。
     *
     * 面板不另记计时器：事件里已经有时间戳，重连后补发的历史也能算出来。
     */
    function toolDurations(events) {
      const starts = new Map();
      const done = new Map();
      for (const event of events) {
        const callId = event.payload !== null && typeof event.payload === "object" && typeof event.payload.callId === "string" ? event.payload.callId : "";
        if (callId === "") continue;
        const at = Date.parse(String(event.time));
        if (!Number.isFinite(at)) continue;
        if (event.status === "start") {
          starts.set(callId, at);
        } else if (event.status === "ok" || event.status === "fail") {
          const start = starts.get(callId);
          if (start === undefined) continue;
          const ms = at - start;
          done.set(callId, { ms: ms >= 0 ? ms : 0, slow: ms >= TOOL_SLOW_MS });
        }
      }
      return done;
    }

    function durationText(ms) {
      return ms >= 1000 ? (ms / 1000).toFixed(1) + " s" : String(Math.round(ms)) + " ms";
    }

    function Timeline(props) {
      const body = props.events.length === 0
        ? e("div", { style: debugStyles.empty }, props.connection === "open" ? "尚无事件。调用任一 stm32_* 工具后在此出现。" : "等待事件流连接。")
        : props.events.map((event) =>
            e(
              "div",
              {
                key: String(event.seq),
                className: "d32-row",
                "data-status": String(event.status),
                "data-clickable-row": "1",
                style: Object.assign(
                  {},
                  debugStyles.row,
                  (props.selectedSeq === event.seq ? { background: "color-mix(in srgb, " + D32_ACCENT + " 10%, transparent)" } : {}),
                  props.pickedSet && props.pickedSet.has(event.seq) ? { outline: "1px solid " + D32_ACCENT } : {},
                ),
                onClick: () => props.onSelect(event),
              },
              e("input", {
                type: "checkbox",
                checked: props.pickedSet ? props.pickedSet.has(event.seq) : false,
                title: "勾选后可以批量复制引用",
                style: { margin: "0 2px 0 0" },
                onClick: (ev) => {
                  if (typeof ev.stopPropagation === "function") ev.stopPropagation();
                },
                onChange: () => props.onPick(event),
              }),
              e("span", { style: debugStyles.rowTime }, clockText(event.time)),
              e("span", { style: debugStyles.rowKind }, (DEBUG_STATUS_SIGN[event.status] ?? "·") + " " + String(event.kind)),
              e("span", { style: debugStyles.rowText, title: String(event.summary) }, String(event.summary)),
              (() => {
                const callId = event.payload !== null && typeof event.payload === "object" && typeof event.payload.callId === "string" ? event.payload.callId : "";
                const timing = callId === "" || props.durations === null ? undefined : props.durations.get(callId);
                if (timing === undefined) return null;
                return e(
                  "span",
                  {
                    style: Object.assign({}, debugStyles.rowTime, timing.slow ? { color: D32_WARN, opacity: 1 } : { opacity: 0.55 }),
                    title: timing.slow ? "超过 " + String(TOOL_SLOW_MS / 1000) + " 秒的调用" : "本次调用耗时",
                  },
                  (timing.slow ? "慢 " : "") + durationText(timing.ms),
                );
              })(),
            ),
          );
      return e(DebugPanel, { title: DEBUG_LABELS.timeline, flex: "1 1 0", onCollapse: props.onCollapse }, body);
    }

    /** 编译错误列表：每条可点开源码上下文；解析不出「文件:行:列」的按纯文本列出。 */
    function CompileErrors(props) {
      const errors = Array.isArray(props.errors) ? props.errors : [];
      const [picked, setPicked] = useState(null);
      const [slice, setSlice] = useState(null);
      const [error, setError] = useState("");
      if (errors.length === 0) return null;
      const open = async (index, parsed) => {
        if (parsed === null) return;
        setPicked(index);
        setError("");
        const result = await fetchSource(props.projectDir, parsed.file, parsed.line, 2);
        if (result.ok) setSlice(result.value.source);
        else {
          setSlice(null);
          setError(String(result.error ?? "读取源码失败"));
        }
      };
      return e(
        "div",
        { style: { padding: "0 12px 8px", display: "flex", flexDirection: "column", gap: "2px" } },
        e("div", { style: { opacity: 0.65 } }, "编译错误（" + String(errors.length) + "）"),
        errors.map((line, index) => {
          const parsed = parseCompileError(line);
          return e(
            "div",
            {
              key: String(index),
              style: {
                fontFamily: "ui-monospace, monospace",
                fontSize: "11px",
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
                cursor: parsed === null ? "default" : "pointer",
                opacity: picked === index ? 0.95 : 0.8,
              },
              title: parsed === null ? String(line) : "点击看源码：" + parsed.file + ":" + String(parsed.line),
              onClick: () => open(index, parsed),
            },
            String(line),
          );
        }),
        error === "" ? null : e("div", { style: { fontSize: "11px", opacity: 0.7 } }, error),
        e(SourceBlock, { slice: slice }),
      );
    }

    /** 编译警告清单（S75）：与错误同一套跳源码，标题与配色区分开。 */
    function CompileWarnings(props) {
      const warnings = Array.isArray(props.warnings) ? props.warnings : [];
      const [picked, setPicked] = useState(null);
      const [slice, setSlice] = useState(null);
      const [error, setError] = useState("");
      if (warnings.length === 0) return null;
      const open = async (index, parsed) => {
        if (parsed === null) return;
        setPicked(index);
        setError("");
        const result = await fetchSource(props.projectDir, parsed.file, parsed.line, 2);
        if (result.ok) setSlice(result.value.source);
        else {
          setSlice(null);
          setError(String(result.error ?? "读取源码失败"));
        }
      };
      return e(
        "div",
        { style: { padding: "0 12px 8px", display: "flex", flexDirection: "column", gap: "2px" } },
        e("div", { style: { opacity: 0.65, color: D32_WARN } }, "编译警告（" + String(warnings.length) + "）"),
        warnings.map((line, index) => {
          const parsed = parseCompileError(line);
          return e(
            "div",
            {
              key: String(index),
              style: {
                fontFamily: "ui-monospace, monospace",
                fontSize: "11px",
                whiteSpace: "pre-wrap",
                wordBreak: "break-word",
                cursor: parsed === null ? "default" : "pointer",
                opacity: picked === index ? 0.95 : 0.8,
              },
              title: parsed === null ? String(line) : "点击看源码：" + parsed.file + ":" + String(parsed.line),
              onClick: () => open(index, parsed),
            },
            String(line),
          );
        }),
        error === "" ? null : e("div", { style: { fontSize: "11px", opacity: 0.7 } }, error),
        e(SourceBlock, { slice: slice }),
      );
    }

    function Detail(props) {
      const event = props.event;
      if (event === null) {
        return e(DebugPanel, { title: DEBUG_LABELS.detail, onCollapse: props.onCollapse }, e("div", { style: debugStyles.empty }, "在左侧选择一条事件查看参数与结果。"));
      }
      const refs = Array.isArray(event.refs) && event.refs.length > 0
        ? e(
            "div",
            { style: { padding: "0 12px 10px" } },
            e("div", { style: { opacity: 0.65, marginBottom: "4px" } }, "关联"),
            event.refs.map((ref, index) =>
              e("div", { key: String(index), style: debugStyles.mono }, [ref.file, ref.line === undefined ? "" : ":" + String(ref.line), ref.hash === undefined ? "" : " #" + String(ref.hash).slice(0, 12)].join("")),
            ),
          )
        : null;
      const payloadText =
        event.payload === undefined || event.payload === null ? "" : JSON.stringify(event.payload, null, 2);
      const copyPayload = () => {
        if (payloadText === "") return;
        const clipboard = typeof navigator === "object" && navigator !== null ? navigator.clipboard : null;
        if (clipboard !== null && clipboard !== undefined && typeof clipboard.writeText === "function") {
          clipboard.writeText(payloadText).catch(() => undefined);
        }
      };
      const copyRef = () => {
        const text = "[调试台事件 #" + String(event.seq) + "] " + String(event.kind) + " " + String(event.status) + "：" + String(event.summary);
        const clipboard = typeof navigator === "object" && navigator !== null ? navigator.clipboard : null;
        if (clipboard !== null && clipboard !== undefined && typeof clipboard.writeText === "function") {
          clipboard.writeText(text).catch(() => undefined);
        }
      };
      return e(
        DebugPanel,
        { title: DEBUG_LABELS.detail, onCollapse: props.onCollapse },
        e(
          "div",
          { style: { padding: "10px 12px 6px", display: "flex", flexDirection: "column", gap: "4px" } },
          e("div", null, "序号 " + String(event.seq) + " · " + clockText(event.time) + " · " + String(event.kind)),
          e("div", null, "来源 " + String(event.source) + " · 状态 " + String(event.status)),
          e("div", { style: { opacity: 0.85 } }, String(event.summary)),
          event.truncated === true ? e("div", { style: { opacity: 0.65 } }, "payload 超过上限，仅保留预览。") : null,
        ),
        refs,
        e(CompileErrors, {
          errors: event.payload !== null && typeof event.payload === "object" && event.payload.result !== null && typeof event.payload.result === "object" ? event.payload.result.errors : undefined,
          projectDir: event.payload !== null && typeof event.payload === "object" && event.payload.result !== null && typeof event.payload.result === "object" && typeof event.payload.result.projectDir === "string" ? event.payload.result.projectDir : (typeof props.projectDir === "string" ? props.projectDir : ""),
        }),
        e(CompileWarnings, {
          warnings: event.payload !== null && typeof event.payload === "object" && event.payload.result !== null && typeof event.payload.result === "object" ? event.payload.result.warnings : undefined,
          projectDir: event.payload !== null && typeof event.payload === "object" && event.payload.result !== null && typeof event.payload.result === "object" && typeof event.payload.result.projectDir === "string" ? event.payload.result.projectDir : (typeof props.projectDir === "string" ? props.projectDir : ""),
        }),
        payloadText === ""
          ? null
          : e(
              "div",
              { style: { padding: "0 12px 8px" } },
              e("div", { style: { opacity: 0.65, marginBottom: "4px" } }, "参数与结果"),
              e(
                "pre",
                {
                  style: {
                    margin: 0,
                    padding: "6px 8px",
                    maxHeight: "200px",
                    overflow: "auto",
                    fontSize: "11px",
                    lineHeight: "1.45",
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-word",
                    border: "1px solid var(--d32-line)",
                    borderRadius: "4px",
                  },
                },
                payloadText,
              ),
            ),
        e(
          "div",
          { style: { padding: "0 12px 8px", display: "flex", gap: "6px", flexWrap: "wrap" } },
          e("button", { style: debugStyles.button, onClick: copyRef }, "复制引用（贴到对话里）"),
          payloadText === "" ? null : e("button", { style: debugStyles.button, onClick: copyPayload }, "复制 payload"),
        ),
        e("pre", { style: debugStyles.pre }, event.payload === undefined ? "（无 payload）" : JSON.stringify(event.payload, null, 2)),
      );
    }

    /** 会话卡一行：名称与值左右对齐。 */
    function metaRow(label, value) {
      return e(
        "div",
        { style: { display: "flex", gap: "8px", alignItems: "baseline" } },
        e("span", { style: { opacity: 0.6, flex: "0 0 auto" } }, label),
        e("span", { style: { flex: "1 1 auto", wordBreak: "break-all" } }, value),
      );
    }

    /** 调试会话状态：面板里与「当前会话」相关的块共用一次轮询。 */
    function useDebugStatus(intervalMs) {
      const [debug, setDebug] = useState(null);
      const [error, setError] = useState("");
      const [tick, setTick] = useState(0);
      useEffect(() => {
        let closed = false;
        const load = async () => {
          const result = await callApi("GET", "debug");
          if (closed) return;
          if (result.ok) {
            setDebug(result.value.debug);
            setError("");
          } else {
            setError(result.error);
          }
        };
        load();
        const timer = setInterval(load, intervalMs);
        return () => {
          closed = true;
          clearInterval(timer);
        };
      }, [tick]);
      return { debug, error, reload: () => setTick((value) => value + 1) };
    }

    /** 调试会话摘要：只读呈现 /debug 的结果，不触发探针动作。 */
    function SessionCard(props) {
      const [copyNote, setCopyNote] = useState("");
      const [closing, setClosing] = useState(false);
      const debug = props.debug ?? null;
      const error = props.error ?? "";
      const quota = (value) => (value !== null && typeof value === "object" && value.used !== undefined ? String(value.used) + "/" + String(value.budget) : "—");
      const body = [];
      if (error !== "") {
        body.push(e("div", { key: "error", style: { opacity: 0.7 } }, "读取调试会话失败：" + error));
      } else if (debug === null) {
        body.push(e("div", { key: "loading", style: { opacity: 0.6 } }, "读取调试会话…"));
      } else if (debug.active !== true) {
        body.push(e("div", { key: "idle", style: { opacity: 0.7 } }, "当前没有调试会话（探针空闲）。"));
      } else {
        body.push(metaRow("状态", "进行中 · 剩余 " + String(Math.ceil(Number(debug.remainingMs) / 1000)) + " s"));
        body.push(metaRow("会话", String(debug.sessionId)));
        body.push(metaRow("端口", "gdb " + String(debug.port) + " · tcl " + String(debug.tclPort)));
        body.push(metaRow("工程", String(debug.projectDir)));
        body.push(metaRow("符号", String(debug.elfPath)));
        body.push(metaRow("断点", quota(debug.breakpoints)));
        body.push(metaRow("观察点", quota(debug.watchpoints)));
        const traces = Array.isArray(debug.outputs) ? debug.outputs.slice(-3).reverse() : [];
        if (traces.length > 0) {
          body.push(
            e(
              "div",
              { key: "outputs", style: { display: "flex", flexDirection: "column", gap: "2px" } },
              e(
                "div",
                { style: { display: "flex", alignItems: "baseline", gap: "8px", opacity: 0.7 } },
                e("span", {}, "最近 gdb 输出"),
                e(
                  "button",
                  {
                    style: Object.assign({}, debugStyles.button, { fontSize: "11px", padding: "1px 6px" }),
                    title: "复制最近一次 eval 的完整输出",
                    onClick: () => {
                      void navigator.clipboard.writeText(String(traces[0].output ?? ""));
                      setCopyNote("已复制最近一次 gdb 输出");
                    },
                  },
                  "复制",
                ),
                copyNote === "" ? null : e("span", { style: { fontSize: "11px", opacity: 0.6 } }, copyNote),
              ),
              traces.map((trace) =>
                e(
                  "pre",
                  {
                    key: "trace-" + String(trace.at),
                    title: String(trace.command),
                    style: {
                      margin: 0,
                      maxHeight: "120px",
                      overflow: "auto",
                      fontSize: "11px",
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                      padding: "4px 6px",
                      border: "1px solid color-mix(in srgb, currentColor 12%, transparent)",
                      borderRadius: "4px",
                      opacity: trace.ok === true ? 0.85 : 1,
                    },
                  },
                  clockText(trace.at) + (trace.ok === true ? "" : "（失败）") + "\n" + String(trace.output ?? ""),
                ),
              ),
            ),
          );
        }
        const closeSession = async () => {
          setClosing(true);
          const result = await props.onClose?.();
          setClosing(false);
          if (result !== undefined) setCopyNote(result);
        };
        body.push(
          e(
            "div",
            { key: "touch", style: { display: "flex", alignItems: "center", gap: "6px" } },
            e(
              "button",
              {
                style: debugStyles.button,
                title: "重置空闲计时，总时长上限不变",
                onClick: () => props.onTouch?.(),
              },
              "续期",
            ),
            e(
              "button",
              {
                style: Object.assign({}, debugStyles.button, { color: D32_WARN }),
                title: "关闭调试会话，释放 gdb、openocd 与探针；观察点会一起清空",
                disabled: closing === true,
                onClick: () => void closeSession(),
              },
              closing === true ? "关闭中…" : "关闭会话",
            ),
            props.touchMessage === ""
              ? null
              : e("span", { style: { opacity: 0.6, fontSize: "11px" } }, props.touchMessage),
          ),
        );
      }
      return e(
        "div",
        {
          style: {
            display: "flex",
            flexDirection: "column",
            gap: "4px",
            padding: "6px 10px",
            borderBottom: "1px solid color-mix(in srgb, currentColor 8%, transparent)",
            fontSize: "12px",
          },
        },
        body,
      );
    }

    /** 读一段源码：给断点命中与编译错误共用，只读，越界由服务端拒绝。 */
    async function fetchSource(projectDir, file, line, context) {
      return callApi(
        "GET",
        "source?projectDir=" + encodeURIComponent(projectDir) +
          "&file=" + encodeURIComponent(file) +
          "&line=" + String(line) +
          "&context=" + String(context ?? 3),
      );
    }

    /** 源码片段：行号在左，焦点行加底色。 */
    function SourceBlock(props) {
      const slice = props.slice;
      if (slice === null || slice === undefined) return null;
      return e(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: "1px", paddingTop: "2px" } },
        e(
          "div",
          { style: { fontSize: "11px", opacity: 0.7, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, title: slice.file },
          slice.file + ":" + String(slice.line) + "（共 " + String(slice.totalLines) + " 行）",
        ),
        slice.lines.map((item) =>
          e(
            "div",
            {
              key: String(item.line),
              style: {
                display: "flex",
                gap: "6px",
                fontFamily: "ui-monospace, monospace",
                fontSize: "11px",
                whiteSpace: "pre",
                overflow: "hidden",
                background: item.line === slice.line ? "color-mix(in srgb, currentColor 10%, transparent)" : "transparent",
              },
            },
            e("span", { style: { flex: "0 0 34px", textAlign: "right", opacity: 0.5 } }, String(item.line)),
            e("span", { style: { flex: "1 1 auto", overflow: "hidden", textOverflow: "ellipsis" } }, item.text),
          ),
        ),
      );
    }

    /**
     * 从 gcc 的报错里取「文件:行:列」。
     *
     * 常见形状：`Core/Src/main.c:67:5: error: 'x' undeclared`；
     * 也有 `core/Src/main.c: In function 'main':` 这种无行号的，返回 null。
     */
    function parseCompileError(line) {
      const match = /^\s*(.+?):(\d+):(\d+):\s*(.*)$/u.exec(String(line ?? ""));
      if (match === null) return null;
      return { file: match[1], line: Number.parseInt(match[2], 10), column: Number.parseInt(match[3], 10), message: match[4] };
    }

    /**
     * 从 gdb 的停点文本里取「文件:行」。
     *
     * 真实文本形如 `Breakpoint 2 at 0x8000314: file stm32f1xx_hal.c, line 373.` 或
     * `... stm32f1xx_hal.c:373`；从右往左找最后一个「带扩展名:数字」，避免把地址当成行号。
     */
    function parseHitLocation(text) {
      const source = String(text ?? "");
      const pattern = /([A-Za-z0-9_.\/-]+\.(?:c|h|cc|cpp|hpp|s|S))(?::|, line )(\d+)/gu;
      let found = null;
      let match = pattern.exec(source);
      while (match !== null) {
        found = { file: match[1], line: Number.parseInt(match[2], 10) };
        match = pattern.exec(source);
      }
      return found;
    }

    /** 断点面板：只发 add / remove / list 三种动作，location 与 id 由服务端再校验一遍。 */
    function BreakpointPanel(props) {
      const active = props.debug !== null && typeof props.debug === "object" && props.debug.active === true;
      const [location, setLocation] = useState("");
      const [removeId, setRemoveId] = useState("");
      const [output, setOutput] = useState("");
      const [busy, setBusy] = useState(false);
      const [slice, setSlice] = useState(null);
      const [sliceError, setSliceError] = useState("");
      const hits = Array.isArray(props.debug?.hits) ? props.debug.hits.slice().reverse() : [];
      const projectDir = typeof props.debug?.projectDir === "string" ? props.debug.projectDir : "";
      const openHit = async (hit) => {
        const at = parseHitLocation(hit.text);
        if (at === null) {
          setSliceError("这条停点里没有源码位置。");
          setSlice(null);
          return;
        }
        setSliceError("");
        const result = await callApi(
          "GET",
          "source?projectDir=" + encodeURIComponent(projectDir) +
            "&file=" + encodeURIComponent(at.file) +
            "&line=" + String(at.line) +
            "&context=3",
        );
        if (result.ok) setSlice(result.value.source);
        else {
          setSlice(null);
          setSliceError(String(result.error ?? "读取源码失败"));
        }
      };
      const run = async (body) => {
        if (busy) return;
        setBusy(true);
        const result = await callApi("POST", "debug/breakpoints", body);
        setBusy(false);
        if (result.ok) {
          const payload = result.value.breakpoints;
          const text = String(payload.output ?? "").trim();
          setOutput(text === "" ? String(payload.message ?? "") : text);
          if (typeof props.onChanged === "function") props.onChanged();
        } else {
          setOutput(String(result.error ?? "请求失败"));
        }
      };
      const disabled = busy === true || active !== true;
      const button = (label, onClick) => e("button", { style: debugStyles.button, disabled, onClick }, label);
      return e(
        "div",
        {
          style: {
            display: "flex",
            flexDirection: "column",
            gap: "4px",
            padding: "6px 10px",
            borderBottom: "1px solid color-mix(in srgb, currentColor 8%, transparent)",
            fontSize: "12px",
          },
        },
        e(
          "div",
          { style: { display: "flex", alignItems: "center", gap: "6px" } },
          e("strong", null, "断点"),
          e("span", { style: { opacity: 0.55 } }, active ? "会话进行中" : "无会话"),
          e("span", { style: debugStyles.spacer }),
          button("列出", () => run({ action: "list" })),
        ),
        e(
          "div",
          { style: { display: "flex", gap: "6px" } },
          e("input", {
            style: Object.assign({}, debugStyles.input, { flex: "1 1 auto" }),
            placeholder: "符号名或 文件:行，例如 main",
            value: location,
            onChange: (event) => setLocation(event.target.value),
          }),
          button("添加", () => run({ action: "add", location: location.trim() })),
        ),
        e(
          "div",
          { style: { display: "flex", gap: "6px" } },
          e("input", {
            style: Object.assign({}, debugStyles.input, { flex: "0 0 90px" }),
            placeholder: "编号",
            value: removeId,
            onChange: (event) => setRemoveId(event.target.value),
          }),
          button("移除", () => run({ action: "remove", id: Number(removeId) })),
        ),
        output === ""
          ? null
          : e("pre", { style: Object.assign({}, debugStyles.pre, { padding: 0, maxHeight: "140px", overflow: "auto" }) }, output),
        e("div", { style: { display: "flex", alignItems: "center", gap: "6px", opacity: 0.7 } }, "命中历史（" + String(hits.length) + "）"),
        hits.length === 0
          ? e("div", { style: { fontSize: "11px", opacity: 0.5 } }, "还没有停点记录：跑一次 continue / next 后这里会出现停在哪。")
          : hits.map((hit) =>
              e(
                "div",
                {
                  key: String(hit.time) + ":" + String(hit.id) + ":" + hit.text,
                  style: { fontFamily: "ui-monospace, monospace", fontSize: "11px", opacity: 0.8, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", cursor: "pointer" },
                  title: "点击看源码上下文：" + hit.text,
                  onClick: () => openHit(hit),
                },
                clockText(hit.time) + "  #" + String(hit.id) + "  " + hit.text,
              ),
            ),
        sliceError === ""
          ? null
          : e("div", { style: { fontSize: "11px", opacity: 0.7 } }, sliceError),
        e(SourceBlock, { slice: slice }),
      );
    }

    const WATCH_POINT_LIMIT = 120;

    /** 从 channel:watch 事件的结构化样本里取数字序列，按表达式分桶。 */
    function collectWatchSeries(events) {
      const series = {};
      for (const event of events) {
        if (event.kind !== "channel:watch") continue;
        const payload = event.payload !== null && typeof event.payload === "object" ? event.payload : null;
        const meta = payload !== null && payload.meta !== null && typeof payload.meta === "object" ? payload.meta : null;
        const samples = meta !== null && Array.isArray(meta.samples) ? meta.samples : [];
        for (const sample of samples) {
          if (sample === null || typeof sample !== "object" || sample.ok !== true) continue;
          const numeric = Number(String(sample.value).trim());
          if (!Number.isFinite(numeric)) continue;
          const key = String(sample.expression);
          if (series[key] === undefined) series[key] = [];
          series[key].push(numeric);
          if (series[key].length > WATCH_POINT_LIMIT) series[key].shift();
        }
      }
      return series;
    }

    /** 监视采样明细（S67）：带时间与增量，供导出 CSV；曲线本身只要数值。 */
    function collectWatchRows(events) {
      const rows = [];
      for (const event of events) {
        if (event.kind !== "channel:watch") continue;
        const payload = event.payload !== null && typeof event.payload === "object" ? event.payload : null;
        const meta = payload !== null && payload.meta !== null && typeof payload.meta === "object" ? payload.meta : null;
        const samples = meta !== null && Array.isArray(meta.samples) ? meta.samples : [];
        for (const sample of samples) {
          if (sample === null || typeof sample !== "object" || sample.ok !== true) continue;
          rows.push({
            time: String(event.time),
            expression: String(sample.expression),
            value: sample.value,
            delta: sample.delta === null || sample.delta === undefined ? "" : sample.delta,
          });
        }
      }
      return rows;
    }

    /** 把监视采样明细导成 CSV（S67）：表头中文，UTF-8 带 BOM。 */
    function exportWatchCsv(rows) {
      const header = ["时间", "表达式", "值", "增量"];
      const body = rows.map((row) => [row.time, row.expression, row.value, row.delta].map(csvCell).join(","));
      const text = "\ufeff" + [header.join(",")].concat(body).join("\r\n") + "\r\n";
      const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "stm32-watch-" + new Date().toISOString().replace(/[:.]/gu, "-") + ".csv";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    /** 采样序列折线：宽度固定，纵向按本次序列的最小最大值铺满。 */
    function sparklinePath(values, width, height) {
      const min = Math.min(...values);
      const max = Math.max(...values);
      const span = max - min === 0 ? 1 : max - min;
      const step = values.length > 1 ? width / (values.length - 1) : 0;
      return values
        .map((value, index) => {
          const x = values.length > 1 ? index * step : width / 2;
          const y = height - 1 - ((value - min) / span) * (height - 2);
          return (index === 0 ? "M" : "L") + x.toFixed(1) + " " + y.toFixed(1);
        })
        .join(" ");
    }

    /** 监视历史曲线：数值采样画走势；结构体、指针等非数值只留在通道行里。 */
    function WatchCurves(props) {
      const series = collectWatchSeries(props.events);
      const keys = Object.keys(series).sort();
      const recording = props.recording ?? null;
      const header = e(
        "div",
        { style: { display: "flex", alignItems: "center", gap: "8px", padding: "6px 10px" } },
        e("span", { style: { flex: "1 1 auto", fontSize: "12px" } }, "监视采样"),
        e(
          "span",
          { style: { fontSize: "11px", opacity: 0.6 }, title: recording?.lastError ?? "" },
          recording?.active === true ? "自动采样中 · 每 " + String(recording.intervalMs) + " ms" : "手动",
        ),
        e(
          "button",
          {
            type: "button",
            onClick: recording?.active === true ? props.onStop : props.onStart,
            style: { fontSize: "11px", padding: "1px 8px" },
          },
          recording?.active === true ? "停止" : "自动采样",
        ),
        e(
          "button",
          {
            type: "button",
            disabled: (props.events ?? []).length === 0,
            onClick: () => exportWatchCsv(collectWatchRows(props.events ?? [])),
            style: Object.assign({}, debugStyles.button, { fontSize: "11px", padding: "1px 8px" }, (props.events ?? []).length === 0 ? { opacity: 0.5 } : {}),
            title: "把当前会话的监视采样明细导成 CSV（时间、表达式、值、增量）",
          },
          "导出 CSV",
        ),
      );
      if (keys.length === 0) {
        return e(
          "div",
          { style: { padding: "0 0 6px 0" } },
          header,
          e("div", { style: { padding: "0 10px 6px 10px", opacity: 0.55, fontSize: "12px" } }, "暂无数值型监视采样。"),
        );
      }
      return e(
        "div",
        {
          style: {
            display: "flex",
            flexDirection: "column",
            gap: "4px",
            padding: "0 0 6px 0",
            borderBottom: "1px solid color-mix(in srgb, currentColor 8%, transparent)",
            fontSize: "12px",
          },
        },
        header,
        keys.map((key) => {
          const values = series[key];
          const last = values[values.length - 1];
          const min = Math.min(...values);
          const max = Math.max(...values);
          return e(
            "div",
            { key: key, style: { display: "flex", alignItems: "center", gap: "8px" } },
            e("span", { title: key, style: { flex: "0 0 40%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, key),
            e(
              "svg",
              { width: 110, height: 26, viewBox: "0 0 110 26", style: { flex: "0 0 auto", opacity: 0.9 } },
              e("path", { d: sparklinePath(values, 110, 26), fill: "none", stroke: "currentColor", strokeWidth: 1.2 }),
            ),
            e(
              "span",
              { style: { flex: "1 1 auto", textAlign: "right", fontVariantNumeric: "tabular-nums" } },
              String(last) + "（" + String(values.length) + " 点，" + String(min) + "…" + String(max) + "）",
            ),
          );
        }),
      );
    }

    /** 引脚表：读工程 .ioc 的分组结果；切到引脚标签时立即拉一次，之后 10 秒刷新。 */
    function usePinout(projectDir, intervalMs) {
      const [pinout, setPinout] = useState(null);
      const [error, setError] = useState("");
      const [tick, setTick] = useState(0);
      useEffect(() => {
        let closed = false;
        if (typeof projectDir !== "string" || projectDir === "") {
          setPinout(null);
          setError("");
          return () => {
            closed = true;
          };
        }
        const load = async () => {
          const result = await callApi("GET", "pinout?projectDir=" + encodeURIComponent(projectDir));
          if (closed) return;
          if (result.ok) {
            setPinout(result.value.pinout);
            setError("");
          } else {
            setError(result.error);
          }
        };
        load();
        const timer = setInterval(load, intervalMs);
        return () => {
          closed = true;
          clearInterval(timer);
        };
      }, [projectDir, tick]);
      return { pinout, error, reload: () => setTick((value) => value + 1) };
    }

    /** 构建与烧录：人在面板上直接触发，结果按 stm32_build / stm32_flash 事件进时间线。 */
    function DebugToolbar(props) {
      const [text, setText] = useState("未连接调试会话");
      React.useEffect(() => {
        if (typeof window === "undefined") return undefined;
        const onStatus = (event) => setText(String(event.detail?.text ?? ""));
        const onKey = (event) => {
          if (props.visible !== true) return;
          const target = event.target;
          const tag = target && target.tagName ? String(target.tagName).toLowerCase() : "";
          if (tag === "input" || tag === "textarea" || (target && target.isContentEditable === true)) return;
          const key = String(event.key || "").toLowerCase();
          const pick = event.shiftKey && key === "f11" ? ["stepOut", "步出"] : event.ctrlKey && event.shiftKey && key === "f5" ? ["reset", "复位"] : key === "f5" ? ["continue", "继续"] : key === "f6" ? ["pause", "暂停"] : key === "f10" ? ["stepOver", "步过"] : key === "f11" ? ["stepIn", "步入"] : null;
          if (pick === null) return;
          event.preventDefault();
          fire(pick[0], pick[1]);
        };
        window.addEventListener("keydown", onKey);
        return () => {
          window.removeEventListener("d32-debug-status", onStatus);
          window.removeEventListener("keydown", onKey);
        };
      }, []);
      if (props.visible !== true) return null;
      const fire = (cmd, label) => {
        if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("d32-debug-event", { detail: { cmd: cmd, label: label } }));
      };
      const btn = (label, cmd, icon, hint) =>
        e(
          "button",
          { key: cmd, type: "button", className: "d32-debug-icon", onClick: () => fire(cmd, label), title: hint + "（" + label + "）", "aria-label": label },
          e("span", { className: "codicon codicon-" + icon }),
        );
      return e(
        "div",
        { className: "d32-debug-toolbar" },
        btn("继续", "continue", "debug-continue", "F5"),
        btn("暂停", "pause", "debug-pause", "F6"),
        btn("步过", "stepOver", "debug-step-over", "F10"),
        btn("步入", "stepIn", "debug-step-into", "F11"),
        btn("步出", "stepOut", "debug-step-out", "Shift+F11"),
        btn("复位", "reset", "debug-restart", "Ctrl+Shift+F5"),
        e("span", { key: "st", className: "d32-debug-status" }, text),
      );
    }

    /** 可折叠分区：chevron + 标题 + 右侧动作，状态按工程记在 localStorage。 */
    function TreeSection(props) {
      const key = "dsh-stm32:debug-tree:" + String(props.projectDir ?? "");
      const read = () => {
        try {
          const raw = window.localStorage.getItem(key);
          return raw === null ? {} : JSON.parse(raw);
        } catch {
          return {};
        }
      };
      const [open, setOpen] = useState(() => read()[props.id] !== false);
      const toggle = () => {
        const next = !open;
        setOpen(next);
        try {
          const all = read();
          all[props.id] = next;
          window.localStorage.setItem(key, JSON.stringify(all));
        } catch {
          /* 存不了就只在内存里折叠 */
        }
      };
      return e(
        "div",
        { className: "d32-dbg-section" },
        e(
          "div",
          { className: "d32-dbg-head" },
          e("button", { type: "button", className: "d32-dbg-chev", onClick: toggle, title: open ? "收起" : "展开", "aria-expanded": open ? "true" : "false" },
            e("span", { className: "codicon codicon-" + (open ? "chevron-down" : "chevron-right") })),
          e("span", { className: "d32-dbg-title" }, props.title),
          e("span", { className: "d32-dbg-actions" }, props.actions ?? null),
        ),
        open ? e("div", { className: "d32-dbg-body" }, props.children) : null,
      );
    }

    function DebugPage(props) {
      const projectDir = typeof props.projectDir === "string" ? props.projectDir : "";
      const [status, setStatus] = useState("未连接调试会话");
      const [backends, setBackends] = useState({ list: [], preferred: "auto", note: "" });
      const [lsp, setLsp] = useState(null);
      const loadLsp = React.useCallback(async () => {
        const result = await callApi("GET", "lsp/status?projectDir=" + encodeURIComponent(projectDir));
        if (result.ok === true) setLsp(result.value.lsp ?? null);
      }, [projectDir]);
      React.useEffect(() => { void loadLsp(); }, [loadLsp]);
      React.useEffect(() => {
        let alive = true;
        callApi("GET", "debug/backends").then((result) => {
          if (alive !== true || result.ok !== true) return;
          const value = result.value.backends ?? {};
          setBackends({ list: Array.isArray(value) ? value : [], preferred: String(value.preferred ?? "auto"), note: "" });
        });
        return () => { alive = false; };
      }, []);
      const pickBackend = async (id) => {
        const result = await callApi("POST", "debug/backend", { id: id });
        if (result.ok !== true) { setBackends((prev) => ({ ...prev, note: String(result.error ?? "切换失败") })); return; }
        setBackends((prev) => ({ ...prev, preferred: id, note: "后端在下次开会话时生效" }));
      };
      const [bpInput, setBpInput] = useState("");
      const [bps, setBps] = useState([]);
      /* S380：条件断点与命中次数（空串 = 普通断点）。 */
      const [bpCond, setBpCond] = useState("");
      const [bpHit, setBpHit] = useState("");
      const [bpWatch, setBpWatch] = useState("");
      const [watchKind, setWatchKind] = useState("write");
      const [watchExpr, setWatchExpr] = useState("");
      const [locals, setLocals] = useState([]);
      const [stackFrames, setStackFrames] = useState([]);
      const [watch, setWatch] = useState({ entries: [] });
      const [watchInput, setWatchInput] = useState("");
      const [watchValues, setWatchValues] = useState("");
      const [live, setLive] = useState(false);
      const [liveMs, setLiveMs] = useState("500");
      const [liveInfo, setLiveInfo] = useState("");
      const pushed = React.useRef("");
      const [svd, setSvd] = useState({ tree: null, open: "", reg: "", fields: [], value: "", note: "" });
      const loadSvd = React.useCallback(async () => {
        const result = await callApi("GET", "svd/tree?projectDir=" + encodeURIComponent(projectDir));
        if (result.ok !== true) {
          setSvd((prev) => ({ ...prev, tree: null, note: String(result.error ?? "SVD 读取失败") }));
          return;
        }
        setSvd((prev) => ({ ...prev, tree: result.value.svd ?? null, note: "" }));
      }, [projectDir]);
      React.useEffect(() => { void loadSvd(); }, [loadSvd]);

      const gdb = React.useCallback(async (commands, keepHalted) => {
        const result = await callApi("POST", "debug/eval", { commands: commands, keepHalted: keepHalted !== false });
        if (!result.ok) return { ok: false, text: result.error ?? "调用失败" };
        const payload = result.value.debugEval ?? {};
        return { ok: payload.ok === true, text: String(payload.output ?? payload.message ?? ""), message: payload.message ?? "" };
      }, []);

      const locOf = (text) => {
        const matched = String(text).match(/([\w./\\-]+\.(?:c|h|s|S|cc|cpp|hpp)):(\d+)/gu);
        return matched !== null && matched.length > 0 ? matched[matched.length - 1] : "";
      };

      /** `-break-list` 的每行：1  breakpoint  keep y  ... in main at main.c:62 → {num, file, line, loc}。 */
      const parseBreakpoints = (text) => {
        const rows = [];
        for (const raw of String(text).split("\n")) {
          const matched = raw.trim().match(/^(\d+)\s+breakpoint.*?in\s+([\w.:]+)\s+at\s+(.+?):(\d+)/u);
          if (matched === null) continue;
          const flag = raw.match(/enabled="([yn])"/u);
          rows.push({ num: Number(matched[1]), func: matched[2], file: matched[3].split(/[\\/]/u).pop(), loc: matched[3] + ":" + matched[4], line: Number(matched[4]), enabled: flag === null ? true : flag[1] === "y" });
        }
        return rows;
      };
      const toggleBreakpoint = async (num, enabled) => {
        const result = await gdb([(enabled ? "-break-enable " : "-break-disable ") + String(num)]);
        refreshBps();
        if (result.ok !== true) setStatus("切换断点失败：" + result.text.split("\n").slice(-1)[0]);
      };
      const openLocation = (loc) => {
        if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("d32-open-location", { detail: { loc: String(loc) } }));
      };
      const refreshBps = React.useCallback(async () => {
        const result = await gdb(["-break-list"]);
        const lines = result.text.split("\n").map((line) => line.trim()).filter((line) => /^\d+\s/u.test(line));
        setBps(parseBreakpoints(result.text).slice(0, 40));
      }, [gdb]);

      const refreshFrames = React.useCallback(async () => {
        const result = await gdb(["-stack-list-frames 0 12"]);
        setStackFrames(result.ok ? result.text.split("\n").filter((line) => line.trim() !== "").slice(0, 14) : []);
      }, [gdb]);

      const [args, setArgs] = useState([]);
      const refreshArgs = React.useCallback(async () => {
        const result = await gdb(["-stack-list-arguments 1 0 12"]);
        setArgs(result.ok ? result.text.split("\n").map((line) => line.trim()).filter((line) => line !== "") : []);
      }, [gdb]);
      const refreshLocals = React.useCallback(async () => {
        const result = await gdb(["-stack-list-locals 1"]);
        setLocals(result.ok ? result.text.split("\n").filter((line) => line.trim() !== "").slice(0, 40) : []);
      }, [gdb]);

      const loadWatch = React.useCallback(async () => {
        const result = await callApi("GET", "watch");
        if (result.ok) setWatch({ entries: Array.isArray(result.value.watch) ? result.value.watch : [] });
      }, []);

      React.useEffect(() => {
        loadWatch();
      }, [loadWatch]);

      React.useEffect(() => {
        if (typeof window === "undefined") return undefined;
        const onCmd = (event) => {
          const detail = event.detail ?? {};
          const cmd = detail.cmd;
          if (cmd === "status") setStatus(String(detail.text ?? ""));
          const control = {
            continue: "-exec-continue",
            pause: "-exec-interrupt",
            stepOver: "-exec-next",
            stepIn: "-exec-step",
            stepOut: "-exec-finish",
            reset: "monitor reset halt",
          };
          if (typeof control[cmd] === "string") {
            const label = String(detail.label ?? cmd);
            setStatus(label + "…");
            gdb([control[cmd]], cmd !== "continue").then((result) => {
              const loc = locOf(result.text);
              const next = result.ok !== true
                ? label + "失败：" + result.text.split("\n").slice(-1)[0]
                : label + (loc === "" ? " 已执行" : " · 停住 " + loc);
              setStatus(next);
              if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("d32-debug-status", { detail: { text: next } }));
              if (cmd !== "continue") {
                refreshLocals();
                refreshArgs();
                refreshFrames();
              }
              refreshBps();
            });
            return;
          }
          if (cmd === "refresh") {
            refreshBps();
            if (/停住|stopped|Breakpoint/iu.test(String(detail.text ?? ""))) {
              refreshLocals();
              refreshFrames();
            }
          }
          if (cmd === "break" && typeof detail.loc === "string") {
            gdb(["-break-insert " + detail.loc]).then((result) => {
              setBpInput("");
              refreshBps();
              if (result.ok !== true) setStatus("打断点失败：" + result.text.split("\n").slice(-1)[0]);
            });
          }
        };
        window.addEventListener("d32-debug-event", onCmd);
        return () => window.removeEventListener("d32-debug-event", onCmd);
      }, [gdb, refreshBps, refreshLocals, refreshFrames]);

      // 实时监视：按间隔对监视表采样（每次采样都是一次 halt，标题里写明代价）。
      React.useEffect(() => {
        if (live !== true) return undefined;
        let alive = true;
        const run = async () => {
          const started = Date.now();
          const result = await callApi("POST", "watch", { action: "sample" });
          if (!alive) return;
          const cost = Date.now() - started;
          if (result.ok) {
            const report = result.value.watch ?? {};
            const rows = Array.isArray(report.entries) ? report.entries : [];
            setWatchValues(rows.map((row) => String(row.expression ?? "") + " = " + String(row.value ?? "?" )).join("\n"));
            setLiveInfo("每 " + liveMs + " ms 采样一次（halt " + String(cost) + " ms）");
          } else {
            setLiveInfo("采样失败：" + String(result.error ?? "").slice(0, 60));
          }
        };
        run();
        const timer = setInterval(run, Math.max(200, Number(liveMs) || 500));
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, [live, liveMs]);

      const sendCmd = (cmd) => {
        if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("d32-debug-cmd", { detail: { cmd: cmd } }));
      };

      const block = (title, extra, children) =>
        e(
          "div",
          { key: title, style: { borderBottom: "1px solid color-mix(in srgb, currentColor 8%, transparent)", padding: "6px 10px" } },
          e(
            "div",
            { style: { display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", marginBottom: "4px" } },
            e("span", { style: { flex: "1 1 auto", opacity: 0.9 } }, title),
            extra,
          ),
          children,
        );
      const mini = (label, onClick, disabled) =>
        e(
          "button",
          { type: "button", disabled: disabled === true, onClick: onClick, style: Object.assign({}, debugStyles.button, { padding: "1px 6px", fontSize: "11px" }, disabled === true ? { opacity: 0.5 } : {}) },
          label,
        );
      const mono = (text) =>
        e("pre", { style: { margin: 0, fontFamily: "ui-monospace, monospace", fontSize: "11px", opacity: 0.85, whiteSpace: "pre-wrap", maxHeight: "120px", overflow: "auto" } }, text);

      const groupRows = (title, list) =>
        e(
          "div",
          { key: "g-" + title, style: { display: "flex", flexDirection: "column", gap: "1px" } },
          e("div", { style: { opacity: 0.6, fontSize: "11px", marginTop: "2px" } }, title),
          list.length === 0
            ? mono("（空）")
            : mono(list.map((line) => String(line).replace(/^\s*/u, "")).join("\n")),
        );

      return e(
        "div",
        { className: "d32-side-scroll", style: { display: "flex", flexDirection: "column" } },
        e(
          "div",
          { key: "backend-row", className: "d32-dbg-backend" },
          e("span", { className: "d32-dbg-title" }, "后端"),
          e(
            "select",
            { className: "d32-wave-select", value: backends.preferred, onChange: (event) => pickBackend(String(event.target.value)) },
            [e("option", { key: "auto", value: "auto" }, "自动（OpenOCD 优先）")].concat(
              (backends.list ?? []).filter((item) => item.id !== "esp").map((item) =>
                e("option", { key: item.id, value: item.id, disabled: item.available !== true }, item.label + (item.available === true ? "" : "（未安装）")),
              ),
            ),
          ),
          backends.note === "" ? null : e("span", { className: "d32-wave-hint" }, backends.note),
        ),
        e(
          TreeSection,
          { key: "lsp", id: "lsp", projectDir: projectDir, title: "语言服务（clangd）", actions: [mini("刷新", () => { void loadLsp(); })] },
          [
            lsp === null
              ? mono("（读取中…）")
              : mono(
                  "clangd：" + (lsp.clangd?.available === true ? "已安装 " + String(lsp.clangd.version ?? lsp.clangd.path ?? "") : "未安装") +
                    "\ncompile_commands：" + (lsp.compileCommands?.found === true ? lsp.compileCommands.path : "没找到（先构建一次）"),
                ),
            lsp !== null && lsp.clangd?.available !== true
              ? e(
                  "div",
                  { key: "lsp-actions", style: { display: "flex", gap: "4px", marginTop: "4px" } },
                  mini("安装 clangd", async () => {
                    const result = await callApi("POST", "lsp/install", {});
                    if (result.ok === true) setLsp((prev) => ({ ...(prev ?? {}), error: String(result.value.lsp?.message ?? "已开始安装") }));
                    else setLsp((prev) => ({ ...(prev ?? {}), error: String(result.error ?? "安装失败") }));
                  }),
                  mini("重新检测", () => { void loadLsp(); }),
                )
              : null,
            lsp !== null && typeof lsp.error === "string" && lsp.error !== "" ? mono(lsp.error) : null,
            mono("装好 clangd 后，诊断/悬停/跳转/补全（LSP）在下一步接入；不装也不影响调试与波形。"),
          ],
        ),
        e(BuildCard, { key: "debug-card", projectDir: projectDir }),
        e(
          TreeSection,
          { key: "bps", id: "bps", projectDir: projectDir, title: "断点", actions: mini("刷新", refreshBps) },
          [
            e(
              "div",
              { key: "bpl", className: "d32-dbg-list" },
              bps.length === 0
                ? mono("（还没有断点）")
                : bps.map((row) =>
                    e(
                      "div",
                      { key: row.num, className: "d32-dbg-row" },
                      e("input", {
                        type: "checkbox",
                        checked: row.enabled !== false,
                        onChange: () => toggleBreakpoint(row.num, row.enabled === false),
                        title: row.enabled === false ? "启用这个断点" : "禁用这个断点",
                      }),
                      e(
                        "button",
                        { type: "button", className: "d32-dbg-link", onClick: () => openLocation(row.loc), title: "跳到 " + row.loc },
                        row.file + ":" + row.line,
                      ),
                    ),
                  ),
            ),
            e(
              "div",
              { key: "bpa", style: { display: "flex", gap: "4px", marginTop: "4px" } },
              e("input", {
                className: "d32-wave-input",
                value: bpInput,
                placeholder: "main.c:62",
                onChange: (event) => setBpInput(event.target.value),
                style: { flex: "1 1 auto", minWidth: 0, height: "20px", fontSize: "11px" },
              }),
              mini("添加", async () => {
                const loc = bpInput.trim();
                if (loc === "") return;
                const result = await gdb(["-break-insert " + loc]);
                setBpInput("");
                if (result.ok !== true) {
                  setStatus("打断点失败：" + result.text.split("\n").slice(-1)[0]);
                  return;
                }
                const found = /number="(\d+)"/u.exec(result.text);
                const num = found === null ? "" : found[1];
                const cond = bpCond.trim();
                const hit = bpHit.trim();
                if (num !== "" && cond !== "") await gdb(["-break-condition " + num + " " + cond]);
                if (num !== "" && hit !== "" && /^\d+$/u.test(hit)) await gdb(["-break-after " + num + " " + hit]);
                refreshBps();
              }),
              mini("全删", () => gdb(["-break-delete"]).then(refreshBps)),
              e("input", {
                className: "d32-wave-input d32-bp-cond",
                value: bpCond,
                placeholder: "条件 i==5",
                onChange: (event) => setBpCond(event.target.value),
                title: "条件断点：C 表达式，空表示无条件",
                style: { width: "96px", height: "20px", fontSize: "11px" },
              }),
              e("input", {
                className: "d32-wave-input d32-bp-hit",
                value: bpHit,
                placeholder: "次数",
                onChange: (event) => setBpHit(event.target.value.replace(/[^0-9]/gu, "")),
                title: "命中次数：忽略前 N 次，从第 N+1 次开始停",
                style: { width: "52px", height: "20px", fontSize: "11px" },
              }),
              e("input", {
                className: "d32-wave-input d32-watch-expr",
                value: watchExpr,
                placeholder: "观察点变量",
                onChange: (event) => setWatchExpr(event.target.value),
                style: { width: "110px", height: "20px", fontSize: "11px" },
              }),
              e(
                "select",
                { className: "d32-wave-select d32-watch-kind", value: watchKind, onChange: (event) => setWatchKind(event.target.value), style: { width: "62px" } },
                e("option", { value: "write" }, "写"),
                e("option", { value: "read" }, "读"),
                e("option", { value: "access" }, "读写"),
              ),
              mini("加观察点", async () => {
                const expr = watchExpr.trim();
                if (expr === "") return;
                const result = await callApi("POST", "debug/breakpoints", { action: "watch", expression: expr, kind: watchKind });
                if (result.ok !== true) { setStatus("加观察点失败：" + String(result.error ?? "未知错误")); return; }
                setWatchExpr("");
                refreshBps();
              }),
            ),
          ],
        ),
        e(
          TreeSection,
          { key: "vars", id: "vars", projectDir: projectDir, title: "变量", actions: mini("刷新", () => { refreshLocals(); refreshArgs(); }) },
          [
            groupRows("Arguments", args),
            groupRows("Local", locals),
            locals.length === 0 && args.length === 0 ? mono("（目标停住后点刷新；运行中没有当前栈帧）") : null,
          ],
        ),
        e(
          TreeSection,
          { key: "stack", id: "stack", projectDir: projectDir, title: "调用堆栈", actions: mini("刷新", refreshFrames) },
          stackFrames.length === 0
            ? mono("（目标停住后点刷新）")
            : e(
                "div",
                { className: "d32-dbg-list" },
                stackFrames.map((line, index) => {
                  const text = String(line).replace(/^\s*(\d+:\s*)?/u, "");
                  const matched = text.match(/([\w./\\-]+\.(?:c|h|s|S|cc|cpp|hpp)):(\d+)/u);
                  const loc = matched === null ? "" : matched[1] + ":" + matched[2];
                  return e(
                    "button",
                    { key: index, type: "button", className: "d32-dbg-link d32-dbg-row", onClick: () => loc !== "" && openLocation(loc), title: loc === "" ? text : "跳到 " + loc },
                    text,
                  );
                }),
              ),
        ),
        e(
          TreeSection,
          {
            key: "svd",
            id: "svd",
            projectDir: projectDir,
            title: "外设寄存器（SVD）",
            actions: mini("刷新", () => { void loadSvd(); }),
          },
          [
            svd.note !== "" ? mono(svd.note) : null,
            svd.tree === null
              ? mono("（读 .ioc 型号后从资源包取 SVD；只读，不改工程）")
              : mono(String(svd.tree.chip) + " · " + String(svd.tree.line) + " · " + String((svd.tree.peripherals ?? []).length) + " 个外设"),
            svd.tree === null
              ? null
              : e(
                  "div",
                  { className: "d32-dbg-list" },
                  ...[
                    ...(svd.tree.peripherals ?? []).map((per) =>
                      e(
                        "button",
                        {
                          key: "p-" + per.name,
                          type: "button",
                          className: "d32-dbg-link d32-dbg-row",
                          onClick: () => setSvd((prev) => ({ ...prev, open: prev.open === per.name ? "" : per.name, reg: "", fields: [], value: "" })),
                          title: "展开 " + per.name,
                        },
                        (svd.open === per.name ? "▾ " : "▸ ") + per.name + "  0x" + Number(per.baseAddress).toString(16).toUpperCase(),
                      ),
                    ),
                    svd.open === ""
                      ? null
                      : mono("寄存器（前 40 个）"),
                    ...((svd.tree.peripherals ?? []).find((per) => per.name === svd.open)?.registers ?? []).slice(0, 40).map((reg) =>
                      e(
                        "button",
                        {
                          key: "r-" + reg.name,
                          type: "button",
                          className: "d32-dbg-link d32-dbg-row",
                          onClick: () => setSvd((prev) => ({ ...prev, reg: prev.reg === reg.name ? "" : reg.name, fields: reg.fields ?? [], value: "" })),
                          title: reg.name + " @ 0x" + Number(reg.address).toString(16).toUpperCase(),
                        },
                        (svd.reg === reg.name ? "▾ " : "▸ ") + reg.name + "  0x" + Number(reg.address).toString(16).toUpperCase(),
                      ),
                    ),
                    svd.reg === ""
                      ? null
                      : mono((svd.fields ?? []).slice(0, 10).map((field) => field.name + " bit " + String(field.bitOffset) + ":" + String(field.bitOffset + field.bitWidth - 1)).join("\n")),
                    svd.reg === ""
                      ? null
                      : e(
                          "button",
                          {
                            key: "read",
                            type: "button",
                            className: "d32-btn",
                            onClick: async () => {
                              const target = (svd.tree.peripherals ?? []).find((per) => per.name === svd.open);
                              const reg = (target?.registers ?? []).find((item) => item.name === svd.reg);
                              if (reg === undefined) return;
                              const result = await gdb(["x/1xw 0x" + Number(reg.address).toString(16)]);
                              const last = result.text.split("\n").filter((line) => line.trim() !== "").slice(-1)[0] ?? "";
                              setSvd((prev) => ({ ...prev, value: String(reg.name) + " = " + last }));
                            },
                          },
                          "读取（先停住目标）",
                        ),
                    svd.value === "" ? null : mono(svd.value),
                  ],
                ),
          ],
        ),
        e(
          TreeSection,
          { key: "watch", id: "watch", projectDir: projectDir, title: "监视（与 agent 共用）", actions: [mini("采样", async () => {
            const result = await callApi("POST", "watch", { action: "sample" });
            if (result.ok) {
              const list = Array.isArray(result.value.watch?.entries) ? result.value.watch.entries : [];
              setWatchValues(list.map((row) => String(row.expression ?? "") + " = " + String(row.value ?? "?")).join("\n"));
            } else setWatchValues(String(result.error ?? "采样失败"));
          }, false),
            mini("全删", async () => {
              await callApi("POST", "watch", { action: "clear" });
              setWatchValues("");
              loadWatch();
            })] },
          [
            (watch.entries ?? []).length === 0
              ? mono("（空；加一条表达式，agent 也能读到）")
              : mono((watch.entries ?? []).map((row) => "#" + String(row.id ?? "?") + "  " + String(row.expression ?? "")).join("\n")),
            e(
              "div",
              { key: "wa", style: { display: "flex", gap: "4px", marginTop: "4px" } },
              e("input", {
                className: "d32-wave-input",
                value: watchInput,
                placeholder: "g_work_loops",
                onChange: (event) => setWatchInput(event.target.value),
                style: { flex: "1 1 auto", minWidth: 0, height: "20px", fontSize: "11px" },
              }),
              mini("添加", async () => {
                const expression = watchInput.trim();
                if (expression === "") return;
                const result = await callApi("POST", "watch", { action: "add", kind: "value", expressions: [expression] });
                if (result.ok) { setWatchInput(""); loadWatch(); }
                else setWatchValues(String(result.error ?? "添加失败"));
              }),
            ),
            watchValues === "" ? null : mono(watchValues),
          ],
        ),
        e(
          TreeSection,
          { key: "live", id: "live", projectDir: projectDir, title: "实时监视（halt 采样）", actions: [
            e("select", {
              key: "lv",
              value: liveMs,
              onChange: (event) => setLiveMs(event.target.value),
              style: { height: "20px", fontSize: "11px", background: "var(--d32-bg)", color: "var(--d32-fg)", border: "1px solid var(--d32-hair)", borderRadius: "2px" },
            }, ["200", "500", "1000", "2000"].map((ms) => e("option", { key: ms, value: ms }, ms + " ms"))),
            mini(live ? "停止" : "开始", () => { setLive(!live); if (live) setLiveInfo(""); }),
          ] },
          [mono(liveInfo === "" ? "每次采样都会让目标停住几毫秒；要零干扰请用 RTT 推值。" : liveInfo)],
        ),
      );
    }

    function BuildCard(props) {
      const [busy, setBusy] = useState("");
      const [note, setNote] = useState("");
      const [errors, setErrors] = useState([]);
      const run = async (path, body, label) => {
        setBusy(label);
        setNote(label + "中…这期间页面不要关。");
        setErrors([]);
        const result = await callApi("POST", path, body);
        setBusy("");
        if (!result.ok) {
          setNote(result.error);
          return;
        }
        if (path === "debug/session") {
          const debug = result.value.debug ?? {};
          setNote(debug.message ?? "调试会话已开启（2 分钟空闲自动关）");
          return;
        }
        const report = (path === "build" ? result.value.build : result.value.flash) ?? { message: "完成", errors: [] };
        setNote(report.message);
        setErrors(Array.isArray(report.errors) ? report.errors.slice(0, 5) : []);
      };
      const projectDir = typeof props.projectDir === "string" ? props.projectDir : "";
      const disabled = busy !== "" || projectDir === "";
      const button = (key, label, onClick) =>
        e(
          "button",
          { key: key, type: "button", disabled: disabled, onClick: onClick, style: Object.assign({}, debugStyles.button, disabled ? { opacity: 0.5 } : {}) },
          label,
        );
      return e(
        "div",
        { style: { padding: "6px 10px", borderBottom: "1px solid color-mix(in srgb, currentColor 8%, transparent)", fontSize: "12px" } },
        e("div", { style: { opacity: 0.9 } }, "构建 / 调试 / 烧录"),
        e(
          "div",
          { style: { display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "6px", marginTop: "6px" } },
          button("build", "构建", () => run("build", { projectDir: projectDir }, "构建")),
          button("debug", "调试", () => run("debug/session", { projectDir: projectDir, idleTtlMs: 120000 }, "调试会话")),
          button("flash", "烧录", () => run("flash", { projectDir: projectDir }, "烧录")),
        ),
        note === "" ? null : e("div", { style: { padding: "3px 0 0", opacity: 0.75 } }, note),
        errors.length === 0 ? null : e("div", { style: { padding: "2px 0 0", opacity: 0.85, fontFamily: "ui-monospace, monospace", whiteSpace: "pre-wrap" } }, errors.join("\n")),
        e("div", { style: { padding: "3px 0 0", opacity: 0.5, fontSize: "11px" } }, "三个动作都记进时间线；调试会占探针并保持会话 2 分钟，烧录前先退出调试。"),
      );
    }

    /** .ioc 与生成代码是否同步：只读两个文件的修改时间，不跑 CubeMX。 */
    function useIocSync(projectDir, intervalMs) {
      const [sync, setSync] = useState(null);
      useEffect(() => {
        let closed = false;
        if (typeof projectDir !== "string" || projectDir === "") {
          setSync(null);
          return () => {
            closed = true;
          };
        }
        const load = async () => {
          const result = await callApi("GET", "ioc-sync?projectDir=" + encodeURIComponent(projectDir));
          if (closed) return;
          setSync(result.ok ? result.value.iocSync : null);
        };
        load();
        const timer = setInterval(load, intervalMs);
        return () => {
          closed = true;
          clearInterval(timer);
        };
      }, [projectDir]);
      return sync;
    }

    /** 监视登记表：与 stm32_watch 共用同一份状态，面板加一项下一次 sample 就读到它。 */
    function useWatches(intervalMs) {
      const [watch, setWatch] = useState(null);
      const [error, setError] = useState("");
      const [tick, setTick] = useState(0);
      useEffect(() => {
        let closed = false;
        const load = async () => {
          const result = await callApi("GET", "watch");
          if (closed) return;
          if (result.ok) {
            setWatch(result.value.watch);
            setError("");
          } else {
            setError(result.error);
          }
        };
        load();
        const timer = setInterval(load, intervalMs);
        return () => {
          closed = true;
          clearInterval(timer);
        };
      }, [tick]);
      return { watch, error, reload: () => setTick((value) => value + 1) };
    }

    const WATCH_KIND_OPTIONS = [
      { key: "value", label: "值采样" },
      { key: "write", label: "写观察点" },
      { key: "read", label: "读观察点" },
      { key: "access", label: "读写观察点" },
    ];

    /** 监视登记表：表达式、类型、最近一次的值，可加可删。 */
    function WatchAdmin(props) {
      const state = useWatches(5000);
      const [expression, setExpression] = useState("");
      const [kind, setKind] = useState("value");
      const [note, setNote] = useState("");
      const post = async (body) => {
        const result = await callApi("POST", "watch", body);
        if (!result.ok) setNote(result.error);
        else {
          setNote(result.value?.watch?.message ?? "");
          state.reload();
        }
      };
      const add = () => {
        const text = expression.trim();
        if (text === "") return;
        post({ action: "add", kind: kind, expressions: [text] }).then(() => setExpression(""));
      };
      const entries = state.watch?.entries ?? [];
      const head = e(
        "div",
        { style: { display: "flex", alignItems: "center", gap: "6px", padding: "6px 10px 2px" } },
        e("span", { style: { flex: "1 1 auto", fontSize: "12px" } }, "监视登记表"),
        e(
          "span",
          { style: { fontSize: "11px", opacity: 0.6 }, title: state.watch === null ? state.error : "" },
          "观察点 " + String(state.watch?.budget?.used ?? 0) + "/" + String(state.watch?.budget?.limit ?? 0),
        ),
        e("button", { type: "button", onClick: () => post({ action: "clear" }), style: { fontSize: "11px", padding: "1px 8px" } }, "清空"),
      );
      const rows = entries.map((entry) =>
        e(
          "div",
          { key: String(entry.id), style: { display: "flex", alignItems: "center", gap: "6px", padding: "1px 10px", fontSize: "12px" } },
          e("span", { style: { flex: "0 0 6%", opacity: 0.55, fontVariantNumeric: "tabular-nums" } }, "#" + String(entry.id)),
          e("span", { style: { flex: "1 1 auto", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, title: entry.lastError }, entry.expression),
          e("span", { style: { flex: "0 0 auto", opacity: 0.6 } }, entry.kindLabel),
          e("span", { style: { flex: "0 0 22%", textAlign: "right", opacity: 0.8, fontVariantNumeric: "tabular-nums" } }, entry.lastValue === "" ? "—" : entry.lastValue),
          e("button", { type: "button", onClick: () => post({ action: "remove", ids: [entry.id] }), style: { fontSize: "11px", padding: "0 6px" } }, "移除"),
        ),
      );
      const form = e(
        "div",
        { style: { display: "flex", gap: "6px", padding: "4px 10px 6px" } },
        e("input", {
          value: expression,
          placeholder: "表达式，例如 g_tick_1k 或 *(unsigned int *)0x4001100C",
          onChange: (event) => setExpression(event.target.value),
          onKeyDown: (event) => {
            if (event.key === "Enter") add();
          },
          style: Object.assign({}, debugStyles.input, { flex: "1 1 auto" }),
        }),
        e(
          "select",
          { value: kind, onChange: (event) => setKind(event.target.value), style: { fontSize: "11px" } },
          WATCH_KIND_OPTIONS.map((option) => e("option", { key: option.key, value: option.key }, option.label)),
        ),
        e("button", { type: "button", onClick: add, style: { fontSize: "11px", padding: "1px 8px" } }, "添加"),
      );
      return e(
        "div",
        { style: { padding: "0 0 4px 0", borderBottom: "1px solid color-mix(in srgb, currentColor 8%, transparent)" } },
        head,
        entries.length === 0 ? e("div", { style: { padding: "0 10px 4px", fontSize: "12px", opacity: 0.55 } }, "登记表是空的：加一个表达式后，下一次采样会出现在曲线里。") : rows,
        form,
        note === "" ? null : e("div", { style: { padding: "0 10px 4px", fontSize: "11px", opacity: 0.7 } }, note),
      );
    }

    const PIN_KIND_LABEL = { gpio: "GPIO", debug: "调试", clock: "时钟", virtual: "虚拟", other: "其它" };

    function PinRow(props) {
      const pin = props.pin;
      const parts = [];
      if (pin.label !== "") parts.push("标号 " + pin.label);
      if (pin.mode !== "") parts.push(pin.mode);
      if (pin.signal !== "") parts.push(pin.signal);
      return e(
        "div",
        { style: { display: "flex", gap: "8px", padding: "1px 0", fontSize: "12px" } },
        e("span", { style: { flex: "0 0 26%", fontVariantNumeric: "tabular-nums" } }, pin.pin),
        e(
          "span",
          { style: { flex: "1 1 auto", opacity: 0.8, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, title: parts.join(" · ") },
          parts.join(" · ") === "" ? "（未配置）" : parts.join(" · "),
        ),
        e("span", { style: { flex: "0 0 auto", opacity: 0.55 } }, PIN_KIND_LABEL[pin.kind] ?? pin.kind),
        pin.locked === true ? e("span", { style: { flex: "0 0 auto", opacity: 0.55 }, title: "在 CubeMX 里锁定" }, "锁") : null,
        props.onToggleMode === undefined || (pin.signal !== "GPIO_Output" && pin.signal !== "GPIO_Input")
          ? null
          : e(
              "button",
              {
                type: "button",
                style: Object.assign({}, debugStyles.button, { flex: "0 0 auto", fontSize: "11px", padding: "0 5px" }),
                title: "把 " + pin.pin + ".Signal 改成另一个方向（先备份，再按 SHA-256 校验写回）",
                onClick: (ev) => {
                  if (typeof ev.stopPropagation === "function") ev.stopPropagation();
                  props.onToggleMode(pin);
                },
              },
              pin.signal === "GPIO_Output" ? "改为输入" : "改为输出",
            ),
        props.onShowKeys === undefined
          ? null
          : e(
              "button",
              {
                type: "button",
                style: Object.assign({}, debugStyles.button, { flex: "0 0 auto", fontSize: "11px", padding: "0 5px" }),
                title: "看这个引脚在 .ioc 里的键（只读）",
                onClick: (ev) => {
                  if (typeof ev.stopPropagation === "function") ev.stopPropagation();
                  props.onShowKeys(pin.pin);
                },
              },
              "ioc",
            ),
      );
    }

    const PIN_PORT_PATTERN = /^P([A-Z])(\d+)$/u;

    /** 按端口把引脚排成小格：一行一个端口，格子里是脚名与信号；用于快速看哪一路占了哪些脚。 */
    function pinMapRows(pins) {
      const ports = new Map();
      for (const pin of pins) {
        const matched = PIN_PORT_PATTERN.exec(pin.pin);
        const port = matched === null ? "其它" : "P" + matched[1];
        const order = matched === null ? 999 : Number(matched[2]);
        if (!ports.has(port)) ports.set(port, []);
        ports.get(port).push({ pin: pin, order: order });
      }
      return Array.from(ports.keys())
        .sort((a, b) => (a === "其它" ? 1 : b === "其它" ? -1 : a.localeCompare(b)))
        .map((port) => ({ port: port, cells: ports.get(port).sort((a, b) => a.order - b.order) }));
    }

    /**
     * 按 LQFP 封装把脚位摊到方框四边（S77）。
     *
     * 规则：1 脚在左上角，逆时针走——左侧自上而下 1..quarter，下边自左向右，
     * 右边自下而上，上边自右向左。只依赖 CubeMX db 里的 Position，不猜。
     */
    function pinBoxSides(physical) {
      const count = physical !== null && typeof physical.pinCount === "number" ? physical.pinCount : 0;
      const quarter = Math.max(1, Math.ceil(count / 4));
      const byPosition = new Map();
      for (const item of physical === null || !Array.isArray(physical.positions) ? [] : physical.positions) {
        if (item !== null && typeof item.position === "number") byPosition.set(item.position, item.pin);
      }
      const cell = (position) => ({ position: position, pin: byPosition.get(position) ?? null });
      const sides = { left: [], bottom: [], right: [], top: [] };
      for (let position = 1; position <= quarter; position += 1) sides.left.push(cell(position));
      for (let position = quarter + 1; position <= quarter * 2; position += 1) sides.bottom.push(cell(position));
      for (let position = quarter * 2 + 1; position <= quarter * 3; position += 1) sides.right.unshift(cell(position));
      for (let position = quarter * 3 + 1; position <= count; position += 1) sides.top.unshift(cell(position));
      return sides;
    }

    /**
     * 物理引脚方框（S77 / S110）。
     *
     * 画法照芯片封装：中间是本体，四边各排一串小长条当引脚，1 脚在左上、逆时针。
     * 悬停看脚号与 .ioc 名字，点击复制引用；没用上的脚画得淡一些。
     */
    /** 芯片型号：优先订货型号（CPN），退回 .ioc 里的型号值。 */
    function chipIdentity(pinout) {
      if (pinout === null || typeof pinout !== "object") return "";
      const mcu = pinout.mcu;
      if (mcu === null || typeof mcu !== "object") return "";
      for (const key of ["cpn", "value", "name"]) {
        const value = mcu[key];
        if (typeof value === "string" && value !== "") return value;
      }
      return "";
    }

    function PinBox(props) {
      const physical = props.physical;
      if (physical === null || physical === undefined || physical.available !== true) {
        const reason = physical === null || physical === undefined ? "" : physical.reason;
        return e(
          "div",
          { style: { padding: "6px 0", opacity: 0.7, fontSize: "12px" } },
          reason === "" ? "缺少封装引脚事实：装 CubeMX 后这里按方框显示物理脚位。" : reason,
        );
      }
      const sides = pinBoxSides(physical);
      const chip = typeof props.chip === "string" ? props.chip : "";
      const chipLabel = chip !== "" ? chip : physical.packageName || "MCU";
      const pitch = 13;
      const pinW = 8;
      const pinLen = 14;
      const margin = 26;
      // 本体至少要装得下「封装名」这一行，否则字会压到边框外。
      const packageName = typeof physical.packageName === "string" && physical.packageName !== "" ? physical.packageName : "封装未知";
      const textRoom = Math.max(chipLabel.length, packageName.length) * 6.6 + 26;
      const bodyW = Math.max(120, Math.max(sides.left.length, sides.right.length) * pitch + 28, textRoom);
      const bodyH = Math.max(84, Math.max(sides.top.length, sides.bottom.length) * pitch + 28);
      const ox = margin + pinLen;
      const oy = margin + pinLen;
      const width = ox * 2 + bodyW;
      const height = oy * 2 + bodyH;
      const used = (item) => item.pin !== null;
      const pinFill = (item) =>
        used(item) ? "color-mix(in srgb, var(--d32-text-2) 55%, transparent)" : "color-mix(in srgb, var(--d32-text-2) 12%, transparent)";
      const pinStroke = (item) =>
        used(item) ? "color-mix(in srgb, var(--d32-text-2) 70%, transparent)" : "transparent";
      const tooltip = (item) =>
        (item.pin === null ? "第 " + String(item.position) + " 脚：.ioc 里没有用这个脚" : "第 " + String(item.position) + " 脚 " + item.pin + "（点击复制引用）");
      const pinNode = (item, side, index, total) => {
        const along = (total <= 1 ? 0 : (index - (total - 1) / 2) * pitch);
        const common = {
          key: side + "-" + String(item.position),
          fill: pinFill(item),
          stroke: pinStroke(item),
          strokeWidth: 0.6,
          rx: 1,
          style: { cursor: used(item) ? "pointer" : "default" },
          onClick: used(item) ? () => props.onCopy(item.pin) : undefined,
        };
        let x = 0;
        let y = 0;
        let w = pinW;
        let h = pinLen;
        if (side === "left") {
          x = ox - pinLen;
          y = oy + bodyH / 2 + along - pinW / 2;
          w = pinLen;
          h = pinW;
        } else if (side === "right") {
          x = ox + bodyW;
          y = oy + bodyH / 2 + along - pinW / 2;
          w = pinLen;
          h = pinW;
        } else if (side === "top") {
          x = ox + bodyW / 2 + along - pinW / 2;
          y = oy - pinLen;
        } else {
          x = ox + bodyW / 2 + along - pinW / 2;
          y = oy + bodyH;
        }
        return e("rect", Object.assign({}, common, { x: x, y: y, width: w, height: h }), e("title", {}, tooltip(item)));
      };
      const pins = [
        ...sides.left.map((item, index) => pinNode(item, "left", index, sides.left.length)),
        ...sides.right.map((item, index) => pinNode(item, "right", index, sides.right.length)),
        ...sides.top.map((item, index) => pinNode(item, "top", index, sides.top.length)),
        ...sides.bottom.map((item, index) => pinNode(item, "bottom", index, sides.bottom.length)),
      ];
      const caption =
        (chip !== "" ? chip + " · " : "") + (physical.packageName || "封装未知") + " · " + String(physical.pinCount) + " 脚 · 1 脚在左上，逆时针 · 悬停看脚名，点击复制";
      return e(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: "6px", padding: "6px 0 10px" } },
        e(
          "svg",
          {
            viewBox: "0 0 " + String(width) + " " + String(height),
            style: { width: "100%", maxWidth: "520px", height: "auto", display: "block" },
            role: "img",
            "aria-label": caption,
          },
          e("rect", {
            x: ox,
            y: oy,
            width: bodyW,
            height: bodyH,
            rx: 3,
            fill: "color-mix(in srgb, var(--d32-panel) 92%, transparent)",
            stroke: "color-mix(in srgb, var(--d32-text-2) 45%, transparent)",
            strokeWidth: 1,
          }),
          e("circle", {
            cx: ox + 9,
            cy: oy + 9,
            r: 2.6,
            fill: "none",
            stroke: "color-mix(in srgb, var(--d32-text-2) 70%, transparent)",
            strokeWidth: 1,
          }),
          e(
            "text",
            {
              x: ox + bodyW / 2,
              y: oy + bodyH / 2 - 10,
              textAnchor: "middle",
              dominantBaseline: "middle",
              fill: "color-mix(in srgb, var(--d32-text) 88%, transparent)",
              style: { fontFamily: D32_FONT_CODE, fontSize: "10.5px", letterSpacing: "0.06em" },
            },
            chipLabel,
          ),
          e(
            "text",
            {
              x: ox + bodyW / 2,
              y: oy + bodyH / 2 + 6,
              textAnchor: "middle",
              dominantBaseline: "middle",
              fill: "color-mix(in srgb, var(--d32-text-3) 90%, transparent)",
              style: { fontFamily: D32_FONT_CODE, fontSize: "9px", letterSpacing: "0.04em" },
            },
            packageName,
          ),
          ...pins,
        ),
        e("div", { style: { ...D32_LABEL_MONO, color: "var(--d32-text-3)" } }, caption),
      );
    }

    function PinMap(props) {
      const rows = pinMapRows(props.pins);
      if (rows.length === 0) {
        return e("div", { style: { padding: "6px 0", opacity: 0.6, fontSize: "12px" } }, "还没有可显示的引脚。");
      }
      return e(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: "4px", padding: "2px 0 6px" } },
        rows.map((row) =>
          e(
            "div",
            { key: row.port, style: { display: "flex", alignItems: "center", gap: "6px" } },
            e("span", { style: { flex: "0 0 34px", fontSize: "11px", opacity: 0.6, fontVariantNumeric: "tabular-nums" } }, row.port),
            e(
              "div",
              { style: { display: "flex", flexWrap: "wrap", gap: "4px" } },
              row.cells.map((cell) => {
                const pin = cell.pin;
                const text = pin.signal !== "" ? pin.signal : pin.label !== "" ? pin.label : pin.mode !== "" ? pin.mode : "";
                const tone = pin.kind === "debug" ? 0.95 : pin.kind === "gpio" ? 0.7 : 0.5;
                return e(
                  "button",
                  {
                    key: pin.pin + ":" + pin.signal,
                    type: "button",
                    title: pin.pin + (text === "" ? "" : " " + text) + "（点击复制引用）",
                    onClick: () => props.onCopy(pin),
                    style: {
                      width: "76px",
                      padding: "2px 4px",
                      textAlign: "left",
                      fontSize: "10px",
                      lineHeight: "1.25",
                      borderRadius: "4px",
                      border: "1px solid color-mix(in srgb, currentColor " + String(Math.round(tone * 30)) + "%, transparent)",
                      background: pin.signal === "" ? "transparent" : "color-mix(in srgb, currentColor 6%, transparent)",
                      color: "inherit",
                      cursor: "pointer",
                      overflow: "hidden",
                    },
                  },
                  e("div", { style: { fontWeight: 600, opacity: 0.9 } }, pin.pin),
                  e("div", { style: { opacity: 0.65, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, text === "" ? "未配置" : text),
                );
              }),
            ),
          ),
        ),
      );
    }

    /** 引脚面板：芯片、时钟与按外设分组的引脚表。只读 .ioc，不触发 CubeMX。 */
    /** 框图配色：按元件类型给左侧色条，强调色跟随宿主主题。 */
    const D32_BLOCK_ACCENT = {
      mcu: "var(--d32-accent)",
      nfc: "var(--d32-ok)",
      optical: "var(--d32-warn)",
      power: "var(--d32-err)",
      interface: "var(--d32-accent)",
      keys: "var(--d32-text-2)",
      ic: "var(--d32-ok)",
      connector: "var(--d32-warn)",
      passive: "var(--d32-text-3)",
      other: "var(--d32-line-2)",
    };

    const D32_BLOCK_TAG = {
      mcu: "MCU",
      nfc: "NFC",
      optical: "OPTICAL",
      power: "POWER",
      interface: "DEBUG",
      keys: "KEYS",
      ic: "IC",
      connector: "CONN",
      passive: "PASSIVE",
      other: "OTHER",
    };

    // 框宽跟着文字走：两个字的「主控」不该占一个能放八个字的框，八个字的模块名也不该被截断。

    // 直角折线 + 圆角：把拐点换成半径 8 的二次贝塞尔，线看起来是「走」过去的，不是硬折。

    /** 原理图页签（S90）：只读 KiCad 工程，画模块框图并列出检查结论。 */
    /** 电路设计：只读硬件工作区状态（有没有初始化、依赖、最近构建、导出的 STEP）。 */

    function PinoutPanel(props) {
      /* 引脚改方向：只动 <pin>.Signal 这一个键；复用输入/输出互切，不碰复用功能（那会牵动整组外设）。 */
      const [modeNote, setModeNote] = useState({});
      const [modeBusy, setModeBusy] = useState("");
      const toggleMode = async (pin) => {
        const next = pin.signal === "GPIO_Output" ? "GPIO_Input" : "GPIO_Output";
        setModeBusy(pin.pin);
        const result = await callApi("POST", "ioc/entry", { projectDir: props.projectDir, key: pin.pin + ".Signal", value: next });
        setModeBusy("");
        const message = result.ok
          ? result.value.iocEntry.changed === true
            ? "已改成 " + next + "；要 stm32_generate 才进代码"
            : result.value.iocEntry.message
          : result.error;
        setModeNote(Object.assign({}, modeNote, { [pin.pin]: message }));
        if (result.ok && result.value.iocEntry.changed === true) state.reload();
      };
      const projectDir = typeof props.projectDir === "string" ? props.projectDir : "";
      const state = usePinout(projectDir, 10000);
      const sync = useIocSync(projectDir, 10000);
      const pinout = state.pinout;
      const [copiedPin, setCopiedPin] = useState("");
      const [mode, setMode] = useState("table");
      const [pinKeys, setPinKeys] = useState(null);
      const [needle, setNeedle] = useState("");
      const showKeys = async (pinName) => {
        const result = await callApi("GET", "ioc-keys?projectDir=" + encodeURIComponent(projectDir) + "&pin=" + encodeURIComponent(pinName));
        if (result.ok) setPinKeys({ report: result.value.iocKeys, error: "" });
        else setPinKeys({ report: null, error: result.error });
      };
      const copyPin = async (pin) => {
        const text = pin.signal === "" ? pin.pin : pin.pin + " " + pin.signal;
        try {
          await navigator.clipboard.writeText(text);
          setCopiedPin(pin.pin);
        } catch {
          setCopiedPin("");
        }
      };
      /** 按引脚名、信号名、标号模糊匹配（S53）；空白表示不过滤。 */
      const pinMatches = (pin) => {
        const wanted = needle.trim().toLowerCase();
        if (wanted === "") return true;
        const text = [pin.pin, pin.signal, pin.label ?? ""].join(" ").toLowerCase();
        return text.includes(wanted);
      };
      /* 下面这几项 head 里就要用（导出按钮的可用态、命中计数、分组行），必须先算：
         放到 return 前面会触发「Cannot access 'x' before initialization」（S84d）。 */
      const allGroups = pinout === null || state.error !== "" ? [] : (pinout.groups ?? []);
      const groups = allGroups
        .map((group) => Object.assign({}, group, { pins: group.pins.filter(pinMatches) }))
        .filter((group) => group.pins.length > 0);
      const totalPins = (pinout === null ? [] : (pinout.pins ?? [])).length;
      const hitPins = groups.reduce((sum, group) => sum + group.pins.length, 0);
      const head = [];
      if (projectDir === "") {
        head.push(e("div", { key: "no-project", style: { padding: "6px 0", opacity: 0.6 } }, "当前没有可用的工程目录：在工具栏「工程」里选一个，或先打开调试会话。"));
      } else if (state.error !== "") {
        head.push(e("div", { key: "error", style: { padding: "6px 0", opacity: 0.75 } }, state.error));
      } else if (pinout === null) {
        head.push(e("div", { key: "loading", style: { padding: "6px 0", opacity: 0.6 } }, "读取引脚表…"));
      } else {
        const clocks = pinout.clocks ?? {};
        const mhz = (hz) => (typeof hz === "number" && hz > 0 ? String(Math.round(hz / 1000000)) + " MHz" : "—");
        head.push(
          e("div", { key: "head", style: { padding: "4px 0 6px", display: "flex", flexWrap: "wrap", gap: "10px", fontSize: "12px", opacity: 0.85 } },
            e("span", null, pinout.mcu?.cpn || "未知型号"),
            e("span", null, "SYSCLK " + mhz(clocks.sysclkHz)),
            e("span", null, "APB1 " + mhz(clocks.apb1Hz)),
            e("span", null, "APB2 " + mhz(clocks.apb2Hz)),
            e("span", null, "中断 " + String(pinout.nvicCount ?? 0)),
            e("span", null, "引脚 " + String((pinout.pins ?? []).length)),
            (pinout.debug?.serialWire ?? false) ? e("span", { title: "SWD 可用于烧录与调试" }, "SWD 开") : e("span", { style: { opacity: 0.9 } }, "SWD 关"),
            e("span", { style: { opacity: 0.55 }, title: "复制形如 PA9 USART1_TX 的引用，可直接贴进对话" }, "点行复制引用"),
            sync === null
              ? null
              : e("span", { title: sync.message, style: sync.stale === true ? { color: D32_WARN } : { opacity: 0.7 } },
                  sync.stale === true ? "待重新生成" : "已同步"),
          ),
        );
        head.push(
          e("div", { key: "mode", style: { display: "flex", gap: "6px", padding: "0 0 4px" } },
            e("button", { type: "button", onClick: () => setMode("table"), style: Object.assign({}, debugStyles.button, mode === "table" ? { background: "color-mix(in srgb, currentColor 14%, transparent)" } : {}) }, "表"),
            e("button", { type: "button", onClick: () => setMode("map"), style: Object.assign({}, debugStyles.button, mode === "map" ? { background: "color-mix(in srgb, currentColor 14%, transparent)" } : {}) }, "图"),
            e("button", { type: "button", onClick: () => setMode("box"), style: Object.assign({}, debugStyles.button, mode === "box" ? { background: "color-mix(in srgb, currentColor 14%, transparent)" } : {}) }, "方框"),
            e("input", {
              value: needle,
              onChange: (event) => setNeedle(event.target.value),
              placeholder: "筛选引脚 / 信号 / 标号",
              style: { fontSize: "11px", padding: "1px 6px", flex: "0 0 34%" },
            }),
            e(
              "button",
              {
                type: "button",
                style: Object.assign({}, debugStyles.button, totalPins === 0 ? { opacity: 0.5 } : {}),
                disabled: totalPins === 0,
                title: "导出当前筛选结果的引脚表（CSV，含表头）",
                onClick: () => exportPinsCsv((pinout === null ? [] : (pinout.pins ?? [])).filter(pinMatches)),
              },
              "导出 CSV",
            ),
            e("span", { style: { fontSize: "11px", opacity: 0.5, alignSelf: "center" } },
              needle.trim() === ""
                ? (mode === "map" ? "按端口排布；点格子复制引用" : mode === "box" ? "按封装脚位排布；点格子复制引用" : "按外设分组")
                : "命中 " + String(hitPins) + " / " + String(totalPins)),
          ),
        );
        const warnings = pinout.warnings ?? [];
        if (warnings.length > 0) {
          head.push(
            e("div", { key: "warn", style: { padding: "2px 0 6px", fontSize: "12px", opacity: 0.8 } },
              warnings.slice(0, 3).map((warning, index) => e("div", { key: "w" + String(index) }, "注意：" + warning)),
            ),
          );
        }
      }
      return e(
        "div",
        { style: { display: "flex", flexDirection: "column", padding: "0 10px 8px" } },
        head,
        mode === "map"
          ? e(PinMap, { key: "map", pins: (pinout === null ? [] : (pinout.pins ?? [])).filter(pinMatches), onCopy: copyPin })
          : null,
        mode === "box"
          ? e(PinBox, {
              key: "box",
              physical: pinout === null ? null : pinout.physical,
              chip: chipIdentity(pinout),
              onCopy: copyPin,
            })
          : null,
        mode === "map" || mode === "box"
          ? null
          : groups.length === 0 && needle.trim() !== ""
            ? e("div", { style: { padding: "6px 0", opacity: 0.6 } }, "没有匹配的引脚。")
            : groups.map((group) =>
              e(
                "div",
                { key: group.name, style: { padding: "4px 0", borderTop: "1px solid color-mix(in srgb, currentColor 8%, transparent)" } },
                e(
                  "div",
                  { style: { fontSize: "12px", opacity: 0.7, paddingBottom: "2px" } },
                  group.name + "（" + String(group.pins.length) + "）",
                ),
                group.pins.map((pin) =>
                  e(PinRow, { key: pin.pin + ":" + pin.signal, pin: pin, copied: copiedPin === pin.pin, onCopy: copyPin, onShowKeys: showKeys, onToggleMode: toggleMode }),
                ),
              ),
            ),
        pinKeys === null
          ? null
          : e(
              "div",
              {
                key: "pin-keys",
                style: {
                  marginTop: "6px",
                  padding: "6px 8px",
                  border: "1px solid color-mix(in srgb, currentColor 12%, transparent)",
                            fontSize: "11px",
                  fontFamily: "ui-monospace, monospace",
                  maxHeight: "180px",
                  overflow: "auto",
                },
              },
              e(
                "div",
                { style: { display: "flex", gap: "8px", alignItems: "baseline", paddingBottom: "4px", fontFamily: "inherit" } },
                e("span", { style: { opacity: 0.7 } },
                  pinKeys.error !== "" ? "读 .ioc 失败" : "ioc 键 · " + String(pinKeys.report?.pin ?? "") + "（" + String(pinKeys.report?.entries?.length ?? 0) + "）"),
                e("button", { type: "button", style: Object.assign({}, debugStyles.button, { fontSize: "11px", padding: "0 5px" }), onClick: () => setPinKeys(null) }, "关闭"),
              ),
              pinKeys.error !== ""
                ? e("div", { style: { opacity: 0.8 } }, pinKeys.error)
                : (pinKeys.report?.entries ?? []).map((entry) =>
                    e("div", { key: entry.key, style: { whiteSpace: "pre-wrap", wordBreak: "break-all" } }, entry.key + "=" + entry.value),
                  ),
            ),
      );
    }

    /** 中断表：读 .ioc 的 NVIC.*，只显示使能状态与两级优先级。 */
    function useInterrupts(projectDir, intervalMs) {
      const [report, setReport] = useState(null);
      const [error, setError] = useState("");
      useEffect(() => {
        let closed = false;
        const load = async () => {
          const result = await callApi("GET", "interrupts?projectDir=" + encodeURIComponent(projectDir));
          if (closed) return;
          if (result.ok) {
            setReport(result.value.interrupts);
            setError("");
          } else {
            setError(result.error);
          }
        };
        load();
        const timer = setInterval(load, intervalMs);
        return () => {
          closed = true;
          clearInterval(timer);
        };
      }, [projectDir, intervalMs]);
      return { report, error };
    }

    function InterruptPanel(props) {
      const projectDir = typeof props.projectDir === "string" ? props.projectDir : "";
      const state = useInterrupts(projectDir, 10000);
      const report = state.report;
      const [editing, setEditing] = useState("");
      const [preemptText, setPreemptText] = useState("");
      const [subText, setSubText] = useState("");
      const [message, setMessage] = useState("");
      const [saving, setSaving] = useState(false);
      const [needle, setNeedle] = useState("");
      const [order, setOrder] = useState("priority");
      const [selected, setSelected] = useState([]);
      const [batchPreempt, setBatchPreempt] = useState("2");
      const [batchSub, setBatchSub] = useState("0");
      const [batchSaving, setBatchSaving] = useState(false);
      const toggleSelect = (name) => {
        setSelected(selected.includes(name) ? selected.filter((item) => item !== name) : selected.concat([name]));
      };
      const applyBatch = async () => {
        if (selected.length === 0) return;
        setBatchSaving(true);
        const result = await callApi("POST", "interrupts/priorities", {
          projectDir: projectDir,
          names: selected,
          preempt: Number(batchPreempt),
          sub: Number(batchSub),
        });
        setBatchSaving(false);
        if (result.ok) {
          const report = result.value.interruptPriorities;
          const skipped = Array.isArray(report.errors) ? report.errors.length : 0;
          setMessage("批量改了 " + String(report.applied.length) + " 路" + (skipped > 0 ? "（跳过 " + String(skipped) + " 路）" : "") + "：抢 " + String(batchPreempt) + " / 子 " + String(batchSub) + "（已备份）");
          setSelected([]);
          state.reload();
        } else {
          setMessage("批量改优先级失败：" + result.error);
        }
      };
      const beginEdit = (entry) => {
        setEditing(entry.name);
        setPreemptText(String(entry.preempt));
        setSubText(String(entry.sub));
        setMessage("");
      };
      const saveEdit = async (entry) => {
        setSaving(true);
        const result = await callApi("POST", "interrupts/priority", {
          projectDir: projectDir,
          name: entry.name,
          preempt: Number(preemptText),
          sub: Number(subText),
        });
        setSaving(false);
        if (result.ok) {
          const written = result.value.interruptPriority;
          setMessage("已改 " + String(written.name) + "：抢 " + String(written.before.preempt) + " / 子 " + String(written.before.sub) + " → 抢 " + String(written.after.preempt) + " / 子 " + String(written.after.sub) + "（已备份）");
          setEditing("");
          state.reload();
        } else {
          setMessage("改优先级失败：" + result.error);
        }
      };
      const row = (entry) =>
        editing === entry.name
          ? e(
            "div",
            { key: entry.name, style: { display: "flex", gap: "4px", padding: "1px 0", fontSize: "12px", alignItems: "center" } },
            e("span", { style: { flex: "1 1 auto", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, entry.name),
            e("input", { style: { width: "38px" }, value: preemptText, onChange: (change) => setPreemptText(change.target.value), title: "抢占优先级 0–15" }),
            e("input", { style: { width: "38px" }, value: subText, onChange: (change) => setSubText(change.target.value), title: "子优先级 0–15" }),
            e("button", { style: { fontSize: "10px", padding: "1px 6px" }, disabled: saving === true, onClick: () => saveEdit(entry) }, saving === true ? "保存中…" : "保存"),
            e("button", { style: { fontSize: "10px", padding: "1px 6px" }, disabled: saving === true, onClick: () => setEditing("") }, "取消"),
          )
          : e(
            "div",
            { key: entry.name, style: { display: "flex", gap: "8px", padding: "1px 0", fontSize: "12px", alignItems: "center" } },
            e("input", {
              type: "checkbox",
              checked: selected.includes(entry.name),
              onChange: () => toggleSelect(entry.name),
              title: "选这一路，批量设优先级",
            }),
            e("span", { style: { flex: "0 0 46%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, entry.name),
            e("button", { style: { fontSize: "10px", padding: "1px 6px", opacity: 0.8 }, title: "点这里改这一路的优先级", onClick: () => beginEdit(entry) }, "抢 " + String(entry.preempt) + " / 子 " + String(entry.sub)),
            e("span", { style: { flex: "0 0 auto", opacity: entry.enabled ? 0.85 : 0.45 } }, entry.enabled ? "开" : "关"),
          );
      if (projectDir === "") return e("div", { style: { padding: "6px 10px", opacity: 0.6, fontSize: "12px" } }, "当前没有可用的工程目录：在工具栏「工程」里选一个，或先打开调试会话。");
      if (state.error !== "") return e("div", { style: { padding: "6px 10px", opacity: 0.75, fontSize: "12px" } }, state.error);
      if (report === null) return e("div", { style: { padding: "6px 10px", opacity: 0.6, fontSize: "12px" } }, "读取中断表…");
      const entries = Array.isArray(report.entries) ? report.entries : [];
      /** 按中断名模糊匹配（S55）；空白表示不过滤。 */
      const wanted = needle.trim().toLowerCase();
      const filtered = wanted === "" ? entries : entries.filter((entry) => String(entry.name).toLowerCase().includes(wanted));
      /* 排序只影响显示顺序（S63）：服务端给的是「抢占 → 子 → 名字」，按名字排便于找某一路。 */
      const shown =
        order === "name"
          ? filtered.slice().sort((left, right) => String(left.name).localeCompare(String(right.name)))
          : filtered;
      return e(
        "div",
        { style: { display: "flex", flexDirection: "column", padding: "0 10px 8px" } },
        e(
          "div",
          { style: { padding: "4px 0 6px", fontSize: "12px", opacity: 0.85, display: "flex", gap: "8px", alignItems: "center" } },
          e("span", null, report.iocName + "：使能 " + String(report.enabledCount) + " / " + String(entries.length) + " 路"),
          e("span", { style: debugStyles.spacer }),
          e("input", {
            value: needle,
            onChange: (event) => setNeedle(event.target.value),
            placeholder: "筛选中断名",
            style: { fontSize: "11px", padding: "1px 6px", flex: "0 0 34%" },
          }),
          wanted === "" ? null : e("span", { style: { fontSize: "11px", opacity: 0.55 } }, "命中 " + String(shown.length)),
          e(
            "button",
            {
              type: "button",
              style: Object.assign({}, debugStyles.button, order === "priority" ? { fontWeight: 600 } : { opacity: 0.7 }),
              title: "按抢占优先级排序（默认）",
              onClick: () => setOrder("priority"),
            },
            "按优先级",
          ),
          e(
            "button",
            {
              type: "button",
              style: Object.assign({}, debugStyles.button, order === "name" ? { fontWeight: 600 } : { opacity: 0.7 }),
              title: "按中断名排序，便于查某一路",
              onClick: () => setOrder("name"),
            },
            "按名字",
          ),
        ),
        selected.length === 0
          ? null
          : e(
              "div",
              { style: { display: "flex", gap: "6px", alignItems: "center", fontSize: "11px", paddingBottom: "4px" } },
              e("span", { style: { opacity: 0.7 } }, "已选 " + String(selected.length) + " 路，设为"),
              e("input", { style: { width: "34px" }, value: batchPreempt, onChange: (change) => setBatchPreempt(change.target.value), title: "抢占优先级 0–15" }),
              e("span", { style: { opacity: 0.6 } }, "抢"),
              e("input", { style: { width: "34px" }, value: batchSub, onChange: (change) => setBatchSub(change.target.value), title: "子优先级 0–15" }),
              e("span", { style: { opacity: 0.6 } }, "子"),
              e(
                "button",
                { type: "button", style: debugStyles.button, disabled: batchSaving === true, onClick: () => applyBatch() },
                batchSaving === true ? "写入中…" : "批量应用",
              ),
              e("button", { type: "button", style: debugStyles.button, disabled: batchSaving === true, onClick: () => setSelected([]) }, "清除选择"),
            ),
        message === "" ? null : e("div", { style: { fontSize: "11px", opacity: 0.8, padding: "0 0 4px" } }, message),
        entries.length === 0
          ? e("div", { style: { opacity: 0.6, fontSize: "12px" } }, "这个 .ioc 里没有 NVIC 中断配置。")
          : shown.length === 0
            ? e("div", { style: { opacity: 0.6, fontSize: "12px" } }, "没有匹配的中断名。")
            : shown.map(row),
      );
    }

    /** 时钟树：读工程 .ioc 里已写下的 RCC 频率；与引脚页同一套刷新口径。 */
    function useClockTree(projectDir, intervalMs) {
      const [clocks, setClocks] = useState(null);
      const [error, setError] = useState("");
      const [tick, setTick] = useState(0);
      useEffect(() => {
        let closed = false;
        if (typeof projectDir !== "string" || projectDir === "") {
          setClocks(null);
          setError("");
          return () => {
            closed = true;
          };
        }
        const load = async () => {
          const result = await callApi("GET", "clocks?projectDir=" + encodeURIComponent(projectDir));
          if (closed) return;
          if (result.ok) {
            setClocks(result.value.clocks);
            setError("");
          } else {
            setError(result.error);
          }
        };
        load();
        const timer = setInterval(load, intervalMs);
        return () => {
          closed = true;
          clearInterval(timer);
        };
      }, [projectDir, tick]);
      return { clocks, error, reload: () => setTick((value) => value + 1) };
    }

    /** Hz → MHz 文本；0 与 null 都写成 —。 */
    function mhzText(hz) {
      if (typeof hz !== "number" || hz <= 0) return "—";
      const mhz = hz / 1000000;
      return (Number.isInteger(mhz) ? String(mhz) : mhz.toFixed(2)) + " MHz";
    }

    /**
     * 时钟页：按树顺序画一条横向比例条，一眼看出哪一路被分频压下来。
     * 比例按最高频归一，不取对数——分频是整数倍，线性更符合直觉。
     */
    /** 时钟树层级：按名字把节点挂到父节点下，用于图模式；认不出的节点平铺在最外层。 */
    function clockFlowRows(nodes) {
      const find = (pattern) => nodes.find((node) => pattern.test(String(node.label)));
      const parentOf = (label) => {
        if (/^PCLK1/u.test(label)) return "SYSCLK";
        if (/^PCLK2/u.test(label)) return "SYSCLK";
        if (/^TIM \(APB1\)/u.test(label)) return "PCLK1";
        if (/^TIM \(APB2\)/u.test(label)) return "PCLK2";
        if (/^HCLK/u.test(label) || /^Cortex/u.test(label) || /^SysTick/u.test(label) || /^ADC/u.test(label) || /^USB/u.test(label) || /^MCO/u.test(label)) return "SYSCLK";
        return "";
      };
      const byParent = new Map();
      for (const node of nodes) {
        const label = String(node.label);
        const parent = /^SYSCLK/u.test(label) ? "" : parentOf(label);
        if (!byParent.has(parent)) byParent.set(parent, []);
        byParent.get(parent).push(node);
      }
      for (const list of byParent.values()) {
        list.sort((a, b) => (typeof b.hz === "number" ? b.hz : 0) - (typeof a.hz === "number" ? a.hz : 0));
      }
      const rows = [];
      const walk = (parent, depth) => {
        for (const node of byParent.get(parent) ?? []) {
          rows.push({ node: node, depth: depth });
          walk(node.label, depth + 1);
        }
      };
      walk("", 0);
      return rows;
    }

    /**
     * 时钟流向图（S38 定义，S76 补回）：缩进表示层级，条宽按最高频归一。
     *
     * 不画 SVG 连线：窄侧栏里手工排线会压字，层级只有三层，缩进加竖线足够读。
     */
    function ClockFlow(props) {
      const rows = clockFlowRows(Array.isArray(props.nodes) ? props.nodes : []);
      const peak = typeof props.peak === "number" && props.peak > 0 ? props.peak : 0;
      if (rows.length === 0) {
        return e("div", { style: { padding: "6px 0", opacity: 0.6, fontSize: "12px" } }, "没有可画的频率节点。");
      }
      return e(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: "2px", padding: "4px 0" } },
        rows.map((row, index) => {
          const node = row.node;
          const width = peak > 0 && typeof node.hz === "number" ? Math.max(2, Math.round((node.hz / peak) * 100)) : 0;
          return e(
            "div",
            { key: "flow-" + String(index), style: { display: "flex", gap: "6px", alignItems: "center", paddingLeft: String(row.depth * 16) + "px", fontSize: "12px" } },
            e("span", { style: { opacity: 0.45 } }, "└"),
            e(
              "span",
              { style: { flex: "0 0 88px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", opacity: row.depth === 0 ? 0.95 : 0.75 }, title: node.key },
              String(node.label),
            ),
            e(
              "span",
              { style: { flex: "1 1 auto", height: "6px", borderRadius: "2px", background: "color-mix(in srgb, currentColor 8%, transparent)" } },
              e("span", {
                style: { display: "block", height: "100%", width: width + "%", borderRadius: "2px", background: "color-mix(in srgb, currentColor " + (row.depth === 0 ? "50%" : "32%") + ", transparent)" },
              }),
            ),
            e(
              "span",
              { style: { flex: "0 0 84px", textAlign: "right", fontVariantNumeric: "tabular-nums", color: node.overLimit === true ? D32_WARN : "inherit", fontWeight: node.overLimit === true ? 600 : 400 } },
              mhzText(node.hz) + (node.overLimit === true ? " 超" : ""),
            ),
            node.overLimit === true && typeof node.suggest === "string" && node.suggest !== ""
              ? e("span", { style: { flex: "1 1 auto", fontSize: "11px", color: D32_WARN, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }, title: "按手册上限给出的分频建议；改配置仍走 stm32_ioc_plan" }, node.suggest)
              : null,
          );
        }),
      );
    }

    /** 把超限的一路换算成 .ioc 里的分频枚举；算不出就返回 null（不猜键名）。 */
    function clockFixTarget(node) {
      if (node.overLimit !== true) return null;
      if (node.key !== "RCC.APB1CLKDivider" && node.key !== "RCC.APB2CLKDivider") return null;
      if (typeof node.hz !== "number" || typeof node.limitHz !== "number" || node.limitHz <= 0) return null;
      let divisor = 1;
      while (node.hz / divisor > node.limitHz && divisor < 16) divisor *= 2;
      if (node.hz / divisor > node.limitHz) return null;
      return { key: node.key, value: "RCC_HCLK_DIV" + String(divisor), divisor: divisor };
    }

    function ClockPanel(props) {
      const projectDir = typeof props.projectDir === "string" ? props.projectDir : "";
      /* 钩子必须在任何早退之前（S84e）：否则「读取中 → 数据到达」那一帧钩子数量变化，
         React 直接抛错，整块面板变空白。 */
      const [mode, setMode] = useState("table");
      /* 写回：只支持 .ioc 里真有的分频键（APB1/APB2），且值必须是 CubeMX 的枚举名。 */
      const [fixing, setFixing] = useState("");
      const [fixNote, setFixNote] = useState({});
      const state = useClockTree(projectDir, 10000);
      const clocks = state.clocks;
      if (projectDir === "") {
        return e("div", { style: { padding: "12px", opacity: 0.6, fontSize: "12px" } }, "当前没有可用的工程目录：在工具栏「工程」里选一个，或先打开调试会话。");
      }
      if (state.error !== "") {
        return e("div", { style: { padding: "12px", opacity: 0.75, fontSize: "12px" } }, state.error);
      }
      if (clocks === null) {
        return e("div", { style: { padding: "12px", opacity: 0.6, fontSize: "12px" } }, "读取时钟树…");
      }
      const nodes = clocks.nodes ?? [];
      const peak = nodes.reduce((max, node) => (typeof node.hz === "number" && node.hz > max ? node.hz : max), 0);
      const row = (node) =>
        e(
          "div",
          { key: node.key, style: { display: "flex", alignItems: "center", gap: "8px", padding: "2px 0", fontSize: "12px" } },
          e("span", { style: { flex: "0 0 30%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, title: node.key }, node.label),
          e(
            "span",
            { style: { flex: "1 1 auto", height: "8px", background: "color-mix(in srgb, currentColor 8%, transparent)", borderRadius: "2px" } },
            e("span", {
              style: {
                display: "block",
                height: "100%",
                width: (peak > 0 && typeof node.hz === "number" ? Math.max(2, Math.round((node.hz / peak) * 100)) : 0) + "%",
                background: "color-mix(in srgb, currentColor 45%, transparent)",
                borderRadius: "2px",
              },
            }),
          ),
          e(
            "span",
            {
              style: {
                flex: "0 0 84px",
                textAlign: "right",
                fontVariantNumeric: "tabular-nums",
                color: node.overLimit === true ? D32_WARN : "inherit",
                fontWeight: node.overLimit === true ? 600 : 400,
              },
              title: node.overLimit === true ? "超过手册上限 " + mhzText(node.limitHz) : "",
            },
            mhzText(node.hz) + (node.overLimit === true ? " 超" : ""),
          ),
          e(
            "span",
            { style: { flex: "0 0 40px", opacity: 0.6, fontSize: "11px" } },
            node.limitHz === null || node.limitHz === undefined ? node.divider : node.divider + " 限" + mhzText(node.limitHz),
          ),
          node.overLimit === true && typeof node.suggest === "string" && node.suggest !== ""
            ? e(
                "span",
                {
                  style: { flex: "1 1 auto", fontSize: "11px", color: D32_WARN, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" },
                  title: "按手册上限给出的分频建议",
                },
                node.suggest,
              )
            : null,
          (() => {
            const target = clockFixTarget(node);
            if (target === null) return null;
            const busy = fixing === target.key;
            const note = fixNote[target.key] ?? "";
            return e(
              "span",
              { key: "fix", style: { display: "flex", alignItems: "center", gap: "6px", flex: "0 0 auto" } },
              e(
                "button",
                {
                  type: "button",
                  "data-variant": "ghost",
                  disabled: busy,
                  title: "把 " + target.key + " 写成 " + target.value + "（先备份，再按 SHA-256 校验写回）",
                  onClick: async () => {
                    setFixing(target.key);
                    const result = await callApi("POST", "ioc/entry", { projectDir: projectDir, key: target.key, value: target.value });
                    setFixing("");
                    const message = result.ok
                      ? result.value.iocEntry.changed === true
                        ? "已写回 " + target.value + (result.value.iocEntry.message === "" ? "" : "：" + result.value.iocEntry.message) + "；改动要 stm32_generate 才进代码"
                        : result.value.iocEntry.message
                      : result.error;
                    setFixNote(Object.assign({}, fixNote, { [target.key]: message }));
                    if (result.ok && result.value.iocEntry.changed === true) state.reload();
                  },
                },
                busy ? "写入中…" : "改为 ÷" + String(target.divisor),
              ),
              note === "" ? null : e("span", { style: { fontSize: "11px", opacity: 0.75 } }, note),
            );
          })(),
        );
      return e(
        "div",
        { style: { display: "flex", flexDirection: "column", padding: "6px 10px 10px" } },
        e(
          "div",
          { style: { display: "flex", flexWrap: "wrap", gap: "10px", fontSize: "12px", opacity: 0.85, paddingBottom: "6px" } },
          e("span", null, clocks.cpn || "未知型号"),
          e("span", null, "SYSCLK ← " + (clocks.sysclkSourceLabel || "—")),
          e("span", null, "PLL ← " + (clocks.pll?.sourceLabel || "—") + " " + (clocks.pll?.mulLabel || "")),
          clocks.limits === null || clocks.limits === undefined
            ? e("span", { style: { opacity: 0.55 }, title: "该族不在总线上限表里，不做超限判断" }, "上限：未收录")
            : e(
                "span",
                { style: { opacity: 0.7 }, title: "来自 clock-db 的总线上限（按芯片族）" },
                clocks.limits.family + " 上限 APB1 " + mhzText(clocks.limits.apb1Hz) + " · APB2 " + mhzText(clocks.limits.apb2Hz) + " · ADC " + mhzText(clocks.limits.adcHz),
              ),
          (nodes.some((node) => node.overLimit === true)
            ? e("span", { style: { color: D32_WARN, fontWeight: 600 } }, "有 " + String(nodes.filter((node) => node.overLimit === true).length) + " 路超限")
            : null),
          e("span", { style: { flex: "1 1 auto" } }),
          e("button", { type: "button", onClick: () => setMode("table"), style: Object.assign({}, debugStyles.button, mode === "table" ? { background: "color-mix(in srgb, currentColor 14%, transparent)" } : {}) }, "表"),
          e("button", { type: "button", onClick: () => setMode("flow"), style: Object.assign({}, debugStyles.button, mode === "flow" ? { background: "color-mix(in srgb, currentColor 14%, transparent)" } : {}) }, "图"),
        ),
        mode === "flow" ? e(ClockFlow, { key: "flow", nodes: nodes, peak: peak }) : nodes.map(row),
        (clocks.others ?? []).length > 0
          ? e(
              "div",
              { key: "others", style: { paddingTop: "8px", fontSize: "11px", opacity: 0.6 } },
              "其它 RCC 频率：" + clocks.others.map((node) => node.label + " " + mhzText(node.hz)).join("；"),
            )
          : null,
      );
    }

    /** 故障页：读取本会话失败事件的解码结果；进页拉一次，失败事件变化时再刷。 */
    function useFaults(sessionId, intervalMs) {
      const [faults, setFaults] = useState(null);
      const [groups, setGroups] = useState([]);
      const [error, setError] = useState("");
      const [tick, setTick] = useState(0);
      useEffect(() => {
        let closed = false;
        const load = async () => {
          const suffix = typeof sessionId === "string" && sessionId !== "" ? "&session=" + encodeURIComponent(sessionId) : "";
          const result = await callApi("GET", "faults?limit=100" + suffix);
          if (closed) return;
          if (result.ok) {
            setFaults(result.value.faults ?? []);
            setGroups(result.value.groups ?? []);
            setError("");
          } else {
            setError(result.error);
          }
        };
        load();
        const timer = setInterval(load, intervalMs);
        return () => {
          closed = true;
          clearInterval(timer);
        };
      }, [sessionId, tick]);
      return { faults, groups, error, reload: () => setTick((value) => value + 1) };
    }

    const FAULT_CATEGORY_LABEL = { probe: "探针", target: "目标", build: "编译", flash: "烧录", toolchain: "工具链", network: "网络", debug: "调试", tool: "文件", other: "其它" };

    /** 把当前筛选出的失败事件导成 CSV（S64）：表头中文，UTF-8 带 BOM。 */
    function exportFaultsCsv(rows) {
      const header = ["序号", "时间", "工具", "分类", "规则", "摘要", "提示"];
      const body = rows.map((fault) =>
        [
          fault.seq,
          fault.time,
          fault.kind,
          FAULT_CATEGORY_LABEL[fault.category] ?? fault.category,
          fault.rule,
          fault.summary,
          fault.hint === "" ? "" : fault.hint,
        ].map(csvCell).join(","),
      );
      const text = "\ufeff" + [header.join(",")].concat(body).join("\r\n") + "\r\n";
      const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "stm32-faults-" + new Date().toISOString().replace(/[:.]/gu, "-") + ".csv";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function FaultPanel(props) {
      const state = useFaults(props.sessionId, 5000);
      const [category, setCategory] = useState("");
      const [rule, setRule] = useState("");
      const [groupNote, setGroupNote] = useState("");
      if (state.error !== "") {
        return e("div", { style: { padding: "12px", opacity: 0.75, fontSize: "12px" } }, "读取故障失败：" + state.error);
      }
      const faults = state.faults;
      if (faults === null) {
        return e("div", { style: { padding: "12px", opacity: 0.6, fontSize: "12px" } }, "读取故障列表…");
      }
      if (faults.length === 0) {
        return e("div", { style: { padding: "12px", opacity: 0.6, fontSize: "12px" } }, "本会话还没有失败事件。");
      }
      const counts = new Map();
      for (const fault of faults) counts.set(fault.category, (counts.get(fault.category) ?? 0) + 1);
      const byCategory = category === "" ? faults : faults.filter((fault) => fault.category === category);
      const shown = rule === "" ? byCategory : byCategory.filter((fault) => fault.rule === rule);
      const chip = (key, label, count) =>
        e(
          "button",
          {
            key: "fault-chip-" + key,
            type: "button",
            onClick: () => setCategory(key),
            style: Object.assign({}, debugStyles.button, category === key ? { background: "color-mix(in srgb, currentColor 14%, transparent)" } : {}),
          },
          label + " " + String(count),
        );
      const copyGroup = async (item) => {
        const text =
          "[故障组] " + String(item.rule) + " ×" + String(item.count) + "（" + String(item.category) + "）\n" +
          "提示：" + (item.hint === "" ? "（无匹配提示，按原文判断）" : String(item.hint)) + "\n" +
          "首见 #" + String(item.firstSeq) + " " + String(item.firstTime) + " · 末见 #" + String(item.lastSeq) + " " + String(item.lastTime);
        try {
          await navigator.clipboard.writeText(text);
          setGroupNote("已复制 " + String(item.rule));
        } catch {
          setGroupNote("浏览器没有给剪贴板权限");
        }
      };
      const groupRow = (item) =>
        e(
          "div",
          { key: "fault-group-" + item.rule, style: { display: "flex", gap: "4px", alignItems: "stretch" } },
          e(
          "button",
          {
            type: "button",
            title: item.hint === "" ? "命中规则 " + item.rule : item.hint,
            onClick: () => setRule(rule === item.rule ? "" : item.rule),
            style: Object.assign({}, debugStyles.button, {
              display: "flex",
              gap: "8px",
              alignItems: "baseline",
              width: "100%",
              justifyContent: "flex-start",
              textAlign: "left",
              padding: "4px 6px",
              fontSize: "12px",
              opacity: rule === "" || rule === item.rule ? 1 : 0.55,
              background: rule === item.rule ? "color-mix(in srgb, currentColor 14%, transparent)" : "transparent",
            }),
          },
          e("span", { style: { fontVariantNumeric: "tabular-nums", minWidth: "34px" } }, "×" + String(item.count)),
          e("span", { style: { opacity: 0.8 } }, String(item.rule)),
          e("span", { style: { marginLeft: "auto", opacity: 0.55 } }, clockText(item.lastTime)),
          ),
          e(
            "button",
            {
              type: "button",
              title: "复制这一组的规则、提示与首末时间，可贴进对话",
              style: Object.assign({}, debugStyles.button, { fontSize: "10px", padding: "0 5px" }),
              onClick: () => void copyGroup(item),
            },
            "复制",
          ),
        );
      const groupsBlock =
        state.groups.length === 0
          ? null
          : e(
              "div",
              { style: { paddingBottom: "4px" } },
              e(
                "div",
                { style: { display: "flex", gap: "8px", alignItems: "baseline", opacity: 0.6, fontSize: "12px", paddingBottom: "2px" } },
                e("span", {}, "按规则合并（" + String(state.groups.length) + " 组）"),
                groupNote === "" ? null : e("span", { style: { fontSize: "11px", opacity: 0.55 } }, groupNote),
                rule === ""
                  ? null
                  : e(
                      "button",
                      { type: "button", onClick: () => setRule(""), style: Object.assign({}, debugStyles.button, { fontSize: "11px", padding: "1px 6px" }) },
                      "清除规则筛选",
                    ),
              ),
              state.groups.slice(0, 6).map(groupRow),
            );
      return e(
        "div",
        { style: { display: "flex", flexDirection: "column", overflow: "auto", padding: "6px 10px 10px" } },
        groupsBlock,
        e(
          "div",
          { style: { display: "flex", flexWrap: "wrap", gap: "4px", paddingBottom: "6px" } },
          chip("", "全部", faults.length),
          Array.from(counts.keys())
            .sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0) || a.localeCompare(b))
            .map((key) => chip(key, FAULT_CATEGORY_LABEL[key] ?? key, counts.get(key) ?? 0)),
          e("span", { style: debugStyles.spacer }),
          e(
            "button",
            {
              type: "button",
              style: Object.assign({}, debugStyles.button, shown.length === 0 ? { opacity: 0.5 } : {}),
              disabled: shown.length === 0,
              title: "导出当前筛选结果（CSV，含分类、规则与提示）",
              onClick: () => exportFaultsCsv(shown),
            },
            "导出 CSV",
          ),
        ),
        category !== "" && rule !== ""
          ? e(
              "div",
              { style: { padding: "0 0 6px", fontSize: "11px", opacity: 0.7 } },
              "分类「" + (FAULT_CATEGORY_LABEL[category] ?? category) + "」与规则「" + rule + "」同时生效；",
              e("button", { type: "button", style: Object.assign({}, debugStyles.button, { fontSize: "11px", padding: "0 6px" }), onClick: () => setRule("") }, "只看分类"),
              e("button", { type: "button", style: Object.assign({}, debugStyles.button, { fontSize: "11px", padding: "0 6px" }), onClick: () => setCategory("") }, "只看规则"),
            )
          : null,
        shown.length === 0
          ? e("div", { style: { padding: "6px 0", opacity: 0.6, fontSize: "12px" } }, "这个分类下没有失败事件。")
          : null,
        shown
          .slice()
          .reverse()
          .map((fault) =>
            e(
              "div",
              { key: "fault-" + String(fault.seq), style: { padding: "6px 0", borderTop: "1px solid color-mix(in srgb, currentColor 8%, transparent)", fontSize: "12px" } },
              e(
                "div",
                { style: { display: "flex", gap: "8px", alignItems: "baseline" } },
                e("span", { style: { opacity: 0.55, fontVariantNumeric: "tabular-nums" } }, "#" + String(fault.seq)),
                e("span", { style: { opacity: 0.75 } }, String(fault.kind)),
                e(
                  "span",
                  { style: { marginLeft: "auto", padding: "0 6px", borderRadius: "999px", border: "1px solid var(--d32-line-2)", opacity: 0.8 } },
                  FAULT_CATEGORY_LABEL[fault.category] ?? fault.category,
                ),
              ),
              e("div", { style: { opacity: 0.9, paddingTop: "2px" } }, String(fault.summary)),
              fault.hint === ""
                ? null
                : e("div", { style: { opacity: 0.7, paddingTop: "2px" } }, "先看：" + String(fault.hint)),
            ),
          ),
      );
    }

    /** 产物页：构建目录里的 elf/hex/bin 与芯片容量；10 秒刷新。 */
    function useArtifacts(projectDir, intervalMs) {
      const [artifacts, setArtifacts] = useState(null);
      const [error, setError] = useState("");
      const [tick, setTick] = useState(0);
      useEffect(() => {
        let closed = false;
        if (typeof projectDir !== "string" || projectDir === "") {
          setArtifacts(null);
          setError("");
          return () => {
            closed = true;
          };
        }
        const load = async () => {
          const result = await callApi("GET", "artifacts?projectDir=" + encodeURIComponent(projectDir));
          if (closed) return;
          if (result.ok) {
            setArtifacts(result.value.artifacts);
            setError("");
          } else {
            setError(result.error);
          }
        };
        load();
        const timer = setInterval(load, intervalMs);
        return () => {
          closed = true;
          clearInterval(timer);
        };
      }, [projectDir, tick]);
      return { artifacts, error, reload: () => setTick((value) => value + 1) };
    }

    /** 字节数 → 人类可读；产物大小与容量上限共用。 */
    function bytesText(bytes) {
      if (typeof bytes !== "number" || !Number.isFinite(bytes) || bytes < 0) return "—";
      if (bytes >= 1024 * 1024) return (bytes / (1024 * 1024)).toFixed(2) + " MB";
      if (bytes >= 1024) return (bytes / 1024).toFixed(1) + " KB";
      return String(bytes) + " B";
    }

    /**
     * 最近一次构建的内存占用。
     * 数据来自 stm32_build 的 ok 事件（payload.result.memoryUsage），不另跑 size：
     * 构建时链接器已经打印过一次，复用同一份数字才不会出现两个口径。
     */
    function collectMemoryUsage(events) {
      let latest = null;
      for (const event of events) {
        if (event.kind !== "stm32_build" || event.status !== "ok") continue;
        const usage = event.payload?.result?.memoryUsage;
        if (Array.isArray(usage) && usage.length > 0) latest = { seq: event.seq, time: event.time, usage };
      }
      return latest;
    }

    function MemoryBar(props) {
      const region = props.region;
      const percent = typeof region.percent === "number" ? Math.max(0, Math.min(100, region.percent)) : 0;
      return e(
        "div",
        { style: { display: "flex", alignItems: "center", gap: "8px", padding: "2px 0", fontSize: "12px" } },
        e("span", { style: { flex: "0 0 26%" } }, region.region),
        e(
          "span",
          { style: { flex: "1 1 auto", height: "8px", background: "color-mix(in srgb, currentColor 8%, transparent)", borderRadius: "2px" } },
          e("span", {
            style: {
              display: "block",
              height: "100%",
              width: percent + "%",
              background: "color-mix(in srgb, currentColor 45%, transparent)",
              borderRadius: "2px",
            },
          }),
        ),
        e("span", { style: { flex: "0 0 150px", textAlign: "right", fontVariantNumeric: "tabular-nums" } },
          bytesText(region.usedBytes) + " / " + bytesText(region.totalBytes) + "（" + percent.toFixed(1) + "%）"),
      );
    }

    /** 产物页：文件清单 + 最近一次构建的 Flash/RAM 占用。 */
    /** 最近两次成功构建的 elf 校验和（S68）：用来回答「这次和上次是不是同一个文件」。 */
    function collectBuildShas(events) {
      const out = [];
      for (const event of events) {
        if (event.kind !== "stm32_build" || event.status !== "ok") continue;
        const sha = event.payload?.result?.elfSha256;
        if (typeof sha === "string" && sha !== "") out.push({ seq: event.seq, time: event.time, sha: sha });
      }
      return out.slice(-2);
    }

    function ArtifactPanel(props) {
      const projectDir = typeof props.projectDir === "string" ? props.projectDir : "";
      const state = useArtifacts(projectDir, 10000);
      if (projectDir === "") {
        return e("div", { style: { padding: "12px", opacity: 0.6, fontSize: "12px" } }, "当前没有可用的工程目录：在工具栏「工程」里选一个，或先打开调试会话。");
      }
      if (state.error !== "") {
        return e("div", { style: { padding: "12px", opacity: 0.75, fontSize: "12px" } }, state.error);
      }
      const artifacts = state.artifacts;
      if (artifacts === null) {
        return e("div", { style: { padding: "12px", opacity: 0.6, fontSize: "12px" } }, "读取产物…");
      }
      const memory = collectMemoryUsage(props.events ?? []);
      const fileRow = (label, file) =>
        e(
          "div",
          { key: label, style: { display: "flex", gap: "8px", fontSize: "12px", padding: "1px 0" } },
          e("span", { style: { flex: "0 0 52px", opacity: 0.7 } }, label),
          file === null
            ? e("span", { style: { opacity: 0.5 } }, "—")
            : e(
                "span",
                { style: { flex: "1 1 auto", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, title: file.path + (file.sha256 === "" ? "" : "\nsha256 " + file.sha256) },
                file.name + "  " + bytesText(file.size) + "  " + new Date(file.mtimeMs).toLocaleString() +
                  (file.sha256 === "" ? "" : "  · " + file.sha256.slice(0, 12) + "…"),
              ),
        );
      return e(
        "div",
        { style: { display: "flex", flexDirection: "column", padding: "6px 10px 10px" } },
        e(
          "div",
          { style: { fontSize: "12px", opacity: 0.8, paddingBottom: "4px", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, title: artifacts.buildDir },
          "构建目录：" + (artifacts.buildDir === "" ? "（未识别）" : artifacts.buildDir),
        ),
        fileRow("ELF", artifacts.elf),
        fileRow("HEX", artifacts.hex),
        fileRow("BIN", artifacts.bin),
        e(
          "div",
          { style: { paddingTop: "6px", fontSize: "12px", opacity: 0.8 } },
          "芯片：" + (artifacts.chip === null
            ? "容量未知"
            : artifacts.chip.cpn + "（Flash " + bytesText(artifacts.chip.flashBytes) + " / RAM " + bytesText(artifacts.chip.ramBytes) + "）"),
        ),
        e(
          "div",
          { key: "sha", style: { display: "flex", alignItems: "center", gap: "6px", paddingTop: "4px", fontSize: "12px" } },
          e("span", { style: { opacity: 0.7 } }, "校验和"),
          e(
            "span",
            { style: { fontFamily: "ui-monospace, monospace", opacity: artifacts.sha256 === "" ? 0.45 : 0.85 }, title: artifacts.sha256 === "" ? "没有 elf，或文件过大未计算" : artifacts.sha256 },
            artifacts.sha256 === "" ? "—" : artifacts.sha256.slice(0, 16) + "…",
          ),
          artifacts.sha256 === ""
            ? null
            : e(
                "button",
                {
                  style: debugStyles.button,
                  onClick: () => {
                    void navigator.clipboard.writeText(String(artifacts.sha256)).catch(() => undefined);
                  },
                },
                "复制",
              ),
        ),
        (() => {
          const shas = collectBuildShas(props.events ?? []);
          if (shas.length < 2) {
            return e("div", { key: "build-diff", style: { paddingTop: "4px", fontSize: "12px", opacity: 0.6 } }, "构建对比：至少要有两次成功构建记录。");
          }
          const latest = shas[shas.length - 1];
          const previous = shas[shas.length - 2];
          const same = latest.sha === previous.sha;
          return e(
            "div",
            { key: "build-diff", style: { paddingTop: "4px", fontSize: "12px", opacity: 0.85, color: same ? "inherit" : D32_WARN } },
            (same ? "与上次构建相同（#" : "与上次构建不同（#") + String(previous.seq) + " " + clockText(previous.time) + "）",
          );
        })(),
        memory === null
          ? e("div", { key: "no-memory", style: { paddingTop: "4px", fontSize: "12px", opacity: 0.6 } }, "还没有构建记录：跑一次 stm32_build 后这里显示 Flash / RAM 占用。")
          : e(
              "div",
              { key: "memory", style: { paddingTop: "4px" } },
              memory.usage.map((region) => e(MemoryBar, { key: String(region.region), region: region })),
            ),
        (artifacts.notes ?? []).length === 0
          ? null
          : e(
              "div",
              { key: "notes", style: { paddingTop: "6px", fontSize: "11px", opacity: 0.6 } },
              artifacts.notes.map((note, index) => e("div", { key: "n" + String(index) }, note)),
            ),
      );
    }

    const RTT_LEVEL_LABEL = { 1: "错误", 2: "警告", 3: "信息", 4: "调试" };

    const CHANNEL_DEFS = [
      { key: "serial", label: "串口" },
      { key: "rtt", label: "RTT" },
      { key: "watch", label: "监视" },
    ];

    /**
     * 把通道事件按通道名摊平成行尾。
     *
     * 通道没有独立序号的必要：面板只需要"最近 N 行"，重连时按事件 seq 续播即可。
     */
    function collectChannelTails(events) {
      const tails = {};
      for (const def of CHANNEL_DEFS) tails[def.key] = [];
      for (const event of events) {
        if (typeof event.kind !== "string" || !event.kind.startsWith("channel:")) continue;
        const name = event.kind.slice("channel:".length);
        const bucket = tails[name];
        if (!Array.isArray(bucket)) continue;
        const lines = event.payload !== null && typeof event.payload === "object" && Array.isArray(event.payload.lines)
          ? event.payload.lines
          : [];
        for (const line of lines) bucket.push(String(line));
        if (bucket.length > 400) tails[name] = bucket.slice(bucket.length - 400);
      }
      return tails;
    }

    function ChannelBlock(props) {
      const state = props.state;
      const lines = props.lines;
      const [draft, setDraft] = useState("");
      const [sendMsg, setSendMsg] = useState("");
      const [history, setHistory] = useState([]);
      /** 发送成功后把这一行留在历史里，点一下即可重发；只在内存里，刷新页面即清空。 */
      const remember = (text, message) => {
        if (text === "" || !message.startsWith("已发送")) return;
        setHistory((previous) => [{ text: text, at: Date.now() }, ...previous].slice(0, 20));
      };
      const send = async () => {
        if (props.onSend === undefined) return;
        const text = draft;
        setSendMsg("发送中…");
        const message = await props.onSend(text);
        setSendMsg(message);
        remember(text, message);
        if (message.startsWith("已发送")) setDraft("");
      };
      const resend = async (text) => {
        if (props.onSend === undefined) return;
        setSendMsg("发送中…");
        const message = await props.onSend(text);
        setSendMsg(message);
        remember(text, message);
      };
      const pauseAt = typeof state.pauseAt === "number" ? state.pauseAt : lines.length;
      const clearAt = typeof state.clearAt === "number" ? state.clearAt : 0;
      const window_ = lines.slice(clearAt, Math.max(clearAt, pauseAt));
      const paused = typeof state.pauseAt === "number";
      const [keyword, setKeyword] = useState("");
      const [level, setLevel] = useState(0);
      const needle = keyword.trim().toLowerCase();
      const shown = window_.filter((line) => {
        if (needle !== "" && !String(line).toLowerCase().includes(needle)) return false;
        if (level === 0) return true;
        const matched = /^\[(\d)\]/u.exec(String(line));
        return matched !== null && Number(matched[1]) === level;
      });
      return e(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: "4px", padding: "6px 10px", borderBottom: "1px solid color-mix(in srgb, currentColor 8%, transparent)" } },
        e(
          "div",
          { style: { display: "flex", alignItems: "center", gap: "6px" } },
          e("strong", null, props.label),
          e("span", { style: { opacity: 0.55 } }, shown.length === window_.length ? String(lines.length) + " 行" : String(shown.length) + " / " + String(window_.length) + " 行"),
          props.tap === undefined
            ? null
            : e(
                "span",
                { style: { opacity: 0.7 }, title: props.tap.lastError === "" ? "服务端定时取增量并写入事件流" : props.tap.lastError },
                props.tap.active ? "常驻开 " + String(props.tap.lines) + " 行" : "常驻关",
              ),
          e("span", { style: debugStyles.spacer }),
          props.tap === undefined
            ? null
            : e(
                "button",
                { style: debugStyles.button, onClick: () => props.onToggleTap(!props.tap.active) },
                props.tap.active ? "停常驻" : "开常驻",
              ),
          e(
            "button",
            {
              style: Object.assign({}, debugStyles.button, shown.length === 0 ? { opacity: 0.5 } : {}),
              disabled: shown.length === 0,
              title: "导出当前显示的 " + String(shown.length) + " 行（含筛选结果）",
              onClick: () => exportChannelLines(props.channelKey, shown),
            },
            "导出",
          ),
          e(
            "button",
            {
              style: debugStyles.button,
              onClick: () => props.onTogglePause(),
            },
            paused ? "继续" : "暂停",
          ),
          e("button", { style: debugStyles.button, onClick: props.onClear }, "清空"),
        ),
        e(
          "div",
          { style: { display: "flex", alignItems: "center", gap: "6px", fontSize: "11px" } },
          e("input", {
            value: keyword,
            onChange: (event) => setKeyword(event.target.value),
            placeholder: "过滤关键字",
            style: { flex: "0 0 40%", fontSize: "11px", padding: "1px 6px" },
          }),
          props.channelKey === "rtt"
            ? [0, 1, 2, 3, 4].map((value) =>
                e(
                  "button",
                  {
                    key: "lv" + String(value),
                    style: Object.assign({}, debugStyles.button, level === value ? { fontWeight: 600, opacity: 1 } : { opacity: 0.55 }),
                    onClick: () => setLevel(value),
                  },
                  value === 0 ? "全部" : RTT_LEVEL_LABEL[value],
                ),
              )
            : null,
        ),
        history.length === 0 || props.onSend === undefined
          ? null
          : e(
              "div",
              { style: { display: "flex", flexWrap: "wrap", gap: "4px", alignItems: "center" } },
              e("span", { style: { fontSize: "11px", opacity: 0.5 } }, "最近发送"),
              history.map((item, index) =>
                e(
                  "button",
                  {
                    key: String(item.at) + ":" + String(index),
                    type: "button",
                    title: "重发：" + item.text + "（" + clockText(item.at) + "）",
                    onClick: () => void resend(item.text),
                    style: Object.assign({}, debugStyles.button, { fontSize: "11px", maxWidth: "46%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }),
                  },
                  item.text === "" ? "（空行）" : item.text,
                ),
              ),
            ),
        props.onSend === undefined
          ? null
          : e(
              "div",
              { style: { display: "flex", alignItems: "center", gap: "6px" } },
              e("input", {
                value: draft,
                onChange: (event) => setDraft(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === "Enter") void send();
                },
                placeholder: "输入一行，回车发送（空串表示只发换行）",
                style: { flex: "1 1 auto", fontSize: "12px", padding: "2px 6px" },
              }),
              e("button", { style: debugStyles.button, onClick: () => void send() }, "发送"),
              sendMsg === "" ? null : e("span", { style: { opacity: 0.6, fontSize: "11px" } }, sendMsg),
            ),
        shown.length === 0
          ? e("div", { style: { opacity: 0.5 } }, "暂无输出。")
          : e("pre", { style: Object.assign({}, debugStyles.pre, { padding: 0, maxHeight: "220px", overflow: "auto" }) }, shown.join("\n")),
      );
    }

    /**
     * 常驻通道状态：串口与 RTT 的服务端 tap 是否在跑。
     * 开关本身不落 localStorage——它对应真实的轮询任务，重启 DSH 就该回到关闭。
     */
    function useChannelTaps(intervalMs) {
      const [channels, setChannels] = useState([]);
      const [error, setError] = useState("");
      const [tick, setTick] = useState(0);
      useEffect(() => {
        let closed = false;
        const load = async () => {
          const result = await callApi("GET", "channels");
          if (closed) return;
          if (result.ok) {
            setChannels(Array.isArray(result.value?.channels) ? result.value.channels : []);
            setError("");
          } else {
            setError(result.error);
          }
        };
        load();
        const timer = setInterval(load, intervalMs);
        return () => {
          closed = true;
          clearInterval(timer);
        };
      }, [intervalMs, tick]);
      const toggle = async (name, on) => {
        const result = await callApi("POST", on ? "channels/start" : "channels/stop", { [name]: true });
        if (!result.ok) setError(result.error);
        else if (Array.isArray(result.value?.channels)) setChannels(result.value.channels);
        setTick((value) => value + 1);
      };
      return { channels, error, toggle };
    }

    /** 监视自动采样：状态与开关。采样结果由同一个事件流带回，面板不另拉数据。 */
    function useWatchRecording(intervalMs) {
      const [status, setStatus] = useState(null);
      const [error, setError] = useState("");
      const [tick, setTick] = useState(0);
      useEffect(() => {
        let closed = false;
        const load = async () => {
          const result = await callApi("GET", "watch-recording");
          if (closed) return;
          if (result.ok) {
            setStatus(result.value?.watchRecording ?? null);
            setError("");
          } else {
            setError(result.error);
          }
        };
        load();
        const timer = setInterval(load, intervalMs);
        return () => {
          closed = true;
          clearInterval(timer);
        };
      }, [intervalMs, tick]);
      const send = async (action) => {
        const result = await callApi("POST", "watch-recording/" + action, {});
        if (!result.ok) setError(result.error);
        else setStatus(result.value?.watchRecording ?? null);
        setTick((value) => value + 1);
      };
      return { status, error, start: () => send("start"), stop: () => send("stop") };
    }

    /** 面板里发一行串口：走与 stm32_serial 相同的那条桥命令。 */
    async function sendSerialLine(text, extra) {
      const body = Object.assign({ text }, extra === undefined ? {} : extra);
      const result = await callApi("POST", "serial/send", body);
      if (!result.ok) return result.error;
      const serial = result.value?.serial ?? {};
      return serial.ok === true ? "已发送 " + String(serial.bytes) + " B（" + String(serial.ackMs) + " ms）" : String(serial.message ?? "发送失败");
    }

    /** 从事件流里算「谁还在跑」：start 未配对 ok/fail 即视为在途，progress 更新阶段。 */
    function collectRunning(events) {
      const order = [];
      const map = new Map();
      for (const event of events) {
        const payload = event.payload ?? {};
        const callId = typeof payload.callId === "string" ? payload.callId : "";
        if (callId === "") continue;
        if (event.kind === "progress") {
          const item = map.get(callId);
          if (item !== undefined) item.phase = String(payload.phase ?? "");
          continue;
        }
        if (event.status === "start") {
          if (!map.has(callId)) {
            map.set(callId, { callId, name: String(event.kind), startedAt: event.time, phase: "" });
            order.push(callId);
          }
        } else if (event.status === "ok" || event.status === "fail") {
          map.delete(callId);
        }
      }
      return order.filter((callId) => map.has(callId)).map((callId) => map.get(callId));
    }

    /** 在途调用列表：显示已跑时长与阶段，可逐条请求中止。 */
    function RunningTools(props) {
      const [now, setNow] = useState(Date.now());
      const [message, setMessage] = useState("");
      const [busy, setBusy] = useState("");
      useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
      }, []);
      const running = collectRunning(props.events ?? []);
      const abortOne = async (callId) => {
        setBusy(callId);
        const result = await callApi("POST", "abort", { callId });
        setBusy("");
        if (result.ok) {
          const count = result.value?.abort?.count ?? 0;
          setMessage("已请求中止 " + callId + "（" + String(count) + " 条）");
        } else {
          setMessage(result.error);
        }
      };
      const elapsed = (startedAt) => {
        const start = Date.parse(String(startedAt));
        if (!Number.isFinite(start)) return "";
        const ms = Math.max(0, now - start);
        return (ms / 1000).toFixed(1) + " s";
      };
      return e(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: "4px" } },
        e("div", { style: { opacity: 0.7, fontWeight: 600 } }, "在途调用"),
        running.length === 0
          ? e("div", { style: { opacity: 0.5 } }, "当前没有在途的工具调用。")
          : running.map((item) =>
              e(
                "div",
                { key: item.callId, style: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" } },
                e("span", { style: { fontFamily: "monospace" } }, item.callId),
                e("span", null, item.name),
                e("span", { style: { opacity: 0.7 } }, elapsed(item.startedAt)),
                item.phase === "" ? null : e("span", { style: { opacity: 0.7 } }, item.phase),
                e(
                  "button",
                  { style: debugStyles.button, disabled: busy === item.callId, onClick: () => abortOne(item.callId) },
                  busy === item.callId ? "中止中…" : "中止",
                ),
              ),
            ),
        message === "" ? null : e("div", { style: { opacity: 0.7 } }, message),
      );
    }

    /** .ioc 变更页的数据：当前配置与基线的差异，轮询 + 手动刷新。 */
    function useIocDiff(projectDir, intervalMs) {
      const [value, setValue] = useState({ diff: null, error: "" });
      const [tick, setTick] = useState(0);
      useEffect(() => {
        let closed = false;
        const load = async () => {
          const path = projectDir === "" ? "ioc-diff" : "ioc-diff?projectDir=" + encodeURIComponent(projectDir);
          const result = await callApi("GET", path);
          if (closed) return;
          if (result.ok) setValue({ diff: result.value.diff, error: "" });
          else setValue({ diff: null, error: result.error });
        };
        load();
        const timer = setInterval(load, intervalMs);
        return () => {
          closed = true;
          clearInterval(timer);
        };
      }, [projectDir, intervalMs, tick]);
      return { diff: value.diff, error: value.error, reload: () => setTick((previous) => previous + 1) };
    }

    /** 变更页：把当前 .ioc 与基线逐键比较，并把当前配置记成新基线。 */
    function IocDiffPanel(props) {
      const projectDir = typeof props.projectDir === "string" ? props.projectDir : "";
      const state = useIocDiff(projectDir, 10000);
      const [message, setMessage] = useState("");
      const [saving, setSaving] = useState(false);
      const [restoring, setRestoring] = useState("");
      const [restoringAll, setRestoringAll] = useState(false);
      const restore = async (key) => {
        setRestoring(key);
        const result = await callApi("POST", "ioc-diff/restore", { projectDir: projectDir, key: key });
        setRestoring("");
        if (result.ok) {
          const report = result.value.restored;
          setMessage("已恢复 " + String(report.key) + "：" + String(report.before) + " → " + String(report.after) + "（已备份 " + String(report.backupPath) + "）");
          state.reload();
        } else {
          setMessage("恢复失败：" + result.error);
        }
      };
      const restoreAll = async () => {
        setRestoringAll(true);
        const result = await callApi("POST", "ioc-diff/restore-all", { projectDir: projectDir });
        setRestoringAll(false);
        if (result.ok) {
          const report = result.value.restoredAll;
          const count = Array.isArray(report.restored) ? report.restored.length : 0;
          setMessage(count === 0 ? "没有需要恢复的键。" : "已恢复 " + String(count) + " 个键（已备份 " + String(report.backupPath) + "）");
          state.reload();
        } else {
          setMessage("批量恢复失败：" + result.error);
        }
      };
      const save = async () => {
        setSaving(true);
        const result = await callApi("POST", "ioc-diff/save", { projectDir: projectDir });
        setSaving(false);
        if (result.ok) {
          setMessage("已记下基线：" + String(result.value.snapshot.savedAt) + "（" + String(result.value.snapshot.entries) + " 个键）");
          state.reload();
        } else {
          setMessage("记录基线失败：" + result.error);
        }
      };
      if (state.error !== "") return e("div", { style: debugStyles.empty }, state.error);
      const diff = state.diff;
      if (diff === null) return e("div", { style: debugStyles.empty }, "读取 .ioc 中…");
      const line = (key, text, canRestore) =>
        e(
          "div",
          { key: key, style: { display: "flex", gap: "6px", alignItems: "center" } },
          e(
            "span",
            { style: { flex: "1 1 auto", fontFamily: "ui-monospace, monospace", fontSize: "11px", opacity: 0.85, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, title: text },
            text,
          ),
          canRestore === true
            ? e(
              "button",
              { style: { fontSize: "10px", padding: "1px 6px" }, disabled: restoring !== "", onClick: () => restore(key) },
              restoring === key ? "恢复中…" : "恢复",
            )
            : null,
        );
      const section = (title, rows) =>
        e(
          "div",
          { key: title, style: { display: "flex", flexDirection: "column", gap: "1px", padding: "4px 0" } },
          e("div", { style: { fontSize: "12px", opacity: 0.7 } }, title + "（" + String(rows.length) + "）"),
          rows.length === 0 ? e("div", { style: { fontSize: "11px", opacity: 0.5 } }, "无") : rows,
        );
      return e(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: "2px", padding: "8px 10px" } },
        e(
          "div",
          { style: { display: "flex", gap: "8px", alignItems: "center", fontSize: "12px" } },
          e("span", { style: { opacity: 0.7 } }, diff.iocName),
          e("span", { style: debugStyles.spacer }),
          e(
            "button",
            {
              style: Object.assign({}, debugStyles.button, diff.counts.removed + diff.counts.changed === 0 ? { opacity: 0.5 } : {}),
              disabled: saving === true || restoringAll === true || diff.counts.removed + diff.counts.changed === 0,
              title: "把「删除」「改动」的键都写回基线值；整批只备份一次。新增的键不动。",
              onClick: restoreAll,
            },
            restoringAll === true ? "恢复中…" : "全部恢复",
          ),
          e("button", { style: debugStyles.button, disabled: saving === true, onClick: save }, saving === true ? "记录中…" : "记下当前配置"),
        ),
        diff.hasSnapshot === false
          ? e("div", { style: { fontSize: "12px", opacity: 0.75 } }, diff.notes.join("；"))
          : e("div", { style: { fontSize: "11px", opacity: 0.6 } }, "基线 " + diff.savedAt + " · 新增 " + String(diff.counts.added) + " · 删除 " + String(diff.counts.removed) + " · 改动 " + String(diff.counts.changed)),
        message === "" ? null : e("div", { style: { fontSize: "11px", opacity: 0.8 } }, message),
        section("新增", diff.added.map((entry) => line(entry.key, "+ " + entry.key + "=" + entry.value, false))),
        section("删除", diff.removed.map((entry) => line(entry.key, "- " + entry.key + "=" + entry.value, true))),
        section("改动", diff.changed.map((entry) => line(entry.key, "~ " + entry.key + "：" + entry.before + " → " + entry.after, true))),
      );
    }

    /** 最近一次某类工具的成功事件，用于概览里的「上次构建 / 上次烧录」。 */
    function lastEventOf(events, kind) {
      for (let index = events.length - 1; index >= 0; index -= 1) {
        const event = events[index];
        if (event.kind === kind && event.status === "ok") return event;
      }
      return null;
    }

    /** 概览：把型号、时钟、容量与会话状态压成一屏，先看这里再看细节页。 */
    /** 工具链探测摘要：概览页只读用它，60 秒一次；探测本身会跑版本命令，不能太勤。 */
    function useProbeSummary(intervalMs) {
      const [summary, setSummary] = useState(null);
      useEffect(() => {
        let closed = false;
        const load = async () => {
          const result = await callApi("GET", "probe");
          if (!closed && result.ok) setSummary(result.value.summary);
        };
        load();
        const timer = setInterval(load, intervalMs);
        return () => {
          closed = true;
          clearInterval(timer);
        };
      }, [intervalMs]);
      return summary;
    }

    /** 能力四项一行：编译 / 烧录 / 调试 / 生成，缺哪项一眼能看出。 */
    function capabilitiesText(capabilities) {
      if (capabilities === null || capabilities === undefined) return "—";
      const marks = [
        ["编译", capabilities.build === true],
        ["烧录", capabilities.flash === true],
        ["调试", capabilities.debug === true],
        ["生成", capabilities.generate === true],
      ];
      return marks.map((pair) => pair[0] + (pair[1] ? " ✓" : " ✗")).join(" ");
    }

    function OverviewPanel(props) {
      const projectDir = typeof props.projectDir === "string" ? props.projectDir : "";
      const pinout = usePinout(projectDir, 10000);
      const clocks = useClockTree(projectDir, 10000);
      const artifacts = useArtifacts(projectDir, 10000);
      const probe = useProbeSummary(60000);
      const evidence = useEvidence(true);
      const memory = collectMemoryUsage(props.events ?? []);
      const runningNow = collectRunning(props.events ?? []);
      const build = lastEventOf(props.events ?? [], "stm32_build");
      const flash = lastEventOf(props.events ?? [], "stm32_flash");
      const failed = (props.events ?? []).filter((event) => event.status === "fail").length;
      const chips = [];
      chips.push([
        "操作记录",
        "导出 Markdown",
        () => exportSummary(props.events ?? [], { projectDir: projectDir, counts: kindCounts(props.events ?? [], 8) }),
      ]);
      if (projectDir === "") {
        chips.push(["工程", "未绑定：先打开调试会话"]);
      } else {
        chips.push(["工程", projectDir]);
      }
      const mcu = pinout.pinout?.mcu;
      chips.push(["型号", mcu === undefined || mcu === null ? "—" : (mcu.cpn ?? "—") + (mcu.package ? " / " + mcu.package : "")]);
      const sysclk = (clocks.clocks?.nodes ?? []).find((node) => node.label === "SYSCLK");
      chips.push(["SYSCLK", sysclk === undefined ? "—" : mhzText(sysclk.hz)]);
      const chip = artifacts.artifacts?.chip ?? null;
      chips.push(["容量", chip === null ? "—" : "Flash " + bytesText(chip.flashBytes) + " / RAM " + bytesText(chip.ramBytes)]);
      const debug = props.debug ?? null;
      chips.push([
        "会话",
        debug === null
          ? "—"
          : debug.active === true
            ? "进行中 · " + (debug.sessionId ?? "") + " · 剩 " + Math.max(0, Math.round((debug.remainingMs ?? 0) / 1000)) + " s"
            : "空闲",
      ]);
      chips.push([
        "工具链",
        probe === null
          ? "—"
          : (probe.ok === true ? "就绪" : "缺 " + (probe.missingRequired ?? []).join("、")) +
            " · " + String((probe.tools ?? []).filter((tool) => tool.found === true).length) + "/" + String((probe.tools ?? []).length) +
            " 项 · " + capabilitiesText(probe.capabilities),
      ]);
      const evidenceUsage = evidence.usage ?? null;
      chips.push([
        "证据",
        evidenceUsage === null
          ? "—"
          : String(evidenceUsage.count) + " 个 · " + bytesText(evidenceUsage.bytes),
      ]);
      const lastEvent = (props.events ?? [])[(props.events ?? []).length - 1] ?? null;
      chips.push(["最近事件", lastEvent === null ? "—" : clockText(lastEvent.time) + " · #" + String(lastEvent.seq)]);
      /* 告警摘要（S69）：在途与失败合成一行，先说「现在有没有事要处理」。 */
      const warnParts = [];
      if (runningNow.length > 0) warnParts.push("在途 " + String(runningNow.length) + " 个 · " + runningNow.slice(0, 2).map((item) => item.name).join("、") + (runningNow.length > 2 ? " 等" : ""));
      if (failed > 0) warnParts.push("失败 " + String(failed) + " 条");
      const warnText = warnParts.length === 0 ? "无：没有在途调用，也没有失败事件" : warnParts.join(" · ");
      const warnClick =
        failed > 0 && typeof props.onShowFailures === "function"
          ? props.onShowFailures
          : runningNow.length > 0 && typeof props.onShowChannels === "function"
            ? props.onShowChannels
            : undefined;
      if (warnClick === undefined) chips.unshift(["告警", warnText]);
      else chips.unshift(["告警", warnText + (failed > 0 ? "（点这里只看失败）" : "（点这里看实时通道）"), warnClick]);
      chips.push(["上次构建", build === null ? "—" : clockText(build.time)]);
      chips.push(["上次烧录", flash === null ? "—" : clockText(flash.time)]);
      return e(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: "2px", padding: "8px 10px" } },
        chips.map((pair) =>
          (typeof pair[2] === "function" || (pair[0] === "失败事件" && failed > 0 && typeof props.onShowFailures === "function"))
            ? e(
                "button",
                {
                  key: pair[0],
                  type: "button",
                  title: pair[0] === "告警" ? "跳到实时通道处理告警" : pair[0] === "在途" ? "跳到实时通道看正在跑的调用" : "跳到实时通道，只看失败事件",
                  onClick: () => (typeof pair[2] === "function" ? pair[2]() : props.onShowFailures()),
                  style: {
                    display: "flex",
                    gap: "8px",
                    fontSize: "12px",
                    padding: "1px 0",
                    background: "transparent",
                    border: "none",
                    color: "inherit",
                    textAlign: "left",
                    cursor: "pointer",
                  },
                },
                e("span", { style: { flex: "0 0 68px", opacity: 0.65 } }, pair[0]),
                e(
                  "span",
                  { style: { flex: "1 1 auto", textDecoration: "underline" } },
                  pair[0] === "告警" || pair[0] === "在途" ? pair[1] : pair[1] + "（点这里只看失败）",
                ),
              )
            : e(
                "div",
                { key: pair[0], style: { display: "flex", gap: "8px", fontSize: "12px", padding: "1px 0" } },
                e("span", { style: { flex: "0 0 68px", opacity: 0.65 } }, pair[0]),
                e("span", { style: { flex: "1 1 auto", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }, title: pair[1] }, pair[1]),
              ),
        ),
        memory === null
          ? null
          : e("div", { key: "memory", style: { paddingTop: "4px" } }, memory.usage.map((region) => e(MemoryBar, { key: String(region.region), region: region }))),
      );
    }

    function useSerialState(intervalMs) {
      const [state, setState] = useState({ serial: null, error: "" });
      const [tick, setTick] = useState(0);
      useEffect(() => {
        let alive = true;
        const load = async () => {
          const result = await callApi("GET", "serial");
          if (!alive) return;
          if (!result.ok) setState({ serial: null, error: result.error });
          else setState({ serial: result.value?.serial ?? null, error: "" });
        };
        load();
        const timer = setInterval(load, intervalMs);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, [intervalMs, tick]);
      return { serial: state.serial, error: state.error, reload: () => setTick((n) => n + 1) };
    }

    /** 探针信息：30 秒一次（USB 枚举走 pnputil，别跟会话状态同频）。 */
    function useProbeInfo(intervalMs) {
      const [info, setInfo] = useState(null);
      const [error, setError] = useState("");
      const [tick, setTick] = useState(0);
      useEffect(() => {
        let alive = true;
        const load = async () => {
          const result = await callApi("GET", "probe-info");
          if (!alive) return;
          if (!result.ok) {
            setInfo(null);
            setError(result.error);
            return;
          }
          setInfo(result.value?.probeInfo ?? null);
          setError("");
        };
        load();
        const timer = setInterval(load, intervalMs);
        return () => {
          alive = false;
          clearInterval(timer);
        };
      }, [intervalMs, tick]);
      return { info: info, error: error, reload: () => setTick((n) => n + 1) };
    }

    /** 探针卡片：默认只给「名称 + 序列号 + 位置」，VID/PID 与 interface 收进「详情」。 */
    function ProbeCard(props) {
      const state = useProbeInfo(30_000);
      const [showDetail, setShowDetail] = useState(false);
      const info = state.info;
      const line = (label, value) =>
        e(
          "div",
          { key: "probe-" + label, style: { display: "flex", gap: "8px", fontSize: "12px", padding: "1px 0" } },
          e("span", { style: { flex: "0 0 64px", opacity: 0.65 } }, label),
          e("span", { style: { flex: "1 1 auto", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: "ui-monospace" }, title: String(value) }, String(value)),
        );
      const body =
        state.error !== ""
          ? e("div", { style: { fontSize: "12px", opacity: 0.75 } }, "读取探针信息失败：" + state.error)
          : info === null
            ? e("div", { style: { fontSize: "12px", opacity: 0.6 } }, "读取探针信息…")
            : info.present === false
              ? e(
                  "div",
                  { style: { fontSize: "12px", opacity: 0.75 } },
                  "没看到 SWD 探针（ST-LINK / J-Link / CMSIS-DAP / DAPLink）。" + (info.others.length > 0 ? "其它 USB 设备：" + info.others.slice(0, 3).join("、") : ""),
                )
              : (() => {
                  // 面板是给人看的：默认只留「是什么、哪一只、插在哪」，VID/PID 与 interface 折叠。
                  const raw = String(info.probe.label);
                  const cut = raw.indexOf("（");
                  const name = cut < 0 ? raw : raw.slice(0, cut);
                  const detail = cut < 0 ? "" : raw.slice(cut + 1).replace(/）$/u, "");
                  const serial = String(info.probe.serial);
                  return e(
                    "div",
                    { style: { display: "flex", flexDirection: "column", gap: "2px" } },
                    e("div", { style: { fontSize: "12.5px" } }, serial === "" ? name : name + " · " + serial),
                    info.probe.location === "" ? null : line("位置", info.probe.location),
                    e(
                      "button",
                      { type: "button", onClick: () => setShowDetail((value) => value === false), style: Object.assign({}, debugStyles.button, { alignSelf: "flex-start", marginTop: "2px" }) },
                      showDetail === false ? "详情" : "收起详情",
                    ),
                    showDetail === false
                      ? null
                      : e(
                          "div",
                          { style: { fontSize: "11.5px", opacity: 0.7, lineHeight: "1.6" } },
                          [detail, "接口 " + info.interfaceCfg].filter((item) => item !== "").join(" · "),
                        ),
                  );
                })();
      return e(
        "div",
        { style: { padding: "8px 10px", border: "1px solid var(--d32-line)", borderRadius: "var(--d32-r)", background: "var(--d32-panel)", display: "flex", flexDirection: "column", gap: "6px" } },
        e(
          "div",
          { style: { display: "flex", alignItems: "center", gap: "8px", fontSize: "12px", fontWeight: 600 } },
          e("span", null, "探针"),
          e("span", { style: { flex: "1 1 auto" } }),
          e("button", { type: "button", onClick: state.reload, style: debugStyles.button }, "刷新"),
        ),
        body,
      );
    }

    /* 状态页只回答「现在能不能干活」（S290）：工程是什么、芯片多少、上次构建烧录成不成，
       串口/RTT/监视只给只读结论，配置统一放通道页。 */
    function ProjectStatusCard(props) {
      const projectDir = typeof props.projectDir === "string" ? props.projectDir : "";
      const pinout = usePinout(projectDir, 15000);
      const clocks = useClockTree(projectDir, 15000);
      const artifacts = useArtifacts(projectDir, 15000);
      const mcu = pinout.pinout?.mcu;
      const sysclk = (clocks.clocks?.nodes ?? []).find((node) => node.label === "SYSCLK");
      const chip = artifacts.artifacts?.chip ?? null;
      const build = lastEventOf(props.events ?? [], "stm32_build");
      const flash = lastEventOf(props.events ?? [], "stm32_flash");
      const failed = (props.events ?? []).filter((event) => event.status === "fail").length;
      const row = (label, value, tone) =>
        e(
          "div",
          { key: "st-" + label, style: { display: "flex", gap: "8px", fontSize: "12px", padding: "1px 0" } },
          e("span", { style: { flex: "0 0 62px", opacity: 0.65 } }, label),
          e(
            "span",
            {
              style: { flex: "1 1 auto", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", fontFamily: "ui-monospace", color: tone },
              title: String(value),
            },
            String(value),
          ),
        );
      return e(
        "div",
        { style: { padding: "8px 10px", border: "1px solid var(--d32-line)", borderRadius: "var(--d32-r)", background: "var(--d32-panel)", display: "flex", flexDirection: "column", gap: "2px" } },
        e("div", { style: { fontSize: "12px", fontWeight: 600, marginBottom: "2px" } }, "工程"),
        row("路径", projectDir === "" ? "未绑定：先打开调试会话" : projectDir),
        row("型号", mcu === undefined || mcu === null ? "—" : (mcu.cpn ?? "—") + (mcu.package ? " / " + mcu.package : "")),
        row("SYSCLK", sysclk === undefined ? "—" : mhzText(sysclk.hz)),
        row("容量", chip === null ? "—" : "Flash " + bytesText(chip.flashBytes) + " / RAM " + bytesText(chip.ramBytes)),
        row("上次构建", build === null ? "—" : clockText(build.time) + " · " + (build.status === "ok" ? "通过" : "失败")),
        row("上次烧录", flash === null ? "—" : clockText(flash.time) + " · " + (flash.status === "ok" ? "成功" : "失败")),
        row("失败事件", String(failed) + " 条", failed > 0 ? "var(--d32-err)" : undefined),
      );
    }

    function ChannelStatusCard(props) {
      const serial = props.serial ?? null;
      const taps = props.taps ?? [];
      const tapOf = (key) => taps.find((item) => item.name === key);
      const row = (label, value, tone) =>
        e(
          "div",
          { key: "ch-" + label, style: { display: "flex", gap: "8px", fontSize: "12px", padding: "1px 0" } },
          e("span", { style: { flex: "0 0 62px", opacity: 0.65 } }, label),
          e("span", { style: { flex: "1 1 auto", fontFamily: "ui-monospace", color: tone } }, String(value)),
        );
      const serialText = serial === null || serial.open !== true
        ? "未打开"
        : String(serial.port) + " · " + String(serial.baudRate) + " 8N1";
      const rtt = tapOf("rtt");
      const watch = tapOf("watch");
      return e(
        "div",
        { style: { padding: "8px 10px", border: "1px solid var(--d32-line)", borderRadius: "var(--d32-r)", background: "var(--d32-panel)", display: "flex", flexDirection: "column", gap: "2px" } },
        e("div", { style: { fontSize: "12px", fontWeight: 600, marginBottom: "2px" } }, "通道"),
        row("串口", serialText),
        row("RTT", rtt === undefined || rtt.active !== true ? "常驻关" : "常驻开 · " + String(rtt.lines) + " 行"),
        row("监视", watch === undefined || watch.active !== true ? "空闲" : "常驻开 · " + String(watch.lines) + " 行"),
      );
    }

    function SerialCard(props) {
      const [port, setPort] = useState("");
      const [baudRate, setBaudRate] = useState("115200");
      const [ports, setPorts] = useState([]);
      const [note, setNote] = useState("");
      const serial = props.serial ?? null;
      const open = serial !== null && serial.open === true;
      // 串口开着时把当前参数回填到输入框，省得改完参数还得手抄一遍端口号。
      // 只在输入框为空时回填：不覆盖用户已经敲了一半的内容。
      useEffect(() => {
        if (serial === null || serial.open !== true) return;
        setPort((current) => (current.trim() === "" ? String(serial.port ?? "") : current));
        setBaudRate((current) => (current.trim() === "" || current === "115200" ? String(serial.baudRate ?? current) : current));
      }, [open === true ? serial.port + ":" + String(serial.baudRate) : ""]);
      const statusText = open
        ? serial.port + " · " + String(serial.baudRate) + " 8N1 · 桥 " + String(serial.bridgePid) + (serial.bridgeAlive ? "（活）" : "（已退）")
        : "未打开";
      const refreshPorts = async () => {
        const result = await callApi("GET", "serial/ports");
        if (!result.ok) {
          setNote(result.error);
          return;
        }
        setPorts(result.value?.serialPorts?.ports ?? []);
        setNote("可用端口 " + String((result.value?.serialPorts?.ports ?? []).length) + " 个");
      };
      const doOpen = async () => {
        const baud = Number(baudRate);
        const body = {};
        if (port.trim() !== "") body.port = port.trim();
        if (Number.isFinite(baud) && baud > 0) body.baudRate = baud;
        const result = await callApi("POST", "serial/open", body);
        setNote(result.ok ? String(result.value?.serial?.message ?? "") : result.error);
        if (result.ok) props.onChanged();
      };
      const doClose = async () => {
        const result = await callApi("POST", "serial/close", {});
        setNote(result.ok ? String(result.value?.serial?.message ?? "") : result.error);
        if (result.ok) props.onChanged();
      };
      return e(
        "div",
        {
          style: {
            display: "flex",
            flexDirection: "column",
            gap: "2px",
            padding: "6px 10px",
            border: "1px solid color-mix(in srgb, currentColor 14%, transparent)",
            borderRadius: "var(--d32-r)",
          },
        },
        e(
          "div",
          { style: { display: "flex", alignItems: "baseline", gap: "8px", flexWrap: "wrap" } },
          e("span", { style: { fontWeight: 600 } }, "串口"),
          e("span", { style: { opacity: 0.75 } }, statusText),
          e("span", { style: { flex: 1 } }),
          e("button", { type: "button", style: debugStyles.button, onClick: doOpen }, "打开"),
          e("button", { type: "button", style: debugStyles.button, onClick: doClose, disabled: !open }, "关闭"),
        ),
        e(
          "div",
          { style: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "nowrap", marginTop: "2px" } },
          e(
            "select",
            {
              value: port,
              title: ports.length > 0 ? portTitleOf(ports) : "点「刷新端口」列出本机串口",
              onMouseDown: refreshPorts,
              onChange: (event) => setPort(event.target.value),
              style: Object.assign({}, debugStyles.input, { flex: "1 1 auto", minWidth: "0" }),
            },
            ports.length === 0 ? e("option", { value: port }, port === "" ? "未发现串口" : port) : null,
            ports.map((item) => e("option", { key: portLabelOf(item), value: portLabelOf(item), title: portDetailOf(item) }, portLabelOf(item))),
          ),
          e("input", {
            value: baudRate,
            placeholder: "115200",
            onChange: (event) => setBaudRate(event.target.value),
            style: Object.assign({}, debugStyles.input, { flex: "0 0 96px", width: "96px", minWidth: "0" }),
          }),
          e("button", { type: "button", style: Object.assign({}, debugStyles.button, { flex: "0 0 auto", width: "auto" }), onClick: refreshPorts, title: "列出可用串口" }, "刷新端口"),
          open
            ? e(
              "button",
              {
                type: "button",
                style: Object.assign({}, debugStyles.button, { fontSize: "10px", padding: "1px 6px" }),
                title: "把当前会话的端口与波特率填回输入框",
                onClick: () => {
                  setPort(String(serial.port ?? ""));
                  setBaudRate(String(serial.baudRate ?? "115200"));
                  setNote("已回填当前参数");
                },
              },
              "回填",
            )
            : null,
        ),
        props.error ? e("div", { style: { color: "var(--d32-err)", marginTop: "4px" } }, String(props.error)) : null,
        (() => {
          const hit = ports.find((item) => portLabelOf(item) === port.trim().toUpperCase());
          const detail = hit === undefined ? "" : portDetailOf(hit);
          return detail === "" ? null : e("div", { className: "d32-wave-hint" }, detail);
        })(),
        note === "" ? null : e("div", { style: { opacity: 0.75, marginTop: "4px" } }, note),
      );
    }

    /* ------------------------------ 通道工作台（S292） ------------------------------ */

    /* 协议、常用波特率与通道配色先在前端写死：等 serialCapabilities() 就绪后再换成接口数据。 */
    /* 串口下拉：名字给 <option>，设备描述给 title 与下方说明行（Windows 的 PnP Name 带 " (COM5)" 尾巴，显示前剥掉）。 */
    const portLabelOf = (item) => String(item && item.port ? item.port : "");
    const portDetailOf = (item) => {
      const description = typeof (item && item.description) === "string" ? item.description.replace(/\s*\(COM\d+\)\s*$/u, "").trim() : "";
      const identity = [item && item.vid, item && item.pid].filter((part) => typeof part === "string" && part !== "").join(":");
      return [description, identity].filter((part) => part !== "").join(" · ");
    };
    const portTitleOf = (ports) =>
      ports
        .map((item) => portLabelOf(item) + (portDetailOf(item) === "" ? "" : " — " + portDetailOf(item)))
        .join("\n");

    const WAVE_PROTOCOLS = [
      {
        key: "text",
        label: "文本 CSV",
        shortHint: "每行一组数值，行首可带 *名字: 前缀",
        example: "1.25,0.50,-0.30",
        detail: "每行一组数值，逗号或空白分隔；行首可带 *名字: 前缀。每行结束（\\n）才算一帧，所以一定要有换行。非数字的行（例如日志 T loops=…）会被整行丢弃。",
        extraExample: "*ADC:1.25,0.50,-0.30",
        note: "必须每帧以换行结尾才算一帧；很多人以为发出去就行，其实是没换行。",
      },
      {
        key: "binary",
        label: "二进制浮点",
        shortHint: "小端 float32 + 帧尾 00 00 80 7F",
        example: "3 通道：12 字节数据 + 4 字节帧尾",
        detail: "连续的 float32（每通道 4 字节，按通道顺序排）为一帧，帧尾固定 00 00 80 7F（float 的 0x7F800000）。解析器会先按尾部锁定通道数，通道数不符的帧直接丢弃，不会把后半截拼到下一帧。",
        extraExample: "1F 85 3F 00 00 00 00 3F ... 00 00 80 7F",
        note: "上电瞬间可能收到半帧，会被丢弃，属正常。",
      },
      {
        key: "frame",
        label: "自定义帧",
        shortHint: "5A 5A + 通道数 + 长度 + 类型 + CRC16",
        example: "5A 5A 03 0C 00 01 | 12 字节数据 | CRC16",
        detail: "帧头 5A 5A，随后是通道数（u8）、负载长度（u16 小端）、类型（u8，01 表示 float32）、负载、CRC16（u16 小端）。CRC16 用 CCITT-FALSE（初值 0xFFFF，多项式 0x1021），校验范围从 5A 5A 到负载末尾。校验失败时跳帧并计丢弃。",
        extraExample: "5A 5A 03 0C 00 01 1F 85 3F … 8A 2C",
        note: "通道数、长度或 CRC16 任一不符，整帧丢弃。",
      },
      {
        key: "raw",
        label: "原始字节",
        shortHint: "不解析数值，只看字节",
        example: "无固定格式",
        detail: "不解码数值，只把收到的字节留在下边栏，适合看 HEX、验证协议的裸字节，或者固件还没定好格式时先确认「线通了」。波形区不会有曲线。",
        extraExample: "48 65 6C 6C 6F",
        note: "只显示字节，不产生曲线。",
      },
    ];
    const protocolOf = (key) => WAVE_PROTOCOLS.find((item) => item.key === key) ?? WAVE_PROTOCOLS[0];

    /** 悬停提示：格式说明 + 例子 + 注意事项，换行分隔，放进 select/option 的 title。 */
    function protocolTip(item) {
      const lines = [item.label + (item.shortHint !== undefined ? "（" + item.shortHint + "）" : ""), "", item.detail, "", "例：" + item.example];
      if (item.extraExample !== undefined) lines.push("或：" + item.extraExample);
      if (item.note !== undefined) lines.push("", "注意：" + item.note);
      return lines.join("\n");
    }
    const WAVE_BAUDS = [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600];
    const WAVE_COLORS = ["#4fc3f7", "#ffb74d", "#81c784", "#e57373", "#ba68c8", "#4dd0e1", "#f06292", "#aed581"];
    const WAVE_GEAR_TABS = [
      { key: "kind", label: "图形" },
      { key: "y", label: "Y 轴" },
      { key: "x", label: "X 轴" },
      { key: "look", label: "外观" },
    ];
    const WAVE_DEFAULTS = {
      /* 数据源：serial 走串口，rtt 走调试探针读内存（S311）。 */
      source: "serial",
      bleAddress: "",
      wifiHost: "192.168.4.1",
      wifiPort: 8080,
      wifiKind: "tcp",
      rttAddress: "0x20000000",
      protocol: "text",
      port: "",
      baudRate: "115200",
      dataBits: "8",
      parity: "none",
      stopBits: "1",
      flow: "none",
      dtr: false,
      rts: false,
      dt: 50,
      capacity: 50000,
      autoPoints: "off",
      windowMs: 0,
      encoding: "utf8",
      newline: "crlf",
    };

    /** 下拉控件：options 支持 [{ value, label }] 或裸值；extra 用来追加 className 与 title。 */
    function waveSelect(value, options, onChange, extra) {
      return e(
        "select",
        Object.assign({ value: value, onChange: (event) => onChange(event.target.value), className: "d32-wave-select" }, extra ?? {}),
        options.map((option) => {
          const item = option !== null && typeof option === "object" ? option : { value: option, label: String(option) };
          return e("option", { key: String(item.value), value: String(item.value) }, String(item.label));
        }),
      );
    }

    /** 通道数值：固定小数位，非有限数显示为 —。 */
    function waveNumber(value, decimals) {
      const number = Number(value);
      if (!Number.isFinite(number)) return "—";
      const digits = Math.max(0, Math.min(6, Math.round(Number(decimals) || 0)));
      return number.toFixed(digits);
    }

    /**
     * 通道数据流（S292）：按 SSE 契约读 wave/stream，帧结构 [t, v0, v1, ...]。
     * t 由服务端给，前端只负责按容量裁剪与暂停；暂停时继续读流但不追加。
     */
    /* 数据守卫（S326）：脏帧不许进画布——通道数不符、含非有限值、时间倒流，一律丢掉并计数。
       以前这类帧会被直接画出来，表现为「跨轴的乱线」，看不出是哪来的。 */
    function sanitizeWaveRows(rows, channels, lastT) {
      const kept = [];
      let bad = 0;
      let backwards = 0;
      let previous = lastT;
      const channelsKnown = Number(channels) > 0;
      const expect = channelsKnown ? Math.round(Number(channels)) + 1 : 0;
      for (const row of rows) {
        if (!Array.isArray(row) || row.length < 2) { bad += 1; continue; }
        if (expect > 0 && row.length !== expect) { bad += 1; continue; }
        const t = Number(row[0]);
        if (!Number.isFinite(t)) { bad += 1; continue; }
        let ok = true;
        for (let index = 1; index < row.length; index += 1) {
          const value = Number(row[index]);
          /* 量级闸门（S348）：协议对不上时，文本字节会被解成 1e-30 / 1e30 这种浮点。
             这类行画出来没有意义，还会把每批的处理量撑大，直接按脏帧丢。 */
          if (!Number.isFinite(value) || Math.abs(value) > 1e6) { ok = false; break; }
        }
        if (!ok) { bad += 1; continue; }
        if (previous !== null && t <= previous) { backwards += 1; continue; }
        previous = t;
        kept.push(row);
      }
      return { kept, bad, backwards, lastT: previous };
    }
    
    function useWaveStream(options) {
      /* 帧数据不进 React state：每批只改这个 ref，React 只管计数（S319）。 */
      const dataRef = React.useRef({ list: [], version: 0 });
      const active = options.active === true;
      const source = options.source === "rtt" ? "rtt" : "serial";
      const protocol = options.protocol;
      const dt = options.dt;
      const [count, setCount] = useState(0);
      const [lastRow, setLastRow] = useState(null);
      const [channelCount, setChannelCount] = useState(0);
      const [status, setStatus] = useState("idle");
      const [error, setError] = useState("");
      const [paused, setPaused] = useState(false);
      const [rate, setRate] = useState(0);
      /* 文本行也从这条流里来：曲线能到、控制台不到，说明另外那路轮询不可靠（S325）。 */
      const [streamLines, setStreamLines] = useState([]);
      /* 诊断（S344）：把「服务端用的哪个协议、断过几次、最后一条事件多久前」显示出来，
         避免「到底断没断」只能靠猜。 */
      const [diag, setDiag] = useState({ serverProtocol: "", down: 0, lastAt: 0 });
      const [pumpError, setPumpError] = useState("");
      const [pumpState, setPumpState] = useState({ pumping: true, offset: 0 });
      const pendingLinesRef = React.useRef([]);
      /* 帧队列（S349）：收包只入队，绘制在 rAF 里一次取走；行队列走独立定时器。
         两条队列各自丢自己的样本，任何一侧超预算都不会阻塞另一侧。 */
      const frameQueueRef = React.useRef([]);
      const drainRef = React.useRef(0);
      /* 行单独走一个 300 ms 定时器（S347）：原始字节/暂停时没有帧，rAF 那条路不会跑，
         控制台就会停在上一屏——这正是「切到原始字节，下侧栏不刷新」的直接原因。 */
      useEffect(() => {
        const flushLines = () => {
          const fresh = pendingLinesRef.current;
          if (fresh.length === 0) return;
          pendingLinesRef.current = [];
          setStreamLines((previous) => waveMergeLines(previous, fresh, 400));
        };
        const timer = window.setInterval(flushLines, 300);
        return () => {
          window.clearInterval(timer);
          flushLines();
        };
      }, []);
      const channelsRef = React.useRef(0);
      const lastTimeRef = React.useRef(null);
      const guardRef = React.useRef({ bad: 0, backwards: 0 });
      const [dropped, setDropped] = useState(0);
      const pausedRef = React.useRef(false);
      pausedRef.current = paused;
      const capacityRef = React.useRef(options.capacity);
      capacityRef.current = options.capacity;
      const rateRef = React.useRef({ at: 0, frames: 0 });
      /* 渲染节流：同一帧内的多批数据合并成一次 setState（S316）。 */
      const pendingRef = React.useRef([]);
      const flushRef = React.useRef(0);
      useEffect(() => {
        rateRef.current = { at: Date.now(), frames: 0 };
        setRate(0);
      }, [paused]);
      useEffect(() => {
        if (!active) {
          setStatus("idle");
          return undefined;
        }
        /* 原始字节也要连（S347）：控制台的行就是从这个流里来的；只是不画帧。 */
        let alive = true;
        const controller = new AbortController();
        setStatus("connecting");
        setError("");
        /* 不清空：切走期间服务端一直在采，回来时按末尾时间补齐缺口。 */
        const resumeAt = dataRef.current.list.length > 0 ? Number(dataRef.current.list[dataRef.current.list.length - 1][0]) : 0;
        setCount(dataRef.current.list.length);
        setLastRow(dataRef.current.list.length === 0 ? null : dataRef.current.list[dataRef.current.list.length - 1]);
        pendingRef.current = [];
        rateRef.current = { at: Date.now(), frames: 0 };
        setRate(0);
        const accept = (payload) => {
          if (payload === null || typeof payload !== "object") return;
          if (payload.type === "meta") {
            setPumpError(typeof payload.pumpError === "string" ? payload.pumpError : "");
            setPumpState({ pumping: payload.pumping === true, offset: Number(payload.offset) || 0 });
            channelsRef.current = Number(payload.channels) || 0;
            setDiag((previous) => ({ serverProtocol: typeof payload.protocol === "string" ? payload.protocol : previous.serverProtocol, down: previous.down, lastAt: Date.now() }));
            lastTimeRef.current = null;
            guardRef.current = { bad: 0, backwards: 0 };
            setDropped(0);
            setChannelCount(channelsRef.current);
            return;
          }
          if (payload.type === "backfill") {
            const rows = Array.isArray(payload.frames) ? payload.frames : [];
            const clean = rows
              .map((values) => (Array.isArray(values) ? values.map((item) => Number(item)) : []))
              .filter((row) => row.length >= 2 && Number.isFinite(row[0]));
            if (clean.length === 0) return;
            const backfillProto = typeof payload.protocol === "string" ? payload.protocol : "text";
            for (const row of clean) row.proto = backfillProto;
            const previous = dataRef.current.list;
            const merged = previous.length === 0 ? clean : previous.concat(clean);
            const limit = Math.max(100, Math.round(Number(capacityRef.current) || 50000));
            dataRef.current = { list: merged.length > limit ? merged.slice(merged.length - limit) : merged, version: dataRef.current.version + 1 };
            setCount(dataRef.current.list.length);
            setChannelCount(Number(payload.channels) || channelsRef.current);
            return;
          }
          if (payload.type !== "batch") return;
          setDiag((previous) => ({ serverProtocol: typeof payload.protocol === "string" ? payload.protocol : previous.serverProtocol, down: previous.down, lastAt: Date.now() }));
          if (Array.isArray(payload.lines)) pendingLinesRef.current = pendingLinesRef.current.concat(payload.lines.map((item) => String(item)));
          if (Array.isArray(payload.frames) !== true) return;
          if (pausedRef.current) return;
          const protoList = Array.isArray(payload.protocols) ? payload.protocols : [];
          const tagged = payload.frames.map((values, index) => {
            const row = Array.isArray(values) ? values.map((item) => Number(item)) : [];
            row.proto = typeof protoList[index] === "string" ? protoList[index] : "text";
            return row;
          });
          const checked = sanitizeWaveRows(tagged, channelsRef.current, lastTimeRef.current);
          /* 单批上限（S348）：一批几千行会把控制台的行定时器一起拖慢，剩下的直接丢并计数。 */
          const incoming = checked.kept.length > 4000 ? checked.kept.slice(checked.kept.length - 4000) : checked.kept;
          lastTimeRef.current = checked.lastT;
          if (checked.bad > 0 || checked.backwards > 0) {
            guardRef.current = {
              bad: guardRef.current.bad + checked.bad,
              backwards: guardRef.current.backwards + checked.backwards,
            };
            setDropped(guardRef.current.bad + guardRef.current.backwards);
          }
          if (incoming.length === 0 && pendingLinesRef.current.length === 0) return;
          if (incoming.length === 0) return;
          const now = Date.now();
          rateRef.current.frames += incoming.length;
          const elapsed = now - rateRef.current.at;
          if (elapsed >= 800) {
            setRate(Math.round((rateRef.current.frames * 1000) / Math.max(1, elapsed) * 10) / 10);
            setDropped(guardRef.current.bad + guardRef.current.backwards);
            rateRef.current = { at: now, frames: 0 };
          }
          /* 入队，不在这里合并：收包路径只做「过滤 + 入队」，越重的事越往后放。 */
          const queue = frameQueueRef.current.concat(incoming);
          frameQueueRef.current = queue.length > 20000 ? queue.slice(queue.length - 20000) : queue;
          if (drainRef.current === 0) {
            const drain = () => {
              drainRef.current = 0;
              const batch = frameQueueRef.current;
              frameQueueRef.current = [];
              if (batch.length === 0) return;
              const limit = Math.max(100, Math.round(Number(capacityRef.current) || 50000));
              const previous = dataRef.current.list;
              const merged = previous.concat(batch);
              const kept = merged.length > limit ? merged.slice(merged.length - limit) : merged;
              dataRef.current = { list: kept, version: dataRef.current.version + 1 };
              setCount(kept.length);
              setLastRow(kept.length === 0 ? null : kept[kept.length - 1]);
            };
            drainRef.current = typeof window.requestAnimationFrame === "function" ? window.requestAnimationFrame(drain) : window.setTimeout(drain, 33);
          }
        };
        /* 换协议要清本地帧（S337），与服务端的清缓存对齐；行缓冲不动，控制台照常滚。 */
        dataRef.current = { list: [], version: dataRef.current.version + 1 };
        pendingRef.current = [];
        setCount(0);
        setLastRow(null);
        rateRef.current = { at: Date.now(), frames: 0 };
        setDropped(0);
        const run = async () => {
          while (alive) {
          try {
            const url = apiUrl(withSessionParam("wave/stream?source=" + encodeURIComponent(source) + "&protocol=" + encodeURIComponent(protocol) + "&dt=" + String(dt)));
            const response = await fetch(url, { method: "GET", credentials: "same-origin", signal: controller.signal });
            if (!response.ok) throw new Error("HTTP " + String(response.status));
            if (response.body === null || response.body === undefined) throw new Error("当前环境不支持流式响应");
            setStatus("live");
            const reader = response.body.getReader();
            const decoder = new TextDecoder();
            let buffer = "";
            while (alive) {
              const step = await reader.read();
              if (step.done) break;
              buffer += decoder.decode(step.value, { stream: true });
              let cut = buffer.indexOf("\n\n");
              while (cut >= 0) {
                const chunk = buffer.slice(0, cut);
                buffer = buffer.slice(cut + 2);
                for (const line of chunk.split("\n")) {
                  if (line.startsWith("data:") !== true) continue;
                  const text = line.slice(5).trim();
                  if (text === "") continue;
                  try {
                    accept(JSON.parse(text));
                  } catch (parseError) {
                    /* 坏行跳过，下一批继续 */
                  }
                }
                cut = buffer.indexOf("\n\n");
              }
            }
            if (alive) {
              setStatus("reconnecting");
              setDiag((previous) => ({ serverProtocol: previous.serverProtocol, down: previous.down + 1, lastAt: previous.lastAt }));
              await new Promise((resolve) => window.setTimeout(resolve, 800));
              continue;
            }
          } catch (runError) {
            if (!alive || (runError !== null && runError.name === "AbortError")) return;
            setStatus("error");
            setError(runError instanceof Error ? runError.message : String(runError));
            if (alive) {
              setStatus("reconnecting");
              setDiag((previous) => ({ serverProtocol: previous.serverProtocol, down: previous.down + 1, lastAt: previous.lastAt }));
              await new Promise((resolve) => window.setTimeout(resolve, 1500));
            }
          }
          }
        };
        run();
        return () => {
          alive = false;
          controller.abort();
        };
      }, [active, source, protocol, dt]);
      const reset = useCallback(() => {
        dataRef.current = { list: [], version: dataRef.current.version + 1 };
        setCount(0);
        setLastRow(null);
        rateRef.current = { at: Date.now(), frames: 0 };
        setRate(0);
        callApi("POST", "wave/reset", {});
      }, []);
      return {
        dropped: dropped,
        streamLines: streamLines,
        pumpError: pumpError,
        pumpState: pumpState,
        diag: diag,
        getData: () => dataRef.current,
        count: count,
        lastRow: lastRow,
        channelCount: channelCount,
        status: status,
        error: error,
        paused: paused,
        setPaused: setPaused,
        rate: rate,
        packetCount: count,
        reset: reset,
      };
    }

    /** 左栏「通道配置」（S292）：数据源、协议、串口参数、信号、采样，一栏到底。 */
    /**
     * 通道清单：每个通道一行（色点 + 名字 + 当前值），点一下隐藏/显示。
     * 放在左栏最底部，从上到下按 CH1…CHn 排——比压在画布右上角更好读，
     * 也不跟波形抢横向空间。
     */
    function WaveChannelList(props) {
      if (props.count <= 0) {
        return e(
          "div",
          { className: "d32-wave-block" },
          e("div", { className: "d32-wave-block-head" }, e("span", { className: "d32-wave-block-title" }, "通道"), null),
          e("div", { className: "d32-wave-block-body" }, e("div", { className: "d32-wave-hint" }, "还没有数据：打开串口后会按解出的通道数排在这里。")),
        );
      }
      return e(
        "div",
        { className: "d32-wave-block" },
        e("div", { className: "d32-wave-block-head" }, e("span", { className: "d32-wave-block-title" }, "通道")),
        e(
          "div",
          { className: "d32-wave-block-body d32-wave-channels" },
          Array.from({ length: props.count }, (_, index) => {
            const isHidden = (props.hidden ?? {})[index] === true;
            const value = props.lastRow === null ? NaN : props.lastRow[index + 1];
            return e(
              "button",
              {
                key: "ch-" + String(index),
                type: "button",
                className: "d32-wave-channel",
                "data-off": isHidden ? "1" : "0",
                title: isHidden ? "点一下显示这个通道" : "点一下隐藏这个通道",
                onClick: () => props.onToggle(index),
              },
              e("span", { className: "d32-wave-channel-dot", style: { background: WAVE_COLORS[index % WAVE_COLORS.length] } }),
              e("span", { className: "d32-wave-channel-name" }, "CH" + String(index + 1)),
              e("span", { className: "d32-wave-channel-value" }, waveNumber(value, props.decimals)),
            );
          }),
        ),
      );
    }
    function WaveConfig(props) {
      const cfg = props.cfg;
      const serial = props.serial ?? null;
      const open = serial !== null && serial.open === true;
      const [ports, setPorts] = useState([]);
      const [bleDevices, setBleDevices] = useState([]);
      const [bleLink, setBleLink] = useState({ ok: false, services: [], note: "" });
      const [note, setNote] = useState("");
      /* RTT（S311）：地址与开关状态都归这个面板；服务端每条回执带一份 rtt 对象。 */
      const [rtt, setRtt] = useState({ running: false, port: 0, note: "" });
      const readRtt = (payload) => {
        const value =
          payload !== null && typeof payload === "object" && payload.rtt !== null && typeof payload.rtt === "object" ? payload.rtt : null;
        if (value === null) return null;
        return {
          running: value.opened === true || value.running === true,
          port: Number(value.port) || 0,
          note: typeof value.message === "string" ? value.message : "",
        };
      };
      const refreshRtt = async () => {
        const result = await callApi("GET", "rtt/status");
        if (result.ok !== true) {
          setRtt({ running: false, port: 0, note: result.error });
          return;
        }
        const next = readRtt(result.value);
        if (next !== null) setRtt(next);
      };
      const openRtt = async () => {
        const backend = String(cfg.rttBackend ?? "openocd");
        if (backend === "probe-rs") {
          const chip = String(cfg.rttChip ?? "").trim();
          if (chip === "") {
            setRtt({ running: false, port: 0, note: "probe-rs 需要显式芯片名，例如 STM32F103C8" });
            return;
          }
          const result = await callApi("POST", "rtt/start", { backend: "probe-rs", chip: chip, projectDir: String(props.projectDir ?? cfg.projectDir ?? "") });
          const next = result.ok === true ? readRtt(result.value) : null;
          setRtt(next === null ? { running: result.ok === true, port: 0, note: result.ok === true ? "" : String(result.error ?? "probe-rs 启动失败") } : next);
          return;
        }
        const address = String(cfg.rttAddress ?? "").trim();
        if (address === "") {
          setRtt({ running: false, port: 0, note: "地址要填控制块地址，例如 0x20000000" });
          return;
        }
        const result = await callApi("POST", "rtt/start", { address: address });
        if (result.ok !== true) {
          setRtt({ running: false, port: 0, note: result.error });
          return;
        }
        const next = readRtt(result.value);
        setRtt(next === null ? { running: true, port: 0, note: "" } : next);
      };
      const closeRtt = async () => {
        const result = await callApi("POST", "rtt/stop", {});
        if (result.ok !== true) {
          setRtt((previous) => ({ running: previous.running, port: previous.port, note: result.error }));
          return;
        }
        const next = readRtt(result.value);
        setRtt(next === null ? { running: false, port: 0, note: "" } : next);
      };
      /* WiFi（S364）：ESP8266/ESP32 把串口数据透传到 TCP/UDP，服务端用进程内 socket 收。 */
      const [wifi, setWifi] = useState({ open: false, kind: "tcp", host: "", port: 0, bytes: 0, note: "" });
      const readWifi = (payload) => {
        const value =
          payload !== null && typeof payload === "object" && payload.wifi !== null && typeof payload.wifi === "object" ? payload.wifi : null;
        if (value === null) return null;
        return {
          open: value.open === true,
          kind: String(value.kind ?? "tcp"),
          host: String(value.host ?? ""),
          port: Number(value.port) || 0,
          bytes: Number(value.bytes) || 0,
          note: typeof value.message === "string" ? value.message : "",
        };
      };
      const refreshWifi = async () => {
        const result = await callApi("GET", "wifi/status");
        if (result.ok !== true) {
          setWifi((previous) => ({ ...previous, note: result.error }));
          return;
        }
        const next = readWifi(result.value);
        if (next !== null) setWifi(next);
      };
      const openWifi = async () => {
        const host = String(cfg.wifiHost ?? "").trim();
        const port = Number(cfg.wifiPort ?? 0);
        if (host === "" || !Number.isInteger(port) || port <= 0) {
          setWifi((previous) => ({ ...previous, note: "地址要填模块 IP，端口要填 1..65535" }));
          return;
        }
        const result = await callApi("POST", "wifi/open", { host: host, port: port, kind: cfg.wifiKind === "udp" ? "udp" : "tcp" });
        if (result.ok !== true) {
          setWifi((previous) => ({ ...previous, note: result.error }));
          return;
        }
        const next = readWifi(result.value);
        if (next !== null) setWifi(next);
      };
      const closeWifi = async () => {
        const result = await callApi("POST", "wifi/close", {});
        if (result.ok !== true) {
          setWifi((previous) => ({ ...previous, note: result.error }));
          return;
        }
        const next = readWifi(result.value);
        if (next !== null) setWifi(next);
      };
      const patch = (next) => props.setCfg(next);
      const refreshPorts = async () => {
        const result = await callApi("GET", "serial/ports");
        if (!result.ok) {
          setNote(result.error);
          return;
        }
        const list = result.value?.serialPorts?.ports ?? [];
        setPorts(list);
        setNote("可用端口 " + String(list.length) + " 个");
        if (cfg.port.trim() === "" && list.length > 0) patch({ port: String(list[0].port ?? "") });
      };
      /* 经典蓝牙（SPP）配对后就是一个虚拟串口：只把「蓝牙设备的 COM」列出来，省得用户自己认。
         BLE 模块没有 COM，走的是另一条链路（S359）。 */
      const scanBluetooth = async () => {
        const result = await callApi("GET", "bluetooth/devices");
        if (!result.ok) {
          setNote(result.error);
          return;
        }
        const payload = result.value?.bluetooth;
        const list = payload?.devices ?? [];
        if (list.length === 0) {
          setNote(String(payload?.message ?? "没找到蓝牙虚拟串口。"));
          return;
        }
        setPorts(list);
        setNote("蓝牙串口 " + String(list.length) + " 个 · " + String(payload?.hint ?? ""));
        if (cfg.port.trim() === "" && list.length > 0) patch({ port: String(list[0].port ?? "") });
      };
      useEffect(() => {
        refreshPorts();
      }, []);
      /* BLE 模块没有虚拟串口：用 WinRT 扫广播，把「地址 · 名称 · RSSI」列出来（S361）。 */
      const scanBle = async () => {
        const result = await callApi("GET", "bluetooth/ble/scan?seconds=6");
        if (!result.ok) {
          setNote(result.error);
          return;
        }
        const payload = result.value?.bluetoothBle;
        const list = payload?.devices ?? [];
        setBleDevices(list);
        setNote(
          list.length === 0
            ? String(payload?.message ?? "没扫到 BLE 广播。")
            : "BLE 设备 " + String(list.length) + " 个（按信号强度排序）",
        );
        if (bleAddress.trim() === "" && list.length > 0) patch({ bleAddress: String(list[0].address ?? "") });
      };
      /* 选设备即连接（S365）：把服务与可订阅特征拿回来，订阅管道下一步接。 */
      const linkBle = async (address) => {
        setBleLink({ ok: false, services: [], note: "正在连接 " + address + " …" });
        const result = await callApi("POST", "bluetooth/ble/connect", { address: address });
        if (!result.ok) {
          setBleLink({ ok: false, services: [], note: result.error });
          return;
        }
        const payload = result.value?.bluetoothBle;
        const services = payload?.services ?? [];
        const notifyCount = services.filter((svc) => svc.notify !== "").length;
        setBleLink({
          ok: payload?.ok === true,
          services: services,
          subscribed: payload?.subscribed ?? [],
          note: payload?.ok === true
            ? "已连接：服务 " + String(services.length) + " 个，已订阅 " + String((payload?.subscribed ?? []).length) + " 个通知"
            : String(payload?.message ?? "连接失败"),
        });
      };
      /* 选到 RTT 时对一次服务端状态：换窗口或别处开过，面板不该显示成没开。 */
      useEffect(() => {
        if (cfg.source !== "rtt") return;
        refreshRtt();
      }, [cfg.source]);
      // 插拔设备不一定发生在面板打开时：窗口重新获得焦点、或页签切回来时再扫一次。
      useEffect(() => {
        const rescan = () => {
          refreshPorts();
        };
        window.addEventListener("focus", rescan);
        document.addEventListener("visibilitychange", rescan);
        return () => {
          window.removeEventListener("focus", rescan);
          document.removeEventListener("visibilitychange", rescan);
        };
      }, []);
      const openSerial = async () => {
        const baud = Number(cfg.baudRate);
        if (!Number.isInteger(baud) || baud <= 0) {
          setNote("波特率要填一个正整数（例如 115200），空着打不开串口。");
          return;
        }
        const result = await callApi("POST", "serial/open", {
          port: cfg.port.trim(),
          baudRate: baud,
          dataBits: Number(cfg.dataBits),
          parity: cfg.parity,
          stopBits: cfg.stopBits,
          flow: cfg.flow,
          dtr: cfg.dtr === true,
          rts: cfg.rts === true,
        });
        setNote(result.ok ? String(result.value?.serial?.message ?? "已下发打开串口") : result.error);
        if (result.ok) props.onSerialChanged();
      };
      const closeSerial = async () => {
        const result = await callApi("POST", "serial/close", {});
        setNote(result.ok ? String(result.value?.serial?.message ?? "已关闭串口") : result.error);
        if (result.ok) props.onSerialChanged();
      };
      const sendSignals = async (next) => {
        const result = await callApi("POST", "serial/signals", next);
        setNote(result.ok ? "信号已下发" : result.error);
      };
      const toggleSignal = (name) => {
        const value = cfg[name] !== true;
        patch(name === "dtr" ? { dtr: value } : { rts: value });
        sendSignals(name === "dtr" ? { dtr: value } : { rts: value });
      };
      const block = (key, title, children, headExtra) =>
        e(
          "div",
          { key: key, className: "d32-wave-block" },
          e(
            "div",
            { className: "d32-wave-block-head" },
            e("span", { className: "d32-wave-block-title" }, title),
            headExtra === undefined || headExtra === null ? null : headExtra,
          ),
          e("div", { className: "d32-wave-block-body" }, children),
        );
      const field = (key, label, control, hint) =>
        e(
          "label",
          { key: key, className: "d32-wave-field", title: hint !== undefined ? hint : null },
          e("span", { className: "d32-wave-label" }, label),
          control,
        );
      const baudOptions = WAVE_BAUDS.map((value) => String(value));
      const source = cfg.source === "rtt" ? "rtt" : cfg.source === "bt" ? "bt" : cfg.source === "wifi" ? "wifi" : "serial";
      const btMode = cfg.btMode === "ble" ? "ble" : "spp";
      /* 串口那组控件：来源选 RTT 时整组收起来，避免两个「打开」并排（S311）。 */
      const serialRows = [
        field(
          "port",
          "端口",
          e(
            "select",
            {
              className: "d32-wave-select",
              value: cfg.port,
              title: ports.length > 0 ? portTitleOf(ports) : "点「刷新」列出本机串口",
              onMouseDown: refreshPorts,
              onChange: (event) => patch({ port: event.target.value }),
            },
            ports.length === 0 ? e("option", { value: cfg.port }, cfg.port === "" ? "未发现串口" : cfg.port) : null,
            ports.map((item) => e("option", { key: portLabelOf(item), value: portLabelOf(item), title: portDetailOf(item) }, portLabelOf(item))),
          ),
        ),
        e(
          "div",
          { key: "port-desc", className: "d32-wave-hint d32-wave-port-desc" },
          (() => {
            const hit = ports.find((item) => portLabelOf(item) === cfg.port.trim().toUpperCase());
            if (hit === undefined) return ports.length === 0 ? "没有检测到串口：插上板子后点「刷新」。" : "这个端口不在当前清单里。";
            const detail = portDetailOf(hit);
            return detail === "" ? "系统没有给出设备描述。" : detail;
          })(),
        ),
        e(
          "div",
          { key: "port-row", className: "d32-wave-row" },
          e("button", { type: "button", className: "d32-wave-btn", onClick: openSerial, title: "按当前参数打开串口" }, "打开"),
          e("button", { type: "button", className: "d32-wave-btn", onClick: closeSerial, disabled: !open, title: "关闭当前串口" }, "关闭"),
          e("span", { className: "d32-wave-hint" }, open ? String(serial.port) + " 已开" : "未打开"),
        ),
      ];
      /* RTT 那组控件：后端、芯片（probe-rs）、地址、开关与状态（S311 / M1）。 */
      const rttRows = [
        field(
          "rtt-backend",
          "后端",
          e(
            "select",
            {
              className: "d32-wave-select",
              value: String(cfg.rttBackend ?? "openocd"),
              onChange: (event) => patch({ rttBackend: String(event.target.value) }),
            },
            [e("option", { key: "o", value: "openocd" }, "OpenOCD（Tcl 快路径）"), e("option", { key: "p", value: "probe-rs" }, "probe-rs（只做 RTT）")],
          ),
        ),
        String(cfg.rttBackend ?? "openocd") !== "probe-rs"
          ? null
          : field(
              "rtt-chip",
              "芯片",
              e("input", {
                className: "d32-wave-input",
                type: "text",
                value: String(cfg.rttChip ?? ""),
                spellCheck: false,
                placeholder: "STM32F103C8",
                title: "probe-rs 不能自动识别芯片，必须显式给 chip 名",
                onChange: (event) => patch({ rttChip: String(event.target.value) }),
              }),
            ),
        String(cfg.rttBackend ?? "openocd") === "probe-rs"
          ? null
          : field(
              "rtt-addr",
              "地址",
              e("input", {
                className: "d32-wave-input",
                type: "text",
                value: cfg.rttAddress,
                spellCheck: false,
                style: { fontFamily: D32_FONT_CODE },
                title: "RTT 控制块地址，固件里的 _SEGGER_RTT 符号地址",
                onChange: (event) => patch({ rttAddress: String(event.target.value) }),
              }),
            ),
        e(
          "div",
          { key: "rtt-row", className: "d32-wave-row" },
          e("button", { type: "button", className: "d32-wave-btn", onClick: openRtt, title: "按当前设置打开 RTT 通道" }, "打开"),
          e("button", { type: "button", className: "d32-wave-btn", onClick: closeRtt, disabled: rtt.running !== true, title: "关闭 RTT 通道" }, "关闭"),
          e("span", { className: "d32-wave-hint" }, rtt.running ? "RTT 已打开" : "RTT 未打开"),
          rtt.running === true && rtt.port > 0 ? e("span", { className: "d32-wave-hint" }, "端口 " + String(rtt.port)) : null,
        ),
        rtt.note === "" ? null : e("div", { key: "rtt-note", className: "d32-wave-note" }, rtt.note),
        e("div", { key: "rtt-hint", className: "d32-wave-hint" }, "OpenOCD 走 Tcl 快路径（需要调试会话）；probe-rs 直接 attach，只做 RTT，不接管断点/变量。"),
      ];

      /* WiFi 那组控件（S364）：TCP 最常用，UDP 给广播/轻量场景。 */
      const wifiRows = [
        field(
          "wifi-host",
          "地址",
          e("input", {
            className: "d32-wave-input",
            type: "text",
            value: cfg.wifiHost,
            spellCheck: false,
            style: { fontFamily: D32_FONT_CODE },
            title: "模块的 IP（ESP8266 常见 192.168.4.1）或主机名",
            onChange: (event) => patch({ wifiHost: String(event.target.value) }),
          }),
        ),
        field(
          "wifi-port",
          "端口",
          e("input", {
            className: "d32-wave-input",
            type: "text",
            inputMode: "numeric",
            value: String(cfg.wifiPort),
            title: "模块监听的端口，1..65535",
            onChange: (event) => patch({ wifiPort: String(event.target.value).replace(/[^\d]/gu, "") }),
          }),
        ),
        field(
          "wifi-kind",
          "协议",
          e(
            "select",
            {
              className: "d32-wave-select",
              value: cfg.wifiKind,
              onChange: (event) => patch({ wifiKind: event.target.value }),
              title: "TCP 适合持续数据流；UDP 适合广播或丢一两帧不影响的分析",
            },
            e("option", { value: "tcp" }, "TCP"),
            e("option", { value: "udp" }, "UDP"),
          ),
        ),
        e(
          "div",
          { key: "wifi-row", className: "d32-wave-row" },
          e("button", { type: "button", className: "d32-wave-btn", onClick: openWifi, title: "按当前地址连接模块" }, "连接"),
          e("button", { type: "button", className: "d32-wave-btn", onClick: closeWifi, disabled: wifi.open !== true, title: "断开 WiFi" }, "断开"),
          e("span", { className: "d32-wave-hint" }, wifi.open ? "WiFi 已连接" : "WiFi 未连接"),
          wifi.bytes > 0 ? e("span", { className: "d32-wave-hint" }, String(Math.round(wifi.bytes / 1024)) + " KB") : null,
        ),
        wifi.note === "" ? null : e("div", { key: "wifi-note", className: "d32-wave-note" }, wifi.note),
        e("div", { key: "wifi-hint", className: "d32-wave-hint" }, "模块把串口数据透传到这个端口；数据格式与串口一致（文本 / 二进制 / 自定义帧 / 原始字节）。"),
      ];

      /* 蓝牙那组控件（S360）：SPP 复用串口的「打开/关闭」，BLE 走另一条链路（S361）。 */
      const btRows = [
        field(
          "bt-mode",
          "模式",
          e(
            "select",
            {
              className: "d32-wave-select",
              value: btMode,
              onChange: (event) => patch({ btMode: event.target.value }),
              title: "经典蓝牙（SPP）在系统里是一个虚拟串口；低功耗（BLE）走 GATT 通知",
            },
            e("option", { value: "spp" }, "经典蓝牙（SPP）"),
            e("option", { value: "ble" }, "低功耗（BLE）"),
          ),
        ),
        field(
          "bt-device",
          "设备",
          e(
            "span",
            { className: "d32-wave-combo" },
            btMode === "spp"
              ? e(
                  "select",
                  {
                    className: "d32-wave-select",
                    value: cfg.port,
                    onChange: (event) => patch({ port: event.target.value }),
                    title: "已配对设备里的虚拟串口",
                  },
                  ports.length === 0
                    ? e("option", { value: "" }, "还没扫描")
                    : ports.map((item) =>
                        e("option", { key: item.port, value: item.port, title: item.description }, String(item.name ?? item.port) + " · " + item.port),
                      ),
                )
              : e(
                  "select",
                  {
                    className: "d32-wave-select",
                    value: cfg.bleAddress,
                    onChange: (event) => {
                      const address = String(event.target.value);
                      patch({ bleAddress: address });
                      if (address !== "") void linkBle(address);
                    },
                    title: "扫到的 BLE 设备（按信号强度排序）",
                  },
                  bleDevices.length === 0
                    ? e("option", { value: "" }, "还没扫描")
                    : bleDevices.map((item) =>
                        e(
                          "option",
                          { key: item.address, value: item.address, title: (item.serviceUuids ?? []).join(" ") },
                          bleDeviceLabel(item),
                        ),
                      ),
                ),
            e(
              "button",
              {
                type: "button",
                className: "d32-wave-mini",
                onClick: btMode === "spp" ? scanBluetooth : scanBle,
                title: btMode === "spp" ? "扫描已配对的经典蓝牙虚拟串口" : "扫 6 秒 BLE 广播",
              },
              "扫描",
            ),
          ),
        ),
        e(
          "div",
          { className: "d32-wave-hint", key: "bt-hint" },
          btMode === "spp"
            ? "经典蓝牙：先在 Windows 设置里配对，配对后会多出一个虚拟串口；波特率对 SPP 不生效。"
            : "低功耗蓝牙：点扫描列出附近广播，选一个设备即开始连接；连接后显示可订阅的特征。",
        ),
        btMode === "ble" && bleLink.note !== ""
          ? e("div", { className: "d32-wave-note", key: "bt-link" }, bleLink.note)
          : null,
        btMode === "ble" && bleLink.services.filter((svc) => svc.notify !== "").length > 0
          ? e(
              "div",
              { className: "d32-wave-note", key: "bt-svc" },
              bleLink.services
                .filter((svc) => svc.notify !== "")
                .slice(0, 3)
                .map((svc) => "可订阅 " + svc.uuid + " → " + svc.notify)
                .join("；"),
            )
          : null,
      ];
      return e(
        "div",
        { className: "d32-wave-config" },
        block("source", "数据源", [
          e(
            "select",
            {
              className: "d32-wave-select",
              value: source,
              onChange: (event) => patch({ source: event.target.value }),
              title: "数据从哪来：串口 / 蓝牙（SPP 或 BLE）/ RTT",
            },
            e("option", { value: "serial" }, "串口"),
            e("option", { value: "bt" }, "蓝牙（SPP / BLE）"),
            e("option", { value: "wifi" }, "WiFi"),
            e("option", { value: "rtt" }, "RTT"),
          ),
          ...(source === "rtt" ? rttRows : source === "bt" ? btRows : source === "wifi" ? wifiRows : serialRows),
          /* 串口那边的提示（端口计数、参数错误）在 RTT 下不成立，跟着串口行一起收起来（S311）。 */
          note === "" || source === "rtt" ? null : e("div", { key: "note", className: "d32-wave-note" }, note),
        ], source === "serial"
          ? e("button", { type: "button", className: "d32-wave-mini", onClick: refreshPorts, title: "重新检测串口" }, "刷新")
          : null),
        block(
          "protocol",
          "协议",
          e(
            "div",
            { className: "d32-wave-proto" },
            e(
              "select",
              {
                className: "d32-wave-select",
                value: cfg.protocol,
                title: protocolTip(protocolOf(cfg.protocol)),
                onChange: (event) => patch({ protocol: event.target.value }),
              },
              WAVE_PROTOCOLS.map((item) =>
                e("option", { key: item.key, value: item.key, title: protocolTip(item) }, item.label),
              ),
            ),
          ),
        ),
        e("div", { className: "d32-wave-params" + (source === "bt" && btMode !== "spp" ? " is-off" : "") }, block("serial", "串口参数", [
          field(
            "baud",
            "波特率",
            e(
              "span",
              { className: "d32-wave-combo" },
              e("input", {
                className: "d32-wave-input",
                type: "text",
                inputMode: "numeric",
                list: "d32-wave-bauds",
                value: cfg.baudRate,
                spellCheck: false,
                title: "可以直接输入任意波特率，也可以点右侧箭头从常用值里选",
                onChange: (event) => patch({ baudRate: String(event.target.value).replace(/[^\d]/gu, "") }),
              }),
              e(
                "datalist",
                { id: "d32-wave-bauds" },
                baudOptions.map((value) => e("option", { key: value, value: value }, value)),
              ),
            ),
          ),
          field("bits", "数据位", waveSelect(cfg.dataBits, ["8", "7"], (value) => patch({ dataBits: value }))),
          field(
            "parity",
            "校验",
            waveSelect(
              cfg.parity,
              [
                { value: "none", label: "None" },
                { value: "even", label: "Even" },
                { value: "odd", label: "Odd" },
              ],
              (value) => patch({ parity: value }),
            ),
          ),
          field("stop", "停止位", waveSelect(cfg.stopBits, ["1", "2"], (value) => patch({ stopBits: value }))),
          field(
            "flow",
            "流控",
            waveSelect(
              cfg.flow,
              [
                { value: "none", label: "None" },
                { value: "rtscts", label: "RTS-CTS" },
                { value: "xonxoff", label: "XON-XOFF" },
              ],
              (value) => patch({ flow: value }),
            ),
          ),
        ])),
        block("signals", "信号", [
          e(
            "div",
            { className: "d32-wave-row" },
            e("button", { type: "button", className: "d32-wave-toggle", "data-on": cfg.dtr === true ? "1" : "0", onClick: () => toggleSignal("dtr"), title: "切换 DTR" }, "DTR"),
            e("button", { type: "button", className: "d32-wave-toggle", "data-on": cfg.rts === true ? "1" : "0", onClick: () => toggleSignal("rts"), title: "切换 RTS" }, "RTS"),
            e("button", { type: "button", className: "d32-wave-btn", onClick: () => sendSignals({ breakMs: 200 }), title: "把 TX 拉低 200 ms 再放开" }, "Break"),
          ),
        ]),
        block("sampling", "采样", [
          field(
            "dt",
            "Δt（ms）",
            e("input", {
              type: "number",
              min: 10,
              max: 5000,
              value: cfg.dt,
              className: "d32-wave-input d32-wave-number",
              onChange: (event) => patch({ dt: Number(event.target.value) }),
            }),
            "服务端往面板推数据的间隔，20–1000 ms。调小更顺滑但更费 CPU，默认 50；改动 0.3 s 内重连数据流。",
          ),
          field(
            "cap",
            "缓冲上限",
            e("input", {
              type: "number",
              min: 100,
              max: 500000,
              value: cfg.capacity,
              className: "d32-wave-input d32-wave-number",
              onChange: (event) => patch({ capacity: Math.max(100, Math.round(Number(event.target.value) || 100)) }),
            }),
            "每通道环形缓冲的帧数上限，默认 50000（200 fps 下约 4 分钟）。超了从最老的帧开始丢。",
          ),
          field(
            "points",
            "对齐",
            waveSelect(
              cfg.autoPoints,
              [
                { value: "off", label: "关" },
                { value: "100", label: "100" },
                { value: "500", label: "500" },
                { value: "1000", label: "1000" },
              ],
              (value) => patch({ autoPoints: value }),
            ),
            "画布最多画多少个点（关 / 100 / 500 / 1000）。和数据降采样无关，只影响绘制量。",
          ),
        ]),
        props.footer === undefined || props.footer === null ? null : props.footer,
      );
    }

    /**
     * 左栏「监视」（S311）：表达式登记表 + 单次采样。
     * 采样要把芯片停一下再放回去，所以只做手动一次；连续波形交给通道页。
     */
    function WatchPanel(props) {
      const [entries, setEntries] = useState([]);
      const [values, setValues] = useState({});
      const [expression, setExpression] = useState("");
      const [note, setNote] = useState("");
      const list = Array.isArray(entries) ? entries : [];
      const applyWatch = (watch) => {
        if (watch === null || typeof watch !== "object") return;
        if (Array.isArray(watch.entries)) setEntries(watch.entries);
        if (Array.isArray(watch.samples)) {
          setValues((previous) => {
            const next = Object.assign({}, previous);
            for (const sample of watch.samples) {
              if (sample === null || typeof sample !== "object") continue;
              next[String(sample.expression ?? "")] =
                sample.ok === false || sample.value === undefined || sample.value === null ? "—" : String(sample.value);
            }
            return next;
          });
        }
      };
      const post = async (body) => {
        const result = await callApi("POST", "watch", body);
        if (result.ok !== true) {
          setNote(result.error);
          return;
        }
        const watch = result.value?.watch ?? null;
        applyWatch(watch);
        setNote(watch !== null && watch !== undefined && typeof watch.message === "string" ? watch.message : "");
      };
      useEffect(() => {
        /* 挂载时对一次登记表：别处加过的变量，打开面板就能看到。 */
        let closed = false;
        const load = async () => {
          const result = await callApi("GET", "watch");
          if (closed === true) return;
          if (result.ok !== true) {
            setNote(result.error);
            return;
          }
          const watch = result.value?.watch ?? null;
          if (watch !== null && watch !== undefined && Array.isArray(watch.entries)) setEntries(watch.entries);
        };
        load();
        return () => {
          closed = true;
        };
      }, []);
      const add = () => {
        const text = expression.trim();
        if (text === "") {
          setNote("先填一个变量名，例如 g_led_blink_count");
          return;
        }
        setExpression("");
        void post({ action: "add", kind: "value", expressions: [text] });
      };
      const block = (key, title, children) =>
        e(
          "div",
          { key: key, className: "d32-wave-block" },
          e("div", { className: "d32-wave-block-head" }, e("span", { className: "d32-wave-block-title" }, title)),
          e("div", { className: "d32-wave-block-body" }, children),
        );
      const rows = list.map((entry) =>
        e(
          "div",
          { key: String(entry.id), className: "d32-watch-row" },
          e(
            "span",
            { className: "d32-watch-expr", title: String(entry.expression ?? "") },
            String(entry.expression ?? ""),
          ),
          e(
            "span",
            { className: "d32-watch-value", title: "最近一次采样的值" },
            values[String(entry.expression ?? "")] ?? "—",
          ),
          e(
            "button",
            {
              type: "button",
              className: "d32-watch-del",
              title: "删除这一项",
              onClick: () => post({ action: "remove", ids: [entry.id] }),
            },
            "×",
          ),
        ),
      );
      return e(
        "div",
        { className: "d32-watch" },
        block("watch-add", "监视", [
          e(
            "div",
            { key: "form", className: "d32-wave-row" },
            e("input", {
              className: "d32-wave-input",
              type: "text",
              value: expression,
              placeholder: "表达式，例如 g_led_blink_count",
              spellCheck: false,
              "aria-label": "监视表达式",
              title: "变量名或表达式；按 Enter 与点「添加」等价",
              onChange: (event) => setExpression(String(event.target.value)),
              onKeyDown: (event) => {
                if (event.key === "Enter") add();
              },
            }),
            e("button", { type: "button", className: "d32-wave-btn", onClick: add, title: "登记这个表达式" }, "添加"),
          ),
          list.length === 0
            ? e("div", { key: "empty", className: "d32-wave-hint" }, "还没有监视的变量。加一个变量名就能周期读它的值，不需要改固件。")
            : e("div", { key: "rows", style: { display: "flex", flexDirection: "column", gap: "2px" } }, rows),
          e(
            "div",
            { key: "tools", className: "d32-wave-row" },
            e(
              "button",
              { type: "button", className: "d32-wave-btn", onClick: () => post({ action: "sample" }), disabled: list.length === 0, title: "读一次这些表达式的当前值" },
              "采样一次",
            ),
            e("button", { type: "button", className: "d32-wave-btn", onClick: () => post({ action: "clear" }), disabled: list.length === 0, title: "清空监视登记表" }, "清空"),
          ),
          note === "" ? null : e("div", { key: "note", className: "d32-wave-note" }, note),
        ]),
        e("div", { key: "foot", className: "d32-wave-hint" }, "每次采样会把芯片停一下，所以不适合高频波形；要看波形请用通道页。"),
      );
    }

    /** 中间波形画布（S292）：黑底、浅色网格、四边刻度、多通道折线、可点图例、齿轮菜单。 */
    /** 采样间隔中位数（只取前 200 个差值）。 */
    /* 控制台行只保留最后 cap 条，顺序不变（S343）。 */
function waveMergeLines(previous, fresh, cap) {
  const joined = (Array.isArray(previous) ? previous : []).concat(Array.isArray(fresh) ? fresh : []);
  const limit = Number.isFinite(cap) && cap > 0 ? cap : 400;
  return joined.length > limit ? joined.slice(joined.length - limit) : joined;
}

/* BLE 串口透传模块常带这些服务：HM-10/AT-09 的 FFE0、常见 FFF0、Nordic UART 的 6E400001。
   广播里没名字时，用它来提示「这一台可能就是你的模块」。 */
function bleLooksSerial(uuids) {
  const list = Array.isArray(uuids) ? uuids : [];
  return list.some((uuid) => {
    const text = String(uuid).toLowerCase();
    return text.indexOf("0000ffe0") === 0 || text.indexOf("0000fff0") === 0 || text.indexOf("6e400001") === 0;
  });
}

function bleDeviceLabel(item) {
  const known = String(item.name ?? "").trim() !== "";
  const name = known ? String(item.name) : "未命名";
  const tail = bleLooksSerial(item.serviceUuids) ? " · 像串口透传" : "";
  return name + " · " + String(item.address) + " · " + String(item.rssi) + " dBm" + tail;
}

function waveStepOf(rows) {
      const diffs = [];
      for (let i = 1; i < rows.length && diffs.length < 200; i += 1) {
        const delta = Number(rows[i][0]) - Number(rows[i - 1][0]);
        if (Number.isFinite(delta) && delta > 0) diffs.push(delta);
      }
      if (diffs.length === 0) return 0;
      const sorted = diffs.slice().sort((a, b) => a - b);
      return Number(sorted[Math.floor(sorted.length / 2)]) || 0;
    }
    /**
     * 按协议筛行 + 压缩时间空洞：切协议那段的墙钟时间不该在轴上留下空白。
     * 与 src/engine/wave/compact.ts 的 compactRows 同一份逻辑（那边有属性测试）。
     */
    function waveCompact(rows, protocol, gapFactor) {
      const limitFactor = typeof gapFactor === "number" && gapFactor > 0 ? gapFactor : 6;
      const kept = [];
      let removed = 0;
      for (const row of rows) {
        const proto = typeof row.proto === "string" ? row.proto : protocol;
        if (proto === protocol) kept.push(row);
        else removed += 1;
      }
      if (kept.length === 0) return { rows: [], removed: removed, gaps: 0, shiftedTo: 0 };
      const step = waveStepOf(kept);
      if (!(step > 0)) return { rows: kept, removed: removed, gaps: 0, shiftedTo: 0 };
      const limit = step * limitFactor;
      const out = [];
      let shift = 0;
      let gaps = 0;
      let previous = Number(kept[0][0]);
      out.push(kept[0]);
      for (let i = 1; i < kept.length; i += 1) {
        const row = kept[i];
        if (row === undefined) continue;
        const raw = Number(row[0]);
        if (raw - previous > limit) {
          shift += raw - previous - step;
          gaps += 1;
        }
        previous = raw;
        if (shift === 0) {
          out.push(row);
          continue;
        }
        const moved = [raw - shift];
        for (let c = 1; c < row.length; c += 1) moved[c] = Number(row[c]);
        moved.proto = row.proto;
        out.push(moved);
      }
      return { rows: out, removed: removed, gaps: gaps, shiftedTo: shift };
    }
/* 自动 Y 范围用分位数而不是最大最小值：开串口瞬间常有一两个异常采样，
   用 max/min 会把整段压成一条线（S351）。 */
function waveRobustRange(rows, channelCount) {
  if (!Array.isArray(rows) || rows.length === 0 || channelCount <= 0) return null;
  const stride = Math.max(1, Math.ceil(rows.length / 400));
  const values = [];
  for (let index = 0; index < rows.length; index += stride) {
    const row = rows[index];
    if (!Array.isArray(row)) continue;
    for (let channel = 0; channel < channelCount; channel += 1) {
      const value = Number(row[channel + 1]);
      if (Number.isFinite(value)) values.push(value);
    }
  }
  if (values.length < 4) return null;
  values.sort((left, right) => left - right);
  const low = values[Math.floor(values.length * 0.005)];
  const high = values[Math.min(values.length - 1, Math.floor(values.length * 0.995))];
  const span = high - low;
  const pad = span > 0 ? span * 0.08 : Math.max(1, Math.abs(high) * 0.1);
  return { min: low - pad, max: high + pad, clipped: span > 0 && (values[values.length - 1] > high || values[0] < low) };
}

    window.__waveRobustRange = waveRobustRange; /* 供回归测试 */
    function WaveCanvas(props) {
      /* 数据从 ref 读、由本组件的 rAF 驱动重绘：整页不再因数据刷新而重渲染（S319）。 */
      const dataOf = props.getData;
      const [frameTick, setFrameTick] = useState(0);
      React.useEffect(() => {
        let raf = 0;
        let seen = -1;
        const loop = () => {
          const data = typeof dataOf === "function" ? dataOf() : null;
          if (data !== null && data.version !== seen) {
            seen = data.version;
            setFrameTick((value) => value + 1);
          }
          raf = window.requestAnimationFrame(loop);
        };
        raf = window.requestAnimationFrame(loop);
        return () => window.cancelAnimationFrame(raf);
      }, [dataOf]);
      const frames = typeof dataOf === "function" ? dataOf().list : [];
      const framesKey = frameTick;
      const view = props.view;
      const status = props.status;
      const hostRef = React.useRef(null);
      const canvasRef = React.useRef(null);
      /* uPlot 优先；没加载上就退回内置 canvas（S322）。 */
      const [uplotApi, setUplotApi] = React.useState(null);
      const uplotHostRef = React.useRef(null);
      const uplotRef = React.useRef(null);
      const [size, setSize] = useState({ width: 0, height: 0 });
      const [menuOpen, setMenuOpen] = useState(false);
      const [menuTab, setMenuTab] = useState("kind");
      const [winFrac, setWinFrac] = useState(null);
      const [yWin, setYWin] = useState(null);
      const [quoteFrac, setQuoteFrac] = React.useState(null);
      /* 点过「引用到对话」之后进入选区模式：直接拖拽就是框选，不用按 Shift（S356）。 */
      const [quoteMode, setQuoteMode] = React.useState(false);
      const quoteFracRef = React.useRef(null);
      const quoteRef = React.useRef(null);
      const quoteStartRef = React.useRef(0);
      const [autoY, setAutoY] = useState(true);
      /* 滑块与 Y 窗也按工程记住（S331）：切页签是重新挂载，不存就一直回到默认。 */
      const viewStoreKey = String(props.viewKey ?? "");
      const viewRestoredRef = React.useRef(false);
      useEffect(() => {
        if (viewStoreKey === "") return;
        try {
          const raw = window.localStorage.getItem(viewStoreKey + ":canvas");
          if (typeof raw !== "string" || raw === "") return;
          const saved = JSON.parse(raw);
          if (saved === null || typeof saved !== "object") return;
          if (saved.winFrac !== undefined) setWinFrac(saved.winFrac);
          if (saved.yWin !== undefined) setYWin(saved.yWin);
          if (saved.autoY !== undefined) setAutoY(saved.autoY === true);
        } catch (error) {
          /* 存档坏了就当没有。 */
        }
        window.setTimeout(() => { viewRestoredRef.current = true; }, 0);
      }, [viewStoreKey]);
      useEffect(() => {
        if (viewStoreKey === "" || viewRestoredRef.current !== true) return;
        try {
          window.localStorage.setItem(viewStoreKey + ":canvas", JSON.stringify({ winFrac: winFrac, yWin: yWin, autoY: autoY }));
        } catch (error) {
          /* 存不下就算了。 */
        }
      }, [viewStoreKey, winFrac, yWin, autoY]);
      const yExtentRef = React.useRef(null);
      const drawKeyRef = React.useRef("");
      const panRef = React.useRef(null);
      const brushRef = React.useRef(null);
      const ybarRef = React.useRef(null);
      /* 满量程（整条历史）：滑块轨与纵向位置条都用它当坐标系。 */
      const extent = React.useMemo(() => {
        if (frames.length < 2) return null;
        let lo = Infinity;
        let hi = -Infinity;
        for (const row of frames) {
          const t = Number(row[0]);
          if (!Number.isFinite(t)) continue;
          if (t < lo) lo = t;
          if (t > hi) hi = t;
        }
        if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) return null;
        return { t0: lo, t1: hi };
      }, [frames]);
      /* 预设换了才换算一次占比。这里**不能**依赖「有没有数据」：
         一旦数据到达就重置，会把用户拖过的窗口、以及 S331 从存档恢复的窗口一起冲掉。 */
      const hasExtent = extent !== null;
      const presetRef = React.useRef(props.windowMs);
      useEffect(() => {
        if (!hasExtent || extent === null) return;
        if (presetRef.current === props.windowMs) return;
        presetRef.current = props.windowMs;
        const span = extent.t1 - extent.t0;
        const windowMs = Number(props.windowMs) || 0;
        const width = windowMs > 0 && span > windowMs ? windowMs / span : 1;
        setWinFrac({ a: 1 - width, b: 1 });
      }, [props.windowMs, hasExtent]);

      /* 视窗 = 整条历史里的一个占比区间：滑块位置固定，数据变长时窗口同比后移（S317）。 */
      const fracOfWin = (win) => {
        if (extent === null || win === null) return null;
        const span = extent.t1 - extent.t0;
        if (!(span > 0)) return null;
        return { a: (win.t0 - extent.t0) / span, b: (win.t1 - extent.t0) / span };
      };
      const clampFrac = (frac) => {
        const width = Math.min(1, Math.max(0.002, frac.b - frac.a));
        const a = Math.min(1 - width, Math.max(0, frac.a));
        return { a: a, b: a + width };
      };
      const winOfFrac = (frac) => {
        if (extent === null) return null;
        const span = extent.t1 - extent.t0;
        if (!(span > 0)) return null;
        const f = clampFrac(frac);
        return { t0: extent.t0 + f.a * span, t1: extent.t0 + f.b * span };
      };
      const aimWindow = () => winOfFrac(winFrac === null ? { a: 0, b: 1 } : winFrac);
      /* S355：框选换算必须与 uPlot 绘图区同源，否则竖线会离鼠标很远。 */
      const plotRect = () => {
        const plot = uplotRef.current;
        if (plot !== null && plot.bbox !== undefined && plot.bbox.width > 1) {
          return { left: plot.bbox.left, top: plot.bbox.top, width: plot.bbox.width, height: plot.bbox.height };
        }
        const box = plotBox(hostRef.current);
        return { left: box.left, top: box.top, width: box.width, height: box.height };
      };
      const plotBox = (node) => {
        const box = node.getBoundingClientRect();
        const left = 46;
        const right = 48;
        const top = 16;
        const bottom = 30;
        return {
          box: box,
          left: left,
          top: top,
          width: Math.max(1, box.width - left - right),
          height: Math.max(1, box.height - top - bottom),
        };
      };
      const zoomX = (win, anchorT, scale) => {
        if (extent === null) return;
        const frac = fracOfWin(win);
        if (frac === null) return;
        const span = extent.t1 - extent.t0;
        const anchor = (anchorT - extent.t0) / span;
        const a = anchor - (anchor - frac.a) * scale;
        const b = anchor + (frac.b - anchor) * scale;
        if ((b - a) * span <= 1) return;
        setWinFrac(clampFrac({ a: a, b: b }));
      };
      useEffect(() => {
        const host = hostRef.current;
        if (host === null || host === undefined) return undefined;
        const onWheel = (event) => {
          const rect = plotBox(host);
          const x = event.clientX - rect.box.left;
          const y = event.clientY - rect.box.top;
          if (x < rect.left || x > rect.left + rect.width || y < rect.top || y > rect.top + rect.height) return;
          const win = aimWindow();
          if (win === null) return;
          event.preventDefault();
          const ratioX = Math.min(1, Math.max(0, (x - rect.left) / rect.width));
          const ratioY = Math.min(1, Math.max(0, (y - rect.top) / rect.height));
          const anchorT = win.t0 + ratioX * (win.t1 - win.t0);
          if (event.ctrlKey === true) {
            /* 纵轴缩放：锚在光标所在的值上，并把 yExtent 记下来给位置条用。 */
            const span = Number(yWin !== null ? yWin.y1 - yWin.y0 : (yExtentRef.current !== null ? yExtentRef.current.y1 - yExtentRef.current.y0 : 2)) || 2;
            const base = yWin !== null ? yWin : { y0: -span / 2, y1: span / 2 };
            const anchorV = base.y1 - ratioY * (base.y1 - base.y0);
            const scale = event.deltaY < 0 ? 0.82 : 1.22;
            setAutoY(false);
            setYWin({ y0: anchorV - (anchorV - base.y0) * scale, y1: anchorV + (base.y1 - anchorV) * scale });
            return;
          }
          if (event.shiftKey === true) {
            zoomX(win, anchorT, event.deltaY < 0 ? 0.82 : 1.22);
            return;
          }
          /* 普通滚轮：横向滚时间（按窗口宽度的 20% 一档）。 */
          if (extent === null) return;
          const frac = fracOfWin(win);
          if (frac === null) return;
          const step = (event.deltaY < 0 ? -1 : 1) * (frac.b - frac.a) * 0.2;
          setWinFrac(clampFrac({ a: frac.a + step, b: frac.b + step }));
        };
        host.addEventListener("wheel", onWheel, { passive: false });
        return () => host.removeEventListener("wheel", onWheel);
      });
      quoteFracRef.current = quoteFrac;
      const onPanDown = (event) => {
        const win = aimWindow();
        if (win === null) return;
        if ((event.shiftKey === true || quoteMode === true) && hostRef.current !== null) {
          const rect = plotRect();
          quoteRef.current = { x0: event.clientX, rect: rect, hostLeft: hostRef.current === null ? 0 : hostRef.current.getBoundingClientRect().left };
          quoteStartRef.current = Math.max(0, Math.min(1, (event.clientX - quoteRef.current.hostLeft - rect.left) / Math.max(1, rect.width)));
          try {
            event.currentTarget.setPointerCapture(event.pointerId);
          } catch (error) {
            /* 合成事件没有 pointerId */
          }
          return;
        }
        panRef.current = {
          x: event.clientX,
          y: event.clientY,
          win: win,
          yw: yWin,
          span: Number(yExtentRef.current !== null ? yExtentRef.current.y1 - yExtentRef.current.y0 : 2) || 2,
        };
        event.currentTarget.setPointerCapture(event.pointerId);
      };
      const onPanMove = (event) => {
        if (quoteRef.current !== null) {
          const rect = quoteRef.current.rect;
          const a = quoteStartRef.current;
          const b = Math.max(0, Math.min(1, (event.clientX - quoteRef.current.hostLeft - rect.left) / Math.max(1, rect.width)));
          setQuoteFrac({ a: Math.min(a, b), b: Math.max(a, b) });
          return;
        }
        const start = panRef.current;
        if (start === null) return;
        const rect = plotBox(hostRef.current);
        const frac = fracOfWin(start.win);
        if (frac === null) return;
        const dt = -((start.x - event.clientX) / rect.width) * (frac.b - frac.a);
        setWinFrac(clampFrac({ a: frac.a + dt, b: frac.b + dt }));
        if (Math.abs(event.clientY - start.y) > 3) {
          const ySpan = start.yw !== null ? start.yw.y1 - start.yw.y0 : start.span;
          const dv = ((event.clientY - start.y) / rect.height) * ySpan;
          const base = start.yw !== null ? start.yw : { y0: -ySpan / 2, y1: ySpan / 2 };
          setAutoY(false);
          setYWin({ y0: base.y0 + dv, y1: base.y1 + dv });
        }
      };
      const onPanUp = () => {
        panRef.current = null;
        if (quoteRef.current !== null) {
          quoteRef.current = null;
          const frac = quoteFracRef.current;
          if (frac !== null && frac.b - frac.a < 0.005) setQuoteFrac(null);
          setQuoteMode(false);
        }
      };
      /* 时间轴双滑块：拖把手缩放、拖中间平移、双击复位。 */
      const startBrush = (event, fallbackMode) => {
        const win = aimWindow();
        const frac = fracOfWin(win);
        if (win === null || extent === null || frac === null) return;
        const trackNode = event.currentTarget.closest(".d32-wave-brush");
        const track = (trackNode !== null ? trackNode : event.currentTarget).getBoundingClientRect();
        if (track.width < 2) return;
        const pointer = (event.clientX - track.left) / track.width;
        /* 按下点离哪一端更近就是拖哪一端，其余算平移：不依赖 mode 参数，谁都错不了。 */
        const mode = fallbackMode === "move" ? "move" : (Math.abs(pointer - frac.a) <= Math.abs(pointer - frac.b) ? "l" : "r");
        brushRef.current = { mode: mode, pointer: pointer, startFrac: frac, trackLeft: track.left, trackWidth: Math.max(2, track.width) };
        try {
          event.currentTarget.setPointerCapture(event.pointerId);
        } catch (error) {
          /* 合成事件没有真实 pointerId，忽略 */
        }
        event.stopPropagation();
      };
      const moveBrush = (event) => {
        const start = brushRef.current;
        if (start === null) return;
        const pointer = (event.clientX - start.trackLeft) / start.trackWidth;
        const frac = start.startFrac;
        if (start.mode === "move") {
          const delta = pointer - start.pointer;
          setWinFrac(clampFrac({ a: frac.a + delta, b: frac.b + delta }));
          return;
        }
        if (start.mode === "l") {
          /* 左端绝对跟手：拖到哪就停在哪，不再按增量累加。 */
          setWinFrac(clampFrac({ a: Math.min(frac.b - 0.002, Math.max(0, pointer)), b: frac.b }));
          return;
        }
        setWinFrac(clampFrac({ a: frac.a, b: Math.max(frac.a + 0.002, Math.min(1, pointer)) }));
      };
      const endBrush = () => { brushRef.current = null; };
      /* 纵向位置条（方案 B）：显示当前 Y 窗口在满量程里的位置，拖动即平移 Y。 */
      const startYbar = (event) => {
        const g = yExtentRef.current;
        if (g === null) return;
        ybarRef.current = { y: event.clientY, yw: yWin !== null ? yWin : { y0: g.y0, y1: g.y1 }, g: g };
        event.currentTarget.setPointerCapture(event.pointerId);
        event.stopPropagation();
      };
      const moveYbar = (event) => {
        const start = ybarRef.current;
        const node = event.currentTarget;
        if (start === null || node === null || node === undefined) return;
        const box = node.getBoundingClientRect();
        if (box.height < 2) return;
        const dv = -((event.clientY - start.y) / box.height) * (start.g.y1 - start.g.y0);
        setAutoY(false);
        setYWin({ y0: start.yw.y0 + dv, y1: start.yw.y1 + dv });
      };
      const endYbar = () => { ybarRef.current = null; };
      const channelCount = Math.max(
        1,
        Number(props.channelCount) || 0,
        frames.length > 0 && Array.isArray(frames[frames.length - 1]) ? frames[frames.length - 1].length - 1 : 0,
        3,
      );
      const lastRow = frames.length > 0 ? frames[frames.length - 1] : null;
      useEffect(() => {
        const node = hostRef.current;
        if (node === null || node === undefined) return undefined;
        const measure = () => {
          const box = node.getBoundingClientRect();
          setSize({ width: Math.max(1, Math.round(box.width)), height: Math.max(1, Math.round(box.height)) });
        };
        measure();
        const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
        if (observer !== null) observer.observe(node);
        window.addEventListener("resize", measure);
        return () => {
          if (observer !== null) observer.disconnect();
          window.removeEventListener("resize", measure);
        };
      }, []);
      React.useEffect(() => {
        let alive = true;
        loadUplot()
          .then((api) => {
            if (alive) setUplotApi(() => api);
          })
          .catch(() => {
            /* 退回内置 canvas：不提示、不阻断 */
          });
        return () => {
          alive = false;
        };
      }, []);

      useEffect(() => {
        const canvas = canvasRef.current;
        if (canvas === null || size.width < 2 || size.height < 2) return;
        /* 没有新帧、视窗没变、尺寸没变就不重画：每批数据都要重渲染整页，重画是纯浪费（S316）。 */
        const winKey = aimWindow();
        const drawKey = [
          size.width,
          size.height,
          frames.length,
          frames.length > 0 ? Number(frames[frames.length - 1][0]) : 0,
          winKey === null ? "none" : String(winKey.t0) + ":" + String(winKey.t1),
          yWin === null ? "auto" : String(yWin.y0) + ":" + String(yWin.y1),
          autoY === true ? "1" : "0",
          String(view.kind),
          String(view.autoPoints),
          String(view.grid),
          String(view.fontSize),
          JSON.stringify(view.hidden ?? {}),
          String(props.protocol),
          String(props.packetCount),
          String(props.lineCount),
          String(props.serialOpen),
          String(status),
        ].join("|");
        if (drawKeyRef.current === drawKey) return;
        drawKeyRef.current = drawKey;
        const ratio = window.devicePixelRatio || 1;
        canvas.width = Math.max(1, Math.round(size.width * ratio));
        canvas.height = Math.max(1, Math.round(size.height * ratio));
        const context = canvas.getContext("2d");
        if (context === null) return;
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        const padLeft = 46;
        const padRight = 48;
        const padTop = 16;
        const padBottom = 30;
        const width = size.width;
        const height = size.height;
        const plotWidth = Math.max(1, width - padLeft - padRight);
        const plotHeight = Math.max(1, height - padTop - padBottom);
        const mono = Math.max(9, Number(view.fontSize) - 1);
        const drawStartedAt = performance.now();
        context.clearRect(0, 0, width, height);
        context.fillStyle = "#0b0f14";
        context.fillRect(0, 0, width, height);
        const hidden = view.hidden ?? {};
        const visible = [];
        for (let index = 0; index < channelCount; index += 1) {
          if (hidden[index] !== true) visible.push(index);
        }
        /* 可视窗口：手动拖过就用它，否则跟随「最近 N 秒」；再按点数兜底。 */
        /* S339：按段解释协议。列宽与当前通道数不一致的段（切协议前后的旧数据）不画，
           也不推进时间轴——宁可停住，也不要在中间留一段空白。 */
        let list = frames.filter((row) => Array.isArray(row) && row.length === channelCount + 1);
        if (list.length === 0) return;
        const win = aimWindow();
        if (win !== null && list.length > 2) {
          /* 帧按时间递增：从尾往前走，命中窗口就停，代价是 O(窗口长度)（S316）。 */
          const right = list.length - 1;
          let cut = right;
          for (let i = right; i >= 0; i -= 1) {
            const t = Number(list[i][0]);
            if (!(Number.isFinite(t) && t >= win.t0)) break;
            cut = i;
          }
          let end = right;
          for (let i = cut; i <= right; i += 1) {
            const t = Number(list[i][0]);
            if (!(Number.isFinite(t) && t <= win.t1)) {
              end = i - 1;
              break;
            }
          }
          if (end - cut + 1 >= 2) list = list.slice(cut, end + 1);
        }
        if (view.autoPoints !== "off") {
          const limit = Number(view.autoPoints);
          if (Number.isFinite(limit) && limit > 0 && list.length > limit) list = list.slice(list.length - limit);
        }
        /* 不再按行数硬截断：绘制已按像素列降采样，截断会让任何窗口都变成「最近 2400 帧」（S320）。 */
        const gridStroke = (x1, y1, x2, y2, color, lineWidth) => {
          context.strokeStyle = color;
          context.lineWidth = lineWidth;
          context.beginPath();
          context.moveTo(x1, y1);
          context.lineTo(x2, y2);
          context.stroke();
        };
        const gridColor = view.grid === false ? "rgba(255,255,255,0.03)" : "rgba(255,255,255,0.075)";
        for (let step = 0; step <= 5; step += 1) {
          const y = padTop + (plotHeight * step) / 5;
          gridStroke(padLeft, y, padLeft + plotWidth, y, step === 0 || step === 5 ? "rgba(255,255,255,0.18)" : gridColor, 1);
        }
        for (let step = 0; step <= 6; step += 1) {
          const x = padLeft + (plotWidth * step) / 6;
          gridStroke(x, padTop, x, padTop + plotHeight, step === 0 || step === 6 ? "rgba(255,255,255,0.18)" : gridColor, 1);
        }
        context.font = String(mono) + "px Consolas, \"Courier New\", monospace";
        context.textBaseline = "middle";
        const hasData = list.length >= 2 && visible.length > 0;
        let yMin = -1;
        let yMax = 1;
        let t0 = 0;
        let t1 = 1;
        if (hasData !== true) {
          context.fillStyle = "rgba(255,255,255,0.48)";
          context.textAlign = "center";
          const idleText =
            status === "error"
              ? "数据流断开"
              : status === "connecting"
                ? "正在连接数据流…"
                : props.protocol === "raw"
                  ? "原始字节模式不产生数值帧"
                  : "等待波形数据";
          context.fillText(idleText, padLeft + plotWidth / 2, padTop + plotHeight / 2);
          context.fillStyle = "rgba(255,255,255,0.32)";
          context.fillText(
            "协议 " + String(props.protocol || "text") + " · Δt " + String(props.dt) + " ms",
            padLeft + plotWidth / 2,
            padTop + plotHeight / 2 + 18,
          );
          // 口开着却一帧都解不出来，绝大多数是「协议选错」而不是没数据：把该切哪个说清楚。
          if (props.serialOpen === true && props.packetCount === 0) {
            const advice =
              Number(props.lineCount) === 0
                ? "串口已打开，但一个字节都没收到：确认波特率、确认固件在发（演示固件先发 o 才开始流）"
                : props.protocol === "frame"
                  ? "收到了 " + String(props.lineCount) + " 行文本，但没有自定义帧：固件若在发文本，请点「文本」"
                  : props.protocol === "binary"
                    ? "收到了 " + String(props.lineCount) + " 行文本，但没有二进制帧：固件若在发文本，请点「文本」"
                    : "收到了 " + String(props.lineCount) + " 行，但没有一行是数值：文本协议要求每行 ch0,ch1,…（可带 *标签: 前缀）";
            context.fillStyle = "rgba(255,183,77,0.92)";
            context.fillText(advice, padLeft + plotWidth / 2, padTop + plotHeight / 2 + 38);
          }
        } else if (view.kind === "spectrum") {
          /* 占位频谱：取每通道最近 64 个点做朴素 DFT，只画幅度包络；真实频域分析留给后端。 */
          const bins = 32;
          const rows = [];
          for (const index of visible) {
            const take = list.slice(Math.max(0, list.length - 64));
            const samples = [];
            for (const row of take) samples.push(Number(row[index + 1]) || 0);
            const bars = [];
            for (let bin = 0; bin < bins; bin += 1) {
              let real = 0;
              let imag = 0;
              for (let n = 0; n < samples.length; n += 1) {
                const angle = (2 * Math.PI * bin * n) / samples.length;
                real += samples[n] * Math.cos(angle);
                imag -= samples[n] * Math.sin(angle);
              }
              bars.push(Math.sqrt(real * real + imag * imag) / Math.max(1, samples.length));
            }
            rows.push({ index: index, bars: bars });
          }
          const peak = rows.reduce((max, row) => Math.max(max, ...row.bars), 0.0001);
          const groupWidth = plotWidth / bins;
          const barWidth = Math.max(1, groupWidth / Math.max(1, rows.length) - 1);
          for (let bin = 0; bin < bins; bin += 1) {
            for (let rowAt = 0; rowAt < rows.length; rowAt += 1) {
              const row = rows[rowAt];
              const barHeight = Math.max(1, (row.bars[bin] / peak) * (plotHeight - 8));
              context.fillStyle = WAVE_COLORS[row.index % WAVE_COLORS.length];
              context.fillRect(padLeft + bin * groupWidth + rowAt * (barWidth + 1), padTop + plotHeight - barHeight, barWidth, barHeight);
            }
          }
          yMin = 0;
          yMax = Math.max(0.0001, peak);
          t0 = 0;
          t1 = bins;
        } else {
          let minValue = Infinity;
          let maxValue = -Infinity;
          for (const row of list) {
            for (const index of visible) {
              const value = Number(row[index + 1]);
              if (!Number.isFinite(value)) continue;
              if (value < minValue) minValue = value;
              if (value > maxValue) maxValue = value;
            }
          }
          if (!Number.isFinite(minValue) || !Number.isFinite(maxValue)) {
            minValue = -1;
            maxValue = 1;
          }
          if (Math.abs(maxValue - minValue) < 1e-6) {
            minValue -= 1;
            maxValue += 1;
          }
          const valuePad = (maxValue - minValue) * 0.12;
          minValue -= valuePad;
          maxValue += valuePad;
          yExtentRef.current = { y0: minValue, y1: maxValue };
          if (autoY !== true && yWin !== null && yWin.y1 > yWin.y0) {
            minValue = yWin.y0;
            maxValue = yWin.y1;
          }
          t0 = Number(list[0][0]);
          t1 = Number(list[list.length - 1][0]);
          if (typeof window !== "undefined") window.__waveAxis = { t0: Math.round(t0), t1: Math.round(t1), rows: list.length };
          const span = Math.max(1, t1 - t0);
          const mapX = (t) => padLeft + ((t - t0) / span) * plotWidth;
          const mapY = (value) => padTop + (1 - (value - minValue) / (maxValue - minValue)) * plotHeight;
          /* 每像素列取 min/max：点数被像素宽度限住，与采样率无关（S318）。 */
          context.save();
          context.beginPath();
          context.rect(padLeft, padTop, plotWidth, plotHeight);
          context.clip();
          const trace = (index) => {
            context.beginPath();
            const total = list.length;
            const budget = Math.max(2, Math.round(plotWidth));
            if (total > budget * 2) {
              const per = total / budget;
              let started = false;
              let lastX = -1;
              for (let bucket = 0; bucket < budget; bucket += 1) {
                const from = Math.floor(bucket * per);
                const to = Math.min(total, Math.floor((bucket + 1) * per));
                if (to <= from) continue;
                let low = Infinity;
                let high = -Infinity;
                let t = NaN;
                for (let i = from; i < to; i += 1) {
                  const value = Number(list[i][index + 1]);
                  if (!Number.isFinite(value)) continue;
                  if (value < low) low = value;
                  if (value > high) high = value;
                  t = Number(list[i][0]);
                }
                if (!Number.isFinite(t)) {
                  started = false;
                  continue;
                }
                const x = mapX(t);
                const yHigh = mapY(high);
                const yLow = mapY(low);
                if (started && x > lastX) context.lineTo(x, yHigh);
                else {
                  context.moveTo(x, yHigh);
                  started = true;
                }
                context.lineTo(x, yLow);
                lastX = x;
              }
              return;
            }
            let started = false;
            for (const row of list) {
              const value = Number(row[index + 1]);
              if (!Number.isFinite(value)) {
                started = false;
                continue;
              }
              const x = mapX(Number(row[0]));
              const y = mapY(value);
              if (started) context.lineTo(x, y);
              else {
                context.moveTo(x, y);
                started = true;
              }
            }
          };
          for (const index of visible) {
            const color = WAVE_COLORS[index % WAVE_COLORS.length];
            if (view.fill === true) {
              trace(index);
              context.lineTo(mapX(t1), padTop + plotHeight);
              context.lineTo(mapX(t0), padTop + plotHeight);
              context.closePath();
              context.fillStyle = color;
              context.globalAlpha = 0.16;
              context.fill();
              context.globalAlpha = 1;
            }
            trace(index);
            context.strokeStyle = color;
            context.lineWidth = Math.max(1, Number(view.lineWidth) || 1);
            context.lineJoin = "round";
            context.stroke();
          }
          context.restore();
          yMin = minValue;
          yMax = maxValue;
        }
        /* Y 刻度：左侧数值、右侧镜像；X 刻度在底边。 */
        context.textBaseline = "middle";
        context.font = String(mono) + "px Consolas, \"Courier New\", monospace";
        for (let step = 0; step <= 5; step += 1) {
          const value = yMax - ((yMax - yMin) * step) / 5;
          const y = padTop + (plotHeight * step) / 5;
          context.textAlign = "right";
          context.fillStyle = "rgba(255,255,255,0.62)";
          context.fillText(waveNumber(value, view.yDecimals), padLeft - 8, y);
          context.textAlign = "left";
          context.fillStyle = "rgba(255,255,255,0.34)";
          context.fillText(waveNumber(value, view.yDecimals), padLeft + plotWidth + 8, y);
        }
        if (view.xHidden !== true) {
          context.textAlign = "center";
          context.textBaseline = "top";
          context.fillStyle = "rgba(255,255,255,0.6)";
          for (let step = 0; step <= 6; step += 1) {
            const x = padLeft + (plotWidth * step) / 6;
            const tick = t0 + ((t1 - t0) * step) / 6;
            const text =
              view.kind === "spectrum"
                ? String(Math.round(tick))
                : view.useTimeline === false
                  ? waveNumber(tick, view.xDecimals)
                  : waveNumber(tick - t0, view.xDecimals) + " ms";
            context.fillText(text, x, padTop + plotHeight + 8);
          }
        }
        context.textBaseline = "middle";
        if (typeof window !== "undefined") {
          window.__waveDraw = { ms: Math.round((performance.now() - drawStartedAt) * 10) / 10, rows: list.length, width: Math.round(plotWidth) };
        }
      }, [framesKey, size, view, channelCount, status, props.protocol, props.dt]);
      /* uPlot：画布层换成专业时序图内核；窗口/缩放/拖拽仍然由上面的状态算（S322）。 */
      useEffect(() => {
        const host = uplotHostRef.current;
        if (uplotApi === null || host === null || host === undefined) return undefined;
        const height = Math.max(2, Math.round(size.height));
        const width = Math.max(2, Math.round(size.width));
        const series = [{}];
        for (let index = 0; index < Math.max(1, channelCount); index += 1) {
          series.push({
            stroke: WAVE_COLORS[index % WAVE_COLORS.length],
            width: Math.max(1, Number(view.lineWidth) || 1),
            points: { show: false },
            spanGaps: false,
          });
        }
        const axisFont = "11px Consolas, \"Courier New\", monospace";
        let plot = null;
        try {
          plot = uplotApi(
          {
            width: width,
            height: height,
            padding: [16, 46, 34, 46],
            legend: { show: false },
            scales: { x: { time: false }, y: {} },
            axes: [
              {
                stroke: "rgba(255,255,255,0.55)",
                grid: { stroke: "rgba(255,255,255,0.10)", width: 1 },
                ticks: { stroke: "rgba(255,255,255,0.10)", width: 1 },
                font: axisFont,
                size: 22,
                values: (plotSelf, ticks) => ticks.map((tick) => {
                  // 用 uPlot 自己的可见范围算起点：不依赖组件状态，绘制时机怎么变都一致。
                  const base = plotSelf.scales.x.min;
                  return waveNumber((tick - base) / 1000, 2) + " s";
                }),
              },
              {
                stroke: "rgba(255,255,255,0.55)",
                grid: { show: false },
                ticks: { stroke: "rgba(255,255,255,0.10)", width: 1 },
                font: axisFont,
                values: (plotSelf, ticks) => ticks.map((tick) => waveNumber(tick, view.yDecimals)),
              },
            ],
            series: series,
          },
            [[], []],
            host,
          );
        } catch (error) {
          if (typeof window !== "undefined") window.__uplotErr = String(error && error.stack ? error.stack : error);
          return undefined;
        }
        uplotRef.current = plot;
        if (typeof window !== "undefined") window.__wavePlot = plot;
        return () => {
          uplotRef.current = null;
          try {
            plot.destroy();
          } catch (error) {
            /* 销毁失败不影响面板 */
          }
        };
      }, [uplotApi, channelCount, view.lineWidth, view.xDecimals, view.yDecimals, view.useTimeline]);

      /* 容器尺寸变了：setSize 而不是重建实例（重建会闪、也会丢当前缩放）。 */
      useEffect(() => {
        const plot = uplotRef.current;
        if (plot === null || plot === undefined) return;
        const width = Math.max(2, Math.round(size.width));
        const height = Math.max(2, Math.round(size.height));
        if (width === plot.width && height === plot.height) return;
        try {
          plot.setSize({ width: width, height: height });
        } catch (error) {
          /* 尺寸设置失败不影响下一帧重画 */
        }
      }, [size.width, size.height, uplotApi]);

      /* 只灌数据与视窗：每批数据最多一次 setData，交给 uPlot 自己降采样。 */
      useEffect(() => {
        const plot = uplotRef.current;
        if (plot === null || plot === undefined || frames.length === 0) return;
        let list = frames;
        const win = aimWindow();
        /* 协议对不上就不出图：筛掉别的协议的行，并把这段时间从 x 里扣掉（S341）。 */
        const compacted = waveCompact(list, String(props.protocol ?? ""));
        list = compacted.rows;
        if (list.length === 0) return;
        /* 窗口按「占缓冲的比例」换算到压缩后的轴上（S342）：压缩会把 x 前移，
           再用绝对时间切，就会出现「只能看前半段或后半段」。 */
        let viewFrom = null;
        let viewTo = null;
        if (win !== null && list.length >= 2) {
          const frac = fracOfWin(win);
          if (frac !== null) {
            const c0 = Number(list[0][0]);
            const c1 = Number(list[list.length - 1][0]);
            viewFrom = c0 + (c1 - c0) * frac.a;
            viewTo = c0 + (c1 - c0) * frac.b;
            let start = 0;
            while (start < list.length && Number(list[start][0]) < viewFrom) start += 1;
            let end = list.length - 1;
            for (let i = start; i < list.length; i += 1) {
              if (Number(list[i][0]) > viewTo) {
                end = i - 1;
                break;
              }
            }
            if (end - start + 1 >= 2) list = list.slice(start, end + 1);
          }
        }
        /* uPlot 自己也会抽稀，但整表 5 万点 × 8 通道每批都拷一遍太重：先按桶取 min/max。 */
        const maxPoints = Math.max(800, Math.min(6000, Math.round(Math.max(1, size.width) * 2)));
        if (list.length > maxPoints) {
          const buckets = Math.max(1, Math.floor(maxPoints / 2));
          const step = list.length / buckets;
          const thin = [];
          for (let b = 0; b < buckets; b += 1) {
            const from = Math.floor(b * step);
            const to = Math.min(list.length, Math.floor((b + 1) * step));
            if (to <= from) continue;
            let lo = Infinity;
            let hi = -Infinity;
            let loRow = null;
            let hiRow = null;
            let firstRow = list[from];
            for (let i = from; i < to; i += 1) {
              const v = Number(list[i][1]);
              if (!Number.isFinite(v)) continue;
              if (v < lo) { lo = v; loRow = list[i]; }
              if (v > hi) { hi = v; hiRow = list[i]; }
            }
            if (loRow === null) thin.push(firstRow);
            else if (loRow === hiRow) thin.push(loRow);
            else thin.push(loRow, hiRow);
          }
          if (thin.length >= 2) list = thin;
        }
        const xs = new Float64Array(list.length);
        const columns = [];
        for (let index = 0; index < Math.max(1, channelCount); index += 1) columns.push(new Float64Array(list.length));
        for (let i = 0; i < list.length; i += 1) {
          const row = list[i];
          xs[i] = Number(row[0]);
          for (let index = 0; index < columns.length; index += 1) {
            const value = Number(row[index + 1]);
            columns[index][i] = Number.isFinite(value) ? value : NaN;
          }
        }
        /* 自动挡时用分位数定 Y，避免单点尖峰压扁整段（S351）。 */
        const robust = yWin === null && view.autoY !== false ? waveRobustRange(list, columns.length) : null;
        plot.setData([xs].concat(columns));
        for (let index = 0; index < columns.length; index += 1) {
          plot.setSeries(index + 1, { show: (view.hidden ?? {})[index] !== true });
        }
        if (win !== null && viewFrom !== null) plot.setScale("x", { min: viewFrom, max: viewTo });
        else if (xs.length >= 2) plot.setScale("x", { min: xs[0], max: xs[xs.length - 1] });
        if (yWin !== null) plot.setScale("y", { min: yWin.y0, max: yWin.y1 });
        else if (robust !== null) plot.setScale("y", { min: robust.min, max: robust.max });
      // frames 每次渲染都会是新的数组引用，但它只随 framesKey 变；用 framesKey 当唯一触发器，避免鼠标一动就重灌 5 万点。
      }, [framesKey, channelCount, uplotApi, view.kind, view.hidden, size.width, props.protocol]);

      const screenshot = () => {
        const plot = uplotRef.current;
        const canvas = plot !== null && plot !== undefined ? plot.ctx.canvas : canvasRef.current;
        if (canvas === null || canvas === undefined) return;
        try {
          const link = document.createElement("a");
          link.download = "wave-" + String(Date.now()) + ".png";
          link.href = canvas.toDataURL("image/png");
          link.click();
        } catch (error) {
          /* 截图失败不影响画布 */
        }
      };
      const statusText =
        props.paused === true
          ? "已暂停"
          : status === "live"
            ? "实时 · " + String(props.rate ?? 0) + " Hz"
            : status === "connecting"
              ? "连接中"
              : status === "error"
                ? "断开"
                : frames.length > 0
                  ? "空闲"
                  : "待机";
      const statusTone = status === "error" ? "err" : props.paused === true ? "warn" : status === "live" ? "ok" : "idle";
      const diag = props.diag ?? { serverProtocol: "", down: 0, lastAt: 0 };
      const ageSeconds = diag.lastAt > 0 ? Math.round((Date.now() - diag.lastAt) / 100) / 10 : -1;
      const stale = ageSeconds < 0 || ageSeconds > 3;
      const mismatch = diag.serverProtocol !== "" && String(props.protocol ?? "") !== diag.serverProtocol;
      const diagText = "流 " + String(status) + " · 服务端 " + (diag.serverProtocol === "" ? "?" : diag.serverProtocol) + " · 断开 " + String(diag.down) + " · " + (ageSeconds < 0 ? "无事件" : String(ageSeconds) + "s 前");
      const patchView = props.onView;
      const checkbox = (checked, onChange) =>
        e("input", { type: "checkbox", checked: checked === true, onChange: (event) => onChange(event.target.checked), className: "d32-wave-check" });
      const menuRow = (key, label, control) =>
        e("div", { key: key, className: "d32-wave-menu-row" }, e("span", { className: "d32-wave-menu-label" }, label), control);
      const menu =
        menuOpen === false
          ? null
          : e(
              "div",
              { className: "d32-wave-menu" },
              e(
                "div",
                { className: "d32-wave-menu-tabs" },
                WAVE_GEAR_TABS.map((tab) =>
                  e("button", { key: tab.key, type: "button", "data-on": menuTab === tab.key ? "1" : "0", onClick: () => setMenuTab(tab.key) }, tab.label),
                ),
              ),
              e(
                "div",
                { className: "d32-wave-menu-body" },
                menuTab === "kind"
                  ? [
                      menuRow(
                        "kind",
                        "图形种类",
                        waveSelect(
                          view.kind,
                          [
                            { value: "wave", label: "波形" },
                            { value: "spectrum", label: "频域" },
                          ],
                          (value) => patchView({ kind: value }),
                        ),
                      ),
                      menuRow("fill", "填充", checkbox(view.fill === true, (value) => patchView({ fill: value }))),
                      e(
                        "div",
                        { key: "actions", className: "d32-wave-menu-actions" },
                        e("button", { type: "button", onClick: () => screenshot() }, "截图"),
                        e(
                          "button",
                          {
                            type: "button",
                            onClick: () => {
                              props.onClear();
                              setMenuOpen(false);
                            },
                          },
                          "删除数据",
                        ),
                      ),
                    ]
                  : menuTab === "y"
                    ? [
                        menuRow(
                          "yd",
                          "小数位数",
                          waveSelect(String(view.yDecimals), ["0", "1", "2", "3", "4"], (value) => patchView({ yDecimals: Number(value) })),
                        ),
                        e(
                          "div",
                          { key: "channels", className: "d32-wave-menu-block" },
                          e("div", { className: "d32-wave-menu-sub" }, "隐藏通道"),
                          e(
                            "div",
                            { className: "d32-wave-menu-channels" },
                            Array.from({ length: channelCount }, (_, index) =>
                              e(
                                "label",
                                { key: "hide-" + String(index), className: "d32-wave-menu-check" },
                                checkbox((view.hidden ?? {})[index] === true, (value) => {
                                  const hidden = Object.assign({}, view.hidden ?? {});
                                  if (value) hidden[index] = true;
                                  else delete hidden[index];
                                  patchView({ hidden: hidden });
                                }),
                                "CH" + String(index + 1),
                              ),
                            ),
                          ),
                        ),
                      ]
                    : menuTab === "x"
                      ? [
                          menuRow("xh", "隐藏", checkbox(view.xHidden === true, (value) => patchView({ xHidden: value }))),
                          menuRow(
                            "xd",
                            "小数位数",
                            waveSelect(String(view.xDecimals), ["0", "1", "2", "3"], (value) => patchView({ xDecimals: Number(value) })),
                          ),
                          menuRow("xt", "使用时间轴", checkbox(view.useTimeline !== false, (value) => patchView({ useTimeline: value }))),
                        ]
                      : [
                          menuRow(
                            "lw",
                            "线宽",
                            waveSelect(String(view.lineWidth), ["1", "2", "3"], (value) => patchView({ lineWidth: Number(value) })),
                          ),
                          menuRow(
                            "fs",
                            "字号",
                            waveSelect(String(view.fontSize), ["9", "10", "11", "12", "13", "14"], (value) => patchView({ fontSize: Number(value) })),
                          ),
                          menuRow("grid", "网格", checkbox(view.grid !== false, (value) => patchView({ grid: value }))),
                        ],
              ),
            );
      const winNow = aimWindow();
      return e(
        "div",
        {
          ref: hostRef,
          className: "d32-wave",
          onPointerDown: onPanDown,
          onPointerMove: onPanMove,
          onPointerUp: onPanUp,
          onPointerCancel: onPanUp,
          style: { position: "relative", flex: "1 1 auto", minWidth: 0, minHeight: 0, overflow: "hidden", background: "#0b0f14" },
        },
        uplotApi === null || size.height < 40
          ? e("canvas", {
              ref: canvasRef,
              className: "d32-wave-canvas",
              style: { position: "absolute", left: 0, top: 0, width: "100%", height: "100%", display: "block" },
            })
          : null,
        e("div", {
          ref: uplotHostRef,
          className: "d32-wave-uplot",
          style: { position: "absolute", left: 0, top: 0, width: "100%", height: "100%" },
        }),
        extent === null || winNow === null
          ? null
          : (() => {
              const total = Math.max(1e-6, extent.t1 - extent.t0);
              const leftPct = ((winNow.t0 - extent.t0) / total) * 100;
              const widthPct = Math.max(0.5, ((winNow.t1 - winNow.t0) / total) * 100);
              const g = yExtentRef.current;
              const yTopPct = g === null || yWin === null ? 0 : Math.max(0, Math.min(100, ((g.y1 - yWin.y1) / Math.max(1e-6, g.y1 - g.y0)) * 100));
              const yHeightPct = g === null || yWin === null ? 100 : Math.max(4, Math.min(100, ((yWin.y1 - yWin.y0) / Math.max(1e-6, g.y1 - g.y0)) * 100));
              const q = quoteFrac;
              const plotNode = uplotRef.current;
              const box = plotRect();
              const qBand =
                q === null || extent === null
                  ? null
                  : (() => {
                      const total = Math.max(1e-6, extent.t1 - extent.t0);
                      return e(
                        "div",
                        {
                          className: "d32-wave-quote",
                          style: {
                            position: "absolute",
                            left: (box.left + box.width * q.a).toFixed(1) + "px",
                            top: box.top.toFixed(1) + "px",
                            width: Math.max(3, box.width * (q.b - q.a)).toFixed(1) + "px",
                            height: box.height.toFixed(1) + "px",
                            pointerEvents: "none",
                          },
                          title: "框选区域：点右上角按钮把这一段（数据 + 图）引用到对话",
                        },
                        e(
                          "button",
                          {
                            type: "button",
                            className: "d32-wave-quote-btn",
                            style: { pointerEvents: "auto" },
                            onClick: () => {
                              const from = extent.t0 + total * q.a;
                              const to = extent.t0 + total * q.b;
                              if (typeof props.onQuoteRange === "function") props.onQuoteRange({ from: from, to: to });
                              setQuoteFrac(null);
                            },
                          },
                          "引用到对话",
                        ),
                      );
                    })();
              return [
                qBand,
                e(
                  "div",
                  {
                    className: "d32-wave-brush",
                    onDoubleClick: () => setWinFrac({ a: 0, b: 1 }),
                    title: "拖两端缩放时间窗，拖中间平移，双击恢复跟随",
                  },
                  e("div", { className: "d32-wave-brush-track" }),
                  e("div", {
                    className: "d32-wave-brush-window",
                    style: { left: leftPct.toFixed(2) + "%", width: widthPct.toFixed(2) + "%" },
                    onPointerDown: (event) => startBrush(event, "move"),
                    onPointerMove: moveBrush,
                    onPointerUp: endBrush,
                    onPointerCancel: endBrush,
                  }),
                  e("div", {
                    className: "d32-wave-brush-handle",
                    style: { left: leftPct.toFixed(2) + "%" },
                    onPointerDown: (event) => startBrush(event, "l"),
                    onPointerMove: moveBrush,
                    onPointerUp: endBrush,
                    onPointerCancel: endBrush,
                  }),
                  e("div", {
                    className: "d32-wave-brush-handle",
                    style: { left: (leftPct + widthPct).toFixed(2) + "%" },
                    onPointerDown: (event) => startBrush(event, "r"),
                    onPointerMove: moveBrush,
                    onPointerUp: endBrush,
                    onPointerCancel: endBrush,
                  }),
                ),
                e(
                  "div",
                  {
                    className: "d32-wave-ybar",
                    ref: ybarRef,
                    onPointerDown: startYbar,
                    onPointerMove: moveYbar,
                    onPointerUp: endYbar,
                    onPointerCancel: endYbar,
                    title: "纵向位置：拖动平移 Y 窗口；Ctrl+滚轮缩放",
                  },
                  e("div", {
                    className: "d32-wave-ybar-window",
                    style: { top: yTopPct.toFixed(2) + "%", height: yHeightPct.toFixed(2) + "%" },
                  }),
                ),
              ];
            })(),
        menuOpen === true ? e("div", { className: "d32-wave-menu-shade", onClick: () => setMenuOpen(false) }) : null,
        e(
          "div",
          { className: "d32-wave-topright" },
          e("span", { className: "d32-wave-badge", "data-tone": statusTone }, statusText),
          e(
            "button",
            {
              type: "button",
              className: "d32-wave-gear",
              title: quoteFrac === null
                ? "点一下进入选区模式：之后在图上直接拖拽框选（也可以 Shift + 拖拽）"
                : "把框选的这段（数据 + 统计 + 图）引用到对话",
              "aria-label": "引用到对话",
              "aria-pressed": quoteMode === true ? "true" : "false",
              disabled: false,
              onClick: async () => {
                if (quoteFrac === null) {
                  setQuoteMode(true);
                  return;
                }
                const frac = quoteFrac;
                if (frac === null || extent === null) return;
                const total = Math.max(1e-6, extent.t1 - extent.t0);
                const from = Math.round(extent.t0 + total * frac.a);
                const to = Math.round(extent.t0 + total * frac.b);
                let summary = "波形区间 " + String(from) + "–" + String(to) + " ms";
                try {
                  const response = await callApi("GET", "wave/range?render=1&from=" + String(from) + "&to=" + String(to));
                  if (response.ok === true) {
                    const range = response.value.range;
                    const image = response.value.image;
                    const rows = ["通道区间 " + String(Math.round(range.to - range.from)) + " ms（" + String(range.points) + " 点）", "", "| 通道 | min | max | mean | rms |", "| --- | --- | --- | --- | --- |"];
                    for (const channel of range.channels) {
                      rows.push("| " + channel.name + " | " + String(channel.stats.min) + " | " + String(channel.stats.max) + " | " + String(channel.stats.mean) + " | " + String(channel.stats.rms) + " |");
                    }
                    if (image !== undefined && image !== null) rows.push("", "图：" + String(image.path));
                    summary = rows.join("\n");
                  }
                } catch (error) {
                  summary = "取数失败：" + String(error && error.message ? error.message : error);
                }
                window.dispatchEvent(new CustomEvent("dsh-wave-quote", { detail: { from: from, to: to, summary: summary } }));
                setQuoteFrac(null);
              },
            },
            icon("link"),
          ),
          e(
            "button",
            {
              type: "button",
              className: "d32-wave-gear",
              title: "画布设置",
              "aria-label": "画布设置",
              onClick: () => setMenuOpen((value) => value !== true),
            },
            icon("settings-gear"),
          ),
        ),
        menu,
      );
    }

    /**
     * 波形页底部的收发控制台（S295）。
     *
     * 通道事件里的行只有文本，没有方向字段；约定：以 "→" 开头的算发出去的，其余算收到的。
     * 这里不解析、不改写数据，只做三件事：滚动、开关 Rx/Tx、清空起点。
     */
    function WaveConsole(props) {
      const lines = props.lines ?? [];
      const [showRx, setShowRx] = React.useState(true);
      const [showTx, setShowTx] = React.useState(true);
      const [follow, setFollow] = React.useState(true);
      const [clearAt, setClearAt] = React.useState(0);
      const boxRef = React.useRef(null);
      /* 行一条一条地落：收到的行进队列，rAF 里按「积压的 1/12」投放，
         一次最多改一个 <pre> 文本节点（S350）。 */
      const queueRef = React.useRef([]);
      /* 首次挂载就把环里已有的行一次铺满：切回页签时不该再从头滚一遍（S355）。 */
      const initialLines = React.useRef(Array.isArray(props.lines) ? props.lines.slice(-400).map((line) => String(line)) : []);
      const shownRef = React.useRef(initialLines.current);
      const [shown, setShown] = React.useState(initialLines.current);
      const [visibleCount, setVisibleCount] = React.useState(0);
      const prevLinesRef = React.useRef(initialLines.current);

      React.useEffect(() => {
        /* 父组件给的是一段被截断的环（最多 400 行），长度会饱和，
           所以不能拿长度当游标：用「上一批的尾巴 == 这一批的开头」找重叠部分（S350）。 */
        const next = lines.map((line) => String(line));
        const prev = prevLinesRef.current;
        let overlap = 0;
        const limit = Math.min(prev.length, next.length);
        for (let size = limit; size > 0; size -= 1) {
          let same = true;
          for (let index = 0; index < size; index += 1) {
            if (prev[prev.length - size + index] !== next[index]) {
              same = false;
              break;
            }
          }
          if (same === true) {
            overlap = size;
            break;
          }
        }
        prevLinesRef.current = next;
        const fresh = [];
        for (let index = overlap; index < next.length; index += 1) {
          const text = next[index];
          const isTx = text.startsWith("→");
          if (isTx ? showTx !== true : showRx !== true) continue;
          fresh.push(text);
        }
        if (fresh.length > 0) {
          queueRef.current = queueRef.current.concat(fresh);
          setVisibleCount((previous) => previous + fresh.length);
        }
      }, [lines, showRx, showTx]);

      React.useEffect(() => {
        /* 清空只是把游标推到末尾：已画的与排队的都丢掉。 */
        queueRef.current = [];
        shownRef.current = [];
        setShown([]);
        setVisibleCount(0);
      }, [clearAt]);

      React.useEffect(() => {
        let raf = 0;
        const tick = () => {
          const queue = queueRef.current;
          if (queue.length > 0) {
            /* 积压越多，每帧投放越多：约 12 帧内排空，不越积越久。 */
            const take = Math.min(queue.length, Math.max(1, Math.round(queue.length / 12)));
            const add = queue.splice(0, take);
            const merged = shownRef.current.concat(add);
            const capped = merged.length > 200 ? merged.slice(merged.length - 200) : merged;
            shownRef.current = capped;
            setShown(capped);
          }
          raf = window.requestAnimationFrame(tick);
        };
        raf = window.requestAnimationFrame(tick);
        return () => window.cancelAnimationFrame(raf);
      }, []);

      React.useEffect(() => {
        if (follow !== true) return;
        const box = boxRef.current;
        if (box === null) return;
        box.scrollTop = box.scrollHeight;
      }, [shown, follow]);
      const toggle = (value, setter) => () => setter(value !== true);
      return e(
        "div",
        {
          key: "wave-console",
          style: { display: "flex", flexDirection: "column", minHeight: 0, flex: "1 1 auto", borderTop: "1px solid var(--d32-line)" },
        },
        e(
          "div",
          {
            key: "bar",
            style: {
              flex: "0 0 24px",
              display: "flex",
              alignItems: "center",
              gap: "8px",
              padding: "0 8px",
              borderBottom: "1px solid color-mix(in srgb, currentColor 10%, transparent)",
              fontSize: "11px",
              fontFamily: D32_FONT_CODE,
              color: "var(--d32-text-3)",
            },
          },
          e(
            "button",
            { type: "button", className: "d32-tb-btn", title: "清空控制台（不动波形数据）", onClick: () => setClearAt(lines.length) },
            "🗑",
          ),
          e("span", { className: "d32-tb-label" }, String(visibleCount + queueRef.current.length) + " 行 / " + String(props.capacity ?? 50000) + " 帧"),
          e("span", { style: { flex: "1 1 auto" } }),
          e(
            "button",
            { type: "button", className: "d32-tb-btn", "data-on": showRx ? "1" : "0", title: "显示收到的行", onClick: toggle(showRx, setShowRx) },
            "Rx",
          ),
          e(
            "button",
            { type: "button", className: "d32-tb-btn", "data-on": showTx ? "1" : "0", title: "显示发出去的行（→ 开头）", onClick: toggle(showTx, setShowTx) },
            "Tx",
          ),
          e(
            "button",
            { type: "button", className: "d32-tb-btn", "data-on": follow ? "1" : "0", title: "自动滚到最新一行", onClick: toggle(follow, setFollow) },
            "跟随",
          ),
          e("span", { className: "d32-tb-text" }, "UTF-8"),
        ),
        e(
          "div",
          {
            key: "body",
            ref: boxRef,
            className: "d32-wave-console",
            style: { flex: "1 1 auto", minHeight: "0", overflowY: "auto" },
            style: {
              flex: "1 1 auto",
              minHeight: 0,
              overflow: "auto",
              padding: "4px 8px",
              fontFamily: D32_FONT_CODE,
              fontSize: "12px",
              lineHeight: "1.45",
            },
          },
          shown.length === 0
            ? e("div", { style: { opacity: 0.45 } }, props.emptyHint ?? "暂无收发数据")
            : e(
                "pre",
                {
                  style: {
                    margin: 0,
                    whiteSpace: "pre-wrap",
                    wordBreak: "break-all",
                    color: "var(--d32-text)",
                    fontSize: "12px",
                    lineHeight: "1.45",
                  },
                },
                shown.join("\n"),
              ),
        ),
      );
    }

    /** 底栏通道工具栏（S292）：第一行采样与画布参数，第二行发送。 */
    function WaveToolbar(props) {
  /* 诊断文字（S344）：每秒重算一次「多久没事件」，冻结时也能看出来。 */
  const diag = props.diag ?? { serverProtocol: "", down: 0, lastAt: 0 };
  const ageSeconds = diag.lastAt > 0 ? Math.round((Date.now() - diag.lastAt) / 100) / 10 : -1;
  const stale = ageSeconds < 0 || ageSeconds > 3;
  const mismatch = diag.serverProtocol !== "" && String(props.protocol ?? "") !== diag.serverProtocol;
  const diagText =
    "流 " + String(props.status ?? "-") + " · 服务端 " + (diag.serverProtocol === "" ? "?" : diag.serverProtocol) +
    " · 断开 " + String(diag.down) + " · " + (ageSeconds < 0 ? "无事件" : String(ageSeconds) + "s 前");
  const [, forceDiagTick] = React.useState(0);
  React.useEffect(() => {
    const timer = window.setInterval(() => forceDiagTick((value) => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);
      const cfg = props.cfg;
      const view = props.view;
      const patch = (next) => props.setCfg(next);
      const patchView = (next) => props.onView(next);
      const [draft, setDraft] = useState("");
      const [note, setNote] = useState("");
      const send = async () => {
        const suffix = cfg.newline === "crlf" ? "\r\n" : cfg.newline === "lf" ? "\n" : "";
        setNote("发送中…");
        let message = "";
        if (cfg.encoding === "hex") {
          /* HEX 模式：看着像十六进制就按十六进制发，否则把原文编成字节再发。 */
          const compact = draft.replace(/[\s:]/gu, "");
          const looksHex = compact !== "" && /^[0-9a-fA-F]+$/u.test(compact) && compact.length % 2 === 0;
          message = await sendSerialLine(looksHex ? compact : utf8TextToHex(draft), { hex: true });
        } else {
          message = await sendSerialLine(draft + suffix);
        }
        setNote(message);
        if (String(message).startsWith("已发送")) setDraft("");
      };
      const capacity = Math.max(1, Math.round(Number(cfg.capacity) || 50000));
      const used = Number(props.frameCount) || 0;
      const ratio = Math.min(1, used / capacity);
      return e(
        "div",
        { className: "d32-wave-toolbar", style: { flex: "0 0 auto" } },
        e(
          "div",
          { className: "d32-wave-toolbar-row" },
          mismatch === true || diag.down > 0 || (status === "live" && stale === true)
            ? e(
                "span",
                {
                  key: "diag",
                  className: "d32-wave-diag" + (mismatch === true ? " err" : stale === true ? " warn" : ""),
                  title: "数据流状态：是否在推、服务端按哪个协议解码、断开过几次、最后一条事件多久前",
                },
                diagText,
              )
            : null,
          e(
            "button",
            {
              type: "button",
              className: "d32-wave-tb-btn",
              title: props.consoleOpen === true ? "收起收发控制台" : "展开收发控制台",
              onClick: () => {
                if (typeof props.onToggleConsole === "function") props.onToggleConsole();
              },
            },
            props.consoleOpen === true ? "▾" : "▴",
          ),
          e("span", { className: "d32-wave-tb-label" }, "窗口"),
          waveSelect(
            String(cfg.windowMs),
            [
              { value: "2000", label: "2 s" },
              { value: "5000", label: "5 s" },
              { value: "10000", label: "10 s" },
              { value: "30000", label: "30 s" },
              { value: "0", label: "全部" },
            ],
            (value) => patch({ windowMs: Number(value) }),
            { className: "d32-wave-tb-select", title: "横轴显示最近多长时间" },
          ),
          e("span", { className: "d32-wave-tb-sep" }),
          e(
            "div",
            { className: "d32-wave-progress", title: String(used) + " / " + String(capacity) + " 帧" },
            e("div", { className: "d32-wave-progress-fill", style: { width: (ratio * 100).toFixed(1) + "%" } }),
            e(
              "span",
              { className: "d32-wave-progress-text" },
              String(used) + " / " + String(capacity) + " · " + (props.paused === true ? "暂停" : String(props.rate ?? 0) + " Hz") +
                (Number(props.dropped ?? 0) > 0 ? " · 丢弃 " + String(props.dropped) : ""),
            ),
          ),
          e("span", { className: "d32-wave-tb-sep" }),
          e(
            "button",
            {
              type: "button",
              className: "d32-wave-tb-btn",
              title: "收发编码：按它换算发送内容，控制台里已有的行也跟着换一种写法",
              onClick: () => patch({ encoding: cfg.encoding === "utf8" ? "hex" : "utf8" }),
            },
            cfg.encoding === "utf8" ? "UTF-8" : "HEX",
          ),
          e("button", { type: "button", className: "d32-wave-tb-btn", title: "清空画布数据", onClick: () => props.onClear() }, "清空"),
          typeof props.rangeNote === "string" && props.rangeNote !== "" ? e("span", { className: "d32-wave-tb-note" }, props.rangeNote) : null,
          e("span", { className: "d32-wave-tb-sep" }),
          e(
            "button",
            {
              type: "button",
              className: "d32-wave-tb-btn",
              title: "画布字号减一",
              onClick: () => patchView({ fontSize: Math.max(9, Number(view.fontSize) - 1) }),
            },
            "A-",
          ),
          e(
            "button",
            {
              type: "button",
              className: "d32-wave-tb-btn",
              title: "画布字号加一",
              onClick: () => patchView({ fontSize: Math.min(16, Number(view.fontSize) + 1) }),
            },
            "A+",
          ),
          e("span", { className: "d32-wave-tb-hint" }, (view.kind === "spectrum" ? "频谱" : "波形") + " · " + String(cfg.protocol)),
        ),
        e(
          "div",
          { className: "d32-wave-toolbar-row" },
          waveSelect(
            cfg.newline,
            [
              { value: "lf", label: "\\n" },
              { value: "crlf", label: "\\r\\n" },
              { value: "none", label: "无换行" },
            ],
            (value) => patch({ newline: value }),
            { className: "d32-wave-tb-select", title: "发送时追加的换行" },
          ),
          e("input", {
            value: draft,
            placeholder: cfg.encoding === "hex" ? "十六进制或原文都行，例如 48 65 或 hello" : "输入一行，Ctrl+Enter 发送",
            className: "d32-wave-tb-input d32-wave-tb-text",
            onChange: (event) => setDraft(event.target.value),
            onKeyDown: (event) => {
              if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                event.preventDefault();
                send();
              }
            },
          }),
          e(
            "button",
            { type: "button", className: "d32-wave-tb-btn d32-wave-tb-send", title: "发送（Ctrl+Enter）", onClick: send },
            "发送 (S)",
          ),
          note === "" ? null : e("span", { className: "d32-wave-tb-hint", title: note }, note),
        ),
      );
    }

    function Channels(props) {
      /* S354：把某段时间（数据 + 统计 + 图）发到主对话。整窗由按钮触发，图上框选由画布回调触发。 */
      const [rangeNote, setRangeNote] = React.useState("");
      const sendRangeToChat = async (bounds) => {
        const sessionId = chatSessionId;
        if (typeof sessionId !== "string" || sessionId === "") {
          setRangeNote("还没拿到会话 id：先把「对话」页签点一下");
          return;
        }
        const picked = bounds === undefined || bounds === null ? null : bounds;
        setRangeNote("取数中…");
        const query =
          "wave/range?render=1&maxPoints=2000&maxTotalPoints=6000" +
          (picked === null
            ? ""
            : "&from=" + String(Math.round(picked.from)) + "&to=" + String(Math.round(picked.to)));
        const response = await callApi("GET", query);
        if (response.ok !== true) {
          setRangeNote(String(response.error || "取数失败"));
          return;
        }
        const range = response.value.range;
        const image = response.value.image;
        const lines = [
          "**通道区间**  " + String(Math.round(range.to - range.from)) + " ms（" + String(range.points) + " 点 / 原始 " + String(range.rawPoints) + "）" + (picked === null ? " · 整窗" : " · 图上框选"),
          "",
          "| 通道 | min | max | mean | rms |",
          "| --- | --- | --- | --- | --- |",
        ];
        for (const channel of range.channels) {
          lines.push(
            "| " + channel.name + " | " + String(channel.stats.min) + " | " + String(channel.stats.max) + " | " + String(channel.stats.mean) + " | " + String(channel.stats.rms) + " |",
          );
        }
        if (image !== undefined && image !== null) lines.push("", "图：" + String(image.path));
        const sent = await callApi("POST", "chat/send", { sessionId: sessionId, text: lines.join("\n") });
        setRangeNote(sent.ok === true ? "已发到对话" : String(sent.error || "发送失败"));
      };
      const [view, setView] = useState({});
      /* 内核（S251）：进这个视图就开始加载，失败自动重试一次；状态放到底部状态条，
         点一下可以手动再试。 */
      const [kernel, setKernel] = useState("loading");
      const [kernelNote, setKernelNote] = useState("");
      const warmKernel = useCallback(() => {
        let alive = true;
        setKernel("loading");
        const attempt = (left) => {
          loadCm6()
            .then(() => {
              if (alive === false) return;
              setKernel("ready");
              setKernelNote("");
            })
            .catch((error) => {
              if (alive === false) return;
              if (left > 0) {
                window.setTimeout(() => attempt(left - 1), 1200);
                return;
              }
              setKernel("failed");
              setKernelNote(error && error.message ? error.message : "加载失败");
            });
        };
        attempt(1);
        return () => {
          alive = false;
        };
      }, []);
      useEffect(() => warmKernel(), [warmKernel]);
      /* 页签状态提升到 DebugConsole（S223）：左侧导航写在页面外壳里，内容区只负责渲染当前页。 */
      const tab = props.tab;
      const setTab = props.setTab;
      useEffect(() => {
        if (typeof props.focusFailures === "number" && props.focusFailures > 0) setTab("channels");
      }, [props.focusFailures]);
      const debugInfo = useDebugStatus(5000);
      const [touchMessage, setTouchMessage] = useState("");
      const touchSession = async () => {
        const result = await callApi("POST", "debug/touch", {});
        if (!result.ok) setTouchMessage(result.error);
        else {
          setTouchMessage("已续期，剩余 " + String(Math.ceil(Number(result.value?.debug?.remainingMs ?? 0) / 1000)) + " s");
          debugInfo.reload();
        }
      };
      const closeSession = async () => {
        const result = await callApi("POST", "debug/stop", {});
        if (!result.ok) {
          setTouchMessage("关闭失败：" + result.error);
          return "关闭失败：" + result.error;
        }
        const debug = result.value?.debug ?? {};
        const note = debug.stopped === true ? "已关闭会话，探针已释放" : String(debug.message ?? "本来就没有会话");
        setTouchMessage(note);
        debugInfo.reload();
        return note;
      };
      const taps = useChannelTaps(3000);
      const serialState = useSerialState(4000);
      /* 波形页要靠常驻通道才有「行」可看（S297）：串口一开就把 serial tap 打开，只开一次。 */
      const serialTapArmedRef = React.useRef(false);
      useEffect(() => {
        const open = serialState.serial !== null && serialState.serial.open === true;
        if (open !== true) {
          serialTapArmedRef.current = false;
          return;
        }
        if (serialTapArmedRef.current === true) return;
        const tap = taps.channels.find((item) => item.name === "serial");
        if (tap === undefined) return;
        serialTapArmedRef.current = true;
        if (tap.active !== true) taps.toggle("serial", true);
      }, [serialState.serial, taps.channels]);
      const recording = useWatchRecording(3000);
      const tapOf = (key) => taps.channels.find((item) => item.name === key);
      const tails = collectChannelTails(props.events);
      /* 工程目录：面板选过就用选的，否则跟当前调试会话，最后退到工作区里的第一个工程（S82/S84）。 */
      const projectDir = typeof props.projectDir === "string" && props.projectDir !== ""
        ? props.projectDir
        : (debugInfo.debug?.projectDir !== undefined && debugInfo.debug?.projectDir !== null && debugInfo.debug.projectDir !== ""
          ? debugInfo.debug.projectDir
          : (typeof props.fallbackProjectDir === "string" ? props.fallbackProjectDir : ""));
      const setStateFor = (key, patch) => {
        setView((previous) => {
          const next = Object.assign({}, previous);
          next[key] = Object.assign({}, previous[key] ?? {}, patch);
          return next;
        });
      };
      /* 未读失败角标（S65）：停在别的标签时也能看见又有几条失败。 */
      const failCount = props.events.filter((item) => item.status === "fail").length;
      const [failSeen, setFailSeen] = useState(0);
      useEffect(() => {
        if (tab === "channels" || tab === "faults") setFailSeen(failCount);
      }, [tab, failCount]);
      const unseenFails = Math.max(0, failCount - failSeen);
      const stack = (key, items) =>
        e("div", { key: key, className: "d32-stack", style: { display: "flex", flexDirection: "column", gap: "14px", minWidth: 0 } }, items);
      /* 只有一页：人在这个插件里真正要看的是硬件上的实时输出与「现在能不能干活」，其余内容对话里已经有。 */
      const files = useFiles(projectDir);
      const ACTIVITY_KEY = "dsh-stm32:activity";
      const [activity, setActivity] = useState(() => {
        try {
          const saved = window.localStorage.getItem(ACTIVITY_KEY);
          if (saved === "files" || saved === "status" || saved === "channels" || saved === "watch") return saved;
        } catch (error) {
          /* 隐私模式下读不到就回默认 */
        }
        return "files";
      });
      useEffect(() => {
        try {
          window.localStorage.setItem(ACTIVITY_KEY, activity);
        } catch (error) {
          /* 存不下就算了，不影响使用 */
        }
      }, [activity]);
      /* 通道工作台（S292）：配置、画布、工具栏共用一份参数；Δt 防抖后再重连数据流。 */
      const [waveCfg, setWaveCfg] = useState(WAVE_DEFAULTS);
      const [waveDt, setWaveDt] = useState(WAVE_DEFAULTS.dt);
      const [waveView, setWaveView] = useState({
        kind: "wave",
        yDecimals: 2,
        xDecimals: 0,
        xHidden: false,
        useTimeline: true,
        fill: false,
        lineWidth: 1,
        fontSize: 11,
        grid: true,
        hidden: {},
      });
      /* 视图状态按工程记在本机（S331）：切走再回来，滑块窗口、Y 窗、自适应都还在。 */
      const waveViewKey = "dsh-stm32:wave-view:" + String(projectDir);
      /* 先恢复、后落盘：两段 effect 同帧执行，顺序反了就会把存档覆盖成默认值（S331）。 */
      const waveViewRestoredRef = React.useRef(false);
      useEffect(() => {
        try {
          const raw = window.localStorage.getItem(waveViewKey);
          if (typeof raw !== "string" || raw === "") return;
          const saved = JSON.parse(raw);
          if (saved !== null && typeof saved === "object") setWaveView((previous) => Object.assign({}, previous, saved));
        } catch (error) {
          /* 存档坏了就当没有，不因为一段坏 JSON 打不开面板。 */
        }
        window.setTimeout(() => { waveViewRestoredRef.current = true; }, 0);
      }, [waveViewKey]);
      useEffect(() => {
        if (waveViewRestoredRef.current !== true) return;
        try {
          window.localStorage.setItem(waveViewKey, JSON.stringify(waveView));
        } catch (error) {
          /* 存不下就算了：视图状态丢了不影响采数。 */
        }
      }, [waveViewKey, waveView]);
      const waveDtTimer = React.useRef(null);
      const updateWaveCfg = useCallback((next) => {
        setWaveCfg((previous) => {
          const merged = Object.assign({}, previous, next);
          if (next !== null && typeof next === "object" && typeof next.dt === "number" && Number.isFinite(next.dt) && next.dt !== previous.dt) {
            if (waveDtTimer.current !== null) window.clearTimeout(waveDtTimer.current);
            waveDtTimer.current = window.setTimeout(() => {
              setWaveDt(Math.max(10, Math.round(next.dt)));
              waveDtTimer.current = null;
            }, 320);
          }
          return merged;
        });
      }, []);
      const updateWaveView = useCallback((next) => {
        setWaveView((previous) => Object.assign({}, previous, next));
      }, []);
      const wave = useWaveStream({
        active: activity === "channels",
        source: waveCfg.source,
        protocol: waveCfg.protocol,
        dt: waveDt,
        capacity: waveCfg.capacity,
      });
      const toggleWaveChannel = (index) => {
        setWaveView((previous) => {
          const hidden = Object.assign({}, previous.hidden ?? {});
          if (hidden[index] === true) delete hidden[index];
          else hidden[index] = true;
          return Object.assign({}, previous, { hidden: hidden });
        });
      };
      const clearWave = () => {
        wave.reset();
      };
      const shellRef = React.useRef(null);
      const hostRect = useHostRect(shellRef);
      useEffect(() => {
        const node = shellRef.current;
        if (node === null || node === undefined || hostRect === null) return;
        // 坐标系与尺寸都自己写，且带 important：样式表里的 !important 会压过普通内联样式（S255.2）。
        const put = (name, value) => {
          node.style.setProperty(name, value, "important");
        };
        put("position", "fixed");
        put("z-index", "7");
        put("margin", "0");
        put("max-height", "none");
        put("min-height", "0");
        put("overflow", "hidden");
        // 尺寸按视口收口：宿主的会话区可能比可视区域更宽更高（右边有侧栏、下面有输入框），
        // 照着它的矩形铺会有一部分跑到屏幕外面（S258）。只借它的左上边界，右/下都贴视口边，
        // 左边不能从 0 起——那是宿主的侧栏，占了就把它盖住（S259）。
        const leftEdge = Math.max(0, Math.round(hostRect.left));
        const topEdge = Math.max(0, Math.round(hostRect.top));
        const width = Math.max(0, Math.round(window.innerWidth - leftEdge));
        const height = Math.max(0, Math.round(window.innerHeight - topEdge));
        // fixed 的坐标原点是最近的带 transform 的祖先，不是视口：先归零量一次，再补差值（S255.1）。
        put("left", "0px");
        put("top", "0px");
        const box = node.getBoundingClientRect();
        put("left", Math.round(leftEdge - box.left) + "px");
        put("top", Math.round(topEdge - box.top) + "px");
        put("width", width + "px");
        put("height", height + "px");
      }, [hostRect]);
      const fitHeight = useFitHeight(shellRef);
      const chatSessionId = useChatSessionId(shellRef);
      /* 草稿跟着会话走（S252）：换会话换草稿，切视图或刷新都不丢。 */
      const [chatDraft, setChatDraft] = useState("");
      const [chatQuotes, setChatQuotes] = React.useState([]);
      /* S355：波形页的「引用到对话」走同一条引用通道，产出与代码引用一样的可删除芯片。 */
      React.useEffect(() => {
        const onWaveQuote = (event) => {
          const detail = event !== null && event.detail !== undefined ? event.detail : {};
          const from = Number(detail.from);
          const to = Number(detail.to);
          if (!Number.isFinite(from) || !Number.isFinite(to)) return;
          setChatQuotes((previous) =>
            previous.concat([
              {
                path: "wave:" + String(Math.round(from)) + "-" + String(Math.round(to)),
                name: "波形 " + String(Math.round(from)) + "–" + String(Math.round(to)) + " ms",
                from: 0,
                to: 0,
                text: String(detail.summary ?? ""),
                context: String(detail.summary ?? ""),
                sha: "",
              },
            ]),
          );
        };
        window.addEventListener("dsh-wave-quote", onWaveQuote);
        return () => window.removeEventListener("dsh-wave-quote", onWaveQuote);
      }, []);
      /* 选区只读直答（S279 → S282）：一问一答存成一条会话，按工程留在本机，
         关掉面板再回来还能接着问；不进主对话历史，也不碰文件。 */
      const projectDirKey = typeof (files === null || files === undefined ? "" : files.projectDir) === "string" ? files.projectDir : "";
      const [assistThreads, setAssistThreads] = React.useState([]);
      const [assistActiveId, setAssistActiveId] = React.useState("");
      const [assistLive, setAssistLive] = React.useState({ question: "", error: "", loading: false });
      const [rightMode, setRightMode] = React.useState(() => readRightMode());
      React.useEffect(() => {
        const stored = readAssistThreads(projectDirKey);
        setAssistThreads(stored);
        setAssistActiveId(stored.length > 0 ? String(stored[0].id) : "");
      }, [projectDirKey]);
      React.useEffect(() => {
        writeRightMode(rightMode);
      }, [rightMode]);
      const assistThread = assistThreads.find((item) => String(item.id) === assistActiveId) ?? null;
      const chatDraftRef = React.useRef("");
      chatDraftRef.current = chatDraft;
      useEffect(() => {
        const stored = readChatDraft(chatSessionId);
        setChatDraft(stored);
        chatDraftRef.current = stored;
      }, [chatSessionId]);
      /* 两边都能改（S270）：宿主输入框被本视图隐藏，但它是同一份草稿的第二个窗口，
         谁在打字谁算数，另一边 250 ms 内跟上。推送入口只有下面这个 updateChatDraft。 */
      const pushComposer = useComposerBridge(shellRef, (inherited) => {
        setChatDraft(inherited);
        chatDraftRef.current = inherited;
        writeChatDraft(chatSessionId, inherited);
      }, () => (chatDraftRef === null || chatDraftRef === undefined ? "" : chatDraftRef.current), chatSessionId);
      const updateChatDraft = React.useCallback(
        (text) => {
          const next = String(text ?? "");
          setChatDraft(next);
          chatDraftRef.current = next;
          writeChatDraft(chatSessionId, next);
        },
        [chatSessionId],
      );
      const wb = useWbLayout(shellRef);
      const [activeChannel, setActiveChannel] = useState("serial");
      /* 波形页底栏：控制台展开（320px）或只留工具栏（62px）。 */
      const [waveConsoleOpen, setWaveConsoleOpen] = useState(true);
      /* 底栏高度可拖（S296）：默认 320，按工程记住，收起时不动它。 */
      const [waveDockH, setWaveDockH] = useState(() => {
        const raw = window.localStorage.getItem("dsh-stm32:wave-dock-h:" + String(projectDirKey));
        const value = Number(raw);
        return Number.isFinite(value) && value >= 62 ? Math.round(value) : 320;
      });
      const startWaveResize = (event) => {
        event.preventDefault();
        const origin = event.clientY;
        const start = waveDockH;
        const apply = (next) => {
          const capped = Math.min(Math.round(window.innerHeight * 0.8), Math.max(62, next));
          setWaveDockH(capped);
          window.localStorage.setItem("dsh-stm32:wave-dock-h:" + String(projectDirKey), String(capped));
        };
        const onMove = (moveEvent) => apply(start - (moveEvent.clientY - origin));
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      };
      /* 编辑器光标（S249）：状态条显示"第几行 / 第几列"。 */
      const [cursorText, setCursorText] = useState("");
      const lastBuild = props.events.filter((item) => item.kind === "stm32_build" && item.status === "ok").slice(-1)[0];
      const projectName = projectDir === "" ? "跟随会话" : projectDir.replace(/\\/gu, "/").split("/").filter((part) => part !== "").slice(-1)[0];
      const body = [
        e(SessionCard, { key: "session", debug: debugInfo.debug, error: debugInfo.error, onTouch: touchSession, touchMessage: touchMessage, onClose: closeSession }),
        e(ProbeCard, { key: "probe-card" }),
        e(ProjectStatusCard, { key: "project-card", projectDir: projectDir, events: props.events }),
        e(ChannelStatusCard, {
          key: "channel-card",
          serial: serialState.serial,
          taps: taps.channels,
          onOpenChannels: () => {
            setActivity("channels");
            setWaveConsoleOpen(true);
          },
        }),
      ];
      const channelBlock = (def) =>
          e(ChannelBlock, {
            key: def.key,
            label: def.label,
            channelKey: def.key,
            lines: tails[def.key],
            state: view[def.key] ?? {},
            tap: tapOf(def.key),
            onSend: def.key === "serial" ? sendSerialLine : undefined,
            onToggleTap: (on) => taps.toggle(def.key, on),
            onTogglePause: () =>
              setStateFor(def.key, { pauseAt: typeof (view[def.key] ?? {}).pauseAt === "number" ? undefined : tails[def.key].length }),
            onClear: () => setStateFor(def.key, { clearAt: tails[def.key].length, pauseAt: undefined }),
          });
      const projectControl = e(
        "select",
        {
          value: props.projectOverride ?? "",
          title: "选工程：文件树、串口、构建与产物都跟着切；留空跟当前调试会话",
          style: {
            fontSize: "11px",
            padding: "1px 4px",
            maxWidth: "240px",
            background: "var(--d32-panel)",
            border: D32_HAIR,
            color: "inherit",
            fontFamily: D32_FONT_CODE,
          },
          onChange: (event) => props.onProjectChange(event.target.value),
        },
        [e("option", { key: "auto", value: "" }, "工程：跟随会话")].concat(
          (props.projects ?? []).map((item) =>
            e("option", { key: item.dir, value: item.dir }, (item.exists === false ? "（缺失）" : "") + item.name),
          ),
        ),
      );
      const sideTitle =
        activity === "channels"
          ? "通道配置"
          : activity === "files"
            ? "工程文件"
            : activity === "status"
              ? "状态"
              : activity === "watch"
                ? "监视"
                : activity === "debug"
                  ? "调试"
                  : "会话";
      const sideContent =
        activity === "channels"
          ? e(WaveConfig, {
              key: "wave-config",
              cfg: waveCfg,
              setCfg: updateWaveCfg,
              serial: serialState.serial,
              onSerialChanged: serialState.reload,
              footer: e(WaveChannelList, {
                key: "channels",
                count: wave.channelCount,
                lastRow: wave.lastRow,
                hidden: waveView.hidden ?? {},
                decimals: waveView.yDecimals,
                onToggle: toggleWaveChannel,
              }),
            })
          : activity === "debug"
          ? e(DebugPage, { key: "debug-page", projectDir: projectDir })
          : activity === "files"
          ? e(FileTree, { key: "tree", files: files.list, error: files.error, current: files.current, onOpen: files.openFile })
          : activity === "watch"
          ? e(WatchPanel, { key: "watch-panel" })
          : activity === "status"
            ? stack("status", body)
            : stack("session", [
                e(SessionCard, {
                  key: "session",
                  debug: debugInfo.debug,
                  error: debugInfo.error,
                  onTouch: touchSession,
                  touchMessage: touchMessage,
                  onClose: closeSession,
                }),
                e("div", { key: "note", style: { opacity: 0.62, fontSize: "12px", lineHeight: 1.7 } }, "宿主会话服务接入中。"),
                e(HostProbe, { key: "probe" }),
              ]);
      const failCountFromEvents = failCount;
      return e(
        "div",
        {
          className: "d32-app",
          ref: shellRef,
          style: {
            display: "flex",
            flexDirection: "column",
            flex: "1 1 auto",
            minWidth: 0,
            width: "100%",
            height: "100%",
            maxHeight: fitHeight > 0 ? String(fitHeight) + "px" : "none",
            minHeight: "320px",

            background: "var(--d32-bg)",
            border: D32_HAIR,
          },
        },
        e(TitleBar, {
          key: "titlebar",
          versionText: "",
          versionTitle: "",
          projectControl: projectControl,
        }),
        e(
          "div",
          {
            key: "body",
            className: "d32-workbench",
            style: { display: "flex", flexDirection: "row", flex: "1 1 auto", minHeight: 0, minWidth: 0 },
          },
          e(ActivityBar, {
            key: "activity",
            active: activity,
            onPick: (key) => {
              // 这三个按钮只切左栏内容，不去动右栏的理由：右栏是自己开合的面板，
              // 点一下文件就把它收起来，等于每换一次视图都要重开一次（S252.4）。
              if (key === "channels") {
                setActivity("channels");
                setWaveConsoleOpen(true);
                return;
              }
              setActivity(key);
            },
            items: [
              { key: "files", label: "文件", title: "工程文件", icon: "files" },
              { key: "status", label: "状态", title: "连接、会话、探针、构建", icon: "pulse" },
              { key: "channels", label: "通道", title: "串口波形工作台：配置、画布、发送", icon: "pulse" },
              { key: "debug", label: "调试", title: "构建、调试、烧录", icon: "debug" },
            ],
          }),
          e(
            "div",
            {
              key: "side",
              className: "d32-sidebar",
              style: {
                flex: "0 0 var(--d32-w-sidebar, 300px)",
                flexShrink: 0,
                width: "var(--d32-w-sidebar, 300px)",
                minWidth: 0,
                maxWidth: "var(--d32-w-sidebar, 300px)",
                display: "flex",
                flexDirection: "column",
                overflow: "hidden",
              },
            },
            e(
              "div",
              {
                key: "head",
                className: "d32-pane-head",
                style: Object.assign({}, D32_LABEL_MONO, {
                  flex: "0 0 30px",
                  display: "flex",
                  alignItems: "center",
                  padding: "0 12px",
                  borderBottom: D32_HAIR,
                  opacity: 0.8,
                }),
              },
              sideTitle,
            ),
            e(
              "div",
              {
                key: "content",
                className: "d32-sidebar-body",
                style: { flex: "1 1 auto", minHeight: 0, overflow: "auto", overflowX: "auto", padding: "10px 12px" },
              },
              sideContent,
            ),
          ),
          e(WbResizer, {
            key: "resize-side",
            title: "拖动改侧栏宽度",
            onPointerDown: wb.startDrag("sidebar", "x", WB_LIMITS.sidebar[0], WB_LIMITS.sidebar[1]),
          }),
          e(
            "div",
            {
              key: "editor",
              className: "d32-editor",
              style: { flex: "1 1 auto", minWidth: 0, display: "flex", flexDirection: "column", minHeight: 0, position: "relative" },
              onClick: (event) => {
                if (activity !== "debug") return;
                const gutter = event.target instanceof Element ? event.target.closest(".cm-gutterElement") : null;
                if (gutter === null) return;
                const line = Number(gutter.textContent);
                const current = files.current;
                if (!Number.isInteger(line) || line <= 0 || typeof current !== "string" || current === "") return;
                window.dispatchEvent(new CustomEvent("d32-debug-event", { detail: { cmd: "break", loc: current + ":" + String(line) } }));
              },
            },
            [
            activity === "channels"
              ? e(WaveCanvas, { viewKey: waveViewKey,
                  key: "wave",
                  getData: wave.getData,
                  channelCount: wave.channelCount,
                  status: wave.status,
                  rate: wave.rate,
                  paused: wave.paused,
                  protocol: waveCfg.protocol,
                  dt: waveDt,
                  /* RTT 不占串口：来源不是串口时不做「串口开着却没数据」的推断（S311）。 */
                  serialOpen: waveCfg.source !== "rtt" && serialState.serial !== null && serialState.serial.open === true,
                windowMs: waveCfg.windowMs,
                  packetCount: wave.packetCount,
                  lineCount: (wave.streamLines.length > 0 ? wave.streamLines.length : (tails.serial ?? []).length),
                  view: waveView,
                  onView: updateWaveView,
                  onToggleChannel: toggleWaveChannel,
                  onClear: clearWave,
                  onQuoteRange: (bounds) => void sendRangeToChat(bounds),
                })
              : [
            e(DebugToolbar, { key: "debug-toolbar", visible: activity === "debug" }),
            e(EditorTabs, {
              key: "tabs",
              open: files.open,
              current: files.current,
              dirty: files.dirtyFiles,
              onPick: files.pickFile,
              onClose: files.closeFile,
            }),
            e(
              "div",
              {
                key: "crumb",
                className: "d32-crumb",
                style: {
                  flex: "0 0 22px",
                  display: "flex",
                  alignItems: "center",
                  padding: "0 12px",
                  borderBottom: D32_HAIR,
                  fontFamily: D32_FONT_CODE,
                  fontSize: "11px",
                  opacity: 0.55,
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                },
              },
              e(
                "span",
                { style: { flex: "1 1 auto", overflow: "hidden", textOverflow: "ellipsis" } },
                (files.current === "" ? "—" : files.current) + (files.dirtyFiles.indexOf(files.current) >= 0 ? " ●" : ""),
              ),
              files.note === ""
                ? null
                : e(
                    "span",
                    { style: { flex: "0 1 auto", maxWidth: "42%", overflow: "hidden", textOverflow: "ellipsis", color: "var(--d32-warn)" }, title: files.note },
                    files.note,
                  ),
              e(
                "span",
                { style: { display: "flex", alignItems: "center", gap: "6px", paddingLeft: "10px" } },
                e(
                  "button",
                  {
                    key: "save",
                    type: "button",
                    className: "d32-btn",
                    disabled: files.saving || files.dirty !== true,
                    onClick: files.save,
                    title: "保存（Ctrl+S）",
                  },
                  files.saving ? "保存中…" : "保存",
                ),
              ),
            ),
            e(CodeView, {
              key: "code",
              projectDir: projectDir,
              loading: files.list === null,
              /* /file 回的是 { lines, totalLines } 结构，内核要的是整段文本；草稿是这里唯一可编辑的那份（S249）。 */
              text: files.text === null ? null : files.draft,
              current: files.current,
              onAsk: (text, path, from, to, fromLine, toLine) => {
                const id = "a" + String(Date.now().toString(36));
                const thread = {
                  id: id,
                  file: String(path),
                  /* from/to 是字符偏移（/assist 用它切片）；fromLine/toLine 只用于显示（S285）。 */
                  from: from,
                  to: to,
                  fromLine: fromLine,
                  toLine: toLine,
                  text: String(text),
                  sha: String((files.shas && files.shas[String(path)]) || "").slice(0, 12),
                  turns: [],
                  createdAt: Date.now(),
                  updatedAt: Date.now(),
                };
                setAssistThreads((previous) => {
                  const next = [thread].concat(previous).slice(0, ASSIST_THREADS_LIMIT);
                  writeAssistThreads(projectDirKey, next);
                  return next;
                });
                setAssistActiveId(id);
                setAssistLive({ question: "", error: "", loading: false });
                setRightMode("assist");
                wb.update({ rightOpen: true });
              },
              onQuote: (text, path, from, to, context) => {
                // 只记一段引用，输入框保持干净；发送时才展开成带路径与行号的引用块（S252.6）。
                const name = String(path).replace(/\\/gu, "/").split("/").filter((part) => part !== "").slice(-1)[0];
                setChatQuotes((previous) =>
                  previous
                    .concat([
                      {
                        path: String(path),
                        name: name,
                        from: from,
                        to: to,
                        text: String(text),
                        context: typeof context === "string" ? context : "",
                        sha: String((files.shas && files.shas[String(path)]) || "").slice(0, 12),
                      },
                    ])
                    .slice(-6),
                );
                wb.update({ rightOpen: true });
              },
              onCloseTab: () => files.closeFile(files.current),
              onNextTab: () => {
                const opened = files.open;
                if (opened.length < 2) return;
                const at = opened.indexOf(files.current);
                const next = opened[(at + 1) % opened.length];
                files.pickFile(next);
              },
              onPrevTab: () => {
                const opened = files.open;
                if (opened.length < 2) return;
                const at = opened.indexOf(files.current);
                const previous = opened[(at - 1 + opened.length) % opened.length];
                files.pickFile(previous);
              },
              onChange: files.changeDraft,
              onSave: files.save,
              onCursor: (line, column) => setCursorText("第 " + String(line) + " 行 / 第 " + String(column) + " 列"),
            }),
            ],
            activity === "channels"
              ? e(
                  "div",
                  {
                    key: "wave-dock",
                    className: "d32-wave-toolbar-wrap",
                    style: {
                      flex: "0 0 " + String(waveConsoleOpen ? waveDockH : 62) + "px",
                      minHeight: 0,
                      display: "flex",
                      flexDirection: "column",
                      borderTop: "1px solid var(--d32-line)",
                      background: "var(--d32-panel)",
                    },
                  },
                  waveConsoleOpen
                    ? e(WbResizer, {
                        key: "wave-resizer",
                        vertical: true,
                        title: "拖动调节收发控制台高度",
                        onPointerDown: startWaveResize,
                      })
                    : null,
                  waveConsoleOpen
                    ? e(WaveConsole, {
                        key: "wave-console",
                        lines: (wave.streamLines.length > 0 ? wave.streamLines : (tails.serial ?? [])).map((line) =>
                          lineInEncoding(line, waveCfg.encoding),
                        ),
                        capacity: waveCfg.capacity,
                        emptyHint: (() => {
                          const state = wave.pumpState ?? { pumping: true, offset: 0 };
                          if ((wave.pumpError ?? "") !== "") return "串口泵报错：" + wave.pumpError;
                          if (state.pumping !== true) return "串口泵没在跑：关掉串口再打开一次。";
                          if (state.offset === 0) return "泵在跑，但没读到字节：检查板子是否在发、波特率是否一致。";
                          return "暂无收发数据：打开串口后，板子发出的每一行会出现在这里";
                        })(),
                      })
                    : null,
                  e(WaveToolbar, {
                    key: "wave-toolbar-body",
                    cfg: waveCfg,
                    diag: wave.diag,
                    protocol: waveCfg.protocol,
                    status: wave.status,
                    setCfg: updateWaveCfg,
                    view: waveView,
                    onView: updateWaveView,
                    paused: wave.paused,
                    rate: wave.rate,
                    dropped: wave.dropped,
                    frameCount: wave.count,
                    consoleOpen: waveConsoleOpen,
                    onToggleConsole: () => setWaveConsoleOpen(waveConsoleOpen !== true),
                    onTogglePause: () => wave.setPaused(wave.paused !== true),
                    onClear: clearWave,
                    onSendRange: () => void sendRangeToChat(null),
                    rangeNote: rangeNote,
                    sessionId: props.sessionId,
                    range: () => {
                      const list = wave.getData().list;
                      if (!Array.isArray(list) || list.length < 2) return null;
                      const first = Number(list[0][0]);
                      const last = Number(list[list.length - 1][0]);
                      if (!(Number.isFinite(first) && Number.isFinite(last) && last > first)) return null;
                      const frac = waveView.winFrac ?? { a: 0, b: 1 };
                      const a = Math.min(1, Math.max(0, Number(frac.a) || 0));
                      const b = Math.min(1, Math.max(a, Number(frac.b) || 1));
                      return { from: first + (last - first) * a, to: first + (last - first) * b };
                    },
                  }),
                )
              : null,
                ],
          ),
          wb.layout.rightOpen === true
            ? [
                e(WbResizer, {
                  key: "resize-right",
                  title: "拖动改会话栏宽度",
                  onPointerDown: wb.startDrag("right", "x", WB_LIMITS.right[0], WB_LIMITS.right[1]),
                }),
                e(
                  "div",
                  {
                    key: "right",
                    className: "d32-right-pane",
                    style: {
                      flex: "0 0 var(--d32-w-right, 340px)",
                      flexShrink: 0,
                      width: "var(--d32-w-right, 340px)",
                      minWidth: "var(--d32-w-right, 340px)",
                      maxWidth: "var(--d32-w-right, 340px)",
                      display: "flex",
                      flexDirection: "column",
                      overflow: "hidden",
                    },
                  },
                  rightMode === "assist"
                    ? e(AssistPanel, {
                        key: "assist",
                        thread: assistThread,
                        threads: assistThreads,
                        live: assistLive,
                        onPick: (id) => {
                          setAssistActiveId(id);
                          setAssistLive({ question: "", error: "", loading: false });
                        },
                        onLive: (patch) => setAssistLive((prev) => Object.assign({}, prev, patch)),
                        onThreads: (next) => {
                          setAssistThreads(next);
                          writeAssistThreads(projectDirKey, next);
                        },
                      })
                    : e(ChatDock, {
                        key: "chat",
                        sessionId: chatSessionId,
                        quotes: chatQuotes,
                        onDropQuote: (index) => setChatQuotes((previous) => previous.filter((_, at) => at !== index)),
                        onClearQuotes: () => setChatQuotes([]),
                        draft: chatDraft,
                        onDraftChange: updateChatDraft,
                        onClose: () => wb.update({ rightOpen: false }),
                      }),
                ),
              ]
            : null,
          e(RightActivity, {
            key: "ract",
            mode: rightMode,
            assistCount: assistThreads.length,
            /* 同一个按钮开合：点当前面板收起、点另一个换面板；不再依赖标题栏（S283）。 */
            onPick: (mode) => {
              if (wb.layout.rightOpen === true && rightMode === mode) {
                wb.update({ rightOpen: false });
                return;
              }
              setRightMode(mode);
              wb.update({ rightOpen: true });
            },
          }),
        ),
        e(StatusStrip, {
          key: "status",
          kernel: kernel,
          kernelNote: kernelNote,
          onRetryKernel: warmKernel,
          cursorText: cursorText,
          connectionText:
            { connecting: "连接中", open: "已连接", retry: "重连中", unsupported: "不支持事件流" }[props.connection] ?? String(props.connection),
          projectName: projectName,
          eventCount: props.events.length,
          failCount: failCountFromEvents,
          buildText: lastBuild === undefined ? "" : "#" + String(lastBuild.seq),
          versionText: "",
        }),
      );
    }

    /** 底部控制台：把当前可见事件按行铺开，便于一眼扫过整段联调。 */
    function ConsolePanel(props) {
      const lines = props.events.slice(-400).map((event) =>
        [
          clockText(event.time),
          DEBUG_STATUS_SIGN[event.status] ?? "·",
          String(event.kind),
          String(event.summary),
        ].join("  "),
      );
      return e(
        "div",
        { style: Object.assign({}, debugStyles.panel, { flex: "0 0 auto" }) },
        e(
          "div",
          { style: debugStyles.panelHead },
          "控制台",
          e("span", { style: debugStyles.spacer }),
          e("span", { style: { opacity: 0.6, fontWeight: 400 } }, String(props.events.length) + " 条"),
          e(
            "button",
            {
              style: debugStyles.button,
              onClick: props.onToggle,
            },
            props.collapsed === true ? "展开" : "收起",
          ),
        ),
        props.collapsed === true
          ? null
          : e(
              "div",
              { style: { maxHeight: "150px", overflow: "auto" } },
              lines.length === 0 ? e("div", { style: debugStyles.empty }, "控制台暂无输出。") : e("pre", { style: debugStyles.pre }, lines.join("\n")),
            ),
      );
    }

    /** 证据目录里的回放候选：打开选择器时才拉一次。 */
    function useEvidence(open) {
      const [value, setValue] = useState({ root: "", files: [], groups: [], usage: null, policy: null });
      const [error, setError] = useState("");
      const [tick, setTick] = useState(0);
      useEffect(() => {
        if (!open) return undefined;
        let closed = false;
        const load = async () => {
          const result = await callApi("GET", "evidence");
          if (closed) return;
          if (result.ok) {
            setValue({
              root: String(result.value.evidence.root ?? ""),
              files: result.value.evidence.files ?? [],
              groups: result.value.evidence.groups ?? [],
              usage: result.value.evidence.usage ?? null,
              policy: result.value.evidence.policy ?? null,
            });
            setError("");
          } else {
            setError(result.error);
          }
        };
        load();
        return () => {
          closed = true;
        };
      }, [open, tick]);
      return { root: value.root, files: value.files, usage: value.usage, error: error, reload: () => setTick((previous) => previous + 1) };
    }

    /** 载入一份证据文件。回放期间面板只读这份数据，不混入实时事件。 */
    function useReplay() {
      const [replay, setReplay] = useState(null);
      const [error, setError] = useState("");
      const [busy, setBusy] = useState(false);
      const load = async (path) => {
        setBusy(true);
        const result = await callApi("GET", "replay?path=" + encodeURIComponent(path));
        setBusy(false);
        if (result.ok) {
          const value = result.value.replay;
          setReplay({ file: String(value.file ?? path), events: value.events ?? [], skipped: Number(value.skipped ?? 0) });
          setError("");
        } else {
          setError(result.error);
        }
      };
      const clear = () => {
        setReplay(null);
        setError("");
      };
      return { replay: replay, error: error, busy: busy, load: load, clear: clear };
    }

    /** 把当前视图导出成证据格式的 JSONL，便于随对话一起交付。 */
    function exportEvents(events) {
      const text = events.map((event) => JSON.stringify(event)).join("\n") + (events.length === 0 ? "" : "\n");
      const blob = new Blob([text], { type: "application/x-ndjson" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "stm32-debug-" + new Date().toISOString().replace(/[:.]/gu, "-") + ".jsonl";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    /**
     * 把一段事件整理成能贴给人的操作记录（S73）。
     *
     * 只做汇总与排序，不推断因果：失败原文照抄，好让人自己判断。
     */
    function summaryMarkdown(events, options) {
      const opts = options ?? {};
      const list = Array.isArray(events) ? events : [];
      const okCount = list.filter((item) => item.status === "ok").length;
      const failCount = list.filter((item) => item.status === "fail").length;
      const infoCount = list.length - okCount - failCount;
      const first = list.length === 0 ? null : list[0];
      const last = list.length === 0 ? null : list[list.length - 1];
      const durations = toolDurations(list);
      const lines = [];
      lines.push("# 调试台操作记录");
      lines.push("");
      if (typeof opts.projectDir === "string" && opts.projectDir !== "") lines.push("- 工程：" + opts.projectDir);
      if (first !== null && last !== null) lines.push("- 区间：" + String(first.time) + " → " + String(last.time));
      lines.push("- 事件：" + String(list.length) + " 条（成功 " + String(okCount) + " / 失败 " + String(failCount) + " / 其他 " + String(infoCount) + "）");
      lines.push("");
      lines.push("## 工具调用");
      lines.push("");
      const counts = Array.isArray(opts.counts) ? opts.counts : [];
      if (counts.length === 0) {
        lines.push("（这段时间没有工具调用）");
      } else {
        lines.push("| 工具 | 次数 | 最慢一次 |");
        lines.push("| --- | --- | --- |");
        for (const item of counts) {
          const slowest = Math.max(...list.filter((event) => event.kind === item.kind).map((event) => durations.get(callIdOf(event))?.ms ?? -1));
          lines.push("| " + String(item.kind).replace(/^stm32_/u, "") + " | " + String(item.count) + " | " + (slowest >= 0 ? durationText(slowest) : "—") + " |");
        }
      }
      lines.push("");
      lines.push("## 失败");
      lines.push("");
      const failures = list.filter((item) => item.status === "fail");
      if (failures.length === 0) {
        lines.push("（没有失败事件）");
      } else {
        for (const failure of failures) {
          lines.push("- #" + String(failure.seq) + " " + String(failure.time) + " " + String(failure.kind) + "：" + String(failure.summary));
        }
      }
      lines.push("");
      lines.push("## 构建与烧录");
      lines.push("");
      const builds = list.filter((item) => (item.kind === "stm32_build" || item.kind === "stm32_flash") && item.status === "ok");
      if (builds.length === 0) {
        lines.push("（这段时间没有成功构建或烧录）");
      } else {
        for (const build of builds) {
          const result = build.payload?.result ?? {};
          const parts = [String(build.kind), String(build.time)];
          if (typeof result.memoryUsage !== "undefined") {
            const usage = result.memoryUsage ?? {};
            parts.push("FLASH " + bytesText(usage.flash) + " / RAM " + bytesText(usage.ram));
          }
          if (typeof result.elfSha256 === "string" && result.elfSha256 !== "") parts.push("elf " + result.elfSha256.slice(0, 12) + "…");
          lines.push("- " + parts.join(" · "));
        }
      }
      return lines.join("\n") + "\n";
    }

    /** 把操作记录下载成 Markdown（S73）。 */
    function exportSummary(events, options) {
      const text = summaryMarkdown(events, options);
      const blob = new Blob([text], { type: "text/markdown;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "stm32-summary-" + new Date().toISOString().replace(/[:.]/gu, "-") + ".md";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    /** CSV 单元格：含逗号、引号或换行时加引号并把引号翻倍（S59）。 */
    function csvCell(value) {
      const text = String(value ?? "");
      return /[",\n\r]/u.test(text) ? '"' + text.replace(/"/gu, '""') + '"' : text;
    }

    /** 把引脚表导成 CSV（S59）：Excel 里直接看得到列，UTF-8 带 BOM。 */
    function exportPinsCsv(pins) {
      const header = ["引脚", "信号", "标号", "模式"];
      const rows = pins.map((pin) => [pin.pin, pin.signal, pin.label ?? "", pin.mode ?? ""].map(csvCell).join(","));
      const text = "\ufeff" + [header.join(",")].concat(rows).join("\r\n") + "\r\n";
      const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "stm32-pins-" + new Date().toISOString().replace(/[:.]/gu, "-") + ".csv";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    /** 把当前通道窗口导出成文本（S51）：只导面板上看得见的那部分。 */
    function exportChannelLines(channelKey, lines) {
      const text = lines.map((line) => String(line)).join("\n") + (lines.length === 0 ? "" : "\n");
      const blob = new Blob([text], { type: "text/plain;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "stm32-" + channelKey + "-" + new Date().toISOString().replace(/[:.]/gu, "-") + ".txt";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    /** 回放选择器：列出证据目录里的 jsonl，点一个即载入。 */
    function ReplayPicker(props) {
      const evidence = useEvidence(true);
      const fileButton = (file) =>
        e(
          "button",
          {
            key: file.path,
            type: "button",
            style: Object.assign({}, debugStyles.button, { textAlign: "left", marginBottom: "2px", maxWidth: "100%", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }),
            title: file.path,
            disabled: props.busy === true,
            onClick: () => props.onLoad(file.path),
          },
          file.path + "  " + bytesText(file.size),
        );
      const groups = Array.isArray(evidence.groups) ? evidence.groups : [];
      const rows = evidence.files.length === 0
        ? [e("div", { key: "empty", style: debugStyles.empty }, evidence.error === "" ? "证据目录里还没有文件：本会话的事件通常会在半分钟内写出第一份。" : evidence.error)]
        : groups.length > 0
          ? groups.map((group) =>
              e(
                "div",
                { key: "evidence-group-" + group.key, style: { paddingBottom: "4px" } },
                e(
                  "div",
                  { style: { display: "flex", gap: "8px", fontSize: "12px", opacity: 0.75, padding: "2px 0" } },
                  e("span", { style: { fontFamily: "ui-monospace, monospace", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, group.key === "" ? "（未分目录）" : group.key),
                  e("span", { style: { marginLeft: "auto", whiteSpace: "nowrap" } }, String(group.files.length) + " 个 · " + bytesText(group.bytes)),
                ),
                group.files.map(fileButton),
              ),
            )
          : evidence.files.map(fileButton);
      const usage = evidence.usage;
      const usageText = usage === null ? "" : String(usage.count) + " 个文件 · " + bytesText(usage.bytes);
      const prune = async () => {
        const result = await callApi("POST", "evidence/prune", {});
        if (result.ok) {
          const pruned = result.value.pruned;
          props.onMessage(
            "清理 " + String((pruned.removedDirs ?? []).length) + " 个目录、删掉 " + String(pruned.removedFiles ?? 0) + " 个文件（" + bytesText(pruned.removedBytes ?? 0) + "）",
          );
          evidence.reload();
        } else {
          props.onMessage(result.error);
        }
      };
      return e(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: "4px", padding: "6px 0" } },
        e("div", { style: { fontSize: "12px", opacity: 0.7, display: "flex", gap: "8px", flexWrap: "wrap" }, title: evidence.root },
          e("span", { style: { flex: "1 1 auto", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, "证据目录：" + (evidence.root === "" ? "—" : evidence.root)),
          e(
            "span",
            {
              style: { flex: "0 0 auto", opacity: 0.6, fontSize: "11px" },
              title: evidence.policy === null || evidence.policy === undefined
                ? ""
                : "落盘间隔来自 " + String(evidence.policy.sources?.flushSeconds ?? "default") + "，保留来自 " + String(evidence.policy.sources?.keepDays ?? "default") + " / " + String(evidence.policy.sources?.keepSessions ?? "default"),
            },
            evidence.policy === null || evidence.policy === undefined
              ? ""
              : "每 " + String(evidence.policy.flushSeconds) + " s 落盘 · 保留 " + String(evidence.policy.keepDays) + " 天 / " + String(evidence.policy.keepSessions) + " 会话",
          ),
          usageText === "" ? null : e("span", { style: { opacity: 0.75 } }, usageText),
          e("button", { type: "button", style: debugStyles.button, onClick: prune, title: "删掉 7 天前、或超出 20 个会话的旧证据" }, "清理旧证据"),
        ),
        rows,
      );
    }

    /** 深链：地址栏 #stm32-debug:event=<seq> 指向某条事件；刷新或粘链接能回到同一条。 */
    function readDebugEventSeq() {
      if (typeof window !== "object" || window === null || typeof window.location !== "object") return null;
      const hash = String(window.location.hash ?? "");
      const matched = /#stm32-debug:event=(\d+)/u.exec(hash);
      if (matched === null) return null;
      const seq = Number.parseInt(matched[1], 10);
      return Number.isFinite(seq) ? seq : null;
    }

    function writeDebugEventSeq(seq) {
      if (typeof window !== "object" || window === null || typeof window.history !== "object") return;
      const next = seq === null ? "" : "#stm32-debug:event=" + String(seq);
      if (String(window.location.hash ?? "") === next) return;
      window.history.replaceState(null, "", window.location.pathname + window.location.search + next);
    }

    /** 工程选择器数据（S82）：工作区索引 + 现场扫描。 */
    function useProjects(projectDir, intervalMs) {
      const [value, setValue] = useState(null);
      const [error, setError] = useState("");
      const [tick, setTick] = useState(0);
      useEffect(() => {
        let closed = false;
        const load = async () => {
          const query = "projects?projectDir=" + encodeURIComponent(projectDir ?? "");
          const result = await callApi("GET", query);
          if (closed) return;
          if (result.ok) {
            setValue(result.value.projects ?? null);
            setError("");
          } else {
            setError(result.error);
          }
        };
        load();
        const timer = intervalMs === undefined || intervalMs <= 0 ? null : setInterval(load, intervalMs);
        return () => {
          closed = true;
          if (timer !== null) clearInterval(timer);
        };
      }, [projectDir, tick, intervalMs]);
      return { value, error, reload: () => setTick((value_) => value_ + 1) };
    }


    /**
     * 宿主能力探针（S229）：三栏界面要复用宿主的会话与远程调用，先确认这些模块在浏览器模块表里真有。
     * 面板重启后这一卡只用来回答一个问题——require 得到什么、ctx.remote 在不在。
     */
    function HostProbe() {
      const [rows, setRows] = useState(null);
      useEffect(() => {
        const out = [];
        const ids = [
          "@deepseek-ai/dsh-api-remotes",
          "@deepseek-ai/dsh-client-ui-session",
          "@deepseek-ai/dsh-client-ui-conversation",
        ];
        for (const id of ids) {
          const short = id.split("/").pop();
          try {
            const mod = require(id);
            const keys = Object.keys(mod);
            out.push(short + "  " + keys.slice(0, 8).join(", ") + (keys.length > 8 ? " …" : ""));
          } catch (error) {
            out.push(short + "  require 失败：" + String(error && error.message ? error.message : error));
          }
        }
        const describe = (label, value) => {
          if (value === null || value === undefined) {
            out.push(label + "  没有");
            return;
          }
          const names = new Set();
          let proto = value;
          while (proto !== null && proto !== Object.prototype) {
            for (const key of Object.getOwnPropertyNames(proto)) {
              if (key === "constructor") continue;
              try {
                if (typeof value[key] === "function") names.add(key);
              } catch {
                // 取属性本身可能抛错，跳过该键即可。
              }
            }
            proto = Object.getPrototypeOf(proto);
          }
          out.push(label + "  " + [...names].slice(0, 14).join(", ") + (names.size > 14 ? " …" : ""));
        };
        const remote = HOST === null ? null : HOST.remote;
        out.push("ctx.remote  " + (remote === null || remote === undefined ? "没有" : Object.keys(remote).join(", ")));
        if (HOST !== null) {
          describe("ctx.uiSession", HOST.uiSession);
          describe("ctx.uiConversation", HOST.uiConversation);
          describe("ctx.sessions", HOST.sessions);
        }
        setRows(out);
      }, []);
      return e(
        "div",
        { className: "d32-panel", style: debugStyles.panel },
        e("div", { style: debugStyles.panelHead }, "宿主能力（S229 探针）"),
        rows === null
          ? e("div", { style: { opacity: 0.6 } }, "读取中…")
          : e(
              "ul",
              { style: { margin: 0, paddingLeft: "18px", lineHeight: 1.8 } },
              rows.map((text) => e("li", { key: text }, e("span", { style: D32_LABEL_MONO }, text))),
            ),
      );
    }

    /** 拖动改栅格尺寸（S230）：侧栏与底部面板都能拖，松手写回 localStorage。 */
    const WB_LAYOUT_KEY = "dsh-stm32:workbench:v2";

    /** 三块可拖区域的宽度区间（S269）：读取与拖拽必须用同一份，否则拖出区间的值在下次挂载时被夹回去，表现为「宽度自己变了」。 */
    const WB_LIMITS = { sidebar: [200, 560], dock: [160, 480], right: [200, 720] };

    /** 夹到区间里；不是有限数字就用默认值（S238：存档里的脏值会让侧栏只有几十像素）。 */
    function clampNumber(value, min, max, fallback) {
      const number = Number(value);
      if (!Number.isFinite(number)) return fallback;
      return Math.max(min, Math.min(max, Math.round(number)));
    }

    function readWbLayout() {
      const base = { sidebar: 300, dock: 240, right: 340, rightOpen: true, dockOpen: false };
      try {
        const raw = window.localStorage.getItem(WB_LAYOUT_KEY);
        if (raw === null) return base;
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== "object") return base;
        return {
          sidebar: clampNumber(parsed.sidebar, WB_LIMITS.sidebar[0], WB_LIMITS.sidebar[1], base.sidebar),
          dock: clampNumber(parsed.dock, WB_LIMITS.dock[0], WB_LIMITS.dock[1], base.dock),
          right: clampNumber(parsed.right, WB_LIMITS.right[0], WB_LIMITS.right[1], base.right),
          rightOpen: parsed.rightOpen === true,
          dockOpen: parsed.dockOpen === true,
        };
      } catch {
        return base;
      }
    }

    /** 调试台设置里存的键（S238）：目前只有 Tab 宽度，其余快捷键是固定的。 */
    const WB_KEYS_KEY = "dsh-stm32:workbench:keys:v1";
    const WB_TAB_SIZES = [2, 4];
    function readWbKeys() {
      try {
        const raw = window.localStorage.getItem(WB_KEYS_KEY);
        const parsed = raw === null ? null : JSON.parse(raw);
        const tabSize = parsed !== null && typeof parsed === "object" ? Number(parsed.tabSize) : 2;
        return { tabSize: WB_TAB_SIZES.indexOf(tabSize) >= 0 ? tabSize : 2 };
      } catch {
        return { tabSize: 2 };
      }
    }
    function writeWbKeys(next) {
      try {
        window.localStorage.setItem(WB_KEYS_KEY, JSON.stringify(next));
      } catch {
        /* 存不了就只影响下次打开，不改当前行为 */
      }
    }

    /**
     * 快捷键清单（S238）：设置页原样显示这一份，处理逻辑在 CodeView 里。
     * source: ours = 我们自己实现；native = 浏览器原生，不用写代码。
     */
    /* 快捷键（S250）：只列真正生效的键。前三条是本插件接管的，其余来自编辑内核的默认键位与
       浏览器原生行为；Windows 下 Mod 就是 Ctrl。 */
    const WB_SHORTCUTS = [
      { keys: "Ctrl+S", action: "保存当前文件" },
      { keys: "Ctrl+W", action: "关闭当前页签" },
      { keys: "Ctrl+Tab", action: "切到下一个页签（被浏览器占用时用下一行的 Ctrl+PageDown）" },
      { keys: "Ctrl+PageDown / Ctrl+PageUp", action: "切到下一个 / 上一个页签" },
      { keys: "Ctrl+Z", action: "撤销" },
      { keys: "Ctrl+Y", action: "重做" },
      { keys: "Ctrl+F", action: "查找；Enter / Shift+Enter 下一个、上一个，Esc 关闭" },
      { keys: "Ctrl+Alt+G", action: "跳到指定行" },
      { keys: "Ctrl+D", action: "选中下一个相同文本" },
      { keys: "Ctrl+/", action: "切换行注释" },
      { keys: "Tab / Shift+Tab", action: "缩进 / 反缩进（宽度按上面的设置）" },
      { keys: "Ctrl+[ / Ctrl+]", action: "减少 / 增加缩进" },
      { keys: "Shift+Ctrl+K", action: "删除当前行" },
      { keys: "Alt+Up / Alt+Down", action: "上移 / 下移当前行" },
      { keys: "Shift+Alt+Up / Down", action: "向上 / 向下复制当前行" },
      { keys: "Ctrl+Alt+Up / Down", action: "在上方 / 下方加一个光标" },
      { keys: "Alt+L", action: "选中整行" },
      { keys: "Ctrl+A / C / V / X", action: "全选 / 复制 / 粘贴 / 剪切" },
      { keys: "Ctrl+Home / Ctrl+End", action: "跳到文件首 / 尾" },
      { keys: "Ctrl + 滚轮", action: "波形页：缩放纵轴，锚在光标所在的值（会关掉自适应）" },
      { keys: "Shift + 滚轮", action: "波形页：缩放时间轴，锚在光标所在的时刻" },
    ];

    /**
     * 三块区域的尺寸（S270）：存在模块变量里，通过根节点的 CSS 变量生效，**不参与 React 渲染**。
     *
     * 之前存在 state 里，视图每次重挂载（开文件、切页签）都要走一遍「读存档 → 夹区间 → 渲染」，
     * 只要任一环和拖拽时的口径不同，宽度就自己变。现在渲染只引用 var(--d32-w-sidebar)，
     * 只有拖拽能改变量，重挂载只读一次存档。
     */
    const wbSize = { sidebar: 300, dock: 240, right: 340 };
    let wbRootNode = null;
    let wbSizeSeeded = false;
    let wbPersistTimer = null;

    function wbSizeSeed() {
      if (wbSizeSeeded) return;
      wbSizeSeeded = true;
      const saved = readWbLayout();
      for (const key of ["sidebar", "dock", "right"]) {
        wbSize[key] = clampNumber(saved[key], WB_LIMITS[key][0], WB_LIMITS[key][1], wbSize[key]);
      }
    }

    function wbSizeApply() {
      const node = wbRootNode;
      if (node === null || node === undefined || node.style === undefined) return;
      node.style.setProperty("--d32-w-sidebar", String(wbSize.sidebar) + "px");
      node.style.setProperty("--d32-h-dock", String(wbSize.dock) + "px");
      node.style.setProperty("--d32-w-right", String(wbSize.right) + "px");
    }

    /** 落盘只写尺寸三个键，开关状态沿用已有存档，避免两边互相覆盖。 */
    function wbSizePersist() {
      try {
        const saved = readWbLayout();
        saved.sidebar = wbSize.sidebar;
        saved.dock = wbSize.dock;
        saved.right = wbSize.right;
        window.localStorage.setItem(WB_LAYOUT_KEY, JSON.stringify(saved));
      } catch {
        /* 存不下就只影响下次打开 */
      }
    }

    function wbSizePersistSoon() {
      if (wbPersistTimer !== null) window.clearTimeout(wbPersistTimer);
      wbPersistTimer = window.setTimeout(() => {
        wbPersistTimer = null;
        wbSizePersist();
      }, 200);
    }

    function useWbLayout(rootRef) {
      const [layout, setLayout] = useState(readWbLayout);
      const update = useCallback((patch) => {
        setLayout((previous) => {
          const next = Object.assign({}, previous, patch);
          try {
            const saved = readWbLayout();
            saved.rightOpen = next.rightOpen === true;
            saved.dockOpen = next.dockOpen === true;
            window.localStorage.setItem(WB_LAYOUT_KEY, JSON.stringify(saved));
          } catch {
            /* 存不下就只影响下次打开 */
          }
          return next;
        });
      }, []);
      useEffect(() => {
        wbRootNode = rootRef === null || rootRef === undefined ? null : rootRef.current;
        wbSizeSeed();
        wbSizeApply();
      }, []);
      const startDrag = useCallback(
        (key, axis, min, max) => (event) => {
          event.preventDefault();
          const origin = axis === "x" ? event.clientX : event.clientY;
          const start = wbSize[key];
          const sign = key === "right" ? -1 : 1;
          const onMove = (moveEvent) => {
            const delta = ((axis === "x" ? moveEvent.clientX : moveEvent.clientY) - origin) * sign;
            wbSize[key] = Math.max(min, Math.min(max, start + delta));
            wbSizeApply();
            wbSizePersistSoon();
          };
          const onUp = () => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            wbSizePersist();
          };
          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", onUp);
        },
        [],
      );
      return { layout, update, startDrag };
    }

    /** 1px 拖动条：两侧都是线，指针移上去变成强调色（S230）。 */
    function WbResizer(props) {
      const [hot, setHot] = useState(false);
      return e("div", {
        role: "separator",
        "aria-orientation": props.vertical === true ? "horizontal" : "vertical",
        className: "d32-resizer",
        title: props.title,
        onPointerDown: props.onPointerDown,
        onPointerEnter: () => setHot(true),
        onPointerLeave: () => setHot(false),
        style: {
          flex: "0 0 3px",
          cursor: props.vertical === true ? "row-resize" : "col-resize",
          background: hot ? D32_ACCENT : "transparent",
          borderLeft: props.vertical === true ? "none" : D32_HAIR,
          borderTop: props.vertical === true ? D32_HAIR : "none",
        },
      });
    }

    /** 顶部标题条（S230）：品牌 + demo 页签（预留），右侧工程与状态。 */
    function TitleBar(props) {
      return e(
        "div",
        {
          className: "d32-titlebar",
          style: {
            display: "flex",
            alignItems: "stretch",
            gap: "0",
            flex: "0 0 34px",
            borderBottom: D32_HAIR,
            background: "var(--d32-bg)",
            minWidth: 0,
            overflow: "hidden",
          },
        },
        e(
          "div",
          {
            style: {
              display: "flex",
              alignItems: "center",
              gap: "8px",
              padding: "0 12px",
              minWidth: "0",
              flex: "0 0 auto",
              whiteSpace: "nowrap",
            },
          },
          e("span", { style: Object.assign({}, D32_LABEL_MONO, { opacity: 0.72 }) }, "[ 调试台 ]"),
        ),
        e(
          "div",
          { style: { display: "flex", alignItems: "stretch", flex: "1 1 auto", minWidth: 0, overflow: "hidden" } },
          ["demo1", "demo2"].map((name) =>
            e(
              "div",
              {
                key: name,
                "data-tab": "1",
                title: name + "：预留页签，点开前先留位",
                style: {
                  display: "flex",
                  alignItems: "center",
                  padding: "0 14px",
                  fontFamily: D32_FONT_CODE,
                  fontSize: "11px",
                  letterSpacing: "0.06em",
                  borderRight: D32_HAIR,
                  opacity: 0.55,
                  whiteSpace: "nowrap",
                },
              },
              name,
            ),
          ),
        ),
        e(
          "div",
          {
            style: {
              display: "flex",
              alignItems: "center",
              gap: "10px",
              padding: "0 12px",
              flex: "0 1 auto",
              minWidth: 0,
              maxWidth: "55%",
              overflow: "hidden",
            },
          },
          e(
            "span",
            { style: Object.assign({}, D32_LABEL_MONO, { opacity: 0.62 }), title: props.versionTitle },
            props.versionText,
          ),
          props.projectControl,
        ),
      );
    }

    /** 渲染出错时留在页面上说明原因，而不是让宿主把整块视图卸掉（S246）。 */
    /* 真 React 里错误边界必须是 class 组件；测试用的最小 React 桩没有 Component，这里降级成普通 class 不至于整块挂掉。 */
    const ViewBoundaryBase =
      React.Component === undefined || React.Component === null
        ? class {
            constructor(props) {
              this.props = props;
            }
          }
        : React.Component;

    class ViewBoundary extends ViewBoundaryBase {
      constructor(props) {
        super(props);
        this.state = { message: "" };
      }

      static getDerivedStateFromError(error) {
        const message = error !== null && error !== undefined && typeof error.message === "string" ? error.message : String(error);
        return { message: message, stackText: error !== null && error !== undefined && typeof error.stack === "string" ? error.stack : "" };
      }

      render() {
        if (this.state.message !== "") {
          return e(
            "div",
            {
              style: {
                padding: "12px 14px",
                color: D32_ERR,
                fontFamily: D32_FONT_CODE,
                fontSize: "12px",
                lineHeight: "1.7",
                whiteSpace: "pre-wrap",
              },
            },
            "调试台渲染出错：" + this.state.message + "\n" + String(this.state.stackText ?? "").slice(0, 1200),
          );
        }
        return this.props.children === undefined ? null : this.props.children;
      }
    }

    /** 工程文件清单与当前文件（S229）：左栏文件树与中栏代码区共用一份状态。 */
    function useFiles(projectDir) {
      /* S369：编辑器拿不到 projectDir（它只收路径与正文），这里留一份给诊断用。 */
      if (typeof projectDir === "string" && projectDir !== "") window.__d32ProjectDir = projectDir;
      const [list, setList] = useState(null);
      const [error, setError] = useState("");
      /* 页签（S232）：open 是打开顺序，current 是正在看的那一个；两者分开，
         这样关掉非激活页签时不需要重新取正文。 */
      const [open, setOpen] = useState([]);
      const [current, setCurrent] = useState("");
      const [text, setText] = useState(null);
      /* 编辑态（S233）：草稿按文件存，切页签不丢；只有保存才写盘；note 是保存结果或提示。 */
      const [drafts, setDrafts] = useState({});
      /* 读到的版本指纹（S279）：保存时带回去，磁盘被别处改过就拒绝盲写。 */
      const [shas, setShas] = useState({});
      const [saving, setSaving] = useState(false);
      const [note, setNote] = useState("");
      /* 页签持久化（S267）：conversation.view 切走时组件会被卸载，useState 跟着没了；
         所以把「开了哪些、正在看哪个」按工程存进 localStorage，回来时原样恢复。 */
      const tabsKey = "dsh-stm32:open-tabs:" + projectDir;
      const [tabsReady, setTabsReady] = useState(false);
      useEffect(() => {
        let stored = null;
        try {
          stored = JSON.parse(window.localStorage.getItem(tabsKey) ?? "null");
        } catch {
          stored = null;
        }
        const saved = stored !== null && Array.isArray(stored.open) ? stored.open.filter((item) => typeof item === "string") : [];
        setOpen(saved);
        const pick =
          stored !== null && typeof stored.current === "string" && saved.indexOf(stored.current) >= 0
            ? stored.current
            : saved.length > 0
              ? saved[saved.length - 1]
              : "";
        setCurrent(pick);
        setTabsReady(true);
        if (pick !== "") load(pick);
        else setText(null);
      }, [tabsKey]);
      useEffect(() => {
        if (!tabsReady) return;
        try {
          window.localStorage.setItem(tabsKey, JSON.stringify({ open: open, current: current }));
        } catch {
          /* 存不进去（配额或隐私模式）不影响使用，只是下次回来要重开。 */
        }
      }, [tabsKey, tabsReady, open, current]);
      useEffect(() => {
        (async () => {
          /* 工程切换后必须带上工程目录，否则服务端一直返回会话默认工程的文件（S237）。 */
          const res = await callApi("GET", "files?projectDir=" + encodeURIComponent(projectDir));
          if (!res.ok) {
            setError(res.error);
            return;
          }
          setError("");
          setList(res.value.list);
        })();
      }, [projectDir]);
      const load = useCallback(async (path) => {
        const res = await callApi(
          "GET",
          "file?file=" + encodeURIComponent(path) + "&projectDir=" + encodeURIComponent(projectDir),
        );
        if (!res.ok) {
          setText(null);
          setError(res.error);
          return;
        }
        setError("");
        setText(res.value.file);
        setShas((prev) => ({ ...prev, [path]: res.value.file.sha256 }));
        setEditing(false);
      }, [projectDir]);
      /* 左栏点文件：已开的只切页签，不重复取正文。 */
      const openFile = useCallback(
        async (path) => {
          /* 路径先归一再查页签：同一个文件被 clangd 用 D:\... 形式送来时，不能开成第二个页签（S386）。 */
          const norm = String(path).replace(/\\/gu, "/");
          const root = String(projectDir).replace(/\\/gu, "/").replace(/\/+$/u, "");
          const rel = root !== "" && norm.toLowerCase().startsWith(root.toLowerCase() + "/") ? norm.slice(root.length + 1) : norm;
          setOpen((prev) => (prev.indexOf(rel) >= 0 ? prev : prev.concat([rel])));
          setCurrent(rel);
          await load(rel);
        },
        [load, projectDir],
      );
      /* 调试图里点断点/栈帧：发的是 file:line，这里只负责把文件打开。 */
      React.useEffect(() => {
        if (typeof window === "undefined") return undefined;
        /* detail 可能是 {loc:"a.c:12"}，也可能是 {path, line}（LSP 走后者）——两种都认。 */
        const backslashRe = /\\/gu;
        const relPathOf = (raw) => {
          const norm = String(raw).replace(backslashRe, "/");
          const root = String(projectDir).replace(backslashRe, "/").replace(/\/+$/u, "");
          if (root !== "" && norm.toLowerCase().startsWith(root.toLowerCase() + "/")) return norm.slice(root.length + 1);
          return norm;
        };
        const onOpen = (event) => {
          const detail = event.detail === undefined || event.detail === null ? {} : event.detail;
          const raw = String(detail.path === undefined || detail.path === null ? detail.loc ?? "" : detail.path);
          if (raw === "") return;
          const matched = raw.match(/^(.*?):(\d+)$/u);
          const path = matched === null ? raw : matched[1];
          const line = detail.line === undefined || detail.line === null ? (matched === null ? 0 : Number(matched[2])) : Number(detail.line);
          if (path === "") return;
          /* 不等 load 返回：Cm6 那边会按路径重试到正文换过来为止。 */
          /* 同文件跳转要复用页签：LSP 给的是绝对路径，这里先折成工程相对路径（S386）。 */
          void openFile(relPathOf(path));
          if (Number.isFinite(line) && line > 0) {
            window.dispatchEvent(new CustomEvent("d32-reveal-line", { detail: { path: relPathOf(path), line: line } }));
          }
        };
        window.addEventListener("d32-open-location", onOpen);
        return () => window.removeEventListener("d32-open-location", onOpen);
      }, [openFile]);
      /* 点页签：只换正文。 */
      const pickFile = useCallback(
        async (path) => {
          if (path === current) return;
          setCurrent(path);
          await load(path);
        },
        [current, load],
      );
      /* 关页签：关掉激活的那个才需要换正文，优先右邻居、否则左邻居。 */
      const closeFile = useCallback(
        async (path) => {
          const index = open.indexOf(path);
          if (index < 0) return;
          const rest = open.filter((item) => item !== path);
          setOpen(rest);
          setDrafts((prev) => {
            const next = { ...prev };
            delete next[path];
            return next;
          });
          if (path !== current) return;
          const next = rest[index] ?? rest[index - 1] ?? "";
          setCurrent(next);
          if (next === "") {
            setText(null);
            return;
          }
          await load(next);
        },
        [open, current, load],
      );
      const savedText = text === null ? "" : text.lines.map((row) => row.text).join("\n");
      /* 保存动作按磁盘正文判断「有没有改」；state 更新是异步的，这里用 ref 拿同一 tick 的值（S274）。 */
      const savedTextRef = React.useRef(savedText);
      savedTextRef.current = savedText;
      /* 打开即编辑（S234）：没有草稿时草稿就是磁盘正文，输入一变就写进 drafts。 */
      const draft = drafts[current] === undefined ? savedText : drafts[current];
      const editing = current !== "" && text !== null;
      /* 放弃改动：把这份草稿删掉，正文回到磁盘上的样子（S234 只留给「撤销全部」用）。 */
      const cancelEdit = useCallback(() => {
        setNote("");
        setDrafts((prev) => {
          const next = { ...prev };
          delete next[current];
          return next;
        });
      }, [current]);
      const changeDraft = useCallback(
        (next, path) =>
          /* 编辑器报上来的改动自带「这份正文属于哪个文件」；不是当前文件就丢弃（S279）。 */
          path !== undefined && path !== current
            ? undefined
            : setDrafts((prev) => {
            const copy = { ...prev };
            /* 改回和磁盘一样的内容不该再标未保存（保存后重新 load 会再触发一次 onChange）。 */
            if (next === savedTextRef.current) delete copy[current];
            else copy[current] = next;
            return copy;
          }),
        [current],
      );
      const save = useCallback(async () => {
        if (current === "") {
          setNote("先在左栏打开一个文件");
          return;
        }
        if (draft === savedText) {
          setNote("没有需要保存的改动");
          return;
        }
        setSaving(true);
        const res = await callApi("POST", "file?projectDir=" + encodeURIComponent(projectDir), {
          file: current,
          text: draft,
          baseSha: shas[current] ?? "",
        });
        setSaving(false);
        if (!res.ok) {
          setNote(res.error);
          /* 磁盘已经不是你读到的那份（别人改过、或点错了文件）：重新读回来，别让草稿盖住真改动。 */
          setDrafts((prev) => {
            const next = { ...prev };
            delete next[current];
            return next;
          });
          await load(current);
          return;
        }
        const write = res.value.write;
        if (typeof write.sha256 === "string") setShas((prev) => ({ ...prev, [current]: write.sha256 }));
        const warn = write.warnings.length > 0 ? "；" + write.warnings.join("；") : "";
        setNote(write.changed === false ? "内容没有变化" : "已保存" + warn);
        setDrafts((prev) => {
          const next = { ...prev };
          delete next[current];
          return next;
        });
        await load(current);
      }, [current, draft, load, shas]);
      /* 编辑器里由 CM6 的 keymap 处理（会 preventDefault）；焦点不在编辑器时这里兜底（S274）。 */
      React.useEffect(() => {
        const onKey = (event) => {
          if (event.defaultPrevented === true) return;
          if (event.ctrlKey !== true && event.metaKey !== true) return;
          if (String(event.key).toLowerCase() !== "s") return;
          event.preventDefault();
          save();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
      }, [save]);
      return {
        list: list,
        error: error,
        open: open,
        current: current,
        text: text,
        draft: draft,
        shas: shas,
        projectDir: projectDir,
        dirtyFiles: Object.keys(drafts),
        editing: editing,
        saving: saving,
        note: note,
        dirty: editing && draft !== savedText,
        openFile: openFile,
        pickFile: pickFile,
        closeFile: closeFile,
        beginEdit: cancelEdit,
        cancelEdit: cancelEdit,
        changeDraft: changeDraft,
        save: save,
      };
    }

    /** 左栏：按目录分组的文件树（S229）。 */
    function FileTree(props) {
      const [folded, setFolded] = useState(() => ({}));
      const files = props.files === null ? [] : props.files.files;
      const groups = [];
      for (const item of files) {
        const slash = item.path.lastIndexOf("/");
        const dir = slash < 0 ? "（工程根目录）" : item.path.slice(0, slash);
        const last = groups[groups.length - 1];
        if (last !== undefined && last.dir === dir) last.items.push(item);
        else groups.push({ dir: dir, items: [item] });
      }
      return e(
        "div",
        { style: { display: "flex", flexDirection: "column", gap: "2px", minWidth: "max-content" } },
        props.error !== "" ? e("div", { style: { color: D32_ERR, fontSize: "12px" } }, props.error) : null,
        props.files === null ? e("div", { style: { opacity: 0.6, fontSize: "12px" } }, "读取文件清单…") : null,
        groups.map((group) =>
          e(
            "div",
            { key: group.dir },
            e(
              "button",
              {
                type: "button",
                className: "d32-group",
                onClick: () => setFolded((prev) => Object.assign({}, prev, { [group.dir]: !prev[group.dir] })),
                style: { display: "block", minWidth: "100%", textAlign: "left", cursor: "pointer" },
              },
              icon(folded[group.dir] === true ? "chevron-right" : "chevron-down"),
              group.dir,
            ),
            folded[group.dir] === true
              ? null
              : group.items.map((item) =>
                  e(
                    "button",
                    {
                      key: item.path,
                      type: "button",
                      className: "d32-file",
                      "data-on": item.path === props.current ? "1" : "0",
                      onClick: () => props.onOpen(item.path),
                      title: item.path,
                      style: { display: "block", minWidth: "100%", textAlign: "left", cursor: "pointer" },
                    },
                    icon("file"),
                    item.path.slice(group.dir === "（工程根目录）" ? 0 : group.dir.length + 1),
                  ),
                ),
          ),
        ),
      );
    }
    /**
     * 量可用高度（S230）：宿主把面板放在一个可滚容器里，写死 vh 总会差一截。
     * 做法是往上找第一个「内容比容器高」的祖先，锁掉它的纵向滚动按它的高度铺满，卸载时还原。
     */
    function useFitHeight(ref) {
      const [height, setHeight] = React.useState(0);
      React.useEffect(() => {
        const el = ref.current;
        if (el === null || el === undefined) return undefined;
        // 只按视口算高度，不去动宿主滚动容器的位置：那个容器里装的是对话列表，
        // 一旦把它滚到顶再还原，切回对话页就会落在最早的一条上（S252.2）。
        const measure = () => {
          const rect = el.getBoundingClientRect();
          const top = Number.isFinite(rect.top) ? rect.top : 0;
          const available = window.innerHeight - top - 16;
          setHeight(Math.max(320, available));
        };
        measure();
        const observer = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
        if (observer !== null) observer.observe(document.body);
        window.addEventListener("resize", measure);
        return () => {
          if (observer !== null) observer.disconnect();
          window.removeEventListener("resize", measure);
        };
      }, [ref]);
      return height;
    }
    /** 活动条（S230）：VSCode 最左侧那列，点一个换一次左栏内容。 */
    function ActivityBar(props) {
      const items = props.items ?? [];
      const button = (item) =>
        e(
          "button",
          {
            key: item.key,
            type: "button",
            title: item.title,
            "aria-label": item.title,
            "aria-pressed": props.active === item.key,
            "data-on": props.active === item.key ? "1" : "0",
            onClick: () => props.onPick(item.key),
          },
          item.icon === undefined ? null : icon(item.icon),
          e("span", { key: "label" }, item.label),
        );
      const top = items.filter((item) => item.key !== "chat");
      const bottom = items.filter((item) => item.key === "chat");
      return e(
        "div",
        {
          key: "activity",
          className: "d32-activity",
          style: { flex: "0 0 56px", flexShrink: 0, flexGrow: 0, width: "56px", minWidth: "56px", maxWidth: "56px" },
        },
        e("div", { key: "top", style: { display: "flex", flexDirection: "column" } }, top.map(button)),
        e("div", { key: "bottom", style: { display: "flex", flexDirection: "column" } }, bottom.map(button)),
      );
    }


    /** 编辑器页签（S230）：一个文件一个页签，右侧可关；空工程时留一个占位。 */
    function EditorTabs(props) {
      const opened = props.open === undefined ? [] : props.open;
      return e(
        "div",
        {
          className: "d32-editor-tabs",
          style: { flex: "0 0 35px", overflowX: "auto", minWidth: 0 },
        },
        opened.length === 0
          ? e(
              "div",
              {
                style: {
                  display: "flex",
                  alignItems: "center",
                  padding: "0 12px",
                  fontFamily: D32_UI_FONT,
                  fontSize: "11.5px",
                  opacity: 0.55,
                },
              },
              "没有打开的文件",
            )
          : opened.map((path) =>
              e(
                "div",
                {
                  key: path,
                  "data-tab": "1",
                  "data-on": path === props.current ? "1" : "0",
                  title: path + (props.dirty.indexOf(path) >= 0 ? "（未保存）" : ""),
                  onClick: () => props.onPick(path),
                  style: {
                    display: "flex",
                    alignItems: "center",
                    gap: "8px",
                    padding: "0 8px 0 10px",
                    borderRight: D32_HAIR,
                    background: "transparent",
                    fontFamily: D32_UI_FONT,
                    fontSize: "12px",
                    whiteSpace: "nowrap",
                    cursor: "pointer",
                    flex: "0 0 auto",
                    maxWidth: "220px",
                    minWidth: 0,
                    overflow: "hidden",
                  },
                },
                e(
                  "span",
                  { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
                  path.split("/").pop() + (props.dirty.indexOf(path) >= 0 ? " ●" : ""),
                ),
                e(
                  "button",
                  {
                    type: "button",
                    title: "关闭这个文件",
                    "aria-label": "关闭文件",
                    className: "d32-tab-close",
                    onClick: (event) => {
                      event.stopPropagation();
                      props.onClose(path);
                    },
                  },
                  icon("close"),
                ),
              ),
            ),
      );
    }

    /* ---------------------- 会话右栏（S242）：与对话页同一条历史 ---------------------- */

    /**
     * 宿主给 conversation.view 既不给会话 id、也不给自带输入框，所以右栏读的是宿主留在
     * DOM 上的会话 id、写的是同一个 agent 的 followup —— 与对话页同一条历史，不是两份。
     */
    const CHAT_POLL_MS = 1200;
    const CHAT_MAX_TEXT = 8000;

    /** 从挂载点往上找宿主打的会话标记；第一帧可能还没打上，补一次。 */
    function useChatSessionId(shellRef) {
      const [id, setId] = useState("");
      useEffect(() => {
        const node = shellRef === null ? null : shellRef.current;
        if (node === null || node === undefined || typeof node.closest !== "function") return undefined;
        const read = () => {
          const root = node.closest("[data-conversation-session]");
          const next = root === null || root === undefined ? "" : String(root.getAttribute("data-conversation-session") ?? "");
          if (next !== "") setId(next);
          else if (apiSessionId !== "") setId(apiSessionId);
        };
        read();
        const timer = window.setTimeout(read, 400);
        return () => window.clearTimeout(timer);
      }, []);
      return id;
    }

    /**
     * 宿主在会话区下面只画一个输入框，所有视图共用。视图不能拿走它（那是宿主自己的槽位），
     * 只能从本视图往上找到它并临时隐藏；卸载时还原。用 DOM 关系而不是样式表，是因为
     * 样式的优先级、:has() 支持和属性名都随宿主版本变。
     */
    /* 草稿（S252）：按会话存一份，切走再回来不会丢；离开这个视图时把它交给宿主自己的输入框，
       这样在「对话」页接着写也不会断。 */
    const chatDraftKey = (sessionId) => "dsh-stm32:chat-draft:" + sessionId;
    const ASSIST_THREADS_LIMIT = 20;
    function assistThreadsKey(projectDir) {
      return "dsh-stm32:assist-threads:" + String(projectDir ?? "");
    }
    function readAssistThreads(projectDir) {
      try {
        const raw = window.localStorage.getItem(assistThreadsKey(projectDir));
        const parsed = raw === null ? [] : JSON.parse(raw);
        return Array.isArray(parsed) === true ? parsed : [];
      } catch (error) {
        return [];
      }
    }
    function writeAssistThreads(projectDir, threads) {
      try {
        window.localStorage.setItem(assistThreadsKey(projectDir), JSON.stringify(threads.slice(0, ASSIST_THREADS_LIMIT)));
      } catch (error) {
        /* 存不下就算了：本轮的记录还在内存里，不影响问答。 */
      }
    }
    function readRightMode() {
      try {
        const raw = window.localStorage.getItem("dsh-stm32:right-mode");
        return raw === "assist" ? "assist" : "chat";
      } catch (error) {
        return "chat";
      }
    }
    function writeRightMode(mode) {
      try {
        window.localStorage.setItem("dsh-stm32:right-mode", String(mode));
      } catch (error) {
        /* 同上。 */
      }
    }
    function readChatDraft(sessionId) {
      if (sessionId === "") return "";
      try {
        const stored = window.localStorage.getItem(chatDraftKey(sessionId));
        return typeof stored === "string" ? stored : "";
      } catch {
        return "";
      }
    }
    function writeChatDraft(sessionId, text) {
      if (sessionId === "") return;
      try {
        if (text === "") window.localStorage.removeItem(chatDraftKey(sessionId));
        else window.localStorage.setItem(chatDraftKey(sessionId), text);
      } catch {
        /* 存档不可用就只留在内存里 */
      }
    }
    /**
     * 量出宿主给这个视图的那块地方（S255）。
     *
     * 视图挂在宿主的会话区里，而那块地方是 flex/grid 的一部分：祖先一旦按内容收缩，我们无论怎么写 width:100%
     * 都会被压成一条。这里改成"量出宿主给的矩形，再按固定定位铺上去"，不再参与祖先的宽度计算。
     */
    function useHostRect(shellRef) {
      const [rect, setRect] = React.useState(null);
      useEffect(() => {
        const node = shellRef === null || shellRef === undefined ? null : shellRef.current;
        if (node === null || node === undefined || typeof node.closest !== "function") return undefined;
        const host = node.closest("[data-conversation-content]") ?? node.parentElement;
        if (host === null || host === undefined) return undefined;
        let alive = true;
        const measure = () => {
          if (!alive) return;
          const box = host.getBoundingClientRect();
          if (!(box.width > 0) || !(box.height > 0)) {
            setRect(null);
            return;
          }
          const left = Math.max(0, box.left);
          const top = Math.max(0, box.top);
          setRect({
            top,
            left,
            width: Math.max(0, Math.min(box.width, window.innerWidth - left)),
            height: Math.max(0, Math.min(box.height, window.innerHeight - top)),
          });
        };
        measure();
        const observer = new window.ResizeObserver(measure);
        observer.observe(host);
        window.addEventListener("resize", measure);
        window.addEventListener("scroll", measure, true);
        return () => {
          alive = false;
          observer.disconnect();
          window.removeEventListener("resize", measure);
          window.removeEventListener("scroll", measure, true);
        };
      }, []);
      return rect;
    }
    /** 读宿主输入框现在的文字（Lexical 的 contenteditable 用 textContent；旧宿主的 textarea 用 value）。 */
    function readComposerText(seat) {
      if (seat === null || seat === undefined) return "";
      const editor = typeof seat.querySelector === "function" ? seat.querySelector("[data-composer-input]") : null;
      if (editor !== null && editor !== undefined) return String(editor.textContent ?? "");
      const area = typeof seat.querySelector === "function" ? seat.querySelector("textarea") : null;
      if (area !== null && area !== undefined) return String(area.value ?? "");
      return "";
    }
    /**
     * 把文本整篇写进宿主输入框（S253 / S254）。
     *
     * 宿主的输入框是 Lexical 的 contenteditable（`[data-composer-input]`），在 DOM 上直接改文字会被它的模型覆盖，
     * 唯一能让它认的入口是 paste 事件；先全选再粘贴，等于「用这段文字替换整篇」，删字也能同步过去。
     * textarea 形态的旧宿主仍然走原生 setter + input 事件。
     */
    /** 把焦点还给原来的元素：写宿主要先给它焦点，写完整篇必须还回来，否则在调试台打字每敲一个字都会跳走（S270）。 */
    /** 面板输入框的插入点：往宿主写会临时抢焦点，抢完要把光标放回原处（S277）。 */
    function captureCaret(node) {
      if (node === null || node === undefined) return null;
      if (typeof node.selectionStart !== "number") return null;
      return { start: node.selectionStart, end: node.selectionEnd };
    }
    function restoreCaret(node, caret) {
      if (node === null || node === undefined || caret === null) return;
      if (typeof node.setSelectionRange !== "function") return;
      try {
        node.setSelectionRange(caret.start, caret.end);
      } catch {
        /* 元素已经不可见时浏览器会拒绝，忽略即可 */
      }
    }
    function restoreFocus(node) {
      if (node === null || node === undefined) return;
      if (typeof node.focus !== "function") return;
      if (document.activeElement === node) return;
      try {
        node.focus({ preventScroll: true });
      } catch {
        node.focus();
      }
    }

    /* 同一个 seat 最近一次写进去的文字：视图可能被挂两次（旧实例还没卸载、新实例已经挂上），
       没有这个记号，两边各 flush 一次就会把同一段文字粘两遍（S275）。 */
    const composerWrites = new WeakMap();
    function writeComposer(seat, text) {
      if (seat === null || seat === undefined) return;
      const value = String(text ?? "");
      if (composerWrites.get(seat) === value) return;
      if (readComposerText(seat) === value) {
        composerWrites.set(seat, value);
        return;
      }
      composerWrites.set(seat, value);
      const previous = document.activeElement;
      const caret = captureCaret(previous);
      const editor = typeof seat.querySelector === "function" ? seat.querySelector("[data-composer-input]") : null;
      if (editor !== null && editor !== undefined) {
        if (typeof editor.focus === "function") editor.focus();
        const selection = window.getSelection();
        if (selection !== null) {
          const range = document.createRange();
          range.selectNodeContents(editor);
          selection.removeAllRanges();
          selection.addRange(range);
        }
        if (value === "") {
          editor.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }));
          restoreFocus(previous);
          restoreCaret(previous, caret);
          return;
        }
        const data = new window.DataTransfer();
        data.setData("text/plain", value);
        editor.dispatchEvent(new window.ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
        restoreFocus(previous);
        restoreCaret(previous, caret);
        /* Lexical 可能把这次 paste 排到微任务里，DOM 上的文字稍后才变（S275）；下一帧只复核一次，不再重写，避免内容翻倍。 */
        window.setTimeout(() => {
          if (readComposerText(seat) === value) return;
          const again = window.getSelection();
          if (again !== null) {
            if (typeof editor.focus === "function") editor.focus();
            const range = document.createRange();
            range.selectNodeContents(editor);
            again.removeAllRanges();
            again.addRange(range);
          }
          const retry = new window.DataTransfer();
          retry.setData("text/plain", value);
          editor.dispatchEvent(new window.ClipboardEvent("paste", { clipboardData: retry, bubbles: true, cancelable: true }));
          restoreFocus(previous);
          restoreCaret(previous, caret);
        }, 0);
        return;
      }
      const area = typeof seat.querySelector === "function" ? seat.querySelector("textarea") : null;
      if (area === null || area === undefined) return;
      const descriptor = Object.getOwnPropertyDescriptor(window.HTMLTextAreaElement.prototype, "value");
      if (descriptor !== undefined && typeof descriptor.set === "function") descriptor.set.call(area, value);
      else area.value = value;
      area.dispatchEvent(new window.Event("input", { bubbles: true }));
      restoreFocus(previous);
      restoreCaret(previous, caret);
    }
    /** 宿主把输入框放在 [data-conversation-scroll] 里的 [data-composer-seat] 下（S252.6），找不到就退回整个文档。 */
    function composerSeatOf(shellRef) {
      const node = shellRef === null || shellRef === undefined ? null : shellRef.current;
      if (node !== null && node !== undefined && typeof node.closest === "function") {
        const scroller = node.closest("[data-conversation-scroll]") ?? node.closest("[data-conversation-content]");
        const seat = scroller === null || scroller === undefined ? null : scroller.querySelector("[data-composer-seat]");
        if (seat !== null && seat !== undefined) return seat;
      }
      return document.querySelector("[data-composer-seat]");
    }

    /**
     * 两个输入框在「切页签」这一下互换内容（S278）。
     *
     * 用户只有一块屏幕，不可能同时看着两个框，所以不需要逐字同步：进调试台时把宿主的字整篇搬过来，
     * 回对话时把这边打的整篇搬过去，就够了。
     *
     * 判据不能靠宿主的生命周期——宿主切页签既不卸载本视图，也不改 document.visibilityState。
     * 这里只看「面板输入框自己还有没有盒子」：从没有盒子变成有盒子 = 进来了，反之 = 出去了。
     */
    function useComposerBridge(shellRef, onAdopt, getDraft, sessionKey) {
      const adoptRef = React.useRef(onAdopt);
      adoptRef.current = onAdopt;
      const draftRef = React.useRef(getDraft);
      draftRef.current = getDraft;
      const touchedRef = React.useRef(false);
      const adoptOnce = useCallback(() => {
        const seat = composerSeatOf(shellRef);
        if (seat === null || seat === undefined) return;
        adoptRef.current(readComposerText(seat));
        touchedRef.current = false;
      }, []);
      const pushOnce = useCallback(() => {
        const seat = composerSeatOf(shellRef);
        if (seat === null || seat === undefined) return;
        writeComposer(seat, String(draftRef.current() ?? ""));
      }, []);
      /* 挂载（含会话 id 晚到的第二次）先把宿主已有的字搬过来。 */
      useEffect(() => {
        adoptOnce();
      }, [sessionKey]);
      /* 切页签判据：面板输入框在不在渲染树里、有没有盒子。 */
      useEffect(() => {
        const panelBox = () => document.querySelector("[data-d32-composer]");
        const isVisible = () => {
          const node = panelBox();
          return node !== null && node !== undefined && node.getClientRects().length > 0;
        };
        let wasVisible = isVisible();
        const tick = () => {
          const visible = isVisible();
          if (visible === wasVisible) return;
          wasVisible = visible;
          if (visible) {
            adoptOnce();
            return;
          }
          if (touchedRef.current !== true) return;
          touchedRef.current = false;
          pushOnce();
        };
        const onInput = (event) => {
          const target = event.target;
          if (target === null || target === undefined) return;
          if (typeof target.matches !== "function") return;
          if (target.matches("[data-d32-composer]")) touchedRef.current = true;
        };
        document.addEventListener("input", onInput, true);
        const timer = window.setInterval(tick, 200);
        return () => {
          window.clearInterval(timer);
          document.removeEventListener("input", onInput, true);
          if (touchedRef.current !== true) return;
          touchedRef.current = false;
          pushOnce();
        };
      }, []);
      /* 隐藏宿主输入框（离屏而不是 display:none：隐藏元素没有选区，paste 会变成追加，S275）。 */
      useEffect(() => {
        const seat = composerSeatOf(shellRef);
        if (seat === null || seat === undefined) return undefined;
        const before = seat.getAttribute("style");
        seat.style.position = "fixed";
        seat.style.left = "-10000px";
        seat.style.top = "0px";
        seat.style.width = "600px";
        seat.style.opacity = "0";
        seat.style.pointerEvents = "none";
        const onHidden = () => {
          if (document.visibilityState === "hidden") pushOnce();
        };
        document.addEventListener("visibilitychange", onHidden);
        window.addEventListener("pagehide", pushOnce);
        return () => {
          document.removeEventListener("visibilitychange", onHidden);
          window.removeEventListener("pagehide", pushOnce);
          pushOnce();
          if (before === null) seat.removeAttribute("style");
          else seat.setAttribute("style", before);
        };
      }, []);
      return pushOnce;
    }
    /** 一次拉一屏尾部；轮询而不是长连接，失败时保留已经画出来的消息。 */
    function useChatLog(sessionId) {
      const [log, setLog] = useState({ messages: [], error: "" });
      const [version, setVersion] = useState(0);
      useEffect(() => {
        if (sessionId === "") return undefined;
        let stopped = false;
        const pull = () => {
          callApi("GET", "chat/events?sessionId=" + encodeURIComponent(sessionId))
            .then((result) => {
              if (stopped) return;
              if (result.ok === true) {
                const list = result.value.messages;
                setLog({ messages: Array.isArray(list) ? list : [], error: "" });
                return;
              }
              setLog((prev) => ({ messages: prev.messages, error: result.error }));
            })
            .catch((error) => {
              if (stopped) return;
              setLog((prev) => ({ messages: prev.messages, error: describeError(error) }));
            });
        };
        pull();
        const timer = window.setInterval(pull, CHAT_POLL_MS);
        const wake = () => {
          if (stopped) return;
          pull();
        };
        window.addEventListener("focus", wake);
        document.addEventListener("visibilitychange", wake);
        return () => {
          stopped = true;
          window.clearInterval(timer);
          window.removeEventListener("focus", wake);
          document.removeEventListener("visibilitychange", wake);
        };
      }, [sessionId, version]);
      return { log: log, reload: () => setVersion((count) => count + 1) };
    }

    /** 折叠行：思考与工具调用是路，不是答案，默认收起，标签说明里面是什么。 */
    function DockFold(props) {
      const [open, setOpen] = useState(false);
      return e(
        "div",
        { style: { display: "flex", flexDirection: "column", minWidth: 0 } },
        e(
          "button",
          {
            type: "button",
            onClick: () => setOpen((value) => !value),
            style: {
              display: "flex",
              alignItems: "baseline",
              gap: "6px",
              width: "100%",
              padding: "1px 0",
              border: "none",
              background: "transparent",
              cursor: "pointer",
              font: "inherit",
              fontSize: "12px",
              lineHeight: 1.6,
              color: "var(--d32-text-3)",
              textAlign: "left",
            },
          },
          e("span", { style: { width: "8px", flex: "none" } }, open === true ? "▾" : "▸"),
          e(
            "span",
            { style: { flex: "1 1 auto", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } },
            props.label,
          ),
        ),
        open === true
          ? e(
              "div",
              {
                style: {
                  margin: "2px 0 4px 8px",
                  paddingLeft: "8px",
                  borderLeft: "1px solid var(--d32-line)",
                  color: "var(--d32-text-2)",
                  maxHeight: "280px",
                  overflowY: "auto",
                  display: "flex",
                  flexDirection: "column",
                  gap: "6px",
                  fontSize: "12px",
                },
              },
              props.children ?? props.items.map((item, index) =>
                e(
                  "div",
                  { key: "i" + String(index), style: { display: "flex", flexDirection: "column", gap: "1px", minWidth: 0 } },
                  item.label === "" ? null : e("div", { style: { fontSize: "11px", color: "var(--d32-text-3)" } }, item.label),
                  e("div", { style: { whiteSpace: "pre-wrap", wordBreak: "break-word", lineHeight: 1.6 } }, item.text),
                ),
              ),
            )
          : null,
      );
    }

    function dockHeadline(text) {
      const line = String(text === null || text === undefined ? "" : text).split("\n")[0].trim();
      return line.length > 48 ? line.slice(0, 48) + "…" : line;
    }

    /** 一条消息只给一个折叠：里面才是逐步的思考与工具调用，展开一层能看步数，再展开看每步。 */
    function dockStepsLabel(steps) {
      return "思考与工具调用 · " + String(steps.length) + " 步";
    }

    function dockStepLabel(step, index) {
      let reasoning = 0;
      let calls = 0;
      for (const part of step.parts ?? []) {
        if (part !== null && part !== undefined && part.kind === "reasoning") reasoning += 1;
        if (part !== null && part !== undefined && part.kind === "tool") calls += 1;
      }
      const bits = [];
      if (reasoning > 0) bits.push("思考 " + String(reasoning) + " 段");
      if (calls > 0) bits.push("工具 " + String(calls) + " 个");
      return "第 " + String(step.step === undefined ? index + 1 : step.step) + " 步 · " + bits.join(" / ");
    }

    const DOCK_CODE = {
      margin: "4px 0",
      padding: "6px 8px",
      background: "var(--d32-panel)",
      border: "1px solid var(--d32-line)",
      borderRadius: "6px",
      whiteSpace: "pre-wrap",
      wordBreak: "break-word",
      fontSize: "11.5px",
      lineHeight: 1.55,
      fontFamily: D32_FONT_CODE,
      overflowX: "auto",
    };
    const DOCK_MONO = {
      padding: "0 3px",
      background: "var(--d32-panel)",
      border: "1px solid var(--d32-line)",
      borderRadius: "4px",
      fontFamily: D32_FONT_CODE,
      fontSize: "0.94em",
    };
    const DOCK_INLINE = /(\*\*[^*\n]+\*\*|`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\)|\*[^*\n]+\*|_[^_\n]+_)/gu;

    /** 行内：加粗、行内代码、链接、斜体；其余原样。 */
    function dockInline(text) {
      const source = String(text === null || text === undefined ? "" : text);
      const out = [];
      let last = 0;
      DOCK_INLINE.lastIndex = 0;
      let match = DOCK_INLINE.exec(source);
      while (match !== null) {
        if (match.index > last) out.push(source.slice(last, match.index));
        const token = match[1];
        const key = "s" + String(out.length);
        if (token.slice(0, 2) === "**") out.push(e("strong", { key: key, style: { fontWeight: 600 } }, token.slice(2, -2)));
        else if (token.charAt(0) === "`") out.push(e("code", { key: key, style: DOCK_MONO }, token.slice(1, -1)));
        else if (token.charAt(0) === "[") {
          const cut = token.indexOf("](");
          out.push(
            e("a", { key: key, href: token.slice(cut + 2, -1), target: "_blank", rel: "noreferrer", style: { color: "var(--d32-accent)", textDecoration: "underline" } }, token.slice(1, cut)),
          );
        } else out.push(e("em", { key: key, style: { fontStyle: "italic" } }, token.slice(1, -1)));
        last = match.index + token.length;
        match = DOCK_INLINE.exec(source);
      }
      if (last < source.length) out.push(source.slice(last));
      return out;
    }

    /** 块级：代码围墙、标题、分隔线、列表、引用、段落；段落内的换行保留。 */
    function dockMarkdown(text) {
      const lines = String(text === null || text === undefined ? "" : text).replace(/\r\n?/gu, "\n").split("\n");
      const blocks = [];
      let paragraph = [];
      let list = null;
      let fence = null;
      const flushParagraph = () => {
        if (paragraph.length === 0) return;
        const children = [];
        paragraph.forEach((line, index) => {
          if (index > 0) children.push(e("br", { key: "b" + String(index) }));
          children.push(...dockInline(line));
        });
        blocks.push(e("div", { key: "p" + String(blocks.length), style: { whiteSpace: "pre-wrap", wordBreak: "break-word" } }, children));
        paragraph = [];
      };
      const flushList = () => {
        if (list === null) return;
        blocks.push(
          e(
            list.ordered === true ? "ol" : "ul",
            {
              key: "l" + String(blocks.length),
              style: { margin: "2px 0", paddingLeft: "18px", display: "flex", flexDirection: "column", gap: "1px", listStyleType: list.ordered === true ? "decimal" : "disc" },
            },
            list.items.map((item, index) =>
              e("li", { key: "i" + String(index), style: { whiteSpace: "pre-wrap", wordBreak: "break-word" } }, dockInline(item)),
            ),
          ),
        );
        list = null;
      };
      for (const line of lines) {
        if (fence !== null) {
          if (/^\s*```/u.test(line)) {
            blocks.push(e("pre", { key: "c" + String(blocks.length), style: DOCK_CODE }, fence.join("\n")));
            fence = null;
          } else fence.push(line);
          continue;
        }
        if (/^\s*```/u.test(line)) {
          flushParagraph();
          flushList();
          fence = [];
          continue;
        }
        if (/^\s*$/u.test(line)) {
          flushParagraph();
          flushList();
          continue;
        }
        const heading = /^(#{1,6})\s+(.*)$/u.exec(line);
        if (heading !== null) {
          flushParagraph();
          flushList();
          const size = heading[1].length <= 2 ? 13.5 : 12.5;
          blocks.push(
            e(
              "div",
              { key: "h" + String(blocks.length), style: { margin: heading[1].length <= 2 ? "6px 0 2px" : "4px 0 1px", fontSize: String(size) + "px", fontWeight: 600, lineHeight: 1.5, whiteSpace: "pre-wrap", wordBreak: "break-word" } },
              dockInline(heading[2]),
            ),
          );
          continue;
        }
        if (/^\s*(---+|\*\*\*+)\s*$/u.test(line)) {
          flushParagraph();
          flushList();
          blocks.push(e("hr", { key: "r" + String(blocks.length), style: { margin: "6px 0", border: "none", borderTop: "1px solid var(--d32-line)" } }));
          continue;
        }
        const ordered = /^\s*(\d+)[.)]\s+(.*)$/u.exec(line);
        const bullet = ordered === null ? /^\s*[-*+]\s+(.*)$/u.exec(line) : null;
        if (ordered !== null || bullet !== null) {
          flushParagraph();
          const wantsOrdered = ordered !== null;
          if (list !== null && list.ordered !== wantsOrdered) flushList();
          if (list === null) list = { ordered: wantsOrdered, items: [] };
          list.items.push(ordered !== null ? ordered[2] : bullet[1]);
          continue;
        }
        const quote = /^\s*>\s?(.*)$/u.exec(line);
        if (quote !== null) {
          flushParagraph();
          flushList();
          blocks.push(
            e(
              "div",
              { key: "q" + String(blocks.length), style: { margin: "2px 0", paddingLeft: "8px", borderLeft: "2px solid var(--d32-line)", color: "var(--d32-text-2)", whiteSpace: "pre-wrap", wordBreak: "break-word" } },
              dockInline(quote[1]),
            ),
          );
          continue;
        }
        paragraph.push(line);
      }
      if (fence !== null) blocks.push(e("pre", { key: "c" + String(blocks.length), style: DOCK_CODE }, fence.join("\n")));
      flushParagraph();
      flushList();
      return blocks;
    }

    const DOCK_BTN = {
      padding: "0 10px",
      height: "26px",
      fontSize: "12px",
      fontFamily: "inherit",
      color: "var(--d32-text)",
      background: "transparent",
      border: "1px solid var(--d32-line)",
      borderRadius: "6px",
      cursor: "pointer",
    };
    const DOCK_FIELD = {
      width: "100%",
      boxSizing: "border-box",
      resize: "none",
      minHeight: "62px",
      padding: "6px 8px",
      fontFamily: "inherit",
      fontSize: "12px",
      lineHeight: 1.55,
      color: "var(--d32-text)",
      background: "var(--d32-panel)",
      border: "1px solid var(--d32-line-2)",
      borderRadius: "6px",
      outline: "none",
    };

    /**
     * 右栏：本会话的镜像，带自己的输入框（Enter 发送、Shift+Enter 换行）。
     *
     * 发送前把字留在输入框里：会话拒收时显示原因，不假装发出去了。
     */
  /* 围栏语言与上下文行数按扩展名给（S281）。放模块级：右栏拼引用块也要用，
     写在 CodeEditor 里就够不到，点发送会抛 ReferenceError——表现就是「点了没反应」（S288）。 */
  /** 字节 → "48 65 6C" 这种可读十六进制。 */
  function bytesToHexText(bytes) {
    const parts = [];
    for (let i = 0; i < bytes.length; i += 1) parts.push(bytes[i].toString(16).toUpperCase().padStart(2, "0"));
    return parts.join(" ");
  }

  /** 原文按 UTF-8 编成字节再写成十六进制。 */
  function utf8TextToHex(text) {
    if (typeof TextEncoder === "function") return bytesToHexText(new TextEncoder().encode(String(text)));
    return bytesToHexText(Array.from(String(text), (ch) => ch.charCodeAt(0) & 0xff));
  }

  /** "48 65" 或 "4865" → 文本；不是合法十六进制时返回 null。 */
  function hexTextToUtf8(text) {
    const compact = String(text).replace(/[\s:]/gu, "");
    if (compact === "" || !/^[0-9a-fA-F]+$/u.test(compact) || compact.length % 2 !== 0) return null;
    const bytes = [];
    for (let i = 0; i < compact.length; i += 2) bytes.push(Number.parseInt(compact.slice(i, i + 2), 16));
    if (typeof TextDecoder === "function") {
      try {
        return new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(bytes));
      } catch (error) {
        return null;
      }
    }
    return String.fromCharCode.apply(null, bytes);
  }

  /** 按当前编码改写一行：HEX 模式下原文变十六进制，UTF-8 模式下行本来就是十六进制就译回文本。 */
  function lineInEncoding(line, encoding) {
    const raw = String(line);
    if (/^(→|←)/u.test(raw)) return raw;
    if (encoding === "hex") {
      const compact = raw.replace(/\s/gu, "");
      if (compact !== "" && /^[0-9a-fA-F]+$/u.test(compact) && compact.length % 2 === 0) return raw.trim().toUpperCase();
      return utf8TextToHex(raw);
    }
    const decoded = hexTextToUtf8(raw);
    return decoded === null ? raw : decoded;
  }

  const languageOf = (path) => {
    const name = String(path ?? "").toLowerCase();
    const dot = name.lastIndexOf(".");
    const ext = dot < 0 ? "" : name.slice(dot + 1);
    if (ext === "ioc") return "ini";
    if (ext === "c" || ext === "h") return "c";
    if (ext === "cpp" || ext === "cc" || ext === "cxx" || ext === "hpp") return "cpp";
    if (ext === "s" || ext === "asm") return "asm";
    if (ext === "ld") return "ld";
    if (ext === "md") return "markdown";
    if (ext === "json") return "json";
    if (ext === "cmake" || ext === "txt") return "cmake";
    if (ext === "py") return "python";
    if (ext === "sh" || ext === "bash") return "bash";
    if (ext === "ts" || ext === "tsx") return "typescript";
    if (ext === "js" || ext === "jsx" || ext === "mjs") return "javascript";
    return "";
  };
  const contextSpanOf = (path) => (/\u002e(ioc|conf|ini|cfg|json|txt)$/u.test(String(path ?? "").toLowerCase()) ? 2 : 5);

    function ChatDock(props) {
      const sessionId = props.sessionId;
      const chat = useChatLog(sessionId);
      const messages = chat.log.messages;
      /* 草稿归上层所有（S252）：切页签、切到别的视图再回来都要还在。 */
      const draft = props.draft === undefined ? "" : props.draft;
      const setDraft = props.onDraftChange;
      /* 引用随草稿一起走：显示成一个小块，发送时才展开成带路径与行号的引用（S252.6）。 */
      const quotes = Array.isArray(props.quotes) ? props.quotes : [];
      const dropQuote = props.onDropQuote;
      const [fail, setFail] = useState("");
      /* 发送成功的回执（S287）：点了没反应时，至少要能看出「发出了」还是「被拒了」。 */
      const [note, setNote] = useState("");
      const [busy, setBusy] = useState(false);
      const listRef = React.useRef(null);
      const inputRef = React.useRef(null);
      /* 发送后把焦点还给输入框：宿主的会话面板会抢焦点，丢了就得用手点回来（S268）。 */
      const refocus = () => {
        window.requestAnimationFrame(() => {
          const node = inputRef.current;
          if (node === null || node === undefined) return;
          try {
            node.focus({ preventScroll: true });
          } catch (error) {
            node.focus();
          }
        });
      };
      // 跟住尾部：这一栏就是看最新一条的地方，它按定义在底部。
      useEffect(() => {
        const node = listRef.current;
        if (node !== null && node !== undefined) node.scrollTop = node.scrollHeight;
      }, [messages.length, busy]);
      const submit = () => {
        const quoted = quotes
          .map((item) => {
            const head =
              "> " +
              String(item.path) +
              "#L" +
              String(item.from) +
              (item.to === item.from ? "" : "-L" + String(item.to)) +
              (String(item.sha ?? "") === "" ? "" : "（sha " + String(item.sha) + "）") +
              "\n";
            const lang = languageOf(item.path);
            const fence = lang === "" ? "~~~" : "~~~" + lang;
            const span = contextSpanOf(item.path);
            const context =
              String(item.context ?? "") === ""
                ? ""
                : "> 上下文（第 " + String(Math.max(1, item.from - span)) + "-" + String(item.to + span) + " 行）\n\n" + fence + "\n" + String(item.context) + "\n~~~\n\n";
            return head + "\n" + context + "> 选中的这段：\n\n" + fence + "\n" + String(item.text) + "\n~~~\n\n";
          })
          .join("");
        const text = (quoted + String(draft ?? "")).trim();
        if (text === "") {
          setFail("输入框是空的：先写一句话再发送。");
          return;
        }
        if (busy === true) {
          setFail("上一条还在发送：等它回来再发。");
          return;
        }
        if (sessionId === "") {
          setFail("还没拿到会话 id：把左侧「对话」页签点一下，再回到这里发送。");
          return;
        }
        if (text.length > CHAT_MAX_TEXT) {
          setFail("一条消息最多 " + String(CHAT_MAX_TEXT) + " 字。");
          return;
        }
        setBusy(true);
        setFail("");
        setNote("");
        callApi("POST", "chat/send", { sessionId: sessionId, text: text })
          .then((result) => {
            setBusy(false);
            if (result.ok !== true) {
              setFail(result.error);
              return;
            }
            setDraft("");
            if (typeof props.onClearQuotes === "function") props.onClearQuotes();
            setNote("已发送 · " + new Date().toLocaleTimeString("zh-CN", { hour12: false }));
            chat.reload();
            refocus();
          })
          .catch((error) => {
            setBusy(false);
            setFail(describeError(error));
          });
      };
      const onKeyDown = (event) => {
        if (event === null || event === undefined || event.key !== "Enter") return;
        // 输入法用 Enter 结束候选词，这里发送会把词吞掉。
        if (event.isComposing === true || event.keyCode === 229) return;
        if (event.shiftKey === true || event.altKey === true || event.ctrlKey === true || event.metaKey === true) return;
        event.preventDefault();
        submit();
      };
      const rows = React.useMemo(
        () =>
          messages.map((message, index) => {
            const mine = message.role === "user";
            const steps = mine === true || !Array.isArray(message.steps) ? [] : message.steps;
            const body =
              mine === true
                ? message.text
                : [
                    steps.length === 0
                      ? null
                      : e(DockFold, {
                          key: "steps",
                          label: dockStepsLabel(steps),
                          children: steps.map((step, stepIndex) =>
                            e(DockFold, {
                              key: "s" + String(stepIndex),
                              label: dockStepLabel(step, stepIndex),
                              items: (step.parts ?? []).map((part) => ({
                                label:
                                  part.kind === "reasoning"
                                    ? "思考 · " + dockHeadline(part.text)
                                    : "工具调用 · " + String(part.name ?? "tool"),
                                text: String(part.text ?? ""),
                              })),
                            }),
                          ),
                        }),
                    ...dockMarkdown(message.text),
                  ];
            return e(
              "div",
              {
                key: String(message.seq) + "-" + String(index),
                style: {
                  alignSelf: mine === true ? "flex-end" : "stretch",
                  maxWidth: mine === true ? "92%" : "100%",
                  padding: mine === true ? "7px 9px" : "2px 0",
                  borderRadius: "var(--d32-r)",
                  border: mine === true ? "1px solid var(--d32-line)" : "none",
                  background: mine === true ? "var(--d32-panel)" : "transparent",
                  fontSize: "12px",
                  lineHeight: 1.6,
                  color: "var(--d32-text)",
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-word",
                  display: "flex",
                  flexDirection: "column",
                  gap: "2px",
                },
              },
              body,
            );
          }),
        [messages],
      );
      const empty = sessionId === "" ? "正在定位当前会话…" : messages.length === 0 ? "这个会话还没有消息。" : "";
      return e(
        "div",
        { style: { display: "flex", flexDirection: "column", flex: "1 1 auto", minHeight: 0 } },
        e(
          "div",
          { key: "head", style: { display: "flex", alignItems: "center", gap: "8px", flex: "0 0 30px", padding: "0 10px 0 12px", borderBottom: D32_HAIR } },
          e("span", { style: { flex: "1 1 auto", fontSize: "12px", color: "var(--d32-text-3)" } }, "对话 · 与本会话同一条历史"),
          e("button", { type: "button", onClick: props.onClose, style: DOCK_BTN, title: "收起会话栏" }, "收起"),
        ),
        e(
          "div",
          {
            key: "log",
            ref: listRef,
            style: { flex: "1 1 auto", minHeight: 0, overflowY: "auto", overscrollBehavior: "contain", display: "flex", flexDirection: "column", gap: "6px", padding: "10px" },
          },
          empty === "" ? null : e("div", { style: { color: "var(--d32-text-3)", fontSize: "12px" } }, empty),
          rows,
        ),
        chat.log.error === "" ? null : e("div", { key: "err", style: { padding: "0 10px 6px", color: D32_ERR, fontSize: "12px" } }, chat.log.error),
        fail === "" ? null : e("div", { key: "fail", style: { padding: "0 10px 6px", color: D32_ERR, fontSize: "12px" } }, fail),
        note === "" ? null : e("div", { key: "note", "data-d32-send-note": "1", style: { padding: "0 10px 6px", color: "var(--d32-text-3)", fontSize: "11px" } }, note),
        e(
          "div",
          { key: "input", style: { borderTop: D32_HAIR, padding: "10px", display: "flex", flexDirection: "column", gap: "6px" } },
          quotes.length === 0
            ? null
            : e(
                "div",
                { key: "quotes", style: { display: "flex", flexWrap: "wrap", gap: "6px" } },
                quotes.map((item, index) =>
                  e(
                    "span",
                    {
                      key: String(item.path) + "-" + String(index),
                      className: "d32-quote-chip",
                      title: String(item.text),
                      style: {
                        display: "inline-flex",
                        alignItems: "center",
                        gap: "6px",
                        maxWidth: "100%",
                        padding: "2px 8px",
                        borderRadius: "6px",
                        border: "1px solid var(--d32-line-2)",
                        background: "var(--d32-raise)",
                        color: "var(--d32-text-2)",
                        fontSize: "11px",
                      },
                    },
                    e("span", { style: { fontFamily: D32_FONT_CODE } }, String(item.name ?? item.path) + (String(item.path).startsWith("wave:") ? "" : " " + String(item.from) + "-" + String(item.to))),
                    e(
                      "button",
                      {
                        type: "button",
                        title: "移除这段引用",
                        onClick: () => (typeof dropQuote === "function" ? dropQuote(index) : undefined),
                        style: { border: "0", background: "transparent", color: "var(--d32-text-3)", cursor: "pointer", padding: "0", fontSize: "12px" },
                      },
                      "×",
                    ),
                  ),
                ),
              ),
          e("textarea", {
            ref: inputRef,
            "data-d32-composer": "1",
            value: draft,
            onChange: (event) => setDraft(event.target.value),
            onKeyDown: onKeyDown,
            placeholder: "写点什么，Enter 发送",
            rows: 3,
            style: DOCK_FIELD,
          }),
          e(
            "div",
            { style: { display: "flex", alignItems: "center", gap: "8px" } },
            e("span", { style: { flex: "1 1 auto", fontSize: "11px", color: "var(--d32-text-3)" } }, busy === true ? "发送中…" : "Shift+Enter 换行"),
            e(
              "button",
              {
                type: "button",
                onClick: submit,
                "data-d32-send": "1",
                title: "sessionId=" + (sessionId === "" ? "(空)" : String(sessionId).slice(0, 8)),
                disabled: busy === true || sessionId === "",
                style: Object.assign({}, DOCK_BTN, { opacity: busy === true || sessionId === "" ? 0.5 : 1 }),
              },
              busy === true ? "发送中…" : "发送",
            ),
          ),
        ),
      );
    }

    /**
     * CodeMirror 6 的加载器（S249）。
     *
     * 产物是单个 IIFE（client/vendor/cm6/cm6.min.js），由插件的静态路由发出来；
     * 加载一次就挂在 window 上，之后所有编辑区共用一个实例。失败时抛错由调用方降级，
     * 不能让面板整块消失（S246 的教训）。
     */
    let cm6Pending = null;
    function loadCm6() {
      if (typeof window === "undefined" || typeof document === "undefined") return Promise.reject(new Error("没有浏览器环境，编辑器内核只在面板里可用"));
      if (window.__DSH_STM32_CM6__ !== undefined && window.__DSH_STM32_CM6__ !== null) return Promise.resolve(window.__DSH_STM32_CM6__);
      if (cm6Pending !== null) return cm6Pending;
      cm6Pending = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = apiUrl("static?path=cm6/cm6.min.js");
        script.async = true;
        script.onload = () => {
          const api = window.__DSH_STM32_CM6__;
          if (api === undefined || api === null) {
            cm6Pending = null;
            reject(new Error("编辑器内核加载完了但没有注册接口"));
            return;
          }
          resolve(api);
        };
        script.onerror = () => {
          cm6Pending = null;
          reject(new Error("编辑器内核没加载上（" + script.src + "）"));
        };
        document.head.appendChild(script);
      });
      return cm6Pending;
    }

    /**
     * uPlot 的加载器（S322）。
     *
     * 与 CodeMirror 同一套做法：单文件 IIFE，经 /static 发出来；加载失败就继续用内置
     * 的 canvas 绘制，面板不能因为换绘图库而整块挂掉。
     */
    let uplotPending = null;
    const UPLOT_CSS_ID = "d32-uplot-css";
    function loadUplot() {
      if (typeof window === "undefined" || typeof document === "undefined") return Promise.reject(new Error("没有浏览器环境"));
      if (typeof window.uPlot === "function" || (window.uPlot !== undefined && window.uPlot !== null && typeof window.uPlot === "object")) {
        return Promise.resolve(window.uPlot);
      }
      if (uplotPending !== null) return uplotPending;
      uplotPending = new Promise((resolve, reject) => {
        if (document.getElementById(UPLOT_CSS_ID) === null && typeof apiUrl === "function") {
          const link = document.createElement("link");
          link.id = UPLOT_CSS_ID;
          link.rel = "stylesheet";
          link.href = apiUrl("static?path=uplot/uPlot.min.css");
          document.head.appendChild(link);
        }
        const script = document.createElement("script");
        script.src = apiUrl("static?path=uplot/uPlot.iife.min.js");
        script.async = true;
        script.onload = () => {
          if (window.uPlot === undefined || window.uPlot === null) {
            uplotPending = null;
            reject(new Error("uPlot 加载完了但没有挂到 window 上"));
            return;
          }
          resolve(window.uPlot);
        };
        script.onerror = () => {
          uplotPending = null;
          reject(new Error("uPlot 没加载上（" + script.src + "）"));
        };
        document.head.appendChild(script);
      });
      return uplotPending;
    }

    /** 与面板其它地方同一套色值（知识库那一套，S231）。 */
    function cm6ThemeOf(api) {
      // 取 Dark+ / Light+ 的实际取值（S256），随 data-scheme 切换。
      const tagOk = (tag) => tag !== undefined && tag !== null;
      const rules = [
        { tag: api.tags.comment, color: "var(--d32-syn-comment)", fontStyle: "italic" },
        { tag: [api.tags.keyword, api.tags.controlKeyword, api.tags.operatorKeyword], color: "var(--d32-syn-keyword)" },
        { tag: [api.tags.typeName, api.tags.standard(api.tags.typeName)], color: "var(--d32-syn-type)" },
        { tag: [api.tags.string, api.tags.special(api.tags.string)], color: "var(--d32-syn-string)" },
        { tag: [api.tags.number, api.tags.bool, api.tags.null], color: "var(--d32-syn-number)" },
        { tag: [api.tags.meta, api.tags.processingInstruction], color: "var(--d32-syn-preproc)" },
        { tag: api.tags.function(api.tags.variableName), color: "var(--d32-syn-function)" },
        { tag: [api.tags.definition(api.tags.variableName), api.tags.propertyName], color: "var(--d32-syn-variable)" },
        /* @lezer/highlight 没有 enum / selfName 这两个标签；写错一个名字就会让标签表里
           混进 undefined，HighlightStyle 构建时读 tag.id 直接抛错（S257）。 */
        { tag: [api.tags.constant(api.tags.variableName), api.tags.macroName], color: "var(--d32-syn-constant)" },
      ].filter((rule) => (Array.isArray(rule.tag) === true ? rule.tag.every(tagOk) : tagOk(rule.tag)));
      const highlight = api.HighlightStyle.define(rules);
      const theme = api.EditorView.theme({
        "&": { height: "100%", backgroundColor: "var(--d32-bg)", color: "var(--d32-text)", fontSize: "12px" },
        ".cm-scroller": { fontFamily: D32_FONT_CODE, lineHeight: "19px", overflow: "auto" },
        ".cm-content": { padding: "8px 0 24px", caretColor: "var(--d32-accent)" },
        ".cm-gutters": { backgroundColor: "var(--d32-bg)", color: "var(--d32-text-3)", border: "0", borderRight: "1px solid var(--d32-line)" },
        ".cm-lineNumbers .cm-gutterElement": { padding: "0 12px 0 8px", minWidth: "52px" },
        ".cm-activeLine": { backgroundColor: "var(--d32-panel)" },
        ".cm-activeLineGutter": { backgroundColor: "var(--d32-panel)", color: "var(--d32-text-2)" },
        "&.cm-focused .cm-cursor": { borderLeftColor: "var(--d32-accent)" },
        "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "var(--d32-sel)" },
        ".cm-selectionMatch": { backgroundColor: "var(--d32-sel)" },
        ".cm-matchingBracket, .cm-nonmatchingBracket": { backgroundColor: "var(--d32-sel)", outline: "1px solid var(--d32-line-3)" },
        ".cm-searchMatch": { backgroundColor: "var(--d32-line-3)" },
        ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--d32-sel)" },
        ".cm-panels": { backgroundColor: "var(--d32-panel)", color: "var(--d32-text)", borderTop: "1px solid var(--d32-line)" },
        ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--d32-line)", borderTop: "0" },
        ".cm-textfield": { backgroundColor: "var(--d32-panel)", color: "var(--d32-text)", border: "1px solid var(--d32-line-2)", borderRadius: "6px", fontSize: "12px" },
        ".cm-button": { backgroundColor: "var(--d32-raise)", color: "var(--d32-text-2)", border: "1px solid var(--d32-line-2)", borderRadius: "6px", backgroundImage: "none" },
      });
      return [theme, api.syntaxHighlighting(highlight)];
    }

    /**
     * 中栏的编辑器（S249）：CodeMirror 6。
     *
     * 数据只朝一个方向走——文档改了通过 onChange 交给草稿；草稿变了（换文件、重新读取）
     * 才回头替换文档，而且用 lastSent 区分"是不是自己刚发出去的"。双向回灌正是
     * S240–S248 那几轮光标 bug 的根源。
     */
/* S369：编辑器侧语言服务交互（hover / 右键导航 / 引用列表）。
 * 作为纯函数注入 client.js，不依赖 React 渲染树。 */
function lspUriOf(filePath) {
  var norm = String(filePath).replace(/\\/g, "/");
  return "file:///" + encodeURI(norm).replace(/#/g, "%23").replace(/\?/g, "%3F");
}

function lspPlain(value) {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value.map(lspPlain).filter(Boolean).join("\n\n");
  if (value && typeof value === "object" && typeof value.value === "string") return value.value;
  return "";
}

function lspStripMarkup(markdown) {
  return String(markdown)
    .replace(/```[a-zA-Z0-9+#-]*\n?/g, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .trim();
}

function lspShowBox(host, x, y, build) {
  var old = host.querySelector(".d32-lsp-pop");
  if (old) old.remove();
  var box = document.createElement("div");
  box.className = "d32-lsp-pop";
  box.style.left = Math.max(8, x) + "px";
  box.style.top = Math.max(8, y) + "px";
  build(box);
  host.appendChild(box);
  var close = function (event) {
    if (!box.contains(event.target)) {
      box.remove();
      document.removeEventListener("mousedown", close, true);
    }
  };
  setTimeout(function () { document.addEventListener("mousedown", close, true); }, 0);
  return box;
}

function lspAsk(props, method, params) {
  if (!props || typeof props.ask !== "function") {
    return Promise.resolve({ ok: false, error: "语言服务未接上（没有 ask）" });
  }
  return props.ask(method, params).then(function (result) {
    var body = result && result.data !== undefined ? result.data : result;
    if (!body || body.ok !== true) return { ok: false, error: (body && body.error) || "LSP 调用失败" };
    return { ok: true, result: lspResultOf(body), raw: JSON.stringify(body === undefined ? null : body).slice(0, 300) };
  });
}

function lspLocations(result) {
  var list = Array.isArray(result) ? result : result ? [result] : [];
  var out = [];
  list.forEach(function (item) {
    if (!item || typeof item !== "object") return;
    var uri = item.uri || item.targetUri || "";
    var range = item.range || item.targetSelectionRange || item.targetRange;
    if (!uri || !range) return;
    var path = decodeURIComponent(uri.replace(/^file:\/\/\//, "").replace(/^\//, ""));
    out.push({ path: path.replace(/\//g, "\\"), line: Number(range.start && range.start.line ? range.start.line : 0) + 1 });
  });
  return out;
}

function lspOpen(at) {
  window.dispatchEvent(new CustomEvent("d32-open-location", { detail: { path: at.path, line: at.line } }));
}

function lspGoto(props, method, atPos) {
  var view = props.view;
  /* Ctrl+左键时鼠标位置才是「要跳的符号」：按下鼠标时选区还没移到这里，用选区头会问错位置（S387）。 */
  var pos = typeof atPos === "number" ? Math.max(0, Math.min(atPos, view.state.doc.length)) : view.state.selection.main.head;
  var line = view.state.doc.lineAt(pos);
  var text = line.text;
  var character = pos - line.from;
  /* 点到的可能正好是符号边界：先在原位问，空就退到单词起点再问一次（S388）。 */
  var wordStart = character;
  while (wordStart > 0 && /[A-Za-z0-9_]/u.test(text.charAt(wordStart - 1))) wordStart -= 1;
  var askAt = function (column) {
    return lspAsk(props, method, {
      textDocument: { uri: lspUriOf(props.current) },
      position: { line: line.number - 1, character: column },
    });
  };
  return askAt(character).then(function (out) {
    if (!out.ok) {
      if (props.note) props.note("LSP " + method + " 失败：" + String(out.error || "未知") + "（" + line.number + ":" + (character + 1) + "）");
      return;
    }
    var list = lspLocations(out.result);
    if (list.length > 0) return lspOpen(list[0]);
    if (wordStart === character) {
      if (props.note) props.note("未找到" + props.labelOf(method) + "（" + line.number + ":" + (character + 1) + "，结果为空）");
      return;
    }
    return askAt(wordStart).then(function (again) {
      if (!again.ok) {
        if (props.note) props.note("LSP " + method + " 失败：" + String(again.error || "未知"));
        return;
      }
      var found = lspLocations(again.result);
      if (found.length > 0) return lspOpen(found[0]);
      if (props.note) props.note("未找到" + props.labelOf(method) + "（" + line.number + ":" + (wordStart + 1) + "，结果为空）");
    });
  });
}

function lspReferencesTo(props, panel) {
  var view = props.view;
  var pos = view.state.selection.main.head;
  var line = view.state.doc.lineAt(pos);
  return lspAsk(props, "textDocument/references", {
    textDocument: { uri: lspUriOf(props.current) },
    position: { line: line.number - 1, character: pos - line.from },
    context: { includeDeclaration: true },
  }).then(function (out) {
    if (!out.ok) return props.note && props.note(out.error);
    var list = lspLocations(out.result);
    panel(list);
  });
}

function lspHoverAt(props, x, y) {
  var view = props.view;
  var rect0 = view.dom.getBoundingClientRect();
  var coords = view.posAtCoords({ x: x, y: y });
  if (coords === null || coords === undefined) coords = view.posAtCoords({ x: x - rect0.left, y: y - rect0.top });
  if (coords === null || coords === undefined) return Promise.resolve();
  var line = view.state.doc.lineAt(coords);
  return lspAsk(props, "textDocument/hover", {
    textDocument: { uri: lspUriOf(props.current) },
    position: { line: line.number - 1, character: coords - line.from },
  }).then(function (out) {
    var box = function (text) {
      lspShowBox(document.body, x + 12, y + 14, function (node) {
        node.textContent = "";
        var raw = String(text).slice(0, 4000);
        var inCode = false;
        var pre = null;
        raw.split(/\r?\n/u).forEach(function (line) {
          if (/^\s*(\x60\x60\x60|~~~)/u.test(line)) {
            if (inCode) { pre = null; } else { pre = document.createElement("pre"); pre.className = "d32-lsp-code"; node.appendChild(pre); }
            inCode = !inCode;
            return;
          }
          if (inCode && pre !== null) {
            pre.textContent += (pre.textContent === "" ? "" : "\n") + line;
            return;
          }
          var head = /^(#{1,6})\s+(.*)$/u.exec(line);
          var div = document.createElement("div");
          if (head !== null) {
            div.className = "d32-lsp-head";
            div.textContent = head[2];
          } else if (line.trim() === "") {
            div.style.height = "6px";
          } else {
            div.textContent = line;
          }
          node.appendChild(div);
        });
      });
    };
    if (!out.ok) return box("语言服务返回错误：" + String(out.error || "未知"));
    /* 空白处、或 clangd 认为这里没有符号：不弹框，也不显示「解包失败」（S386）。 */
    var hoverResult = out.result;
    if (hoverResult === null || hoverResult === undefined) return;
    var contents = hoverResult.contents !== undefined ? hoverResult.contents : null;
    if (contents === null || contents === undefined || contents === "") return;
    var text = lspStripMarkup(lspPlain(contents));
    if (text === "") return;
    box(text);
  });
}

function lspAbsUri(projectDir, relativePath) {
  var dir = String(projectDir).replace(/\\/g, "/").replace(/\/+$/u, "");
  var rel = String(relativePath).replace(/\\\\/g, "/").replace(/^\/+|\/+$/gu, "");
  return lspUriOf(dir + "/" + rel);
}

/** LSP 的 CompletionItemKind → CM6 的图标类型。 */
function completionTypeOf(kind) {
  if (kind === 3) return "function";
  if (kind === 2) return "method";
  if (kind === 5 || kind === 10) return "property";
  if (kind === 6 || kind === 9) return "variable";
  if (kind === 7 || kind === 22) return "class";
  if (kind === 14) return "keyword";
  if (kind === 8) return "namespace";
  return "text";
}

/** clangd 的 result 既可能是数组，也可能是 {items}；两种都认。 */
function completionOptions(response) {
  const result = response && response.data && response.data.result !== undefined ? response.data.result : response && response.result;
  const list = Array.isArray(result) ? result : result && Array.isArray(result.items) ? result.items : [];
  const options = [];
  for (const item of list) {
    if (item === null || typeof item !== "object" || typeof item.label !== "string") continue;
    const option = { label: item.label, type: completionTypeOf(item.kind) };
    if (typeof item.detail === "string" && item.detail !== "") option.detail = item.detail.slice(0, 60);
    const text = typeof item.documentation === "string" ? item.documentation : item.documentation && typeof item.documentation.value === "string" ? item.documentation.value : "";
    if (text !== "") option.info = text.slice(0, 400);
    if (item.textEdit && typeof item.textEdit.newText === "string" && item.textEdit.newText !== "") option.apply = item.textEdit.newText;
    else if (typeof item.insertText === "string" && item.insertText !== "") option.apply = item.insertText;
    options.push(option);
  }
  return options;
}

/* 同一个文件的两种写法：LSP 给绝对路径，面板里是工程相对路径。 */
function lspSamePath(a, b) {
  var x = String(a === undefined || a === null ? "" : a).replace(/\\/g, "/").toLowerCase();
  var y = String(b === undefined || b === null ? "" : b).replace(/\\/g, "/").toLowerCase();
  if (x === "" || y === "") return false;
  if (x === y) return true;
  return x.slice(-(y.length + 1)) === "/" + y || y.slice(-(x.length + 1)) === "/" + x;
}

function lspResultOf(response) {
  /* callApi 的包装层数随调用点变化（{ok,value} / {ok,data} / data.ok 再包一层），
     所以这里逐层找：谁身上有 result 就用它；谁本身就是 WorkspaceEdit 也认。 */
  var queue = [response];
  var seen = 0;
  while (queue.length > 0 && seen < 24) {
    var node = queue.shift();
    seen += 1;
    if (node === null || typeof node !== "object") continue;
    if (node.result !== undefined) return node.result;
    if (node.changes !== undefined || node.documentChanges !== undefined) return node;
    if (node.value !== undefined) queue.push(node.value);
    if (node.data !== undefined) queue.push(node.data);
  }
  return null;
}

/**
 * 重命名：把 WorkspaceEdit 折算成本文件的 from/to 编辑。
 * 只应用当前文件；其它文件的数量单独报出来，避免"以为全改了"。
 */
function lspRelativePath(projectDir, uri) {
  var text = String(uri || "");
  try { text = decodeURIComponent(text); } catch (error) { void error; }
  text = text.replace(/^file:\/\/\/?/u, "").replace(/\\/gu, "/");
  var root = String(projectDir || "").replace(/\\/gu, "/").replace(/\/+$/u, "");
  if (root !== "" && text.indexOf(root) === 0) return text.slice(root.length).replace(/^\/+/u, "");
  return text;
}

function lspWorkspaceFiles(result) {
  var changes = result && result.changes ? result.changes : null;
  var out = [];
  if (changes && typeof changes === "object") {
    Object.keys(changes).forEach(function (uri) {
      if (Array.isArray(changes[uri]) && changes[uri].length > 0) out.push({ uri: uri, edits: changes[uri] });
    });
  }
  var documents = result && Array.isArray(result.documentChanges) ? result.documentChanges : null;
  if (documents !== null) {
    documents.forEach(function (item) {
      var uri = item && item.textDocument ? item.textDocument.uri : null;
      if (typeof uri === "string" && Array.isArray(item.edits) && item.edits.length > 0) out.push({ uri: uri, edits: item.edits });
    });
  }
  return out;
}

function lspApplyOtherFiles(ctx) {
  var files = ctx.files;
  if (!Array.isArray(files) || files.length === 0) return;
  var box = document.createElement("div");
  box.className = "d32-lsp-confirm";
  box.style.cssText = "position:fixed;left:50%;top:30%;transform:translateX(-50%);z-index:60;width:420px;padding:12px 14px;border-radius:4px;border:1px solid var(--d32-hair);background:var(--vscode-editorWidget-background,#252526);box-shadow:0 6px 24px rgba(0,0,0,.4);font-size:12px;display:flex;flex-direction:column;gap:8px;";
  var text = document.createElement("div");
  text.className = "d32-lsp-confirm-text";
  text.style.cssText = "color:var(--vscode-foreground);line-height:1.5;word-break:break-all;";
  text.textContent = "重命名会同时修改 " + files.length + " 个文件：" + files.map(function (item) { return item.path; }).join("、");
  var buttonStyle = "align-self:flex-end;min-width:84px;height:24px;border-radius:3px;border:1px solid var(--d32-hair);font-size:12px;cursor:pointer;";
  var yes = document.createElement("button");
  yes.type = "button";
  yes.className = "d32-lsp-confirm-yes";
  yes.style.cssText = buttonStyle + "background:var(--vscode-button-background);color:var(--vscode-button-foreground);";
  yes.textContent = "应用并保存";
  var no = document.createElement("button");
  no.type = "button";
  no.className = "d32-lsp-confirm-no";
  no.style.cssText = buttonStyle + "background:transparent;color:var(--vscode-foreground);align-self:flex-start;";
  no.textContent = "取消";
  box.appendChild(text);
  box.appendChild(yes);
  box.appendChild(no);
  document.body.appendChild(box);
  var close = function () { if (box.parentNode) box.parentNode.removeChild(box); };
  no.addEventListener("click", close);
  yes.addEventListener("click", function () {
    close();
    var edit = { changes: {} };
    files.forEach(function (item) { edit.changes[item.uri] = item.edits; });
    callApi("POST", "lsp/apply-workspace-edit", { projectDir: ctx.projectDir, edit: edit })
      .then(function (response) {
        var payload = response && response.data ? response.data : response;
        var written = payload && payload.files ? payload.files : [];
        var skipped = payload && payload.skipped ? payload.skipped : [];
        ctx.note(skipped.length === 0
          ? "已保存 " + written.length + " 个文件（共 " + files.reduce(function (sum, item) { return sum + item.edits.length; }, 0) + " 处）"
          : "保存了 " + written.length + " 个文件，" + skipped.length + " 个被跳过：" + skipped.map(function (item) { return item.path + "（" + item.reason + "）"; }).join("；"));
      })
      .catch(function (error) { ctx.note("保存失败：" + String(error && error.message ? error.message : error)); });
  });
}

function lspRenameEdits(result, view, current) {
  var changes = result && result.changes;
  if (Array.isArray(result && result.documentChanges)) {
    changes = {};
    result.documentChanges.forEach(function (change) {
      if (change && change.textDocument && Array.isArray(change.edits)) changes[change.textDocument.uri] = change.edits;
    });
  }
  if (changes === null || typeof changes !== "object") return { edits: [], others: 0 };
  var mine = null;
  var others = 0;
  Object.keys(changes).forEach(function (uri) {
    var path = uri.replace(/^file:\/\//u, "").replace(/^\//u, "");
    var relative = path.replace(/^.*?\/(dsh-stm32|program)\//u, "");
    if (String(current).replace(/^\/+|\/+$/gu, "") === relative.replace(/^.*?\/program\//u, "") || path.indexOf(String(current)) >= 0 || String(current).indexOf(relative) >= 0) mine = changes[uri];
    else others += 1;
  });
  var edits = [];
  var doc = view.state.doc;
  (mine || []).forEach(function (edit) {
    if (edit === null || typeof edit !== "object" || !edit.range) return;
    var startLine = doc.line(Math.min(edit.range.start.line + 1, doc.lines));
    var endLine = doc.line(Math.min(edit.range.end.line + 1, doc.lines));
    var from = startLine.from + Math.min(edit.range.start.character, startLine.length);
    var to = endLine.from + Math.min(edit.range.end.character, endLine.length);
    edits.push({ from: from, to: to, insert: String(edit.newText ?? "") });
  });
  return { edits: edits, others: others };
}

/** 右键 → 重命名：在光标处放一个输入框，回车提交、Esc 取消。 */
function lspRenameAt(ctx) {
  var view = ctx.view;
  if (!view || typeof ctx.ask !== "function") return;
  var pos = view.state.selection.main.head;
  var line = view.state.doc.lineAt(pos);
  var uri = lspAbsUri(ctx.projectDir, ctx.current);
  var wrap = document.createElement("div");
  wrap.className = "d32-lsp-rename";
  var input = document.createElement("input");
  input.className = "d32-lsp-rename-input";
  input.value = "";
  input.placeholder = "新名字，回车提交";
  wrap.appendChild(input);
  document.body.appendChild(wrap);
  var rect = view.dom.getBoundingClientRect();
  wrap.style.left = Math.round(rect.left + 80) + "px";
  wrap.style.top = Math.round(rect.top + 40) + "px";
  input.focus();
  var close = function () { if (wrap.parentNode) wrap.parentNode.removeChild(wrap); };
  input.addEventListener("keydown", function (event) {
    if (event.key === "Escape") { event.preventDefault(); close(); return; }
    if (event.key !== "Enter") return;
    event.preventDefault();
    var next = input.value.trim();
    if (next === "") { close(); return; }
    close();
    ctx.ask("textDocument/rename", {
      textDocument: { uri: uri },
      position: { line: line.number - 1, character: pos - line.from },
      newName: next,
    }).then(function (response) {
      var result = lspResultOf(response);
      var applied = lspRenameEdits(result, view, ctx.current);
      if (applied.edits.length === 0) {
        ctx.note(applied.others > 0 ? "重命名跨 " + applied.others + " 个文件，当前文件没有编辑；请在别处改。" : "clangd 没有返回可应用的编辑（可能需要 compile_commands.json）。");
        return;
      }
      var changes = applied.edits.slice().sort(function (a, b) { return b.from - a.from; });
      if (changes.length > 0) view.dispatch({ changes: changes });
      var others = lspWorkspaceFiles(result).filter(function (item) { return item.uri !== uri; }).map(function (item) {
        return { uri: item.uri, edits: item.edits, path: lspRelativePath(ctx.projectDir, item.uri) };
      });
      ctx.note("已重命名 " + changes.length + " 处" + (others.length > 0 ? "，另有 " + others.length + " 个文件待保存" : ""));
      lspApplyOtherFiles({ projectDir: ctx.projectDir, files: others, note: ctx.note });
    }).catch(function (error) {
      ctx.note("重命名失败：" + String(error && error.message ? error.message : error));
    });
  });
}

function installLspUi(view, api, propsRef, note) {
  var disposed = false;
  var hoverTimer = 0;
  var host = document.createElement("div");
  host.className = "d32-lsp-layer";
  view.dom.appendChild(host);

  var props = function () { return propsRef.current || {}; };
  var withView = function () {
    /* 安装方可能把配置直接塞进来，也可能包成 { current: 配置 }；两种都认。 */
    var raw = props();
    var base = raw || {};
    if (typeof base.ask !== "function" && base.current !== null && typeof base.current === "object") base = base.current;
    var p = Object.assign({}, base, { view: view, note: note, labelOf: function (method) { return method.split("/")[1] || "符号"; } });
    return p;
  };

  var showHover = function (x, y) {
    lspHoverAt(withView(), x, y);
  };
  var hideBox = function () {
    var old = document.querySelector(".d32-lsp-pop");
    if (old) old.remove();
  };

  var hoverAnchor = null;
  var cancelHover = function () {
    clearTimeout(hoverTimer);
    hoverAnchor = null;
    hideBox();
  };
  var onMove = function (event) {
    /* 菜单开着、或正在拖选：不出悬停（否则会把右键菜单顶掉，S386）。 */
    if (document.querySelector(".d32-lsp-menu") !== null) return;
    if (event.buttons !== 0) return;
    /* 不再要求 Ctrl：停住 0.5 秒就出悬停。鼠标挪动超过 6px 视为换目标，重新计时。 */
    var cx = event.clientX;
    var cy = event.clientY;
    if (hoverAnchor !== null && Math.abs(cx - hoverAnchor.x) <= 6 && Math.abs(cy - hoverAnchor.y) <= 6) return;
    hoverAnchor = { x: cx, y: cy };
    clearTimeout(hoverTimer);
    hoverTimer = setTimeout(function () {
      /* 菜单已开着或鼠标按着：一律不弹（合成事件/拦截顺序不可靠，这里做最终判定）。 */
      if (document.querySelector(".d32-lsp-menu") !== null) return;
      /* 按住 Ctrl 时只等 100ms：快速瞥一眼就走，不用停住。 */
      showHover(cx, cy);
    }, event.ctrlKey === true ? 100 : 500);
  };
  var onLeave = function () {
    clearTimeout(hoverTimer);
    hoverAnchor = null;
    hideBox();
  };
  /* 右键、按下鼠标、开始滚轮：都说明用户在做别的事，悬停立即作废。 */
  /* 菜单/点击/滚动一律先收掉悬停框：挂 document 捕获，避免被 CM 的事件拦截顺序影响。 */
  document.addEventListener("contextmenu", cancelHover, true);
  document.addEventListener("mousedown", cancelHover, true);
  document.addEventListener("scroll", cancelHover, true);
  window.addEventListener("blur", cancelHover);
  /* Ctrl + 左键：转到定义（VS Code 的习惯）。 */
  var onCtrlClick = function (event) {
    if (event.button !== 0 || (event.ctrlKey !== true && event.metaKey !== true)) return;
    event.preventDefault();
    event.stopPropagation();
    var view = withView();
    var at = view.view.posAtCoords({ x: event.clientX, y: event.clientY });
    lspGoto(view, "textDocument/definition", at === null || at === undefined ? undefined : at);
  };
  view.dom.addEventListener("mousedown", onCtrlClick, true);

  var popup = function (clientX, clientY, text) {
    var p = withView();
    lspShowBox(document.body, clientX + 12, clientY + 14, function (box) {
      box.style.maxWidth = "520px";
      box.textContent = String(text).slice(0, 4000);
    });
    void p;
  };

  var menu = function (event) {
    event.preventDefault();
    var p = withView();
    var items = [
      ["转到定义", "F12", "textDocument/definition"],
      ["转到声明", "", "textDocument/declaration"],
      ["转到类型定义", "", "textDocument/typeDefinition"],
      ["转到实现", "Ctrl+F12", "textDocument/implementation"],
      ["转到引用", "Shift+F12", "textDocument/references"],
      ["查找所有引用", "Shift+Alt+F12", "references-all"],
      ["在源文件/头文件之间切换", "Alt+O", "switch"],
      ["重命名", "F2", "rename"],
      ["引用到对话", "", "quote"],
    ];
    lspShowBox(document.body, event.clientX + 4, event.clientY + 4, function (box) {
      box.className += " d32-lsp-menu";
      items.forEach(function (item) {
        var row = document.createElement("button");
        row.type = "button";
        row.className = "d32-lsp-menu-item";
        var label = document.createElement("span");
        label.textContent = item[0];
        row.appendChild(label);
        if (item[1] !== "") {
          var key = document.createElement("span");
          key.className = "d32-lsp-menu-key";
          key.textContent = item[1];
          row.appendChild(key);
        }
        row.addEventListener("click", function () {
          box.remove();
          if (item[2] === "references-all") {
            lspReferencesTo(p, function (list) { p.showRefs(list); });
          } else if (item[2] === "switch") {
            var target = /\.(c|h)$/i.test(p.current) ? p.current.replace(/\.(c|h)$/i, function (m) { return m.toLowerCase() === ".c" ? ".h" : ".c"; }) : "";
            if (target !== "") window.dispatchEvent(new CustomEvent("d32-open-location", { detail: { path: target, line: 1 } }));
          } else if (item[2] === "rename") {
            lspRenameAt(p);
          } else if (item[2] === "quote") {
            p.quote();
          } else {
            lspGoto(p, item[2]);
          }
        });
        box.appendChild(row);
      });
    });
  };

  var onKey = function (event) {
    if (event.key === "F2") {
      event.preventDefault();
      lspRenameAt(withView());
    } else if (event.key === "F12" && event.ctrlKey !== true && event.shiftKey !== true) {
      event.preventDefault();
      lspGoto(withView(), "textDocument/definition");
    } else if (event.key === "F12" && event.shiftKey === true) {
      event.preventDefault();
      lspReferencesTo(withView(), function (list) { withView().showRefs(list); });
    } else if (event.key === "F12" && event.ctrlKey === true) {
      event.preventDefault();
      lspGoto(withView(), "textDocument/implementation");
    }
  };

  view.dom.addEventListener("mousemove", onMove)
  view.dom.addEventListener("mouseleave", onLeave);
  view.dom.addEventListener("contextmenu", menu);
  view.dom.addEventListener("keydown", onKey);

  return function () {
    disposed = true;
    clearTimeout(hoverTimer);
    view.dom.removeEventListener("mousemove", onMove);
    view.dom.removeEventListener("contextmenu", menu);
    view.dom.removeEventListener("keydown", onKey);
    if (host.parentNode) host.parentNode.removeChild(host);
    void disposed;
  };
}

  /**
   * LSP 诊断 → CM6 波浪线（S369）。
   * 只在编辑器存活时按文件取一次；打字后 900 ms 再取。取不到就静默（诊断是锦上添花）。
   */
  function installLspDiagnostics(view, api, context) {
    if (typeof api.setDiagnostics !== "function") return;
    var timer = 0;
    var normalize = function (value) {
      return String(value).replace(/\\/gu, "/").toLowerCase();
    };
    var pathOf = function (uri) {
      var text = String(uri);
      try {
        return decodeURIComponent(text.replace(/^file:\/\//u, ""));
      } catch (error) {
        return text;
      }
    };
    var offsetOf = function (doc, position) {
      var lineNumber = Math.min(doc.lines, Math.max(1, ((position && position.line) || 0) + 1));
      var line = doc.line(lineNumber);
      var character = Math.min(line.length, Math.max(0, (position && position.character) || 0));
      return line.from + character;
    };
    var refresh = function () {
      var projectDir = context.projectDir() || window.__d32ProjectDir || "";
      var path = context.path();
      if (projectDir === "" || path === "" || view.destroyed === true) return;
      callApi("GET", "lsp/diagnostics?projectDir=" + encodeURIComponent(projectDir)).then(function (response) {
        if (view.destroyed === true) return;
        var body = response && Object.prototype.hasOwnProperty.call(response, "value") ? response.value : response;
        var list = [];
        if (body && body.data && Array.isArray(body.data.diagnostics)) list = body.data.diagnostics;
        else if (body && body.value && body.value.data && Array.isArray(body.value.data.diagnostics)) list = body.value.data.diagnostics;
        var target = normalize(path);
        var doc = view.state.doc;
        var items = [];
        for (var i = 0; i < list.length; i += 1) {
          var entry = list[i];
          if (!entry || typeof entry.uri !== "string" || !Array.isArray(entry.items)) continue;
          var uriPath = normalize(pathOf(entry.uri));
          var matched = uriPath === target || uriPath.slice(-(target.length + 1)) === "/" + target || target.slice(-(uriPath.length + 1)) === "/" + uriPath;
          if (matched !== true) continue;
          for (var j = 0; j < entry.items.length; j += 1) {
            var item = entry.items[j];
            if (!item || !item.range) continue;
            var from = offsetOf(doc, item.range.start);
            var to = Math.max(offsetOf(doc, item.range.end), from + 1);
            var severity = item.severity === 1 ? "error" : item.severity === 2 ? "warning" : item.severity === 3 ? "info" : "hint";
            items.push({ from: from, to: Math.min(to, doc.length), severity: severity, message: String(item.message || "") });
          }
        }
        try {
          view.dispatch(api.setDiagnostics(view.state, items));
        } catch (error) {
          void error;
        }
      });
    };
    var schedule = function () {
      window.clearTimeout(timer);
      timer = window.setTimeout(refresh, 900);
    };
    view.contentDOM.addEventListener("input", schedule);
    window.setTimeout(refresh, 400);
  }

    function Cm6Editor(props) {
      /* 缩进宽度只可能是设置页那两个档；读不到就按 2 走——传空串进去内核会直接抛
         Invalid indent unit（S251）。 */
      const tabSize = props.tabSize === 4 ? 4 : 2;
      const hostRef = React.useRef(null);
      const viewRef = React.useRef(null);
      const formatRef = React.useRef(null);
      const apiRef = React.useRef(null);
      const lastSentRef = React.useRef(props.text === undefined ? "" : props.text);
      /* 这份文档属于哪个文件（S279）：切页签后正文还没换过来的那一小段，改动不能算到新文件头上。 */
      const docPathRef = React.useRef(typeof props.current === "string" ? props.current : "");
      const suppressRef = React.useRef(false);
      const propsRef = React.useRef(props);
      propsRef.current = props;
      /* 切页签会重建视图；重建前有焦点就还给编辑器，否则快捷键按一下焦点就掉到 body（S274）。 */
      const wantFocusRef = React.useRef(false);
      const [failure, setFailure] = React.useState("");
      /* 语言服务的「没找到」是提示，不是内核故障：单独一条 2.6s 浮条（S385）。 */
      const [toast, setToast] = React.useState("");
      const toastTimerRef = React.useRef(0);
      const notify = (message) => {
        setToast(String(message));
        if (toastTimerRef.current !== 0) window.clearTimeout(toastTimerRef.current);
        toastTimerRef.current = window.setTimeout(() => setToast(""), 2600);
      };
      /* 框选后浮出的小按钮（S252）：选中的原文直接变成对话里的一条引用。 */
      const [quoteAt, setQuoteAt] = React.useState(null);
      /* S369：引用结果列表（右键「查找所有引用」）。 */
      const [lspRefs, setLspRefs] = React.useState(null);
      /* 跳到某文件的某一行：等正文换过来再定位，最多等 0.8s（S385）。 */
      React.useEffect(() => {
        if (typeof window === "undefined") return undefined;
        let timer = 0;
        const onReveal = (event) => {
          const detail = event.detail === undefined || event.detail === null ? {} : event.detail;
          const target = String(detail.path ?? "");
          const line = Number(detail.line ?? 0);
          if (target === "" || !Number.isFinite(line) || line < 1) return;
          let tries = 0;
          const attempt = () => {
            const view = viewRef.current;
            const here = docPathRef.current;
            if (view === null || view === undefined || !lspSamePath(here, target)) {
              tries += 1;
              if (tries < 14) timer = window.setTimeout(attempt, 60);
              return;
            }
            const n = Math.min(Math.max(1, Math.round(line)), view.state.doc.lines);
            const pos = view.state.doc.line(n).from;
            view.dispatch({ selection: { anchor: pos } });
            view.focus();
            const block = view.lineBlockAt(pos);
            view.scrollDOM.scrollTop = Math.max(0, block.top - view.scrollDOM.clientHeight / 2);
            window.__d32Reveals = (window.__d32Reveals || []).concat([{ path: here, line: n }]);
          };
          attempt();
        };
        window.addEventListener("d32-reveal-line", onReveal);
        return () => {
          window.removeEventListener("d32-reveal-line", onReveal);
          if (timer !== 0) window.clearTimeout(timer);
        };
      }, []);
      /* 引用块要带上下文（S280）：只看一行代码，主对话还得回来翻文件。 */
      const contextOf = (from, to, path) => {
        const view = viewRef.current;
        if (view === null || view === undefined) return "";
        const span = contextSpanOf(path);
        const doc = view.state.doc;
        const start = doc.line(Math.max(1, from - span));
        const end = doc.line(Math.min(doc.lines, to + span));
        return doc.sliceString(start.from, end.to);
      };

      React.useEffect(() => {
        let disposed = false;
        /* 快捷键每次都取最新的 props：快照会把 onSave 冻在挂载那一刻的空草稿上（S274）。 */
        const runProps = (name) => {
          const fn = propsRef.current[name];
          if (typeof fn !== "function") return false;
          fn();
          return true;
        };
        loadCm6()
          .then((api) => {
            if (disposed === true) return;
            const host = hostRef.current;
            if (host === null) return;
            apiRef.current = api;
            /* 建视图时就用当前正文：切页签后先按旧文档建、再等 effect 换，会闪一下上一个文件的内容（S249.1）。 */
            const initial = typeof propsRef.current.text === "string" ? propsRef.current.text : lastSentRef.current;
            lastSentRef.current = initial;
            const state = api.EditorState.create({
              doc: initial,
              extensions: [
                api.lineNumbers(),
                api.highlightActiveLine(),
                api.highlightActiveLineGutter(),
                api.history(),
                api.bracketMatching(),
                api.closeBrackets(),
                /* S376：clangd 补全；没装 clangd 时 source 直接返回 null，不弹空层。 */
                typeof api.autocompletion === "function"
                  ? api.autocompletion({
                      override: [
                        async (context) => {
                          const filePath = docPathRef.current;
                          const projectDir = propsRef.current.projectDir;
                          if (typeof filePath !== "string" || filePath === "") return null;
                          if (typeof projectDir !== "string" || projectDir === "") return null;
                          const word = context.matchBefore(/[A-Za-z_][A-Za-z0-9_]*(\.[A-Za-z_][A-Za-z0-9_]*)?/u);
                          if (word === null) return null;
                          if (word.from === word.to && context.explicit !== true) return null;
                          const line = context.state.doc.lineAt(word.from);
                          const response = await callApi("POST", "lsp/request", {
                            projectDir: projectDir,
                            method: "textDocument/completion",
                            params: {
                              textDocument: { uri: lspAbsUri(projectDir, filePath) },
                              position: { line: line.number - 1, character: word.from - line.from },
                            },
                            text: context.state.doc.toString(),
                          });
                          const options = completionOptions(response);
                          if (options.length === 0) return null;
                          return { from: word.from, options: options, validFor: /^[A-Za-z0-9_]*$/u };
                        },
                      ],
                    })
                  : [],
                typeof api.startCompletion === "function" && typeof api.keymap === "function"
                  ? api.keymap.of([{ key: "Ctrl-Space", run: api.startCompletion }])
                  : [],
                ...(typeof api.lintGutter === "function" ? [api.lintGutter()] : []),
                api.highlightSelectionMatches(),
              /* 缩进宽度来自设置页；没有这两个 facet，Tab 永远是两格（S250）。 */
              api.EditorState.tabSize.of(tabSize),
              api.indentUnit.of(" ".repeat(tabSize)),
                api.cpp(),
                cm6ThemeOf(api),
                api.keymap.of([
                  { key: "Mod-s", preventDefault: true, run: () => { runProps("onSave"); return true; } },
                  { key: "Mod-w", preventDefault: true, run: () => { runProps("onCloseTab"); return true; } },
                  { key: "Mod-Tab", preventDefault: true, run: () => { runProps("onNextTab"); return true; } },
                  { key: "Ctrl-PageDown", preventDefault: true, run: () => { runProps("onNextTab"); return true; } },
                  { key: "Ctrl-PageUp", preventDefault: true, run: () => { runProps("onPrevTab"); return true; } },
                  { key: "Mod-Shift-i", preventDefault: true, run: () => { if (typeof formatRef.current === "function") formatRef.current(); return true; } },
                  api.indentWithTab,
                  ...api.closeBracketsKeymap,
                  ...api.defaultKeymap,
                  ...api.searchKeymap,
                  ...api.historyKeymap,
                ]),
                api.EditorView.updateListener.of((update) => {
                  if (update.selectionSet === true) {
                    const selection = update.state.selection.main;
                    const area = hostRef.current;
                    if (selection.empty === true || area === null) {
                      setQuoteAt(null);
                    } else {
                      const box = area.getBoundingClientRect();
                      const spot = update.view.coordsAtPos(selection.from);
                      setQuoteAt({
                        text: update.state.sliceDoc(selection.from, selection.to),
                        from: update.state.doc.lineAt(selection.from).number,
                        to: update.state.doc.lineAt(selection.to).number,
                        fromOffset: selection.from,
                        toOffset: selection.to,
                        top: Math.max(0, spot.top - box.top - 30),
                        left: Math.max(0, spot.left - box.left),
                      });
                    }
                  }
                  const next = update.state.doc.toString();
                  if (update.docChanged === true && next !== lastSentRef.current) {
                    lastSentRef.current = next;
                    if (suppressRef.current === true) suppressRef.current = false;
                    else propsRef.current.onChange(next, docPathRef.current);
                  }
                  if (update.selectionSet === true || update.docChanged === true) {
                    const head = update.state.selection.main.head;
                    const line = update.state.doc.lineAt(head);
                    propsRef.current.onCursor(line.number, head - line.from + 1);
                  }
                }),
              ],
            });
            const view = new api.EditorView({ state, parent: host });
            viewRef.current = view;
            /* S369：hover / 右键导航装到视图上；它只操作 DOM，不参与 React 渲染。 */
            try {
              const lspProps = {
                get projectDir() { return propsRef.current.projectDir; },
                get current() { return propsRef.current.current; },
                get text() { return propsRef.current.text; },
                showRefs: (list) => setLspRefs(list),
                quote: () => {},
                note: notify,
                ask: (method, params) =>
                  callApi("POST", "lsp/request", {
                    projectDir: typeof propsRef.current.projectDir === "string" ? propsRef.current.projectDir : "",
                    method: method,
                    params: params,
                    text: typeof propsRef.current.text === "string" ? propsRef.current.text : "",
                  }).then((response) => (response && response.ok === true && response.data && response.data.ok === true ? response.data : response)),
              };
              installLspUi(view, api, { current: lspProps }, notify);
              /* Ctrl+Shift+I：clangd 全文档格式化（S369 补全之后的第二项）。 */
              const formatDocument = () => {
                const projectDir = propsRef.current.projectDir || window.__d32ProjectDir || "";
                const current = typeof propsRef.current.current === "string" ? propsRef.current.current : "";
                if (projectDir === "" || current === "" || view.destroyed === true) return;
                const documentUri = lspUriOf(projectDir.replace(/[\\/]+$/u, "") + "/" + current.replace(/^[.][\\/]+/u, ""));
                lspProps
                  .ask("textDocument/formatting", {
                    textDocument: { uri: documentUri },
                    options: { tabSize: 4, insertSpaces: true },
                  })
                  .then((out) => {
                    if (!out || out.ok !== true || !Array.isArray(out.result) || out.result.length === 0) return;
                    const doc = view.state.doc;
                    const offsetOf = (position) => {
                      const lineNumber = Math.min(doc.lines, Math.max(1, ((position && position.line) || 0) + 1));
                      const line = doc.line(lineNumber);
                      return line.from + Math.min(line.length, Math.max(0, (position && position.character) || 0));
                    };
                    const changes = out.result
                      .map((edit) => ({
                        from: offsetOf(edit.range && edit.range.start),
                        to: offsetOf(edit.range && edit.range.end),
                        insert: String(edit.newText === undefined ? "" : edit.newText),
                      }))
                      .sort((left, right) => right.from - left.from);
                    view.dispatch({ changes: changes });
                    runProps("onChange", view.state.doc.toString(), current);
                  });
              };
              formatRef.current = formatDocument;
              installLspDiagnostics(view, api, {
                projectDir: () => (typeof propsRef.current.projectDir === "string" ? propsRef.current.projectDir : ""),
                path: () => (typeof propsRef.current.current === "string" ? propsRef.current.current : ""),
              });
            } catch (error) {
              setFailure("语言服务未挂上：" + String(error && error.message ? error.message : error));
            }
            if (wantFocusRef.current === true) {
              wantFocusRef.current = false;
              view.focus();
            }
          })
          .catch((error) => {
            if (disposed === true) return;
            setFailure(error instanceof Error ? error.message : String(error));
          });
        return () => {
          disposed = true;
          const view = viewRef.current;
          viewRef.current = null;
          if (view !== null) {
            if (view.hasFocus === true) wantFocusRef.current = true;
            view.destroy();
          }
        };
      }, [props.current]);

      /* 外部换了正文（重新读取、换页签）才回灌；自己刚发出去的那份不再回灌。 */
      React.useEffect(() => {
        const view = viewRef.current;
        const api = apiRef.current;
        const text = props.text === undefined ? "" : props.text;
        if (view === null || api === null) return;
        if (text === lastSentRef.current) return;
        lastSentRef.current = text;
        /* 程序换正文不算用户编辑：打标记，让这一次 docChanged 不回写草稿（S279）。 */
        suppressRef.current = true;
        docPathRef.current = typeof propsRef.current.current === "string" ? propsRef.current.current : docPathRef.current;
        view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });
        suppressRef.current = false;
      }, [props.text]);

      return e(
        "div",
        { className: "d32-cm6", style: { flex: "1 1 auto", minHeight: 0, position: "relative" } },
        lspRefs === null || lspRefs.length === 0
          ? null
          : e(
              "div",
              { className: "d32-lsp-refs" },
              e(
                "div",
                { className: "d32-lsp-refs-head" },
                e("span", { style: { flex: "1 1 auto" } }, "引用 " + String(lspRefs.length) + " 处"),
                e("button", { type: "button", className: "d32-lsp-refs-close", onClick: () => setLspRefs(null) }, "×"),
              ),
              lspRefs.slice(0, 200).map((item, index) =>
                e(
                  "button",
                  {
                    key: String(index),
                    type: "button",
                    className: "d32-lsp-ref",
                    onClick: () => {
                      setLspRefs(null);
                      window.dispatchEvent(new CustomEvent("d32-open-location", { detail: { path: item.path, line: item.line } }));
                    },
                  },
                  item.path + ":" + String(item.line),
                ),
              ),
            ),
        failure === "" ? null : e("div", { style: { position: "absolute", inset: "0", padding: "12px", color: D32_ERR, fontSize: "12px", lineHeight: "1.7", background: "var(--d32-bg)", zIndex: 2 } }, "编辑器内核没起来：" + failure),
        toast === "" ? null : e("div", { className: "d32-cm-toast" }, toast),
        quoteAt === null
          ? null
          : e(
              "div",
              {
                key: "quote-row",
                style: {
                  position: "absolute",
                  top: String(quoteAt.top) + "px",
                  left: String(quoteAt.left) + "px",
                  zIndex: 3,
                  display: "flex",
                  gap: "4px",
                  boxShadow: "0 2px 8px rgba(0,0,0,0.35)",
                },
              },
              props.onAsk === undefined
                ? null
                : e(
                    "button",
                    {
                      key: "ask",
                      type: "button",
                      className: "d32-quote",
                      title: "就这段代码直接问一句（只回答，不改文件）",
                      onMouseDown: (event) => event.preventDefault(),
                      onClick: () => {
                        props.onAsk(quoteAt.text, props.current, quoteAt.fromOffset, quoteAt.toOffset, quoteAt.from, quoteAt.to);
                        setQuoteAt(null);
                      },
                      style: Object.assign({}, D32_BUTTON, { fontSize: "11px", padding: "2px 8px" }),
                    },
                    "问一下",
                  ),
              props.onQuote === undefined
                ? null
                : e(
                    "button",
                    {
                      key: "quote",
                      type: "button",
                      className: "d32-quote",
                      title: "把选中的代码引用到右侧对话",
                      onMouseDown: (event) => event.preventDefault(),
                      onClick: () => {
                        props.onQuote(quoteAt.text, props.current, quoteAt.from, quoteAt.to, contextOf(quoteAt.from, quoteAt.to, props.current));
                        setQuoteAt(null);
                      },
                      style: Object.assign({}, D32_BUTTON, { fontSize: "11px", padding: "2px 8px" }),
                    },
                    "引用到对话",
                  ),
            ),
        e("div", { ref: hostRef, style: { height: "100%", minHeight: 0 } }),
      );
    }

    /** 中栏：打开的文件就用 CodeMirror 6 显示（S229 → S249）。 */
    /* ---------------------- 主题与图标（S256） ---------------------- */

    /**
     * 从宿主取的底色算明暗（S256）。
     *
     * 我们没有宿主的主题枚举，但宿主给面板的底色会跟着主题变：读一次 computed background-color，
     * 按相对亮度判明暗；宿主切主题时 body 的属性/类名会变，用 MutationObserver 重算。
     */
    function readHostScheme() {
      try {
        const body = document.body;
        const raw = body === null ? "" : window.getComputedStyle(body).backgroundColor;
        const match = /rgba?\(([^)]+)\)/u.exec(String(raw));
        if (match === null) return "dark";
        const parts = match[1].split(",").map((piece) => Number.parseFloat(piece));
        const r = parts[0] ?? 0;
        const g = parts[1] ?? 0;
        const b = parts[2] ?? 0;
        const alpha = parts[3] === undefined ? 1 : parts[3];
        if (!(alpha > 0.2)) return "dark";
        // 相对亮度（ITU-R BT.601 的简化版）：> 0.6 视为浅色。
        return (r * 0.299 + g * 0.587 + b * 0.114) / 255 > 0.6 ? "light" : "dark";
      } catch {
        return "dark";
      }
    }

    function useHostScheme() {
      const [scheme, setScheme] = React.useState("dark");
      React.useEffect(() => {
        const node = document.body;
        if (node === null) return undefined;
        const refresh = () => setScheme(readHostScheme());
        refresh();
        const observer = new MutationObserver(refresh);
        observer.observe(node, { attributes: true, attributeFilter: ["class", "style", "data-theme", "data-color-scheme"] });
        const media = window.matchMedia === undefined ? null : window.matchMedia("(prefers-color-scheme: light)");
        if (media !== null && typeof media.addEventListener === "function") media.addEventListener("change", refresh);
        return () => {
          observer.disconnect();
          if (media !== null && typeof media.removeEventListener === "function") media.removeEventListener("change", refresh);
        };
      }, []);
      return scheme;
    }

    let codiconsLoaded = false;

    /** 图标字体：样式表走静态路由，@font-face 用运行时的绝对地址写字体的 url（S256）。 */
    function loadCodicons() {
      if (codiconsLoaded) return;
      if (typeof document === "undefined" || document === null) return;
      // 测试桩与极早的加载时机可能没有完整的 document：宁可没图标，也不能让整块视图抛错。
      if (typeof document.createElement !== "function" || document.head === null || document.head === undefined) return;
      codiconsLoaded = true;
      try {
        const style = document.createElement("style");
        style.setAttribute("data-dsh-stm32", "codicons");
        style.textContent =
          "@font-face { font-family: \"codicon\"; font-display: block; src: url(\"" + apiUrl("static?path=codicons/codicon.ttf") + "\") format(\"truetype\"); }";
        document.head.appendChild(style);
        const link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = apiUrl("static?path=codicons/codicon.css");
        link.setAttribute("data-dsh-stm32", "codicons");
        document.head.appendChild(link);
      } catch {
        // 样式注入失败就只剩文字，不影响功能。
      }
    }
    /** 图标元素；name 是 Codicons 的名字（不含 codicon- 前缀）。 */
    function icon(name, extra) {
      return e("i", Object.assign({
        key: "icon-" + name,
        className: "codicon codicon-" + name,
        "aria-hidden": "true",
        style: { fontSize: "16px", lineHeight: 1 },
      }, extra ?? {}));
    }
    function CodeView(props) {
      if (props.text !== null) {
        return e(Cm6Editor, {
          projectDir: props.projectDir,
          current: props.current,
          text: props.text,
          tabSize: readWbKeys().tabSize,
          onChange: props.onChange,
          onSave: props.onSave,
          onCloseTab: props.onCloseTab,
          onNextTab: props.onNextTab,
          onPrevTab: props.onPrevTab,
          onCursor: props.onCursor,
          // 少这一行，"引用到对话"按钮就永远不出现：内核里 props.onQuote 是 undefined（S252.3）。
          onQuote: props.onQuote,
          onAsk: props.onAsk,
        });
      }
      return e(
        "div",
        {
          className: "d32-code-empty",
          style: {
            flex: "1 1 auto",
            minHeight: 0,
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            gap: "8px",
            padding: "24px",
            textAlign: "center",
            background: "var(--d32-bg)",
          },
        },
        e(
          "div",
          { style: { fontSize: "15px", color: "var(--d32-text-2)" } },
          props.current === "" ? (props.loading === true ? "正在读取工程文件…" : "从左侧打开文件") : "读取 " + props.current + "…",
        ),
        props.current === ""
          ? e(
              "div",
              { style: { fontSize: "12px", lineHeight: "1.7", color: "var(--d32-text-3)", maxWidth: "360px" } },
              "左栏「工程文件」点文件名即可打开，可以同时开多个页签；直接在正文里改，Ctrl+S 保存。",
            )
          : null,
      );
    }


    /**
     * 选区只读直答（S279）。
     *
     * 只是"问一句"：一次请求一次回答，答案留在卡片里，不进主对话历史，也不改动任何文件。
     * 改代码仍然要引用到对话里交给主 Agent —— 这样它永远知道工程被改过什么。
     */
    /** 右栏活动条（S282）：会话 / 问一下，两个面板互斥显示。 */
    function RightActivity(props) {
      const items = [
        { key: "chat", icon: "comment-discussion", label: "会话" },
        { key: "assist", icon: "lightbulb", label: "问一下" },
      ];
      return e(
        "div",
        {
          className: "d32-activity d32-right-activity",
          role: "tablist",
          "aria-label": "右侧面板",
          style: { flex: "0 0 48px", flexShrink: 0, width: "48px", minWidth: "48px", maxWidth: "48px" },
        },
        items.map((item) =>
          e(
            "button",
            {
              key: item.key,
              type: "button",
              role: "tab",
              className: "d32-ract",
              "data-on": props.mode === item.key ? "1" : "0",
              "aria-selected": props.mode === item.key ? "true" : "false",
              title: item.key === "assist" && props.assistCount > 0 ? item.label + "（" + String(props.assistCount) + " 条记录）" : item.label,
              onClick: () => props.onPick(item.key),
            },
            e("span", { className: "codicon codicon-" + item.icon, "aria-hidden": "true" }),
            e("span", { className: "d32-ract-label" }, item.label),
            item.key === "assist" && props.assistCount > 0
              ? e("span", { className: "d32-ract-count" }, String(props.assistCount))
              : null,
          ),
        ),
      );
    }

    /** 选区直答面板（S279 → S282）：一条会话一组问答，可切换历史会话、可继续追问。 */
    function AssistPanel(props) {
      const thread = props.thread;
      const live = props.live;
      const busy = live.loading === true;
      const question = String(live.question ?? "");
      const selectRef = React.useRef(null);
      const listRef = React.useRef(null);
      const ask = () => {
        if (busy === true || question.trim() === "" || thread === null) return;
        const history = [];
        for (const turn of thread.turns) {
          history.push({ role: "user", text: turn.question });
          history.push({ role: "assistant", text: turn.answer });
        }
        props.onLive({ loading: true, error: "" });
        callApi("POST", "assist", {
          file: thread.file,
          from: thread.from,
          to: thread.to,
          instruction: question,
          history: history.slice(-6),
        })
          .then((result) => {
            if (result.ok !== true) {
              props.onLive({ loading: false, error: result.error });
              return;
            }
            const answer = result.value.answer;
            const now = Date.now();
            const next = props.threads.map((item) =>
              String(item.id) === String(thread.id)
                ? Object.assign({}, item, {
                    updatedAt: now,
                    turns: item.turns.concat([{ question: question, answer: answer.text, model: answer.model, elapsedMs: answer.elapsedMs }]),
                  })
                : item,
            );
            props.onThreads(next);
            props.onLive({ loading: false, question: "" });
          })
          .catch((error) => props.onLive({ loading: false, error: describeError(error) }));
      };
      React.useEffect(() => {
        const box = listRef.current;
        if (box !== null && box !== undefined) box.scrollTop = box.scrollHeight;
      }, [thread === null ? "" : thread.id, thread === null ? 0 : thread.turns.length, busy]);
      const options =
        thread === null
          ? []
          : props.threads.map((item) => {
              const head = item.turns.length === 0 ? "（还没问）" : String(item.turns[0].question).slice(0, 24);
              return e(
                "option",
                { key: item.id, value: String(item.id) },
                item.file.split("/").slice(-1)[0] + " · L" + String(item.fromLine === undefined ? item.from : item.fromLine) + "-" + String(item.toLine === undefined ? item.to : item.toLine) + " · " + head,
              );
            });
      return e(
        "div",
        {
          className: "d32-assist",
          style: { flex: "1 1 auto", minHeight: 0, display: "flex", flexDirection: "column", background: "var(--d32-panel)" },
        },
        e(
          "div",
          {
            style: {
              display: "flex",
              alignItems: "center",
              gap: "6px",
              flex: "0 0 auto",
              padding: "0 6px 0 10px",
              height: "34px",
              borderBottom: D32_HAIR,
              fontFamily: D32_FONT_CODE,
              fontSize: "11px",
              letterSpacing: "0.04em",
            },
          },
          e("span", { style: { flex: "0 0 auto", color: "var(--d32-text-2)" } }, "选区直答"),
          thread === null
            ? e("span", { style: { flex: "1 1 auto", color: "var(--d32-text-3)" } }, "在代码里选中一段，点「问一下」")
            : e(
                "select",
                {
                  className: "d32-assist-select",
                  value: String(thread.id),
                  title: "切换历史问答",
                  onChange: (event) => props.onPick(event.target.value),
                  style: {
                    flex: "1 1 auto",
                    minWidth: 0,
                    height: "22px",
                    background: "var(--d32-bg)",
                    color: "var(--d32-text)",
                    border: D32_HAIR,
                    fontFamily: "inherit",
                    fontSize: "11px",
                  },
                },
                options,
              ),
        ),
        e(
          "div",
          {
            ref: listRef,
            style: { flex: "1 1 auto", minHeight: 0, overflow: "auto", padding: "10px 12px", display: "flex", flexDirection: "column", gap: "10px" },
          },
          thread === null
            ? e("div", { style: { fontSize: "12px", color: "var(--d32-text-3)", lineHeight: "1.8" } }, "问过的记录会留在这里，关掉面板也不会丢。")
            : [
                e(
                  "div",
                  { key: "meta", style: { fontFamily: D32_FONT_CODE, fontSize: "11px", color: "var(--d32-text-3)" } },
                  String(thread.file) + "#L" + String(thread.fromLine === undefined ? thread.from : thread.fromLine) + "-L" + String(thread.toLine === undefined ? thread.to : thread.toLine) + (thread.sha === "" ? "" : "（sha " + String(thread.sha) + "）"),
                ),
                e(
                  "pre",
                  {
                    key: "sel",
                    style: {
                      margin: "0",
                      padding: "8px",
                      maxHeight: "96px",
                      overflow: "auto",
                      background: "var(--d32-bg)",
                      border: D32_HAIR,
                      fontFamily: D32_FONT_CODE,
                      fontSize: "11px",
                      lineHeight: "1.6",
                      whiteSpace: "pre-wrap",
                      color: "var(--d32-text-2)",
                    },
                  },
                  String(thread.text),
                ),
                ...thread.turns.map((turn, index) =>
                  e(
                    "div",
                    { key: "turn-" + String(index), style: { display: "flex", flexDirection: "column", gap: "6px" } },
                    e(
                      "div",
                      {
                        style: {
                          alignSelf: "flex-end",
                          maxWidth: "92%",
                          padding: "5px 8px",
                          background: "var(--d32-hover)",
                          border: D32_HAIR,
                          fontSize: "12px",
                          lineHeight: "1.7",
                          whiteSpace: "pre-wrap",
                          wordBreak: "break-word",
                        },
                      },
                      String(turn.question),
                    ),
                    e(
                      "div",
                      { style: { fontSize: "12.5px", lineHeight: "1.8", color: "var(--d32-text)", whiteSpace: "pre-wrap", wordBreak: "break-word" } },
                      String(turn.answer),
                    ),
                    e(
                      "div",
                      { style: { fontFamily: D32_FONT_CODE, fontSize: "10.5px", color: "var(--d32-text-3)" } },
                      [turn.model === "" ? "" : String(turn.model), turn.elapsedMs === undefined ? "" : String(turn.elapsedMs) + " ms"].filter((part) => part !== "").join(" · "),
                    ),
                  ),
                ),
              ],
          live.error === ""
            ? null
            : e("div", { style: { color: D32_ERR, fontSize: "12px", lineHeight: "1.7" } }, live.error),
          busy === true ? e("div", { style: { color: "var(--d32-text-3)", fontSize: "12px" } }, "正在问模型…") : null,
          e("div", { style: { fontSize: "11px", color: "var(--d32-text-3)", lineHeight: "1.7" } }, "只回答，不改文件。要改代码请用「引用到对话」交给主对话。"),
        ),
        e(
          "div",
          { style: { flex: "0 0 auto", borderTop: D32_HAIR, padding: "8px", display: "flex", flexDirection: "column", gap: "6px" } },
          e("textarea", {
            value: question,
            placeholder: thread === null ? "先在代码里选中一段再点「问一下」" : "追问一句，Ctrl+Enter 发送",
            rows: 2,
            disabled: thread === null,
            onChange: (event) => props.onLive({ question: event.target.value }),
            onKeyDown: (event) => {
              if (event.key === "Enter" && event.ctrlKey === true) {
                event.preventDefault();
                ask();
              }
            },
            style: {
              width: "100%",
              resize: "none",
              boxSizing: "border-box",
              padding: "6px 8px",
              background: "var(--d32-bg)",
              color: "var(--d32-text)",
              border: D32_HAIR,
              fontFamily: "inherit",
              fontSize: "12px",
              lineHeight: "1.6",
            },
          }),
          e(
            "div",
            { style: { display: "flex", alignItems: "center", gap: "8px" } },
            e(
              "span",
              { style: { flex: "1 1 auto", fontSize: "11px", color: "var(--d32-text-3)" } },
              thread === null
                ? "记录按工程存在本机"
                : "共 " + String(thread.turns.length) + " 轮" + (thread.turns.length > 0 && thread.turns[thread.turns.length - 1].elapsedMs !== undefined ? " · 上次 " + String(thread.turns[thread.turns.length - 1].elapsedMs) + " ms" : ""),
            ),
            e(
              "button",
              { type: "button", className: "d32-btn", disabled: busy === true || thread === null || question.trim() === "", onClick: ask, title: "问某个问题并保留记录" },
              busy === true ? "问中…" : "追问",
            ),
          ),
        ),
      );
    }

    /** 底部面板（S230）：串口 / RTT / 监视，一次显示一块，高度可拖。 */
    function BottomDock(props) {
      return e(
        "div",
        {
          className: "d32-dock",
          style: {
            display: "flex",
            flexDirection: "column",
            flex: props.open === true ? "0 0 " + (String(props.height).indexOf("var(") === 0 ? String(props.height) : String(props.height) + "px") : "0 0 30px",
            flexShrink: 0,
            minHeight: 0,
            borderTop: D32_HAIR,
            background: "var(--d32-bg)",
          },
        },
        e(
          "div",
          {
            style: {
              display: "flex",
              alignItems: "stretch",
              flex: "0 0 30px",
              borderBottom: props.open === true ? D32_HAIR : "none",
              minWidth: 0,
            },
          },
          props.tabs.map((tab) =>
            e(
              "button",
              {
                key: tab.key,
                type: "button",
                "data-tab": "1",
                "data-on": tab.key === props.active ? "1" : "0",
                onClick: () => props.onPick(tab.key),
                style: {
                  background: "none",
                  border: "none",
                  borderBottom: tab.key === props.active ? "2px solid " + D32_ACCENT : "2px solid transparent",
                  color: "var(--d32-text)",
                  cursor: "pointer",
                  fontFamily: D32_FONT_CODE,
                  fontSize: "11px",
                  letterSpacing: "0.06em",
                  padding: "0 14px",
                },
              },
              tab.label,
              tab.count === undefined ? null : e("span", { style: { opacity: 0.5, marginLeft: "6px" } }, String(tab.count)),
            ),
          ),
          e("span", { style: { flex: "1 1 auto" } }),
          e(
            "button",
            {
              type: "button",
              onClick: () => props.onToggle(),
              title: props.open === true ? "收起底部面板" : "展开底部面板",
              style: { background: "none", border: "none", color: "inherit", cursor: "pointer", opacity: 0.7, padding: "0 12px" },
            },
            props.open === true ? "▾" : "▴",
          ),
        ),
        props.open === true
          ? e("div", { style: { flex: "1 1 auto", minHeight: 0, overflow: "auto", padding: "8px 12px" } }, props.children)
          : null,
      );
    }

    /** 底部状态条（S230）：连接、工程、事件数、失败数；只读一行，不占版面。 */
    function StatusStrip(props) {
      const cell = (label, value, tone) =>
        e(
          "span",
          { style: { display: "inline-flex", alignItems: "center", gap: "6px", whiteSpace: "nowrap", flex: "0 0 auto" } },
          e("span", { style: Object.assign({}, D32_LABEL_MONO, { opacity: 0.55 }) }, label),
          e("span", { style: tone === undefined ? null : { color: tone } }, value),
        );
      return e(
        "div",
        {
          className: "d32-statusstrip",
          style: { flex: "0 0 22px", minHeight: "22px", paddingLeft: "10px", paddingRight: "10px", overflow: "hidden", flexWrap: "nowrap" },
        },
        cell("连接", props.connectionText, props.connectionText === "已连接" ? null : D32_WARN),
        e(
          "button",
          {
            type: "button",
            className: "d32-kernel",
            title:
              props.kernel === "ready"
                ? "编辑内核已就绪"
                : props.kernel === "loading"
                  ? "编辑内核正在加载"
                  : "编辑内核没起来：" + (props.kernelNote === "" ? "原因未知" : props.kernelNote) + "；点一下重试",
            onClick: () => {
              if (props.kernel !== "ready") props.onRetryKernel();
            },
            style: Object.assign({}, D32_BUTTON, {
              padding: "0 6px",
              fontSize: "11px",
              fontFamily: D32_FONT_CODE,
              height: "18px",
              lineHeight: "16px",
              border: props.kernel === "failed" ? "1px solid var(--d32-line-2)" : "none",
              background: "transparent",
              color: props.kernel === "failed" ? D32_ERR : props.kernel === "loading" ? D32_WARN : "var(--d32-text-3)",
            }),
          },
          props.kernel === "ready" ? "内核 就绪" : props.kernel === "loading" ? "内核 加载中" : "内核 未就绪 · 点击重试",
        ),
        cell("工程", props.projectName),
        cell("事件", String(props.eventCount)),
        props.cursorText === undefined || props.cursorText === "" ? null : cell("位置", props.cursorText),
        props.failCount > 0 ? cell("失败", String(props.failCount), D32_ERR) : cell("失败", "0"),
        props.buildText === "" ? null : cell("构建", props.buildText),
        e("span", { style: { flex: "1 1 auto" } }),
        props.versionText === "" ? null : e("span", { style: Object.assign({}, D32_LABEL_MONO, { opacity: 0.45 }) }, props.versionText),
      );
    }

    /** 与宿主一致的竖分隔线：1px，不靠阴影。 */
    const WORKBENCH_SPLIT = { flex: "0 0 300px", minWidth: 0, overflow: "auto", padding: "12px", borderRight: D32_HAIR };

    function DebugConsole(props) {
      // 面板自己的配色要跟宿主的明暗走（S256）。
      const scheme = useHostScheme();
      const sessionId = props !== null && typeof props === "object" && typeof props.sessionId === "string" ? props.sessionId : "";
      // 面板里所有请求都带上这条会话的 id（S91），服务端据此解析会话工作目录。
      useEffect(() => {
        setApiSessionId(sessionId);
      }, [sessionId]);
      // 样式表在首次渲染后注入：服务端渲染或测试环境里没有 document 时直接跳过。
      useEffect(() => {
        ensureDebugStyleTag();
      }, []);
      const { events, connection } = useDebugEvents(sessionId);
      const [status, setStatus] = useState(null);
      useEffect(() => {
        let closed = false;
        const load = async () => {
          const result = await callApi("GET", sessionId === "" ? "status" : "status?session=" + encodeURIComponent(sessionId));
          if (!closed && result.ok) setStatus(result.value.status);
        };
        load();
        const timer = setInterval(load, 60_000);
        return () => {
          closed = true;
          clearInterval(timer);
        };
      }, [sessionId]);
      const [selectedSeq, setSelectedSeq] = useState(null);
      const [picked, setPicked] = useState([]);
      const [pickNote, setPickNote] = useState("");
      const [pickerOpen, setPickerOpen] = useState(false);
      const [onlyFail, setOnlyFail] = useState(false);
      const [sortBy, setSortBy] = useState("time");
      /* 新失败主动提示（S70）：不用切标签也能知道刚才那次调用失败了。 */
      const [failToast, setFailToast] = useState(null);
      const failSeenRef = React.useRef(0);
      const [focusFailures, setFocusFailures] = useState(0);
      const replayState = useReplay();
      const replayRef = React.useRef(null);
      replayRef.current = replayState;
      useEffect(() => {
        if (sessionId === "" || autoLoadedRef.current === true) return;
        if (events.length > 0) return;
        const state = replayRef.current;
        if (state === null || state.replay !== null || state.busy === true) return;
        autoLoadedRef.current = true;
        (async () => {
          const listed = await callApi("GET", "evidence");
          if (!listed.ok) return;
          const files = listed.value.evidence?.files ?? [];
          if (files.length === 0) return;
          const mine = files.filter((item) => String(item.path).includes(sessionId));
          const pick = (mine.length > 0 ? mine : files)[0];
          if (pick === undefined) return;
          await state.load(pick.path);
        })();
      }, [sessionId, events.length]);
      const [filter, setFilter] = useState("");
      const [layout, setLayout] = useState(readDebugLayout);
      /* 工程选择（S82）：留空表示跟当前调试会话。 */
      const [projectOverride, setProjectOverride] = useState(() => {
        try {
          return window.localStorage.getItem(DEBUG_PROJECT_KEY(sessionId)) ?? "";
        } catch {
          return "";
        }
      });
      const projects = useProjects(projectOverride);
      const autoLoadedRef = React.useRef(false);
      useEffect(() => {
        const initial = readDebugEventSeq();
        if (initial !== null) setSelectedSeq(initial);
      }, []);
      useEffect(() => {
        const onKey = (event) => {
          if (event.key === "Escape" && filter !== "") {
            setFilter("");
          }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
      }, [filter]);
      useEffect(() => {
        const fails = events.filter((event) => event.status === "fail");
        if (fails.length === 0) return;
        const latest = fails[fails.length - 1];
        if (failSeenRef.current === 0) {
          // 首次加载把已有失败当成「已读」，只对之后新出现的提示。
          failSeenRef.current = latest.seq;
          return;
        }
        if (latest.seq <= failSeenRef.current) return;
        const fresh = fails.filter((event) => event.seq > failSeenRef.current).length;
        failSeenRef.current = latest.seq;
        setFailToast({ seq: latest.seq, kind: String(latest.kind), summary: String(latest.summary), count: fresh });
      }, [events]);
      const dragRef = React.useRef(null);
      const selected = (replayState.replay === null ? events : replayState.replay.events).find((event) => event.seq === selectedSeq) ?? null;

      const matchedBase = onlyFail === true ? events.filter((event) => event.status === "fail") : events;
      const matched = filter.trim() === ""
        ? matchedBase
        : matchedBase.filter((event) => (String(event.kind) + " " + String(event.summary)).toLowerCase().includes(filter.trim().toLowerCase()));
      const visible = replayState.replay === null ? matched : replayState.replay.events;
      const durations = toolDurations(visible);
      const ordered =
        sortBy === "duration"
          ? visible
              .slice()
              .sort((left, right) => {
                const leftMs = durations.get(left.payload !== null && typeof left.payload === "object" ? String(left.payload.callId ?? "") : "")?.ms ?? -1;
                const rightMs = durations.get(right.payload !== null && typeof right.payload === "object" ? String(right.payload.callId ?? "") : "")?.ms ?? -1;
                return rightMs - leftMs;
              })
          : visible;
      const pickedSet = new Set(picked);
      const pickedEvents = picked
        .map((seq) => visible.find((event) => event.seq === seq))
        .filter((event) => event !== undefined);

      const selectEvent = (event) => {
        setSelectedSeq(event.seq);
        writeDebugEventSeq(replayState.replay === null ? event.seq : null);
      };

      const togglePick = (event) => {
        setPickNote("");
        setPicked((previous) => (previous.includes(event.seq) ? previous.filter((seq) => seq !== event.seq) : previous.concat([event.seq])));
      };

      const copyPicked = () => {
        const text = eventRefBlock(pickedEvents);
        if (text === "") {
          setPickNote("先勾选几条事件。");
          return;
        }
        const clipboard = typeof navigator === "object" && navigator !== null ? navigator.clipboard : null;
        if (clipboard !== null && clipboard !== undefined && typeof clipboard.writeText === "function") {
          clipboard
            .writeText(text)
            .then(() => setPickNote("已复制 " + String(pickedEvents.length) + " 条引用"))
            .catch(() => setPickNote("复制失败：浏览器没有给剪贴板权限"));
          return;
        }
        setPickNote("复制失败：当前环境没有剪贴板接口");
      };

      const updateLayout = (patch) => {
        setLayout((previous) => {
          const next = Object.assign({}, previous, patch);
          writeDebugLayout(next);
          return next;
        });
      };

      const startDrag = (side) => (event) => {
        event.preventDefault();
        dragRef.current = { side, startX: event.clientX, left: layout.left, right: layout.right };
      };

      useEffect(() => {
        const onMove = (event) => {
          const drag = dragRef.current;
          if (drag === null) return;
          const delta = event.clientX - drag.startX;
          if (drag.side === "left") {
            updateLayout({ left: Math.max(180, Math.min(720, drag.left + delta)) });
          } else {
            updateLayout({ right: Math.max(180, Math.min(720, drag.right - delta)) });
          }
        };
        const onUp = () => {
          dragRef.current = null;
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        return () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
        };
      });

      /* 只有一页（S228）：没有页签状态，导航只剩这一项。 */
      const tab = "channels";
      const setTab = () => undefined;
      const failTotal = events.filter((item) => item.status === "fail").length;
      const collapsed = layout.collapsed ?? {};
      const panels = [];
      if (collapsed.channels !== true) {
        panels.push(
          e(ViewBoundary, { key: "boundary" }, e(Channels, {
            key: "channels",
            tab: tab,
            setTab: setTab,
            events: visible,
            sessionId: sessionId,
            projectDir: projectOverride,
            fallbackProjectDir: (projects.value?.entries ?? []).length > 0 ? projects.value.entries[0].dir : "",
            focusFailures: focusFailures,
            selected: selected,
            selectedSeq: selectedSeq,
            pickedSet: pickedSet,
            picked: picked,
            onPick: togglePick,
            onSelect: selectEvent,
            durations: durations,
            connection: connection,
            onShowFailures: () => {
              setOnlyFail(true);
              setFocusFailures((previous) => previous + 1);
            },
            projectOverride: projectOverride,
            projects: projects.value?.entries ?? [],
            onProjectChange: (next) => {
              setProjectOverride(next);
              try {
                window.localStorage.setItem(DEBUG_PROJECT_KEY(sessionId), next);
              } catch {
                /* 存不了就只用本次会话的选择 */
              }
            },
            onCollapse: () => updateLayout({ collapsed: Object.assign({}, collapsed, { channels: true }) }),
            flex: "1 1 auto",
          }))
        );
      }

      const navItem = (key, label, badge) =>
        e(
          "button",
          {
            key: key,
            type: "button",
            className: "d32-nav",
            "data-active": "1",
            style: Object.assign({}, debugStyles.navItem, debugStyles.navItemOn),
            onClick: () => undefined,
          },
          e("span", { className: "d32-nav-label", style: debugStyles.navLabel }, label),
          badge === undefined || badge === 0
            ? null
            : e("span", { key: "badge", style: debugStyles.navBadge }, String(badge)),
        );
      const drawerItems = [];

      return e(
        "div",
        { style: debugStyles.page, className: "d32-page", "data-scheme": scheme },
        // 图标字体只装一次：@font-face 用运行时地址，样式表走静态路由（S256）。
        loadCodicons(),
        e("main", { key: "main", className: "d32-main", style: debugStyles.main },
        failToast === null
          ? null
          : e(
              "div",
              {
                key: "fail-toast",
                style: {
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  padding: "4px 8px",
                  fontSize: "12px",
                            background: "color-mix(in srgb, var(--d32-warn) 14%, transparent)",
                  border: "1px solid color-mix(in srgb, var(--d32-warn) 45%, transparent)",
                },
              },
              e(
                "span",
                {
                  style: { flex: "1 1 auto", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
                  title: failToast.summary,
                },
                "新失败 " + (failToast.count > 1 ? "×" + String(failToast.count) + " " : "") + "#" + String(failToast.seq) + " " +
                  failToast.kind.replace(/^stm32_/u, "") + "：" + failToast.summary,
              ),
              e(
                "button",
                {
                  type: "button",
                  style: debugStyles.button,
                  onClick: () => {
                    setOnlyFail(true);
                    setFocusFailures((previous) => previous + 1);
                    setFailToast(null);
                  },
                },
                "看",
              ),
              e("button", { type: "button", style: debugStyles.button, title: "关掉提示", onClick: () => setFailToast(null) }, "×"),
            ),
        e("div", { key: "panels", className: "d32-panels", style: { display: "flex", flexDirection: "column", flex: "1 1 auto", width: "100%", minWidth: 0, minHeight: 0, overflow: "hidden" } }, panels),
        ),
      );
    }

    /* ------------------------------ 插件入口 ------------------------------ */

    /** 客户端插件只声明 slots（注册 settings.section 与 conversation.view 需要该声明）。 */
    // 宿主客户端服务（S229）：uiSession/uiConversation/sessions 由宿主提供，声明后才能从 ctx 取到。
    const inject = ["slots", "uiSession", "uiConversation", "sessions"];

    /** 宿主上下文（S229）：面板内的探针与后续会话读写都要用它，apply 时记下来。 */
    let HOST = null;

    function apply(ctx) {
      // ctx.effect 是宿主客户端插件 API：回调里返回的注销函数随插件 fiber 一起释放，
      // 面板卸载/热重载时不会在槽位账本里留下野条目。
      ctx.effect(
        () =>
          ctx.slots.inject("settings.section", () =>
            ctx.slots.register(
              {
                name: "settings.section",
                id: "stm32",
                order: 40,
                label: () => "DSH-STM32 设置",
              },
              Stm32Section,
            ),
          ),
        "dsh-stm32: settings section",
      );
      // 调试台：与「对话」「上下文」「编队」并列的主窗口标签，按会话渲染。
      ctx.effect(
        () =>
          ctx.slots.inject("conversation.view", () =>
            ctx.slots.register(
              {
                name: "conversation.view",
                id: "stm32-debug",
                order: 40,
                label: () => "调试台",
                inject: (sessionId) => ({ sessionId }),
              },
              DebugConsole,
            ),
          ),
        "dsh-stm32: debug console",
      );
    }

    exports.apply = apply;
    exports.inject = inject;
    return module.exports;
  },
});
