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
        { style: styles.root, className: "d32-page" },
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
  /* 探针选择：自绘下拉，避免 Windows 原生 select 的白色弹层与 DSH 深色界面不一致。 */
  ".d32-page .d32-probe-select { position: relative; flex: 1 1 auto; min-width: 0; }",
  ".d32-page .d32-probe-select-trigger { display: flex; align-items: center; gap: 4px; width: 100%; height: 24px; padding: 0 6px; border: 1px solid var(--d32-line-2); border-radius: var(--d32-r); background: var(--d32-raise); color: var(--d32-text); text-align: left; }",
  ".d32-page .d32-probe-select-trigger:hover:not(:disabled) { background: var(--d32-hover); border-color: var(--d32-line-2); }",
  ".d32-page .d32-probe-select-trigger[aria-expanded=\"true\"] { border-color: var(--d32-accent); background: var(--d32-bg); }",
  ".d32-page .d32-probe-select-value { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
  ".d32-page .d32-probe-select-caret { flex: 0 0 auto; font-size: 12px; color: var(--d32-text-2); }",
  ".d32-page .d32-probe-select-menu { position: fixed; z-index: 3000; max-height: 260px; overflow-y: auto; padding: 3px; background: var(--d32-panel); border: 1px solid var(--d32-line-2); border-radius: var(--d32-r); box-shadow: 0 4px 14px rgba(0,0,0,0.4); }",
  ".d32-page .d32-probe-select-option { display: flex; align-items: flex-start; gap: 2px; width: 100%; min-height: 24px; padding: 3px 6px; border: 0; border-radius: var(--d32-r); background: transparent; color: var(--d32-text); text-align: left; }",
  ".d32-page .d32-probe-select-option:hover:not(:disabled), .d32-page .d32-probe-select-option[data-active=\"1\"] { background: var(--d32-hover); }",
  ".d32-page .d32-probe-select-option[aria-selected=\"true\"] { background: var(--d32-sel); }",
  ".d32-page .d32-probe-select-option[aria-selected=\"true\"]:hover:not(:disabled) { background: var(--d32-sel); }",
  ".d32-page .d32-probe-select-check { display: inline-flex; align-items: center; justify-content: center; width: 14px; flex: 0 0 14px; padding-top: 3px; color: var(--d32-text); }",
  ".d32-page .d32-probe-select-check .codicon { font-size: 12px; }",
  ".d32-page .d32-probe-select-option-text { flex: 1 1 auto; min-width: 0; line-height: 1.4; overflow-wrap: anywhere; white-space: normal; }",
  /* 文件栏右键菜单与行内输入（S418）：像 VS Code 的资源管理器一样在条目旁操作。 */
  ".d32-tree-menu { position: fixed; z-index: 2000; min-width: 172px; padding: 4px 0; background: var(--d32-panel); border: 1px solid var(--d32-line-2); border-radius: var(--d32-r); box-shadow: 0 2px 10px rgba(0,0,0,0.35); }",
  ".d32-tree-menu button { display: block; width: 100%; border: 0; border-radius: 0; background: transparent; padding: 4px 16px; text-align: left; color: var(--d32-text); white-space: nowrap; }",
  ".d32-tree-menu button:hover:not(:disabled) { background: var(--d32-sel); }",
  ".d32-tree-menu .d32-tree-menu-error { padding: 4px 16px 2px; color: var(--d32-err); font-size: 11px; white-space: normal; max-width: 260px; }",
  ".d32-tree-sep { height: 1px; margin: 4px 0; background: var(--d32-line-2); }",
  ".d32-tree-input { flex: 1 1 auto; min-width: 80px; max-width: 200px; height: 20px; padding: 0 4px !important; font-size: 12px !important; background: var(--d32-bg) !important; border: 1px solid var(--d32-accent) !important; border-radius: 0 !important; outline: none; }",
  ".d32-tree-actions { display: inline-flex; align-items: center; gap: 2px; margin-left: auto; flex: 0 0 auto; visibility: hidden; }",
  ".d32-tree-folder:hover .d32-tree-actions, .d32-tree-folder:focus-within .d32-tree-actions { visibility: visible; }",
  ".d32-tree-actions button { display: inline-flex; align-items: center; justify-content: center; height: 18px; padding: 0 2px; border: 1px solid transparent; background: transparent; color: var(--d32-text-2); }",
  ".d32-tree-actions button:hover:not(:disabled) { background: var(--d32-sel); color: var(--d32-text); }",
  ".d32-pane-actions { display: inline-flex; align-items: center; gap: 2px; margin-left: auto; flex: 0 0 auto; }",
  ".d32-pane-actions button { display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0; border: 0; background: transparent; color: var(--d32-text-2); }",
  ".d32-pane-actions button:hover:not(:disabled) { background: var(--d32-hover); color: var(--d32-text); }",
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
  /* S400：断点/当前行（行号槽标记 + 断点列表行 + 变量/栈/监视行）。 */
  /* 标记类挂在行号槽元素上，不能直接改元素尺寸，否则整个行号会变成红块；用伪元素画点/箭头。 */
  ".d32-bp-dot::before { content: \"\"; position: absolute; left: 7px; top: 50%; width: 8px; height: 8px; margin-top: -4px; border-radius: 50%; background: #e51400; box-shadow: 0 0 0 1px rgba(0, 0, 0, .35); }",
  ".d32-bp-dot.d32-bp-off::before { background: transparent; border: 1px solid #e51400; box-shadow: none; }",
  ".d32-dbg-arrow::after { content: \"\"; position: absolute; left: 20px; top: 50%; margin-top: -4px; width: 0; height: 0; border-left: 7px solid var(--d32-warn); border-top: 4px solid transparent; border-bottom: 4px solid transparent; }",
  /* gutterLineClass 会作用到每个 gutter（行号 + lint），只在行号槽显示断点/箭头。 */
  ".cm-gutter:not(.cm-lineNumbers) .d32-bp-dot, .cm-gutter:not(.cm-lineNumbers) .d32-dbg-arrow { display: none; }",
  ".cm-line.d32-dbg-current { background: color-mix(in srgb, var(--d32-warn) 18%, transparent) !important; }",
  ".d32-bp-row { display: flex; align-items: center; gap: 5px; min-height: 20px; }",
  ".d32-bp-row.off { opacity: .55; }",
  ".d32-bp-row input[type=checkbox] { width: 12px; height: 12px; margin: 0; }",
  ".d32-bp-dot-inline { flex: 0 0 auto; width: 8px; height: 8px; border-radius: 50%; background: #e51400; }",
  ".d32-bp-dot-inline.off { background: transparent; border: 1px solid #e51400; }",
  ".d32-bp-loc { flex: 0 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--d32-mono); font-size: 11px; }",
  ".d32-bp-badge { flex: 0 0 auto; padding: 0 4px; border-radius: 2px; background: color-mix(in srgb, currentColor 12%, transparent); font-size: 10px; opacity: .9; }",
  ".d32-bp-hits { flex: 0 0 auto; margin-left: auto; font-size: 10px; opacity: .65; font-variant-numeric: tabular-nums; }",
  ".d32-bp-remove { flex: 0 0 auto; padding: 0 3px !important; border: 0 !important; background: transparent !important; font-size: 13px; line-height: 1; opacity: .55; }",
  ".d32-bp-remove:hover { opacity: 1; color: var(--d32-err); }",
  ".d32-frame-row { display: flex; align-items: center; gap: 4px; }",
  ".d32-frame-main { display: flex; align-items: baseline; gap: 6px; width: 100%; padding: 1px 4px !important; border: 0 !important; background: transparent !important; text-align: left; font-family: var(--d32-mono); font-size: 11px; }",
  ".d32-frame-row.top .d32-frame-main { background: color-mix(in srgb, var(--d32-warn) 14%, transparent) !important; }",
  ".d32-frame-level { flex: 0 0 auto; opacity: .55; }",
  ".d32-frame-fn { flex: 0 1 auto; color: var(--d32-syn-function); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
  ".d32-frame-loc { flex: 0 0 auto; margin-left: auto; opacity: .7; font-size: 10px; }",
  ".d32-vars-title { margin-top: 3px; font-size: 10px; letter-spacing: .04em; text-transform: uppercase; opacity: .5; }",
  ".d32-var-row { display: flex; align-items: baseline; gap: 2px; padding: 1px 0; font-family: var(--d32-mono); font-size: 11px; }",
  ".d32-var-toggle { flex: 0 0 10px; width: 10px; opacity: .6; font-size: 9px; }",
  ".d32-var-row.child { padding-left: 12px; opacity: .88; }",
  ".d32-var-children { display: flex; flex-direction: column; gap: 1px; }",
  ".d32-var-name { color: var(--d32-syn-variable); flex: 0 0 auto; }",
  ".d32-var-eq { opacity: .5; flex: 0 0 auto; }",
  ".d32-var-value { flex: 1 1 auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; opacity: .9; }",
  ".d32-watch-row { display: flex; align-items: baseline; gap: 6px; min-height: 18px; font-family: var(--d32-mono); font-size: 11px; }",
  ".d32-watch-expr { flex: 0 1 auto; color: var(--d32-syn-variable); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
  ".d32-watch-val { flex: 1 1 auto; text-align: right; opacity: .85; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
  ".d32-bp-add { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; margin-top: 4px; }",
  ".d32-bp-add input { min-width: 0; height: 20px; font-size: 11px; }",
  ".d32-bp-add .d32-bp-cond { flex: 1 1 90px; }",
  ".d32-bp-add .d32-watch-expr { flex: 1 1 90px; }",
  ".d32-bp-add .d32-bp-hit { flex: 0 0 46px; width: 46px; }",
  ".d32-bp-add select { height: 20px; font-size: 11px; }",
  ".d32-bp-edit-btn { flex: 0 0 auto; padding: 0 3px !important; border: 0 !important; background: transparent !important; font-size: 11px; line-height: 1; opacity: .5; }",
  ".d32-bp-edit-btn:hover { opacity: 1; color: var(--d32-accent); }",
  ".d32-bp-edit { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; padding: 3px 0 3px 18px; }",
  ".d32-bp-edit input { flex: 1 1 80px; min-width: 0; height: 20px; font-size: 11px; }",
  ".d32-debug-icon { display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 22px; padding: 0; border: 0; border-radius: 3px; background: transparent; color: var(--vscode-foreground); cursor: pointer; }",
  ".d32-debug-icon:hover { background: var(--vscode-toolbar-hoverBackground, var(--d32-hover)); }",
  ".d32-debug-icon .codicon { font-size: 16px; }",
  ".d32-debug-toolbar { position: absolute; top: 30px; left: 50%; right: auto; transform: translateX(-50%); z-index: 5; display: flex; align-items: center; gap: 2px; padding: 3px 5px; border-radius: 4px; background: color-mix(in srgb, var(--d32-bg) 88%, transparent); border: 1px solid var(--d32-hair); }",
  ".d32-dbg-status-line { padding: 4px 2px 5px; border-bottom: 1px solid color-mix(in srgb, currentColor 8%, transparent); font-family: var(--d32-ui-font); font-size: 11px; opacity: 0.72; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }",
  ".d32-dbg-session { display: flex; flex-direction: column; gap: 4px; padding: 5px 8px 6px; border-bottom: 1px solid color-mix(in srgb, currentColor 8%, transparent); }",
  ".d32-dbg-session-line { display: flex; align-items: center; gap: 6px; min-width: 0; }",
  ".d32-dbg-dot { flex: 0 0 auto; width: 7px; height: 7px; border-radius: 50%; background: #8a8a8a; }",
  ".d32-dbg-dot[data-on=\"1\"] { background: var(--d32-warn); box-shadow: 0 0 0 2px color-mix(in srgb, var(--d32-warn) 22%, transparent); }",
  ".d32-dbg-session-text { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--d32-ui-font); font-size: 11px; }",
  ".d32-dbg-session-sub { display: flex; align-items: center; gap: 6px; min-width: 0; }",
  ".d32-dbg-chip { flex: 0 0 auto; font-family: var(--d32-mono); font-size: 10px; opacity: 0.55; }",
  ".d32-dbg-count { margin-left: 4px; opacity: 0.5; font-variant-numeric: tabular-nums; }",
  ".d32-dbg-session .d32-wave-select { max-width: 190px; margin-left: auto; }",
  ".d32-vars { display: flex; flex-direction: column; gap: 1px; }",
  ".d32-vars-title { display: flex; align-items: baseline; gap: 4px; margin-top: 2px; padding: 2px 0; font-family: var(--d32-ui-font); font-size: 10px; letter-spacing: .04em; text-transform: uppercase; opacity: .55; }",
  ".d32-var-hint { margin-left: auto; font-size: 9.5px; opacity: .7; }",
  ".d32-svd-row { display: flex; align-items: center; gap: 4px; min-height: 20px; padding: 0 2px; border-radius: 2px; border: 0; background: transparent; color: var(--d32-fg); font-family: var(--d32-mono); font-size: 11px; text-align: left; width: 100%; }",
  ".d32-svd-row:hover { background: var(--d32-hover); }",
  ".d32-svd-row.reg { padding-left: 14px; }",
  ".d32-svd-row.field { padding-left: 30px; font-size: 10.5px; opacity: .82; }",
  ".d32-svd-addr { margin-left: auto; flex: 0 0 auto; font-size: 9.5px; opacity: .5; }",
  ".d32-svd-val { flex: 0 0 82px; margin-left: auto; text-align: right; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--d32-syn-number, #b5cea8); }",
  ".d32-svd-field-val { flex: 0 0 70px; margin-left: auto; text-align: right; opacity: .75; }",
  ".d32-bp-edit-btn, .d32-bp-remove { opacity: 0; }",
  ".d32-bp-row:hover .d32-bp-edit-btn, .d32-bp-row:hover .d32-bp-remove { opacity: .75; }",
  ".d32-dbg-menu { position: fixed; z-index: 30; min-width: 150px; padding: 3px; background: var(--d32-panel); border: 1px solid var(--d32-hair); box-shadow: 0 6px 20px rgba(0,0,0,.35); }",
  ".d32-dbg-menu-item { display: block; width: 100%; padding: 4px 8px; border: 0; background: transparent; color: var(--d32-fg); font-family: var(--d32-ui-font); font-size: 11px; text-align: left; cursor: pointer; }",
  ".d32-dbg-menu-item:hover { background: var(--d32-hover); }",
  ".d32-dbg-menu-note { padding: 4px 8px; font-size: 10.5px; opacity: .55; }",
  /* VS Code 侧栏：22px 行高、悬停/选中、扁平输入、标题栏动作只在悬停时出现。 */
  ".d32-sidebar { background: var(--vscode-sideBar-background, #252526); color: var(--vscode-sideBar-foreground, #cccccc); border-right-color: var(--vscode-panel-border, #2b2b2b); }",
  ".d32-side-scroll { background: var(--vscode-sideBar-background, #252526); }",
  ".d32-page .d32-sidebar { background: var(--vscode-sideBar-background, #252526); }",
  ".d32-sidebar-debug .d32-pane-head { display: none !important; }",
  ".d32-sidebar-body-debug { padding: 0 !important; background: var(--vscode-sideBar-background, #252526); }",
  ".d32-sidebar-body-debug .d32-side-scroll { flex: 1 1 auto; min-height: 0; }",
  ".d32-dbg-section { border-bottom: 1px solid var(--vscode-panel-border, #2b2b2b); }",
  ".d32-dbg-head { height: 22px; padding: 0 8px 0 2px; gap: 2px; min-width: 0; font-size: 12px; font-weight: 400; letter-spacing: 0; color: var(--vscode-sideBarSectionHeader-foreground, #cccccc); }",
  ".d32-dbg-head:hover { background: var(--vscode-list-hoverBackground, #2a2d2e); }",
  ".d32-dbg-head > span.codicon { display: none; }",
  ".d32-page .d32-dbg-chev { width: 18px; flex: 0 0 18px; height: 18px; padding: 0; border: 0; background: transparent; opacity: .9; color: inherit; }",
  ".d32-dbg-chev .codicon { font-size: 14px; }",
  ".d32-dbg-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 400; }",
  ".d32-dbg-actions { display: none; gap: 2px; }",
  ".d32-dbg-head:hover .d32-dbg-actions, .d32-dbg-head:focus-within .d32-dbg-actions { display: flex; }",
  ".d32-dbg-body { padding: 0 0 4px; gap: 0; }",
  ".d32-dbg-list { gap: 0; }",
  ".d32-dbg-body > pre { margin: 0; padding: 2px 8px 2px 20px; max-height: 120px; overflow: auto; opacity: .55; }",
  ".d32-dbg-mini { height: 18px; padding: 0 6px; border: 1px solid transparent; border-radius: 2px; background: transparent; color: inherit; font-family: var(--d32-ui-font); font-size: 11px; line-height: 16px; cursor: pointer; opacity: .78; }",
  ".d32-dbg-mini:hover { background: var(--vscode-toolbar-hoverBackground, rgba(90,93,94,.4)); opacity: 1; }",
  ".d32-dbg-mini:disabled { opacity: .35; cursor: default; }",
  ".d32-bp-row, .d32-frame-row, .d32-watch-row, .d32-svd-row, .d32-var-row { min-height: 22px; padding: 0 8px 0 20px; box-sizing: border-box; }",
  ".d32-bp-row:hover, .d32-frame-row:hover, .d32-watch-row:hover, .d32-svd-row:hover, .d32-var-row:hover { background: var(--vscode-list-hoverBackground, #2a2d2e); }",
  ".d32-bp-row input[type=checkbox] { width: 13px; height: 13px; accent-color: var(--vscode-checkbox-background, #007acc); }",
  ".d32-frame-main { padding: 0 2px !important; min-height: 22px; }",
  ".d32-frame-row.top .d32-frame-main { background: var(--vscode-list-activeSelectionBackground, #04395e) !important; color: var(--vscode-list-activeSelectionForeground, #fff); }",
  ".d32-vars-title { margin: 0; padding: 4px 8px 2px 20px; font-size: 11.5px; font-weight: 600; letter-spacing: 0; text-transform: none; opacity: .92; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }",
  ".d32-var-row { align-items: center; }",
  ".d32-var-toggle { color: inherit; opacity: .8; }",
  ".d32-var-row.child { padding-left: 32px; }",
  ".d32-svd-row.reg { padding-left: 32px; }",
  ".d32-svd-row.field { padding-left: 46px; }",
  ".d32-bp-add { margin: 2px 8px 6px 20px; gap: 3px; }",
  ".d32-bp-edit { padding: 3px 8px 3px 36px; }",
  ".d32-sidebar .d32-wave-input, .d32-sidebar .d32-wave-select { height: 22px; padding: 0 5px; background: var(--vscode-input-background, #3c3c3c); border-color: var(--vscode-input-border, #3c3c3c); border-radius: 2px; color: var(--vscode-input-foreground, #cccccc); }",
  ".d32-sidebar .d32-wave-input:focus, .d32-sidebar .d32-wave-select:focus { border-color: var(--vscode-focusBorder, #007fd4); }",
  ".d32-dbg-session { gap: 3px; padding: 4px 8px 5px; border-bottom: 1px solid var(--vscode-panel-border, #2b2b2b); }",
  ".d32-dbg-session-text { font-size: 12px; }",
  ".d32-dbg-chip { font-size: 10px; opacity: .65; }",
  ".d32-debug-toolbar { padding: 2px 4px; border-color: var(--vscode-panel-border, #454545); border-radius: 2px; background: var(--vscode-editorWidget-background, #252526); box-shadow: 0 2px 8px rgba(0,0,0,.36); }",
  ".d32-debug-icon { width: 26px; height: 24px; border-radius: 2px; }",
  ".d32-debug-icon:disabled { opacity: .35; }",
  ".d32-dbg-menu { background: var(--vscode-menu-background, #252526); border-color: var(--vscode-menu-border, #454545); border-radius: 3px; }",
  ".d32-dbg-menu-item { height: 24px; padding: 0 10px; }",
  ".d32-dbg-menu-item:hover { background: var(--vscode-menu-selectionBackground, #04395e); color: var(--vscode-menu-selectionForeground, #fff); }",
  ".d32-build-btn { height: 24px; border: 1px solid var(--vscode-button-border, #3c3c3c); border-radius: 2px; background: var(--vscode-button-secondaryBackground, #3a3d41); color: var(--vscode-button-secondaryForeground, #cccccc); font-family: var(--d32-ui-font); font-size: 11px; cursor: pointer; }",
  ".d32-build-btn:hover:not(:disabled) { background: var(--vscode-button-secondaryHoverBackground, #45494e); }",
  ".d32-build-btn:disabled { opacity: .4; cursor: default; }",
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
  ".d32-file:hover, .d32-group:hover, .d32-tree-folder:hover { background: var(--d32-hover); color: var(--d32-text); transition: background 80ms ease; }",
  ".d32-file[data-on=\"1\"] { background: var(--d32-sel); color: #ffffff; }",
  ".d32-file:focus-visible, .d32-tree-folder:focus-visible { outline: 1px solid var(--d32-accent); outline-offset: -1px; }",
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
  /* S394：参数提示（签名帮助）与 VS Code 一样贴在光标下方。 */
  ".d32-lsp-sig { max-width: 560px; }",
  ".d32-lsp-sig .d32-lsp-code { margin: 0 0 4px; }",
  /* 就地改名（F2）：VS Code 的样式是压在符号上的输入框 + 一行说明（S392）。 */
  ".d32-lsp-rename { position: fixed; z-index: 70; display: flex; flex-direction: column; gap: 4px; padding: 6px; background: var(--d32-raise, #252526); border: 1px solid var(--d32-line); border-radius: 3px; box-shadow: 0 4px 16px rgba(0,0,0,.45); }",
  ".d32-lsp-rename-input { min-width: 140px; padding: 3px 6px; background: var(--d32-bg, #1e1e1e); color: var(--d32-text); border: 1px solid var(--vscode-focusBorder, #007acc); border-radius: 2px; font-family: var(--d32-mono); font-size: 13px; outline: none; }",
  ".d32-lsp-rename-input.d32-lsp-rename-bad { border-color: #f48771; }",
  ".d32-lsp-rename-hint { font-size: 11px; color: var(--d32-muted, #9d9d9d); max-width: 280px; }",
  ".d32-lsp-rename-input.d32-lsp-rename-bad + .d32-lsp-rename-hint { color: #f48771; }",
  ".d32-lsp-ref { display: block; width: 100%; padding: 3px 8px; background: transparent; border: 0; border-radius: 2px; color: var(--d32-text); font-family: var(--d32-mono); font-size: 12px; text-align: left; cursor: pointer; }",
  ".d32-lsp-ref:hover { background: var(--d32-hover); }",
  ".d32-lsp-refs { position: absolute; right: 8px; top: 8px; bottom: 8px; width: 320px; z-index: 40; display: flex; flex-direction: column; background: var(--d32-panel); border: 1px solid var(--d32-line); border-radius: 3px; box-shadow: 0 6px 18px rgba(0,0,0,.45); overflow: hidden; }",
  ".d32-lsp-refs-head { display: flex; align-items: center; gap: 6px; padding: 4px 8px; font-size: 12px; border-bottom: 1px solid var(--d32-line); }",
  ".d32-lsp-refs-close { background: transparent; border: 0; color: var(--d32-text); cursor: pointer; }",
  /* S395：悬停框可滚动、同符号高亮、内联引用 Peek、代码动作灯泡。 */
  ".d32-lsp-pop:not(.d32-lsp-menu) { max-height: 340px; overflow: auto; }",
  ".d32-lsp-menu-item:focus-visible { outline: 1px solid var(--vscode-focusBorder, #007fd4); outline-offset: -1px; }",
  ".d32-lsp-occurrence { background: rgba(120, 170, 220, .26); border-bottom: 1px solid rgba(120, 170, 220, .5); }",
  ".d32-lsp-occurrence-write { background: rgba(220, 160, 120, .3); border-bottom-color: rgba(220, 160, 120, .55); }",
  /* S396：固定定位 + 高于会话栏的层级，叉号不再被盖住、也不会被编辑器 host 裁掉。 */
  ".d32-lsp-peek { position: fixed; z-index: 800; display: flex; flex-direction: column; width: 600px; max-height: 320px; border: 1px solid var(--d32-line); border-radius: 4px; background: var(--d32-panel, #252526); box-shadow: 0 10px 32px rgba(0,0,0,.55); font-size: 12px; overflow: hidden; }",
  ".d32-lsp-peek-head { display: flex; align-items: center; gap: 8px; padding: 5px 9px; border-bottom: 1px solid var(--d32-line); background: var(--d32-raise, #2d2d30); font-size: 12px; font-weight: 600; }",
  ".d32-lsp-peek-body { display: flex; flex: 1 1 auto; min-height: 0; }",
  ".d32-lsp-peek-list { width: 46%; overflow: auto; border-right: 1px solid var(--d32-line); padding: 2px 0; }",
  ".d32-lsp-peek-ref { display: block; width: 100%; padding: 3px 8px; background: transparent; border: 0; color: var(--d32-text); font-family: var(--d32-mono); font-size: 11px; text-align: left; cursor: pointer; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }",
  ".d32-lsp-peek-ref { border-left: 2px solid transparent; scrollbar-width: thin; }",
  ".d32-lsp-peek-ref[data-active='1'] { background: var(--vscode-menu-selectionBackground, var(--d32-hover)); border-left-color: var(--vscode-focusBorder, #007acc); }",
  ".d32-lsp-peek-code { flex: 1 1 auto; margin: 0; padding: 6px 8px; overflow: auto; overscroll-behavior: contain; color: var(--d32-text); font-family: var(--d32-mono); font-size: 11px; line-height: 1.5; white-space: pre; }",
  ".d32-lsp-peek-no { color: var(--d32-muted, #858585); }",
  /* S398：语义着色（clangd semanticTokens；颜色取 Dark+ 的常用值）。 */
  ".d32-sem-namespace, .d32-sem-class, .d32-sem-struct, .d32-sem-enum, .d32-sem-interface, .d32-sem-type, .d32-sem-typeParameter { color: #4ec9b0; }",
  ".d32-sem-function, .d32-sem-method { color: #dcdcaa; }",
  ".d32-sem-macro { color: #c586c0; }",
  ".d32-sem-variable, .d32-sem-property, .d32-sem-parameter { color: #9cdcfe; }",
  ".d32-sem-enumMember { color: #4fc1ff; }",
  ".d32-sem-keyword, .d32-sem-modifier { color: #569cd6; }",
  ".d32-sem-comment { color: #6a9955; font-style: italic; }",
  ".d32-sem-string { color: #ce9178; }",
  ".d32-sem-number { color: #b5cea8; }",
  ".d32-sem-operator { color: #d4d4d4; }",
  ".d32-sem-deprecated { text-decoration: line-through; opacity: .8; }",
  /* S398：悬停框的快捷入口。 */
  ".d32-lsp-hover-actions { display: flex; gap: 6px; margin-top: 6px; padding-top: 5px; border-top: 1px solid var(--d32-line); }",
  ".d32-lsp-hover-actions button { font: inherit; padding: 1px 8px; border: 1px solid var(--d32-line); border-radius: 3px; background: var(--d32-hover); color: var(--d32-text); cursor: pointer; }",
  ".d32-lsp-hover-actions button:hover { background: var(--vscode-menu-selectionBackground, var(--d32-hover)); border-color: var(--vscode-focusBorder, #007acc); }",
  /* S398：补全详情卡片固定尺寸并可滚动；列表也别无限长。 */
  ".cm-tooltip.cm-completionInfo { max-height: 200px; overflow: auto; width: 320px; }",
  ".cm-tooltip-autocomplete > ul { max-height: 240px; }",
  /* S399：补全浮层原来吃的是 CM6 的浅色 base theme，和整台深色工作台完全两张皮（用户截图）。 */
  "div.cm-tooltip.cm-tooltip-above, div.cm-tooltip.cm-tooltip-below { background: var(--d32-raise); color: var(--d32-text); border: 1px solid var(--d32-line-2); box-shadow: 0 2px 8px rgba(0, 0, 0, .35); }",
  /* S422：诊断浮层吃 CM6 浅色默认主题（白底灰字），与调试台深色外观不统一。 */
  "div.cm-tooltip > ul.cm-tooltip-lint { margin: 0; padding: 4px 0; list-style: none; background: var(--d32-panel); color: var(--d32-text); border: 1px solid var(--d32-line-2); border-radius: var(--d32-r); max-width: 760px; }",
  "ul.cm-tooltip-lint .cm-diagnostic { margin: 0; padding: 4px 10px 4px 8px; background: transparent; color: var(--d32-text); border-left-width: 3px; font-family: var(--d32-font); font-size: 12px; line-height: 1.5; white-space: normal; }",
  "ul.cm-tooltip-lint .cm-diagnostic-error { border-left-color: var(--d32-err); }",
  "ul.cm-tooltip-lint .cm-diagnostic-warning { border-left-color: var(--d32-warn); }",
  "ul.cm-tooltip-lint .cm-diagnostic-info, ul.cm-tooltip-lint .cm-diagnostic-hint { border-left-color: var(--d32-text-3); }",
  "ul.cm-tooltip-lint .cm-diagnosticText { color: var(--d32-text); }",
  "ul.cm-tooltip-lint .cm-diagnosticSource { color: var(--d32-text-3); }",
  "ul.cm-tooltip-lint .cm-diagnosticAction { padding: 2px 8px; background: var(--d32-raise); color: var(--d32-text); border: 1px solid var(--d32-line-2); border-radius: var(--d32-r); }",
  "div.cm-tooltip.cm-tooltip-autocomplete { border-radius: 3px; }",
  "div.cm-tooltip.cm-tooltip-autocomplete { max-width: 540px; }",
  "div.cm-tooltip.cm-tooltip-autocomplete > ul { background: var(--d32-raise); color: var(--d32-text); font-family: var(--d32-mono, Consolas, \"Courier New\", monospace); font-size: 13px; max-width: 540px; }",
  "div.cm-tooltip.cm-tooltip-autocomplete > ul > li { color: var(--d32-text); padding: 3px 8px 3px 4px; line-height: 1.4; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-height: 22px; box-sizing: border-box; }",
  "div.cm-tooltip.cm-tooltip-autocomplete > ul > li[aria-selected] { background: var(--d32-sel); color: var(--d32-text); }",
  ".cm-tooltip-autocomplete .cm-completionIcon { color: var(--d32-accent); opacity: .95; }",
  ".cm-tooltip-autocomplete .cm-completionLabel { color: inherit; }",
  ".cm-tooltip-autocomplete .cm-completionMatchedText { color: var(--d32-accent); text-decoration: none; }",
  ".cm-tooltip-autocomplete .cm-completionDetail { color: var(--d32-text-2); font-style: normal; margin-left: 8px; }",
  "div.cm-tooltip.cm-completionInfo { background: var(--d32-raise); color: var(--d32-text); border: 1px solid var(--d32-line-2); padding: 8px 10px; max-width: 360px; }",
  ".cm-completionInfo p { margin: 3px 0; }",
  ".cm-completionInfo pre, .cm-completionInfo code { background: var(--d32-panel); color: var(--d32-text); border-radius: 2px; }",
  ".cm-completionInfo h1, .cm-completionInfo h2, .cm-completionInfo h3, .cm-completionInfo h4 { color: var(--d32-text); margin: 6px 0 3px; }",
  ".cm-tooltip-autocomplete::-webkit-scrollbar, .cm-tooltip-autocomplete > ul::-webkit-scrollbar, .cm-tooltip.cm-completionInfo::-webkit-scrollbar { width: 10px; height: 10px; }",
  ".cm-tooltip-autocomplete::-webkit-scrollbar-thumb, .cm-tooltip-autocomplete > ul::-webkit-scrollbar-thumb, .cm-tooltip.cm-completionInfo::-webkit-scrollbar-thumb { background: var(--d32-line-2); border-radius: 5px; }",
  ".cm-tooltip-autocomplete::-webkit-scrollbar-track, .cm-tooltip-autocomplete > ul::-webkit-scrollbar-track, .cm-tooltip.cm-completionInfo::-webkit-scrollbar-track { background: transparent; }",
  /* S397：Peek 预览的语法着色（近似 VS Code Dark+ 的常用色）。 */
  ".d32-syn-kw { color: #569cd6; }",
  ".d32-syn-type { color: #4ec9b0; }",
  ".d32-syn-fn { color: #dcdcaa; }",
  ".d32-syn-str { color: #ce9178; }",
  ".d32-syn-num { color: #b5cea8; }",
  ".d32-syn-com { color: #6a9955; font-style: italic; }",
  ".d32-syn-pp { color: #c586c0; }",
  ".d32-lsp-bulb { position: fixed; z-index: 46; width: 18px; height: 18px; padding: 0; line-height: 16px; border-radius: 3px; border: 1px solid var(--d32-line); background: var(--d32-panel, #252526); color: #d7ba7d; cursor: pointer; font-size: 11px; }",
  ".d32-lsp-bulb:hover { background: var(--d32-hover); }",
  ".d32-lsp-ref { background: transparent; border: 0; border-bottom: 1px solid color-mix(in srgb, currentColor 8%, transparent); color: var(--d32-text); font-family: var(--d32-mono); font-size: 11px; text-align: left; padding: 3px 8px; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
  ".d32-lsp-ref:hover { background: var(--d32-hover); }",
  ".d32-cm6 .cm-editor { height: 100%; background: var(--d32-bg); color: var(--d32-text); font-family: var(--d32-mono); font-size: 12px; }",
  ".d32-cm6 .cm-editor.cm-focused { outline: none; }",
  ".d32-cm6 .cm-gutters, .d32-page .cm-gutters { background: var(--d32-bg); color: var(--d32-text-3); border-right: 1px solid var(--d32-line); }",
  ".d32-page .cm-lineNumbers .cm-gutterElement { position: relative; padding: 0 10px 0 12px; min-width: 52px; cursor: pointer; }",
  ".d32-page .cm-lineNumbers .cm-gutterElement:hover:not(.d32-bp-dot):not(.d32-dbg-arrow)::before { content: \"\"; position: absolute; left: 7px; top: 50%; width: 8px; height: 8px; margin-top: -4px; border-radius: 50%; background: rgba(229, 20, 0, .38); }",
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
  /* Monitor（非侵入变量监视）：左侧变量选择，右侧实时曲线与数值卡。 */
  ".d32-monitor { display: flex; flex-direction: column; height: 100%; min-height: 0; background: var(--d32-bg); }",
  ".d32-monitor-head { flex: 0 0 40px; display: flex; align-items: center; gap: 10px; padding: 0 14px; border-bottom: 1px solid var(--d32-line); white-space: nowrap; overflow-x: auto; }",
  ".d32-monitor-head-title { flex: 0 0 auto; white-space: nowrap; font-family: var(--d32-font); font-size: 12px; color: var(--d32-text-2); letter-spacing: 0.02em; }",
  ".d32-monitor-head-meta { flex: 1 1 80px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--d32-font-code); font-size: 11px; color: var(--d32-text-3); }",
  ".d32-monitor-body { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 14px; display: flex; flex-direction: column; gap: 14px; }",
  ".d32-monitor-status { display: flex; align-items: center; gap: 7px; font-family: var(--d32-font); font-size: 11px; color: var(--d32-text-2); }",
  ".d32-monitor-dot { width: 7px; height: 7px; border-radius: 50%; background: var(--d32-text-3); flex: 0 0 auto; }",
  ".d32-monitor-dot[data-on='1'] { background: #4ec9b0; }",
  ".d32-monitor-dot[data-paused='1'] { background: var(--d32-warn); }",
  ".d32-monitor-cards { display: grid; grid-template-columns: repeat(auto-fill, minmax(215px, 1fr)); gap: 10px; }",
  ".d32-monitor-card { min-width: 0; padding: 10px 12px; border: 1px solid var(--d32-line); border-radius: 8px; background: var(--d32-panel); }",
  ".d32-monitor-card-head { display: flex; align-items: center; gap: 6px; min-width: 0; font-family: var(--d32-font-code); font-size: 11.5px; color: var(--d32-text-2); }",
  ".d32-monitor-card-name { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
  ".d32-monitor-card-type { flex: 0 1 auto; max-width: 48%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--d32-text-3); font-size: 10.5px; }",
  ".d32-monitor-card-value { margin-top: 5px; font-family: var(--d32-font-code); font-size: 22px; line-height: 1.15; font-variant-numeric: tabular-nums; color: var(--d32-text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
  ".d32-monitor-card-sub { display: flex; align-items: center; gap: 8px; margin-top: 4px; font-family: var(--d32-font-code); font-size: 10.5px; color: var(--d32-text-3); font-variant-numeric: tabular-nums; }",
  ".d32-monitor-card-spark { margin-left: auto; flex: 0 0 auto; opacity: 0.9; }",
  ".d32-monitor-chart-wrap { padding: 10px 12px 8px; border: 1px solid var(--d32-line); border-radius: 8px; background: var(--d32-panel); }",
  ".d32-monitor-chart-head { display: flex; align-items: baseline; gap: 10px; margin-bottom: 6px; }",
  ".d32-monitor-chart-title { font-family: var(--d32-font); font-size: 12px; color: var(--d32-text-2); }",
  ".d32-monitor-chart-note { font-family: var(--d32-font); font-size: 11px; color: var(--d32-text-3); }",
  ".d32-monitor-chart { display: block; width: 100%; height: 290px; }",
  ".d32-monitor-empty { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 8px; min-height: 220px; padding: 24px; text-align: center; border: 1px dashed var(--d32-line-2); border-radius: 8px; color: var(--d32-text-3); font-size: 12px; line-height: 1.7; }",
  ".d32-monitor-foot { display: flex; flex-wrap: wrap; align-items: center; gap: 6px 12px; font-family: var(--d32-font-code); font-size: 10.5px; color: var(--d32-text-3); }",
  ".d32-monitor-error { padding: 7px 9px; border: 1px solid color-mix(in srgb, var(--d32-err) 45%, transparent); border-radius: 6px; color: var(--d32-err); font-size: 11.5px; line-height: 1.5; overflow-wrap: anywhere; }",
  ".d32-monitor-side { display: flex; flex-direction: column; gap: 10px; min-width: 0; font-family: var(--d32-font); }",
  ".d32-monitor-side-row { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }",
  ".d32-monitor-side-label { font-size: 11px; color: var(--d32-text-3); }",
  ".d32-monitor-side input[type='search'] { width: 100%; height: 26px; padding: 0 7px; box-sizing: border-box; color: var(--d32-text); background: var(--d32-bg); border: 1px solid var(--d32-line-2); border-radius: 5px; font-family: var(--d32-font); font-size: 11.5px; }",
  ".d32-monitor-var { display: flex; align-items: center; gap: 7px; min-width: 0; padding: 3px 5px; border-radius: 4px; cursor: pointer; }",
  ".d32-monitor-var:hover { background: var(--d32-hover); }",
  ".d32-monitor-var[data-disabled='1'] { opacity: 0.45; cursor: not-allowed; }",
  ".d32-monitor-var[data-disabled='1']:hover { background: transparent; }",
  ".d32-monitor-var input { flex: 0 0 auto; margin: 0; accent-color: var(--d32-accent); }",
  ".d32-monitor-var-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 1px; }",
  ".d32-monitor-var-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--d32-font-code); font-size: 11.5px; color: var(--d32-text); }",
  ".d32-monitor-var-meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--d32-font-code); font-size: 10px; color: var(--d32-text-3); }",
  ".d32-monitor-var-addr { flex: 0 0 auto; font-family: var(--d32-font-code); font-size: 10px; color: var(--d32-text-3); }",
  ".d32-monitor-list { display: flex; flex-direction: column; gap: 1px; }",
  ".d32-monitor-var-scroll { max-height: 280px; overflow-y: auto; overscroll-behavior: contain; padding: 2px 2px 2px 0; border-top: 1px solid var(--d32-line); border-bottom: 1px solid var(--d32-line); scrollbar-width: thin; scrollbar-color: var(--d32-line-2) transparent; }",
  ".d32-monitor-note { font-size: 11px; line-height: 1.6; color: var(--d32-text-3); }",
  /* Monitor FLOW：节点画布、端口连线、属性面板。 */
  ".d32-flow-body { flex: 1 1 auto; min-height: 0; display: flex; min-width: 0; position: relative; }",
  ".d32-monitor-head > .d32-btn { flex: 0 0 auto; white-space: nowrap; }",
  ".d32-monitor-head .d32-monitor-status { flex: 0 0 auto; white-space: nowrap; }",
  ".d32-flow-canvas { flex: 1 1 auto; min-width: 0; min-height: 0; overflow: hidden; position: relative; cursor: grab; background-color: var(--d32-bg); background-image: radial-gradient(circle, var(--d32-line) 1px, transparent 1px); background-size: 18px 18px; }",
  ".d32-flow-canvas[data-panning='1'] { cursor: grabbing; }",
  ".d32-flow-world { position: relative; min-width: 100%; min-height: 100%; }",
  ".d32-flow-node { position: absolute; box-sizing: border-box; display: flex; flex-direction: column; overflow: hidden; border: 1px solid var(--d32-line-2); border-radius: 6px; background: var(--d32-panel); box-shadow: 0 4px 14px rgba(0, 0, 0, 0.18); color: var(--d32-text); }",
  ".d32-flow-node { cursor: default; }",
  ".d32-flow-node[data-selected='1'] { border-color: var(--d32-accent); box-shadow: 0 0 0 1px var(--d32-accent), 0 4px 14px rgba(0, 0, 0, 0.22); }",
  ".d32-flow-node-head { display: flex; align-items: center; gap: 6px; height: 28px; padding: 0 6px 0 8px; box-sizing: border-box; border-bottom: 1px solid var(--d32-line); cursor: grab; background: var(--d32-raise); border-radius: 5px 5px 0 0; user-select: none; }",
  ".d32-flow-node-head:active { cursor: grabbing; }",
  ".d32-flow-node-title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--d32-font); font-size: 11.5px; color: var(--d32-text); }",
  ".d32-flow-node-close { flex: 0 0 auto; width: 18px; height: 18px; padding: 0; border: 0; background: transparent; color: var(--d32-text-3); cursor: pointer; font-size: 13px; line-height: 1; }",
  ".d32-flow-node-close:hover { color: var(--d32-err); background: transparent; }",
  ".d32-flow-node-body { flex: 1 1 auto; min-height: 0; padding: 4px 0 6px; overflow: auto; }",
  ".d32-flow-node-resize { position: absolute; z-index: 1; touch-action: none; }",
  ".d32-flow-node-resize:hover { background: color-mix(in srgb, var(--d32-accent) 45%, transparent); }",
  ".d32-flow-node-resize-e { top: 6px; right: 0; bottom: 6px; width: 6px; cursor: ew-resize; }",
  ".d32-flow-node-resize-s { left: 6px; right: 6px; bottom: 0; height: 6px; cursor: ns-resize; }",
  ".d32-flow-node-resize-se { right: 0; bottom: 0; width: 12px; height: 12px; cursor: nwse-resize; z-index: 2; border-bottom-right-radius: 5px; }",
  ".d32-flow-port-row { display: flex; align-items: center; height: 20px; position: relative; padding: 0 11px; box-sizing: border-box; font-family: var(--d32-font-code); font-size: 10px; color: var(--d32-text-3); }",
  ".d32-flow-port { position: absolute; top: 5px; width: 10px; height: 10px; box-sizing: border-box; padding: 0; border-radius: 50%; border: 1px solid var(--d32-panel); background: var(--d32-accent); cursor: crosshair; z-index: 2; }",
  ".d32-flow-port[data-flow-port='input'] { left: -5px; background: var(--d32-text-2); }",
  ".d32-flow-port[data-flow-port='output'] { right: -5px; background: var(--d32-accent); }",
  ".d32-flow-port[data-type='bool'] { background: #e0b84a; }",
  ".d32-flow-port[data-connected='1'] { box-shadow: 0 0 0 2px color-mix(in srgb, var(--d32-accent) 38%, transparent); }",
  ".d32-flow-port:hover { transform: scale(1.25); }",
  ".d32-flow-node-preview { padding: 4px 10px 2px; font-family: var(--d32-font-code); font-size: 10.5px; color: var(--d32-text-3); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }",
  ".d32-flow-node-value { padding: 5px 10px 2px; font-family: var(--d32-font-code); font-size: 22px; line-height: 1.15; color: var(--d32-text); font-variant-numeric: tabular-nums; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }",
  ".d32-flow-node-value.d32-flow-node-small { font-size: 14px; color: var(--d32-text-2); }",
  ".d32-flow-node-chart { padding: 2px 10px 0; }",
  ".d32-flow-node-error { padding: 2px 10px 0; font-family: var(--d32-font); font-size: 10px; line-height: 1.35; color: var(--d32-err); overflow-wrap: anywhere; }",
  ".d32-flow-edge { fill: none; stroke: var(--d32-accent); stroke-width: 1.5; pointer-events: none; }",
  ".d32-flow-edge[data-selected='1'] { stroke: #f5c542; stroke-width: 2.2; }",
  ".d32-flow-edge-hit { fill: none; stroke: transparent; stroke-width: 12; pointer-events: stroke; cursor: pointer; }",
  ".d32-flow-edge-pending { fill: none; stroke: var(--d32-warn); stroke-width: 1.2; stroke-dasharray: 4 4; pointer-events: none; }",
  ".d32-flow-inspector-column { position: absolute; right: 0; top: 0; bottom: 0; z-index: 4; width: 236px; min-width: 0; border-left: 1px solid var(--d32-line); background: var(--d32-panel); overflow: auto; box-shadow: -2px 0 8px rgba(0, 0, 0, 0.18); }",
  ".d32-flow-inspector { padding: 10px 12px; box-sizing: border-box; }",
  ".d32-flow-inspector-title { font-family: var(--d32-font); font-size: 12px; color: var(--d32-text-2); margin-bottom: 8px; }",
  ".d32-flow-field { display: flex; flex-direction: column; gap: 4px; margin-bottom: 9px; font-family: var(--d32-font); font-size: 11px; color: var(--d32-text-2); }",
  ".d32-flow-field input, .d32-flow-field select { width: 100%; height: 26px; box-sizing: border-box; padding: 0 6px; background: var(--d32-bg); border: 1px solid var(--d32-line-2); border-radius: 4px; color: var(--d32-text); font-family: var(--d32-font); font-size: 11.5px; }",
  ".d32-flow-empty { position: absolute; left: 50%; top: 42%; transform: translate(-50%, -50%); width: 290px; padding: 18px; box-sizing: border-box; border: 1px dashed var(--d32-line-2); border-radius: 8px; text-align: center; background: var(--d32-panel); color: var(--d32-text-3); font-family: var(--d32-font); font-size: 12px; line-height: 1.7; }",
  ".d32-flow-notice { position: absolute; right: 10px; top: 132px; max-width: 320px; padding: 6px 9px; border: 1px solid color-mix(in srgb, var(--d32-accent) 45%, transparent); border-radius: 5px; background: var(--d32-panel); color: var(--d32-text-2); font-family: var(--d32-font); font-size: 11px; line-height: 1.5; z-index: 5; }",
  ".d32-flow-pending-hint { position: absolute; left: 10px; top: 10px; padding: 4px 8px; border-radius: 4px; background: var(--d32-panel); border: 1px solid var(--d32-line-2); color: var(--d32-text-3); font-family: var(--d32-font); font-size: 10.5px; z-index: 5; }",
  ".d32-flow-side { display: flex; flex-direction: column; gap: 10px; min-width: 0; font-family: var(--d32-font); }",
  ".d32-flow-section-title { font-family: var(--d32-font); font-size: 11px; color: var(--d32-text-3); margin: 2px 0 0; }",
  ".d32-flow-palette { display: grid; grid-template-columns: 1fr 1fr; gap: 4px; }",
  ".d32-flow-palette button { display: flex; align-items: center; gap: 5px; height: 28px; padding: 0 6px; border: 1px solid var(--d32-line); border-radius: 4px; background: var(--d32-panel); color: var(--d32-text-2); font-family: var(--d32-font); font-size: 11px; text-align: left; cursor: pointer; }",
  ".d32-flow-palette button:hover { border-color: var(--d32-line-2); color: var(--d32-text); }",
  ".d32-flow-palette button .codicon { font-size: 13px; }",
  ".d32-flow-var { display: flex; align-items: center; gap: 6px; min-width: 0; padding: 3px 4px; border-radius: 4px; }",
  ".d32-flow-var:hover { background: var(--d32-hover); }",
  ".d32-flow-var-main { flex: 1 1 auto; min-width: 0; display: flex; flex-direction: column; gap: 1px; }",
  ".d32-flow-var-name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--d32-font-code); font-size: 11px; color: var(--d32-text); }",
  ".d32-flow-var-meta { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-family: var(--d32-font-code); font-size: 9.5px; color: var(--d32-text-3); }",
  ".d32-flow-var-add { flex: 0 0 auto; width: 22px; height: 22px; padding: 0; border: 1px solid var(--d32-line); border-radius: 4px; background: transparent; color: var(--d32-text-2); cursor: pointer; font-size: 14px; line-height: 1; }",
  ".d32-flow-var-add:hover:not(:disabled) { color: var(--d32-text); border-color: var(--d32-line-2); background: var(--d32-hover); }",
  ".d32-flow-var-add:disabled { opacity: 0.35; cursor: not-allowed; }",
  ".d32-flow-search { flex: 1 1 auto; width: 100%; height: 26px; padding: 0 7px; box-sizing: border-box; color: var(--d32-text); background: var(--d32-bg); border: 1px solid var(--d32-line-2); border-radius: 5px; font-family: var(--d32-font); font-size: 11.5px; }",
  ".d32-flow-hint { font-family: var(--d32-font); font-size: 11px; line-height: 1.6; color: var(--d32-text-3); }",
  ".d32-flow-node-badge { flex: 0 0 auto; padding: 1px 4px; border: 1px solid var(--d32-line-2); border-radius: 3px; font-family: var(--d32-font); font-size: 9px; line-height: 1.4; color: var(--d32-text-3); }",
  ".d32-flow-inspector-actions { display: flex; align-items: center; gap: 4px; flex-wrap: wrap; margin: 4px 0 8px; }",
  ".d32-flow-check-list { display: flex; flex-direction: column; gap: 1px; max-height: 260px; overflow: auto; border: 1px solid var(--d32-line); border-radius: 4px; padding: 3px; background: var(--d32-bg); }",
  ".d32-flow-check-row { display: flex; align-items: center; gap: 6px; min-width: 0; padding: 2px 3px; border-radius: 3px; cursor: pointer; }",
  ".d32-flow-check-row:hover { background: var(--d32-hover); }",
  ".d32-flow-check-row input { flex: 0 0 auto; width: 12px; height: 12px; margin: 0; }",
  ".d32-flow-status { flex: 0 0 26px; display: flex; align-items: center; gap: 10px; padding: 0 12px; border-top: 1px solid var(--d32-line); font-family: var(--d32-font-code); font-size: 10.5px; color: var(--d32-text-3); white-space: nowrap; overflow: hidden; }",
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

    /**
     * 轮询 GET 接口：立即取一次 + 定时刷新 + reload() 立刻再取。
     * projectDir 给定时请求带 ?projectDir=…，空/非字符串时不请求并把值清成 initialValue。
     */
    function usePolling(path, field, initialValue, intervalMs, projectDir) {
      const [value, setValue] = useState(initialValue);
      const [error, setError] = useState("");
      const [tick, setTick] = useState(0);
      useEffect(() => {
        let closed = false;
        if (projectDir !== undefined && (typeof projectDir !== "string" || projectDir === "")) {
          setValue(initialValue);
          setError("");
          return () => {
            closed = true;
          };
        }
        const load = async () => {
          const url = projectDir === undefined ? path : path + "?projectDir=" + encodeURIComponent(projectDir);
          const result = await callApi("GET", url);
          if (closed) return;
          if (result.ok) {
            setValue(result.value[field]);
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
      return { value, error, reload: () => setTick((count) => count + 1) };
    }

    /** 调试会话状态：面板里与「当前会话」相关的块共用一次轮询。 */
    function useDebugStatus(intervalMs) {
      const state = usePolling("debug", "debug", null, intervalMs);
      return { debug: state.value, error: state.error, reload: state.reload };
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
      const state = usePolling("pinout", "pinout", null, intervalMs, projectDir);
      return { pinout: state.value, error: state.error, reload: state.reload };
    }

    /** 会话头：状态、芯片与后端都收在这里，VS Code 的调试栏顶部只有这一块。 */
    function DebugSessionHeader(props) {
      const status = String(props.status ?? "未连接调试会话");
      const active = props.active === true;
      const backends = props.backends ?? { list: [], preferred: "auto", note: "" };
      const list = Array.isArray(backends.list) ? backends.list.filter((item) => item.id !== "esp") : [];
      return e(
        "div",
        { className: "d32-dbg-session" },
        e(
          "div",
          { className: "d32-dbg-session-line" },
          e("span", { className: "d32-dbg-dot", "data-on": active ? "1" : "0", title: active ? "调试会话进行中" : "没有调试会话" }),
          e("span", { className: "d32-dbg-session-text", title: status }, status),
        ),
        e(
          "div",
          { className: "d32-dbg-session-sub" },
          e("span", { className: "d32-dbg-chip", title: "当前 .ioc 的芯片" }, String(props.chip ?? "STM32")),
          e(
            "select",
            {
              className: "d32-wave-select",
              value: backends.preferred,
              title: backends.note === "" ? "调试后端；下次开会话时生效" : backends.note,
              onChange: (event) => { if (typeof props.onBackend === "function") props.onBackend(String(event.target.value)); },
            },
            [
              e("option", { key: "auto", value: "auto" }, "自动"),
              e("option", { key: "probe-rs", value: "probe-rs" }, "probe-rs"),
              e("option", { key: "openocd", value: "openocd" }, "OpenOCD"),
            ],
          ),
        ),
      );
    }

    function DebugToolbar(props) {
      const [connected, setConnected] = useState(false);
      const [running, setRunning] = useState(() => typeof window !== "undefined" && window.__d32DebugRunning === true);
      const connectedRef = React.useRef(false);
      const runningRef = React.useRef(typeof window !== "undefined" && window.__d32DebugRunning === true);
      React.useEffect(() => {
        if (typeof window === "undefined") return undefined;
        const onSession = (event) => {
          const active = event.detail?.active === true;
          connectedRef.current = active;
          setConnected(active);
          if (active !== true) {
            runningRef.current = false;
            setRunning(false);
          }
        };
        const onRunning = (event) => {
          const next = event.detail?.running === true;
          runningRef.current = next;
          setRunning(next);
        };
        const onKey = (event) => {
          if (props.visible !== true) return;
          const target = event.target;
          const tag = target && target.tagName ? String(target.tagName).toLowerCase() : "";
          if (tag === "input" || tag === "textarea" || (target && target.isContentEditable === true)) return;
          const key = String(event.key || "").toLowerCase();
          /* VS Code：Shift+F11 步出、Shift+F5 停止、Ctrl+Shift+F5 复位、F5 继续、F6 暂停、F10 步过、F11 步入（S392）。 */
          const pick = event.shiftKey && key === "f11" ? ["stepOut", "步出"] : event.shiftKey && key === "f5" ? ["stop", "停止"] : event.ctrlKey && event.shiftKey && key === "f5" ? ["reset", "复位"] : key === "f5" ? (connectedRef.current ? (runningRef.current ? ["pause", "暂停"] : ["continue", "继续"]) : ["start", "开始调试"]) : key === "f6" ? ["pause", "暂停"] : key === "f10" ? ["stepOver", "步过"] : key === "f11" ? ["stepIn", "步入"] : null;
          if (pick === null) return;
          event.preventDefault();
          fire(pick[0], pick[1]);
        };
        window.addEventListener("d32-debug-session", onSession);
        window.addEventListener("d32-debug-running", onRunning);
        window.addEventListener("keydown", onKey);
        return () => {
          window.removeEventListener("d32-debug-session", onSession);
          window.removeEventListener("d32-debug-running", onRunning);
          window.removeEventListener("keydown", onKey);
        };
      }, []);
      if (props.visible !== true) return null;
      const fire = (cmd, label) => {
        if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("d32-debug-event", { detail: { cmd: cmd, label: label } }));
      };
      const btn = (label, cmd, icon, hint, disabled) =>
        e(
          "button",
          {
            key: cmd,
            type: "button",
            className: "d32-debug-icon",
            onClick: () => fire(cmd, label),
            title: hint + "（" + label + "）",
            "aria-label": label,
            disabled: disabled === true,
          },
          e("span", { className: "codicon codicon-" + icon }),
        );
      return e(
        "div",
        { className: "d32-debug-toolbar" },
        connected !== true
          ? btn("开始调试", "start", "debug-start", "会话未连接时先开会话", false)
          : (running === true
            ? btn("暂停", "pause", "debug-pause", "F6", false)
            : btn("继续", "continue", "debug-continue", "F5", false)),
        btn("步过", "stepOver", "debug-step-over", "F10", connected !== true),
        btn("步入", "stepIn", "debug-step-into", "F11", connected !== true),
        btn("步出", "stepOut", "debug-step-out", "Shift+F11", connected !== true),
        btn("复位", "reset", "debug-restart", "Ctrl+Shift+F5", connected !== true),
        btn("停止", "stop", "debug-stop", "Shift+F5"),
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
      const [open, setOpen] = useState(() => {
        const stored = read()[props.id];
        return stored === undefined ? props.defaultOpen !== false : stored !== false;
      });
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
          typeof props.icon === "string" && props.icon !== "" ? e("span", { className: "codicon codicon-" + props.icon, style: { fontSize: "12px", opacity: 0.65 } }) : null,
          e("span", { className: "d32-dbg-title", title: props.hint === undefined ? props.title : String(props.hint) }, props.title),
          e("span", { className: "d32-dbg-actions" }, props.actions ?? null),
        ),
        open ? e("div", { className: "d32-dbg-body" }, props.children) : null,
      );
    }

    function DebugPage(props) {
      const projectDir = typeof props.projectDir === "string" ? props.projectDir : "";
      const [status, setStatus] = useState("未连接调试会话");
      const stopHandlerRef = React.useRef(null);
      const stopHelpersRef = React.useRef(null);
      const lastStopSeqRef = React.useRef(0);
      const targetRunningRef = React.useRef(false);
      const sessionIdRef = React.useRef("");
      const scopeDefsRef = React.useRef({ projectDir: "", defs: null });
      const extrasTimerRef = React.useRef(0);
      const refreshEpochRef = React.useRef(0);
      const publishLocation = React.useCallback((file, line) => {
        if (typeof window === "undefined") return;
        const detail = { file: String(file ?? ""), line: Number(line ?? 0), rel: String(file ?? "") === "" ? "" : lspRelPathOf(projectDir, String(file)) };
        window.__d32DebugLocation = detail;
        window.dispatchEvent(new CustomEvent("d32-debug-location", { detail: detail }));
      }, [projectDir]);
      const setTargetRunning = React.useCallback((value) => {
        const next = value === true;
        const changed = targetRunningRef.current !== next;
        targetRunningRef.current = next;
        if (typeof window === "undefined") return;
        if (changed || window.__d32DebugRunning !== next) {
          window.__d32DebugRunning = next;
          window.dispatchEvent(new CustomEvent("d32-debug-running", { detail: { running: next } }));
        }
      }, []);
      /* S401：会话可能由 agent 工具或命令层开启；500 ms 对一次，
       * 既用于工具栏启用/禁用，也用于接住 3 s 等待窗口之后才命中的断点。 */
      React.useEffect(() => {
        let alive = true;
        const poll = () => {
          callApi("GET", "debug").then((result) => {
            if (alive !== true) return;
            const value = result.ok === true && result.value && typeof result.value.debug === "object" ? result.value.debug : {};
            const active = result.ok === true && value.active === true;
            const wasActive = sessionActiveRef.current === true;
            sessionActiveRef.current = active;
            setSessionActive(active);
            window.dispatchEvent(new CustomEvent("d32-debug-session", { detail: { active: active } }));
            const sid = String(value.sessionId ?? "");
            if (sid !== sessionIdRef.current) {
              sessionIdRef.current = sid;
              lastStopSeqRef.current = 0;
              scopeDefsRef.current = { projectDir: "", defs: null };
            }
            const known = window.__d32DebugStatus;
            if (active === true && (known === undefined || known === "" || known === "未连接调试会话")) {
              const text = "调试会话进行中";
              setStatus(text);
              window.__d32DebugStatus = text;
              window.dispatchEvent(new CustomEvent("d32-debug-status", { detail: { text: text } }));
            } else if (active !== true && (wasActive === true || known === "调试会话进行中")) {
              /* 会话可能因为空闲到期/探针掉线自己结束；别让状态行一直停在「已暂停」。 */
              const text = "会话已结束（探针空闲）";
              setStatus(text);
              window.__d32DebugStatus = text;
              window.dispatchEvent(new CustomEvent("d32-debug-status", { detail: { text: text } }));
              /* gdb 进程没了，断点表也失效：转成待应用，下次开会话再恢复（与手动停止一致）。 */
              if (gdbBpsRef.current.length > 0) {
                const keep = mergeDebugBreakpoints(gdbBpsRef.current, pendingRef.current);
                if (keep.length > 0) persistPending(keep.map((row) => ({ file: row.file, line: row.line, enabled: row.enabled !== false })));
                gdbBpsRef.current = [];
                publishBps();
              }
            }
            if (active !== true) setTargetRunning(false);
            const stop = value.stop;
            if (stop !== null && stop !== undefined && typeof stop === "object") {
              setTargetRunning(stop.running === true);
              if (active === true && stop.running !== true && stop.stop !== null && stop.stop !== undefined) {
                if (typeof stopHandlerRef.current === "function") stopHandlerRef.current(stop.stop);
              }
            }
          });
        };
        poll();
        const timer = window.setInterval(poll, 500);
        return () => { alive = false; window.clearInterval(timer); };
      }, []);
      const [backends, setBackends] = useState({ list: [], preferred: "auto", note: "" });
      /* S401：语言服务不再放在调试页（用户不该在这里看到 clangd 安装状态）；clangd 随工具链安装。 */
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
      const [bpAdding, setBpAdding] = useState(false);
      const [bps, setBps] = useState([]);
      /* 会话没开时，断点先记在本地；开会话后自动应用（VS Code 的行为）。 */
      const gdbBpsRef = React.useRef([]);
      const pendingRef = React.useRef([]);
      const sessionActiveRef = React.useRef(false);
      const [sessionActive, setSessionActive] = useState(false);
      const pendingKey = "dsh-stm32.debug.pending.v1:" + projectDir;
      const [bpEdit, setBpEdit] = useState(null);
      const [bpMenu, setBpMenu] = useState(null);
      /* S380：条件断点与命中次数（空串 = 普通断点）。 */
      const [bpCond, setBpCond] = useState("");
      const [bpHit, setBpHit] = useState("");
      const [bpWatch, setBpWatch] = useState("");
      const [watchKind, setWatchKind] = useState("write");
      const [watchExpr, setWatchExpr] = useState("");
      const [locals, setLocals] = useState([]);
      const [globalVars, setGlobalVars] = useState([]);
      const [staticGroups, setStaticGroups] = useState([]);
      const [stackFrames, setStackFrames] = useState([]);
      const [watch, setWatch] = useState({ entries: [] });
      const [watchInput, setWatchInput] = useState("");
      const [watchValues, setWatchValues] = useState("");
      const [watchEdit, setWatchEdit] = useState(null);
      const [watchStale, setWatchStale] = useState(false);
      const [varOpen, setVarOpen] = useState({});
      const [varChildren, setVarChildren] = useState({});
      const pushed = React.useRef("");
      const [svd, setSvd] = useState({ tree: null, open: "", reg: "", fields: [], value: "", values: {}, note: "" });
      const svdRef = React.useRef(svd);
      const refreshSvdValuesRef = React.useRef(null);
      const loadSvd = React.useCallback(async () => {
        const result = await callApi("POST", "svd/tree", { projectDir: projectDir });
        if (result.ok !== true) {
          setSvd((prev) => ({ ...prev, tree: null, note: String(result.error ?? "SVD 读取失败") }));
          return;
        }
        setSvd((prev) => ({ ...prev, tree: result.value.svd ?? null, note: "" }));
      }, [projectDir]);
      React.useEffect(() => { void loadSvd(); }, [loadSvd]);
      React.useEffect(() => { svdRef.current = svd; }, [svd]);

      /* 串行队列：并发 eval 会被宿主合并成一次多命令调用，返回的输出就对不上各自的命令。 */
      const gdbQueue = React.useRef(Promise.resolve());
      const gdb = React.useCallback((commands, keepHalted) => {
        const run = async () => {
          const result = await callApi("POST", "debug/eval", { commands: commands, keepHalted: keepHalted !== false });
          if (!result.ok) return { ok: false, text: result.error ?? "调用失败", stopState: null };
          const payload = result.value.debugEval ?? {};
          const output = String(payload.output ?? "");
          const message = String(payload.message ?? "");
          return { ok: payload.ok === true, text: output.trim() === "" ? message : output, message: message, stopState: payload.stopState ?? null };
        };
        const task = gdbQueue.current.then(run, run);
        gdbQueue.current = task.then(() => undefined, () => undefined);
        return task;
      }, []);

      const locOf = (text) => {
        const matched = String(text).match(/([\w./\\-]+\.(?:c|h|s|S|cc|cpp|hpp)):(\d+)/gu);
        return matched !== null && matched.length > 0 ? matched[matched.length - 1] : "";
      };

      const openLocation = (loc) => {
        if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("d32-open-location", { detail: { loc: String(loc) } }));
      };
      const persistPending = (items) => {
        pendingRef.current = items;
        try { window.localStorage.setItem(pendingKey, JSON.stringify(items)); } catch (error) { void error; }
      };
      const reportStatus = (text) => {
        setStatus(text);
        if (typeof window === "undefined") return;
        window.__d32DebugStatus = String(text ?? "");
        window.dispatchEvent(new CustomEvent("d32-debug-status", { detail: { text: text } }));
      };
      /** 把 gdb 断点与本地待应用断点合并后推给编辑器和侧栏（S400/S409）。 */
      const publishBps = React.useCallback(() => {
        const merged = mergeDebugBreakpoints(gdbBpsRef.current, pendingRef.current);
        setBps(merged);
        if (typeof window === "undefined") return;
        const items = merged.filter((row) => row.line > 0).map((row) => ({ file: row.file, line: row.line, enabled: row.enabled !== false }));
        window.__d32DebugBreakpoints = items;
        const notify = () => window.dispatchEvent(new CustomEvent("d32-debug-breakpoints", { detail: { items: items } }));
        notify();
        /* 编辑器可能刚建好、监听还没挂上：下一拍再推一次。 */
        window.setTimeout(notify, 120);
      }, []);
      const refreshBps = React.useCallback(async () => {
        const result = await gdb(["info breakpoints"]);
        gdbBpsRef.current = result.ok ? parseBreakpointTable(result.text).slice(0, 60) : [];
        publishBps();
      }, [gdb, publishBps]);
      /* 页面重开后先恢复本地断点，再拉 gdb 表；两者合并后显示。 */
      React.useEffect(() => {
        try {
          const raw = window.localStorage.getItem(pendingKey);
          const parsed = raw ? JSON.parse(raw) : [];
          pendingRef.current = Array.isArray(parsed) ? parsed.filter((item) => item && Number(item.line) > 0 && String(item.file || "") !== "") : [];
        } catch (error) {
          void error;
          pendingRef.current = [];
        }
        publishBps();
      }, [pendingKey, publishBps]);
      React.useEffect(() => { refreshBps(); }, [refreshBps]);
      /** 开会话后把本地断点逐个交给 gdb；失败的留着，下次再试。 */
      const applyPending = React.useCallback(async () => {
        const items = pendingRef.current.slice();
        if (items.length === 0) return;
        const failed = [];
        for (const item of items) {
          const result = await callApi("POST", "debug/breakpoints", { action: "add", location: String(item.file) + ":" + Number(item.line) });
          if (result.ok !== true) failed.push(item);
        }
        persistPending(failed);
        await refreshBps();
        const applied = items.length - failed.length;
        reportStatus(failed.length === 0 ? "已应用 " + applied + " 个断点" : "断点已应用 " + applied + " 个，" + failed.length + " 个失败（行号可能没有代码）");
      }, [refreshBps]);
      React.useEffect(() => {
        if (sessionActive === true && pendingRef.current.length > 0) void applyPending();
      }, [sessionActive, applyPending]);
      React.useEffect(() => {
        if (bpMenu === null) return undefined;
        const close = () => setBpMenu(null);
        window.addEventListener("click", close);
        return () => window.removeEventListener("click", close);
      }, [bpMenu]);

      const toggleBreakpoint = async (num, enabled, row) => {
        if (row && row.pending === true) {
          const next = pendingRef.current.map((item) => (d32SamePath(item.file, row.file) && Number(item.line) === Number(row.line) ? Object.assign({}, item, { enabled: enabled }) : item));
          persistPending(next);
          publishBps();
          return;
        }
        const result = await callApi("POST", "debug/breakpoints", { action: "enable", id: num, enabled: enabled });
        if (result.ok !== true) setStatus("切换断点失败：" + String(result.error ?? ""));
        refreshBps();
      };
      const removeBreakpoint = async (num, row) => {
        if (row && row.pending === true) {
          persistPending(pendingRef.current.filter((item) => !(d32SamePath(item.file, row.file) && Number(item.line) === Number(row.line))));
          publishBps();
          return;
        }
        const result = await callApi("POST", "debug/breakpoints", { action: "remove", id: num });
        if (result.ok !== true) setStatus("删除断点失败：" + String(result.error ?? ""));
        refreshBps();
      };
      /** F9 / 点行号槽：同一位置有断点就删，没有就加（VS Code 的切换语义）。 */
      const toggleBreakAt = async (loc) => {
        const text = String(loc ?? "");
        const cut = text.lastIndexOf(":");
        const file = cut > 0 ? text.slice(0, cut) : "";
        const line = cut > 0 ? Number(text.slice(cut + 1)) : 0;
        if (file === "" || !Number.isInteger(line) || line < 1) return;
        /* 没开会话：先记在本地，开始调试时自动交给 gdb（不必先启动调试）。 */
        if (sessionActiveRef.current !== true) {
          const pending = pendingRef.current.slice();
          const at = pending.findIndex((item) => d32SamePath(item.file, file) && Number(item.line) === line);
          const short = String(file).replace(/\\/gu, "/").split("/").filter(function (part) { return part !== ""; }).pop() || file;
          if (at >= 0) {
            pending.splice(at, 1);
            reportStatus("断点已移除 · " + short + ":" + line);
          } else {
            pending.push({ file: file, line: line, enabled: true });
            reportStatus("断点已记录 · " + short + ":" + line + "（开始调试后生效）");
          }
          persistPending(pending);
          publishBps();
          return;
        }
        /* 以 gdb 当前断点表为准，而不是 React 里可能还没刷新的 bps：
           页面重开后 bps 为空，直接 add 会在同一行叠出第二个断点，点一下也删不掉。 */
        const current = await gdb(["info breakpoints"]);
        const rows = current.ok ? parseBreakpointTable(current.text) : gdbBpsRef.current;
        const found = rows.find((row) => row.line === line && d32SamePath(row.file || row.loc, file));
        if (found !== undefined) {
          await removeBreakpoint(found.num, found);
          return;
        }
        const result = await callApi("POST", "debug/breakpoints", { action: "add", location: text });
        if (result.ok !== true) setStatus("打断点失败：" + String(result.error ?? ""));
        refreshBps();
      };
      const saveBreakpoint = async (num, condition, hitCount) => {
        if (condition !== undefined) {
          const result = await callApi("POST", "debug/breakpoints", { action: "condition", id: num, condition: String(condition) });
          if (result.ok !== true) setStatus("改条件失败：" + String(result.error ?? ""));
        }
        if (hitCount !== undefined) {
          const result = await callApi("POST", "debug/breakpoints", { action: "hitcount", id: num, hitCount: Number(hitCount) });
          if (result.ok !== true) setStatus("改命中次数失败：" + String(result.error ?? ""));
        }
        refreshBps();
      };

      /* 多次读取合成一次 eval：避免每一步都让 5 条 HTTP 请求排队，
         也避免逐条命令在 MI 会话里插队到用户的下一条单步命令前面。 */
      const gdbSections = React.useCallback(async (parts) => {
        const commands = [];
        for (const part of parts) {
          commands.push("echo ===D32:" + String(part.key) + "===\\n");
          for (const command of part.commands) commands.push(command);
        }
        const result = await gdb(commands);
        const text = String(result.text ?? "");
        const sections = {};
        const re = /(?:^|\n)===D32:([A-Za-z0-9_]+)===(?:\r?\n|$)/gu;
        const matches = [];
        let match;
        while ((match = re.exec(text)) !== null) {
          matches.push({ key: match[1], start: match.index, end: re.lastIndex });
        }
        for (let index = 0; index < matches.length; index += 1) {
          const next = index + 1 < matches.length ? matches[index + 1].start : text.length;
          sections[matches[index].key] = text.slice(matches[index].end, next).trim();
        }
        return { ok: result.ok, sections: sections };
      }, [gdb]);
      const refreshFrames = React.useCallback(async () => {
        const result = await gdb(["bt"]);
        setStackFrames(result.ok ? parseStackFrames(result.text) : []);
      }, [gdb]);

      const [args, setArgs] = useState([]);
      const refreshArgs = React.useCallback(async () => {
        const result = await gdb(["info args"]);
        setArgs(result.ok ? parseVariables(result.text) : []);
      }, [gdb]);
      const refreshLocals = React.useCallback(async () => {
        const result = await gdb(["info locals"]);
        setLocals(result.ok ? parseVariables(result.text) : []);
      }, [gdb]);
      /* Globals 与当前文件的 Statics 分两路取：info variables 给出定义，print 逐个取值。 */
      const refreshScopes = React.useCallback(async () => {
        if (sessionActiveRef.current !== true) {
          setGlobalVars([]);
          setStaticGroups([]);
          return;
        }
        /* 定义表在整个会话里不变：info variables 只取一次，之后只批量取值。 */
        let defs = scopeDefsRef.current.projectDir === projectDir ? scopeDefsRef.current.defs : null;
        if (defs === null) {
          const defsResult = await gdb(["info variables"]);
          if (defsResult.ok !== true) {
            setGlobalVars([]);
            setStaticGroups([]);
            return;
          }
          defs = parseGlobalVariableDefs(defsResult.text, projectDir);
          scopeDefsRef.current = { projectDir: projectDir, defs: defs };
        }
        const epoch = refreshEpochRef.current;
        const list = defs.slice(0, 80);
        const rows = list.map((def) => Object.assign({}, def, { value: "—" }));
        const applyRows = () => {
          setGlobalVars(rows.filter((row) => row.static !== true));
          const currentFile = String((typeof window !== "undefined" && window.__d32DebugLocation && window.__d32DebugLocation.file) || "").replace(/\\/gu, "/");
          const groups = [];
          rows.filter((row) => row.static === true && (currentFile === "" || String(row.file).replace(/\\/gu, "/") === currentFile)).forEach((row) => {
            const file = String(row.file);
            let group = groups.find((item) => item.file === file);
            if (group === undefined) {
              group = { file: file, rows: [] };
              groups.push(group);
            }
            group.rows.push(row);
          });
          setStaticGroups(groups);
        };
        const trimValue = (raw) => {
          let value = String(raw ?? "").trim();
          if (value === "") return "—";
          if (value.length > 240) value = value.slice(0, 240) + "…";
          return value;
        };
        /* 80 个全局量逐条 eval 会占住 MI 十几秒。分小块、可用时走 python 一次求值，
           块间让出队列；新停止事件到来时旧块直接放弃，保证单步不被全局量拖住。 */
        const CHUNK = 12;
        for (let offset = 0; offset < list.length; offset += CHUNK) {
          if (epoch !== refreshEpochRef.current || sessionActiveRef.current !== true || targetRunningRef.current === true) return;
          const chunk = list.slice(offset, offset + CHUNK);
          const names = chunk.map((def) => def.name);
          const script = "import gdb\nout=[]\nfor n in " + JSON.stringify(names)
            + ":\n    try:\n        out.append(n + ' = ' + str(gdb.parse_and_eval(n)))\n    except Exception:\n        out.append(n + ' = —')\ngdb.write('\\n'.join(out) + '\\n')\n";
          const result = await gdb(["python exec(" + JSON.stringify(script) + ")"]);
          if (epoch !== refreshEpochRef.current || sessionActiveRef.current !== true) return;
          const lines = result.ok === true
            ? String(result.text ?? "").split(/\r?\n/u).map((line) => line.trim()).filter((line) => line !== "")
            : [];
          let parsed = lines.length === chunk.length;
          if (parsed) {
            chunk.forEach((def, index) => {
              const prefix = String(def.name) + " = ";
              if (!lines[index].startsWith(prefix)) {
                parsed = false;
                return;
              }
              rows[offset + index].value = trimValue(lines[index].slice(prefix.length));
            });
          }
          if (!parsed) {
            const commands = [];
            chunk.forEach((def, index) => {
              commands.push("echo ===D32:V" + String(index) + "===\\n");
              commands.push("print " + def.name);
            });
            const fallback = await gdb(commands);
            const text = String(fallback.text ?? "");
            chunk.forEach((def, index) => {
              const marker = "===D32:V" + String(index) + "===";
              const atMarker = text.indexOf(marker);
              let value = "—";
              if (atMarker >= 0) {
                const from = atMarker + marker.length;
                const nextMarker = "===D32:V" + String(index + 1) + "===";
                const endMarker = index + 1 < chunk.length ? text.indexOf(nextMarker, from) : -1;
                const block = text.slice(from, endMarker >= 0 ? endMarker : undefined);
                const line = block.split("\n").map((item) => item.trim()).find((item) => /^\$\d+\s*=/u.test(item)) ?? "";
                const at = line.indexOf("=");
                value = trimValue(at >= 0 ? line.slice(at + 1) : "");
              }
              rows[offset + index].value = value;
            });
          }
          applyRows();
          if (offset + CHUNK < list.length) await new Promise((resolve) => window.setTimeout(resolve, 0));
        }
      }, [gdb, projectDir]);
      const [regs, setRegs] = useState({ names: [], values: [] });
      const refreshRegs = React.useCallback(async () => {
        const result = await gdb(["info registers"]);
        const list = result.ok ? parseRegisterList(result.text) : [];
        setRegs({ names: list.map((item) => item.name), values: list.map((item, index) => ({ number: index, value: item.value })) });
      }, [gdb]);
      const refreshCore = React.useCallback(async () => {
        if (sessionActiveRef.current !== true) return;
        const epoch = refreshEpochRef.current;
        const packed = await gdbSections([
          { key: "args", commands: ["info args"] },
          { key: "locals", commands: ["info locals"] },
          { key: "regs", commands: ["info registers"] },
          { key: "frames", commands: ["bt"] },
          { key: "bps", commands: ["info breakpoints"] },
        ]);
        if (epoch !== refreshEpochRef.current || sessionActiveRef.current !== true) return;
        const sections = packed.sections;
        if (Object.keys(sections).length === 0) return;
        setArgs(parseVariables(sections.args ?? ""));
        setLocals(parseVariables(sections.locals ?? ""));
        const list = parseRegisterList(sections.regs ?? "");
        setRegs({ names: list.map((item) => item.name), values: list.map((item, index) => ({ number: index, value: item.value })) });
        setStackFrames(parseStackFrames(sections.frames ?? ""));
        gdbBpsRef.current = parseBreakpointTable(sections.bps ?? "").slice(0, 60);
        publishBps();
      }, [gdbSections, publishBps]);
      const selectFrame = async (level) => {
        const result = await gdb(["frame " + String(level)]);
        if (result.ok !== true) setStatus("切换栈帧失败：" + result.text.split("\n").slice(-1)[0]);
        refreshLocals();
        refreshArgs();
        void refreshScopes();
      };

      const loadWatch = React.useCallback(async () => {
        const result = await callApi("GET", "watch");
        if (!result.ok) return;
        const value = result.value.watch;
        const entries = Array.isArray(value) ? value : (value && Array.isArray(value.entries) ? value.entries : []);
        setWatch({ entries: entries });
      }, []);

      React.useEffect(() => {
        loadWatch();
      }, [loadWatch]);

      /** 停止后统一采样一次；与手动「采样」走同一条路，避免 UI 与 agent 看到两份值。 */
      const sampleWatch = React.useCallback(async () => {
        const result = await callApi("POST", "watch", { action: "sample" });
        if (result.ok !== true) {
          setWatchStale(false);
          return;
        }
        const report = result.value.watch ?? {};
        const rows = Array.isArray(report.entries) ? report.entries : (Array.isArray(report.samples) ? report.samples : []);
        setWatchValues(rows.map((row) => String(row.expression ?? "") + " = " + String(row.value ?? "?")).join("\n"));
        setWatchStale(false);
      }, []);

      React.useEffect(() => {
        if (typeof window === "undefined") return undefined;
        /* 先把停住位置解出来；CLI 的 continue/next 只回「已停下 —— func @addr」时补一条 bt。 */
        const stopOf = async (text) => {
          let stopped = parseStopped(text);
          if (stopped === null || stopped.file === "") {
            if (/目标已继续运行|未命中断点|运行中/u.test(String(text ?? ""))) return null;
            const bt = await gdb(["bt"]);
            if (bt.ok === true) {
              const frames = parseStackFrames(bt.text);
              if (frames.length > 0 && frames[0].file !== "") {
                stopped = { reason: "stop", file: frames[0].file, line: frames[0].line, func: frames[0].func };
              }
            }
          }
          return stopped;
        };
        const onCmd = (event) => {
          const detail = event.detail ?? {};
          const cmd = detail.cmd;
          if (cmd === "status") setStatus(String(detail.text ?? ""));
          const control = {
            continue: "continue",
            pause: "interrupt",
            stepOver: "next",
            stepIn: "step",
            stepOut: "finish",
            reset: "monitor reset halt",
          };
          const publishStatus = (text) => {
            if (typeof window === "undefined") return;
            window.__d32DebugStatus = String(text ?? "");
            window.dispatchEvent(new CustomEvent("d32-debug-status", { detail: { text: text } }));
          };
          const stoppedFrom = async (answer) => {
            if (answer && answer.stopState && answer.stopState.running === true) return null;
            const state = answer && answer.stopState && answer.stopState.running !== true ? answer.stopState.stop : null;
            if (state !== null && state !== undefined && typeof state === "object") {
              return {
                reason: String(state.reason ?? "stop"),
                file: String(state.file ?? ""),
                line: Number(state.line) || 0,
                func: String(state.func ?? ""),
                addr: String(state.addr ?? ""),
                seq: Number(state.seq) || 0,
              };
            }
            return answer && answer.ok === true ? await stopOf(answer.text) : null;
          };
          /** 没有断点时，复位后临时停在 main，避免会话停在复位地址。 */
          const runToMain = async () => {
            setStatus("正在从 main 开始…");
            publishStatus("正在从 main 开始…");
            const result = await gdb(["monitor reset halt", "tbreak main", "continue"]);
            if (result.ok !== true) {
              const why = String(result.text ?? "").split("\n").filter(function (line) { return line.trim() !== ""; }).slice(-1)[0] || "main 没停住";
              const text = "从 main 开始失败：" + why;
              setStatus(text);
              publishStatus(text);
              return;
            }
            const stopped = await stoppedFrom(result);
            if (stopped !== null && stopped.seq > 0 && stopHelpersRef.current !== null && typeof stopHelpersRef.current.markStopHandled === "function") {
              stopHelpersRef.current.markStopHandled(stopped);
            }
            const loc = stopped !== null && stopped.file !== "" ? lspRelPathOf(projectDir, stopped.file) + ":" + stopped.line : locOf(result.text);
            const text = loc === "" ? "已从 main 开始" : "已停在 main · " + loc + (stopped !== null && stopped.func !== "" ? " · " + stopped.func : "");
            setStatus(text);
            publishStatus(text);
            if (stopped !== null && stopped.file !== "") publishLocation(stopped.file, stopped.line);
            if (stopHelpersRef.current !== null && typeof stopHelpersRef.current.refreshStopViews === "function") {
              stopHelpersRef.current.refreshStopViews();
            } else {
              refreshLocals();
              refreshArgs();
              refreshRegs();
              refreshFrames();
              refreshBps();
              void sampleWatch();
              void refreshScopes();
              if (refreshSvdValuesRef.current !== null) void refreshSvdValuesRef.current();
            }
          };
          if (typeof control[cmd] === "string") {
            const label = String(detail.label ?? cmd);
            if (cmd === "continue") {
              /* 宿主的 eval 是同步等停住的：没有断点时继续会一直跑到超时，先提示。 */
              const text = bps.length === 0 ? "运行中…（没有断点，会一直跑）" : "运行中…";
              setStatus(text);
              publishStatus(text);
              publishLocation("", 0);
              setWatchStale(true);
              setSvd((prev) => ({ ...prev, values: {} }));
            } else {
              setStatus(label + "…");
            }
            if (cmd === "continue" || cmd === "pause" || cmd === "stepOver" || cmd === "stepIn" || cmd === "stepOut") {
              setTargetRunning(true);
              refreshEpochRef.current += 1;
              if (extrasTimerRef.current !== 0 && typeof window !== "undefined") {
                window.clearTimeout(extrasTimerRef.current);
                extrasTimerRef.current = 0;
              }
            }
            gdb([control[cmd]]).then(async (result) => {
              let answer = result;
              let stopped = await stoppedFrom(answer);
              /* S405：步入默认只停在工程代码里。停在 libgcc/newlib/工具链时自动 finish，
                 回到调用它的工程代码；用户取消「步入跳过工程外源码」后保持普通 Step Into。 */
              let skipped = "";
              if (cmd === "stepIn") {
                let guard = 0;
                while (
                  answer.ok === true &&
                  stopped !== null &&
                  stopped.file !== "" &&
                  !d32InsideProject(stopped.file, projectDir) &&
                  guard < 3
                ) {
                  const from = stopped;
                  const out = await gdb([control.stepOut]);
                  if (out.ok !== true) break;
                  answer = out;
                  stopped = await stoppedFrom(out);
                  skipped = "已跳过 " + (String(from.file).replace(/\\/gu, "/").split("/").filter(function (part) { return part !== ""; }).pop() || "工程外源码");
                  guard += 1;
                }
              }
              const loc = stopped !== null && stopped.file !== "" ? lspRelPathOf(projectDir, stopped.file) + ":" + stopped.line : locOf(answer.text);
              /* 工程外调用按步过处理：状态栏也显示「步过」，不再显示「步入/已跳过」。 */
              const shownLabel = cmd === "continue" ? "已暂停" : skipped === "" ? label : "步过";
              let next;
              if (answer.ok !== true) next = label + "失败：" + answer.text.split("\n").slice(-1)[0];
              else if (cmd === "continue" && stopped === null) next = "运行中（命中断点会自动停住）";
              else next = shownLabel + (loc === "" ? " 已执行" : " · " + loc) + (stopped !== null && stopped.func !== "" ? " · " + stopped.func : "") + (skipped === "" ? "" : "（工程外调用）");
              setStatus(next);
              publishStatus(next);
              if (stopped !== null && stopped.file !== "") publishLocation(stopped.file, stopped.line);
              else if (cmd === "continue") publishLocation("", 0);
              let fresh = stopped !== null;
              if (stopped !== null && stopped.seq > 0 && stopHelpersRef.current !== null && typeof stopHelpersRef.current.markStopHandled === "function") {
                fresh = stopHelpersRef.current.markStopHandled(stopped);
              }
              setTargetRunning(answer.stopState && answer.stopState.running === true);
              if (fresh) {
                if (stopHelpersRef.current !== null && typeof stopHelpersRef.current.refreshStopViews === "function") {
                  stopHelpersRef.current.refreshStopViews();
                } else {
                  refreshLocals();
                  refreshArgs();
                  refreshRegs();
                  refreshFrames();
                  refreshBps();
                  void sampleWatch();
                  void refreshScopes();
                  if (refreshSvdValuesRef.current !== null) void refreshSvdValuesRef.current();
                }
              }
            });
            return;
          }
          if (cmd === "refresh") {
            refreshBps();
            if (/停住|stopped|Breakpoint/iu.test(String(detail.text ?? ""))) {
              if (stopHelpersRef.current !== null && typeof stopHelpersRef.current.refreshStopViews === "function") {
                stopHelpersRef.current.refreshStopViews();
              } else {
                refreshLocals();
                refreshArgs();
                refreshRegs();
                refreshFrames();
                void sampleWatch();
                void refreshScopes();
                if (refreshSvdValuesRef.current !== null) void refreshSvdValuesRef.current();
              }
            }
          }
          if (cmd === "start") {
            setStatus("正在开启调试会话…");
            publishStatus("正在开启调试会话…");
            callApi("POST", "debug/session", { projectDir: projectDir }).then(async (result) => {
              const debug = result.value?.debug ?? {};
              const ok = result.ok === true && debug.active === true;
              const hadPending = pendingRef.current.length > 0;
              let text = ok === true ? "调试会话已开启" : "开启失败：" + String(result.error ?? debug.message ?? "未知原因");
              if (ok !== true && /插件未就绪|没开会话/u.test(text)) text += "（宿主还没加载新版本：重启 DSH 后再试）";
              setStatus(text);
              publishStatus(text);
              if (ok === true) {
                sessionActiveRef.current = true;
                setSessionActive(true);
                lastStopSeqRef.current = 0;
                setTargetRunning(false);
                refreshEpochRef.current += 1;
                window.dispatchEvent(new CustomEvent("d32-debug-session", { detail: { active: true } }));
                await refreshBps();
                /* 没有用户断点时先跑到 main，再由 runToMain 统一刷新。
                   refreshScopes 会串行 print 最多 80 个全局量；放在前面会把停在
                   Reset_Handler 的期间拖到几十秒，runToMain 也只能排在队列后面。 */
                if (!hadPending && gdbBpsRef.current.length === 0) {
                  void runToMain();
                  return;
                }
                if (stopHelpersRef.current !== null && typeof stopHelpersRef.current.refreshStopViews === "function") {
                  stopHelpersRef.current.refreshStopViews();
                } else {
                  void refreshLocals();
                  void refreshArgs();
                  void refreshRegs();
                  void refreshFrames();
                  void refreshScopes();
                  if (refreshSvdValuesRef.current !== null) void refreshSvdValuesRef.current();
                }
                /* 有待应用断点时交给 applyPending。 */
              }
            });
            return;
          }
          if (cmd === "stop") {
            callApi("POST", "debug/stop", { projectDir: projectDir }).then((result) => {
              const text = result.ok === true ? "调试已停止" : "停止失败：" + String(result.error ?? "");
              setStatus(text);
              publishStatus(text);
              publishLocation("", 0);
              if (result.ok === true) {
                sessionActiveRef.current = false;
                setSessionActive(false);
                lastStopSeqRef.current = 0;
                setTargetRunning(false);
                refreshEpochRef.current += 1;
                if (extrasTimerRef.current !== 0 && typeof window !== "undefined") {
                  window.clearTimeout(extrasTimerRef.current);
                  extrasTimerRef.current = 0;
                }
                setLocals([]);
                setArgs([]);
                setGlobalVars([]);
                setStaticGroups([]);
                setStackFrames([]);
                setSvd((prev) => ({ ...prev, values: {}, reg: "", fields: [] }));
                /* 停止后把 gdb 断点转成本地待应用，下次启动自动恢复（VS Code 保留断点）。 */
                const keep = mergeDebugBreakpoints(pendingRef.current, gdbBpsRef.current);
                if (keep.length > 0) persistPending(keep.map((row) => ({ file: row.file, line: row.line, enabled: row.enabled !== false })));
                gdbBpsRef.current = [];
                publishBps();
                window.dispatchEvent(new CustomEvent("d32-debug-session", { detail: { active: false } }));
              }
            });
            return;
          }
          if ((cmd === "toggleBreak" || cmd === "break") && typeof detail.loc === "string") {
            toggleBreakAt(detail.loc);
          }
        };
        window.addEventListener("d32-debug-event", onCmd);
        return () => window.removeEventListener("d32-debug-event", onCmd);
      }, [gdb, refreshBps, refreshLocals, refreshFrames, sampleWatch, refreshScopes, bps, projectDir]);

      /* 页面重开或会话由 agent 开启时，停住状态也该像 VS Code 一样把四块内容补齐。 */
      React.useEffect(() => {
        if (sessionActive !== true) return;
        const helpers = stopHelpersRef.current;
        if (helpers !== null && typeof helpers.refreshStopViews === "function") {
          helpers.refreshStopViews();
          return;
        }
        void refreshFrames();
        void refreshLocals();
        void refreshArgs();
        void refreshRegs();
        void sampleWatch();
        void refreshScopes();
        if (refreshSvdValuesRef.current !== null) void refreshSvdValuesRef.current();
      }, [sessionActive, refreshFrames, refreshLocals, refreshArgs, refreshRegs, sampleWatch, refreshScopes]);

      /* 页面还开着就每分钟续租一次；停在断点看代码不会因为两分钟没发 gdb 命令被回收。 */
      React.useEffect(() => {
        if (sessionActive !== true) return undefined;
        const timer = setInterval(() => { void callApi("POST", "debug/touch", {}); }, 60_000);
        return () => clearInterval(timer);
      }, [sessionActive]);

      /** 目标停住时按寄存器地址取值；位域用寄存器自带的 bitOffset/bitWidth 解码。 */
      const readSvdRegister = React.useCallback(async (per, reg) => {
        if (sessionActiveRef.current !== true) return;
        const key = String(per.name) + "/" + String(reg.name);
        const result = await gdb(["x/1xw 0x" + Number(reg.address).toString(16)]);
        const last = result.text.split("\n").filter((line) => line.trim() !== "").slice(-1)[0] ?? "";
        const hex = /:\s*(0x[0-9a-f]+)\s*$/iu.exec(last);
        if (result.ok !== true || hex === null) {
          setSvd((prev) => ({ ...prev, values: Object.assign({}, prev.values ?? {}, { [key]: { hex: "—", fields: {} } }) }));
          return;
        }
        const numeric = parseInt(hex[1], 16);
        const fields = {};
        (reg.fields ?? []).slice(0, 32).forEach((field) => {
          const width = Math.max(1, Number(field.bitWidth) || 1);
          const offset = Number(field.bitOffset) || 0;
          const mask = width >= 32 ? 0xFFFFFFFF : (1 << width) - 1;
          fields[String(field.name)] = (numeric >>> offset) & mask;
        });
        setSvd((prev) => ({
          ...prev,
          values: Object.assign({}, prev.values ?? {}, {
            [key]: { hex: "0x" + numeric.toString(16).toUpperCase().padStart(8, "0"), fields: fields },
          }),
        }));
      }, [gdb]);

      /** 展开外设时一次读完它的寄存器；目标没停就跳过。 */
      const readSvdPeripheral = React.useCallback(async (per) => {
        if (sessionActiveRef.current !== true) return;
        if (targetRunningRef.current === true) return;
        const epoch = refreshEpochRef.current;
        const registers = (per.registers ?? []).slice(0, 40);
        const entries = registers
          .map((reg) => ({ reg: reg, address: Number(reg.address) }))
          .filter((entry) => Number.isFinite(entry.address) && entry.address >= 0);
        if (entries.length === 0) return;
        const min = Math.min(...entries.map((entry) => entry.address));
        const max = Math.max(...entries.map((entry) => entry.address));
        const base = min - (min % 4);
        const count = Math.ceil((max + 4 - base) / 4);
        if (!Number.isFinite(count) || count <= 0 || count > 256) {
          for (const entry of entries) await readSvdRegister(per, entry.reg);
          return;
        }
        const result = await gdb(["x/" + String(count) + "xw 0x" + base.toString(16)]);
        if (epoch !== refreshEpochRef.current || sessionActiveRef.current !== true) return;
        const values = {};
        const words = result.ok === true ? parseGdbMemoryWords(result.text) : new Map();
        for (const entry of entries) {
          const key = String(per.name) + "/" + String(entry.reg.name);
          if (result.ok !== true || entry.address % 4 !== 0 || !words.has(entry.address)) {
            values[key] = { hex: "—", fields: {} };
            continue;
          }
          const numeric = parseInt(words.get(entry.address), 16);
          if (!Number.isFinite(numeric)) {
            values[key] = { hex: "—", fields: {} };
            continue;
          }
          const fields = {};
          (entry.reg.fields ?? []).slice(0, 32).forEach((field) => {
            const width = Math.max(1, Number(field.bitWidth) || 1);
            const offset = Number(field.bitOffset) || 0;
            const mask = width >= 32 ? 0xFFFFFFFF : (1 << width) - 1;
            fields[String(field.name)] = (numeric >>> offset) & mask;
          });
          values[key] = { hex: "0x" + numeric.toString(16).toUpperCase().padStart(8, "0"), fields: fields };
        }
        setSvd((prev) => ({ ...prev, values: Object.assign({}, prev.values ?? {}, values) }));
      }, [gdb, readSvdRegister]);

      /** 停止后刷新当前已展开外设；SVD 没展开时不动。 */
      const refreshSvdValues = React.useCallback(async () => {
        if (sessionActiveRef.current !== true) return;
        if (targetRunningRef.current === true) return;
        const current = svdRef.current;
        const open = String(current.open ?? "");
        if (open === "") return;
        const list = current.tree && Array.isArray(current.tree.peripherals) ? current.tree.peripherals : [];
        const per = list.find((item) => item.name === open);
        if (per !== undefined) await readSvdPeripheral(per);
      }, [readSvdPeripheral]);
      refreshSvdValuesRef.current = refreshSvdValues;

      const markStopHandled = React.useCallback((stop) => {
        if (stop === null || stop === undefined || typeof stop !== "object") return false;
        const seq = Number(stop.seq) || 0;
        if (seq > 0 && seq <= lastStopSeqRef.current) return false;
        if (seq > 0) lastStopSeqRef.current = seq;
        setTargetRunning(false);
        refreshEpochRef.current += 1;
        return true;
      }, [setTargetRunning]);

      /* 全局量与已展开外设放到低频后台：先让局部变量、调用栈、寄存器和小步命令保持即时。 */
      const scheduleExtras = React.useCallback(() => {
        if (typeof window === "undefined") return;
        const epoch = refreshEpochRef.current;
        if (extrasTimerRef.current !== 0) {
          window.clearTimeout(extrasTimerRef.current);
          extrasTimerRef.current = 0;
        }
        extrasTimerRef.current = window.setTimeout(() => {
          extrasTimerRef.current = 0;
          if (sessionActiveRef.current !== true || targetRunningRef.current === true) return;
          if (epoch !== refreshEpochRef.current) return;
          void refreshScopes();
          if (refreshSvdValuesRef.current !== null) void refreshSvdValuesRef.current();
        }, 80);
      }, [refreshScopes]);

      const refreshStopViews = React.useCallback(() => {
        if (sessionActiveRef.current !== true) return;
        if (targetRunningRef.current === true) return;
        const epoch = refreshEpochRef.current;
        void refreshCore().catch(function () { return undefined; }).then(function () {
          if (sessionActiveRef.current !== true || epoch !== refreshEpochRef.current) return undefined;
          return sampleWatch();
        }).then(function () {
          if (sessionActiveRef.current !== true || epoch !== refreshEpochRef.current) return;
          scheduleExtras();
        }).catch(function () { return undefined; });
      }, [refreshCore, sampleWatch, scheduleExtras]);

      const handleStop = React.useCallback((stop) => {
        if (!markStopHandled(stop)) return;
        const file = String(stop.file ?? "");
        const line = Number(stop.line) || 0;
        if (file !== "" && line > 0) publishLocation(file, line);
        const loc = file !== "" && line > 0 ? lspRelPathOf(projectDir, file) + ":" + String(line) : "";
        const reason = String(stop.reason ?? "");
        const label = reason === "breakpoint-hit" ? "命中断点" : (reason === "end-stepping-range" || reason === "function-finished") ? "已步过" : reason === "signal-received" ? "收到信号" : "已暂停";
        const func = String(stop.func ?? "");
        const text = label + (loc === "" ? "" : " · " + loc) + (func === "" ? "" : " · " + func);
        reportStatus(text);
        refreshStopViews();
      }, [markStopHandled, projectDir, publishLocation, refreshStopViews]);

      stopHandlerRef.current = handleStop;
      stopHelpersRef.current = { markStopHandled: markStopHandled, refreshStopViews: refreshStopViews, handleStop: handleStop };

      React.useEffect(() => () => {
        if (typeof window !== "undefined" && extrasTimerRef.current !== 0) window.clearTimeout(extrasTimerRef.current);
      }, []);

      /** 监视项的编辑 = 先删旧项再登记新表达式；两边都成功才刷新列表。 */
      const saveWatchExpression = async (id, expression) => {
        const text = String(expression ?? "").trim();
        if (text === "") { setWatchEdit(null); return; }
        if (id !== null && id !== undefined) await callApi("POST", "watch", { action: "remove", ids: [Number(id)] });
        const result = await callApi("POST", "watch", { action: "add", kind: "value", expressions: [text] });
        if (result.ok !== true) { setStatus("改监视失败：" + String(result.error ?? "")); return; }
        setWatchEdit(null);
        await loadWatch();
        await sampleWatch();
      };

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
          { type: "button", disabled: disabled === true, onClick: onClick, className: "d32-dbg-mini", style: disabled === true ? { opacity: 0.5 } : undefined },
          label,
        );
      const mono = (text, key) =>
        e("pre", { key: key, style: { margin: 0, fontFamily: "ui-monospace, monospace", fontSize: "11px", opacity: 0.85, whiteSpace: "pre-wrap", maxHeight: "120px", overflow: "auto" } }, text);

      const groupRows = (title, list) =>
        e(
          "div",
          { key: "g-" + title, style: { display: "flex", flexDirection: "column", gap: "1px" } },
          e("div", { style: { opacity: 0.6, fontSize: "11px", marginTop: "2px" } }, title),
          list.length === 0
            ? mono("（空）")
            : mono(list.map((line) => String(line).replace(/^\s*/u, "")).join("\n")),
        );

      const watchValueOf = {};
      String(watchValues).split("\n").forEach((text) => {
        const cut = text.indexOf(" = ");
        if (cut > 0) watchValueOf[text.slice(0, cut)] = text.slice(cut + 3);
      });
      const toggleVar = async (key, name) => {
        if (varOpen[key] === true) {
          setVarOpen((prev) => Object.assign({}, prev, { [key]: false }));
          return;
        }
        setVarOpen((prev) => Object.assign({}, prev, { [key]: true }));
        if (varChildren[key] !== undefined) return;
        const result = await gdb(["print " + name]);
        if (result.ok !== true) {
          setVarChildren((prev) => Object.assign({}, prev, { [key]: [] }));
          return;
        }
        const line = result.text.split("\n").find((item) => item.includes("=")) ?? "";
        const body = line.slice(line.indexOf("=") + 1).trim();
        const inner = body.replace(/^\{/u, "").replace(/\}$/u, "").replace(/^\[/u, "").replace(/\]$/u, "");
        const kids = inner.split(",").map((part) => {
          const at = part.indexOf("=");
          return at > 0 ? { name: part.slice(0, at).trim(), value: part.slice(at + 1).trim() } : { name: "", value: part.trim() };
        }).filter((item) => item.name !== "" || item.value !== "").slice(0, 32);
        setVarChildren((prev) => Object.assign({}, prev, { [key]: kids }));
      };

      /** gdb 打印 char 数组会带 NUL 和越界尾部；长字符串只显示 C 字符串本身。 */
      const displayVarValue = (raw) => {
        const text = String(raw ?? "");
        const quoted = /^"((?:[^"\\]|\\.)*)"/u.exec(text);
        if (quoted === null || quoted[1].length < 80) return text;
        const nul = quoted[1].search(/\\000|\\0(?![0-7])/u);
        const head = nul >= 0 ? quoted[1].slice(0, nul) : quoted[1];
        const body = head
          .replace(/\\r|\\n|\\t/g, " ")
          .replace(/\\[0-7]{1,3}/g, " ")
          .replace(/\\x[0-9a-fA-F]{1,2}/g, " ")
          .replace(/\\[abfv]/g, " ");
        const cut = body.search(/[^\x20-\x7E]/u);
        const shown = (cut >= 0 ? body.slice(0, cut) : body).replace(/\s+/g, " ").trim();
        return '"' + shown + '"';
      };

      const varRows = (title, list) =>
        e(
          "div",
          { key: "v-" + title, className: "d32-vars" },
          e("div", { className: "d32-vars-title", title: title }, title),
          list.length === 0
            ? mono("（空）")
            : list.map((row) => {
                const key = title + ":" + row.name;
                const shownValue = displayVarValue(row.value);
                const composite = /[{\[]/u.test(shownValue);
                const open = varOpen[key] === true;
                const kids = varChildren[key] ?? [];
                return e(
                  React.Fragment,
                  { key: key },
                  e(
                    "div",
                    {
                      className: "d32-var-row",
                      title: row.name + " = " + shownValue,
                      onClick: composite ? () => { void toggleVar(key, row.name); } : undefined,
                      style: composite ? { cursor: "pointer" } : undefined,
                    },
                    e("span", { className: "d32-var-toggle" }, composite ? (open ? "▾" : "▸") : ""),
                    e("span", { className: "d32-var-name" }, row.name),
                    e("span", { className: "d32-var-eq" }, " = "),
                    e("span", { className: "d32-var-value" }, shownValue),
                  ),
                  open
                    ? (kids.length === 0
                        ? mono("（无法展开）")
                        : e("div", { className: "d32-var-children" }, kids.map((child, index) =>
                            e(
                              "div",
                              { key: key + ":" + String(index), className: "d32-var-row child", title: child.name + " = " + displayVarValue(child.value) },
                              e("span", { className: "d32-var-name" }, child.name === "" ? "[" + String(index) + "]" : child.name),
                              e("span", { className: "d32-var-eq" }, " = "),
                              e("span", { className: "d32-var-value" }, displayVarValue(child.value)),
                            ),
                          )))
                    : null,
                );
              }),
        );

      const chipLabel = svd.tree !== null && svd.tree.chip ? String(svd.tree.chip) : "STM32";
      const svdValues = svd.values ?? {};
      const svdValueOf = (per, reg) => {
        const item = svdValues[String(per.name) + "/" + String(reg.name)];
        return item && typeof item.hex === "string" ? item.hex : "";
      };
      const svdFieldValue = (per, reg, field) => {
        const item = svdValues[String(per.name) + "/" + String(reg.name)];
        const value = item && item.fields ? item.fields[String(field.name)] : undefined;
        return value === undefined ? "" : String(value);
      };
      const watchEntries = Array.isArray(watch.entries) ? watch.entries : [];

      return e(
        "div",
        { className: "d32-side-scroll", style: { display: "flex", flexDirection: "column" } },
        e(DebugSessionHeader, {
          key: "session",
          status: status,
          active: sessionActive,
          backends: backends,
          chip: chipLabel,
          onBackend: pickBackend,
        }),
        e(
          TreeSection,
          { key: "build", id: "build", projectDir: projectDir, title: "构建与烧录", icon: "tools", defaultOpen: false },
          e(BuildCard, { key: "build-card", projectDir: projectDir }),
        ),
        e(
          TreeSection,
          {
            key: "vars",
            id: "vars",
            projectDir: projectDir,
            title: "变量",
            icon: "symbol-variable",
            count: args.length + locals.length + globalVars.length,
            defaultOpen: true,
            actions: mini("刷新", () => { refreshLocals(); refreshArgs(); void refreshScopes(); }),
          },
          [
            args.length === 0 ? null : varRows("Arguments", args),
            locals.length === 0 ? null : varRows("Local", locals),
            globalVars.length === 0 ? null : varRows("Global", globalVars),
            ...staticGroups.map((group) => {
              const rel = lspRelPathOf(projectDir, group.file);
              const shown = rel === "" ? String(group.file) : (rel.charAt(0) === "/" ? rel : "/" + rel);
              return varRows("Static: " + shown, group.rows);
            }),
            args.length === 0 && locals.length === 0 && globalVars.length === 0 && staticGroups.length === 0 ? mono("目标停住后显示当前帧") : null,
          ],
        ),
        e(
          TreeSection,
          {
            key: "watch",
            id: "watch",
            projectDir: projectDir,
            title: "监视",
            hint: "与 agent 共用；停止后自动采样",
            icon: "eye",
            count: watchEntries.length,
            defaultOpen: true,
            actions: [mini("采样", () => { void sampleWatch(); }), mini("全删", async () => {
              await callApi("POST", "watch", { action: "clear" });
              setWatchValues("");
              setWatchStale(false);
              loadWatch();
            })],
          },
          [
            watchEntries.length === 0
              ? mono("（空；双击值可改表达式）")
              : e("div", { className: "d32-dbg-list" }, watchEntries.map((row) =>
                  e(
                    "div",
                    {
                      key: "w-" + String(row.id),
                      className: "d32-watch-row",
                      title: "双击编辑表达式",
                      onDoubleClick: () => setWatchEdit({ id: Number(row.id), expression: String(row.expression ?? "") }),
                    },
                    watchEdit !== null && watchEdit.id === Number(row.id)
                      ? e("input", {
                          className: "d32-wave-input",
                          value: watchEdit.expression,
                          autoFocus: true,
                          onChange: (event) => setWatchEdit({ id: watchEdit.id, expression: event.target.value }),
                          onKeyDown: (event) => {
                            if (event.key === "Enter") { event.preventDefault(); void saveWatchExpression(watchEdit.id, watchEdit.expression); }
                            else if (event.key === "Escape") setWatchEdit(null);
                          },
                          onBlur: () => setWatchEdit(null),
                        })
                      : e("span", { className: "d32-watch-expr", title: String(row.expression ?? "") }, String(row.expression ?? "")),
                    e("span", { className: "d32-watch-val" }, watchStale ? "—" : (watchValueOf[String(row.expression ?? "")] || "")),
                    e("button", {
                      type: "button",
                      className: "d32-bp-remove",
                      title: "删除这条监视",
                      onClick: async () => {
                        const result = await callApi("POST", "watch", { action: "remove", ids: [Number(row.id)] });
                        if (result.ok) loadWatch();
                        else setStatus("删除监视失败：" + String(result.error ?? ""));
                      },
                    }, "×"),
                  ),
                )),
            e(
              "div",
              { className: "d32-bp-add" },
              e("input", {
                className: "d32-wave-input",
                value: watchInput,
                placeholder: "表达式，例如 g_work_loops",
                onChange: (event) => setWatchInput(event.target.value),
                onKeyDown: (event) => {
                  if (event.key !== "Enter") return;
                  event.preventDefault();
                  const expression = watchInput.trim();
                  if (expression === "") return;
                  callApi("POST", "watch", { action: "add", kind: "value", expressions: [expression] }).then((result) => {
                    if (result.ok) { setWatchInput(""); loadWatch(); void sampleWatch(); }
                    else setStatus("添加监视失败：" + String(result.error ?? ""));
                  });
                },
              }),
              mini("添加", async () => {
                const expression = watchInput.trim();
                if (expression === "") return;
                const result = await callApi("POST", "watch", { action: "add", kind: "value", expressions: [expression] });
                if (result.ok) { setWatchInput(""); loadWatch(); }
                else setStatus("添加监视失败：" + String(result.error ?? ""));
              }),
            ),
          ],
        ),
        e(
          TreeSection,
          {
            key: "stack",
            id: "stack",
            projectDir: projectDir,
            title: "调用堆栈",
            icon: "debug-alt",
            count: stackFrames.length,
            defaultOpen: true,
            actions: mini("刷新", refreshFrames),
          },
          stackFrames.length === 0
            ? mono("目标停住后显示调用栈")
            : e(
                "div",
                { className: "d32-dbg-list" },
                stackFrames.map((frame) =>
                  e(
                    "div",
                    { key: frame.level, className: "d32-frame-row" + (frame.level === 0 ? " top" : "") },
                    e(
                      "button",
                      {
                        type: "button",
                        className: "d32-frame-main",
                        onClick: () => { if (frame.loc !== "") openLocation(frame.loc); selectFrame(frame.level); },
                        title: frame.loc === "" ? frame.func : "跳到 " + frame.loc,
                      },
                      e("span", { className: "d32-frame-level" }, frame.level === 0 ? "▶" : "#" + frame.level),
                      e("span", { className: "d32-frame-fn" }, frame.func || "?"),
                      e("span", { className: "d32-frame-loc" }, frame.file === "" ? "" : String(frame.file).split(/[\/]/u).pop() + ":" + frame.line),
                    ),
                  ),
                ),
              ),
        ),
        e(
          TreeSection,
          {
            key: "bps",
            id: "bps",
            projectDir: projectDir,
            title: "断点",
            icon: "circle-filled",
            count: bps.length,
            defaultOpen: true,
            actions: [mini("+", () => setBpAdding((value) => !value)), mini("刷新", refreshBps)],
          },
          [
            e(
              "div",
              { key: "bpl", className: "d32-dbg-list" },
              bps.length === 0
                ? mono("还没有断点；F9 或点行号槽添加")
                : bps.map((row) =>
                    e(
                      React.Fragment,
                      { key: row.pending === true ? "p:" + row.file + ":" + row.line : row.num },
                      e(
                        "div",
                        {
                          className: "d32-bp-row" + (row.enabled === false ? " off" : ""),
                          onDoubleClick: row.pending === true ? undefined : () => setBpEdit({ num: row.num, condition: row.condition, hit: String(row.hitIgnore) }),
                          onContextMenu: (event) => {
                            event.preventDefault();
                            setBpMenu({ x: event.clientX, y: event.clientY, row: row });
                          },
                        },
                        e("input", {
                          type: "checkbox",
                          checked: row.enabled !== false,
                          onChange: () => toggleBreakpoint(row.num, row.enabled === false, row),
                          title: row.enabled === false ? "启用这个断点" : "禁用这个断点",
                        }),
                        e("span", { className: "d32-bp-dot-inline" + (row.enabled === false ? " off" : ""), title: row.pending === true ? "待应用断点（开始调试后生效）" : row.type }),
                        e(
                          "button",
                          { type: "button", className: "d32-dbg-link d32-bp-loc", onClick: () => { if (row.line > 0) openLocation(row.loc); }, title: row.loc || row.what || row.type },
                          row.line > 0 ? String(row.file).split(/[\/]/u).pop() + ":" + row.line : (row.expr || row.what || row.type),
                        ),
                        row.pending === true ? e("span", { className: "d32-bp-badge", title: "开始调试后自动应用" }, "待应用") : null,
                        row.condition !== "" ? e("span", { className: "d32-bp-badge", title: "条件：" + row.condition }, "ƒ " + row.condition) : null,
                        row.hitIgnore > 0 ? e("span", { className: "d32-bp-badge", title: "忽略前 " + row.hitIgnore + " 次" }, "↷ " + row.hitIgnore) : null,
                        row.hits > 0 ? e("span", { className: "d32-bp-hits", title: "已命中 " + row.hits + " 次" }, String(row.hits) + "×") : null,
                        row.pending === true ? null : e("button", { type: "button", className: "d32-bp-edit-btn", title: "编辑条件 / 命中次数", onClick: () => setBpEdit({ num: row.num, condition: row.condition, hit: String(row.hitIgnore) }) }, e("span", { className: "codicon codicon-edit" })),
                        e("button", { type: "button", className: "d32-bp-remove", title: "删除断点", onClick: () => removeBreakpoint(row.num, row) }, "×"),
                      ),
                      bpEdit !== null && row.pending !== true && bpEdit.num === row.num
                        ? e(
                            "div",
                            { className: "d32-bp-edit" },
                            e("input", { className: "d32-wave-input", value: bpEdit.condition, placeholder: "条件 i==5", onChange: (event) => setBpEdit({ ...bpEdit, condition: event.target.value }), title: "C 条件表达式，空表示无条件" }),
                            e("input", { className: "d32-wave-input", value: bpEdit.hit, placeholder: "忽略次数", onChange: (event) => setBpEdit({ ...bpEdit, hit: event.target.value.replace(/[^0-9]/gu, "") }), title: "忽略前 N 次命中" }),
                            mini("保存", async () => { await saveBreakpoint(row.num, bpEdit.condition, Number(bpEdit.hit) || 0); setBpEdit(null); }),
                            mini("取消", () => setBpEdit(null)),
                          )
                        : null,
                    ),
                  ),
            ),
            bpAdding ? e(
              React.Fragment,
              { key: "bpa" },
              e(
                "div",
                { className: "d32-bp-add" },
                e("input", {
                  className: "d32-wave-input",
                  value: bpInput,
                  placeholder: "main.c:62",
                  onChange: (event) => setBpInput(event.target.value),
                  onKeyDown: (event) => {
                    if (event.key !== "Enter") return;
                    event.preventDefault();
                    const loc = bpInput.trim();
                    if (loc === "") return;
                    callApi("POST", "debug/breakpoints", { action: "add", location: loc, condition: bpCond.trim(), hitCount: /^[0-9]+$/u.test(bpHit.trim()) ? Number(bpHit.trim()) : 0 }).then((result) => {
                      setBpInput("");
                      if (result.ok !== true) { setStatus("打断点失败：" + String(result.error ?? "")); return; }
                      setBpCond("");
                      setBpHit("");
                      setBpAdding(false);
                      refreshBps();
                    });
                  },
                }),
                e("input", { className: "d32-wave-input d32-bp-cond", value: bpCond, placeholder: "条件 i==5", onChange: (event) => setBpCond(event.target.value), title: "条件断点：C 表达式，空表示无条件" }),
                e("input", { className: "d32-wave-input d32-bp-hit", value: bpHit, placeholder: "次数", onChange: (event) => setBpHit(event.target.value.replace(/[^0-9]/gu, "")), title: "命中次数：忽略前 N 次，从第 N+1 次开始停" }),
                mini("添加", async () => {
                  const loc = bpInput.trim();
                  if (loc === "") return;
                  const result = await callApi("POST", "debug/breakpoints", {
                    action: "add",
                    location: loc,
                    condition: bpCond.trim(),
                    hitCount: /^[0-9]+$/u.test(bpHit.trim()) ? Number(bpHit.trim()) : 0,
                  });
                  setBpInput("");
                  if (result.ok !== true) { setStatus("打断点失败：" + String(result.error ?? "")); return; }
                  setBpCond("");
                  setBpHit("");
                  setBpAdding(false);
                  refreshBps();
                }),
                mini("全删", () => gdb(["-break-delete"]).then(refreshBps)),
              ),
              e(
                "div",
                { className: "d32-bp-add" },
                e("input", {
                  className: "d32-wave-input d32-watch-expr",
                  value: watchExpr,
                  placeholder: "观察点变量",
                  onChange: (event) => setWatchExpr(event.target.value),
                }),
                e("select", { className: "d32-wave-select d32-watch-kind", value: watchKind, onChange: (event) => setWatchKind(event.target.value) },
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
            ) : null,
          ],
        ),
        e(
          TreeSection,
          { key: "regs", id: "regs", projectDir: projectDir, title: "寄存器", icon: "chip", count: regs.values.length, defaultOpen: false, actions: mini("刷新", refreshRegs) },
          [
            regs.values.length === 0
              ? mono("目标停住后刷新")
              : e(
                  "div",
                  { className: "d32-vars" },
                  regs.values
                    .map((item) => ({ name: regs.names[item.number] || "#" + String(item.number), value: item.value, number: item.number }))
                    .filter((item) => /^(r\d+|sp|lr|pc|xpsr|cpsr)$/iu.test(item.name))
                    .map((item) =>
                      e(
                        "div",
                        { key: item.number, className: "d32-var-row" },
                        e("span", { className: "d32-var-name" }, item.name),
                        e("span", { className: "d32-var-eq" }, " = "),
                        e("span", { className: "d32-var-value" }, item.value),
                      ),
                    ),
                ),
          ],
        ),
        e(
          TreeSection,
          {
            key: "svd",
            id: "svd",
            projectDir: projectDir,
            title: "外设树",
            hint: "目标停住后自动读取；展开外设即刷新",
            icon: "circuit-board",
            count: svd.tree === null ? 0 : (svd.tree.peripherals ?? []).length,
            defaultOpen: false,
            actions: mini("刷新", () => { void loadSvd(); if (refreshSvdValuesRef.current !== null) void refreshSvdValuesRef.current(); }),
          },
          [
            svd.note !== "" ? mono(svd.note) : null,
            svd.tree !== null && (svd.tree.peripherals ?? []).length === 0
              ? mono("（没有可显示的外设）")
              : null,
            svd.tree === null
              ? null
              : e(
                  "div",
                  { className: "d32-dbg-list" },
                  ...(svd.tree.peripherals ?? []).reduce((nodes, per) => {
                    nodes.push(
                      e(
                        "button",
                        {
                          key: "p-" + per.name,
                          type: "button",
                          className: "d32-svd-row",
                          onClick: () => {
                            const opening = svd.open !== per.name;
                            setSvd((prev) => ({ ...prev, open: opening ? per.name : "", reg: "", fields: [] }));
                            if (opening) void readSvdPeripheral(per);
                          },
                          title: "展开 " + per.name,
                        },
                        e("span", null, (svd.open === per.name ? "▾ " : "▸ ") + per.name),
                        e("span", { className: "d32-svd-addr" }, "0x" + Number(per.baseAddress).toString(16).toUpperCase()),
                      ),
                    );
                    if (svd.open !== per.name) return nodes;
                    const registers = (per.registers ?? []).slice(0, 40);
                    if (registers.length === 0) {
                      nodes.push(mono("（这个外设没有寄存器）", "none-" + per.name));
                      return nodes;
                    }
                    registers.forEach((reg) => {
                      const key = String(per.name) + "/" + String(reg.name);
                      const shown = svdValueOf(per, reg);
                      nodes.push(
                        e(
                          "button",
                          {
                            key: "r-" + key,
                            type: "button",
                            className: "d32-svd-row reg",
                            onClick: () => {
                              const opening = svd.reg !== reg.name;
                              setSvd((prev) => ({ ...prev, reg: opening ? reg.name : "", fields: opening ? (reg.fields ?? []) : [] }));
                              if (opening) void readSvdRegister(per, reg);
                            },
                            title: reg.name + " @ 0x" + Number(reg.address).toString(16).toUpperCase() + "；目标停住后自动读",
                          },
                          e("span", null, (svd.reg === reg.name ? "▾ " : "▸ ") + reg.name),
                          e("span", { className: "d32-svd-val" }, shown),
                          e("span", { className: "d32-svd-addr" }, "0x" + Number(reg.address).toString(16).toUpperCase()),
                        ),
                      );
                      if (svd.reg !== reg.name) return;
                      const fields = (reg.fields ?? []).slice(0, 32);
                      if (fields.length === 0) {
                        nodes.push(mono("（这个寄存器没有位域）", "fields-" + key));
                        return;
                      }
                      nodes.push(
                        e(
                          "div",
                          { key: "f-" + key, className: "d32-svd-fields" },
                          fields.map((field) =>
                            e(
                              "div",
                              { key: field.name, className: "d32-svd-row field" },
                              e("span", null, field.name),
                              e("span", { className: "d32-svd-field-val" }, svdFieldValue(per, reg, field) === "" ? "—" : svdFieldValue(per, reg, field)),
                              e("span", { className: "d32-svd-addr" }, "bit " + String(field.bitOffset) + ":" + String(Number(field.bitOffset) + Number(field.bitWidth) - 1)),
                            ),
                          ),
                        ),
                      );
                    });
                    return nodes;
                  }, []),
                ),
          ],
        ),
        bpMenu === null ? null : e(
          "div",
          { className: "d32-dbg-menu", style: { left: bpMenu.x + "px", top: bpMenu.y + "px" } },
          bpMenu.row.pending === true ? e("div", { className: "d32-dbg-menu-note" }, "待应用断点") : e("button", {
            type: "button",
            className: "d32-dbg-menu-item",
            onClick: () => {
              setBpEdit({ num: bpMenu.row.num, condition: bpMenu.row.condition, hit: String(bpMenu.row.hitIgnore) });
              setBpMenu(null);
            },
          }, "编辑条件 / 命中次数"),
          e("button", {
            type: "button",
            className: "d32-dbg-menu-item",
            onClick: () => {
              void toggleBreakpoint(bpMenu.row.num, bpMenu.row.enabled === false, bpMenu.row);
              setBpMenu(null);
            },
          }, bpMenu.row.enabled === false ? "启用断点" : "禁用断点"),
          e("button", {
            type: "button",
            className: "d32-dbg-menu-item",
            onClick: () => {
              void removeBreakpoint(bpMenu.row.num, bpMenu.row);
              setBpMenu(null);
            },
          }, "删除断点"),
          e("button", {
            type: "button",
            className: "d32-dbg-menu-item",
            onClick: () => {
              void gdb(["-break-delete"]).then(refreshBps);
              setBpMenu(null);
            },
          }, "删除全部断点"),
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
        if (path === "flash") {
          const wasActive = typeof window !== "undefined" && !/未连接调试会话|调试已停止/u.test(String(window.__d32DebugStatus ?? ""));
          await callApi("POST", "debug/stop", {});
          if (wasActive && typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("d32-debug-event", { detail: { cmd: "stop" } }));
          }
        }
        const result = await callApi("POST", path, body);
        setBusy("");
        if (!result.ok) {
          setNote(result.error);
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
          { key: key, type: "button", disabled: disabled, onClick: onClick, className: "d32-build-btn" },
          label,
        );
      return e(
        "div",
        { style: { padding: "0", fontSize: "12px" } },
        e(
          "div",
          { style: { display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: "6px" } },
          button("build", "构建", () => run("build", { projectDir: projectDir }, "构建")),
          button("debug", "调试", () => {
            /* 走 DebugPage 的 start 流程：开会话后按 S410 自动跑到 main（没有断点时）。
               直接 POST 只会把目标停在 Reset_Handler，面板刷新也读不到有效变量。 */
            setNote("");
            setErrors([]);
            if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent("d32-debug-event", { detail: { cmd: "start" } }));
          }),
          button("flash", "烧录", () => run("flash", { projectDir: projectDir }, "烧录")),
        ),
        note === "" ? null : e("div", { style: { padding: "3px 0 0", opacity: 0.75 } }, note),
        errors.length === 0 ? null : e("div", { style: { padding: "2px 0 0", opacity: 0.85, fontFamily: "ui-monospace, monospace", whiteSpace: "pre-wrap" } }, errors.join("\n")),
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
      const state = usePolling("watch", "watch", null, intervalMs);
      return { watch: state.value, error: state.error, reload: state.reload };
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
      const state = usePolling("clocks", "clocks", null, intervalMs, projectDir);
      return { clocks: state.value, error: state.error, reload: state.reload };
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
      const state = usePolling("artifacts", "artifacts", null, intervalMs, projectDir);
      return { artifacts: state.value, error: state.error, reload: state.reload };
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
    function useProbeInfo(intervalMs, projectDir) {
      const [info, setInfo] = useState(null);
      const [error, setError] = useState("");
      const [tick, setTick] = useState(0);
      useEffect(() => {
        let alive = true;
        const load = async () => {
          const query = projectDir === "" ? "" : "?projectDir=" + encodeURIComponent(projectDir);
          const result = await callApi("GET", "probe-info" + query);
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
      }, [intervalMs, tick, projectDir]);
      return { info: info, error: error, reload: () => setTick((n) => n + 1) };
    }

    /** 探针卡片：默认只给「名称 + 序列号 + 位置」，VID/PID 与 interface 收进「详情」。 */
    function ProbeCard(props) {
      const projectDir = typeof props.projectDir === "string" ? props.projectDir : "";
      const state = useProbeInfo(30_000, projectDir);
      const [showDetail, setShowDetail] = useState(false);
      const [selecting, setSelecting] = useState(false);
      const [selectError, setSelectError] = useState("");
      const [menuOpen, setMenuOpen] = useState(false);
      const [activeIndex, setActiveIndex] = useState(0);
      const [menuRect, setMenuRect] = useState(null);
      const selectRef = React.useRef(null);
      const triggerRef = React.useRef(null);
      const info = state.info;
      const selection = info?.selection ?? { mode: "auto", key: "", label: "", selectedKey: "", error: "" };
      const probes = Array.isArray(info?.probes) ? info.probes : [];
      const probeName = (probe) => {
        const raw = String(probe?.label ?? "探针");
        const cut = raw.indexOf("（");
        return cut < 0 ? raw : raw.slice(0, cut);
      };
      const probeDetail = (probe) =>
        String(probe?.serial ?? "") !== "" ? String(probe.serial) : String(probe?.location ?? "");
      const optionLabel = (probe) => {
        const detail = probeDetail(probe);
        return probeName(probe) + (detail === "" ? "" : " · " + detail);
      };
      const options = [
        {
          value: "",
          label:
            "自动选择" +
            (selection.mode === "auto" && selection.selectedKey !== "" && info?.probe
              ? "（当前：" + probeName(info.probe) + "）"
              : ""),
          short:
            "自动选择" +
            (selection.mode === "auto" && info?.probe ? " · " + probeName(info.probe) : ""),
        },
      ];
      if (selection.key !== "" && !probes.some((probe) => probe.key === selection.key)) {
        options.push({
          value: selection.key,
          label: (selection.label || selection.key) + "（不在线）",
          short: (selection.label || selection.key) + "（不在线）",
        });
      }
      probes.forEach((probe, index) => {
        options.push({
          value: probe.key ?? "",
          label: optionLabel(probe),
          short: optionLabel(probe),
          key: probe.key ?? "probe-" + index,
        });
      });
      const currentOption = options.find((option) => option.value === selection.key) ?? options[0];
      const canOpen = info !== null && !selecting && projectDir !== "";
      const openMenu = () => {
        if (!canOpen) return;
        setActiveIndex(Math.max(0, options.findIndex((option) => option.value === selection.key)));
        const trigger = triggerRef.current;
        if (trigger !== null) {
          const rect = trigger.getBoundingClientRect();
          setMenuRect({
            left: Math.round(rect.left),
            top: Math.round(rect.bottom + 4),
            width: Math.max(Math.round(rect.width), 300),
            maxHeight: Math.max(120, Math.min(260, Math.round(window.innerHeight - rect.bottom - 12))),
          });
        }
        setMenuOpen(true);
      };
      const chooseProbe = async (key, option) => {
        setMenuOpen(false);
        if (key === selection.key) return;
        const picked = probes.find((item) => item.key === key);
        setSelecting(true);
        setSelectError("");
        const result = await callApi("POST", "probe-select", {
          projectDir: projectDir,
          key: key,
          label: picked ? String(picked.label ?? "") : "",
        });
        if (!result.ok) {
          setSelectError(result.error || "保存探针选择失败");
        } else {
          state.reload();
        }
        setSelecting(false);
      };
      const onSelectKeyDown = (event) => {
        if (event.key === "Escape") {
          if (menuOpen) {
            event.preventDefault();
            setMenuOpen(false);
          }
          return;
        }
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          if (!menuOpen) {
            openMenu();
            return;
          }
          const step = event.key === "ArrowDown" ? 1 : -1;
          setActiveIndex((index) => (index + step + options.length) % options.length);
          return;
        }
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          if (!menuOpen) {
            openMenu();
            return;
          }
          const option = options[activeIndex];
          if (option !== undefined) void chooseProbe(option.value, option);
        }
      };
      useEffect(() => {
        if (!menuOpen) return undefined;
        const onPointerDown = (event) => {
          if (selectRef.current !== null && !selectRef.current.contains(event.target)) {
            setMenuOpen(false);
          }
        };
        document.addEventListener("pointerdown", onPointerDown, true);
        const onScroll = (event) => {
          if (selectRef.current !== null && selectRef.current.contains(event.target)) return;
          setMenuOpen(false);
        };
        const onResize = () => setMenuOpen(false);
        window.addEventListener("scroll", onScroll, true);
        window.addEventListener("resize", onResize);
        return () => {
          document.removeEventListener("pointerdown", onPointerDown, true);
          window.removeEventListener("scroll", onScroll, true);
          window.removeEventListener("resize", onResize);
        };
      }, [menuOpen]);
      useEffect(() => {
        if (projectDir === "") setMenuOpen(false);
      }, [projectDir]);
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
              : info.probe === null || info.probe === undefined
                ? e("div", { style: { fontSize: "12px", color: "var(--d32-warn)" } }, info.selection?.error || "当前选择的探针不可用，请重新选择或改为自动选择。")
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
        e(
          "div",
          { style: { display: "flex", alignItems: "center", gap: "8px", fontSize: "12px" } },
          e("label", { htmlFor: "dsh-stm32-probe-select", style: { flex: "0 0 64px", opacity: 0.65 } }, "探针选择"),
          e(
            "div",
            {
              ref: selectRef,
              className: "d32-probe-select",
              onKeyDown: onSelectKeyDown,
            },
            e(
              "button",
              {
                type: "button",
                id: "dsh-stm32-probe-select",
                ref: triggerRef,
                className: "d32-probe-select-trigger",
                "aria-haspopup": "listbox",
                "aria-expanded": menuOpen ? "true" : "false",
                "aria-controls": menuOpen ? "dsh-stm32-probe-select-menu" : undefined,
                disabled: !canOpen,
                onClick: () => {
                  if (menuOpen) setMenuOpen(false);
                  else openMenu();
                },
                title:
                  projectDir === ""
                    ? "先打开工程后再选择探针（选择按工程保存）"
                    : "按工程保存：该工程的烧录、调试、寄存器和 Monitor 操作都使用这里选择的探针",
              },
              e("span", { className: "d32-probe-select-value" }, selecting ? "保存中…" : (currentOption?.short ?? "自动选择")),
              icon("chevron-down", { className: "codicon d32-probe-select-caret" }),
            ),
            menuOpen
              ? e(
                  "div",
                  {
                    id: "dsh-stm32-probe-select-menu",
                    className: "d32-probe-select-menu",
                    role: "listbox",
                    "aria-label": "探针选择",
                    style:
                      menuRect === null
                        ? undefined
                        : { left: menuRect.left + "px", top: menuRect.top + "px", width: menuRect.width + "px", maxHeight: menuRect.maxHeight + "px" },
                  },
                  options.map((option, index) =>
                    e(
                      "button",
                      {
                        key: option.key ?? "probe-option-" + index,
                        type: "button",
                        role: "option",
                        "aria-selected": option.value === selection.key ? "true" : "false",
                        "data-active": index === activeIndex ? "1" : "0",
                        className: "d32-probe-select-option",
                        title: option.label,
                        onMouseEnter: () => setActiveIndex(index),
                        onClick: () => void chooseProbe(option.value, option),
                      },
                      e(
                        "span",
                        { className: "d32-probe-select-check", "aria-hidden": "true" },
                        option.value === selection.key ? icon("check") : null,
                      ),
                      e("span", { className: "d32-probe-select-option-text" }, option.label),
                    ),
                  ),
                )
              : null,
          ),
        ),
        projectDir === ""
          ? e("div", { style: { fontSize: "11px", opacity: 0.55 } }, "探针选择按工程保存；先打开工程后可切换。")
          : null,
        selection.key !== "" && selection.error !== ""
          ? e("div", { style: { fontSize: "12px", color: "var(--d32-warn)" } }, selection.error)
          : null,
        selecting ? e("div", { style: { fontSize: "12px", opacity: 0.7 } }, "保存探针选择…") : null,
        selectError !== "" ? e("div", { style: { fontSize: "12px", color: "var(--d32-err)" } }, selectError) : null,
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
    /* 通道数补洞（S358）：SSE 的 meta 在首帧之前发出，刚启动的泵还没解出帧，
       channels 会是 0；客户端若只认 meta，就会永远按 0 通道画空图。这里用
       服务端随批下发的 channels，或退而用首帧列数补一次。 */
    function inferWaveChannels(payload, current) {
      const reported = Number(payload !== null && typeof payload === "object" ? payload.channels : NaN);
      const declared = Number.isFinite(reported) && reported > 0 ? Math.round(reported) : 0;
      const known = Math.round(Number(current) || 0);
      const base = declared || known;
      const frames = Array.isArray(payload?.frames) ? payload.frames : [];
      const widths = frames
        .filter((row) => Array.isArray(row) && row.length >= 2)
        .map((row) => row.length - 1);
      const firstWidth = widths[0] ?? 0;
      /* 首帧列数只能「补低」不能「压高」：meta/旧状态把 8 通道误报成 1 时，
         继续相信旧值会把整批 9 列帧全判成脏帧；反过来 batch 里夹着几行
         状态文本时，不能把已经确认的 8 通道降成 3。 */
      if (firstWidth > 0 && widths.every((width) => width === firstWidth) && firstWidth > base) return firstWidth;
      return base;
    }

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
    
    /* SPP 在系统里是一个虚拟串口，服务端把它的字节并进 serial 桶（S366）。
       界面来源仍显示 bt/spp，但流、清空、重置都必须走 serial，否则图表永远是空的。 */
    function waveStreamSource(cfg) {
      const source = cfg?.source === "rtt" ? "rtt" : cfg?.source === "bt" ? "bt" : cfg?.source === "wifi" ? "wifi" : "serial";
      return source === "bt" && cfg?.btMode !== "ble" ? "serial" : source;
    }

    function useWaveStream(options) {
      /* 帧数据不进 React state：每批只改这个 ref，React 只管计数（S319）。 */
      const dataRef = React.useRef({ list: [], version: 0 });
      const streamKeyRef = React.useRef("");
      const active = options.active === true;
      const source = options.source === "rtt" ? "rtt" : options.source === "bt" ? "bt" : options.source === "wifi" ? "wifi" : "serial";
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
      /* UI 计数/末行与诊断时间戳不必跟 60fps；数据本身仍每帧进 ref。 */
      const uiFlushAtRef = React.useRef(0);
      const diagAtRef = React.useRef(0);
      const diagProtoRef = React.useRef("");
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
        const streamKey = String(source) + "|" + String(protocol ?? "");
        const sameStream = streamKeyRef.current === streamKey;
        streamKeyRef.current = streamKey;
        /* 只有换源/换协议才清本地帧；切页、改 dt 只是重连，保留历史并按 resumeAt 增量补齐。 */
        const lastT = sameStream && dataRef.current.list.length > 0
          ? Number(dataRef.current.list[dataRef.current.list.length - 1][0])
          : 0;
        const resumeAt = Number.isFinite(lastT) && lastT > 0 ? lastT : 0;
        if (sameStream) {
          setCount(dataRef.current.list.length);
          setLastRow(dataRef.current.list.length === 0 ? null : dataRef.current.list[dataRef.current.list.length - 1]);
        } else {
          dataRef.current = { list: [], version: dataRef.current.version + 1 };
          setCount(0);
          setLastRow(null);
          setDropped(0);
          channelsRef.current = 0;
          setChannelCount(0);
        }
        pendingRef.current = [];
        rateRef.current = { at: Date.now(), frames: 0 };
        setRate(0);
        const accept = (payload) => {
          if (payload === null || typeof payload !== "object") return;
          if (payload.type === "meta") {
            setPumpError(typeof payload.pumpError === "string" ? payload.pumpError : "");
            setPumpState({ pumping: payload.pumping === true, offset: Number(payload.offset) || 0 });
            const metaChannels = Number(payload.channels) || 0;
            /* 重连时泵可能还没解出帧，meta 会报 0；不能拿 0 覆盖已经确认的 8 通道，
               否则 backfill 的 8 列帧没有通道可画，首屏会空到下一批 batch 到达。 */
            if (metaChannels > 0) channelsRef.current = metaChannels;
            const metaProtocol = typeof payload.protocol === "string" ? payload.protocol : "";
            diagAtRef.current = Date.now();
            diagProtoRef.current = metaProtocol;
            setDiag((previous) => ({ serverProtocol: metaProtocol || previous.serverProtocol, down: previous.down, lastAt: diagAtRef.current }));
            lastTimeRef.current = resumeAt > 0 ? resumeAt : null;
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
            const limit = Math.max(100, Math.round(Number(capacityRef.current) || 50000));
            const overflow = previous.length + clean.length - limit;
            if (overflow > 0) {
              if (overflow >= previous.length) previous.length = 0;
              else previous.splice(0, overflow);
            }
            const firstBackfill = clean.length > limit ? clean.length - limit : 0;
            for (let i = firstBackfill; i < clean.length; i += 1) previous.push(clean[i]);
            dataRef.current = { list: previous, version: dataRef.current.version + 1 };
            uiFlushAtRef.current = Date.now();
            setCount(previous.length);
            setChannelCount(Number(payload.channels) || channelsRef.current);
            return;
          }
          if (payload.type !== "batch") return;
          const batchProtocol = typeof payload.protocol === "string" ? payload.protocol : null;
          const batchNow = Date.now();
          if (batchProtocol !== null && batchProtocol !== diagProtoRef.current) {
            diagProtoRef.current = batchProtocol;
            diagAtRef.current = batchNow;
            setDiag((previous) => ({ serverProtocol: batchProtocol, down: previous.down, lastAt: batchNow }));
          } else if (batchNow - diagAtRef.current >= 500) {
            diagAtRef.current = batchNow;
            setDiag((previous) => ({ serverProtocol: previous.serverProtocol, down: previous.down, lastAt: batchNow }));
          }
          if (Array.isArray(payload.lines)) pendingLinesRef.current = pendingLinesRef.current.concat(payload.lines.map((item) => String(item)));
          if (Array.isArray(payload.frames) !== true) return;
          if (pausedRef.current) return;
          const channelHint = inferWaveChannels(payload, channelsRef.current);
          if (channelHint > 0 && channelHint !== channelsRef.current) {
            channelsRef.current = channelHint;
            setChannelCount(channelHint);
          }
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
          const queue = frameQueueRef.current;
          for (const row of incoming) queue.push(row);
          if (queue.length > 20000) queue.splice(0, queue.length - 20000);
          frameQueueRef.current = queue;
          if (drainRef.current === 0) {
            const drain = () => {
              drainRef.current = 0;
              const batch = frameQueueRef.current;
              frameQueueRef.current = [];
              if (batch.length === 0) return;
              const limit = Math.max(100, Math.round(Number(capacityRef.current) || 50000));
              const previous = dataRef.current.list;
              const overflow = previous.length + batch.length - limit;
              if (overflow > 0) {
                if (overflow >= previous.length) previous.length = 0;
                else previous.splice(0, overflow);
              }
              const firstFrame = batch.length > limit ? batch.length - limit : 0;
              for (let i = firstFrame; i < batch.length; i += 1) previous.push(batch[i]);
              dataRef.current = { list: previous, version: dataRef.current.version + 1 };
              const uiNow = Date.now();
              if (uiNow - uiFlushAtRef.current >= 200 || previous.length === 0) {
                uiFlushAtRef.current = uiNow;
                setCount(previous.length);
                setLastRow(previous.length === 0 ? null : previous[previous.length - 1]);
              }
            };
            drainRef.current = typeof window.requestAnimationFrame === "function" ? window.requestAnimationFrame(drain) : window.setTimeout(drain, 33);
          }
        };
        /* 换源/换协议时在上面清本地帧并重算通道；仅重连不动历史（S417）。 */
        rateRef.current = { at: Date.now(), frames: 0 };
        const run = async () => {
          while (alive) {
          try {
            const url = apiUrl(withSessionParam("wave/stream?source=" + encodeURIComponent(source) + "&protocol=" + encodeURIComponent(protocol) + "&dt=" + String(dt) + (resumeAt > 0 ? "&since=" + String(resumeAt) : "")));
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
        uiFlushAtRef.current = 0;
        setCount(0);
        setLastRow(null);
        rateRef.current = { at: Date.now(), frames: 0 };
        setRate(0);
        callApi("POST", "wave/reset", { source: source });
      }, [source]);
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
      const [bleLink, setBleLink] = useState({ ok: false, services: [], note: "", busy: false });
      const [bleScanning, setBleScanning] = useState(false);
      const bleScanTimerRef = React.useRef(null);
      const bleScanAliveRef = React.useRef(true);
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
      /* 开着的串口才是真实来源：把端口回填到下拉，别让人以为还停在旧端口。 */
      React.useEffect(() => {
        if (serial === null || serial.open !== true) return;
        const port = String(serial.port ?? "").trim();
        if (port !== "" && port !== String(cfg.port ?? "").trim()) patch({ port: port });
      }, [serial, cfg.port]);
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
      /* BLE 模块没有虚拟串口：开一轮 20 秒的实时扫描，发现一个就显示一个（S367）。 */
      const scanBle = async () => {
        if (bleScanning === true || bleScanTimerRef.current !== null) return;
        setBleScanning(true);
        setBleDevices([]);
        setNote("扫描中… 0 个");
        const started = await callApi("POST", "bluetooth/ble/scan/start", { seconds: 20 });
        if (bleScanAliveRef.current !== true) return;
        if (!started.ok) {
          setBleScanning(false);
          setNote(started.error);
          return;
        }
        const deadline = Date.now() + 30000;
        const stopPolling = () => {
          if (bleScanTimerRef.current !== null) {
            window.clearTimeout(bleScanTimerRef.current);
            bleScanTimerRef.current = null;
          }
        };
        const poll = async () => {
          const result = await callApi("GET", "bluetooth/ble/scan/status");
          if (bleScanAliveRef.current !== true) return;
          if (!result.ok) {
            stopPolling();
            setBleScanning(false);
            setNote(result.error);
            return;
          }
          const payload = result.value?.bluetoothBle;
          const list = Array.isArray(payload?.devices) ? payload.devices : [];
          setBleDevices(list);
          if (payload?.running === true && Date.now() <= deadline) {
            setNote("扫描中… " + String(list.length) + " 个");
            bleScanTimerRef.current = window.setTimeout(() => { void poll(); }, 300);
            return;
          }
          stopPolling();
          setBleScanning(false);
          setNote(
            list.length === 0
              ? "20 秒内没收到任何 BLE 广播。"
              : "BLE 设备 " + String(list.length) + " 个（按信号强度排序）",
          );
          if (String(cfg.bleAddress ?? "").trim() === "" && list.length > 0) patch({ bleAddress: String(list[0].address ?? "") });
        };
        bleScanTimerRef.current = window.setTimeout(() => { void poll(); }, 0);
      };
      useEffect(() => {
        bleScanAliveRef.current = true;
        return () => {
          bleScanAliveRef.current = false;
          if (bleScanTimerRef.current !== null) {
            window.clearTimeout(bleScanTimerRef.current);
            bleScanTimerRef.current = null;
          }
          void callApi("POST", "bluetooth/ble/scan/stop", {});
        };
      }, []);
      /* 连接/断开分开（S366）：选设备只记地址，点「连接」才真正连；已连接后同一个按钮变成「断开」。 */
      const linkBle = async (address) => {
        const target = String(address ?? "").trim();
        if (target === "") {
          setBleLink({ ok: false, services: [], note: "先选一个 BLE 设备。", busy: false });
          return;
        }
        setBleLink({ ok: false, services: [], busy: true, note: "正在连接 " + target + " …" });
        const result = await callApi("POST", "bluetooth/ble/connect", { address: target });
        if (!result.ok) {
          setBleLink({ ok: false, services: [], busy: false, note: result.error });
          return;
        }
        const payload = result.value?.bluetoothBle;
        const services = payload?.services ?? [];
        setBleLink({
          ok: payload?.ok === true,
          services: services,
          subscribed: payload?.subscribed ?? [],
          busy: false,
          note: payload?.ok === true
            ? "已连接：服务 " + String(services.length) + " 个，已订阅 " + String((payload?.subscribed ?? []).length) + " 个通知"
            : String(payload?.message ?? "连接失败"),
        });
        if (payload?.ok === true) patch({ source: "bt", btMode: "ble" });
      };
      const unlinkBle = async () => {
        setBleLink((previous) => Object.assign({}, previous, { busy: true, note: "正在断开…" }));
        const result = await callApi("POST", "bluetooth/ble/disconnect", {});
        const payload = result.value?.bluetoothBle;
        if (!result.ok || payload?.ok !== true) {
          setBleLink((previous) =>
            Object.assign({}, previous, {
              busy: false,
              note: result.ok ? String(payload?.message ?? "断开失败") : result.error,
            }),
          );
          return;
        }
        setBleLink({ ok: false, services: [], note: "已断开", busy: false });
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
      /* BLE 状态回收（S366）：刷新页面后还连着时，按钮应该直接是「断开」。 */
      useEffect(() => {
        if (cfg.source !== "bt" || btMode !== "ble") return;
        let alive = true;
        void callApi("GET", "bluetooth/ble/status").then((result) => {
          if (!alive) return;
          const payload = result.value?.bluetoothBle;
          const status = payload?.status;
          if (result.ok && payload?.ok === true && status?.running === true) {
            setBleLink((previous) =>
              Object.assign({}, previous, {
                ok: true,
                busy: false,
                note: "已连接：服务 " + String(status.services ?? 0) + " 个，已订阅 " + String(status.subscribed ?? 0) + " 个通知",
              }),
            );
          } else if (result.ok && payload?.ok === true && status?.running === false) {
            setBleLink((previous) => Object.assign({}, previous, { ok: false, busy: false }));
          }
        });
        return () => {
          alive = false;
        };
      }, [cfg.source, btMode]);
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
                    disabled: bleLink.ok === true || bleLink.busy === true,
                    onChange: (event) => patch({ bleAddress: String(event.target.value) }),
                    title: bleLink.ok === true ? "已连接，先断开再换设备" : "扫到的 BLE 设备（按信号强度排序）",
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
                disabled: btMode === "ble" && bleScanning === true,
                title: btMode === "spp" ? "扫描已配对的经典蓝牙虚拟串口" : "扫 20 秒 BLE 广播，发现一个显示一个",
              },
              btMode === "ble" && bleScanning === true ? "扫描中…" : "扫描",
            ),
          ),
        ),
        btMode === "spp"
          ? e(
              "div",
              { key: "bt-port-row", className: "d32-wave-row" },
              e("button", { type: "button", className: "d32-wave-btn", onClick: openSerial, title: "按当前参数打开蓝牙虚拟串口" }, "打开"),
              e("button", { type: "button", className: "d32-wave-btn", onClick: closeSerial, disabled: !open, title: "关闭当前串口" }, "关闭"),
              e("span", { className: "d32-wave-hint" }, open ? String(serial.port) + " 已开" : "未打开"),
            )
          : e(
              "div",
              { key: "bt-link-row", className: "d32-wave-row" },
              e(
                "button",
                {
                  type: "button",
                  className: "d32-wave-btn",
                  onClick: () => {
                    if (bleLink.ok === true) void unlinkBle();
                    else void linkBle(cfg.bleAddress);
                  },
                  disabled: bleLink.busy === true || (bleLink.ok !== true && String(cfg.bleAddress).trim() === ""),
                  title: bleLink.ok === true ? "断开当前 BLE 连接" : "连接选中的 BLE 设备",
                },
                bleLink.busy === true ? (bleLink.ok === true ? "断开中…" : "连接中…") : bleLink.ok === true ? "断开" : "连接",
              ),
              e("span", { className: "d32-wave-hint" }, bleLink.busy === true ? "处理中…" : bleLink.ok === true ? "已连接" : "未连接"),
            ),
        btMode === "spp"
          ? e(
              "div",
              { className: "d32-wave-hint", key: "bt-hint" },
              "经典蓝牙：先在 Windows 设置里配对，配对后会多出一个虚拟串口；选好后点「打开」，用完点「关闭」。波特率对 SPP 不生效。",
            )
          : null,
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
      let kept = rows;
      let removed = 0;
      for (let i = 0; i < rows.length; i += 1) {
        const row = rows[i];
        const proto = typeof row.proto === "string" ? row.proto : protocol;
        if (proto === protocol) continue;
        kept = [];
        for (let j = 0; j < i; j += 1) kept.push(rows[j]);
        for (; i < rows.length; i += 1) {
          const current = rows[i];
          const currentProto = typeof current.proto === "string" ? current.proto : protocol;
          if (currentProto === protocol) kept.push(current);
          else removed += 1;
        }
        break;
      }
      if (kept.length === 0) return { rows: [], removed: removed, gaps: 0, shiftedTo: 0 };
      const step = waveStepOf(kept);
      if (!(step > 0)) return { rows: kept, removed: removed, gaps: 0, shiftedTo: 0 };
      const limit = step * limitFactor;
      let out = null;
      let shift = 0;
      let gaps = 0;
      let previous = Number(kept[0][0]);
      for (let i = 1; i < kept.length; i += 1) {
        const row = kept[i];
        if (row === undefined) continue;
        const raw = Number(row[0]);
        if (raw - previous > limit) {
          shift += raw - previous - step;
          gaps += 1;
          if (out === null) out = kept.slice(0, i);
        }
        previous = raw;
        if (shift === 0) continue;
        const moved = [raw - shift];
        for (let c = 1; c < row.length; c += 1) moved[c] = Number(row[c]);
        moved.proto = row.proto;
        out.push(moved);
      }
      return { rows: shift === 0 ? kept : out, removed: removed, gaps: gaps, shiftedTo: shift };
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
    /** 波形引用芯片的区间标签：绝对时间基换成相对秒，避免芯片出现 13 位毫秒。 */
    function waveQuoteLabel(origin, from, to) {
      const base = Number(origin);
      const a = Number(from);
      const b = Number(to);
      const relative =
        Number.isFinite(base) && Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - base) < 86400000;
      if (relative) {
        return "波形 " + ((a - base) / 1000).toFixed(2) + "–" + ((b - base) / 1000).toFixed(2) + " s";
      }
      return "波形 " + String(Math.round(a)) + "–" + String(Math.round(b)) + " ms";
    }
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
      const seriesHiddenRef = React.useRef("");
      const [size, setSize] = useState({ width: 0, height: 0 });
      const [menuOpen, setMenuOpen] = useState(false);
      const [menuTab, setMenuTab] = useState("kind");
      const [winFrac, setWinFrac] = useState(null);
      const [yWin, setYWin] = useState(null);
      const [quoteFrac, setQuoteFrac] = React.useState(null);
      /* S420: absolute selection range, converted from the visible window. */
      const [quoteRange, setQuoteRange] = React.useState(null);
      /* 点过「引用到对话」之后进入选区模式：直接拖拽就是框选，不用按 Shift（S356）。 */
      const [quoteMode, setQuoteMode] = React.useState(false);
      const quoteFracRef = React.useRef(null);
      const quoteRef = React.useRef(null);
      const quoteStartRef = React.useRef(0);
      /* S421: 换来源/协议后，旧框选属于另一条流，不能继续引用。 */
      React.useEffect(() => {
        setQuoteFrac(null);
        setQuoteRange(null);
        setQuoteMode(false);
        quoteFracRef.current = null;
        quoteRef.current = null;
      }, [props.source, props.protocol]);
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
        /* 帧按时间递增，首尾就是满量程；不能依赖 frames 数组身份（缓冲是原地追加的）。 */
        const hi = Number(frames[frames.length - 1][0]);
        let lo = Number(frames[0][0]);
        if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) return null;
        /* 孤立的 0/1970 帧会把满量程拉成几十年，滑轨与 x 轴一起失效；超过十年的跨度只可能是脏首帧。 */
        if (hi - lo > 10 * 365 * 86400000) {
          for (const row of frames) {
            const t = Number(row[0]);
            if (Number.isFinite(t) && t > hi - 10 * 365 * 86400000) { lo = t; break; }
          }
        }
        return { t0: lo, t1: hi };
      }, [frames, frameTick]);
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
        const target = event.target;
        if (target !== null && target !== undefined && typeof target.closest === "function"
          && target.closest("button, input, select, textarea, a, .d32-wave-quote, .d32-wave-topright, .d32-wave-menu, .d32-wave-menu-shade, .d32-wave-brush, .d32-wave-ybar") !== null) return;
        const win = aimWindow();
        if (win === null) return;
        if ((event.shiftKey === true || quoteMode === true) && hostRef.current !== null) {
          const rect = plotRect();
          setQuoteFrac(null);
          quoteFracRef.current = null;
          setQuoteRange(null);
          quoteRef.current = { x0: event.clientX, rect: rect, hostLeft: hostRef.current === null ? 0 : hostRef.current.getBoundingClientRect().left, win: win };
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
          const next = { a: Math.min(a, b), b: Math.max(a, b) };
          quoteFracRef.current = next;
          setQuoteFrac(next);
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
          const win = quoteRef.current.win;
          quoteRef.current = null;
          const frac = quoteFracRef.current;
          if (frac !== null && frac.b - frac.a >= 0.005 && win !== null) {
            const span = Math.max(1e-6, win.t1 - win.t0);
            setQuoteRange({ from: win.t0 + span * frac.a, to: win.t0 + span * frac.b });
          } else {
            setQuoteFrac(null);
            setQuoteRange(null);
          }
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
        seriesHiddenRef.current = "";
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
        const hiddenKey = JSON.stringify(view.hidden ?? {});
        if (seriesHiddenRef.current !== hiddenKey) {
          seriesHiddenRef.current = hiddenKey;
          for (let index = 0; index < columns.length; index += 1) {
            plot.setSeries(index + 1, { show: (view.hidden ?? {})[index] !== true });
          }
        }
        if (win !== null && viewFrom !== null) plot.setScale("x", { min: viewFrom, max: viewTo });
        else if (xs.length >= 2) {
          let x0 = xs[0];
          const x1 = xs[xs.length - 1];
          if (x1 - x0 > 10 * 365 * 86400000) {
            for (let i = 0; i < xs.length; i += 1) {
              if (xs[i] > x1 - 10 * 365 * 86400000) { x0 = xs[i]; break; }
            }
          }
          plot.setScale("x", { min: x0, max: x1 });
        }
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
          onPointerDownCapture: onPanDown,
          onPointerMoveCapture: onPanMove,
          onPointerUpCapture: onPanUp,
          onPointerCancelCapture: onPanUp,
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
              const q = quoteFrac === null ? null : quoteRange !== null && winNow !== null && winNow.t1 > winNow.t0
                ? (() => {
                    const span = Math.max(1e-6, winNow.t1 - winNow.t0);
                    return {
                      a: Math.max(0, Math.min(1, (quoteRange.from - winNow.t0) / span)),
                      b: Math.max(0, Math.min(1, (quoteRange.to - winNow.t0) / span)),
                    };
                  })()
                : quoteFrac;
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
                            onPointerDown: (event) => { event.stopPropagation(); },
                            onClick: () => {
                              const visible = winNow !== null ? winNow : extent;
                              const span = Math.max(1e-6, visible.t1 - visible.t0);
                              const from = quoteRange !== null ? quoteRange.from : visible.t0 + span * q.a;
                              const to = quoteRange !== null ? quoteRange.to : visible.t0 + span * q.b;
                               setQuoteRange(null);
                              if (typeof props.onQuoteRange === "function") props.onQuoteRange({ from: from, to: to, origin: extent.t0 });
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
              onPointerDown: (event) => { event.stopPropagation(); },
              onClick: async () => {
                if (quoteFrac === null) {
                  setQuoteMode(true);
                  return;
                }
                const frac = quoteFrac;
                if (frac === null || extent === null) return;
                const total = Math.max(1e-6, extent.t1 - extent.t0);
                const visible = winNow !== null ? winNow : extent;
                 const span = Math.max(1e-6, visible.t1 - visible.t0);
                 const from = quoteRange !== null ? Math.round(quoteRange.from) : Math.round(visible.t0 + span * frac.a);
                const to = quoteRange !== null ? Math.round(quoteRange.to) : Math.round(visible.t0 + span * frac.b);
                if (typeof props.onQuoteRange === "function") {
                  props.onQuoteRange({ from: from, to: to, origin: extent.t0 });
                } else {
                  /* 兼容旧入口：没有上层回调时仍走事件。 */
                  window.dispatchEvent(new CustomEvent("dsh-wave-quote", { detail: { from: from, to: to, origin: extent.t0, summary: waveQuoteLabel(extent.t0, from, to) } }));
                }
                setQuoteFrac(null);
                setQuoteRange(null);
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
              onPointerDown: (event) => { event.stopPropagation(); },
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

    /** 工程选择器的文件夹选择弹窗（S419）：只调 /folders 列目录，不读文件内容。 */
    function DirectoryPickerModal(props) {
      const [browse, setBrowse] = useState(null);
      const [pathText, setPathText] = useState(String(props.initialPath ?? ""));
      const [loading, setLoading] = useState(false);
      const [error, setError] = useState("");
      const load = useCallback(async (target) => {
        setLoading(true);
        const query = String(target ?? "").trim() === "" ? "" : "?path=" + encodeURIComponent(String(target).trim());
        const res = await callApi("GET", "folders" + query);
        setLoading(false);
        if (!res.ok) {
          setError(res.error);
          return false;
        }
        const next = res.value.browse;
        setBrowse(next);
        setPathText(next.path);
        setError("");
        return true;
      }, []);
      React.useEffect(() => {
        void load(props.initialPath ?? "");
      }, [load, props.initialPath]);
      React.useEffect(() => {
        const onKey = (event) => {
          if (event.key === "Escape") {
            event.preventDefault();
            props.onClose();
          }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
      }, [props.onClose]);
      const currentPath = browse === null ? "" : browse.path;
      const roots = browse === null ? [] : browse.roots ?? [];
      const dirs = browse === null ? [] : browse.dirs ?? [];
      const btnStyle = { padding: "2px 8px", fontSize: "11px" };
      return e(
        "div",
        {
          className: "d32-dir-backdrop",
          onMouseDown: (event) => {
            if (event.target === event.currentTarget) props.onClose();
          },
          style: {
            position: "fixed",
            inset: 0,
            zIndex: 3000,
            background: "rgba(0,0,0,0.45)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
          },
        },
        e(
          "div",
          {
            className: "d32-dir-dialog",
            role: "dialog",
            "aria-modal": "true",
            "aria-label": "选择工程文件夹",
            onMouseDown: (event) => event.stopPropagation(),
            style: {
              display: "flex",
              flexDirection: "column",
              width: "min(620px, 92vw)",
              maxHeight: "82vh",
              background: "var(--d32-bg)",
              border: "1px solid var(--d32-line-2)",
              borderRadius: "var(--d32-r)",
              boxShadow: "0 8px 32px rgba(0,0,0,0.45)",
              color: "var(--d32-text)",
              fontFamily: "var(--d32-font)",
            },
          },
          e(
            "div",
            {
              style: {
                display: "flex",
                alignItems: "center",
                height: "32px",
                padding: "0 12px",
                borderBottom: D32_HAIR,
                background: "var(--d32-panel)",
                fontSize: "12px",
                fontWeight: 600,
              },
            },
            "选择工程文件夹",
            e("span", { style: { flex: "1 1 auto" } }),
            e(
              "button",
              { type: "button", title: "关闭", "aria-label": "关闭", onClick: props.onClose, style: btnStyle },
              icon("close"),
            ),
          ),
          e(
            "div",
            { style: { padding: "10px 12px", display: "flex", flexDirection: "column", gap: "8px", minHeight: 0, flex: "1 1 auto" } },
            e(
              "div",
              { style: { display: "flex", flexWrap: "wrap", gap: "4px" } },
              roots.map((root) =>
                e(
                  "button",
                  {
                    key: root.path,
                    type: "button",
                    disabled: loading,
                    onClick: () => void load(root.path),
                    style: btnStyle,
                  },
                  root.name,
                ),
              ),
            ),
            e(
              "div",
              { style: { display: "flex", gap: "4px", alignItems: "center" } },
              e(
                "button",
                {
                  type: "button",
                  title: "上一级",
                  "aria-label": "上一级",
                  disabled: loading || browse === null || browse.parent === "",
                  onClick: () => {
                    if (browse !== null && browse.parent !== "") void load(browse.parent);
                  },
                  style: btnStyle,
                },
                "上一级",
              ),
              e("input", {
                type: "text",
                value: pathText,
                onChange: (event) => setPathText(event.target.value),
                onKeyDown: (event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void load(pathText);
                  }
                },
                placeholder: "输入文件夹的绝对路径",
                "aria-label": "文件夹路径",
                style: { flex: "1 1 auto", minWidth: 0, fontFamily: "var(--d32-mono)", fontSize: "12px" },
              }),
              e(
                "button",
                { type: "button", disabled: loading, onClick: () => void load(pathText), style: btnStyle },
                "转到",
              ),
            ),
            error !== "" ? e("div", { style: { color: "var(--d32-err)", fontSize: "12px" } }, error) : null,
            e(
              "div",
              {
                className: "d32-dir-list",
                style: {
                  flex: "1 1 auto",
                  minHeight: "180px",
                  maxHeight: "42vh",
                  overflow: "auto",
                  border: "1px solid var(--d32-line-2)",
                  background: "var(--d32-panel)",
                  borderRadius: "var(--d32-r)",
                },
              },
              loading && browse === null
                ? e("div", { style: { opacity: 0.6, fontSize: "12px", padding: "10px" } }, "读取文件夹…")
                : dirs.length === 0
                  ? e("div", { style: { opacity: 0.6, fontSize: "12px", padding: "10px" } }, "没有子文件夹")
                  : dirs.map((dir) =>
                      e(
                        "button",
                        {
                          key: dir.path,
                          type: "button",
                          disabled: loading,
                          onClick: () => void load(dir.path),
                          title: dir.path,
                          style: {
                            display: "flex",
                            alignItems: "center",
                            gap: "6px",
                            width: "100%",
                            padding: "4px 10px",
                            textAlign: "left",
                            background: "transparent",
                            border: 0,
                            borderBottom: D32_HAIR,
                            color: "var(--d32-text)",
                            fontSize: "12px",
                            cursor: "pointer",
                          },
                        },
                        icon("folder", { style: { fontSize: "14px", opacity: 0.85 } }),
                        e("span", { style: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" } }, dir.name),
                      ),
                    ),
            ),
          ),
          e(
            "div",
            {
              style: {
                display: "flex",
                alignItems: "center",
                gap: "8px",
                padding: "8px 12px",
                borderTop: D32_HAIR,
                background: "var(--d32-panel)",
              },
            },
            e(
              "div",
              {
                title: currentPath,
                style: {
                  flex: "1 1 auto",
                  minWidth: 0,
                  fontSize: "11px",
                  fontFamily: "var(--d32-mono)",
                  color: "var(--d32-text-2)",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  whiteSpace: "nowrap",
                },
              },
              currentPath === "" ? "先选一个文件夹" : currentPath,
            ),
            e("button", { type: "button", onClick: props.onClose, style: btnStyle }, "取消"),
            e(
              "button",
              {
                type: "button",
                "data-variant": "primary",
                disabled: loading || currentPath === "",
                onClick: () => {
                  if (currentPath !== "") props.onPick(currentPath);
                },
                style: btnStyle,
              },
              "选择当前文件夹",
            ),
          ),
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
          "&source=" + encodeURIComponent(waveStreamSource(waveCfg)) +
          (picked === null
            ? ""
            : "&from=" + String(Math.round(picked.from)) + "&to=" + String(Math.round(picked.to)));
        const response = await callApi("POST", query, {});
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
      const [dirPickerOpen, setDirPickerOpen] = useState(false);
      const [folderPickBusy, setFolderPickBusy] = useState(false);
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
      const fileTreeActions = React.useRef(null);
      const ACTIVITY_KEY = "dsh-stm32:activity";
      const [activity, setActivity] = useState(() => {
        try {
          const saved = window.localStorage.getItem(ACTIVITY_KEY);
          if (saved === "files" || saved === "status" || saved === "channels" || saved === "watch" || saved === "monitor") return saved;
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
        source: waveStreamSource(waveCfg),
        protocol: waveCfg.protocol,
        dt: waveDt,
        capacity: waveCfg.capacity,
      });
      const flow = useFlow(projectDir);
      const flowConfig = flowMonitorConfig(flow.flow);
      const monitor = useMonitor(projectDir, flowConfig);
      const monitorRecording = useMonitorRecording(projectDir, monitor);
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
          appendWaveQuote(from, to, detail.summary, detail.origin);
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
      /* 引用到对话只加芯片，不直接发消息：发送仍走下面的 sendRangeToChat。 */
      const focusComposer = () => {
        window.setTimeout(() => {
          if (typeof document === "undefined") return;
          const node = document.querySelector('textarea[data-d32-composer="1"]');
          if (node === null || node === undefined) return;
          try {
            node.focus({ preventScroll: true });
          } catch (error) {
            node.focus();
          }
        }, 80);
      };
      const appendWaveQuote = (from, to, summary, origin) => {
        const a = Math.round(Number(from));
        const b = Math.round(Number(to));
        if (!(Number.isFinite(a) && Number.isFinite(b))) {
          setRangeNote("先在图上框选一段，再点「引用到对话」");
          return;
        }
        setChatQuotes((previous) =>
          previous
            .concat([
              {
                path: "wave:" + String(a) + "-" + String(b),
                name: waveQuoteLabel(origin, a, b),
                from: 0,
                to: 0,
                text: String(summary ?? ""),
                context: String(summary ?? ""),
                sha: "",
              },
            ])
            .slice(-6),
        );
        setRightMode("chat");
        wb.update({ rightOpen: true });
        setRangeNote("已加入引用");
        focusComposer();
      };
      const addWaveQuote = async (bounds) => {
        const picked = bounds === undefined || bounds === null ? null : bounds;
        const from = picked === null ? NaN : Math.round(Number(picked.from));
        const to = picked === null ? NaN : Math.round(Number(picked.to));
        if (!(Number.isFinite(from) && Number.isFinite(to))) {
          setRangeNote("先在图上框选一段，再点「引用到对话」");
          return;
        }
        setRangeNote("取数中…");
        const origin = picked === null ? NaN : Number(picked.origin);
        let summary = waveQuoteLabel(origin, from, to);
        try {
          const response = await callApi("POST", "wave/range?render=1&maxPoints=2000&maxTotalPoints=6000&source=" + encodeURIComponent(waveStreamSource(waveCfg)) + "&from=" + String(from) + "&to=" + String(to), {});
          if (response.ok === true) {
            const range = response.value.range;
            const image = response.value.image;
            const rows = ["通道区间 " + String(Math.round(range.to - range.from)) + " ms（" + String(range.points) + " 点 / 原始 " + String(range.rawPoints) + "）", "", "| 通道 | min | max | mean | rms |", "| --- | --- | --- | --- | --- |"];
            for (const channel of range.channels) {
              rows.push("| " + channel.name + " | " + String(channel.stats.min) + " | " + String(channel.stats.max) + " | " + String(channel.stats.mean) + " | " + String(channel.stats.rms) + " |");
            }
            if (image !== undefined && image !== null) rows.push("", "图：" + String(image.path));
            summary = rows.join("\n");
          } else {
            summary = "取数失败：" + String(response.error || "wave/range 没有返回");
          }
        } catch (error) {
          summary = "取数失败：" + String(error && error.message ? error.message : error);
        }
        appendWaveQuote(from, to, summary, origin);
      };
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
        e(ProbeCard, { key: "probe-card", projectDir: projectDir }),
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
      const projectOptions = props.projects ?? [];
      const currentProject = props.projectOverride ?? "";
      const pickProjectFolder = async () => {
        if (folderPickBusy) return;
        setFolderPickBusy(true);
        const initialPath =
          typeof props.projectOverride === "string" && props.projectOverride !== "" ? props.projectOverride : projectDir;
        const res = await callApi("POST", "folders/pick", { initialPath: initialPath });
        setFolderPickBusy(false);
        if (!res.ok) {
          /* 原生对话框不可用时退回面板内目录浏览（例如非 Windows 或旧宿主）。 */
          setDirPickerOpen(true);
          return;
        }
        const pick = res.value.pick;
        if (pick.canceled === true || typeof pick.path !== "string" || pick.path === "") return;
        props.onProjectChange(pick.path);
      };
      const customProject =
        currentProject !== "" && !projectOptions.some((item) => item.dir === currentProject)
          ? [{
              dir: currentProject,
              name: String(currentProject).replace(/\\/gu, "/").split("/").filter((part) => part !== "").pop() ?? currentProject,
              exists: true,
            }]
          : [];
      const projectControl = e(
        "select",
        {
          value: currentProject,
          disabled: folderPickBusy,
          title: folderPickBusy
            ? "等待系统文件夹选择框返回…"
            : "选工程：文件树、串口、构建与产物都跟着切；留空跟当前调试会话",
          style: {
            fontSize: "11px",
            padding: "1px 4px",
            maxWidth: "240px",
            background: "var(--d32-panel)",
            border: D32_HAIR,
            color: "inherit",
            fontFamily: D32_FONT_CODE,
          },
          onChange: (event) => {
            const next = event.target.value;
            if (next === "__pick__") {
              void pickProjectFolder();
              return;
            }
            props.onProjectChange(next);
          },
        },
        [e("option", { key: "auto", value: "" }, "工程：跟随会话")].concat(
          projectOptions.map((item) =>
            e("option", { key: item.dir, value: item.dir }, (item.exists === false ? "（缺失）" : "") + item.name),
          ),
        ).concat(
          customProject.map((item) =>
            e("option", { key: item.dir, value: item.dir }, item.name),
          ),
        ).concat([
          e("option", { key: "__pick__", value: "__pick__" }, folderPickBusy ? "选择文件夹…（等待系统对话框）" : "选择文件夹…"),
        ]),
      );
      const sideTitle =
        activity === "channels"
          ? "通道配置"
          : activity === "monitor"
            ? "Monitor"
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
          : activity === "monitor"
            ? e(FlowSidebar, { key: "monitor-side", monitor: monitor, flow: flow, recording: monitorRecording })
          : activity === "debug"
          ? e(DebugPage, { key: "debug-page", projectDir: (typeof files.rootDir === "string" && files.rootDir !== "" ? files.rootDir : projectDir) })
          : activity === "files"
          ? e(FileTree, {
              key: "tree",
              files: files.list,
              rootDir: files.rootDir,
              projectDir: projectDir,
              error: files.error,
              current: files.current,
              dirtyFiles: files.dirtyFiles,
              onOpen: files.openFile,
              onRefresh: files.refreshList,
              onCreate: files.createEntry,
              onRename: files.renameEntry,
              onDelete: files.deleteEntry,
              onReveal: files.revealEntry,
              actions: fileTreeActions,
            })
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
        { key: "monitor", label: "Monitor", title: "流程式实时监视：变量节点、运算、曲线与 CSV", icon: "graph-line" },
            ],
          }),
          e(
            "div",
            {
              key: "side",
              className: "d32-sidebar" + (activity === "debug" ? " d32-sidebar-debug" : ""),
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
              e("span", { style: { flex: "1 1 auto" } }, sideTitle),
              activity === "files"
                ? e(
                    "span",
                    { className: "d32-pane-actions" },
                    e(
                      "button",
                      {
                        type: "button",
                        title: "新建文件",
                        "aria-label": "新建文件",
                        onClick: () => {
                          if (fileTreeActions.current !== null) fileTreeActions.current.newFile();
                        },
                      },
                      icon("new-file", { style: { fontSize: "14px" } }),
                    ),
                    e(
                      "button",
                      {
                        type: "button",
                        title: "新建文件夹",
                        "aria-label": "新建文件夹",
                        onClick: () => {
                          if (fileTreeActions.current !== null) fileTreeActions.current.newFolder();
                        },
                      },
                      icon("new-folder", { style: { fontSize: "14px" } }),
                    ),
                    e(
                      "button",
                      {
                        type: "button",
                        title: "刷新",
                        "aria-label": "刷新",
                        onClick: () => {
                          if (fileTreeActions.current !== null) fileTreeActions.current.refresh();
                        },
                      },
                      icon("refresh", { style: { fontSize: "14px" } }),
                    ),
                  )
                : null,
            ),
            e(
              "div",
              {
                key: "content",
                className: "d32-sidebar-body" + (activity === "debug" ? " d32-sidebar-body-debug" : ""),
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

            },
            [
            activity === "monitor"
            ? e(MonitorPage, { key: "monitor-page", monitor: monitor, flow: flow, recording: monitorRecording })
              : activity === "channels"
              ? e(WaveCanvas, { viewKey: waveViewKey,
                  key: "wave",
                  getData: wave.getData,
                  channelCount: wave.channelCount,
                  status: wave.status,
                  rate: wave.rate,
                  paused: wave.paused,
                  protocol: waveCfg.protocol,
                  source: waveCfg.source,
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
                  onQuoteRange: (bounds) => void addWaveQuote(bounds),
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
                (files.current === "" ? "—" : files.current) + (files.readOnly === true ? " · 只读" : "") + (files.dirtyFiles.indexOf(files.current) >= 0 ? " ●" : ""),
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
                    disabled: files.saving || files.dirty !== true || files.readOnly === true,
                    onClick: files.save,
                    title: files.readOnly === true ? "工程外文件只读，不能保存" : "保存（Ctrl+S）",
                  },
                  files.saving ? "保存中…" : "保存",
                ),
              ),
            ),
            e(CodeView, {
              key: "code",
              projectDir: projectDir,
              readOnly: files.readOnly === true,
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
                          if ((wave.pumpError ?? "") !== "") {
                            /* 串口没开时接口也会回这句：那是常态，不是故障，别用红字吓人（S391）。 */
                            const pumpMessage = String(wave.pumpError);
                            if (pumpMessage.indexOf("没有串口会话") >= 0) return "还没有打开串口：选好端口点「打开」后，数据会出现在这里";
                            return "串口泵报错：" + pumpMessage;
                          }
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
        dirPickerOpen
          ? e(DirectoryPickerModal, {
              key: "dir-picker",
              initialPath: props.projectOverride ?? "",
              onClose: () => setDirPickerOpen(false),
              onPick: (picked) => {
                setDirPickerOpen(false);
                props.onProjectChange(picked);
              },
            })
          : null,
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
      /* 服务端解析出来的程序目录：工程根选 demo 时，固件可能在 program/ 下。
         文件树按这个目录的相对路径列，调试位置也要按它换算，否则是 program/Core/... 的双层路径。 */
      const [rootDir, setRootDir] = useState("");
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
      /* 工程切换或文件栏操作后重新列文件；同步返回是否成功，操作后再刷新会立即拿到新清单。 */
      const fetchList = useCallback(async () => {
        /* 工程切换后必须带上工程目录，否则服务端一直返回会话默认工程的文件（S237）。 */
        const res = await callApi("GET", "files?projectDir=" + encodeURIComponent(projectDir));
        if (!res.ok) {
          setError(res.error);
          return false;
        }
        setError("");
        if (typeof res.value.projectDir === "string" && res.value.projectDir !== "") setRootDir(res.value.projectDir);
        setList(res.value.list);
        return true;
      }, [projectDir]);
      useEffect(() => {
        setRootDir("");
        setList(null);
        void fetchList();
      }, [fetchList]);
      const load = useCallback(async (path, external) => {
        /* S403：工程外源码（libgcc/CMSIS）按绝对路径只读读取；写接口不接受 external。 */
        const isExternal = external === true || d32IsExternalPath(path);
        const res = await callApi(
          "GET",
          "file?file=" + encodeURIComponent(path) + "&projectDir=" + encodeURIComponent(projectDir) + (isExternal ? "&external=1" : ""),
        );
        if (!res.ok) {
          /* S403：工程外源码常常只是「编译机上的路径」，本机没有这个文件。
             这时不要弹「工程目录外打不开」，开一个只读占位页说明原因，调试仍可继续。 */
          if (isExternal) {
            /* 「编译路径在这台机器上不存在」和「文件存在但读不了」分开说，别把所有失败都归成不在本机。 */
            const missing = /不存在|not found|ENOENT|no such/iu.test(String(res.error));
            const title = missing ? "源码不在本机" : "源码打不开";
            setError("");
            setText({
              path: path,
              lines: [
                { line: 1, text: "/* " + title + " */" },
                { line: 2, text: "编译时的路径：" + path },
                { line: 3, text: "原因：" + res.error },
                { line: 4, text: "调试仍可继续：看调用堆栈、寄存器，或继续单步。" },
              ],
              totalLines: 4,
              truncated: false,
              sha256: "",
              missing: true,
            });
            setShas((prev) => ({ ...prev, [path]: "" }));
            setNote(title + "，只读占位");
            return;
          }
          setText(null);
          setError(res.error);
          return;
        }
        setError("");
        setText(res.value.file);
        setShas((prev) => ({ ...prev, [path]: res.value.file.sha256 }));
        setNote((prev) => (prev === "源码不在本机，只读占位" || prev === "源码打不开，只读占位" ? "" : prev));
      }, [projectDir]);
      /* 左栏点文件：已开的只切页签，不重复取正文。 */
      const openFile = useCallback(
        async (path) => {
          /* 路径先归一再查页签：同一个文件被 clangd 用 D:\... 形式送来时，不能开成第二个页签（S386）。 */
          const norm = String(path).replace(/\\/gu, "/");
          const root = String(projectDir).replace(/\\/gu, "/").replace(/\/+$/u, "");
          const rel = root !== "" && norm.toLowerCase().startsWith(root.toLowerCase() + "/") ? norm.slice(root.length + 1) : norm;
          if (rel === "") return;
          /* S403：工程外的绝对路径（例如单步进入 libgcc 的 .S）开只读页签，
             跟 VS Code 一样能看当前执行行，但保存会被前端与后端一起拒绝。 */
          if (d32IsExternalPath(rel)) {
            setOpen((prev) => (prev.indexOf(rel) >= 0 ? prev : prev.concat([rel])));
            setCurrent(rel);
            await load(rel, true);
            return;
          }
          setOpen((prev) => (prev.indexOf(rel) >= 0 ? prev : prev.concat([rel])));
          setCurrent(rel);
          await load(rel);
        },
        [load, projectDir],
      );
      /* 恢复页签时按文件清单校验一遍：工程外的、已删掉的条目丢掉，否则一进来就停在读不出来的
         文件上，中间编辑区是空白的（S391）。 */
      React.useEffect(() => {
        if (list === null || !Array.isArray(list.files)) return;
        const known = new Set(list.files.map((item) => item.path));
        /* 调试停住的文件（例如 Drivers 下的 HAL 源）不在工程文件清单里，但要保留页签。 */
        const kept = open.filter((path) => known.has(path) || d32IsExternalPath(path) || (window.__d32DebugOpened !== undefined && window.__d32DebugOpened.has(path)));
        if (kept.length === open.length) return;
        setOpen(kept);
        const nextCurrent = kept.indexOf(current) >= 0 ? current : kept.length > 0 ? kept[kept.length - 1] : "";
        setCurrent(nextCurrent);
        if (nextCurrent === "") setText(null);
        else if (nextCurrent !== current) void load(nextCurrent);
      }, [list, open, current, load]);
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
          window.__d32DebugOpened = window.__d32DebugOpened || new Set();
          window.__d32DebugOpened.add(relPathOf(path));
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
      /* 关有改动的页签要再点一次：以前直接丢草稿，等于悄悄丢改动（S391）。 */
      const [confirmClose, setConfirmClose] = React.useState("");
      /* 关页签：关掉激活的那个才需要换正文，优先右邻居、否则左邻居。 */
      const closeFile = useCallback(
        async (path) => {
          const index = open.indexOf(path);
          if (index < 0) return;
          if (drafts[path] !== undefined && confirmClose !== path) {
            setConfirmClose(path);
            setNote("「" + path + "」还有没保存的改动，再点一次 × 就丢掉");
            window.setTimeout(() => {
              setConfirmClose((value) => (value === path ? "" : value));
            }, 4000);
            return;
          }
          setConfirmClose("");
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
        [open, current, load, drafts, confirmClose],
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
        if (d32IsExternalPath(current)) {
          setNote("工程外文件只读，不能保存");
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
      /* 文件栏的文件/文件夹操作（S418）：服务端把改动落盘并校验路径，这里负责让页签、草稿与正文跟着改名/删除走。 */
      const createEntry = useCallback(
        async (parent, name, kind) => {
          const res = await callApi("POST", "files/op?projectDir=" + encodeURIComponent(projectDir), {
            action: kind === "dir" ? "createDir" : "createFile",
            projectDir: projectDir,
            parent: parent,
            name: name,
          });
          if (!res.ok) {
            setNote(res.error);
            return { ok: false, error: res.error };
          }
          const op = res.value.op;
          await fetchList();
          if (kind === "file" && !d32IsExternalPath(op.path)) await openFile(op.path);
          setNote(kind === "dir" ? "已新建文件夹 " + op.path : "已新建文件 " + op.path);
          return { ok: true, path: op.path };
        },
        [projectDir, fetchList, openFile],
      );
      const renameEntry = useCallback(
        async (path, name) => {
          const res = await callApi("POST", "files/op?projectDir=" + encodeURIComponent(projectDir), {
            action: "rename",
            projectDir: projectDir,
            path: path,
            name: name,
          });
          if (!res.ok) {
            setNote(res.error);
            return { ok: false, error: res.error };
          }
          const op = res.value.op;
          const mapOne = (oldPath) => {
            if (oldPath === op.from) return op.path;
            if (op.kind === "dir" && oldPath.startsWith(op.from + "/")) return op.path + oldPath.slice(op.from.length);
            return oldPath;
          };
          const mappedCurrent = mapOne(current);
          setOpen((prev) => {
            const seen = new Set();
            const next = [];
            for (const oldPath of prev) {
              const mapped = mapOne(oldPath);
              if (seen.has(mapped)) continue;
              seen.add(mapped);
              next.push(mapped);
            }
            return next;
          });
          setCurrent(mappedCurrent);
          setDrafts((prev) => {
            const next = {};
            for (const oldPath of Object.keys(prev)) next[mapOne(oldPath)] = prev[oldPath];
            return next;
          });
          setShas((prev) => {
            const next = {};
            for (const oldPath of Object.keys(prev)) next[mapOne(oldPath)] = prev[oldPath];
            return next;
          });
          if (window.__d32DebugOpened !== undefined && typeof window.__d32DebugOpened.forEach === "function") {
            const next = new Set();
            window.__d32DebugOpened.forEach((oldPath) => next.add(mapOne(oldPath)));
            window.__d32DebugOpened = next;
          }
          await fetchList();
          if (mappedCurrent !== current) await load(mappedCurrent);
          setNote("已重命名 " + op.from + " → " + op.path);
          return { ok: true, path: op.path };
        },
        [projectDir, fetchList, current, load],
      );
      const deleteEntry = useCallback(
        async (path) => {
          const res = await callApi("POST", "files/op?projectDir=" + encodeURIComponent(projectDir), {
            action: "delete",
            projectDir: projectDir,
            path: path,
          });
          if (!res.ok) {
            setNote(res.error);
            return { ok: false, error: res.error };
          }
          const op = res.value.op;
          const affected = (oldPath) => oldPath === op.path || (op.kind === "dir" && oldPath.startsWith(op.path + "/"));
          const index = open.findIndex(affected);
          const rest = open.filter((oldPath) => !affected(oldPath));
          const nextCurrent = affected(current) ? (rest[index] ?? rest[index - 1] ?? "") : current;
          setOpen(rest);
          setCurrent(nextCurrent);
          setDrafts((prev) => {
            const next = {};
            for (const oldPath of Object.keys(prev)) if (!affected(oldPath)) next[oldPath] = prev[oldPath];
            return next;
          });
          setShas((prev) => {
            const next = {};
            for (const oldPath of Object.keys(prev)) if (!affected(oldPath)) next[oldPath] = prev[oldPath];
            return next;
          });
          if (window.__d32DebugOpened !== undefined && typeof window.__d32DebugOpened.forEach === "function") {
            const next = new Set();
            window.__d32DebugOpened.forEach((oldPath) => {
              if (!affected(oldPath)) next.add(oldPath);
            });
            window.__d32DebugOpened = next;
          }
          await fetchList();
          if (nextCurrent !== current) {
            if (nextCurrent === "") setText(null);
            else await load(nextCurrent);
          }
          setNote("已删除 " + op.path + "（已移到回收站）");
          return { ok: true, path: op.path };
        },
        [projectDir, fetchList, open, current, load],
      );
      /* 在系统文件资源管理器中定位文件/文件夹/工程根（S421）。 */
      const revealEntry = useCallback(
        async (path) => {
          const res = await callApi("POST", "files/op?projectDir=" + encodeURIComponent(projectDir), {
            action: "reveal",
            projectDir: projectDir,
            path: path,
          });
          if (!res.ok) {
            setNote(res.error);
            return { ok: false, error: res.error };
          }
          const reveal = res.value.reveal;
          setNote(reveal.path === "" ? "已在文件资源管理器中打开工程目录" : "已在文件资源管理器中显示 " + reveal.path);
          return { ok: true };
        },
        [projectDir],
      );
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
        rootDir: rootDir,
        dirtyFiles: Object.keys(drafts),
        editing: editing,
        saving: saving,
        note: note,
        dirty: editing && draft !== savedText,
        readOnly: d32IsExternalPath(current),
        openFile: openFile,
        pickFile: pickFile,
        closeFile: closeFile,
        beginEdit: cancelEdit,
        cancelEdit: cancelEdit,
        changeDraft: changeDraft,
        save: save,
        createEntry: createEntry,
        renameEntry: renameEntry,
        deleteEntry: deleteEntry,
        revealEntry: revealEntry,
        refreshList: fetchList,
      };
    }

    /** 把 /files 的路径清单折成真正的目录树：目录在上、文件在下，同级都按名称排序。 */
    function buildProjectTree(files, dirs) {
      const root = { name: "", path: "", dirs: new Map(), files: [] };
      const compare = (a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: "base" });
      const ensureDir = (rel) => {
        const parts = String(rel ?? "").split("/").filter((part) => part !== "");
        let node = root;
        let prefix = "";
        for (const part of parts) {
          prefix = prefix === "" ? part : prefix + "/" + part;
          if (!node.dirs.has(part)) node.dirs.set(part, { name: part, path: prefix, dirs: new Map(), files: [] });
          node = node.dirs.get(part);
        }
        return node;
      };
      for (const dir of dirs ?? []) {
        const rel = String(dir ?? "");
        if (rel !== "") ensureDir(rel);
      }
      for (const item of files ?? []) {
        const parts = String(item.path ?? "").split("/").filter((part) => part !== "");
        if (parts.length === 0) continue;
        ensureDir(parts.slice(0, -1).join("/")).files.push(item);
      }
      const finish = (node) => ({
        name: node.name,
        path: node.path,
        dirs: Array.from(node.dirs.values()).sort((a, b) => compare(a.name, b.name)).map(finish),
        files: node.files.slice().sort((a, b) => compare(String(a.path).split("/").pop(), String(b.path).split("/").pop())),
      });
      return finish(root);
    }

    /** 左栏：VS Code 风格的工程目录树（S229 → S418）：工程根节点可折叠，支持资源管理器式增删改。 */
    function FileTree(props) {
      const [folded, setFolded] = useState(() => ({}));
      const [menu, setMenu] = useState(null);
      const [editing, setEditing] = useState(null);
      const [editName, setEditName] = useState("");
      const [opError, setOpError] = useState("");
      const [busy, setBusy] = useState(false);
      const inputRef = React.useRef(null);
      const skipBlurRef = React.useRef(false);
      const list = props.files === null ? null : props.files;
      const files = list === null ? [] : list.files;
      const dirs = list === null || list.dirs === undefined ? [] : list.dirs;
      const tree = buildProjectTree(files, dirs);
      const rootPath = String(props.rootDir !== undefined && props.rootDir !== "" ? props.rootDir : (props.projectDir ?? "")).replace(/\\/gu, "/").replace(/\/+$/u, "");
      const rootName = (rootPath.split("/").filter((part) => part !== "").pop() ?? "") || "工程";
      const rowStyle = (depth) => ({
        display: "flex",
        alignItems: "center",
        gap: "6px",
        width: "100%",
        minWidth: "max-content",
        border: 0,
        fontSize: "12px",
        textAlign: "left",
        cursor: "pointer",
        padding: "3px 8px 3px " + String(8 + depth * 14) + "px",
      });
      const parentOf = (path) => {
        const slash = String(path).lastIndexOf("/");
        return slash < 0 ? "" : String(path).slice(0, slash);
      };
      const toggle = (key) => setFolded((prev) => Object.assign({}, prev, { [key]: !prev[key] }));
      React.useEffect(() => {
        setMenu(null);
        setEditing(null);
        setEditName("");
        setOpError("");
        setFolded({});
      }, [props.projectDir]);
      React.useEffect(() => {
        if (editing === null) return undefined;
        const handle = window.setTimeout(() => {
          if (inputRef.current !== null && inputRef.current !== undefined) {
            inputRef.current.focus();
            inputRef.current.select();
          }
        }, 0);
        return () => window.clearTimeout(handle);
      }, [editing]);
      React.useEffect(() => {
        if (menu === null) return undefined;
        const close = (event) => {
          if (event !== undefined && event.target !== undefined && typeof event.target.closest === "function" && event.target.closest(".d32-tree-menu") !== null) return;
          setMenu(null);
        };
        const onKey = (event) => {
          if (event.key === "Escape") setMenu(null);
        };
        window.addEventListener("mousedown", close);
        window.addEventListener("keydown", onKey);
        window.addEventListener("resize", close);
        window.addEventListener("scroll", close, true);
        return () => {
          window.removeEventListener("mousedown", close);
          window.removeEventListener("keydown", onKey);
          window.removeEventListener("resize", close);
          window.removeEventListener("scroll", close, true);
        };
      }, [menu]);
      const openMenu = (event, target) => {
        event.preventDefault();
        event.stopPropagation();
        setOpError("");
        setMenu({ x: event.clientX, y: event.clientY, kind: target.kind, path: target.path, parent: target.parent });
      };
      const beginNew = (parent, kind) => {
        setMenu(null);
        setOpError("");
        setEditName("");
        setEditing({ mode: kind, parent: parent, target: "" });
        setFolded((prev) => Object.assign({}, prev, { [parent === "" ? "root" : "dir:" + parent]: false }));
      };
      const beginRename = (node) => {
        setMenu(null);
        setOpError("");
        setEditing({ mode: "rename", parent: parentOf(node.path), target: node.path });
        setEditName(String(node.path).split("/").pop());
      };
      const cancelEdit = () => {
        setEditing(null);
        setEditName("");
        setOpError("");
      };
      const commitEdit = async () => {
        if (editing === null || busy) return;
        const name = editName.trim();
        if (name === "") {
          setOpError("名称不能为空");
          return;
        }
        setBusy(true);
        const currentEditing = editing;
        let result;
        if (currentEditing.mode === "rename") result = await props.onRename(currentEditing.target, name);
        else result = await props.onCreate(currentEditing.parent, name, currentEditing.mode === "dir" ? "dir" : "file");
        setBusy(false);
        if (result === undefined || result === null || result.ok !== true) {
          setOpError((result !== undefined && result !== null && result.error !== undefined ? result.error : "") || "操作失败");
          return;
        }
        setEditing(null);
        setEditName("");
        setOpError("");
        if (currentEditing.mode === "rename") setFolded({});
      };
      const blurEdit = () => {
        if (skipBlurRef.current === true) {
          skipBlurRef.current = false;
          return;
        }
        if (editing === null || busy) return;
        if (editName.trim() === "") {
          cancelEdit();
          return;
        }
        void commitEdit();
      };
      const doDelete = async (node) => {
        if (props.onDelete === undefined) return;
        const path = node.path;
        const label = node.kind === "dir" ? "文件夹" : "文件";
        const dirty = (props.dirtyFiles ?? []).filter((item) => item === path || (node.kind === "dir" && item.startsWith(path + "/")));
        const lines = ["确定要删除" + label + "「" + path + "」吗？"];
        if (node.kind === "dir") lines.push("文件夹及其中的所有内容会一起移走。");
        if (dirty.length > 0) lines.push("有 " + String(dirty.length) + " 个未保存的改动会丢失：" + dirty.join("、"));
        lines.push("删除后会移到回收站（~/.dsh-stm32/trash），需要时可以恢复。");
        if (typeof window === "undefined" || window.confirm === undefined || window.confirm(lines.join("\n")) !== true) return;
        setBusy(true);
        setOpError("");
        const result = await props.onDelete(path);
        setBusy(false);
        if (result === undefined || result === null || result.ok !== true) {
          setOpError((result !== undefined && result !== null && result.error !== undefined ? result.error : "") || "删除失败");
        } else {
          setFolded({});
        }
      };
      const renderInput = (depth, iconName) =>
        e(
          "div",
          { key: "inline-input", style: Object.assign({}, rowStyle(depth), { cursor: "default" }) },
          icon(iconName, { style: { fontSize: "14px", flex: "0 0 auto", opacity: 0.9 } }),
          e("input", {
            ref: inputRef,
            className: "d32-tree-input",
            type: "text",
            value: editName,
            placeholder: editing !== null && editing.mode === "rename" ? "" : "名称",
            disabled: busy,
            spellCheck: false,
            "aria-label": "名称",
            onChange: (event) => setEditName(event.target.value),
            onKeyDown: (event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                event.stopPropagation();
                void commitEdit();
              } else if (event.key === "Escape") {
                event.preventDefault();
                event.stopPropagation();
                skipBlurRef.current = true;
                cancelEdit();
                window.setTimeout(() => {
                  skipBlurRef.current = false;
                }, 0);
              } else {
                event.stopPropagation();
              }
            },
            onBlur: blurEdit,
          }),
        );
      const renderFile = (item, depth) => {
        if (editing !== null && editing.mode === "rename" && editing.target === item.path) return renderInput(depth, "file");
        return e(
          "button",
          {
            key: "file:" + item.path,
            type: "button",
            className: "d32-file",
            "data-on": item.path === props.current ? "1" : "0",
            onClick: () => props.onOpen(item.path),
            onContextMenu: (event) => openMenu(event, { kind: "file", path: item.path, parent: parentOf(item.path) }),
            title: item.path,
            style: rowStyle(depth),
          },
          icon("file", { style: { fontSize: "14px", flex: "0 0 auto" } }),
          e("span", { style: { whiteSpace: "nowrap" } }, String(item.path).split("/").pop()),
        );
      };
      const renderDir = (node, depth, key, label, title) => {
        const open = folded[key] !== true;
        const renaming = editing !== null && editing.mode === "rename" && editing.target === node.path && node.path !== "";
        const targetKind = node.path === "" ? "root" : "dir";
        const rowAction = (actionLabel, iconName, kind) =>
          e(
            "button",
            {
              type: "button",
              title: actionLabel,
              "aria-label": actionLabel,
              disabled: busy,
              onClick: (event) => {
                event.stopPropagation();
                beginNew(node.path, kind);
              },
              onKeyDown: (event) => event.stopPropagation(),
            },
            icon(iconName, { style: { fontSize: "14px" } }),
          );
        const row = renaming
          ? renderInput(depth, open ? "folder-opened" : "folder")
          : e(
              "div",
              {
                className: "d32-group d32-tree-folder",
                role: "button",
                tabIndex: 0,
                onClick: () => toggle(key),
                onKeyDown: (event) => {
                  if (event.target !== event.currentTarget) return;
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    toggle(key);
                  }
                },
                onContextMenu: (event) => openMenu(event, { kind: targetKind, path: node.path, parent: node.path }),
                title: title,
                "aria-expanded": open ? "true" : "false",
                style: rowStyle(depth),
              },
              icon(open ? "chevron-down" : "chevron-right", { style: { fontSize: "14px", flex: "0 0 auto", opacity: 0.75 } }),
              icon(open ? "folder-opened" : "folder", { style: { fontSize: "14px", flex: "0 0 auto", opacity: 0.9 } }),
              e("span", { style: { whiteSpace: "nowrap" } }, label),
              e(
                "span",
                { className: "d32-tree-actions", onClick: (event) => event.stopPropagation() },
                rowAction("新建文件", "new-file", "file"),
                rowAction("新建文件夹", "new-folder", "dir"),
              ),
            );
        const children = [];
        if (editing !== null && editing.mode !== "rename" && editing.parent === node.path) {
          children.push(renderInput(depth + 1, editing.mode === "dir" ? "folder" : "file"));
        }
        node.dirs.forEach((dir) => children.push(renderDir(dir, depth + 1, "dir:" + dir.path, dir.name, dir.path)));
        node.files.forEach((file) => children.push(renderFile(file, depth + 1)));
        return e("div", { key: key }, row, open && children.length > 0 ? children : null);
      };
      const menuItem = (label, iconName, onClick, danger) =>
        e(
          "button",
          {
            key: label,
            type: "button",
            disabled: busy,
            onClick: () => {
              setMenu(null);
              onClick();
            },
            style: danger === true ? { color: "var(--d32-err)" } : undefined,
          },
          icon(iconName, { style: { fontSize: "14px", marginRight: "7px", verticalAlign: "-2px" } }),
          label,
        );
      const menuItems = [];
      if (menu !== null) {
        if (menu.kind === "root" || menu.kind === "dir") {
          menuItems.push(menuItem("新建文件", "new-file", () => beginNew(menu.path, "file")));
          menuItems.push(menuItem("新建文件夹", "new-folder", () => beginNew(menu.path, "dir")));
          menuItems.push(e("div", { key: "sep-new", className: "d32-tree-sep" }));
        } else if (menu.kind === "file") {
          menuItems.push(menuItem("打开", "file", () => props.onOpen(menu.path)));
          menuItems.push(e("div", { key: "sep-open", className: "d32-tree-sep" }));
        }
        menuItems.push(
          menuItem("在文件资源管理器中显示", "link-external", () => {
            if (typeof props.onReveal !== "function") return;
            void Promise.resolve(props.onReveal(menu.path)).then((result) => {
              if (result !== undefined && result !== null && result.ok === false) {
                setOpError(String(result.error || "打开文件资源管理器失败"));
              }
            });
          }),
        );
        menuItems.push(e("div", { key: "sep-reveal", className: "d32-tree-sep" }));
        if (menu.kind !== "root") {
          menuItems.push(menuItem("重命名", "edit", () => beginRename({ kind: menu.kind, path: menu.path, parent: menu.parent })));
          menuItems.push(menuItem("删除", "trash", () => void doDelete({ kind: menu.kind, path: menu.path }), true));
        }
        menuItems.push(menuItem("刷新", "refresh", () => { if (typeof props.onRefresh === "function") void props.onRefresh(); }));
      }
      const menuView =
        menu === null
          ? null
          : e(
              "div",
              {
                className: "d32-tree-menu",
                onMouseDown: (event) => event.stopPropagation(),
                style: {
                  left: String(Math.max(4, Math.min(menu.x, (typeof window === "undefined" ? 9999 : window.innerWidth) - 184))) + "px",
                  top: String(Math.max(4, Math.min(menu.y, (typeof window === "undefined" ? 9999 : window.innerHeight) - Math.max(140, menuItems.length * 28 + 12)))) + "px",
                },
              },
              menuItems,
            );
      const hasEntries = tree.dirs.length > 0 || tree.files.length > 0 || (editing !== null && editing.parent === "");
      React.useEffect(() => {
        const ref = props.actions;
        if (ref === null || ref === undefined) return undefined;
        ref.current = {
          newFile: () => beginNew("", "file"),
          newFolder: () => beginNew("", "dir"),
          refresh: () => {
            if (typeof props.onRefresh === "function") void props.onRefresh();
          },
        };
        return () => {
          ref.current = null;
        };
      }, [props.actions, props.onRefresh]);
      return e(
        "div",
        {
          style: { display: "flex", flexDirection: "column", gap: "2px", minWidth: "max-content" },
          onContextMenu: (event) => {
            if (event.target === event.currentTarget) openMenu(event, { kind: "root", path: "", parent: "" });
          },
        },
        opError !== "" ? e("div", { style: { color: D32_ERR, fontSize: "12px", padding: "2px 8px" } }, opError) : null,
        props.error !== "" ? e("div", { style: { color: D32_ERR, fontSize: "12px", padding: "2px 8px" } }, props.error) : null,
        props.files === null ? e("div", { style: { opacity: 0.6, fontSize: "12px", padding: "2px 8px" } }, "读取文件清单…") : null,
        props.files !== null && files.length === 0 && dirs.length === 0 && props.error === "" && editing === null
          ? e("div", { style: { opacity: 0.6, fontSize: "12px", padding: "2px 8px" } }, "工程内没有文件或文件夹")
          : null,
        props.files !== null && hasEntries ? renderDir(tree, 0, "root", rootName, rootPath) : null,
        props.files !== null && props.files.truncated === true
          ? e("div", { style: { opacity: 0.6, fontSize: "12px", padding: "2px 8px" } }, "文件较多，仅显示前 " + String(props.files.total) + " 个")
          : null,
        menuView,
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
            const isWave = String(item.path).startsWith("wave:");
            const head = isWave
              ? "> " + String(item.name ?? item.path) + "\n"
              : "> " +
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
              isWave || String(item.context ?? "") === ""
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

/* S395：LSP 位置 → 文档偏移。行号越界时夹住，避免装饰层把编辑器 dispatch 崩。 */
function lspOffsetOf(doc, position) {
  if (!position || typeof position.line !== "number") return -1;
  var number = Math.min(Math.max(1, position.line + 1), doc.lines);
  var line = doc.line(number);
  var character = typeof position.character === "number" ? Math.min(Math.max(0, position.character), line.length) : 0;
  return line.from + character;
}

/* S395：补全项的 snippet（insertTextFormat=2）转成纯文本。完整 snippet 需要多光标与 Tab 停靠点，
 * 这里先保证插进去的代码能直接编译：带默认值的占位符取默认值，纯编号占位符删掉。 */
function lspPlainSnippet(text) {
  /* 先把转义的美元符换成占位符，否则它后面的数字会被当成 $1 删除（S395 测试抓到的）。 */
  return String(text)
    .replace(/\\\$/gu, "\u0000")
    .replace(/\$\{\d+:([^}]*)\}/gu, "$1")
    .replace(/\$\{\d+\}/gu, "")
    .replace(/\$(\d+)/gu, "")
    .replace(/\u0000/gu, "$");
}

/* LSP 给绝对路径，面板里是工程相对路径：引用列表与预览都要落到相对路径，file 接口才读得到。 */
function lspRelPathOf(projectDir, path) {
  var root = String(projectDir || "").replace(/\\/gu, "/").replace(/\/+$/u, "").toLowerCase();
  var text = String(path || "").replace(/\\/gu, "/");
  if (root !== "" && text.toLowerCase().indexOf(root + "/") === 0) return text.slice(root.length + 1);
  return text;
}

function lspShowBox(host, x, y, build) {
  /* 只顶掉上一个悬停框：右键菜单也是 .d32-lsp-pop，一挪鼠标把菜单顶掉就是这里干的（S392）。 */
  var old = host.querySelector(".d32-lsp-pop:not(.d32-lsp-menu)");
  if (old) old.remove();
  var box = document.createElement("div");
  box.className = "d32-lsp-pop";
  box.style.left = Math.max(8, x) + "px";
  box.style.top = Math.max(8, y) + "px";
  build(box);
  host.appendChild(box);
  /* S393：贴边夹取。VS Code 的悬停框与菜单永不越出视口，否则在窗口右下角右键会有一半看不到。 */
  var boxRect = box.getBoundingClientRect();
  var maxLeft = window.innerWidth - boxRect.width - 8;
  var maxTop = window.innerHeight - boxRect.height - 8;
  if (boxRect.left > maxLeft) box.style.left = Math.max(8, maxLeft) + "px";
  if (boxRect.top > maxTop) box.style.top = Math.max(8, maxTop) + "px";
  var close = function (event) {
    if (!box.contains(event.target)) {
      box.remove();
      document.removeEventListener("mousedown", close, true);
      document.removeEventListener("keydown", escClose, true);
    }
  };
  /* Esc 关盒子；滚轮/窗口失焦也关（VS Code 右键菜单同样是这三种收尾）。 */
  var escClose = function (event) {
    if (event.key !== "Escape") return;
    if (box.parentNode) box.remove();
    document.removeEventListener("mousedown", close, true);
    document.removeEventListener("keydown", escClose, true);
  };
  var blurClose = function () { if (box.parentNode) box.remove(); };
  setTimeout(function () {
    document.addEventListener("mousedown", close, true);
    document.addEventListener("keydown", escClose, true);
  }, 0);
  window.addEventListener("blur", blurClose, { once: true });
  return box;
}

function lspAsk(props, method, params) {
  if (!props || typeof props.ask !== "function") {
    return Promise.resolve({ ok: false, error: "语言服务未接上（没有 ask）" });
  }
  /* S394：随请求带上编辑器里的实时文本。props.text 是 React 状态，刚敲的字符还没进去，
     clangd 按旧文本解析会把位置判到行尾之外，签名帮助因此返回空。 */
  var liveText = props.view && props.view.state && props.view.state.doc ? props.view.state.doc.toString() : undefined;
  return props.ask(method, params, liveText).then(function (result) {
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

/* 跳转历史（VS Code 的「转到定义」后可以用 Alt+Left / Alt+Right 来回走，S392）。 */
var lspNavList = [];
var lspNavIndex = -1;
function lspRememberNav(at) {
  if (!at || typeof at.path !== "string" || at.path === "") return;
  var last = lspNavIndex >= 0 ? lspNavList[lspNavIndex] : null;
  if (last !== null && lspSamePath(last.path, at.path) && Number(last.line) === Number(at.line)) return;
  lspNavList = lspNavList.slice(0, lspNavIndex + 1);
  lspNavList.push({ path: at.path, line: Number(at.line) || 1 });
  lspNavIndex = lspNavList.length - 1;
}
function lspNavGo(delta) {
  var next = lspNavIndex + delta;
  if (next < 0 || next >= lspNavList.length) return false;
  lspNavIndex = next;
  var at = lspNavList[next];
  window.dispatchEvent(new CustomEvent("d32-open-location", { detail: { path: at.path, line: at.line } }));
  return true;
}

function lspOpen(at) {
  lspRememberNav(at);
  window.dispatchEvent(new CustomEvent("d32-open-location", { detail: { path: at.path, line: at.line } }));
}

/* S391：.c ↔ .h 互换。菜单里写着 Alt+O，但 onKey 里没有这个键位（按了没反应）。 */
function lspSwitchCounterpart(props) {
  var current = typeof props.current === "string" ? props.current : "";
  var projectDir = typeof props.projectDir === "string" ? props.projectDir : "";
  var note = typeof props.note === "function" ? props.note : function () {};
  if (!/\.(c|h)$/iu.test(current)) {
    note("只有 .c / .h 文件能来回切");
    return;
  }
  var stem = current.replace(/\.(c|h)$/iu, "");
  var suffix = /\.c$/iu.test(current) ? ".h" : ".c";
  var name = stem.split("/").pop();
  var candidates = [];
  var push = function (candidate) {
    if (typeof candidate === "string" && candidate !== "" && candidates.indexOf(candidate) < 0) candidates.push(candidate);
  };
  /* 只换后缀在 STM32 工程里通常落空：Core/Src/main.c 的头文件在 Core/Inc/main.h。 */
  push(stem + suffix);
  push(stem.replace(/(^|\/)Src\//u, "$1Inc/").replace(/(^|\/)Inc\//u, "$1Src/") + suffix);
  push("Core/Inc/" + name + suffix);
  push("Core/Src/" + name + suffix);
  var attempt = function (index) {
    if (index >= candidates.length) {
      note("没找到 " + name + suffix + "（试过 " + candidates.length + " 个位置）");
      return;
    }
    var candidate = candidates[index];
    callApi("GET", "file?file=" + encodeURIComponent(candidate) + "&projectDir=" + encodeURIComponent(projectDir)).then(function (result) {
      if (result && result.ok === true) {
        window.dispatchEvent(new CustomEvent("d32-open-location", { detail: { path: candidate, line: 1 } }));
        return;
      }
      attempt(index + 1);
    });
  };
  attempt(0);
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
      textDocument: { uri: lspDocumentUri(props) },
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

function lspReferencesTo(props, panel, anchor) {
  var view = props.view;
  /* S398：悬停框的「查看引用」要按鼠标停的那个符号查，而不是当前选区。 */
  var pos = typeof anchor === "number" ? anchor : view.state.selection.main.head;
  var line = view.state.doc.lineAt(pos);
  return lspAsk(props, "textDocument/references", {
    textDocument: { uri: lspDocumentUri(props) },
    position: { line: line.number - 1, character: pos - line.from },
    context: { includeDeclaration: true },
  }).then(function (out) {
    if (!out.ok) return props.note && props.note(out.error);
    var list = lspLocations(out.result);
    panel(list);
  });
}

/* S394：textDocument/signatureHelp（参数提示）。clangd 支持，VS Code 在输入 ( 与 , 时触发。 */
function lspSignatureAt(props) {
  var view = props.view;
  var head = view.state.selection.main.head;
  var before = view.state.doc.sliceString(Math.max(0, head - 1), head);
  if (before !== "(" && before !== ",") return Promise.resolve(null);
  var line = view.state.doc.lineAt(head);
  return lspAsk(props, "textDocument/signatureHelp", {
    textDocument: { uri: lspDocumentUri(props) },
    position: { line: line.number - 1, character: head - line.from },
  }).then(function (out) {
    if (!out.ok) return null;
    var result = out.result;
    if (!result || !Array.isArray(result.signatures) || result.signatures.length === 0) return null;
    var index = typeof result.activeSignature === "number" ? result.activeSignature : 0;
    var signature = result.signatures[index] || result.signatures[0];
    if (!signature || typeof signature.label !== "string") return null;
    return { result: result, signature: signature };
  });
}

/* S395：装饰层工厂。同符号高亮与后面的语义着色共用：一批 {from,to,class} 直接铺到视图上。
 * 客户端动态追加扩展（StateEffect.appendConfig），不用改 EditorState 的建法。 */
function lspMarkExtension(api) {
  var setMarks = api.StateEffect.define();
  var field = api.StateField.define({
    create: function () { return api.Decoration.none; },
    update: function (value, tr) {
      var mapped = value.map(tr.changes);
      for (var i = 0; i < tr.effects.length; i += 1) {
        if (tr.effects[i].is(setMarks)) return api.Decoration.set(tr.effects[i].value, true);
      }
      return mapped;
    },
    provide: function (self) { return api.EditorView.decorations.from(self); },
  });
  return {
    field: field,
    set: function (view, marks) {
      var sorted = (marks || []).slice().sort(function (a, b) { return a.from - b.from || a.to - b.to; });
      var decos = [];
      var limit = view.state.doc.length;
      sorted.forEach(function (mark) {
        if (!mark || mark.from < 0 || mark.from >= limit) return;
        var to = Math.min(mark.to, limit);
        if (to <= mark.from) return;
        decos.push(api.Decoration.mark({ class: String(mark.class || "d32-lsp-occurrence") }).range(mark.from, to));
      });
      view.dispatch({ effects: setMarks.of(decos) });
    },
  };
}


/* S400：调试装饰。断点画在行号槽（红点/空心点），当前停住的行画黄色箭头与整行底色。
 * 面板通过 window 事件把「哪些行有断点」「现在停在哪」推给编辑器，避免两套状态互相猜。 */
function d32NormPath(text) {
  return String(text === undefined || text === null ? "" : text).replace(/\\/g, "/").replace(/^\.\//u, "").replace(/\/+$/u, "");
}
/* S403：工程外的绝对路径（Windows 盘符或 POSIX 根）走只读页签，不再直接拒绝。 */
function d32IsExternalPath(path) {
  var text = d32NormPath(path);
  return /^[A-Za-z]:\//u.test(text) || text.charAt(0) === "/";
}
/* 这个文件是否在当前工程目录内；相对路径一律当作工程内（gdb 给的停住位置通常是绝对路径）。 */
function d32InsideProject(path, projectDir) {
  var text = d32NormPath(path).toLowerCase();
  if (text === "") return false;
  if (!d32IsExternalPath(text)) return true;
  var root = d32NormPath(projectDir).toLowerCase();
  if (root === "") return false;
  return text === root || text.indexOf(root + "/") === 0;
}
/* S405：嵌入式程序的「步入」只在工程内生效；一旦停到工程外（libgcc/newlib/工具链），
   立即 finish 回调用点，结果等价于步过，不会在库里停住。 */
function d32SamePath(a, b) {
  var left = d32NormPath(a).toLowerCase();
  var right = d32NormPath(b).toLowerCase();
  if (left === "" || right === "") return false;
  return left === right || left.slice(-(right.length + 1)) === "/" + right || right.slice(-(left.length + 1)) === "/" + left;
}
function debugMarkExtension(api) {
  var setBps = api.StateEffect.define();
  var setCurrent = api.StateEffect.define();
  var markerOn = new api.GutterMarker();
  markerOn.elementClass = "d32-bp-dot";
  var markerOff = new api.GutterMarker();
  markerOff.elementClass = "d32-bp-dot d32-bp-off";
  var markerCurrent = new api.GutterMarker();
  markerCurrent.elementClass = "d32-dbg-arrow";
  /* gutterLineClass 的 combine 是「后者覆盖前者」；两个 field 各 provide 一次只有最后一个生效。
    所以断点与当前行共用一个 field，再用 compute 一次产出整段 gutter 标记。 */
  var gutterField = api.StateField.define({
    create: function () { return { bps: [], current: 0 }; },
    update: function (value, tr) {
      var next = value;
      for (var i = 0; i < tr.effects.length; i += 1) {
        if (tr.effects[i].is(setBps)) next = { bps: tr.effects[i].value || [], current: next.current };
        if (tr.effects[i].is(setCurrent)) next = { bps: next.bps, current: Number(tr.effects[i].value) };
      }
      return next;
    },
  });
  var gutterProvider = api.gutterLineClass.compute([gutterField], function (state) {
    var value = state.field(gutterField);
    var entries = [];
    (value.bps || []).slice().sort(function (a, b) { return a.line - b.line; }).forEach(function (item) {
      var number = Number(item && item.line);
      if (!Number.isInteger(number) || number < 1 || number > state.doc.lines) return;
      entries.push({ from: state.doc.line(number).from, marker: item.enabled === false ? markerOff : markerOn });
    });
    var current = Number(value.current);
    if (Number.isInteger(current) && current >= 1 && current <= state.doc.lines) {
      entries.push({ from: state.doc.line(current).from, marker: markerCurrent });
    }
    /* RangeSetBuilder 要求严格按 from 递增：断点与当前行必须一起排序，
       否则停到断点上方时 add 会抛「Ranges must be added sorted」，整次 dispatch 失败，
       执行行既不移动也不滚动（S402）。 */
    entries.sort(function (a, b) { return a.from - b.from; });
    var builder = new api.RangeSetBuilder();
    entries.forEach(function (entry) { builder.add(entry.from, entry.from, entry.marker); });
    return builder.finish();
  });
  var currentLine = api.StateField.define({
    create: function () { return api.Decoration.none; },
    update: function (deco, tr) {
      deco = deco.map(tr.changes);
      for (var i = 0; i < tr.effects.length; i += 1) {
        if (!tr.effects[i].is(setCurrent)) continue;
        var number = Number(tr.effects[i].value);
        if (!Number.isInteger(number) || number < 1 || number > tr.state.doc.lines) return api.Decoration.none;
        var line = tr.state.doc.line(number);
        return api.Decoration.set([api.Decoration.line({ class: "d32-dbg-current" }).range(line.from)]);
      }
      return deco;
    },
    provide: function (self) { return api.EditorView.decorations.from(self); },
  });
  return { bpField: [gutterField, gutterProvider], currentGutter: [], currentLine: currentLine, setBps: setBps, setCurrent: setCurrent };
}

/* 把某一行滚到视口正中（S402）：`scrollIntoView: true` 只会把行挤进视口边缘，
   VS Code 停住/跳转时是把执行行放在中间。视图刚建或刚换正文时布局还没算完，
   所以排到下一帧、并在真正滚动前按当前文档重算位置。 */
function d32CenterEditorLine(view, api, lineNumber) {
  if (!view || !api || view.destroyed === true) return;
  var target = Math.round(Number(lineNumber));
  if (!Number.isFinite(target) || target < 1) return;
  var run = function () {
    if (!view.dom || view.dom.isConnected !== true || view.destroyed === true) return;
    var number = Math.min(target, view.state.doc.lines);
    var pos = view.state.doc.line(number).from;
    view.dispatch({ selection: { anchor: pos }, effects: api.EditorView.scrollIntoView(pos, { y: "center" }) });
  };
  if (typeof window !== "undefined" && typeof window.requestAnimationFrame === "function") {
    window.requestAnimationFrame(function () {
      window.requestAnimationFrame(run);
    });
  } else {
    run();
  }
}

function installDebugMarks(view, api, getFile, marks) {
  if (!marks) marks = debugMarkExtension(api);
  if (!marks) return;
  var apply = function (items) {
    if (!view.dom || view.dom.isConnected !== true) return;
    var file = String(getFile() || "");
    var picked = (items || []).filter(function (item) { return item && d32SamePath(item.file, file); });
    view.dispatch({ effects: marks.setBps.of(picked) });
  };
  var locate = function (detail) {
    if (!view.dom || view.dom.isConnected !== true) return;
    var file = String(getFile() || "");
    if (detail && detail.file && !d32SamePath(detail.file, file) && detail.rel) {
      /* 停住的位置不在当前文件：按 VS Code 的行为自动切过去。 */
      window.dispatchEvent(new CustomEvent("d32-open-location", { detail: { path: String(detail.rel), line: Number(detail.line) } }));
    }
    if (detail && detail.file && d32SamePath(detail.file, file) && Number(detail.line) > 0) {
      view.dispatch({ effects: marks.setCurrent.of(Number(detail.line)) });
      d32CenterEditorLine(view, api, Number(detail.line));
    } else {
      view.dispatch({ effects: marks.setCurrent.of(0) });
    }
  };
  var onBps = function (event) { apply(event.detail && event.detail.items); };
  var onLocation = function (event) { locate(event.detail || {}); };
  window.addEventListener("d32-debug-breakpoints", onBps);
  window.addEventListener("d32-debug-location", onLocation);
  /* 编辑器可能比事件晚建好：建立时先把最近一次状态补上。 */
  apply(window.__d32DebugBreakpoints || []);
  /* S404：只在「这个编辑器就是停住的文件」时补一次定位。跨文件事件已经由 live 的
     d32-debug-location 负责切页签；这里若无条件 locate，会把旧位置反复重放，
     用户切到别的文件又立刻被拽回停住的文件。 */
  var lastLocation = window.__d32DebugLocation;
  if (lastLocation && d32SamePath(lastLocation.file, getFile())) locate(lastLocation);
  view.dom.addEventListener("keydown", function (event) {
    if (event.key !== "F9" || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey) return;
    event.preventDefault();
    var head = view.state.selection.main.head;
    var line = view.state.doc.lineAt(head).number;
    window.dispatchEvent(new CustomEvent("d32-debug-event", { detail: { cmd: "toggleBreak", loc: String(getFile() || "") + ":" + line } }));
  });
  view.dom.addEventListener("mousedown", function (event) {
    if (event.button !== 0) return;
    var target = event.target instanceof Element ? event.target : null;
    if (target === null || target.closest(".cm-gutterElement") === null) return;
    /* 行号槽在正文坐标之外，posAtCoords 在这里拿不到位置（返回 null），
       所以按鼠标 y 换算到文档内的行块，再取行号（VS Code 的点行号槽打断点）。 */
    var block = typeof view.lineBlockAtHeight === "function" && typeof view.documentTop === "number"
      ? view.lineBlockAtHeight(event.clientY - view.documentTop)
      : null;
    if (block === null || block === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    var line = view.state.doc.lineAt(block.from).number;
    window.dispatchEvent(new CustomEvent("d32-debug-event", { detail: { cmd: "toggleBreak", loc: String(getFile() || "") + ":" + line } }));
  }, true);
}

/* 解析 gdb 的 info breakpoints：主行 + 缩进的「stop only if / ignore next / already hit」子行。 */
function parseBreakpointTable(text) {
  var rows = [];
  var current = null;
  String(text || "").split(/\r?\n/u).forEach(function (raw) {
    var head = /^\s*(\d+)\s+(breakpoint|hw watchpoint|watchpoint|hw breakpoint|catchpoint)\s+(\w+)\s+([yn])\s*(0x[0-9a-fA-F]+)?\s*(.*)$/u.exec(raw);
    if (head !== null) {
      current = { num: Number(head[1]), type: head[2], enabled: head[4] === "y", addr: head[5] || "", what: String(head[6] || "").trim(), condition: "", hitIgnore: 0, hits: 0, expr: "", func: "", file: "", line: 0, loc: "" };
      var wat = /^in\s+(\S+)\s+at\s+(.+?):(\d+)/u.exec(current.what);
      if (wat !== null) { current.func = wat[1]; current.file = wat[2]; current.line = Number(wat[3]); current.loc = wat[2] + ":" + wat[3]; }
      else if (/watchpoint/iu.test(current.type)) { current.expr = current.what; }
      rows.push(current);
      return;
    }
    if (current === null) return;
    var cond = /stop only if\s+(.+)$/u.exec(raw);
    if (cond !== null) { current.condition = cond[1].trim(); return; }
    var ignore = /ignore next\s+(\d+)\s+hits?/iu.exec(raw);
    if (ignore !== null) { current.hitIgnore = Number(ignore[1]); return; }
    var hit = /already hit\s+(\d+)\s+times?/iu.exec(raw);
    if (hit !== null) { current.hits = Number(hit[1]); return; }
    if (/^\s*$/u.test(raw)) { current = null; return; }
    if (current.what === "") current.what = raw.trim();
  });
  return rows.filter(function (row) { return Number.isInteger(row.num) && row.num > 0; });
}

/* 调试会话没开时，断点先记在本地（pending）；开会话后自动应用。
   合并时以 gdb 的断点表为准，同一位置不会重复显示。 */
function mergeDebugBreakpoints(gdbRows, pending) {
  var merged = [];
  var findAt = function (file, line) {
    for (var i = 0; i < merged.length; i += 1) {
      if (Number(merged[i].line) === Number(line) && d32SamePath(merged[i].file, file)) return merged[i];
    }
    return null;
  };
  (gdbRows || []).forEach(function (row) {
    if (!row || !Number.isInteger(Number(row.line)) || Number(row.line) < 1) return;
    var existing = findAt(row.file, row.line);
    if (existing !== null) Object.assign(existing, row, { pending: false });
    else merged.push(Object.assign({}, row, { pending: false }));
  });
  (pending || []).forEach(function (row) {
    if (!row || !Number.isInteger(Number(row.line)) || Number(row.line) < 1) return;
    if (findAt(row.file, row.line) !== null) return;
    merged.push({
      num: 0,
      type: "breakpoint",
      enabled: row.enabled !== false,
      addr: "",
      what: "",
      condition: String(row.condition || ""),
      hitIgnore: Number(row.hitIgnore) || 0,
      hits: 0,
      expr: "",
      func: "",
      file: String(row.file),
      line: Number(row.line),
      loc: String(row.file) + ":" + Number(row.line),
      pending: true,
    });
  });
  return merged;
}

/* 解析 -stack-list-frames：既认 MI 的 frame={...}，也认 CLI 的「#0 ... at file:line」。 */
function parseStackFrames(text) {
  var raw = String(text || "");
  var out = [];
  var mi = /frame=\{[^}]*?level="(\d+)"[^}]*?func="([^"]*)"[^}]*?file="([^"]*)"[^}]*?line="(\d+)"/gu;
  var match;
  while ((match = mi.exec(raw)) !== null) {
    out.push({ level: Number(match[1]), func: match[2], file: match[3], line: Number(match[4]), loc: match[3] + ":" + match[4] });
  }
  if (out.length > 0) return out;
  String(text || "").split(/\r?\n/u).forEach(function (line) {
    var found = /(?:#|^\s*)(\d+)\s+(?:0x[0-9a-fA-F]+\s+in\s+)?([A-Za-z_~][\w:~<>]*)\s*\([^)]*\)\s+at\s+(.+?):(\d+)/u.exec(line);
    if (found === null) {
      var bare = /^\s*(\d+)\s+(?:in\s+)?([A-Za-z_~][\w:~<>]*)\s+at\s+(.+?):(\d+)/u.exec(line);
      if (bare === null) return;
      out.push({ level: Number(bare[1]), func: bare[2], file: bare[3], line: Number(bare[4]), loc: bare[3] + ":" + bare[4] });
      return;
    }
    out.push({ level: Number(found[1]), func: found[2], file: found[3], line: Number(found[4]), loc: found[3] + ":" + found[4] });
  });
  return out.slice(0, 30);
}

/* 解析 info variables：按文件分段，保留 static 标记；只保留工程源码里的变量。 */
function parseGlobalVariableDefs(text, projectDir) {
  var out = [];
  var file = "";
  var pendingType = "";
  var root = String(projectDir || "").replace(/\\/gu, "/").replace(/\/+$/u, "").toLowerCase();
  String(text || "").split(/\r?\n/u).forEach(function (raw) {
    var line = raw.replace(/\s+$/u, "");
    var fileMatch = /^File (.+):$/u.exec(line);
    if (fileMatch !== null) {
      file = fileMatch[1];
      pendingType = "";
      return;
    }
    if (/^Non-debugging symbols:/u.test(line)) {
      file = "";
      pendingType = "";
      return;
    }
    var start = /^\s*(\d+):\s+(.*)$/u.exec(line);
    if (start !== null) {
      var type = start[2].trim();
      if (/\{\s*$/u.test(type)) {
        pendingType = type;
        return;
      }
      var matched = /^(.*?)\b([A-Za-z_]\w*)\s*(\[[^\]]*\])?;$/u.exec(type);
      if (matched === null) return;
      var typeText = matched[1].trim() + (matched[3] === undefined ? "" : matched[3]);
      out.push({
        name: matched[2],
        type: typeText,
        file: file,
        line: Number(start[1]),
        static: /(^|\s)static\s/u.test(matched[1]),
      });
      return;
    }
    if (pendingType !== "") {
      var end = /^\}\s*([A-Za-z_]\w*)\s*;$/u.exec(line);
      if (end !== null) {
        out.push({
          name: end[1],
          type: pendingType,
          file: file,
          line: 0,
          static: /(^|\s)static\s/u.test(pendingType),
        });
        pendingType = "";
      }
    }
  });
  return out.filter(function (item) {
    var path = String(item.file || "").replace(/\\/gu, "/").toLowerCase();
    if (root === "" || path.indexOf(root + "/") !== 0) return false;
    return !/\/(drivers|middlewares|cmsis)\//u.test(path);
  });
}

/* 解析 locals / arguments：优先 MI 的 name="x",value="1"，否则退回「x = 1」行。 */
function parseVariables(text) {
  var raw = String(text || "");
  var out = [];
  var seen = {};
  var mi = /name="([^"]+)"[^}]*?value="((?:[^"\\]|\\.)*)"/gu;
  var match;
  while ((match = mi.exec(raw)) !== null) {
    if (seen[match[1]]) continue;
    seen[match[1]] = true;
    out.push({ name: match[1], value: match[2].replace(/\\"/gu, '"') });
  }
  if (out.length > 0) return out.slice(0, 80);
  raw.split(/\r?\n/u).forEach(function (line) {
    var kv = /^\s*([A-Za-z_][\w.\[\]]*)\s*(?:=|\([^)]*\))\s*(.+)$/u.exec(line);
    if (kv !== null && !/^\^/u.test(line.trim())) out.push({ name: kv[1], value: kv[2].trim() });
  });
  return out.slice(0, 80);
}

/* 核心寄存器 CLI（info registers）：r0 0x... / sp / pc / xPSR。 */
  function parseRegisterList(text) {
  var out = [];
  String(text || "").split(/\r?\n/u).forEach(function (line) {
    var match = /^\s*(r\d+|sp|lr|pc|xpsr|cpsr|msp|psp|primask|basepri|faultmask|control)\s+(0x[0-9a-fA-F]+|-?\d+)/iu.exec(line);
    if (match !== null) out.push({ name: match[1], value: match[2] });
  });
    return out;
  }

  /* gdb `x/Nxw base` 的内存转储：每行先给起始地址，后面跟着若干个 32 位字。
     返回 address → 0x... 的 Map，给外设树一次读取整个外设寄存器用。 */
  function parseGdbMemoryWords(text) {
    var words = new Map();
    String(text || "").split(/\r?\n/u).forEach(function (line) {
      var match = /^\s*(0x[0-9a-fA-F]+)(?:\s*<[^>]*>)?:\s*((?:0x[0-9a-fA-F]+\s*)+)$/u.exec(line);
      if (match === null) return;
      var address = parseInt(match[1], 16);
      if (!Number.isFinite(address)) return;
      var tokens = match[2].match(/0x[0-9a-fA-F]+/gu) || [];
      tokens.forEach(function (token) {
        words.set(address, token);
        address += 4;
      });
    });
    return words;
  }

/* 核心寄存器：-data-list-register-names / -values 的 MI 输出。 */
function parseRegisterNames(text) {
  var match = /names=\[([\s\S]*?)\]/u.exec(String(text || ""));
  if (match === null) return [];
  var out = [];
  var re = /"([^"]*)"/gu;
  var item;
  while ((item = re.exec(match[1])) !== null) out.push(item[1]);
  return out;
}
function parseRegisterValues(text) {
  var out = [];
  var re = /number="(\d+)"[^}]*?value="([^"]*)"/gu;
  var match;
  while ((match = re.exec(String(text || ""))) !== null) out.push({ number: Number(match[1]), value: match[2] });
  return out;
}

/* 从 continue/step 的返回里找停住位置与原因。 */
function parseStopped(text) {
  var raw = String(text || "");
  var mi = /\*stopped[^\n]*?reason="([^"]*)"[^\n]*?frame=\{([^}]*)\}/u.exec(raw);
  if (mi !== null) {
    var body = mi[2];
    var file = /file="([^"]+)"/u.exec(body);
    var line = /line="(\d+)"/u.exec(body);
    var func = /func="([^"]+)"/u.exec(body);
    return { reason: mi[1], file: file === null ? "" : file[1], line: line === null ? 0 : Number(line[1]), func: func === null ? "" : func[1] };
  }
  var cli = /(?:Breakpoint\s+\d+|Temporary breakpoint\s+\d+|Watchpoint\s+\d+)[^\n]*?(?:in\s+)?([A-Za-z_~][\w:~<>]*)\s*\([^)]*\)\s+at\s+(.+?):(\d+)/u.exec(raw);
  if (cli !== null) return { reason: "stop", file: cli[2], line: Number(cli[3]), func: cli[1] };
  var bare = /\bat\s+(.+?):(\d+)/u.exec(raw);
  if (bare !== null) return { reason: "stop", file: bare[1], line: Number(bare[2]), func: "" };
  return null;
}

/* S398：语义着色。clangd 的 semanticTokens/full 只回 5 元组增量，legend 从 /lsp/status 取。 */
function decodeSemanticTokens(data, legend) {
  var types = legend && Array.isArray(legend.tokenTypes) ? legend.tokenTypes : [];
  var mods = legend && Array.isArray(legend.tokenModifiers) ? legend.tokenModifiers : [];
  var out = [];
  var line = 0;
  var start = 0;
  for (var i = 0; i + 4 < data.length; i += 5) {
    var deltaLine = Number(data[i]) || 0;
    var deltaStart = Number(data[i + 1]) || 0;
    var length = Number(data[i + 2]) || 0;
    var type = Number(data[i + 3]) || 0;
    var bits = Number(data[i + 4]) || 0;
    line += deltaLine;
    start = deltaLine === 0 ? start + deltaStart : deltaStart;
    if (length <= 0) continue;
    var modifiers = [];
    for (var bit = 0; bit < mods.length; bit += 1) {
      if ((bits & (1 << bit)) !== 0) modifiers.push(String(mods[bit]));
    }
    out.push({ line: line, start: start, length: length, type: String(types[type] || ""), modifiers: modifiers });
  }
  return out;
}

function lspSemanticClasses(token) {
  var classes = ["d32-sem"];
  var type = String(token && token.type ? token.type : "").replace(/[^A-Za-z0-9_-]/gu, "");
  if (type !== "") classes.push("d32-sem-" + type);
  var modifiers = token && Array.isArray(token.modifiers) ? token.modifiers : [];
  ["deprecated", "static", "readonly", "definition", "declaration"].forEach(function (name) {
    if (modifiers.indexOf(name) >= 0) classes.push("d32-sem-" + name);
  });
  return classes.join(" ");
}

function lspSemanticExtension(api) {
  var setTokens = api.StateEffect.define();
  var field = api.StateField.define({
    create: function () { return api.Decoration.none; },
    update: function (value, tr) {
      var mapped = value.map(tr.changes);
      for (var i = 0; i < tr.effects.length; i += 1) {
        if (tr.effects[i].is(setTokens)) return api.Decoration.set(tr.effects[i].value, true);
      }
      return mapped;
    },
    provide: function (self) { return api.EditorView.decorations.from(self); },
  });
  return {
    field: field,
    set: function (view, tokens) {
      var decos = [];
      var doc = view.state.doc;
      var sorted = (tokens || []).slice().sort(function (a, b) { return a.line - b.line || a.start - b.start; });
      sorted.forEach(function (token) {
        if (!token || token.line < 0 || token.line >= doc.lines) return;
        var line = doc.line(token.line + 1);
        var from = Math.min(line.from + token.start, line.to);
        var to = Math.min(from + token.length, line.to);
        if (to <= from) return;
        decos.push(api.Decoration.mark({ class: lspSemanticClasses(token) }).range(from, to));
      });
      view.dispatch({ effects: setTokens.of(decos) });
    },
  };
}

/* S397：Peek 右侧预览的 C 语法高亮。VS Code 用 TextMate，这里用够用的小分词器：
 * 注释/字符串/预处理/数字/关键字/类型/函数调用着色，跨行块注释按状态延续。 */
var LSP_C_KEYWORDS = { if: 1, else: 1, for: 1, while: 1, do: 1, switch: 1, case: 1, default: 1, break: 1, continue: 1, return: 1, goto: 1, sizeof: 1, static: 1, const: 1, volatile: 1, extern: 1, inline: 1, typedef: 1, struct: 1, union: 1, enum: 1, register: 1, auto: 1 };
var LSP_C_TYPES = { void: 1, char: 1, short: 1, int: 1, long: 1, float: 1, double: 1, signed: 1, unsigned: 1, uint8_t: 1, uint16_t: 1, uint32_t: 1, uint64_t: 1, int8_t: 1, int16_t: 1, int32_t: 1, size_t: 1, bool: 1 };

function lspEscapeHtml(text) {
  return String(text).replace(/[&<>"]/gu, function (ch) {
    if (ch === "&") return "&amp;";
    if (ch === "<") return "&lt;";
    if (ch === ">") return "&gt;";
    return "&quot;";
  });
}

/* 从文件开头扫到 from 之前，算出块注释状态（预览窗口可能从注释中间开始）。 */
function lspCommentStateAt(lines, from) {
  var inComment = false;
  for (var i = 0; i < lines.length; i += 1) {
    var row = lines[i];
    if (!row || typeof row.line !== "number" || row.line >= from) break;
    var text = String(row.text === undefined ? "" : row.text);
    var index = 0;
    while (index < text.length) {
      if (inComment) {
        var endAt = text.indexOf("*/", index);
        if (endAt < 0) break;
        inComment = false;
        index = endAt + 2;
        continue;
      }
      var openAt = text.indexOf("/*", index);
      var slashAt = text.indexOf("//", index);
      if (openAt < 0) break;
      if (slashAt >= 0 && slashAt < openAt) break;
      inComment = true;
      index = openAt + 2;
    }
  }
  return { inComment: inComment };
}

function lspHighlightCLine(text, state) {
  var source = String(text === undefined ? "" : text);
  var inComment = state && state.inComment === true;
  var out = "";
  var i = 0;
  while (i < source.length) {
    if (inComment) {
      var endAt = source.indexOf("*/", i);
      if (endAt < 0) { out += '<span class="d32-syn-com">' + lspEscapeHtml(source.slice(i)) + "</span>"; break; }
      out += '<span class="d32-syn-com">' + lspEscapeHtml(source.slice(i, endAt + 2)) + "</span>";
      i = endAt + 2;
      inComment = false;
      continue;
    }
    if (source.slice(i, i + 2) === "/*") { inComment = true; continue; }
    if (source.slice(i, i + 2) === "//") { out += '<span class="d32-syn-com">' + lspEscapeHtml(source.slice(i)) + "</span>"; break; }
    var ch = source.charAt(i);
    if (ch === "\"" || ch === "'") {
      var quote = ch;
      var j = i + 1;
      while (j < source.length) {
        if (source.charAt(j) === "\\") { j += 2; continue; }
        if (source.charAt(j) === quote) { j += 1; break; }
        j += 1;
      }
      out += '<span class="d32-syn-str">' + lspEscapeHtml(source.slice(i, j)) + "</span>";
      i = j;
      continue;
    }
    if (i === 0 && ch === "#") { out += '<span class="d32-syn-pp">' + lspEscapeHtml(source) + "</span>"; break; }
    if (/[0-9]/u.test(ch)) {
      var num = /^[0-9][0-9a-fA-FxX._]*/u.exec(source.slice(i));
      var number = num ? num[0] : ch;
      out += '<span class="d32-syn-num">' + lspEscapeHtml(number) + "</span>";
      i += number.length;
      continue;
    }
    if (/[A-Za-z_]/u.test(ch)) {
      var m = /^[A-Za-z_][A-Za-z0-9_]*/u.exec(source.slice(i));
      var word = m ? m[0] : ch;
      var cls = "";
      if (LSP_C_KEYWORDS[word] === 1) cls = "d32-syn-kw";
      else if (LSP_C_TYPES[word] === 1) cls = "d32-syn-type";
      else if (source.charAt(i + word.length) === "(") cls = "d32-syn-fn";
      else if (/^[A-Z][A-Z0-9_]+$/u.test(word)) cls = "d32-syn-pp";
      out += cls === "" ? lspEscapeHtml(word) : '<span class="' + cls + '">' + lspEscapeHtml(word) + "</span>";
      i += word.length;
      continue;
    }
    out += lspEscapeHtml(ch);
    i += 1;
  }
  return { html: out, inComment: inComment };
}

/* S395：引用用 VS Code 的内联 Peek：左列引用、右列目标行上下文，↑↓ 选、Enter 跳、Esc 关。
 * 侧栏面板仍保留给「查找所有引用」。 */
function lspPeekReferences(props, items, anchor) {
  var view = props.view;
  /* S396：Peek 挂到 body 上、用视口坐标 —— 之前挂在编辑器 host 里，会被右侧会话栏盖住，
   * 叉号点不到；而且 host 的 overflow 会把面板裁掉一截。 */
  var existing = document.querySelector(".d32-lsp-peek");
  if (existing) existing.remove();
  if (!Array.isArray(items) || items.length === 0) { if (props.note) props.note("没找到引用"); return; }
  var projectDir = String(props.projectDir || "");
  var at = anchor === undefined || anchor === null ? null : view.coordsAtPos(anchor);
  var left = at ? at.left : 8;
  var top = at ? at.bottom + 6 : 8;
  left = Math.min(Math.max(8, left), Math.max(8, window.innerWidth - 612));
  top = Math.min(Math.max(8, top), Math.max(8, window.innerHeight - 312));
  var box = document.createElement("div");
  box.className = "d32-lsp-peek";
  box.style.left = left + "px";
  box.style.top = top + "px";
  box.tabIndex = -1;
  box.setAttribute("role", "dialog");
  var head = document.createElement("div");
  head.className = "d32-lsp-peek-head";
  var title = document.createElement("span");
  title.style.flex = "1 1 auto";
  title.textContent = "引用 " + String(items.length) + " 处";
  var close = document.createElement("button");
  close.type = "button";
  close.className = "d32-lsp-refs-close";
  close.textContent = "×";
  close.title = "关闭（Esc）";
  head.appendChild(title);
  head.appendChild(close);
  var body = document.createElement("div");
  body.className = "d32-lsp-peek-body";
  var list = document.createElement("div");
  list.className = "d32-lsp-peek-list";
  var code = document.createElement("pre");
  code.className = "d32-lsp-peek-code";
  body.appendChild(list);
  body.appendChild(code);
  box.appendChild(head);
  box.appendChild(body);
  var buttons = [];
  var cache = {};
  var selected = 0;
  var paintCode = function (file, item) {
    if (!file || !Array.isArray(file.lines)) { code.textContent = "（这个文件不能预览）"; return; }
    var target = Number(item.line) || 1;
    /* S397：预览给足上下文（±20 行），超出面板高度就滚动；打开时把命中行滚到中间。 */
    var from = Math.max(1, target - 20);
    var to = target + 20;
    var rows = [];
    var targetIndex = -1;
    var state = lspCommentStateAt(file.lines, from);
    file.lines.forEach(function (row) {
      if (!row || typeof row.line !== "number" || row.line < from || row.line > to) return;
      var marker = row.line === target ? ">" : " ";
      if (row.line === target) targetIndex = rows.length;
      var painted = lspHighlightCLine(row.text, state);
      state = { inComment: painted.inComment };
      rows.push('<span class="d32-lsp-peek-no">' + lspEscapeHtml(marker + String(row.line).padStart(4, " ")) + "</span>  " + painted.html);
    });
    code.innerHTML = rows.length > 0 ? rows.join("\n") : "（目标行不在返回范围内）";
    if (targetIndex >= 0) {
      var lineHeight = 16.5;
      code.scrollTop = Math.max(0, targetIndex * lineHeight - code.clientHeight / 2 + lineHeight / 2);
    }
  };
  var loadPreview = function (item) {
    var key = String(item.path);
    if (cache[key] !== undefined) { paintCode(cache[key], item); return; }
    code.textContent = "载入中…";
    var rel = lspRelPathOf(projectDir, item.path);
    callApi("GET", "file?file=" + encodeURIComponent(rel) + "&projectDir=" + encodeURIComponent(projectDir))
      .then(function (response) {
        var payload = apiPayload(response);
        var file = payload && payload.file ? payload.file : null;
        cache[key] = file;
        if (!items[selected] || items[selected].path !== item.path) return;
        paintCode(file, item);
      })
      .catch(function () { cache[key] = null; code.textContent = "（预览失败）"; });
  };
  var select = function (index) {
    if (buttons.length === 0) return;
    selected = (index + buttons.length) % buttons.length;
    buttons.forEach(function (button, i) { button.setAttribute("data-active", i === selected ? "1" : "0"); });
    loadPreview(items[selected]);
  };
  items.slice(0, 200).forEach(function (item, index) {
    var button = document.createElement("button");
    button.type = "button";
    button.className = "d32-lsp-peek-ref";
    button.textContent = lspRelPathOf(projectDir, item.path) + ":" + String(item.line);
    button.addEventListener("click", function () {
      /* S397：VS Code 的 Peek 点引用只跳转、不关框；只有 × 或 Esc 才关。 */
      select(index);
      window.dispatchEvent(new CustomEvent("d32-open-location", { detail: { path: item.path, line: item.line } }));
    });
    list.appendChild(button);
    buttons.push(button);
  });
  /* S397：按 VS Code 的语义，Peek 只在 × 或 Esc 时关闭：点外面、滚动编辑器都不关。 */
  var closed = false;
  var closeBox = function () {
    if (closed) return;
    closed = true;
    box.remove();
  };
  box.addEventListener("keydown", function (event) {
    if (event.key === "ArrowDown") { event.preventDefault(); select(selected + 1); }
    else if (event.key === "ArrowUp") { event.preventDefault(); select(selected - 1); }
    else if (event.key === "Enter") { event.preventDefault(); if (buttons[selected]) buttons[selected].click(); }
    else if (event.key === "Escape") { event.preventDefault(); closeBox(); }
  });
  close.addEventListener("click", function () { closeBox(); });
  document.body.appendChild(box);
  box.focus();
  select(0);
  return box;
}

function lspHoverAt(props, x, y) {
  var view = props.view;
  var rect0 = view.dom.getBoundingClientRect();
  var coords = view.posAtCoords({ x: x, y: y });
  if (coords === null || coords === undefined) coords = view.posAtCoords({ x: x - rect0.left, y: y - rect0.top });
  if (coords === null || coords === undefined) return Promise.resolve();
  var line = view.state.doc.lineAt(coords);
  return lspAsk(props, "textDocument/hover", {
    textDocument: { uri: lspDocumentUri(props) },
    position: { line: line.number - 1, character: coords - line.from },
  }).then(function (out) {
    var box = function (text) {
      var hoverNode = lspShowBox(document.body, x + 12, y + 14, function (node) {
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
        /* S398：悬停框底部给两个 VS Code 式快捷入口（查看定义 / 查看引用）。 */
        var foot = document.createElement("div");
        foot.className = "d32-lsp-hover-actions";
        foot.addEventListener("mousedown", function (event) { event.preventDefault(); event.stopPropagation(); });
        var go = document.createElement("button");
        go.type = "button";
        go.textContent = "转到定义";
        go.addEventListener("click", function (event) { event.preventDefault(); event.stopPropagation(); node.remove(); lspGoto(props, coords); });
        var refs = document.createElement("button");
        refs.type = "button";
        refs.textContent = "查看引用";
        refs.addEventListener("click", function (event) {
          event.preventDefault();
          event.stopPropagation();
          node.remove();
          lspReferencesTo(props, function (list) { lspPeekReferences(props, list, coords); }, coords);
        });
        foot.appendChild(go);
        foot.appendChild(refs);
        node.appendChild(foot);
      });
      if (hoverNode) {
        hoverNode.setAttribute("data-keep", "0");
        hoverNode.addEventListener("mouseenter", function () { hoverNode.setAttribute("data-keep", "1"); });
        hoverNode.addEventListener("mouseleave", function () { hoverNode.remove(); });
      }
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

/* S391：面板里的 current 是工程相对路径，clangd 只认绝对路径的 file URI。
 * 以前 hover / 转到定义 / 找引用 直接把相对路径拼成 file:///Core/Src/main.c，
 * clangd 回 "trying to get AST for non-added document"，三项一起失效。 */
function lspDocumentUri(props) {
  var dir = props && typeof props.projectDir === "string" ? props.projectDir : "";
  var cur = props && typeof props.current === "string" ? props.current : "";
  if (cur === "") return lspUriOf("");
  if (/^[A-Za-z]:[\\/]/u.test(cur) || cur.charAt(0) === "/") return lspUriOf(cur);
  if (dir === "") return lspUriOf(cur);
  return lspAbsUri(dir, cur);
}

/** LSP 的 CompletionItemKind → CM6 的图标类型。 */
function completionTypeOf(kind) {
  if (kind === 3) return "function";
  if (kind === 2) return "method";
  if (kind === 4) return "constructor";
  if (kind === 5) return "field";
  if (kind === 10) return "property";
  if (kind === 6 || kind === 9) return "variable";
  if (kind === 7) return "class";
  if (kind === 8) return "interface";
  if (kind === 22) return "struct";
  if (kind === 13) return "enum";
  if (kind === 20 || kind === 21) return "constant";
  if (kind === 14) return "keyword";
  if (kind === 24) return "operator";
  if (kind === 25) return "type";
  return "text";
}

/** clangd 的 result 既可能是数组，也可能是 {items}；两种都认。 */
function completionOptions(response) {
  /* callApi 回 {ok:true, value:{ok:true, result}}：只看 .data/.result 永远取不到，补全就永远不出层（S391）。 */
  const result = lspResultOf(response);
  const list = Array.isArray(result) ? result : result && Array.isArray(result.items) ? result.items : [];
  const options = [];
  for (const item of list) {
    if (item === null || typeof item !== "object" || typeof item.label !== "string") continue;
    /* S395：补全也按 VS Code 的形态给：图标类型、签名行（labelDetails）、文档面板、snippet 落文本。 */
    let apply = item.label;
    if (item.textEdit && typeof item.textEdit.newText === "string" && item.textEdit.newText !== "") apply = item.textEdit.newText;
    else if (typeof item.insertText === "string" && item.insertText !== "") apply = item.insertText;
    if (item.insertTextFormat === 2) apply = lspPlainSnippet(apply);
    const option = { label: item.label, type: completionTypeOf(item.kind), apply: apply };
    let detail = typeof item.detail === "string" ? item.detail : "";
    if (detail === "" && item.labelDetails && typeof item.labelDetails.detail === "string") detail = item.labelDetails.detail;
    if (detail !== "") option.detail = detail.slice(0, 80);
    let info = typeof item.documentation === "string" ? item.documentation : item.documentation && typeof item.documentation.value === "string" ? item.documentation.value : "";
    if (info === "" && item.labelDetails && typeof item.labelDetails.description === "string") info = item.labelDetails.description;
    if (info !== "") option.info = info.slice(0, 800);
    if (item.deprecated === true) option.detail = (option.detail === undefined ? "" : option.detail + " ") + "（已弃用）";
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

/** S395：callApi 的包装层数不固定（{ok,value} / {ok,data} / 直出），带 file/diagnostics/skipped 的那层才是载荷。 */
function apiPayload(response) {
  var node = response;
  var guard = 0;
  while (node && typeof node === "object" && guard < 6) {
    if (node.file !== undefined || node.diagnostics !== undefined || node.files !== undefined || node.skipped !== undefined) return node;
    node = node.value !== undefined ? node.value : node.data !== undefined ? node.data : null;
    guard += 1;
  }
  return response;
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
  /* VS Code 的 F2 是就地改名：输入框压在符号上，里面填好原名并全选（S392）。 */
  var column = pos - line.from;
  var start = column;
  var end = column;
  while (start > 0 && /[A-Za-z0-9_]/u.test(line.text.charAt(start - 1))) start -= 1;
  while (end < line.text.length && /[A-Za-z0-9_]/u.test(line.text.charAt(end))) end += 1;
  var currentName = line.text.slice(start, end);
  var wrap = document.createElement("div");
  wrap.className = "d32-lsp-rename";
  var input = document.createElement("input");
  input.className = "d32-lsp-rename-input";
  input.value = currentName;
  input.setAttribute("spellcheck", "false");
  input.placeholder = "新名字，回车提交";
  wrap.appendChild(input);
  var hint = document.createElement("div");
  hint.className = "d32-lsp-rename-hint";
  hint.textContent = "回车重命名，Esc 取消";
  wrap.appendChild(hint);
  document.body.appendChild(wrap);
  var coords = typeof view.coordsAtPos === "function" ? view.coordsAtPos(pos) : null;
  if (coords) {
    wrap.style.left = Math.round(coords.left) + "px";
    wrap.style.top = Math.round(coords.bottom + 6) + "px";
    wrap.style.minWidth = Math.max(140, (currentName.length + 8) * 8) + "px";
  } else {
    var rect = view.dom.getBoundingClientRect();
    wrap.style.left = Math.round(rect.left + 80) + "px";
    wrap.style.top = Math.round(rect.top + 40) + "px";
  }
  input.focus();
  input.select();
  var close = function () { if (wrap.parentNode) wrap.parentNode.removeChild(wrap); };
  input.addEventListener("input", function () { hint.textContent = "回车重命名，Esc 取消"; input.classList.remove("d32-lsp-rename-bad"); });
  input.addEventListener("keydown", function (event) {
    if (event.key === "Escape") { event.preventDefault(); close(); view.focus(); return; }
    if (event.key !== "Enter") return;
    event.preventDefault();
    var next = input.value.trim();
    if (next === "" || next === currentName) { close(); view.focus(); return; }
    if (/^[A-Za-z_][A-Za-z0-9_]*$/u.test(next) !== true) {
      input.classList.add("d32-lsp-rename-bad");
      hint.textContent = "标识符只能由字母、数字、下划线组成，且不能以数字开头";
      return;
    }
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
      if (changes.length > 0) {
        view.dispatch({ changes: changes });
        /* 输入框一关焦点就掉到 body：不回焦的话接着打字和 Ctrl+Z 都不生效（S391）。 */
        view.focus();
      }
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
  /* 鼠标移出编辑器只该关悬停，不该关右键菜单（S392）。 */
  /* S395：延迟 180ms 再收，给「鼠标从编辑器移进悬停框」留时间；框自己标了 data-keep 就不收。 */
  var hideTimer = 0;
  var hideBox = function (force) {
    clearTimeout(hideTimer);
    var run = function () {
      var boxes = document.querySelectorAll(".d32-lsp-pop:not(.d32-lsp-menu)");
      for (var i = 0; i < boxes.length; i += 1) {
        if (force !== true && boxes[i].getAttribute("data-keep") === "1") continue;
        boxes[i].remove();
      }
    };
    if (force === true) run();
    else hideTimer = setTimeout(run, 180);
  };
  /* S393：滚动与窗口缩放强制收起（VS Code 同样处理，否则框会飘在错的位置）。 */
  view.scrollDOM.addEventListener("scroll", function () { hideBox(true); }, { passive: true });
  window.addEventListener("resize", function () { hideBox(true); });

  /* S394：参数提示。输入 ( 或 , 时问一次 clangd，Esc / 点击别处自动关（lspShowBox 已处理）。 */
  var sigSeq = 0;
  var sigBox = null;
  var clearSig = function () {
    if (sigBox && sigBox.parentNode) sigBox.remove();
    sigBox = null;
  };
  var showSig = function () {
    var p = withView();
    var seq = ++sigSeq;
    lspSignatureAt(p).then(function (hit) {
      if (seq !== sigSeq || hit === null) return;
      clearSig();
      var head = p.view.state.selection.main.head;
      var at = p.view.coordsAtPos(head);
      if (at === null || at === undefined) return;
      var result = hit.result;
      var signature = hit.signature;
      var params = Array.isArray(signature.parameters) ? signature.parameters : [];
      var active = typeof result.activeParameter === "number" ? result.activeParameter : (typeof signature.activeParameter === "number" ? signature.activeParameter : -1);
      sigBox = lspShowBox(document.body, at.left + 8, at.bottom + 6, function (node) {
        node.className += " d32-lsp-sig";
        var code = document.createElement("pre");
        code.className = "d32-lsp-code";
        code.textContent = signature.label;
        node.appendChild(code);
        var meta = document.createElement("div");
        meta.className = "d32-lsp-menu-key";
        var activeLabel = active >= 0 && params[active] && typeof params[active].label === "string" ? params[active].label : "";
        meta.textContent = (params.length > 0 && active >= 0 ? "参数 " + (active + 1) + "/" + params.length + (activeLabel !== "" ? "：" + activeLabel : "") : "无参数") + " · Esc 关闭";
        node.appendChild(meta);
        var doc = active >= 0 && params[active] ? params[active].documentation : null;
        var docText = typeof doc === "string" ? doc : doc && typeof doc.value === "string" ? doc.value : "";
        if (docText !== "") {
          var d = document.createElement("div");
          d.style.marginTop = "4px";
          d.textContent = lspStripMarkup(docText).slice(0, 600);
          node.appendChild(d);
        }
      });
    });
  };
  view.dom.addEventListener("keyup", function (event) {
    if (event.key === "Escape") { sigSeq += 1; clearSig(); return; }
    if (event.key.length !== 1) return;
    var p = withView();
    var head = p.view.state.selection.main.head;
    var ch = p.view.state.doc.sliceString(Math.max(0, head - 1), head);
    sigSeq += 1;
    clearSig();
    if (ch === "(" || ch === ",") showSig();
  });

  /* S395：两条「光标一动」的能力——同一符号高亮（documentHighlight）与行内代码动作灯泡（codeAction）。
   * 都做去抖，避免每次移动都打 clangd；菜单开着时让路。 */
  var marks = null;
  try {
    marks = lspMarkExtension(api);
    view.dispatch({ effects: api.StateEffect.appendConfig.of(marks.field) });
  } catch (error) { void error; marks = null; }
  /* S398：语义着色层（clangd 的 semanticTokens/full）。legend 从 /lsp/status 取，取不到就静默跳过。 */
  var semanticMarks = null;
  try {
    semanticMarks = lspSemanticExtension(api);
    view.dispatch({ effects: api.StateEffect.appendConfig.of(semanticMarks.field) });
  } catch (error) { void error; semanticMarks = null; }
  var semanticLegend = null;
  var semanticSeq = 0;
  var semanticTimer = 0;
  var refreshSemantic = function () {
    if (semanticMarks === null || semanticLegend === null) return;
    clearTimeout(semanticTimer);
    semanticTimer = setTimeout(function () {
      var p = withView();
      if (!p.view || p.view.destroyed === true) return;
      var seq = ++semanticSeq;
      lspAsk(p, "textDocument/semanticTokens/full", { textDocument: { uri: lspDocumentUri(p) } }).then(function (out) {
        if (seq !== semanticSeq || !p.view || p.view.destroyed === true) return;
        var data = out && out.ok === true && out.result && Array.isArray(out.result.data) ? out.result.data : [];
        semanticMarks.set(p.view, decodeSemanticTokens(data, semanticLegend));
      }).catch(function () { /* 语义着色失败不影响编辑 */ });
    }, 450);
  };
  var loadSemanticLegend = function () {
    var p = withView();
    if (typeof p.projectDir !== "string" || p.projectDir === "") return;
    callApi("POST", "lsp/status", { projectDir: p.projectDir }).then(function (response) {
      /* callApi 的包装层不固定（{ok,value}/{ok,data}/直出），逐层找 capabilities。 */
      var capabilities = null;
      var node = response;
      for (var i = 0; i < 5 && node && typeof node === "object"; i += 1) {
        if (node.capabilities) { capabilities = node.capabilities; break; }
        node = node.value !== undefined ? node.value : node.data !== undefined ? node.data : null;
      }
      var legend = capabilities && capabilities.semanticTokensLegend ? capabilities.semanticTokensLegend : null;
      if (!legend || !Array.isArray(legend.tokenTypes) || legend.tokenTypes.length === 0) return;
      semanticLegend = legend;
      refreshSemantic();
    }).catch(function () { /* 老宿主没有这项能力 */ });
  };
  var occurrenceSeq = 0;
  var occurrenceTimer = 0;
  var refreshOccurrences = function () {
    if (marks === null) return;
    clearTimeout(occurrenceTimer);
    occurrenceTimer = setTimeout(function () {
      var p = withView();
      if (!p.view || p.view.destroyed === true) return;
      if (document.querySelector(".d32-lsp-menu") !== null) return;
      var head = p.view.state.selection.main.head;
      var line = p.view.state.doc.lineAt(head);
      var seq = ++occurrenceSeq;
      lspAsk(p, "textDocument/documentHighlight", {
        textDocument: { uri: lspDocumentUri(p) },
        position: { line: line.number - 1, character: head - line.from },
      }).then(function (out) {
        if (seq !== occurrenceSeq || !p.view || p.view.destroyed === true) return;
        var list = out && out.ok === true && Array.isArray(out.result) ? out.result : [];
        var mapped = [];
        list.forEach(function (item) {
          if (!item || !item.range) return;
          var from = lspOffsetOf(p.view.state.doc, item.range.start);
          var to = lspOffsetOf(p.view.state.doc, item.range.end);
          if (from >= 0 && to > from) mapped.push({ from: from, to: to, class: item.kind === 3 ? "d32-lsp-occurrence d32-lsp-occurrence-write" : "d32-lsp-occurrence" });
        });
        marks.set(p.view, mapped);
      }).catch(function () { /* 语言服务没起来时安静跳过 */ });
    }, 140);
  };
  var actionSeq = 0;
  var actionTimer = 0;
  var bulb = null;
  var removeBulb = function () { if (bulb !== null && bulb.parentNode) bulb.remove(); bulb = null; };
  /* 从 action（或 resolve 回来的 action）里找 WorkspaceEdit：clangd 放在 command.arguments[0]，
   * 有的服务端才走 codeAction/resolve；两路都认（S395/S398）。 */
  var editOfAction = function (action) {
    if (!action) return null;
    var candidates = [];
    if (action.edit) candidates.push(action.edit);
    if (action.command) {
      if (Array.isArray(action.command.arguments)) candidates = candidates.concat(action.command.arguments);
    }
    if (Array.isArray(action.arguments)) candidates = candidates.concat(action.arguments);
    for (var i = 0; i < candidates.length; i += 1) {
      var argument = candidates[i];
      if (argument && (argument.changes || argument.documentChanges)) return argument;
    }
    return null;
  };
  var applyAction = function (p, action, lineNumber, resolved) {
    var edit = editOfAction(action);
    if (edit === null && resolved !== true && action && action.data !== undefined) {
      /* S398：动作只给了 data，真正的编辑在 codeAction/resolve 的返回里。 */
      lspAsk(p, "codeAction/resolve", action).then(function (resolvedAction) {
        var next = resolvedAction && resolvedAction.ok === true && resolvedAction.result ? resolvedAction.result : resolvedAction;
        if (next && typeof next === "object") applyAction(p, next, lineNumber, true);
        else if (p.note) p.note("这个代码动作没有返回可写回的编辑");
      }).catch(function (error) { if (p.note) p.note("解析代码动作失败：" + String(error && error.message ? error.message : error)); });
      return;
    }
    if (edit !== null) {
      callApi("POST", "lsp/apply-workspace-edit", { projectDir: String(p.projectDir || ""), edit: edit }).then(function (response) {
        var payload = apiPayload(response);
        var skipped = payload && Array.isArray(payload.skipped) ? payload.skipped : [];
        if (p.note) p.note(skipped.length === 0 ? "已应用：" + String(action.title || "代码动作") : "部分文件未写入：" + skipped.map(function (item) { return item.path + "（" + item.reason + "）"; }).join("；"));
        /* 宿主写盘后把最新内容读回来；编辑器缓冲不能停在旧版本上。 */
        if (typeof p.current === "string" && p.current !== "") {
          window.dispatchEvent(new CustomEvent("d32-open-location", { detail: { path: p.current, line: lineNumber } }));
        }
      }).catch(function (error) { if (p.note) p.note("应用失败：" + String(error && error.message ? error.message : error)); });
    } else if (p.note) {
      p.note("这项没有可写回的编辑，交给 clangd 命令执行：" + String(action && action.command ? action.command.command : "command"));
    }
  };
  var showBulb = function (p, actions, lineNumber) {
    removeBulb();
    var line = p.view.state.doc.line(Math.min(lineNumber, p.view.state.doc.lines));
    var at = p.view.coordsAtPos(line.from);
    if (!at) return;
    var button = document.createElement("button");
    button.type = "button";
    button.className = "d32-lsp-bulb";
    button.title = "代码动作（" + String(actions.length) + "）：点击选择";
    button.textContent = "⚡";
    button.style.left = Math.max(2, at.left - 20) + "px";
    button.style.top = Math.max(2, at.top + 1) + "px";
    button.addEventListener("mousedown", function (event) { event.preventDefault(); event.stopPropagation(); });
    button.addEventListener("click", function () {
      var menu = lspShowBox(document.body, at.left, at.top + 20, function (node) {
        node.className += " d32-lsp-menu";
        node.setAttribute("role", "menu");
        actions.forEach(function (action) {
          var row = document.createElement("button");
          row.type = "button";
          row.className = "d32-lsp-menu-item";
          row.setAttribute("role", "menuitem");
          var label = document.createElement("span");
          label.textContent = String(action.title || action.kind || "代码动作");
          row.appendChild(label);
          row.addEventListener("click", function () {
            var owner = row.closest(".d32-lsp-menu");
            if (owner) owner.remove();
            removeBulb();
            applyAction(p, action, lineNumber);
          });
          node.appendChild(row);
        });
      });
      if (menu) { var first = menu.querySelector(".d32-lsp-menu-item"); if (first) first.focus(); }
    });
    document.body.appendChild(button);
    bulb = button;
  };
  var refreshCodeActions = function () {
    clearTimeout(actionTimer);
    actionTimer = setTimeout(function () {
      if (document.querySelector(".d32-lsp-menu") !== null) return;
      var p = withView();
      if (!p.view || p.view.destroyed === true) return;
      if (typeof p.projectDir !== "string" || p.projectDir === "") return;
      var head = p.view.state.selection.main.head;
      var line = p.view.state.doc.lineAt(head);
      var uri = lspDocumentUri(p);
      var seq = ++actionSeq;
      callApi("GET", "lsp/diagnostics?projectDir=" + encodeURIComponent(p.projectDir)).then(function (response) {
        var payload = apiPayload(response);
        var raw = payload && payload.diagnostics ? payload.diagnostics : null;
        /* 宿主回的是 [{uri, items}]；老写法按对象取键会把数组下标当 URI（S395）。 */
        var entries = Array.isArray(raw)
          ? raw
          : raw && typeof raw === "object"
            ? Object.keys(raw).map(function (key) { return { uri: key, items: raw[key] }; })
            : [];
        var diagnostics = [];
        entries.forEach(function (entry) {
          if (!entry || !Array.isArray(entry.items) || !lspSamePath(entry.uri, uri)) return;
          entry.items.forEach(function (item) {
            if (!item || !item.range || !item.range.start) return;
            if (item.range.start.line !== line.number - 1) return;
            diagnostics.push(item);
          });
        });
        return lspAsk(p, "textDocument/codeAction", {
          textDocument: { uri: uri },
          range: { start: { line: line.number - 1, character: 0 }, end: { line: line.number - 1, character: line.length } },
          context: { diagnostics: diagnostics },
        });
      }).then(function (out) {
        if (seq !== actionSeq || !p.view || p.view.destroyed === true) return;
        var actions = out && out.ok === true && Array.isArray(out.result) ? out.result : [];
        if (actions.length === 0) { removeBulb(); return; }
        showBulb(p, actions, line.number);
      }).catch(function () { removeBulb(); });
    }, 320);
  };
  view.dom.addEventListener("mouseup", function () { refreshOccurrences(); refreshCodeActions(); refreshSemantic(); });
  view.dom.addEventListener("input", function () { refreshOccurrences(); refreshSemantic(); });
  view.dom.addEventListener("keyup", function (event) {
    if (event.key === "Escape" || event.key === "Tab") { removeBulb(); }
    if (event.key.indexOf("Arrow") === 0 || event.key === "Home" || event.key === "End" || event.key.indexOf("Page") === 0) {
      refreshOccurrences();
      refreshCodeActions();
    }
  });
  view.scrollDOM.addEventListener("scroll", function () { removeBulb(); }, { passive: true });
  refreshOccurrences();
  refreshCodeActions();
  loadSemanticLegend();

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
      ["格式化文档", "Shift+Alt+F", "format"],
      ["引用到对话", "", "quote"],
    ];
    var menuBox = lspShowBox(document.body, event.clientX + 4, event.clientY + 4, function (box) {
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
          } else if (item[2] === "textDocument/references") {
            /* S395：VS Code 的 Shift+F12 是内联 Peek；「查找所有引用」才进侧栏。 */
            var peekAnchor = p.view.state.selection.main.head;
            lspReferencesTo(p, function (list) { lspPeekReferences(p, list, peekAnchor); });
          } else if (item[2] === "format") {
            window.dispatchEvent(new CustomEvent("d32-format"));
          } else if (item[2] === "switch") {
            lspSwitchCounterpart(p);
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
    /* S393：VS Code 右键菜单能用键盘：上下 / Home / End 选，Enter 或空格执行，Esc 关（Esc 由 lspShowBox 统一收）。 */
    if (menuBox) {
      menuBox.setAttribute("role", "menu");
      menuBox.tabIndex = -1;
      var menuRows = Array.prototype.slice.call(menuBox.querySelectorAll(".d32-lsp-menu-item"));
      menuRows.forEach(function (row) { row.setAttribute("role", "menuitem"); });
      var focusRow = function (index) {
        if (menuRows.length === 0) return;
        menuRows[(index + menuRows.length) % menuRows.length].focus();
      };
      menuBox.addEventListener("keydown", function (event) {
        var at = menuRows.indexOf(document.activeElement);
        if (event.key === "ArrowDown") { event.preventDefault(); focusRow(at + 1); }
        else if (event.key === "ArrowUp") { event.preventDefault(); focusRow(at < 0 ? menuRows.length - 1 : at - 1); }
        else if (event.key === "Home") { event.preventDefault(); focusRow(0); }
        else if (event.key === "End") { event.preventDefault(); focusRow(menuRows.length - 1); }
        else if (event.key === "Enter" || event.key === " ") { event.preventDefault(); if (at >= 0) menuRows[at].click(); }
      });
      focusRow(0);
    }
  };

  var onKey = function (event) {
    if (event.key === "F2") {
      event.preventDefault();
      lspRenameAt(withView());
    } else if (event.key === "F12" && event.ctrlKey !== true && event.shiftKey !== true) {
      event.preventDefault();
      lspGoto(withView(), "textDocument/definition");
    } else if (event.key === "F12" && event.shiftKey === true && event.altKey === true) {
      event.preventDefault();
      lspReferencesTo(withView(), function (list) { withView().showRefs(list); });
    } else if (event.key === "F12" && event.shiftKey === true) {
      event.preventDefault();
      var peekView = withView();
      var peekHead = peekView.view.state.selection.main.head;
      lspReferencesTo(peekView, function (list) { lspPeekReferences(peekView, list, peekHead); });
    } else if (event.key === "F12" && event.ctrlKey === true) {
      event.preventDefault();
      lspGoto(withView(), "textDocument/implementation");
    } else if (event.altKey === true && (event.key === "o" || event.key === "O")) {
      event.preventDefault();
      lspSwitchCounterpart(withView());
    } else if (event.altKey === true && event.key === "ArrowLeft") {
      /* VS Code：Alt+Left 回上一个跳转点。 */
      if (lspNavGo(-1) === true) event.preventDefault();
    } else if (event.altKey === true && event.key === "ArrowRight") {
      if (lspNavGo(1) === true) event.preventDefault();
    } else if (event.shiftKey === true && event.altKey === true && (event.key === "f" || event.key === "F")) {
      /* VS Code 的格式化文档是 Shift+Alt+F（这里原来只有 Ctrl+Shift+I，S392）。 */
      event.preventDefault();
      window.dispatchEvent(new CustomEvent("d32-format"));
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
        /* 响应可能是 {diagnostics} / {data:{diagnostics}} / {value:{...}} 的任意层（S391）。 */
        var list = [];
        var queue = [body];
        var seen = 0;
        while (queue.length > 0 && seen < 12 && list.length === 0) {
          var node = queue.shift();
          seen += 1;
          if (node === null || typeof node !== "object") continue;
          if (Array.isArray(node.diagnostics)) list = node.diagnostics;
          if (node.data !== undefined) queue.push(node.data);
          if (node.value !== undefined) queue.push(node.value);
        }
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
      /* Shift+Alt+F 与右键「格式化文档」都发这个事件，最终都调 formatRef（S392）。 */
      React.useEffect(() => {
        if (typeof window === "undefined") return undefined;
        const onFormat = () => {
          if (typeof formatRef.current === "function") formatRef.current();
        };
        window.addEventListener("d32-format", onFormat);
        return () => window.removeEventListener("d32-format", onFormat);
      }, []);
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
      /* 文件层也要发浮条（例如「这个文件在工程目录外」），这里统一接一次（S391）。 */
      const notifyRef = React.useRef(notify);
      notifyRef.current = notify;
      React.useEffect(() => {
        if (typeof window === "undefined") return undefined;
        const onNote = (event) => {
          const detail = event && event.detail ? event.detail : {};
          const text = typeof detail.text === "string" ? detail.text : "";
          if (text !== "") notifyRef.current(text);
        };
        window.addEventListener("d32-note", onNote);
        return () => window.removeEventListener("d32-note", onNote);
      }, []);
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
            view.focus();
            const api = apiRef.current;
            if (api === null || api === undefined) {
              view.dispatch({ selection: { anchor: view.state.doc.line(n).from }, scrollIntoView: true });
            } else {
              d32CenterEditorLine(view, api, n);
            }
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
            /* S400：断点/当前停在初始配置里就装上；用 appendConfig 追加会让 CM6 的 gutter 扩展失效。 */
            const debugMarks = typeof api.GutterMarker === "function" && typeof api.gutterLineClass === "object" ? debugMarkExtension(api) : null;
            const state = api.EditorState.create({
              doc: initial,
              extensions: [
                ...(debugMarks === null ? [] : [debugMarks.bpField, debugMarks.currentGutter, debugMarks.currentLine]),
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
                          /* S403：工程外文件没有 clangd 编译数据库，补全直接关掉，别把绝对路径当工程内 URI 发过去。 */
                          if (propsRef.current.readOnly === true) return null;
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
                /* S403：工程外源码只读打开：能跳行、能选中复制，不能改也不能保存。 */
                api.EditorState.readOnly.of(props.readOnly === true),
                api.EditorView.editable.of(props.readOnly !== true),
                api.cpp(),
                cm6ThemeOf(api),
                api.keymap.of([
                  { key: "Mod-s", preventDefault: true, run: () => { if (propsRef.current.readOnly !== true) runProps("onSave"); return true; } },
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
              /* 右键「引用到对话」原先挂的是空函数（quote: () => {}），点了什么都不发生（S391）：
               * 这里取选中文本，没有选中就取光标所在的词，再没有就取整行。 */
              const quoteFromEditor = () => {
                const doc = view.state.doc;
                const selection = view.state.selection.main;
                let from = selection.from;
                let to = selection.to;
                if (from === to) {
                  const line = doc.lineAt(from);
                  const column = from - line.from;
                  let start = column;
                  let end = column;
                  while (start > 0 && /[A-Za-z0-9_]/u.test(line.text.charAt(start - 1))) start -= 1;
                  while (end < line.text.length && /[A-Za-z0-9_]/u.test(line.text.charAt(end))) end += 1;
                  if (start === end) {
                    from = line.from;
                    to = line.to;
                  } else {
                    from = line.from + start;
                    to = line.from + end;
                  }
                }
                const text = doc.sliceString(from, to);
                if (text.trim() === "") {
                  notify("这一行没有可引用的内容");
                  return;
                }
                const path = typeof propsRef.current.current === "string" ? propsRef.current.current : "";
                const handler = propsRef.current.onQuote;
                if (typeof handler !== "function") {
                  notify("当前视图没有对话区，引用不了");
                  return;
                }
                const fromLine = doc.lineAt(from).number;
                const toLine = doc.lineAt(to).number;
                handler(text, path, fromLine, toLine, doc.sliceString(doc.line(fromLine).from, doc.line(toLine).to));
              };
              const lspProps = {
                get projectDir() { return propsRef.current.projectDir; },
                get current() { return propsRef.current.current; },
                get text() { return propsRef.current.text; },
                showRefs: (list) => setLspRefs(list),
                quote: quoteFromEditor,
                note: notify,
                /* S394：第三个参数是编辑器里的实时文本；没有它就用 React 状态里的（可能慢一拍）。 */
                ask: (method, params, textOverride) =>
                  callApi("POST", "lsp/request", {
                    projectDir: typeof propsRef.current.projectDir === "string" ? propsRef.current.projectDir : "",
                    method: method,
                    params: params,
                    text: typeof textOverride === "string" ? textOverride : typeof propsRef.current.text === "string" ? propsRef.current.text : "",
                  }).then((response) => (response && response.ok === true && response.data && response.data.ok === true ? response.data : response)),
              };
              installLspUi(view, api, { current: lspProps }, notify);
              /* S400：断点行号槽、当前停住行、F9 切换断点。 */
              try { installDebugMarks(view, api, function () { return propsRef.current.current; }, debugMarks); } catch (error) { void error; }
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
        /* 调试跨文件停住时，页签会先建视图、正文后到：正文换过来后再重放一次定位，
           否则刚建视图时按旧正文算的行号会把执行行滚错（S402）。 */
        const pending = window.__d32DebugLocation;
        if (
          pending !== null &&
          pending !== undefined &&
          typeof pending.file === "string" &&
          Number(pending.line) > 0 &&
          lspSamePath(pending.file, docPathRef.current)
        ) {
          window.setTimeout(function () {
            window.dispatchEvent(new CustomEvent("d32-debug-location", { detail: pending }));
          }, 0);
        }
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
                  /* 引用列表只给工程相对路径：绝对路径一条就占满面板（S391）。 */
                  (function () {
                    const raw = propsRef.current && typeof propsRef.current.projectDir === "string" ? propsRef.current.projectDir : "";
                    const root = String(raw).replace(/\\/gu, "/").replace(/\/+$/u, "");
                    const text = String(item.path || "").replace(/\\/gu, "/");
                    const shown = root !== "" && text.toLowerCase().startsWith(root.toLowerCase() + "/") ? text.slice(root.length + 1) : text;
                    return shown + ":" + String(item.line);
                  })(),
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
          readOnly: props.readOnly === true,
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

    const MONITOR_COLORS = ["#4ea1ff", "#f5c542", "#58d68d", "#ff7a7a", "#b58cff", "#f09f5b", "#5fd0d8", "#d16dd1"];
    const MONITOR_INTERVAL_OPTIONS = [50, 100, 200, 500, 1000];
    const MONITOR_INTERVAL_KEY = "dsh-stm32:monitor-interval";
    const MONITOR_BUTTON = Object.assign({}, D32_BUTTON, { height: "24px", padding: "0 9px", fontSize: "11.5px" });
    const FLOW_STORAGE_PREFIX = "dsh-stm32:flow:";
    const FLOW_VERSION = 1;
const FLOW_WORLD = { width: 2200, height: 1400 };
const FLOW_ZOOM_MIN = 0.4;
    const FLOW_ZOOM_MAX = 2.5;
    const FLOW_SNAP_GRID = 16;
const FLOW_HEADER_H = 28;
    const FLOW_BORDER = 1;
    const FLOW_PORT_PAD = 4;
    const FLOW_PORT_ROW = 20;
    const FLOW_PORT_DOT = 10;
    const FLOW_NODE_W = 196;
    const FLOW_GRAPH_W = 236;
    const FLOW_HISTORY_LIMIT = 180;
    const FLOW_MATH_OPS = { add: "A + B", sub: "A − B", mul: "A × B", div: "A ÷ B", min: "min(A, B)", max: "max(A, B)" };
    const FLOW_FUNC_OPS = { sin: "sin(x)", cos: "cos(x)", abs: "abs(x)", clamp: "clamp(x, 下限, 上限)" };
    const FLOW_TRIGGER_MODES = { rising: "上升沿", falling: "下降沿" };
    const FLOW_COMPARE_OPS = { gt: "A > B", gte: "A ≥ B", lt: "A < B", lte: "A ≤ B", eq: "A = B", ne: "A ≠ B" };
    const FLOW_LOGIC_OPS = { and: "A 与 B", or: "A 或 B", xor: "A 异或 B" };
    const FLOW_CATALOG = {
      probe: {
        label: "探针配置",
        icon: "settings-gear",
        hint: "配置 OpenOCD 连接文件与适配器速率",
        inputs: [],
        outputs: [],
        config: true,
        width: 210,
      },
      elf: {
        label: "ELF 配置",
        icon: "file-code",
        hint: "指定 ELF 符号文件；留空自动查找构建产物",
        inputs: [],
        outputs: [],
        config: true,
        width: 210,
      },
      group: {
        label: "变量组",
        icon: "list-tree",
        hint: "集中管理采样变量与采样间隔",
        inputs: [],
        outputs: [],
        config: true,
        width: 210,
      },
      variable: {
        label: "变量读取",
        icon: "symbol-variable",
        hint: "读取 ELF 全局变量的实时值",
        inputs: [],
        outputs: [{ id: "value", label: "值", type: "number" }],
      },
      constant: {
        label: "常量",
        icon: "symbol-number",
        hint: "输出固定数值",
        inputs: [],
        outputs: [{ id: "value", label: "值", type: "number" }],
      },
      math: {
        label: "数学运算",
        icon: "symbol-operator",
        hint: "两路数值输入，输出运算结果",
        inputs: [{ id: "a", label: "A", type: "number" }, { id: "b", label: "B", type: "number" }],
        outputs: [{ id: "value", label: "结果", type: "number" }],
      },
      compare: {
        label: "比较",
        icon: "comparison",
        hint: "比较 A、B，输出布尔值",
        inputs: [{ id: "a", label: "A", type: "number" }, { id: "b", label: "B", type: "number" }],
        outputs: [{ id: "value", label: "布尔", type: "bool" }],
      },
      logic: {
        label: "逻辑运算",
        icon: "circuit-board",
        hint: "布尔与、或、异或",
        inputs: [{ id: "a", label: "A", type: "bool" }, { id: "b", label: "B", type: "bool" }],
        outputs: [{ id: "value", label: "布尔", type: "bool" }],
      },
      map: {
        label: "线性映射",
        icon: "symbol-number",
        hint: "输出 = 输入 × 缩放 + 偏移",
        inputs: [{ id: "in", label: "输入", type: "number" }],
        outputs: [{ id: "value", label: "结果", type: "number" }],
      },
      filter: {
        label: "平滑滤波",
        icon: "pulse",
        hint: "一阶指数平滑滤波：alpha 越小越平滑",
        inputs: [{ id: "in", label: "输入", type: "number" }],
        outputs: [{ id: "value", label: "结果", type: "number" }],
      },
      limit: {
        label: "上下限判断",
        icon: "vm-outline",
        hint: "判断输入是否在下限与上限之间",
        inputs: [{ id: "in", label: "输入", type: "number" }],
        outputs: [{ id: "value", label: "范围内", type: "bool" }],
      },
      invert: {
        label: "取反",
        icon: "symbol-operator",
        hint: "逻辑输入取反",
        inputs: [{ id: "in", label: "输入", type: "bool" }],
        outputs: [{ id: "value", label: "结果", type: "bool" }],
      },
      select: {
        label: "选择器",
        icon: "list-filter",
        hint: "条件为真选 A，否则选 B",
        inputs: [{ id: "cond", label: "条件", type: "bool" }, { id: "a", label: "A", type: "number" }, { id: "b", label: "B", type: "number" }],
        outputs: [{ id: "value", label: "结果", type: "number" }],
      },
      func: {
        label: "数学函数",
        icon: "symbol-operator",
        hint: "sin / cos / abs / clamp",
        inputs: [{ id: "in", label: "输入", type: "number" }],
        outputs: [{ id: "value", label: "结果", type: "number" }],
      },
      trigger: {
        label: "流程内触发",
        icon: "zap",
        hint: "输入越过阈值时输出一个布尔脉冲",
        inputs: [{ id: "in", label: "输入", type: "number" }],
        outputs: [{ id: "value", label: "触发", type: "bool" }],
      },
      log: {
        label: "日志显示",
        icon: "output",
        hint: "显示输入值的时间序列文本日志",
        inputs: [{ id: "in", label: "输入", type: "any" }],
        outputs: [],
        width: 230,
      },
      display: {
        label: "数值显示",
        icon: "output",
        hint: "显示输入的最新值",
        inputs: [{ id: "in", label: "输入", type: "number" }],
        outputs: [],
      },
      graph: {
        label: "实时曲线",
        icon: "graph-line",
        hint: "记录输入数值的历史曲线",
        width: FLOW_GRAPH_W,
        inputs: [{ id: "in", label: "输入", type: "number" }],
        outputs: [],
      },
    };
    const FLOW_CONFIG_TYPES = ["probe", "elf", "group"];
    const FLOW_PALETTE_ORDER = ["variable", "constant", "math", "func", "map", "filter", "limit", "compare", "invert", "logic", "select", "trigger", "display", "log", "graph"];

    function readMonitorInterval() {
      try {
        const raw = Number(window.localStorage.getItem(MONITOR_INTERVAL_KEY));
        if (Number.isFinite(raw) && raw >= 50 && raw <= 60000) return Math.round(raw);
      } catch (error) {
        /* 使用默认值 */
      }
      return 200;
    }

    function writeMonitorInterval(ms) {
      try {
        window.localStorage.setItem(MONITOR_INTERVAL_KEY, String(ms));
      } catch (error) {
        /* 存不下不影响采样 */
      }
    }

    function flowEmpty() {
      return { nodes: [], edges: [] };
    }

    function flowUniqueId(prefix, taken) {
      let id = "";
      do {
        id = prefix + "-" + Math.random().toString(36).slice(2, 8);
      } while (taken !== undefined && taken.has(id));
      return id;
    }

    function flowNodeWidth(node) {
      const custom = Number(node?.width);
      if (Number.isFinite(custom)) return Math.min(640, Math.max(120, Math.round(custom)));
      const catalog = FLOW_CATALOG[node.type];
      return catalog !== undefined && typeof catalog.width === "number" ? catalog.width : FLOW_NODE_W;
    }

    function flowNodeHeight(node) {
      const custom = Number(node?.height);
      return Number.isFinite(custom) ? Math.min(640, Math.max(60, Math.round(custom))) : null;
    }

    function flowNodeTitle(node) {
      const custom = typeof node.label === "string" ? node.label.trim() : "";
      if (custom !== "") return custom;
      const catalog = FLOW_CATALOG[node.type];
      return catalog === undefined ? "节点" : catalog.label;
    }

    function flowDefaultConfig(type, extra) {
      const source = extra !== null && typeof extra === "object" ? extra : {};
      if (type === "probe") {
        const speed = Number(source.adapterSpeed);
        const port = Number(source.accessPort);
        return {
          configFile: typeof source.configFile === "string" ? source.configFile.trim() : "",
          adapterSpeed: Number.isFinite(speed) && speed > 0 ? Math.round(speed) : 0,
          accessPort: Number.isInteger(port) && port >= 0 && port <= 255 ? port : 0,
          targetName: typeof source.targetName === "string" ? source.targetName.trim() : "",
        };
      }
      if (type === "elf") {
        return { elfPath: typeof source.elfPath === "string" ? source.elfPath.trim() : "" };
      }
      if (type === "group") {
        const variables = [];
        if (Array.isArray(source.variables)) {
          for (const item of source.variables) {
            if (typeof item !== "string") continue;
            const id = item.trim();
            if (id !== "" && variables.indexOf(id) < 0) variables.push(id);
          }
        }
        const interval = Number(source.intervalMs);
        const threshold = Number(source.triggerThreshold);
        const triggerMode = ["rising", "falling", "high", "low"].indexOf(source.triggerMode) >= 0 ? source.triggerMode : "off";
        const triggerHoldMs = Math.max(0, Math.round(Number(source.triggerHoldMs) || 0));
        const triggerTimeoutMs = Math.max(0, Math.round(Number(source.triggerTimeoutMs) || 0));
        const preRaw = Number(source.triggerPreSamples);
        const triggerPreSamples = Number.isInteger(preRaw) && preRaw >= 0 && preRaw <= 600 ? preRaw : 0;
        return {
          name: typeof source.name === "string" ? source.name : "",
          intervalMs: Number.isFinite(interval) ? Math.min(60000, Math.max(50, Math.round(interval))) : 200,
          variables: variables,
          mode: source.mode === "snapshot" ? "snapshot" : "direct",
          triggerMode: triggerMode,
          triggerVariable: typeof source.triggerVariable === "string" ? source.triggerVariable.trim() : "",
          triggerThreshold: Number.isFinite(threshold) ? threshold : 0,
          triggerRepeat: source.triggerRepeat === "continuous" ? "continuous" : "single",
          triggerHoldMs: triggerHoldMs,
          triggerTimeoutMs: triggerTimeoutMs,
          triggerPreSamples: triggerPreSamples,
        };
      }
      if (type === "variable") return { symbolId: typeof source.symbolId === "string" ? source.symbolId : "" };
      if (type === "constant") {
        const value = Number(source.value);
        return { value: Number.isFinite(value) ? value : 0 };
      }
      if (type === "math") return { op: FLOW_MATH_OPS[source.op] !== undefined ? source.op : "add" };
      if (type === "compare") return { op: FLOW_COMPARE_OPS[source.op] !== undefined ? source.op : "gt" };
      if (type === "logic") return { op: FLOW_LOGIC_OPS[source.op] !== undefined ? source.op : "and" };
      if (type === "map") {
        const scale = Number(source.scale);
        const offset = Number(source.offset);
        return { scale: Number.isFinite(scale) ? scale : 1, offset: Number.isFinite(offset) ? offset : 0 };
      }
      if (type === "filter") {
        const alpha = Number(source.alpha);
        return { alpha: Number.isFinite(alpha) ? Math.min(1, Math.max(0.01, alpha)) : 0.2 };
      }
      if (type === "limit") {
        const low = Number(source.min);
        const high = Number(source.max);
        return { min: Number.isFinite(low) ? low : 0, max: Number.isFinite(high) ? high : 100 };
      }
      if (type === "func") {
        const low = Number(source.min);
        const high = Number(source.max);
        return {
          op: FLOW_FUNC_OPS[source.op] !== undefined ? source.op : "sin",
          min: Number.isFinite(low) ? low : 0,
          max: Number.isFinite(high) ? high : 100,
        };
      }
      if (type === "trigger") {
        const threshold = Number(source.threshold);
        return {
          threshold: Number.isFinite(threshold) ? threshold : 0,
          mode: source.mode === "falling" ? "falling" : "rising",
        };
      }
      return {};
    }

    function flowCreateNode(type, x, y, extra, id) {
      const catalog = FLOW_CATALOG[type];
      const source = extra !== null && typeof extra === "object" ? extra : {};
      return {
        id: typeof id === "string" && id !== "" ? id : flowUniqueId("node", undefined),
        type: type,
        x: Number.isFinite(Number(x)) ? Math.round(Number(x)) : 60,
        y: Number.isFinite(Number(y)) ? Math.round(Number(y)) : 60,
        label: typeof source.label === "string" ? source.label : "",
        config: flowDefaultConfig(type, source.config !== null && typeof source.config === "object" ? source.config : source),
        ...(Number.isFinite(Number(source.width)) && Number(source.width) >= 120
          ? { width: Math.min(640, Math.max(120, Math.round(Number(source.width)))) }
          : {}),
        ...(Number.isFinite(Number(source.height)) && Number(source.height) >= 60
          ? { height: Math.min(640, Math.max(60, Math.round(Number(source.height)))) }
          : {}),
      };
    }

    function flowSanitize(raw) {
      if (raw === null || typeof raw !== "object" || !Array.isArray(raw.nodes) || !Array.isArray(raw.edges)) return flowEmpty();
      const takenNodes = new Set();
      const nodes = [];
      for (const item of raw.nodes) {
        if (item === null || typeof item !== "object") continue;
        if (typeof item.id !== "string" || item.id === "" || FLOW_CATALOG[item.type] === undefined) continue;
        if (takenNodes.has(item.id)) continue;
        if (!Number.isFinite(Number(item.x)) || !Number.isFinite(Number(item.y))) continue;
        takenNodes.add(item.id);
        nodes.push(flowCreateNode(item.type, Number(item.x), Number(item.y), item, item.id));
      }
      const byId = new Map(nodes.map((node) => [node.id, node]));
      const takenEdges = new Set();
      const takenInputs = new Set();
      const edges = [];
      for (const item of raw.edges) {
        if (item === null || typeof item !== "object") continue;
        if (typeof item.id !== "string" || item.id === "" || takenEdges.has(item.id)) continue;
        const from = item.from;
        const to = item.to;
        if (from === null || typeof from !== "object" || to === null || typeof to !== "object") continue;
        const fromNode = byId.get(String(from.nodeId));
        const toNode = byId.get(String(to.nodeId));
        if (fromNode === undefined || toNode === undefined || fromNode.id === toNode.id) continue;
        const fromCatalog = FLOW_CATALOG[fromNode.type];
        const toCatalog = FLOW_CATALOG[toNode.type];
        if (!fromCatalog.outputs.some((port) => port.id === String(from.port))) continue;
        if (!toCatalog.inputs.some((port) => port.id === String(to.port))) continue;
        const inputKey = toNode.id + ":" + String(to.port);
        if (takenInputs.has(inputKey)) continue;
        takenInputs.add(inputKey);
        takenEdges.add(item.id);
        edges.push({
          id: item.id,
          from: { nodeId: fromNode.id, port: String(from.port) },
          to: { nodeId: toNode.id, port: String(to.port) },
        });
      }
      return { nodes: nodes, edges: edges };
    }

    function readFlow(projectDir) {
      try {
        const raw = window.localStorage.getItem(FLOW_STORAGE_PREFIX + String(projectDir ?? ""));
        if (raw === null || raw === "") return flowEmpty();
        return flowSanitize(JSON.parse(raw));
      } catch (error) {
        return flowEmpty();
      }
    }

    function writeFlow(projectDir, flow) {
      try {
        window.localStorage.setItem(FLOW_STORAGE_PREFIX + String(projectDir ?? ""), JSON.stringify({ version: FLOW_VERSION, nodes: flow.nodes, edges: flow.edges }));
      } catch (error) {
        /* 存不下不影响本次编辑 */
      }
    }

    function flowFindSpot(flow) {
      const nodes = flow.nodes ?? [];
      for (let index = 0; index < 60; index += 1) {
        const x = 48 + (index % 4) * 260;
        const y = 48 + Math.floor(index / 4) * 150;
        if (!nodes.some((node) => Math.abs(node.x - x) < 60 && Math.abs(node.y - y) < 60)) return { x: x, y: y };
      }
      return { x: 48 + (nodes.length % 8) * 30, y: 48 + (nodes.length % 8) * 24 };
    }

    function flowPortPosition(node, side, portId) {
      const catalog = FLOW_CATALOG[node.type];
      if (catalog === undefined) return null;
      const list = side === "input" ? catalog.inputs : catalog.outputs;
      const index = list.findIndex((port) => port.id === portId);
      if (index < 0) return null;
      const row = side === "input" ? index : catalog.inputs.length + index;
      return {
        x: node.x + (side === "input" ? 0 : flowNodeWidth(node)),
        y: node.y + FLOW_BORDER + FLOW_HEADER_H + FLOW_PORT_PAD + row * FLOW_PORT_ROW + FLOW_PORT_ROW / 2,
      };
    }

    function flowTopo(flow) {
      const nodes = flow.nodes ?? [];
      const edges = flow.edges ?? [];
      const ids = new Map(nodes.map((node) => [node.id, node]));
      const incoming = new Map(nodes.map((node) => [node.id, 0]));
      const next = new Map(nodes.map((node) => [node.id, []]));
      for (const edge of edges) {
        if (!ids.has(edge.from.nodeId) || !ids.has(edge.to.nodeId)) continue;
        next.get(edge.from.nodeId).push(edge.to.nodeId);
        incoming.set(edge.to.nodeId, (incoming.get(edge.to.nodeId) ?? 0) + 1);
      }
      const queue = nodes.filter((node) => (incoming.get(node.id) ?? 0) === 0).map((node) => node.id);
      const order = [];
      while (queue.length > 0) {
        const id = queue.shift();
        order.push(id);
        for (const target of next.get(id) ?? []) {
          const left = (incoming.get(target) ?? 0) - 1;
          incoming.set(target, left);
          if (left === 0) queue.push(target);
        }
      }
      const cycleIds = nodes.filter((node) => (incoming.get(node.id) ?? 0) > 0).map((node) => node.id);
      return { order: order, cycleIds: cycleIds };
    }

    function flowValidate(flow, image) {
      if (!flow || !Array.isArray(flow.nodes) || flow.nodes.length === 0) return "流程为空：先从左侧添加节点";
      const configTypes = ["probe", "elf", "group"];
      for (const type of configTypes) {
        const list = flow.nodes.filter((node) => node.type === type);
        if (list.length > 1) return "流程中只能有一个「" + FLOW_CATALOG[type].label + "」节点";
      }
      const variableNodes = flow.nodes.filter((node) => node.type === "variable");
      if (variableNodes.length === 0) return "流程中至少需要一个「变量读取」节点";
      if (image === null || image === undefined || !Array.isArray(image.symbols)) return "变量表尚未加载，先点「刷新变量」";
      const byId = new Map(image.symbols.map((symbol) => [symbol.id, symbol]));
      const groupNode = flow.nodes.find((node) => node.type === "group");
      const groupVars = groupNode === undefined ? [] : flowGroupVariables(flow);
      if (groupNode !== undefined) {
        if (groupVars.length === 0) return "变量组「" + flowNodeTitle(groupNode) + "」尚未选择变量";
        for (const symbolId of groupVars) {
          const symbol = byId.get(symbolId);
          if (symbol === undefined) return "变量组引用的变量不在当前 ELF：" + symbolId;
          if (symbol.selectable !== true) return "变量「" + symbol.name + "」暂不支持采样";
        }
        const triggerMode = ["rising", "falling", "high", "low"].indexOf(groupNode.config?.triggerMode) >= 0
          ? groupNode.config.triggerMode
          : "off";
        if (triggerMode !== "off") {
          const triggerVariable = String(groupNode.config?.triggerVariable ?? "").trim();
          if (triggerVariable === "") return "变量组配置了触发，但未选择触发变量";
          if (groupVars.indexOf(triggerVariable) < 0) return "触发变量必须先在变量组中勾选";
          const triggerSymbol = byId.get(triggerVariable);
          if (triggerSymbol === undefined) return "触发变量不在当前 ELF：" + triggerVariable;
          if (triggerSymbol.selectable !== true) return "触发变量「" + triggerSymbol.name + "」暂不支持采样";
          if (!Number.isFinite(Number(groupNode.config?.triggerThreshold))) return "触发阈值必须是数字";
        }
      }
      for (const node of variableNodes) {
        const symbolId = String(node.config?.symbolId ?? "");
        if (symbolId === "") return "变量节点「" + flowNodeTitle(node) + "」未选择变量";
        const symbol = byId.get(symbolId);
        if (symbol === undefined) return "变量节点「" + flowNodeTitle(node) + "」引用的变量不在当前 ELF：" + symbolId;
        if (symbol.selectable !== true) return "变量「" + symbol.name + "」暂不支持采样";
        if (groupNode !== undefined && groupVars.indexOf(symbolId) < 0) return "变量节点「" + flowNodeTitle(node) + "」引用的变量未加入变量组：" + symbol.name;
      }
      const topo = flowTopo(flow);
      if (topo.cycleIds.length > 0) return "流程存在循环依赖，无法运行";
      for (const node of flow.nodes) {
        const catalog = FLOW_CATALOG[node.type];
        if (catalog === undefined) continue;
        for (const port of catalog.inputs) {
          const wired = flow.edges.some((edge) => edge.to.nodeId === node.id && edge.to.port === port.id);
          if (!wired) return "节点「" + flowNodeTitle(node) + "」的输入 " + port.label + " 未连接";
        }
      }
      for (const node of flow.nodes) {
        if (node.type === "map") {
          if (!Number.isFinite(Number(node.config?.scale)) || !Number.isFinite(Number(node.config?.offset))) {
            return "线性映射「" + flowNodeTitle(node) + "」的缩放和偏移必须是数字";
          }
        } else if (node.type === "filter") {
          const alpha = Number(node.config?.alpha);
          if (!Number.isFinite(alpha) || alpha <= 0 || alpha > 1) {
            return "平滑滤波「" + flowNodeTitle(node) + "」的 alpha 必须在 0–1 之间";
          }
        } else if (node.type === "limit" || (node.type === "func" && node.config?.op === "clamp")) {
          const low = Number(node.config?.min);
          const high = Number(node.config?.max);
          if (!Number.isFinite(low) || !Number.isFinite(high) || low > high) {
            return "节点「" + flowNodeTitle(node) + "」的上下限无效（下限必须 ≤ 上限）";
          }
        } else if (node.type === "trigger") {
          if (!Number.isFinite(Number(node.config?.threshold))) {
            return "流程内触发「" + flowNodeTitle(node) + "」的阈值必须是数字";
          }
        }
      }
      return "";
    }

    function flowBuildVariables(flow) {
      const groupNode = flowGroupNode(flow);
      if (groupNode !== undefined) return flowGroupVariables(flow);
      const ids = [];
      for (const node of flow.nodes ?? []) {
        if (node.type !== "variable") continue;
        const id = String(node.config?.symbolId ?? "");
        if (id !== "" && ids.indexOf(id) < 0) ids.push(id);
      }
      return ids;
    }

    function flowGroupNode(flow) {
      return (flow?.nodes ?? []).find((node) => node.type === "group");
    }

    function flowProbeNode(flow) {
      return (flow?.nodes ?? []).find((node) => node.type === "probe");
    }

    function flowElfNode(flow) {
      return (flow?.nodes ?? []).find((node) => node.type === "elf");
    }

    function flowGroupVariables(flow) {
      const groupNode = flowGroupNode(flow);
      if (groupNode === undefined) return [];
      const ids = [];
      const raw = groupNode.config?.variables;
      if (!Array.isArray(raw)) return ids;
      for (const item of raw) {
        if (typeof item !== "string") continue;
        const id = item.trim();
        if (id !== "" && ids.indexOf(id) < 0) ids.push(id);
      }
      return ids;
    }

    function flowIntervalValue(raw) {
      const value = Math.round(Number(raw));
      return Number.isFinite(value) && value >= 50 && value <= 60000 ? value : 200;
    }

    function flowMonitorConfig(flow) {
      const probe = flowProbeNode(flow);
      const elf = flowElfNode(flow);
      const group = flowGroupNode(flow);
      const speed = Number(probe?.config?.adapterSpeed);
      const port = Number(probe?.config?.accessPort);
      const triggerMode = ["rising", "falling", "high", "low"].indexOf(group?.config?.triggerMode) >= 0
        ? group.config.triggerMode
        : "off";
      const triggerVariable = typeof group?.config?.triggerVariable === "string" ? group.config.triggerVariable.trim() : "";
      const triggerThreshold = Number(group?.config?.triggerThreshold);
      const triggerHoldMs = Math.max(0, Math.round(Number(group?.config?.triggerHoldMs) || 0));
      const triggerTimeoutMs = Math.max(0, Math.round(Number(group?.config?.triggerTimeoutMs) || 0));
      const triggerPreRaw = Number(group?.config?.triggerPreSamples);
      const triggerPreSamples = Number.isInteger(triggerPreRaw) && triggerPreRaw >= 0 && triggerPreRaw <= 600 ? triggerPreRaw : 0;
      return {
        elfPath: typeof elf?.config?.elfPath === "string" ? elf.config.elfPath.trim() : "",
        configFile: typeof probe?.config?.configFile === "string" ? probe.config.configFile.trim() : "",
        adapterSpeed: Number.isFinite(speed) && speed > 0 ? speed : 0,
        accessPort: probe === undefined ? null : (Number.isInteger(port) && port >= 0 && port <= 255 ? port : 0),
        targetName: typeof probe?.config?.targetName === "string" ? probe.config.targetName.trim() : "",
        intervalMs: group === undefined ? undefined : flowIntervalValue(group.config?.intervalMs),
        mode: group?.config?.mode === "snapshot" ? "snapshot" : "direct",
        trigger: triggerMode !== "off" && triggerVariable !== "" && Number.isFinite(triggerThreshold)
          ? {
              variable: triggerVariable,
              mode: triggerMode,
              threshold: triggerThreshold,
              repeat: group?.config?.triggerRepeat === "continuous" ? "continuous" : "single",
              holdMs: triggerHoldMs,
              timeoutMs: triggerTimeoutMs,
              preTriggerSamples: triggerPreSamples,
            }
          : null,
      };
    }

    function flowAsNumber(state) {
      if (state === null || state === undefined || state.ok !== true) return null;
      if (typeof state.value === "boolean") return state.value ? 1 : 0;
      const number = Number(state.value);
      return Number.isFinite(number) ? number : null;
    }

    function flowTruth(state) {
      if (state === null || state === undefined || state.ok !== true) return null;
      if (typeof state.value === "boolean") return state.value;
      const number = Number(state.value);
      return Number.isFinite(number) ? number !== 0 : null;
    }

    function flowFormatValue(value, type) {
      if (type === "bool" || typeof value === "boolean") return value === true ? "真" : "假";
      const number = Number(value);
      if (!Number.isFinite(number)) return "—";
      if (Number.isInteger(number)) return String(number);
      return String(Number(number.toPrecision(8)));
    }

    function evaluateFlow(flow, samples, image) {
      const nodes = flow.nodes ?? [];
      const edges = flow.edges ?? [];
      const nodeById = new Map(nodes.map((node) => [node.id, node]));
      const symbolById = new Map((image?.symbols ?? []).map((symbol) => [symbol.id, symbol]));
      const incoming = new Map();
      for (const edge of edges) incoming.set(edge.to.nodeId + ":" + edge.to.port, edge);
      const topo = flowTopo(flow);
      const cycleSet = new Set(topo.cycleIds);
      const histories = {};
      for (const node of nodes) if (node.type === "graph") histories[node.id] = [];
      const logs = {};
      for (const node of nodes) if (node.type === "log") logs[node.id] = [];
      const filterState = {};
      const triggerState = {};
      const list = Array.isArray(samples) ? samples : [];
      let latest = {};
      const getInput = (values, node, portId) => {
        const edge = incoming.get(node.id + ":" + portId);
        if (edge === undefined) return { ok: false, error: "输入未连接" };
        const source = values[edge.from.nodeId];
        if (source === undefined) return { ok: false, error: "上游节点未运行" };
        if (source.ok !== true) return source;
        return { ok: true, value: source.value, type: source.type };
      };
      for (const sample of list) {
        const values = {};
        for (const node of nodes) {
          if (cycleSet.has(node.id)) values[node.id] = { ok: false, error: "流程存在循环依赖" };
        }
        for (const nodeId of topo.order) {
          const node = nodeById.get(nodeId);
          if (node === undefined) continue;
          if (FLOW_CATALOG[node.type]?.config === true) {
            values[node.id] = { ok: true, type: "config" };
            continue;
          }
          let output;
          if (node.type === "variable") {
            const symbolId = String(node.config?.symbolId ?? "");
            const symbol = symbolById.get(symbolId);
            if (symbolId === "") output = { ok: false, error: "未选择变量" };
            else if (symbol === undefined) output = { ok: false, error: "变量不在当前 ELF" };
            else {
              const raw = sample.values !== null && typeof sample.values === "object" ? sample.values[symbolId] : null;
              if (raw === null || raw === undefined) output = { ok: false, error: "变量未采样" };
              else if (raw.ok !== true) output = { ok: false, error: raw.error || "读取失败" };
              else {
                const number = Number(raw.value);
                output = Number.isFinite(number)
                  ? { ok: true, value: number, type: "number", text: String(raw.text ?? number) }
                  : { ok: false, error: "变量值不是数值" };
              }
            }
          } else if (node.type === "constant") {
            const number = Number(node.config?.value);
            output = Number.isFinite(number) ? { ok: true, value: number, type: "number" } : { ok: false, error: "常量不是数值" };
          } else if (node.type === "math") {
            const a = flowAsNumber(getInput(values, node, "a"));
            const b = flowAsNumber(getInput(values, node, "b"));
            const missing = incoming.get(node.id + ":a") === undefined || incoming.get(node.id + ":b") === undefined;
            if (missing) output = { ok: false, error: "输入未连接" };
            else if (a === null || b === null) output = { ok: false, error: "输入不是有效数值" };
            else {
              let result;
              switch (node.config?.op) {
                case "sub": result = a - b; break;
                case "mul": result = a * b; break;
                case "div": result = b === 0 ? Number.NaN : a / b; break;
                case "min": result = Math.min(a, b); break;
                case "max": result = Math.max(a, b); break;
                default: result = a + b;
              }
              output = Number.isFinite(result)
                ? { ok: true, value: result, type: "number" }
                : { ok: false, error: node.config?.op === "div" ? "除数为 0" : "运算结果不是有限数值" };
            }
          } else if (node.type === "compare") {
            const a = flowAsNumber(getInput(values, node, "a"));
            const b = flowAsNumber(getInput(values, node, "b"));
            const missing = incoming.get(node.id + ":a") === undefined || incoming.get(node.id + ":b") === undefined;
            if (missing) output = { ok: false, error: "输入未连接" };
            else if (a === null || b === null) output = { ok: false, error: "输入不是有效数值" };
            else {
              let result;
              switch (node.config?.op) {
                case "gte": result = a >= b; break;
                case "lt": result = a < b; break;
                case "lte": result = a <= b; break;
                case "eq": result = a === b; break;
                case "ne": result = a !== b; break;
                default: result = a > b;
              }
              output = { ok: true, value: result, type: "bool" };
            }
          } else if (node.type === "logic") {
            const a = flowTruth(getInput(values, node, "a"));
            const b = flowTruth(getInput(values, node, "b"));
            const missing = incoming.get(node.id + ":a") === undefined || incoming.get(node.id + ":b") === undefined;
            if (missing) output = { ok: false, error: "输入未连接" };
            else if (a === null || b === null) output = { ok: false, error: "输入不是有效布尔值" };
            else {
              let result;
              switch (node.config?.op) {
                case "or": result = a || b; break;
                case "xor": result = a !== b; break;
                default: result = a && b;
              }
              output = { ok: true, value: result, type: "bool" };
            }
          } else if (node.type === "map") {
            const input = getInput(values, node, "in");
            const number = flowAsNumber(input);
            const scale = Number(node.config?.scale);
            const offset = Number(node.config?.offset);
            if (input.ok !== true) output = input;
            else if (number === null) output = { ok: false, error: "输入不是有效数值" };
            else if (!Number.isFinite(scale) || !Number.isFinite(offset)) output = { ok: false, error: "缩放或偏移不是数字" };
            else {
              const result = number * scale + offset;
              output = Number.isFinite(result) ? { ok: true, value: result, type: "number" } : { ok: false, error: "映射结果不是有限数值" };
            }
          } else if (node.type === "filter") {
            const input = getInput(values, node, "in");
            const number = flowAsNumber(input);
            if (input.ok !== true) output = input;
            else if (number === null) output = { ok: false, error: "输入不是有效数值" };
            else {
              const rawAlpha = Number(node.config?.alpha);
              const alpha = Number.isFinite(rawAlpha) ? Math.min(1, Math.max(0.01, rawAlpha)) : 0.2;
              const previous = filterState[node.id];
              const next = previous === undefined || previous === null ? number : previous + (number - previous) * alpha;
              filterState[node.id] = next;
              output = { ok: true, value: next, type: "number" };
            }
          } else if (node.type === "limit") {
            const input = getInput(values, node, "in");
            const number = flowAsNumber(input);
            const low = Number(node.config?.min);
            const high = Number(node.config?.max);
            if (input.ok !== true) output = input;
            else if (number === null) output = { ok: false, error: "输入不是有效数值" };
            else if (!Number.isFinite(low) || !Number.isFinite(high) || low > high) output = { ok: false, error: "上下限配置无效" };
            else output = { ok: true, value: number >= low && number <= high, type: "bool" };
          } else if (node.type === "invert") {
            const input = getInput(values, node, "in");
            const truth = flowTruth(input);
            if (input.ok !== true) output = input;
            else if (truth === null) output = { ok: false, error: "输入不是有效布尔值" };
            else output = { ok: true, value: !truth, type: "bool" };
          } else if (node.type === "select") {
            const cond = flowTruth(getInput(values, node, "cond"));
            const a = flowAsNumber(getInput(values, node, "a"));
            const b = flowAsNumber(getInput(values, node, "b"));
            const missing = incoming.get(node.id + ":cond") === undefined
              || incoming.get(node.id + ":a") === undefined || incoming.get(node.id + ":b") === undefined;
            if (missing) output = { ok: false, error: "输入未连接" };
            else if (cond === null || a === null || b === null) output = { ok: false, error: "选择器输入不是有效值" };
            else output = { ok: true, value: cond ? a : b, type: "number" };
          } else if (node.type === "func") {
            const input = getInput(values, node, "in");
            const number = flowAsNumber(input);
            if (input.ok !== true) output = input;
            else if (number === null) output = { ok: false, error: "输入不是有效数值" };
            else {
              const op = typeof node.config?.op === "string" && FLOW_FUNC_OPS[node.config.op] !== undefined ? node.config.op : "sin";
              let result;
              if (op === "cos") result = Math.cos(number);
              else if (op === "abs") result = Math.abs(number);
              else if (op === "clamp") {
                const low = Number(node.config?.min);
                const high = Number(node.config?.max);
                result = Number.isFinite(low) && Number.isFinite(high) && low <= high ? Math.min(high, Math.max(low, number)) : Number.NaN;
              } else result = Math.sin(number);
              output = Number.isFinite(result) ? { ok: true, value: result, type: "number" } : { ok: false, error: op === "clamp" ? "上下限配置无效" : "函数结果不是有限数值" };
            }
          } else if (node.type === "trigger") {
            const input = getInput(values, node, "in");
            const number = flowAsNumber(input);
            if (input.ok !== true) output = input;
            else if (number === null) output = { ok: false, error: "输入不是有效数值" };
            else {
              const threshold = Number(node.config?.threshold);
              const mode = node.config?.mode === "falling" ? "falling" : "rising";
              const previous = triggerState[node.id];
              const previousValue = typeof previous === "number" ? previous : null;
              const hit = previousValue !== null && Number.isFinite(threshold)
                && (mode === "falling" ? previousValue > threshold && number <= threshold : previousValue < threshold && number >= threshold);
              triggerState[node.id] = number;
              output = { ok: true, value: hit, type: "bool" };
            }
          } else if (node.type === "log") {
            const input = getInput(values, node, "in");
            if (input.ok !== true) output = input;
            else {
              const text = flowFormatValue(input.value, input.type);
              const lines = logs[node.id];
              lines.push(String(Math.round(sample.t)) + " ms  " + text);
              if (lines.length > 8) lines.shift();
              output = { ok: true, value: input.value, type: input.type ?? "number", text: text };
            }
          } else if (node.type === "display") {
            const input = getInput(values, node, "in");
            output = input.ok === true
              ? { ok: true, value: input.value, type: input.type ?? "number" }
              : input;
          } else if (node.type === "graph") {
            const input = getInput(values, node, "in");
            const number = flowAsNumber(input);
            output = input.ok !== true
              ? input
              : number === null
                ? { ok: false, error: "输入不是有效数值" }
                : { ok: true, value: number, type: "number" };
          } else {
            output = { ok: false, error: "未知节点类型" };
          }
          values[node.id] = output;
        }
        for (const node of nodes) {
          if (node.type !== "graph") continue;
          const state = values[node.id];
          if (state !== undefined && state.ok === true) {
            const number = flowAsNumber(state);
            if (number !== null) {
              const history = histories[node.id];
              history.push(number);
              if (history.length > FLOW_HISTORY_LIMIT) history.shift();
            }
          }
        }
        latest = values;
      }
      return {
        values: latest,
        histories: histories,
        logs: logs,
        cycle: topo.cycleIds.length > 0,
        cycleIds: topo.cycleIds,
      };
    }

    function flowPolylinePath(values, width, height) {
      if (!Array.isArray(values) || values.length === 0) return "";
      const min = Math.min(...values);
      const max = Math.max(...values);
      const span = max - min === 0 ? 1 : max - min;
      const step = values.length > 1 ? width / (values.length - 1) : 0;
      return values.map((value, index) => {
        const x = values.length > 1 ? index * step : width / 2;
        const y = max === min ? height / 2 : height - 1 - ((value - min) / span) * (height - 2);
        return (index === 0 ? "M" : "L") + x.toFixed(1) + " " + y.toFixed(1);
      }).join(" ");
    }

    function flowExample(kind, image) {
      const symbol = (image?.symbols ?? []).find((item) => item.selectable === true);
      const symbolId = symbol === undefined ? "" : symbol.id;
      const nodes = [];
      const edges = [];
      const taken = new Set();
      const add = (type, x, y, extra) => {
        const node = flowCreateNode(type, x, y, Object.assign({}, extra ?? {}, { label: "" }), flowUniqueId("node", taken));
        taken.add(node.id);
        nodes.push(node);
        return node;
      };
      const link = (from, fromPort, to, toPort) => {
        const edge = {
          id: flowUniqueId("edge", new Set(edges.map((item) => item.id))),
          from: { nodeId: from.id, port: fromPort },
          to: { nodeId: to.id, port: toPort },
        };
        edges.push(edge);
      };
      const groupVariables = symbolId === "" ? [] : [symbolId];
      add("probe", 48, 48, { config: { configFile: "", adapterSpeed: 0, accessPort: 0, targetName: "" } });
      add("elf", 304, 48, { config: { elfPath: "" } });
      add("group", 560, 48, { config: { name: "变量组 1", intervalMs: 200, variables: groupVariables, mode: "direct", triggerMode: "off", triggerVariable: "", triggerThreshold: 0 } });
      if (kind === "threshold") {
        const source = add("variable", 48, 230, { config: { symbolId } });
        const limit = add("constant", 48, 410, { config: { value: 100 } });
        const compare = add("compare", 310, 310, { config: { op: "gt" } });
        const display = add("display", 570, 310, {});
        link(source, "value", compare, "a");
        link(limit, "value", compare, "b");
        link(compare, "value", display, "in");
        return { nodes: nodes, edges: edges };
      }
      if (kind === "scale") {
        const source = add("variable", 48, 230, { config: { symbolId } });
        const factor = add("constant", 48, 410, { config: { value: 2 } });
        const scale = add("math", 310, 310, { config: { op: "mul" } });
        const display = add("display", 570, 310, {});
        link(source, "value", scale, "a");
        link(factor, "value", scale, "b");
        link(scale, "value", display, "in");
        return { nodes: nodes, edges: edges };
      }
      const source = add("variable", 48, 230, { config: { symbolId } });
      const graph = add("graph", 330, 214, {});
      link(source, "value", graph, "in");
      return { nodes: nodes, edges: edges };
    }

    function useMonitor(projectDir, flowOptions) {
      const elfPath = typeof flowOptions?.elfPath === "string" ? flowOptions.elfPath.trim() : "";
      const configFile = typeof flowOptions?.configFile === "string" ? flowOptions.configFile.trim() : "";
      const adapterSpeed = typeof flowOptions?.adapterSpeed === "number" && Number.isFinite(flowOptions.adapterSpeed) && flowOptions.adapterSpeed > 0 ? flowOptions.adapterSpeed : 0;
      const [image, setImage] = useState(null);
      const [status, setStatus] = useState(null);
      const [access, setAccess] = useState(null);
      const [samples, setSamples] = useState([]);
      const [error, setError] = useState("");
      const [loading, setLoading] = useState(false);
      const [intervalMs, setIntervalMsState] = useState(readMonitorInterval);
      const [symbolsTick, setSymbolsTick] = useState(0);
      const [pollKick, setPollKick] = useState(0);
      const sinceRef = React.useRef(0);
      const intervalRef = React.useRef(intervalMs);
      intervalRef.current = intervalMs;
      const setIntervalMs = useCallback((next) => {
        const value = Math.min(60000, Math.max(50, Math.round(Number(next) || 200)));
        setIntervalMsState(value);
        intervalRef.current = value;
        writeMonitorInterval(value);
      }, []);
      useEffect(() => {
        let cancelled = false;
        setSamples([]);
        setStatus(null);
        setError("");
        sinceRef.current = 0;
        if (typeof projectDir !== "string" || projectDir === "") {
          setImage(null);
          return () => { cancelled = true; };
        }
        setLoading(true);
        callApi("GET", "monitor/symbols?projectDir=" + encodeURIComponent(projectDir) + (elfPath === "" ? "" : "&elfPath=" + encodeURIComponent(elfPath)))
          .then((result) => {
            if (cancelled) return;
            setLoading(false);
            if (!result.ok) {
              setImage(null);
              setError(result.error);
              return;
            }
            setImage(result.value.monitor);
          })
          .catch((failure) => {
            if (cancelled) return;
            setLoading(false);
            setImage(null);
            setError(describeError(failure));
          });
        return () => { cancelled = true; };
      }, [projectDir, symbolsTick, elfPath]);
      useEffect(() => {
        let cancelled = false;
        let timer = null;
        const poll = async () => {
          const query = sinceRef.current > 0 ? "?since=" + encodeURIComponent(String(sinceRef.current)) : "";
          const result = await callApi("GET", "monitor/state" + query);
          if (cancelled) return;
          let delay = 1200;
          if (result.ok) {
            const payload = result.value.monitor ?? {};
            setAccess(result.value.access ?? null);
            const nextStatus = payload.status ?? null;
            setStatus(nextStatus);
            const lastSeq = nextStatus !== null && typeof nextStatus.seq === "number" ? nextStatus.seq : 0;
            if (sinceRef.current > 0 && lastSeq < sinceRef.current) {
              sinceRef.current = 0;
              setSamples([]);
            }
            const fresh = Array.isArray(payload.samples) ? payload.samples : [];
            if (fresh.length > 0) {
              let maxSeq = 0;
              for (const item of fresh) {
                const seq = Number(item.seq);
                if (Number.isFinite(seq) && seq > maxSeq) maxSeq = seq;
              }
              if (maxSeq > 0) sinceRef.current = Math.max(sinceRef.current, maxSeq);
              setSamples((previous) => {
                const merged = previous.concat(fresh);
                return merged.length > 1200 ? merged.slice(-1200) : merged;
              });
            }
            if (nextStatus !== null && nextStatus.state === "running") delay = 200;
            else if (nextStatus !== null && nextStatus.state === "paused") delay = 800;
          } else {
            setError(result.error);
            delay = 1500;
          }
          if (!cancelled) timer = window.setTimeout(poll, delay);
        };
        poll();
        return () => {
          cancelled = true;
          if (timer !== null) window.clearTimeout(timer);
        };
      }, [projectDir, pollKick]);
      const refreshSymbols = useCallback(() => setSymbolsTick((value) => value + 1), []);
      const startWith = useCallback(async (variables, startOptions) => {
        const list = Array.isArray(variables) ? variables.filter((item) => typeof item === "string" && item !== "") : [];
        if (list.length === 0) {
          setError("先在流程里添加变量读取节点并选择变量");
          return false;
        }
        const options = startOptions !== null && typeof startOptions === "object" ? startOptions : {};
        const useElfPath = typeof options.elfPath === "string" && options.elfPath.trim() !== "" ? options.elfPath.trim() : elfPath;
        const useConfigFile = typeof options.configFile === "string" ? options.configFile.trim() : configFile;
        const optionSpeed = Number(options.adapterSpeed);
        const useAdapterSpeed = Number.isFinite(optionSpeed) && optionSpeed > 0 ? optionSpeed : adapterSpeed;
        const optionInterval = Number(options.intervalMs);
        const useIntervalMs = Number.isFinite(optionInterval) && optionInterval >= 50
          ? Math.min(60000, Math.round(optionInterval))
          : intervalRef.current;
        const useMode = options.mode === "snapshot" ? "snapshot" : "direct";
        const triggerModes = ["rising", "falling", "high", "low"];
        const useTrigger = options.trigger !== null && typeof options.trigger === "object"
          && triggerModes.indexOf(options.trigger.mode) >= 0
          && typeof options.trigger.variable === "string" && options.trigger.variable.trim() !== ""
          && Number.isFinite(Number(options.trigger.threshold))
          ? {
              variable: options.trigger.variable.trim(),
              mode: options.trigger.mode,
              threshold: Number(options.trigger.threshold),
              repeat: options.trigger.repeat === "continuous" ? "continuous" : "single",
              holdMs: Math.max(0, Math.round(Number(options.trigger.holdMs) || 0)),
              timeoutMs: Math.max(0, Math.round(Number(options.trigger.timeoutMs) || 0)),
              preTriggerSamples: (() => {
                const value = Number(options.trigger.preTriggerSamples);
                return Number.isInteger(value) && value >= 0 && value <= 600 ? value : 0;
              })(),
            }
          : null;
        const rawPort = options.accessPort;
        const portNumber = Number(rawPort);
        const useAccessPort = rawPort !== undefined && rawPort !== null && rawPort !== "" && Number.isInteger(portNumber) && portNumber >= 0 && portNumber <= 255
          ? portNumber
          : null;
        const useTargetName = typeof options.targetName === "string" ? options.targetName.trim() : "";
        setError("");
        setSamples([]);
        sinceRef.current = 0;
        const result = await callApi("POST", "monitor/start", {
          projectDir,
          variables: list,
          intervalMs: useIntervalMs,
          ...(useElfPath === "" ? {} : { elfPath: useElfPath }),
          ...(useConfigFile === "" ? {} : { configFile: useConfigFile }),
          ...(useAdapterSpeed > 0 ? { adapterSpeed: useAdapterSpeed } : {}),
          mode: useMode,
          ...(useTrigger === null ? {} : { trigger: useTrigger }),
          ...(useAccessPort === null ? {} : { accessPort: useAccessPort }),
          ...(useTargetName === "" ? {} : { targetName: useTargetName }),
        });
        if (!result.ok) {
          setError(result.error);
          return false;
        }
        setStatus(result.value.monitor?.status ?? null);
        if (result.value.access !== undefined) setAccess(result.value.access);
        setPollKick((value) => value + 1);
        return true;
      }, [projectDir, elfPath, configFile, adapterSpeed]);
      const testProbe = useCallback(async (options) => {
        const opt = options !== null && typeof options === "object" ? options : {};
        const useElfPath = typeof opt.elfPath === "string" && opt.elfPath.trim() !== "" ? opt.elfPath.trim() : elfPath;
        const useConfigFile = typeof opt.configFile === "string" ? opt.configFile.trim() : configFile;
        const optionSpeed = Number(opt.adapterSpeed);
        const useAdapterSpeed = Number.isFinite(optionSpeed) && optionSpeed > 0 ? optionSpeed : adapterSpeed;
        const rawPort = opt.accessPort;
        const portNumber = Number(rawPort);
        const useAccessPort = rawPort !== undefined && rawPort !== null && rawPort !== "" && Number.isInteger(portNumber) && portNumber >= 0 && portNumber <= 255
          ? portNumber
          : null;
        const useTargetName = typeof opt.targetName === "string" ? opt.targetName.trim() : "";
        const result = await callApi("POST", "monitor/probe-test", {
          projectDir,
          ...(useElfPath === "" ? {} : { elfPath: useElfPath }),
          ...(useConfigFile === "" ? {} : { configFile: useConfigFile }),
          ...(useAdapterSpeed > 0 ? { adapterSpeed: useAdapterSpeed } : {}),
          ...(useAccessPort === null ? {} : { accessPort: useAccessPort }),
          ...(useTargetName === "" ? {} : { targetName: useTargetName }),
        });
        if (!result.ok) return { ok: false, message: result.error, target: "", elapsedMs: 0 };
        const report = result.value?.probeTest;
        return report !== null && typeof report === "object"
          ? report
          : { ok: false, message: "探针连接测试没有返回结果", target: "", elapsedMs: 0 };
      }, [projectDir, elfPath, configFile, adapterSpeed]);
      const writeVariable = useCallback(async (variable, value) => {
        const result = await callApi("POST", "monitor/write", { variable, value });
        if (!result.ok) {
          setError(result.error);
          return { ok: false, message: result.error };
        }
        setError("");
        if (result.value?.monitor?.status) setStatus(result.value.monitor.status);
        setPollKick((current) => current + 1);
        return result.value?.write ?? result.value;
      }, []);
      const action = useCallback(async (name) => {
        const result = await callApi("POST", "monitor/" + name, {});
        if (!result.ok) {
          setError(result.error);
          return false;
        }
        setError("");
        setStatus(result.value.monitor?.status ?? null);
        if (result.value.access !== undefined) setAccess(result.value.access);
        if (name === "clear") {
          sinceRef.current = 0;
          setSamples([]);
        }
        setPollKick((value) => value + 1);
        return true;
      }, []);
      return {
      projectDir: projectDir,
      image: image,
        status: status,
        access: access,
        readOnly: access !== null && typeof access === "object" && access.readOnly === true,
        samples: samples,
        error: error,
        loading: loading,
        intervalMs: intervalMs,
        setIntervalMs: setIntervalMs,
        startWith: startWith,
        testProbe: testProbe,
        writeVariable: writeVariable,
        pause: () => action("pause"),
        resume: () => action("resume"),
        stop: () => action("stop"),
        clear: () => action("clear"),
        refreshSymbols: refreshSymbols,
      };
    }

    function useFlow(projectDir) {
      const [flow, setFlowState] = useState(flowEmpty);
      const [flowProject, setFlowProject] = useState("");
      const [selected, setSelected] = useState(null);
      const [dirty, setDirty] = useState(false);
      const [flowError, setFlowError] = useState("");
      const [historyTick, setHistoryTick] = useState(0);
      const flowRef = React.useRef(flow);
      flowRef.current = flow;
      const dirtyRef = React.useRef(dirty);
      dirtyRef.current = dirty;
      const flowHistoryRef = React.useRef([]);
      const flowFutureRef = React.useRef([]);
      const lastFlowHistoryRef = React.useRef({ key: "", at: 0 });
      const cloneFlowState = (value) => JSON.parse(JSON.stringify(value));
      const syncHistory = () => setHistoryTick((value) => value + 1);
      const pushHistory = useCallback((key) => {
        const now = Date.now();
        if (key !== "" && lastFlowHistoryRef.current.key === key && now - lastFlowHistoryRef.current.at < 800) {
          lastFlowHistoryRef.current.at = now;
          return;
        }
        flowHistoryRef.current.push(cloneFlowState(flowRef.current));
        if (flowHistoryRef.current.length > 60) flowHistoryRef.current.shift();
        flowFutureRef.current = [];
        lastFlowHistoryRef.current = { key: key, at: now };
        syncHistory();
      }, []);
      const commit = useCallback((next, key) => {
        pushHistory(typeof key === "string" ? key : "");
        flowRef.current = next;
        setFlowState(next);
        setDirty(true);
        syncHistory();
      }, [pushHistory]);
      useEffect(() => {
        let cancelled = false;
        const loaded = readFlow(projectDir);
        flowRef.current = loaded;
        setFlowState(loaded);
        setFlowProject(projectDir);
        setSelected(null);
        flowHistoryRef.current = [];
        flowFutureRef.current = [];
        lastFlowHistoryRef.current = { key: "", at: 0 };
        setDirty(false);
        setFlowError("");
        syncHistory();
        callApi("GET", "monitor/flow?projectDir=" + encodeURIComponent(projectDir)).then(async (result) => {
          if (cancelled) return;
          if (!result.ok) {
            setFlowError("读取工程流程失败：" + (result.error || "未知错误"));
            return;
          }
          const value = result.value !== null && typeof result.value === "object" ? result.value : {};
          if (value.exists === true && value.flow !== null && value.flow !== undefined) {
            const next = flowSanitize(value.flow);
            flowRef.current = next;
            setFlowState(next);
            setSelected(null);
            flowHistoryRef.current = [];
            flowFutureRef.current = [];
            lastFlowHistoryRef.current = { key: "", at: 0 };
            setDirty(false);
            setFlowError("");
            writeFlow(projectDir, next);
            if (value.migrated === true) {
              const saved = await callApi("POST", "monitor/flow", { projectDir: projectDir, flow: next });
              if (cancelled) return;
              if (!saved.ok) setFlowError("旧版流程已迁移，但写回工程失败：" + (saved.error || "未知错误"));
            }
          } else if (value.exists !== true && (loaded.nodes.length > 0 || loaded.edges.length > 0)) {
            setDirty(true);
          }
        });
        return () => { cancelled = true; };
      }, [projectDir]);
      useEffect(() => {
        if (flowProject !== projectDir) return;
        writeFlow(projectDir, flow);
      }, [flow, flowProject, projectDir]);
      useEffect(() => {
        if (dirty !== true) return undefined;
        const onBeforeUnload = (event) => {
          event.preventDefault();
          event.returnValue = "";
        };
        window.addEventListener("beforeunload", onBeforeUnload);
        return () => window.removeEventListener("beforeunload", onBeforeUnload);
      }, [dirty]);
      const undo = useCallback(() => {
        if (flowHistoryRef.current.length === 0) return false;
        const previous = flowHistoryRef.current.pop();
        flowFutureRef.current.push(cloneFlowState(flowRef.current));
        flowRef.current = previous;
        setFlowState(previous);
        setSelected(null);
        setDirty(true);
        lastFlowHistoryRef.current = { key: "", at: 0 };
        syncHistory();
        return true;
      }, []);
      const redo = useCallback(() => {
        if (flowFutureRef.current.length === 0) return false;
        const next = flowFutureRef.current.pop();
        flowHistoryRef.current.push(cloneFlowState(flowRef.current));
        flowRef.current = next;
        setFlowState(next);
        setSelected(null);
        setDirty(true);
        lastFlowHistoryRef.current = { key: "", at: 0 };
        syncHistory();
        return true;
      }, []);
      const save = useCallback(async () => {
        if (flowProject === "") return { ok: false, error: "缺少工程目录" };
        writeFlow(flowProject, flowRef.current);
        const result = await callApi("POST", "monitor/flow", { projectDir: flowProject, flow: flowRef.current });
        if (result.ok === true) {
          setDirty(false);
          setFlowError("");
          return { ok: true };
        }
        const message = result.error || (result.value !== null && typeof result.value === "object" && typeof result.value.error === "string" ? result.value.error : "") || "保存流程失败";
        setFlowError(message);
        return { ok: false, error: message };
      }, [flowProject]);
      const guardUnsaved = useCallback((message) => {
        if (dirtyRef.current !== true) return true;
        return window.confirm(message || "当前流程有未保存修改，继续将丢弃这些修改。是否继续？");
      }, []);
      const addNode = useCallback((type, extra) => {
        if (FLOW_CATALOG[type] === undefined) return "";
        const current = flowRef.current;
        const spot = flowFindSpot(current);
        const source = extra !== null && typeof extra === "object" ? extra : {};
        let node = flowCreateNode(type, spot.x, spot.y, source, flowUniqueId("node", new Set(current.nodes.map((item) => item.id))));
        if (type === "group" && Array.isArray(node.config?.variables) && node.config.variables.length === 0) {
          const existingIds = [];
          for (const item of current.nodes) {
            if (item.type !== "variable") continue;
            const symbolId = String(item.config?.symbolId ?? "");
            if (symbolId !== "" && existingIds.indexOf(symbolId) < 0) existingIds.push(symbolId);
          }
          if (existingIds.length > 0) {
            node = Object.assign({}, node, { config: Object.assign({}, node.config, { variables: existingIds }) });
          }
        }
        let nodes = current.nodes.concat([node]);
        if (type === "variable" && typeof source.symbolId === "string" && source.symbolId !== "") {
          const groupNode = current.nodes.find((item) => item.type === "group");
          if (groupNode !== undefined) {
            const variables = Array.isArray(groupNode.config?.variables) ? groupNode.config.variables.slice() : [];
            if (variables.indexOf(source.symbolId) < 0) variables.push(source.symbolId);
            nodes = nodes.map((item) => item.id === groupNode.id
              ? Object.assign({}, item, { config: Object.assign({}, item.config, { variables: variables }) })
              : item);
          }
        }
        const next = { nodes: nodes, edges: current.edges };
        commit(next);
        setSelected({ kind: "node", id: node.id });
        return node.id;
      }, [commit]);
      const updateNode = useCallback((id, patch) => {
        const current = flowRef.current;
        const next = { nodes: current.nodes.map((node) => node.id === id ? Object.assign({}, node, patch) : node), edges: current.edges };
        commit(next, "node:" + id);
      }, [commit]);
      const updateConfig = useCallback((id, patch) => {
        const current = flowRef.current;
        const next = {
          nodes: current.nodes.map((node) => node.id === id
            ? Object.assign({}, node, { config: Object.assign({}, node.config, patch) })
            : node),
          edges: current.edges,
        };
        commit(next, "config:" + id);
      }, [commit]);
      const removeNode = useCallback((id) => {
        const current = flowRef.current;
        const next = {
          nodes: current.nodes.filter((node) => node.id !== id),
          edges: current.edges.filter((edge) => edge.from.nodeId !== id && edge.to.nodeId !== id),
        };
        commit(next);
        setSelected((previous) => previous !== null && previous.kind === "node" && previous.id === id ? null : previous);
      }, [commit]);
      const removeEdge = useCallback((id) => {
        const current = flowRef.current;
        const next = { nodes: current.nodes, edges: current.edges.filter((edge) => edge.id !== id) };
        commit(next);
        setSelected((previous) => previous !== null && previous.kind === "edge" && previous.id === id ? null : previous);
      }, [commit]);
      const connect = useCallback((fromNodeId, fromPortId, toNodeId, toPortId) => {
        const current = flowRef.current;
        const fromNode = current.nodes.find((node) => node.id === fromNodeId);
        const toNode = current.nodes.find((node) => node.id === toNodeId);
        if (fromNode === undefined || toNode === undefined) return "节点不存在";
        if (fromNode.id === toNode.id) return "不能把节点输出连回自身";
        const fromCatalog = FLOW_CATALOG[fromNode.type];
        const toCatalog = FLOW_CATALOG[toNode.type];
        if (!fromCatalog.outputs.some((port) => port.id === fromPortId)) return "输出端口不存在";
        if (!toCatalog.inputs.some((port) => port.id === toPortId)) return "输入端口不存在";
        const existing = current.edges.find((edge) => edge.to.nodeId === toNodeId && edge.to.port === toPortId);
        if (existing !== undefined && existing.from.nodeId === fromNodeId && existing.from.port === fromPortId) return "";
        const edges = current.edges.filter((edge) => existing === undefined || edge.id !== existing.id);
        edges.push({
          id: flowUniqueId("edge", new Set(current.edges.map((edge) => edge.id))),
          from: { nodeId: fromNodeId, port: fromPortId },
          to: { nodeId: toNodeId, port: toPortId },
        });
        commit({ nodes: current.nodes, edges: edges });
        return "";
      }, [commit]);
      const clear = useCallback(() => {
        commit(flowEmpty());
        setSelected(null);
      }, [commit]);
      const load = useCallback((next) => {
        commit(flowSanitize(next));
        setSelected(null);
      }, [commit]);
      return {
        flow: flow,
        selected: selected,
        dirty: dirty,
        flowError: flowError,
        canUndo: flowHistoryRef.current.length > 0,
        canRedo: flowFutureRef.current.length > 0,
        historyTick: historyTick,
        undo: undo,
        redo: redo,
        save: save,
        guardUnsaved: guardUnsaved,
        setSelected: setSelected,
        addNode: addNode,
        updateNode: updateNode,
        updateConfig: updateConfig,
        removeNode: removeNode,
        removeEdge: removeEdge,
        connect: connect,
        clear: clear,
        load: load,
      };
    }

    function useMonitorRecording(projectDir, monitor) {
      const [recordStatus, setRecordStatus] = useState(null);
      const [recordings, setRecordings] = useState([]);
      const [recordingError, setRecordingError] = useState("");
      const [replay, setReplay] = useState(null);
      const refreshRecording = React.useCallback(async () => {
        if (typeof projectDir !== "string" || projectDir === "") return;
        const [statusResult, listResult] = await Promise.all([
          callApi("GET", "monitor/record"),
          callApi("GET", "monitor/recordings?projectDir=" + encodeURIComponent(projectDir)),
        ]);
        if (statusResult.ok) setRecordStatus(statusResult.value?.recording ?? null);
        if (listResult.ok) setRecordings(Array.isArray(listResult.value?.recordings) ? listResult.value.recordings : []);
        if (!statusResult.ok || !listResult.ok) {
          setRecordingError(!statusResult.ok ? statusResult.error : listResult.error);
        }
      }, [projectDir]);
      const monitorActive = monitor !== null && monitor !== undefined && monitor.status !== null && monitor.status?.active === true;
      const monitorState = monitor !== null && monitor !== undefined && monitor.status !== null && typeof monitor.status?.state === "string"
        ? monitor.status.state
        : "idle";
      useEffect(() => {
        void refreshRecording();
      }, [refreshRecording, monitorActive, monitorState]);
      useEffect(() => {
        if (recordStatus === null || recordStatus.active !== true) return undefined;
        const timer = window.setInterval(() => void refreshRecording(), 1000);
        return () => window.clearInterval(timer);
      }, [recordStatus?.active, refreshRecording]);
      const startRecording = async () => {
        const result = await callApi("POST", "monitor/record/start", {});
        if (!result.ok) {
          setRecordingError(result.error);
          return;
        }
        setRecordingError("");
        setRecordStatus(result.value?.recording ?? null);
        await refreshRecording();
      };
      const stopRecording = async () => {
        const result = await callApi("POST", "monitor/record/stop", {});
        if (!result.ok) {
          setRecordingError(result.error);
          return;
        }
        setRecordingError("");
        setRecordStatus(result.value?.recording ?? null);
        await refreshRecording();
      };
      const loadRecording = async (name) => {
        if (typeof projectDir !== "string" || projectDir === "") return;
        const result = await callApi("GET", "monitor/recording?projectDir=" + encodeURIComponent(projectDir) + "&file=" + encodeURIComponent(name));
        if (!result.ok) {
          setRecordingError(result.error);
          return;
        }
        const data = result.value?.recording;
        if (data === null || data === undefined || !Array.isArray(data.samples)) {
          setRecordingError("记录文件没有可回放的采样");
          return;
        }
        setRecordingError("");
        setReplay({ file: name, data: data, cursor: data.samples.length > 0 ? 1 : 0, playing: false });
      };
      useEffect(() => {
        if (replay === null || replay.playing !== true) return undefined;
        if (replay.data.samples.length === 0) return undefined;
        const interval = Math.max(50, Math.min(1000, Number(replay.data.header?.intervalMs) || 200));
        const timer = window.setInterval(() => {
          setReplay((previous) => {
            if (previous === null) return previous;
            const total = previous.data.samples.length;
            const nextCursor = Math.min(total, previous.cursor + 1);
            return { ...previous, cursor: nextCursor, playing: nextCursor < total };
          });
        }, interval);
        return () => window.clearInterval(timer);
      }, [replay?.playing, replay?.data]);
      const setReplayCursor = (cursor) => {
        setReplay((previous) => {
          if (previous === null) return previous;
          const total = previous.data.samples.length;
          return { ...previous, cursor: Math.max(0, Math.min(total, Math.round(Number(cursor) || 0))), playing: false };
        });
      };
      return {
        status: recordStatus,
        files: recordings,
        error: recordingError,
        refresh: refreshRecording,
        start: startRecording,
        stop: stopRecording,
        load: loadRecording,
        replay: replay,
        exit: () => setReplay(null),
        setCursor: setReplayCursor,
        togglePlay: () => setReplay((previous) => previous === null ? previous : { ...previous, playing: !previous.playing }),
        exportCsv: () => { if (replay !== null) downloadMonitorRecording(replay.file, "csv", replay.data); },
        exportJson: () => { if (replay !== null) downloadMonitorRecording(replay.file, "json", replay.data); },
      };
    }

    function exportMonitorCsv(samples, symbols) {
      const header = ["序号", "时间(ms)", "时间(ISO)"].concat(symbols.map((symbol) => symbol.name));
      const rows = samples.map((sample) => {
        const values = symbols.map((symbol) => {
          const value = sample.values !== null && typeof sample.values === "object" ? sample.values[symbol.id] : null;
          return value !== null && value !== undefined && value.ok === true ? String(value.text ?? "") : "";
        });
        return [String(sample.seq), String(sample.t), new Date(sample.at).toISOString()].concat(values);
      });
      const text = "\ufeff" + [header.join(",")].concat(rows.map((row) => row.map(csvCell).join(","))).join("\r\n") + "\r\n";
      const blob = new Blob([text], { type: "text/csv;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = "dsh-stm32-monitor-" + new Date().toISOString().replace(/[:.]/gu, "-") + ".csv";
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function monitorRecordingCsvText(data) {
      const symbols = Array.isArray(data.header?.symbols) ? data.header.symbols : [];
      const header = ["seq", "t", "at"];
      for (const symbol of symbols) header.push(symbol.id, symbol.id + ".raw");
      const rows = [header.map(csvCell).join(",")];
      for (const sample of data.samples ?? []) {
        const row = [sample.seq, sample.t, sample.at];
        for (const symbol of symbols) {
          const value = sample.values?.[symbol.id];
          row.push(value?.text ?? "", value?.raw ?? "");
        }
        rows.push(row.map(csvCell).join(","));
      }
      return rows.join("\n") + "\n";
    }

    function monitorRecordingJsonText(data) {
      return JSON.stringify({
        version: data.header?.version,
        header: data.header,
        samples: data.samples ?? [],
        footer: data.footer ?? null,
      }, null, 2) + "\n";
    }

    function downloadMonitorRecording(name, format, data) {
      const csv = format === "csv";
      const text = csv ? monitorRecordingCsvText(data) : monitorRecordingJsonText(data);
      const blob = new Blob([text], { type: (csv ? "text/csv" : "application/json") + ";charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = String(name || "monitor-recording").replace(/\.jsonl$/u, "") + (csv ? ".csv" : ".json");
      document.body.appendChild(link);
      link.click();
      document.body.removeChild(link);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    }

    function FlowNodeCard(props) {
      const node = props.node;
      const catalog = FLOW_CATALOG[node.type];
      const state = props.state ?? null;
      const width = flowNodeWidth(node);
      const height = flowNodeHeight(node);
      const isConfig = catalog?.config === true;
      const symbol = node.type === "variable" && typeof node.config?.symbolId === "string"
        ? props.symbolById.get(node.config.symbolId)
        : undefined;
      const inputs = catalog === undefined ? [] : catalog.inputs;
      const outputs = catalog === undefined ? [] : catalog.outputs;
      const rows = [];
      const connectedInputs = props.connectedInputs;
      const connectedOutputs = props.connectedOutputs;
      inputs.forEach((port, index) => {
        const key = "input-" + port.id;
        const connected = connectedInputs.has(node.id + ":" + port.id);
        rows.push(e(
          "div",
          { key: key, className: "d32-flow-port-row", style: { justifyContent: "flex-start" } },
          e("span", null, port.label),
          e("button", {
            type: "button",
            className: "d32-flow-port",
            "data-flow-port": "input",
            "data-flow-input": "1",
            "data-node-id": node.id,
            "data-port-id": port.id,
            "data-type": port.type ?? "number",
            "data-connected": connected ? "1" : "0",
            title: "输入端口",
            "aria-label": "输入端口 " + port.label,
            onClick: (event) => {
              event.stopPropagation();
              props.onInputClick(node, port);
            },
          }),
        ));
      });
      outputs.forEach((port) => {
        const key = "output-" + port.id;
        const connected = connectedOutputs.has(node.id + ":" + port.id);
        rows.push(e(
          "div",
          { key: key, className: "d32-flow-port-row", style: { justifyContent: "flex-end" } },
          e("span", null, port.label),
          e("button", {
            type: "button",
            className: "d32-flow-port",
            "data-flow-port": "output",
            "data-node-id": node.id,
            "data-port-id": port.id,
            "data-type": port.type ?? "number",
            "data-connected": connected ? "1" : "0",
            title: "输出端口：按住拖到输入端口，或点击后再点输入端口",
            "aria-label": "输出端口 " + port.label,
            onPointerDown: (event) => props.onPortStart(event, node, port),
          }),
        ));
      });
      let preview = null;
      if (node.type === "probe") {
        const speed = Number(node.config?.adapterSpeed);
        const configFile = typeof node.config?.configFile === "string" ? node.config.configFile.trim() : "";
        const accessPort = Number(node.config?.accessPort);
        const targetName = typeof node.config?.targetName === "string" ? node.config.targetName.trim() : "";
        preview = e(
          "div",
          { className: "d32-flow-node-preview", title: configFile === "" ? "自动使用工程 OpenOCD 配置" : configFile },
          (configFile === "" ? "自动配置" : configFile.split(/[\\/]/u).pop())
            + (Number.isFinite(speed) && speed > 0 ? " · " + String(Math.round(speed)) + " kHz" : "")
            + (targetName !== "" ? " · " + targetName : (Number.isInteger(accessPort) && accessPort > 0 ? " · AP" + String(accessPort) : "")),
        );
      } else if (node.type === "elf") {
        const raw = typeof node.config?.elfPath === "string" ? node.config.elfPath.trim() : "";
        const current = raw !== "" ? raw : (typeof props.image?.elfPath === "string" ? props.image.elfPath : "");
        const base = current.split(/[\\/]/u).pop();
        const count = Array.isArray(props.image?.symbols) ? props.image.symbols.length : 0;
        preview = e(
          "div",
          { className: "d32-flow-node-preview", title: current },
          raw !== ""
            ? (base === undefined || base === "" ? raw : base)
            : (props.image === null || props.image === undefined ? "自动查找构建产物" : "自动 · " + (base === undefined || base === "" ? "ELF" : base) + " · " + String(count) + " 个变量"),
        );
      } else if (node.type === "group") {
        const count = Array.isArray(node.config?.variables) ? node.config.variables.length : 0;
        const groupName = typeof node.config?.name === "string" && node.config.name.trim() !== "" ? node.config.name.trim() + " · " : "";
        const modeTag = node.config?.mode === "snapshot" ? " · 快照" : "";
        const triggerTag = ["rising", "falling", "high", "low"].indexOf(node.config?.triggerMode) >= 0 ? " · 触发" : "";
        preview = e(
          "div",
          { className: "d32-flow-node-preview", title: groupName + String(count) + " 个变量" },
          groupName + String(count) + " 个变量 · " + String(flowIntervalValue(node.config?.intervalMs)) + " ms" + modeTag + triggerTag,
        );
      } else if (node.type === "variable") {
        preview = e(
          "div",
          { className: "d32-flow-node-preview", title: symbol === undefined ? "" : symbol.typeName + " · " + symbol.addressHex },
          symbol === undefined ? "未选择变量" : symbol.name + " · " + symbol.typeName,
        );
      } else if (node.type === "constant") {
        preview = e("div", { className: "d32-flow-node-preview" }, "常量 " + flowFormatValue(node.config?.value, "number"));
      } else if (node.type === "math") {
        preview = e("div", { className: "d32-flow-node-preview" }, FLOW_MATH_OPS[node.config?.op] ?? FLOW_MATH_OPS.add);
      } else if (node.type === "compare") {
        preview = e("div", { className: "d32-flow-node-preview" }, FLOW_COMPARE_OPS[node.config?.op] ?? FLOW_COMPARE_OPS.gt);
      } else if (node.type === "logic") {
        preview = e("div", { className: "d32-flow-node-preview" }, FLOW_LOGIC_OPS[node.config?.op] ?? FLOW_LOGIC_OPS.and);
      } else if (node.type === "map") {
        preview = e("div", { className: "d32-flow-node-preview" }, "x × " + flowFormatValue(node.config?.scale, "number") + " + " + flowFormatValue(node.config?.offset, "number"));
      } else if (node.type === "filter") {
        preview = e("div", { className: "d32-flow-node-preview" }, "alpha = " + flowFormatValue(node.config?.alpha, "number"));
      } else if (node.type === "limit") {
        preview = e("div", { className: "d32-flow-node-preview" }, flowFormatValue(node.config?.min, "number") + " ≤ x ≤ " + flowFormatValue(node.config?.max, "number"));
      } else if (node.type === "invert") {
        preview = e("div", { className: "d32-flow-node-preview" }, "逻辑取反");
      } else if (node.type === "select") {
        preview = e("div", { className: "d32-flow-node-preview" }, "条件 ? A : B");
      } else if (node.type === "func") {
        preview = e("div", { className: "d32-flow-node-preview" }, FLOW_FUNC_OPS[node.config?.op] ?? FLOW_FUNC_OPS.sin);
      } else if (node.type === "trigger") {
        preview = e("div", { className: "d32-flow-node-preview" }, (FLOW_TRIGGER_MODES[node.config?.mode] ?? FLOW_TRIGGER_MODES.rising) + " · 阈值 " + flowFormatValue(node.config?.threshold, "number"));
      } else if (node.type === "log") {
        preview = e("div", { className: "d32-flow-node-preview" }, "文本日志");
      }
      let valueText = "—";
      if (state !== null && state.ok === true) valueText = flowFormatValue(state.value, state.type);
      let outputView = null;
      if (node.type === "display") {
        outputView = e("div", { className: "d32-flow-node-value" }, valueText);
      } else if (node.type === "log") {
        const lines = Array.isArray(props.logs) ? props.logs : [];
        outputView = e(
          "pre",
          {
            className: "d32-flow-node-log",
            style: {
              margin: "4px 0 0", padding: "4px 6px", minHeight: "44px", maxHeight: "96px", overflow: "hidden",
              background: "var(--d32-bg)", border: "1px solid var(--d32-line)", borderRadius: "3px",
              fontFamily: "var(--d32-font-code)", fontSize: "10px", lineHeight: "1.45", color: "var(--d32-text-2)", whiteSpace: "pre-wrap",
            },
          },
          lines.length === 0 ? "等待数据…" : lines.slice(-5).join("\n"),
        );
      } else if (node.type === "graph") {
        const history = props.history ?? [];
        const trigger = props.trigger ?? null;
        const triggerIndex = Number.isInteger(props.triggerIndex) ? props.triggerIndex : -1;
        const triggerMarker = trigger !== null && trigger.triggeredAt > 0 && triggerIndex >= 0 && triggerIndex < history.length
          ? (() => {
              const x = history.length > 1 ? triggerIndex * (212 / (history.length - 1)) : 0;
              return e("line", {
                key: "trigger-marker",
                x1: x,
                x2: x,
                y1: 0,
                y2: 64,
                stroke: "var(--d32-accent)",
                strokeWidth: 1,
                strokeDasharray: "3 3",
                opacity: 0.75,
              });
            })()
          : null;
        outputView = e(
          "div",
          { className: "d32-flow-node-chart" },
          e(
            "svg",
            { width: 212, height: 64, viewBox: "0 0 212 64", style: { display: "block", overflow: "visible" }, "aria-label": "实时曲线" },
            e("line", { x1: 0, x2: 212, y1: 32, y2: 32, stroke: "var(--d32-line)", strokeWidth: 1 }),
            history.length > 0
              ? e("path", { d: flowPolylinePath(history, 212, 64), fill: "none", stroke: "var(--d32-accent)", strokeWidth: 1.5 })
              : null,
            triggerMarker,
          ),
          e("div", { className: "d32-flow-node-preview", style: { padding: "2px 0 0" } }, history.length === 0 ? "等待采样" : valueText),
        );
      } else if (node.type !== "variable" && node.type !== "constant" && node.type !== "math" && node.type !== "compare" && node.type !== "logic") {
        outputView = e("div", { className: "d32-flow-node-value" }, valueText);
      } else {
        outputView = e("div", { className: "d32-flow-node-value d32-flow-node-small" }, valueText);
      }
      if (isConfig) outputView = null;
      return e(
        "div",
        {
          className: "d32-flow-node",
          "data-flow-node": node.id,
          "data-selected": props.selected ? "1" : "0",
          "data-node-type": node.type,
          style: { left: node.x + "px", top: node.y + "px", width: width + "px", ...(height === null ? {} : { height: height + "px" }) },
          onPointerDown: (event) => {
            if (event.target.closest !== undefined && event.target.closest("button")) return;
            props.onSelect(node);
          },
        },
        e(
          "div",
          {
            className: "d32-flow-node-head",
            onPointerDown: (event) => props.onDragStart(event, node),
            title: catalog?.hint ?? "",
          },
          icon(catalog?.icon ?? "symbol-misc", { style: { fontSize: "13px" } }),
          e("span", { className: "d32-flow-node-title" }, flowNodeTitle(node)),
          isConfig ? e("span", { className: "d32-flow-node-badge" }, "配置") : null,
          e("button", {
            type: "button",
            className: "d32-flow-node-close",
            title: "删除节点",
            "aria-label": "删除节点",
            onClick: (event) => {
              event.stopPropagation();
              props.onDelete(node);
            },
          }, "×"),
        ),
        e("div", { className: "d32-flow-node-body" }, rows, preview, outputView),
        e("div", {
          className: "d32-flow-node-resize d32-flow-node-resize-e",
          title: "拖拽调整宽度",
          "aria-label": "调整节点宽度",
          "data-flow-resize": "e",
          onPointerDown: (event) => props.onResizeStart(event, node, "e"),
        }),
        e("div", {
          className: "d32-flow-node-resize d32-flow-node-resize-s",
          title: "拖拽调整高度",
          "aria-label": "调整节点高度",
          "data-flow-resize": "s",
          onPointerDown: (event) => props.onResizeStart(event, node, "s"),
        }),
        e("div", {
          className: "d32-flow-node-resize d32-flow-node-resize-se",
          title: "拖拽调整节点大小",
          "aria-label": "调整节点大小",
          "data-flow-resize": "se",
          onPointerDown: (event) => props.onResizeStart(event, node, "se"),
        }),
        state !== null && state.ok !== true && typeof state.error === "string" && state.error !== ""
          ? e("div", { className: "d32-flow-node-error" }, state.error)
          : null,
      );
    }

    function FlowInspector(props) {
      const flow = props.flow;
      const selected = flow.selected;
      const [groupFilter, setGroupFilter] = React.useState("");
      const [probeNotice, setProbeNotice] = React.useState(null);
      const [probeBusy, setProbeBusy] = React.useState(false);
      const [targetOptions, setTargetOptions] = React.useState([]);
      const [targetNotice, setTargetNotice] = React.useState("");
      const [targetBusy, setTargetBusy] = React.useState(false);
      const [writeValue, setWriteValue] = React.useState("");
      const [writeNotice, setWriteNotice] = React.useState("");
      const [writeBusy, setWriteBusy] = React.useState(false);
      const node = selected !== null && selected.kind === "node" ? flow.flow.nodes.find((item) => item.id === selected.id) : undefined;
      const edge = selected !== null && selected.kind === "edge" ? flow.flow.edges.find((item) => item.id === selected.id) : undefined;
      if (node === undefined && edge === undefined) {
        return e(
          "div",
          { className: "d32-flow-inspector" },
          e("div", { className: "d32-flow-inspector-title" }, "流程属性"),
          e("div", { className: "d32-flow-hint" }, "节点 " + String(flow.flow.nodes.length) + " 个，连线 " + String(flow.flow.edges.length) + " 条。"),
          e("div", { className: "d32-flow-hint", style: { marginTop: "8px" } }, "在画布中选中节点或连线可编辑属性。Delete 删除选中项，Esc 取消连线。"),
        );
      }
      if (edge !== undefined) {
        const from = flow.flow.nodes.find((item) => item.id === edge.from.nodeId);
        const to = flow.flow.nodes.find((item) => item.id === edge.to.nodeId);
        return e(
          "div",
          { className: "d32-flow-inspector" },
          e("div", { className: "d32-flow-inspector-title" }, "连线属性"),
          e("div", { className: "d32-flow-hint" }, (from === undefined ? edge.from.nodeId : flowNodeTitle(from)) + " · " + edge.from.port + " → " + (to === undefined ? edge.to.nodeId : flowNodeTitle(to)) + " · " + edge.to.port),
          e("button", {
            type: "button",
            className: "d32-btn",
            style: Object.assign({}, MONITOR_BUTTON, { marginTop: "10px" }),
            onClick: () => flow.removeEdge(edge.id),
          }, "删除连线"),
        );
      }
      if (node === undefined) return null;
      const catalog = FLOW_CATALOG[node.type];
      const symbols = (props.monitor.image?.symbols ?? []).filter((symbol) => symbol.selectable === true);
      const currentSymbolId = node.type === "variable" ? String(node.config?.symbolId ?? "") : "";
      const currentSymbol = node.type === "variable" ? (props.monitor.image?.symbols ?? []).find((symbol) => symbol.id === currentSymbolId) : undefined;
      const config = node.config ?? {};
      const updateConfig = (patch) => flow.updateConfig(node.id, patch);
      const fields = [];
      const active = props.monitor.status !== null && props.monitor.status !== undefined && props.monitor.status.active === true;
      if (node.type === "variable") {
        fields.push(e(
          "label",
          { key: "symbol", className: "d32-flow-field" },
          e("span", null, "变量"),
          e(
            "select",
            {
              value: currentSymbolId,
              onChange: (event) => updateConfig({ symbolId: event.target.value }),
            },
            [e("option", { key: "__empty", value: "" }, "选择变量…")].concat(
              symbols.map((symbol) => e("option", { key: symbol.id, value: symbol.id }, symbol.name + " · " + symbol.typeName)),
            ),
          ),
        ));
        if (currentSymbolId !== "" && currentSymbol === undefined) {
          fields.push(e("div", { key: "missing", className: "d32-flow-hint", style: { color: "var(--d32-err)" } }, "当前选择的变量不在 ELF 变量表中"));
        } else if (currentSymbol !== undefined) {
          fields.push(e("div", { key: "sym-info", className: "d32-flow-hint" }, currentSymbol.typeName + " · " + currentSymbol.addressHex));
          if (currentSymbol.selectable === true) {
            const writeActive = props.monitor.status !== null && props.monitor.status.active === true;
            fields.push(e(
              "label",
              { key: "writeValue", className: "d32-flow-field" },
              e("span", null, "写入变量值"),
              e("input", {
                type: "text",
                value: writeValue,
                placeholder: "输入值，例如 1 / 0x10 / 3.14",
                onChange: (event) => setWriteValue(event.target.value),
              }),
            ));
            fields.push(e(
              "div",
              { key: "write-action", className: "d32-flow-inspector-actions" },
              e("button", {
                type: "button",
                className: "d32-btn",
                style: MONITOR_BUTTON,
                disabled: writeBusy || !writeActive || writeValue === "",
                title: !writeActive ? "先运行 Monitor 再写入" : "写入时短暂暂停目标并立即恢复",
                onClick: async () => {
                  if (writeBusy) return;
                  if (!window.confirm("写入 " + currentSymbol.name + " = " + writeValue + "？\n写入期间会短暂暂停目标并立即恢复。")) return;
                  setWriteBusy(true);
                  setWriteNotice("");
                  try {
                    const result = await props.monitor.writeVariable(currentSymbolId, writeValue);
                    setWriteNotice(result?.ok === true ? (result.message || "写入成功") : ("写入失败：" + (result?.message || "未知错误")));
                  } catch (error) {
                    setWriteNotice("写入失败：" + describeError(error));
                  } finally {
                    setWriteBusy(false);
                  }
                },
              }, writeBusy ? "写入中…" : "写入变量"),
            ));
            fields.push(e("div", { key: "write-note", className: "d32-flow-hint" }, "只允许写标量变量与 RAM 地址；Flash/系统存储拒绝写入。"));
            if (writeNotice !== "") {
              fields.push(e("div", {
                key: "write-result",
                className: "d32-flow-hint",
                style: { color: writeNotice.startsWith("写入失败") ? "var(--d32-err)" : "var(--d32-text-2)" },
              }, writeNotice));
            }
          }
        }
      } else if (node.type === "probe") {
        const speed = Number(config.adapterSpeed);
        const accessPort = Number(config.accessPort);
        fields.push(e(
          "label",
          { key: "configFile", className: "d32-flow-field" },
          e("span", null, "OpenOCD 配置"),
          e("input", {
            type: "text",
            value: typeof config.configFile === "string" ? config.configFile : "",
            placeholder: "留空自动查找 openocd.cfg",
            onChange: (event) => updateConfig({ configFile: event.target.value }),
          }),
        ));
        fields.push(e(
          "label",
          { key: "adapterSpeed", className: "d32-flow-field" },
          e("span", null, "适配器速率 (kHz)"),
          e("input", {
            type: "number",
            min: "1",
            step: "1",
            value: Number.isFinite(speed) && speed > 0 ? String(Math.round(speed)) : "",
            placeholder: "自动",
            onChange: (event) => {
              const raw = event.target.value.trim();
              const next = Number(raw);
              updateConfig({ adapterSpeed: raw === "" || !Number.isFinite(next) || next <= 0 ? 0 : Math.round(next) });
            },
          }),
        ));
        fields.push(e(
          "label",
          { key: "accessPort", className: "d32-flow-field" },
          e("span", null, "访问端口 / AP 编号"),
          e("input", {
            type: "number",
            min: "0",
            max: "255",
            step: "1",
            value: Number.isInteger(accessPort) && accessPort >= 0 && accessPort <= 255 ? String(accessPort) : "0",
            placeholder: "0",
            onChange: (event) => {
              const raw = event.target.value.trim();
              const next = Number(raw);
              updateConfig({ accessPort: raw === "" || !Number.isInteger(next) || next < 0 || next > 255 ? 0 : next });
            },
          }),
        ));
        fields.push(e(
          "label",
          { key: "targetName", className: "d32-flow-field" },
          e("span", null, "目标核名称（可选）"),
          e("input", {
            type: "text",
            value: typeof config.targetName === "string" ? config.targetName : "",
            placeholder: "如 stm32h7x.cpu1；留空按访问端口匹配",
            onChange: (event) => updateConfig({ targetName: event.target.value }),
          }),
        ));
        fields.push(e("div", { key: "probe-note", className: "d32-flow-hint" }, "当前后端：OpenOCD Tcl；配置路径相对程序目录解析，留空自动查找工程 openocd.cfg 与探针。多核目标优先按目标核名称选择，其次按访问端口匹配 target 的 AP 编号。"));
        fields.push(e(
          "div",
          { key: "probe-test", className: "d32-flow-inspector-actions" },
          e("button", {
            type: "button",
            className: "d32-btn",
            style: MONITOR_BUTTON,
            disabled: probeBusy || active,
            title: active ? "先停止 Monitor 再测试探针连接" : "启动临时 OpenOCD 会话测试探针连接",
            onClick: async () => {
              if (probeBusy) return;
              setProbeBusy(true);
              setProbeNotice("正在测试探针连接…");
              try {
                const result = await props.monitor.testProbe(flowMonitorConfig(flow.flow));
                setProbeNotice(result?.ok === true
                  ? "连接成功 · " + (result.message || "OpenOCD Tcl 已就绪") + (result.target ? " · " + result.target : "")
                  : "连接失败 · " + (result?.message || "未知错误"));
              } catch (error) {
                setProbeNotice("连接失败 · " + describeError(error));
              } finally {
                setProbeBusy(false);
              }
            },
          }, probeBusy ? "测试中…" : "测试连接"),
          e("button", {
            type: "button",
            className: "d32-btn",
            style: MONITOR_BUTTON,
            disabled: probeBusy || targetBusy || active,
            title: active ? "先停止 Monitor 再列出目标核" : "启动临时 OpenOCD 会话列出可用目标核",
            onClick: async () => {
              if (targetBusy) return;
              setTargetBusy(true);
              setTargetNotice("正在列出目标核…");
              try {
                const configSpec = flowMonitorConfig(flow.flow);
                const result = await callApi("POST", "monitor/targets", {
                  projectDir: props.monitor.projectDir,
                  ...(configSpec.configFile === "" ? {} : { configFile: configSpec.configFile }),
                  ...(configSpec.elfPath === "" ? {} : { elfPath: configSpec.elfPath }),
                  ...(configSpec.adapterSpeed > 0 ? { adapterSpeed: configSpec.adapterSpeed } : {}),
                });
                if (!result.ok) {
                  setTargetOptions([]);
                  setTargetNotice("列出目标核失败 · " + result.error);
                } else {
                  const payload = result.value?.targets ?? {};
                  const targets = Array.isArray(payload.targets) ? payload.targets : [];
                  setTargetOptions(targets);
                  setTargetNotice(targets.length === 0
                    ? (payload.message || "没有发现目标核")
                    : (payload.message || ("发现 " + String(targets.length) + " 个目标核")));
                }
              } catch (error) {
                setTargetOptions([]);
                setTargetNotice("列出目标核失败 · " + describeError(error));
              } finally {
                setTargetBusy(false);
              }
            },
          }, targetBusy ? "查询中…" : "列出目标核"),
        ));
        if (targetOptions.length > 0) {
          fields.push(e(
            "div",
            { key: "probe-target-list", style: { display: "flex", flexDirection: "column", gap: "4px", marginTop: "6px" } },
            targetOptions.map((target) => e("button", {
              key: String(target.name),
              type: "button",
              className: "d32-btn",
              style: MONITOR_BUTTON,
              title: "选择目标核 " + String(target.name) + (target.accessPort === null ? "" : "（AP" + String(target.accessPort) + "）"),
              onClick: () => updateConfig({
                targetName: String(target.name),
                ...(Number.isInteger(target.accessPort) ? { accessPort: target.accessPort } : {}),
              }),
            }, String(target.name) + (target.current === true ? " · 当前" : "") + (target.accessPort === null ? "" : " · AP" + String(target.accessPort)))),
          ));
        }
        if (targetNotice !== "") {
          fields.push(e("div", { key: "probe-target-notice", className: "d32-flow-hint" }, targetNotice));
        }
        if (probeNotice !== null && probeNotice !== "") {
          fields.push(e("div", { key: "probe-result", className: "d32-flow-hint", style: { color: probeNotice.startsWith("连接失败") ? "var(--d32-err)" : "var(--d32-text-2)" } }, probeNotice));
        }
      } else if (node.type === "elf") {
        fields.push(e(
          "label",
          { key: "elfPath", className: "d32-flow-field" },
          e("span", null, "ELF 文件"),
          e("input", {
            type: "text",
            value: typeof config.elfPath === "string" ? config.elfPath : "",
            placeholder: "留空自动查找构建产物",
            onChange: (event) => updateConfig({ elfPath: event.target.value }),
          }),
        ));
        const currentElf = typeof props.monitor.image?.elfPath === "string" ? props.monitor.image.elfPath : "";
        const count = Array.isArray(props.monitor.image?.symbols) ? props.monitor.image.symbols.length : 0;
        fields.push(e(
          "div",
          { key: "elf-info", className: "d32-flow-hint", title: currentElf },
          currentElf === ""
            ? (props.monitor.loading ? "正在解析 ELF 变量表…" : (props.monitor.error || "尚未解析 ELF 变量表"))
            : "当前：" + currentElf + " · " + String(count) + " 个变量",
        ));
        fields.push(e(
          "div",
          { key: "elf-action", className: "d32-flow-inspector-actions" },
          e("button", {
            type: "button",
            className: "d32-btn",
            style: MONITOR_BUTTON,
            disabled: props.monitor.loading,
            onClick: props.monitor.refreshSymbols,
          }, props.monitor.loading ? "解析中…" : "重新解析"),
        ));
      } else if (node.type === "group") {
        const groupVars = Array.isArray(config.variables)
          ? config.variables.filter((item) => typeof item === "string")
          : [];
        const key = String(groupFilter).trim().toLowerCase();
        const visibleGroupSymbols = symbols.filter((symbol) => {
          if (key === "") return true;
          return (symbol.name + " " + symbol.typeName + " " + symbol.addressHex).toLowerCase().indexOf(key) >= 0;
        });
        fields.push(e(
          "label",
          { key: "groupName", className: "d32-flow-field" },
          e("span", null, "变量组名称"),
          e("input", {
            type: "text",
            value: typeof config.name === "string" ? config.name : "",
            placeholder: "变量组 1",
            onChange: (event) => updateConfig({ name: event.target.value }),
          }),
        ));
        fields.push(e(
          "label",
          { key: "interval", className: "d32-flow-field" },
          e("span", null, "采样间隔 (ms)"),
          e("input", {
            type: "number",
            min: "50",
            max: "60000",
            step: "10",
            value: String(flowIntervalValue(config.intervalMs)),
            onChange: (event) => updateConfig({ intervalMs: flowIntervalValue(event.target.value) }),
          }),
        ));
        fields.push(e(
          "label",
          { key: "acquisitionMode", className: "d32-flow-field" },
          e("span", null, "采集模式"),
          e(
            "select",
            {
              value: config.mode === "snapshot" ? "snapshot" : "direct",
              onChange: (event) => updateConfig({ mode: event.target.value === "snapshot" ? "snapshot" : "direct" }),
            },
            e("option", { value: "direct" }, "直接读取（非侵入）"),
            e("option", { value: "snapshot" }, "快照读取（短暂暂停目标）"),
          ),
        ));
        const triggerMode = ["rising", "falling", "high", "low"].indexOf(config.triggerMode) >= 0 ? config.triggerMode : "off";
        fields.push(e(
          "label",
          { key: "triggerMode", className: "d32-flow-field" },
          e("span", null, "触发方式"),
          e(
            "select",
            {
              value: triggerMode,
              onChange: (event) => updateConfig({ triggerMode: event.target.value }),
            },
            e("option", { value: "off" }, "关闭（立即开始采集）"),
            e("option", { value: "rising" }, "上升沿触发"),
            e("option", { value: "falling" }, "下降沿触发"),
            e("option", { value: "high" }, "高电平触发（≥ 阈值）"),
            e("option", { value: "low" }, "低电平触发（≤ 阈值）"),
          ),
        ));
        if (triggerMode !== "off") {
          const triggerVariable = typeof config.triggerVariable === "string" ? config.triggerVariable : "";
          const triggerChoices = groupVars.slice();
          if (triggerVariable !== "" && triggerChoices.indexOf(triggerVariable) < 0) triggerChoices.push(triggerVariable);
          const symbolName = (id) => {
            const found = (props.monitor.image?.symbols ?? []).find((symbol) => symbol.id === id);
            return found === undefined ? id : found.name;
          };
          fields.push(e(
            "label",
            { key: "triggerVariable", className: "d32-flow-field" },
            e("span", null, "触发变量"),
            e(
              "select",
              {
                value: triggerVariable,
                onChange: (event) => updateConfig({ triggerVariable: event.target.value }),
              },
              [e("option", { key: "__empty", value: "" }, "选择变量…")].concat(
                triggerChoices.map((id) => e("option", { key: id, value: id }, symbolName(id))),
              ),
            ),
          ));
          fields.push(e(
            "label",
            { key: "triggerThreshold", className: "d32-flow-field" },
            e("span", null, "触发阈值"),
            e("input", {
              type: "number",
              step: "any",
              value: Number.isFinite(Number(config.triggerThreshold)) ? String(config.triggerThreshold) : "0",
              onChange: (event) => {
                const value = Number(event.target.value);
                updateConfig({ triggerThreshold: Number.isFinite(value) ? value : 0 });
              },
            }),
          ));
          fields.push(e(
            "label",
            { key: "triggerRepeat", className: "d32-flow-field" },
            e("span", null, "触发次数"),
            e(
              "select",
              {
                value: config.triggerRepeat === "continuous" ? "continuous" : "single",
                onChange: (event) => updateConfig({ triggerRepeat: event.target.value === "continuous" ? "continuous" : "single" }),
              },
              e("option", { value: "single" }, "单次触发"),
              e("option", { value: "continuous" }, "连续触发（条件复位后重新等待）"),
            ),
          ));
          fields.push(e(
            "label",
            { key: "triggerPreSamples", className: "d32-flow-field" },
            e("span", null, "预触发样本数"),
            e("input", {
              type: "number",
              min: "0",
              max: "600",
              step: "1",
              value: String(Number.isInteger(Number(config.triggerPreSamples)) ? Math.max(0, Math.min(600, Number(config.triggerPreSamples))) : 0),
              onChange: (event) => {
                const value = Number(event.target.value);
                updateConfig({ triggerPreSamples: Number.isInteger(value) && value >= 0 && value <= 600 ? value : 0 });
              },
            }),
          ));
          fields.push(e(
            "label",
            { key: "triggerHoldMs", className: "d32-flow-field" },
            e("span", null, "保持时间 (ms)"),
            e("input", {
              type: "number",
              min: "0",
              step: "10",
              value: String(Math.max(0, Math.round(Number(config.triggerHoldMs) || 0))),
              onChange: (event) => updateConfig({ triggerHoldMs: Math.max(0, Math.round(Number(event.target.value) || 0)) }),
            }),
          ));
          fields.push(e(
            "label",
            { key: "triggerTimeoutMs", className: "d32-flow-field" },
            e("span", null, "触发超时 (ms)"),
            e("input", {
              type: "number",
              min: "0",
              step: "100",
              title: "0 表示不超时；超时后停止采集",
              value: String(Math.max(0, Math.round(Number(config.triggerTimeoutMs) || 0))),
              onChange: (event) => updateConfig({ triggerTimeoutMs: Math.max(0, Math.round(Number(event.target.value) || 0)) }),
            }),
          ));
          const liveTrigger = props.monitor.status?.trigger;
          const liveCurrent = liveTrigger !== null && liveTrigger !== undefined
            && typeof liveTrigger.currentValue === "number" && Number.isFinite(liveTrigger.currentValue)
            ? liveTrigger.currentValue
            : null;
          fields.push(e(
            "div",
            { key: "trigger-note", className: "d32-flow-hint" },
            "上升沿：前值 < 阈值且当前值 ≥ 阈值；下降沿：前值 > 阈值且当前值 ≤ 阈值；高/低电平：当前值持续满足阈值并达到保持时间。预触发保留命中前最近 N 个样本，超时 0 表示不超时。触发变量必须先在变量组中勾选。"
              + (liveCurrent === null ? "" : " 当前触发变量值：" + String(liveCurrent)),
          ));
        }
        if (config.mode === "snapshot") {
          fields.push(e("div", { key: "snapshot-note", className: "d32-flow-hint" }, "快照读取会在每次采样时短暂 halt 目标、批量读取后 resume；不复用 ST 的 Snapshot FW，也不需要 Header 地址。"));
        }
        fields.push(e(
          "div",
          { key: "group-search", className: "d32-flow-field" },
          e("input", {
            type: "search",
            className: "d32-flow-search",
            placeholder: "筛选变量名 / 类型 / 地址",
            value: groupFilter,
            onChange: (event) => setGroupFilter(event.target.value),
          }),
        ));
        fields.push(e(
          "div",
          { key: "group-actions", className: "d32-flow-inspector-actions" },
          e("span", { className: "d32-flow-hint" }, String(groupVars.length) + " 个已选"),
          e("button", {
            type: "button",
            className: "d32-btn",
            style: MONITOR_BUTTON,
            disabled: symbols.length === 0,
            onClick: () => updateConfig({ variables: symbols.map((symbol) => symbol.id) }),
          }, "全选"),
          e("button", {
            type: "button",
            className: "d32-btn",
            style: MONITOR_BUTTON,
            disabled: groupVars.length === 0,
            onClick: () => updateConfig({ variables: [] }),
          }, "清空"),
        ));
        fields.push(
          visibleGroupSymbols.length === 0
            ? e("div", { key: "group-empty", className: "d32-flow-hint" }, symbols.length === 0 ? "等待 ELF 变量表…" : "没有匹配的变量。")
            : e(
                "div",
                { key: "group-list", className: "d32-flow-check-list", role: "group", "aria-label": "变量组变量" },
                visibleGroupSymbols.map((symbol) => {
                  const checked = groupVars.indexOf(symbol.id) >= 0;
                  return e(
                    "label",
                    {
                      key: symbol.id,
                      className: "d32-flow-check-row",
                      title: symbol.addressHex + " · " + symbol.typeName,
                    },
                    e("input", {
                      type: "checkbox",
                      checked: checked,
                      onChange: (event) => {
                        const next = groupVars.slice();
                        const index = next.indexOf(symbol.id);
                        if (event.target.checked && index < 0) next.push(symbol.id);
                        if (!event.target.checked && index >= 0) next.splice(index, 1);
                        updateConfig({ variables: next });
                      },
                    }),
                    e("span", { className: "d32-flow-var-main" },
                      e("span", { className: "d32-flow-var-name" }, symbol.name),
                      e("span", { className: "d32-flow-var-meta" }, symbol.typeName + " · " + symbol.addressHex),
                    ),
                  );
                }),
              ),
        );
      } else if (node.type === "constant") {
        fields.push(e(
          "label",
          { key: "value", className: "d32-flow-field" },
          e("span", null, "数值"),
          e("input", {
            type: "number",
            step: "any",
            value: Number.isFinite(Number(config.value)) ? String(config.value) : "0",
            onChange: (event) => {
              const value = Number(event.target.value);
              updateConfig({ value: Number.isFinite(value) ? value : 0 });
            },
          }),
        ));
      } else if (node.type === "math") {
        fields.push(e(
          "label",
          { key: "op", className: "d32-flow-field" },
          e("span", null, "运算"),
          e(
            "select",
            { value: config.op ?? "add", onChange: (event) => updateConfig({ op: event.target.value }) },
            Object.keys(FLOW_MATH_OPS).map((key) => e("option", { key: key, value: key }, FLOW_MATH_OPS[key])),
          ),
        ));
      } else if (node.type === "compare") {
        fields.push(e(
          "label",
          { key: "op", className: "d32-flow-field" },
          e("span", null, "比较条件"),
          e(
            "select",
            { value: config.op ?? "gt", onChange: (event) => updateConfig({ op: event.target.value }) },
            Object.keys(FLOW_COMPARE_OPS).map((key) => e("option", { key: key, value: key }, FLOW_COMPARE_OPS[key])),
          ),
        ));
        } else if (node.type === "logic") {
          fields.push(e(
            "label",
            { key: "op", className: "d32-flow-field" },
            e("span", null, "逻辑运算"),
            e(
              "select",
              { value: config.op ?? "and", onChange: (event) => updateConfig({ op: event.target.value }) },
              Object.keys(FLOW_LOGIC_OPS).map((key) => e("option", { key: key, value: key }, FLOW_LOGIC_OPS[key])),
            ),
          ));
        } else if (node.type === "map") {
          fields.push(e(
            "label",
            { key: "scale", className: "d32-flow-field" },
            e("span", null, "缩放 (×)"),
            e("input", {
              type: "number",
              step: "any",
              value: Number.isFinite(Number(config.scale)) ? String(config.scale) : "1",
              onChange: (event) => {
                const value = Number(event.target.value);
                updateConfig({ scale: Number.isFinite(value) ? value : 1 });
              },
            }),
          ));
          fields.push(e(
            "label",
            { key: "offset", className: "d32-flow-field" },
            e("span", null, "偏移 (+)"),
            e("input", {
              type: "number",
              step: "any",
              value: Number.isFinite(Number(config.offset)) ? String(config.offset) : "0",
              onChange: (event) => {
                const value = Number(event.target.value);
                updateConfig({ offset: Number.isFinite(value) ? value : 0 });
              },
            }),
          ));
        } else if (node.type === "filter") {
          fields.push(e(
            "label",
            { key: "alpha", className: "d32-flow-field" },
            e("span", null, "平滑系数 alpha (0.01–1)"),
            e("input", {
              type: "number",
              min: "0.01",
              max: "1",
              step: "0.05",
              value: Number.isFinite(Number(config.alpha)) ? String(config.alpha) : "0.2",
              onChange: (event) => {
                const value = Number(event.target.value);
                updateConfig({ alpha: Number.isFinite(value) ? Math.min(1, Math.max(0.01, value)) : 0.2 });
              },
            }),
          ));
        } else if (node.type === "limit") {
          fields.push(e(
            "label",
            { key: "min", className: "d32-flow-field" },
            e("span", null, "下限"),
            e("input", {
              type: "number",
              step: "any",
              value: Number.isFinite(Number(config.min)) ? String(config.min) : "0",
              onChange: (event) => {
                const value = Number(event.target.value);
                updateConfig({ min: Number.isFinite(value) ? value : 0 });
              },
            }),
          ));
          fields.push(e(
            "label",
            { key: "max", className: "d32-flow-field" },
            e("span", null, "上限"),
            e("input", {
              type: "number",
              step: "any",
              value: Number.isFinite(Number(config.max)) ? String(config.max) : "100",
              onChange: (event) => {
                const value = Number(event.target.value);
                updateConfig({ max: Number.isFinite(value) ? value : 100 });
              },
            }),
          ));
        } else if (node.type === "func") {
          fields.push(e(
            "label",
            { key: "op", className: "d32-flow-field" },
            e("span", null, "函数"),
            e(
              "select",
              { value: FLOW_FUNC_OPS[config.op] !== undefined ? config.op : "sin", onChange: (event) => updateConfig({ op: event.target.value }) },
              Object.keys(FLOW_FUNC_OPS).map((key) => e("option", { key: key, value: key }, FLOW_FUNC_OPS[key])),
            ),
          ));
          if (config.op === "clamp") {
            fields.push(e(
              "label",
              { key: "funcMin", className: "d32-flow-field" },
              e("span", null, "下限"),
              e("input", {
                type: "number",
                step: "any",
                value: Number.isFinite(Number(config.min)) ? String(config.min) : "0",
                onChange: (event) => {
                  const value = Number(event.target.value);
                  updateConfig({ min: Number.isFinite(value) ? value : 0 });
                },
              }),
            ));
            fields.push(e(
              "label",
              { key: "funcMax", className: "d32-flow-field" },
              e("span", null, "上限"),
              e("input", {
                type: "number",
                step: "any",
                value: Number.isFinite(Number(config.max)) ? String(config.max) : "100",
                onChange: (event) => {
                  const value = Number(event.target.value);
                  updateConfig({ max: Number.isFinite(value) ? value : 100 });
                },
              }),
            ));
          }
        } else if (node.type === "trigger") {
          fields.push(e(
            "label",
            { key: "triggerModeNode", className: "d32-flow-field" },
            e("span", null, "触发方向"),
            e(
              "select",
              { value: config.mode === "falling" ? "falling" : "rising", onChange: (event) => updateConfig({ mode: event.target.value === "falling" ? "falling" : "rising" }) },
              Object.keys(FLOW_TRIGGER_MODES).map((key) => e("option", { key: key, value: key }, FLOW_TRIGGER_MODES[key])),
            ),
          ));
          fields.push(e(
            "label",
            { key: "triggerThresholdNode", className: "d32-flow-field" },
            e("span", null, "阈值"),
            e("input", {
              type: "number",
              step: "any",
              value: Number.isFinite(Number(config.threshold)) ? String(config.threshold) : "0",
              onChange: (event) => {
                const value = Number(event.target.value);
                updateConfig({ threshold: Number.isFinite(value) ? value : 0 });
              },
            }),
          ));
        }
      return e(
        "div",
        { className: "d32-flow-inspector" },
        e("div", { className: "d32-flow-inspector-title" }, "流程属性"),
        e(
          "label",
          { className: "d32-flow-field" },
          e("span", null, "节点名称"),
          e("input", {
            type: "text",
            value: typeof node.label === "string" ? node.label : "",
            placeholder: catalog?.label ?? "节点名称",
            onChange: (event) => flow.updateNode(node.id, { label: event.target.value }),
          }),
        ),
        e("div", { className: "d32-flow-hint", style: { marginBottom: "8px" } }, "类型：" + (catalog?.label ?? node.type) + " · " + node.id),
        fields,
        e("div", { className: "d32-flow-hint", style: { marginTop: "8px" } }, catalog?.hint ?? ""),
        e("button", {
          type: "button",
          className: "d32-btn",
          style: Object.assign({}, MONITOR_BUTTON, { marginTop: "10px" }),
          onClick: () => {
            flow.removeNode(node.id);
            flow.setSelected(null);
          },
        }, "删除节点"),
      );
    }

    function FlowSidebar(props) {
      const monitor = props.monitor;
      const flow = props.flow;
      const rec = props.recording ?? null;
      const status = monitor.status ?? null;
      const image = monitor.image ?? null;
      const symbols = image !== null && Array.isArray(image.symbols) ? image.symbols : [];
      const [filter, setFilter] = useState("");
      const [notice, setNotice] = useState("");
      const [busy, setBusy] = useState(false);
      const state = status !== null && typeof status.state === "string" ? status.state : "idle";
      const active = state !== "idle";
      const running = state === "running";
      const paused = state === "paused";
      const armed = running && status !== null && status.armed === true;
      const timedOut = status !== null && status.trigger !== null && status.trigger !== undefined && status.trigger.timedOut === true;
      const reconnecting = status !== null && status.reconnecting === true;
      const groupNode = flowGroupNode(flow.flow);
      const intervalValue = groupNode === undefined ? monitor.intervalMs : flowIntervalValue(groupNode.config?.intervalMs);
      const intervalOptions = MONITOR_INTERVAL_OPTIONS.indexOf(intervalValue) >= 0
        ? MONITOR_INTERVAL_OPTIONS
        : MONITOR_INTERVAL_OPTIONS.concat([intervalValue]).sort((left, right) => left - right);
      const key = String(filter).trim().toLowerCase();
      const visible = symbols.filter((symbol) => {
        if (key === "") return true;
        return (symbol.name + " " + symbol.typeName + " " + symbol.addressHex).toLowerCase().indexOf(key) >= 0;
      });
      const run = async () => {
        if (busy) return;
        const problem = flowValidate(flow.flow, image);
        if (problem !== "") {
          setNotice(problem);
          return;
        }
        setNotice("");
        setBusy(true);
        await monitor.startWith(flowBuildVariables(flow.flow), flowMonitorConfig(flow.flow));
        setBusy(false);
      };
      const applyExample = (kind) => {
        if (flow.flow.nodes.length > 0) {
          const accepted = flow.dirty === true
            ? flow.guardUnsaved("替换当前流程？当前节点和连线将被覆盖，未保存修改会丢失。")
            : window.confirm("替换当前流程？当前节点和连线将被覆盖。");
          if (!accepted) return;
        }
        const first = symbols.find((symbol) => symbol.selectable === true);
        if (first === undefined) {
          setNotice("当前变量表没有可采样变量");
          return;
        }
        flow.load(flowExample(kind, image));
        setNotice("");
      };
      return e(
        "div",
        { className: "d32-flow-side" },
        e(
          "div",
          { className: "d32-monitor-side-row" },
          e("span", { className: "d32-monitor-status" },
            e("span", { className: "d32-monitor-dot", "data-on": running ? "1" : "0", "data-paused": paused ? "1" : "0" }),
            running ? (reconnecting ? "重连中" : armed ? "等待触发" : "运行中") : paused ? "已暂停" : timedOut ? "触发超时" : "未开始",
          ),
          e("span", { style: { flex: "1 1 auto" } }),
          e("button", {
            type: "button",
            className: "d32-btn",
            style: MONITOR_BUTTON,
            disabled: monitor.loading,
            title: "重新读取当前 ELF 的变量表",
            onClick: monitor.refreshSymbols,
          }, monitor.loading ? "解析中…" : "刷新变量"),
        ),
        e(
          "div",
          { className: "d32-monitor-side-row" },
          e("span", { className: "d32-monitor-side-label" }, "采样间隔"),
          e("select", {
            className: "d32-wave-select",
            value: String(intervalValue),
            disabled: active,
            title: active ? "停止采集后可修改采样间隔" : "服务端批量读一次内存的周期",
            onChange: (event) => {
              const next = Number(event.target.value);
              if (groupNode !== undefined) flow.updateConfig(groupNode.id, { intervalMs: next });
              else monitor.setIntervalMs(next);
            },
          }, intervalOptions.map((ms) => e("option", { key: String(ms), value: String(ms) }, String(ms) + " ms"))),
        ),
        e(
          "div",
          { className: "d32-monitor-side-row" },
          active
            ? e("button", {
                type: "button",
                className: "d32-btn",
                style: MONITOR_BUTTON,
                disabled: monitor.readOnly === true,
                title: monitor.readOnly === true ? "另一个会话正在控制探针，当前为只读查看" : "",
                onClick: () => void (running ? monitor.pause() : monitor.resume()),
              }, running ? "暂停" : "继续")
            : e("button", {
                type: "button",
                className: "d32-btn",
                style: MONITOR_BUTTON,
                disabled: busy || monitor.loading || flow.flow.nodes.length === 0 || monitor.readOnly === true,
                title: monitor.readOnly === true ? "另一个会话正在控制探针，当前为只读查看" : "",
                onClick: () => void run(),
              }, busy ? "启动中…" : "运行流程"),
          e("button", {
            type: "button",
            className: "d32-btn",
            style: MONITOR_BUTTON,
            disabled: !active || monitor.readOnly === true,
            onClick: () => void monitor.stop(),
          }, "停止"),
          e("button", {
            type: "button",
            className: "d32-btn",
            style: MONITOR_BUTTON,
            disabled: monitor.samples.length === 0 || monitor.readOnly === true,
            onClick: () => void monitor.clear(),
          }, "清空采样"),
        ),
        monitor.error === "" && notice === ""
          ? null
          : e("div", { className: "d32-monitor-error" }, monitor.error !== "" ? monitor.error : notice),
        monitor.readOnly === true
          ? e("div", { className: "d32-monitor-note", style: { color: "var(--d32-warn)" }, title: "同一个探针只允许一个控制会话；其它会话可查看采样与流程" }, "只读查看 · 另一个会话正在控制探针")
          : null,
        monitor.status !== null && typeof monitor.status.note === "string" && monitor.status.note !== ""
          ? e("div", { className: "d32-monitor-note", title: monitor.status.note }, monitor.status.note)
          : null,
        monitor.status !== null && typeof monitor.status.errorAdvice === "string" && monitor.status.errorAdvice !== ""
          ? e("div", { className: "d32-monitor-note", style: { color: "var(--d32-err)" } }, "建议：" + monitor.status.errorAdvice)
          : null,
        rec === null
          ? null
          : e(
              React.Fragment,
              null,
              e("div", { className: "d32-flow-section-title" }, "记录与回放"),
              e(
                "div",
                { className: "d32-monitor-side-row", style: { gap: "4px" } },
                e("button", {
                  type: "button",
                  className: "d32-btn",
                  style: MONITOR_BUTTON,
                  disabled: (!active && rec.status?.active !== true) || monitor.readOnly === true,
                  title: rec.status?.active === true ? "停止把采样写入本地记录文件" : "把接下来的采样写入本地 JSONL 记录文件",
                  onClick: () => void (rec.status?.active === true ? rec.stop() : rec.start()),
                }, rec.status?.active === true ? "停止记录" : "开始记录"),
                e("button", {
                  type: "button",
                  className: "d32-btn",
                  style: MONITOR_BUTTON,
                  title: "重新读取当前工程的记录文件列表",
                  onClick: () => void rec.refresh(),
                }, "刷新记录"),
              ),
              rec.status?.active === true
                ? e("div", { className: "d32-monitor-note" },
                    "记录中：" + String(rec.status.file || "…") + " · " + String(rec.status.samples) + " 条 · " + String(rec.status.bytes) + " B")
                : null,
              typeof rec.error === "string" && rec.error !== ""
                ? e("div", { className: "d32-monitor-error" }, rec.error)
                : null,
              rec.files.length === 0
                ? e("div", { className: "d32-monitor-note" }, "暂无记录。运行 Monitor 后点「开始记录」。")
                : e(
                    "div",
                    { className: "d32-monitor-list", style: { maxHeight: "120px" }, role: "list", "aria-label": "Monitor 历史记录" },
                    rec.files.slice().reverse().slice(0, 10).map((item) => e(
                      "div",
                      { key: item.name, className: "d32-flow-var" },
                      e("span", { className: "d32-flow-var-main" },
                        e("span", { className: "d32-flow-var-name" }, item.name),
                        e("span", { className: "d32-flow-var-meta" }, String(item.samples) + " 条 · " + String(Math.max(1, Math.round(item.bytes / 1024))) + " KB"),
                      ),
                      e("button", {
                        type: "button",
                        className: "d32-flow-var-add",
                        title: "回放这条记录",
                        "aria-label": "回放记录 " + item.name,
                        onClick: () => void rec.load(item.name),
                      }, "▶"),
                    )),
                  ),
              rec.replay === null
                ? null
                : e(
                    React.Fragment,
                    null,
                    e("div", { className: "d32-monitor-note", title: rec.replay.file },
                      "回放：" + String(rec.replay.file) + " · " + String(rec.replay.cursor) + "/" + String(rec.replay.data.samples.length) + " 条"),
                    e(
                      "div",
                      { className: "d32-monitor-side-row", style: { gap: "4px" } },
                      e("input", {
                        type: "range",
                        min: "1",
                        max: String(Math.max(1, rec.replay.data.samples.length)),
                        value: String(Math.max(1, Math.min(rec.replay.cursor, Math.max(1, rec.replay.data.samples.length)))),
                        onChange: (event) => rec.setCursor(Number(event.target.value)),
                        style: { flex: "1 1 auto" },
                      }),
                    ),
                    e(
                      "div",
                      { className: "d32-monitor-side-row", style: { gap: "4px" } },
                      e("button", {
                        type: "button",
                        className: "d32-btn",
                        style: MONITOR_BUTTON,
                        disabled: rec.replay.data.samples.length === 0,
                        onClick: rec.togglePlay,
                      }, rec.replay.playing === true ? "暂停" : "播放"),
                      e("button", {
                        type: "button",
                        className: "d32-btn",
                        style: MONITOR_BUTTON,
                        onClick: () => rec.setCursor(Math.max(0, rec.replay.cursor - 1)),
                      }, "上一帧"),
                      e("button", {
                        type: "button",
                        className: "d32-btn",
                        style: MONITOR_BUTTON,
                        onClick: () => rec.setCursor(Math.min(rec.replay.data.samples.length, rec.replay.cursor + 1)),
                      }, "下一帧"),
                      e("button", {
                        type: "button",
                        className: "d32-btn",
                        style: MONITOR_BUTTON,
                        onClick: rec.exit,
                      }, "停止回放"),
                    ),
                    e(
                      "div",
                      { className: "d32-monitor-side-row", style: { gap: "4px" } },
                      e("button", {
                        type: "button",
                        className: "d32-btn",
                        style: MONITOR_BUTTON,
                        onClick: rec.exportCsv,
                      }, "导出 CSV"),
                      e("button", {
                        type: "button",
                        className: "d32-btn",
                        style: MONITOR_BUTTON,
                        onClick: rec.exportJson,
                      }, "导出 JSON"),
                    ),
                  ),
            ),
        e("div", { className: "d32-flow-section-title" }, "配置"),
        e(
          "div",
          { className: "d32-flow-palette" },
          FLOW_CONFIG_TYPES.map((type) => {
            const item = FLOW_CATALOG[type];
            return e(
              "button",
              {
                key: type,
                type: "button",
                title: item.hint,
                onClick: () => flow.addNode(type),
              },
              icon(item.icon, { style: { fontSize: "13px" } }),
              e("span", null, item.label),
            );
          }),
        ),
        e("div", { className: "d32-flow-section-title" }, "节点库"),
        e(
          "div",
          { className: "d32-flow-palette" },
          FLOW_PALETTE_ORDER.map((type) => {
            const item = FLOW_CATALOG[type];
            return e(
              "button",
              {
                key: type,
                type: "button",
                title: item.hint,
                onClick: () => flow.addNode(type),
              },
              icon(item.icon, { style: { fontSize: "13px" } }),
              e("span", null, item.label),
            );
          }),
        ),
        e("div", { className: "d32-flow-section-title" }, "示例流程"),
        e(
          "div",
          { className: "d32-monitor-side-row", style: { gap: "4px" } },
          e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, title: "变量读取 → 实时曲线", onClick: () => applyExample("curve") }, "变量 → 曲线"),
          e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, title: "变量与常量比较 → 数值显示", onClick: () => applyExample("threshold") }, "阈值判断"),
          e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, title: "变量乘常量 → 数值显示", onClick: () => applyExample("scale") }, "线性缩放"),
        ),
        e("div", { className: "d32-flow-section-title" }, "变量"),
        image === null
          ? e("div", { className: "d32-monitor-note" }, monitor.loading ? "正在解析 ELF 变量表…" : "先编译出 .elf，再刷新变量。")
          : e(
              React.Fragment,
              null,
              e(
                "div",
                { className: "d32-monitor-side-row", style: { gap: "6px" } },
                e("input", {
                  type: "search",
                  className: "d32-flow-search",
                  placeholder: "筛选变量名 / 类型 / 地址",
                  value: filter,
                  onChange: (event) => setFilter(event.target.value),
                }),
              ),
              e(
                "div",
                { className: "d32-monitor-side-row" },
                e("span", { className: "d32-monitor-side-label" }, String(symbols.length) + " 个变量 · " + String(symbols.filter((symbol) => symbol.selectable === true).length) + " 个可加入流程"),
              ),
              visible.length === 0
                ? e("div", { className: "d32-monitor-note" }, "没有匹配的变量。")
                : e(
                    "div",
                    { className: "d32-monitor-list d32-monitor-var-scroll", role: "group", "aria-label": "变量列表" },
                    visible.map((symbol) => e(
                      "div",
                      {
                        key: symbol.id,
                        className: "d32-flow-var",
                        title: symbol.addressHex + " · " + symbol.typeName + (symbol.declLine === undefined ? "" : " · 声明在第 " + String(symbol.declLine) + " 行"),
                      },
                      e("span", { className: "d32-flow-var-main" },
                        e("span", { className: "d32-flow-var-name" }, symbol.name),
                        e("span", { className: "d32-flow-var-meta" }, symbol.typeName + (symbol.selectable === true
                          ? ""
                          : (symbol.kind === "array" || symbol.kind === "struct" ? " · 已展开为标量成员" : " · 暂不支持采样"))),
                      ),
                      e("button", {
                        type: "button",
                        className: "d32-flow-var-add",
                        disabled: symbol.selectable !== true,
                        title: symbol.selectable === true
                          ? "添加变量读取节点"
                          : (symbol.kind === "array" || symbol.kind === "struct" ? "请选择下面展开的标量成员" : "该变量类型暂不支持采样"),
                        "aria-label": "添加变量读取节点 " + symbol.name,
                        onClick: () => flow.addNode("variable", { symbolId: symbol.id }),
                      }, "+"),
                    )),
                  ),
            ),
        e(
          "div",
          { className: "d32-flow-hint" },
          "变量来自当前 ELF 的全局变量；标量、枚举、指针可直接接入，数组和结构体会展开为标量成员。运行前至少需要一个已绑定变量的变量读取节点。",
        ),
      );
    }

    function monitorDashboardKey(projectDir) {
      return "dsh-stm32:monitor-dashboard:" + String(projectDir || "");
    }

    function readMonitorDashboardOrder(projectDir) {
      try {
        const raw = window.localStorage.getItem(monitorDashboardKey(projectDir));
        const parsed = raw === null ? [] : JSON.parse(raw);
        return Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : [];
      } catch {
        return [];
      }
    }

    function monitorSampleNumber(value) {
      if (value === null || value === undefined) return null;
      if (typeof value.value === "number" && Number.isFinite(value.value)) return value.value;
      const parsed = Number(String(value.text ?? "").trim());
      return Number.isFinite(parsed) ? parsed : null;
    }

    function MonitorTableView(props) {
      const symbols = props.symbols;
      const samples = props.samples;
      const latest = samples.length > 0 ? samples[samples.length - 1] : null;
      const previous = samples.length > 1 ? samples[samples.length - 2] : null;
      if (symbols.length === 0) {
        return e("div", { className: "d32-monitor-table-empty", style: { padding: "24px", color: "var(--d32-text-3)" } },
          "流程中还没有可监视的变量。先在左侧添加变量读取节点。");
      }
      const cell = { padding: "7px 10px", borderBottom: "1px solid var(--d32-border)", textAlign: "left", whiteSpace: "nowrap" };
      const head = { padding: "7px 10px", borderBottom: "1px solid var(--d32-border)", textAlign: "left", color: "var(--d32-text-3)", fontWeight: "600" };
      return e(
        "div",
        { className: "d32-monitor-table-wrap", style: { flex: "1 1 auto", overflow: "auto", padding: "16px" } },
        e(
          "table",
          { className: "d32-monitor-table", style: { width: "100%", borderCollapse: "collapse", fontSize: "12px" } },
          e("thead", null, e("tr", null,
            ["变量", "当前值", "变化", "地址", "类型", "原始字节"].map((text) => e("th", { key: text, style: head }, text)),
          )),
          e("tbody", null, symbols.map((symbol) => {
            const current = latest?.values?.[symbol.id];
            const prior = previous?.values?.[symbol.id];
            const currentNumber = monitorSampleNumber(current);
            const priorNumber = monitorSampleNumber(prior);
            const delta = currentNumber !== null && priorNumber !== null ? currentNumber - priorNumber : null;
            const changeText = delta === null ? "—" : (delta > 0 ? "+" : "") + String(delta);
            return e(
              "tr",
              { key: symbol.id, className: "d32-monitor-table-row" },
              e("td", { style: cell, title: symbol.name }, symbol.name),
              e("td", { style: { ...cell, fontWeight: "600" }, title: current?.raw ?? "" }, current?.ok === true ? current.text : (current?.error ?? "—")),
              e("td", { style: { ...cell, color: delta === 0 || delta === null ? "var(--d32-text-3)" : (delta > 0 ? "var(--d32-ok, #7ddc9b)" : "var(--d32-warn, #e6c07b)") } }, changeText),
              e("td", { style: { ...cell, color: "var(--d32-text-3)" }, title: symbol.addressHex }, symbol.addressHex),
              e("td", { style: cell }, symbol.typeName),
              e("td", { style: { ...cell, color: "var(--d32-text-3)", fontFamily: "monospace" } }, current?.raw ?? "—"),
            );
          })),
        ),
      );
    }

    function MonitorDashboardView(props) {
      const symbols = props.symbols;
      const samples = props.samples;
      const order = Array.isArray(props.order) ? props.order : [];
      const [dragging, setDragging] = useState(null);
      const latest = samples.length > 0 ? samples[samples.length - 1] : null;
      const ordered = (() => {
        const ids = symbols.map((symbol) => symbol.id);
        const ranked = ids.slice().sort((left, right) => {
          const leftIndex = order.indexOf(left);
          const rightIndex = order.indexOf(right);
          return (leftIndex < 0 ? 9999 : leftIndex) - (rightIndex < 0 ? 9999 : rightIndex);
        });
        return ranked.map((id) => symbols.find((symbol) => symbol.id === id)).filter((symbol) => symbol !== undefined);
      })();
      const move = (fromId, toId) => {
        if (fromId === "" || fromId === toId) return;
        const next = ordered.map((symbol) => symbol.id);
        const from = next.indexOf(fromId);
        const to = next.indexOf(toId);
        if (from < 0 || to < 0) return;
        next.splice(to, 0, next.splice(from, 1)[0]);
        props.setOrder(next);
      };
      if (symbols.length === 0) {
        return e("div", { className: "d32-monitor-dashboard-empty", style: { padding: "24px", color: "var(--d32-text-3)" } },
          "流程中还没有可监视的变量。先在左侧添加变量读取节点。");
      }
      return e(
        "div",
        {
          className: "d32-monitor-dashboard",
          style: { flex: "1 1 auto", overflow: "auto", padding: "16px", display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))", gap: "12px", alignContent: "start" },
        },
        ordered.map((symbol) => {
          const current = latest?.values?.[symbol.id];
          const number = monitorSampleNumber(current);
          const numbers = samples.map((sample) => monitorSampleNumber(sample.values?.[symbol.id])).filter((value) => value !== null);
          const low = numbers.length > 0 ? Math.min(...numbers) : 0;
          const high = numbers.length > 0 ? Math.max(...numbers) : 0;
          let percent = 0;
          if (numbers.length > 0 && number !== null) {
            if (high > low) percent = ((number - low) / (high - low)) * 100;
            else percent = Math.max(0, Math.min(100, number));
          }
          percent = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
          const isSwitch = symbol.scalarKind === "bool"
            || (symbol.scalarKind === "u8" && number !== null && (number === 0 || number === 1))
            || (symbol.scalarKind === "i8" && number !== null && (number === 0 || number === 1));
          return e(
            "div",
            {
              key: symbol.id,
              className: "d32-dash-card",
              draggable: true,
              title: "拖拽调整卡片顺序；布局按工程保存",
              onDragStart: (event) => {
                setDragging(symbol.id);
                try {
                  event.dataTransfer.setData("text/plain", symbol.id);
                  event.dataTransfer.effectAllowed = "move";
                } catch {
                  /* 某些浏览器禁止自定义拖拽数据 */
                }
              },
              onDragOver: (event) => { event.preventDefault(); },
              onDrop: (event) => {
                event.preventDefault();
                let fromId = "";
                try { fromId = event.dataTransfer.getData("text/plain"); } catch { fromId = ""; }
                if (fromId === "") fromId = dragging ?? "";
                setDragging(null);
                move(fromId, symbol.id);
              },
              onDragEnd: () => setDragging(null),
              style: { border: "1px solid var(--d32-border)", borderRadius: "3px", padding: "12px", background: "var(--d32-panel)", cursor: "grab", opacity: dragging === symbol.id ? "0.6" : "1" },
            },
            e("div", { style: { display: "flex", alignItems: "center", gap: "6px", marginBottom: "8px", color: "var(--d32-text-3)", fontSize: "11px" } },
              e("span", { style: { fontWeight: "600", color: "var(--d32-text)" } }, symbol.name),
              e("span", { style: { flex: "1 1 auto" } }),
              e("span", null, symbol.addressHex),
            ),
            e("div", { style: { display: "flex", alignItems: "center", gap: "12px", marginBottom: "10px" } },
              isSwitch
                ? e("button", {
                    type: "button",
                    className: "d32-dash-switch",
                    "data-on": number !== null && number !== 0 ? "1" : "0",
                    "aria-label": symbol.name + " 开关",
                    disabled: true,
                    title: "只读开关显示",
                    style: {
                      width: "42px", height: "22px", borderRadius: "11px", border: "1px solid var(--d32-border)",
                      background: number !== null && number !== 0 ? "var(--d32-accent, #3b82f6)" : "var(--d32-panel-2, #2a2a2a)",
                      padding: "2px", cursor: "default", display: "flex", justifyContent: number !== null && number !== 0 ? "flex-end" : "flex-start",
                    },
                  }, e("span", { className: "d32-dash-switch-knob", style: { width: "16px", height: "16px", borderRadius: "50%", background: "#fff", display: "block" } }))
                : e("span", { className: "d32-dash-value", style: { fontSize: "20px", fontWeight: "700" } }, current?.ok === true ? current.text : (current?.error ?? "—")),
              isSwitch
                ? e("span", { style: { fontSize: "12px", color: "var(--d32-text-2)" } }, current?.ok === true ? current.text : "—")
                : null,
            ),
            e("div", { className: "d32-dash-progress", style: { height: "6px", background: "var(--d32-panel-2, #2a2a2a)", borderRadius: "3px", overflow: "hidden", marginBottom: "6px" } },
              e("div", { className: "d32-dash-progress-bar", style: { width: percent + "%", height: "100%", background: "var(--d32-accent, #3b82f6)" } }),
            ),
            e("div", { style: { display: "flex", justifyContent: "space-between", fontSize: "10px", color: "var(--d32-text-3)" } },
              e("span", null, symbol.typeName),
              e("span", null, numbers.length > 0 ? low + " … " + high : "—"),
            ),
          );
        }),
      );
    }

    function FlowMiniMap(props) {
      const nodes = props.nodes;
      const view = props.view;
      const viewport = props.viewport;
      const mapWidth = 180;
      const mapHeight = 115;
      const vx = -view.x / view.scale;
      const vy = -view.y / view.scale;
      const vw = viewport.width / view.scale;
      const vh = viewport.height / view.scale;
      const centerView = (event) => {
        const rect = event.currentTarget.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const worldX = ((event.clientX - rect.left) / rect.width) * FLOW_WORLD.width;
        const worldY = ((event.clientY - rect.top) / rect.height) * FLOW_WORLD.height;
        props.onCenter(worldX, worldY);
      };
      return e(
        "div",
        {
          className: "d32-flow-minimap",
          style: {
            position: "absolute", right: "10px", top: "10px", width: mapWidth + "px", height: mapHeight + "px",
            border: "1px solid var(--d32-line)", background: "rgba(0, 0, 0, 0.45)", zIndex: 3, opacity: "0.92",
          },
        },
        e(
          "svg",
          {
            width: mapWidth,
            height: mapHeight,
            viewBox: "0 0 " + FLOW_WORLD.width + " " + FLOW_WORLD.height,
            style: { cursor: "pointer", display: "block" },
            onClick: centerView,
            onPointerDown: centerView,
          },
          nodes.map((node) => e("rect", {
            key: "mm-" + node.id,
            x: node.x,
            y: node.y,
            width: flowNodeWidth(node),
            height: flowNodeHeight(node) ?? 64,
            fill: node.type === "variable" ? "#4f8cff" : (FLOW_CATALOG[node.type]?.config === true ? "#9a7b4f" : "#7a7f8a"),
            opacity: "0.75",
            rx: "4",
          })),
          e("rect", {
            x: vx,
            y: vy,
            width: vw,
            height: vh,
            fill: "none",
            stroke: "#f5c542",
            strokeWidth: "2",
            vectorEffect: "non-scaling-stroke",
          }),
        ),
      );
    }

    function MonitorPage(props) {
      const monitor = props.monitor;
      const flow = props.flow;
      const image = monitor.image ?? null;
      const recording = props.recording ?? null;
      const replay = recording !== null ? recording.replay : null;
      const [viewMode, setViewMode] = useState("flow");
      const dashboardProjectDir = typeof monitor.projectDir === "string" ? monitor.projectDir : "";
      const [dashOrder, setDashOrderState] = useState(() => readMonitorDashboardOrder(dashboardProjectDir));
      useEffect(() => {
        setDashOrderState(readMonitorDashboardOrder(dashboardProjectDir));
      }, [dashboardProjectDir]);
      const setDashOrder = (next) => {
        setDashOrderState(next);
        try {
          window.localStorage.setItem(monitorDashboardKey(dashboardProjectDir), JSON.stringify(next));
        } catch {
          /* localStorage 不可用时只保留本次会话布局 */
        }
      };
      const replayImage = React.useMemo(() => {
        if (replay === null) return null;
        const header = replay.data.header ?? {};
        return {
          provider: header.provider ?? "elf-dwarf",
          elfPath: header.elfPath ?? "",
          elfMtimeMs: header.elfMtimeMs ?? 0,
          elfSize: header.elfSize ?? 0,
          pointerSize: header.pointerSize ?? 4,
          endian: header.endian ?? "little",
          symbols: Array.isArray(header.symbols) ? header.symbols : [],
        };
      }, [replay?.data]);
      const replaySamples = React.useMemo(
        () => (replay === null ? null : replay.data.samples.slice(0, Math.max(0, replay.cursor))),
        [replay?.data, replay?.cursor],
      );
      const displaySamples = replay !== null && replaySamples !== null ? replaySamples : monitor.samples;
      const result = React.useMemo(
        () => evaluateFlow(
          flow.flow,
          displaySamples.slice(-FLOW_HISTORY_LIMIT),
          replay !== null && replayImage !== null ? replayImage : image,
        ),
        [flow.flow, displaySamples, image, replay, replayImage],
      );
      const [pending, setPending] = useState(null);
      const pendingRef = React.useRef(null);
      const worldRef = React.useRef(null);
      const canvasRef = React.useRef(null);
      const fileInputRef = React.useRef(null);
      const [notice, setNotice] = useState("");
      const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
      const [panning, setPanning] = useState(false);
      const [snapGrid, setSnapGrid] = useState(true);
      const [multiSelected, setMultiSelected] = useState([]);
      const [marquee, setMarquee] = useState(null);
      const [canvasSize, setCanvasSize] = useState({ width: 900, height: 520 });
      const flowClipboardRef = React.useRef(null);
      const pendingActive = pending !== null;
      const connectRef = React.useRef(flow.connect);
      connectRef.current = flow.connect;
      const toWorld = (clientX, clientY) => {
        const node = worldRef.current;
        if (node === null || node === undefined) return { x: 0, y: 0 };
        const rect = node.getBoundingClientRect();
        const scale = rect.width > 0 ? rect.width / FLOW_WORLD.width : 1;
        return { x: (clientX - rect.left) / scale, y: (clientY - rect.top) / scale };
      };
      useEffect(() => {
        const node = canvasRef.current;
        if (node === null || node === undefined) return undefined;
        const update = () => {
          const rect = node.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            setCanvasSize({ width: rect.width, height: rect.height });
          }
        };
        update();
        if (typeof ResizeObserver !== "function") {
          window.addEventListener("resize", update);
          return () => window.removeEventListener("resize", update);
        }
        const observer = new ResizeObserver(update);
        observer.observe(node);
        return () => observer.disconnect();
      }, [viewMode]);
      function flowSelectedNodeIds() {
        if (multiSelected.length > 0) return multiSelected.slice();
        if (flow.selected !== null && flow.selected.kind === "node") return [flow.selected.id];
        return [];
      }
      function copySelectedNodes() {
        const ids = flowSelectedNodeIds();
        if (ids.length === 0) {
          setNotice("先选中节点再复制");
          return;
        }
        const chosen = new Set(ids);
        const nodes = flow.flow.nodes.filter((node) => chosen.has(node.id)).map((node) => JSON.parse(JSON.stringify(node)));
        const edges = flow.flow.edges.filter((edge) => chosen.has(edge.from.nodeId) && chosen.has(edge.to.nodeId))
          .map((edge) => JSON.parse(JSON.stringify(edge)));
        flowClipboardRef.current = { nodes: nodes, edges: edges };
        setNotice("已复制 " + String(nodes.length) + " 个节点");
      }
      function pasteCopiedNodes() {
        const clipboard = flowClipboardRef.current;
        if (clipboard === null || clipboard.nodes.length === 0) {
          setNotice("剪贴板里还没有节点");
          return;
        }
        const takenNodes = new Set(flow.flow.nodes.map((node) => node.id));
        const takenEdges = new Set(flow.flow.edges.map((edge) => edge.id));
        const idMap = new Map();
        const pastedNodes = clipboard.nodes.map((node) => {
          const nextId = flowUniqueId("node", takenNodes);
          takenNodes.add(nextId);
          idMap.set(node.id, nextId);
          return Object.assign({}, node, { id: nextId, x: node.x + 32, y: node.y + 32 });
        });
        const pastedEdges = clipboard.edges.map((edge) => {
          const nextId = flowUniqueId("edge", takenEdges);
          takenEdges.add(nextId);
          return Object.assign({}, edge, {
            id: nextId,
            from: { nodeId: idMap.get(edge.from.nodeId), port: edge.from.port },
            to: { nodeId: idMap.get(edge.to.nodeId), port: edge.to.port },
          });
        });
        flow.load({ nodes: flow.flow.nodes.concat(pastedNodes), edges: flow.flow.edges.concat(pastedEdges) });
        setMultiSelected(pastedNodes.map((node) => node.id));
        setNotice("已粘贴 " + String(pastedNodes.length) + " 个节点");
      }
      function zoomViewBy(factor) {
        const cx = canvasSize.width / 2;
        const cy = canvasSize.height / 2;
        setView((previous) => {
          const nextScale = Math.min(FLOW_ZOOM_MAX, Math.max(FLOW_ZOOM_MIN, previous.scale * factor));
          const worldX = (cx - previous.x) / previous.scale;
          const worldY = (cy - previous.y) / previous.scale;
          return {
            x: cx - worldX * nextScale,
            y: cy - worldY * nextScale,
            scale: Math.round(nextScale * 1000) / 1000,
          };
        });
      }
      function resetView() {
        setView({ x: 0, y: 0, scale: 1 });
      }
      function fitFlowView(nodesArg) {
        const nodes = Array.isArray(nodesArg) ? nodesArg : flow.flow.nodes;
        if (nodes.length === 0) {
          resetView();
          return;
        }
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const node of nodes) {
          minX = Math.min(minX, node.x);
          minY = Math.min(minY, node.y);
          maxX = Math.max(maxX, node.x + flowNodeWidth(node));
          maxY = Math.max(maxY, node.y + 110);
        }
        const padding = 48;
        const width = Math.max(1, maxX - minX);
        const height = Math.max(1, maxY - minY);
        const scale = Math.min(FLOW_ZOOM_MAX, Math.max(FLOW_ZOOM_MIN, Math.min(
          (canvasSize.width - padding * 2) / width,
          (canvasSize.height - padding * 2) / height,
        )));
        setView({
          x: (canvasSize.width - width * scale) / 2 - minX * scale,
          y: (canvasSize.height - height * scale) / 2 - minY * scale,
          scale: Math.round(scale * 1000) / 1000,
        });
      }
      function autoLayoutFlow() {
        const nodes = flow.flow.nodes;
        if (nodes.length === 0) return;
        const levels = new Map();
        for (const node of nodes) levels.set(node.id, 0);
        const nodeIds = new Set(nodes.map((node) => node.id));
        for (let round = 0; round < nodes.length; round += 1) {
          let changed = false;
          for (const edge of flow.flow.edges) {
            if (!nodeIds.has(edge.from.nodeId) || !nodeIds.has(edge.to.nodeId)) continue;
            const next = Math.min(nodes.length - 1, (levels.get(edge.from.nodeId) ?? 0) + 1);
            if (next > (levels.get(edge.to.nodeId) ?? 0)) {
              levels.set(edge.to.nodeId, next);
              changed = true;
            }
          }
          if (!changed) break;
        }
        const grouped = new Map();
        for (const node of nodes) {
          const level = levels.get(node.id) ?? 0;
          if (!grouped.has(level)) grouped.set(level, []);
          grouped.get(level).push(node);
        }
        const nextNodes = nodes.map((node) => {
          const level = levels.get(node.id) ?? 0;
          const list = grouped.get(level) ?? [];
          const row = list.findIndex((item) => item.id === node.id);
          return Object.assign({}, node, {
            x: 48 + level * 276,
            y: 48 + row * 128,
          });
        });
        flow.load({ nodes: nextNodes, edges: flow.flow.edges });
        setMultiSelected([]);
        fitFlowView(nextNodes);
        setNotice("已自动整理流程布局");
      }
      const clearPending = () => {
        pendingRef.current = null;
        setPending(null);
      };
      useEffect(() => {
        const node = canvasRef.current;
        if (node === null || node === undefined) return undefined;
        const onWheel = (event) => {
          const target = event.target;
          if (target !== null && target !== undefined && target.closest !== undefined
            && (target.closest(".d32-flow-node") !== null
              || target.closest(".d32-flow-edge-hit") !== null
              || target.closest("button, input, select, textarea") !== null)) return;
          event.preventDefault();
          if (event.deltaY === 0) return;
          const rect = node.getBoundingClientRect();
          const cursorX = event.clientX - rect.left;
          const cursorY = event.clientY - rect.top;
          const factor = Math.exp(-event.deltaY * 0.0012);
          setView((previous) => {
            const nextScale = Math.min(FLOW_ZOOM_MAX, Math.max(FLOW_ZOOM_MIN, previous.scale * factor));
            const worldX = (cursorX - previous.x) / previous.scale;
            const worldY = (cursorY - previous.y) / previous.scale;
            return {
              x: cursorX - worldX * nextScale,
              y: cursorY - worldY * nextScale,
              scale: Math.round(nextScale * 1000) / 1000,
            };
          });
        };
        node.addEventListener("wheel", onWheel, { passive: false });
        return () => node.removeEventListener("wheel", onWheel);
      }, []);
      useEffect(() => {
        if (!pendingActive) return undefined;
        const onMove = (event) => {
          const current = pendingRef.current;
          if (current === null) return;
          const cursor = toWorld(event.clientX, event.clientY);
          const moved = current.moved || Math.hypot(event.clientX - current.startClientX, event.clientY - current.startClientY) > 5;
          pendingRef.current = Object.assign({}, current, { cursor: cursor, moved: moved });
          setPending(pendingRef.current);
        };
        const onUp = (event) => {
          const current = pendingRef.current;
          if (current === null) return;
          const target = document.elementFromPoint(event.clientX, event.clientY);
          const input = target !== null && target.closest !== undefined ? target.closest("[data-flow-input='1']") : null;
          if (input !== null && input !== undefined) {
            const toNodeId = String(input.getAttribute("data-node-id") ?? "");
            const toPortId = String(input.getAttribute("data-port-id") ?? "");
            const problem = connectRef.current(current.from.nodeId, current.from.port, toNodeId, toPortId);
            if (problem !== "") setNotice(problem);
            clearPending();
            return;
          }
          if (current.moved) clearPending();
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        return () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
        };
      }, [pendingActive]);
      useEffect(() => {
        const onKey = (event) => {
          const active = document.activeElement;
          const tag = active !== null && active !== undefined ? String(active.tagName ?? "").toUpperCase() : "";
          if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
          const key = String(event.key).toLowerCase();
          if ((event.ctrlKey || event.metaKey) && !event.altKey) {
            if (key === "z" && event.shiftKey !== true) {
              event.preventDefault();
              if (flow.undo()) setNotice("已撤销");
              return;
            }
            if (key === "y" || (key === "z" && event.shiftKey === true)) {
              event.preventDefault();
              if (flow.redo()) setNotice("已重做");
              return;
            }
            if (key === "s") {
              event.preventDefault();
        flow.save().then((result) => {
          setNotice(result.ok ? "流程已保存到工程文件" : "保存失败：" + result.error);
        });
              return;
            }
            if (key === "c") {
              event.preventDefault();
              copySelectedNodes();
              return;
            }
            if (key === "v") {
              event.preventDefault();
              pasteCopiedNodes();
              return;
            }
          }
          if (event.key === "Escape") {
            if (pendingRef.current !== null) clearPending();
            else flow.setSelected(null);
            return;
          }
          if (event.key === "Delete" || event.key === "Backspace") {
            event.preventDefault();
            if (multiSelected.length > 0) {
              for (const id of multiSelected) flow.removeNode(id);
              setMultiSelected([]);
              return;
            }
            if (flow.selected !== null) {
              if (flow.selected.kind === "node") flow.removeNode(flow.selected.id);
              else flow.removeEdge(flow.selected.id);
              flow.setSelected(null);
            }
          }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
      }, [flow.selected, flow.flow, flow.removeNode, flow.removeEdge, flow.setSelected, flow.undo, flow.redo, flow.save, multiSelected]);
      const startDrag = (event, node) => {
        if (event.button !== 0) return;
        const target = event.target;
        if (target !== null && target !== undefined && target.closest !== undefined && target.closest("button")) return;
        event.preventDefault();
        event.stopPropagation();
        flow.setSelected({ kind: "node", id: node.id });
        const world = worldRef.current;
        const worldRect = world === null || world === undefined ? null : world.getBoundingClientRect();
        const dragScale = worldRect !== null && worldRect.width > 0 ? worldRect.width / FLOW_WORLD.width : 1;
        const origin = { x: event.clientX, y: event.clientY, nodeX: node.x, nodeY: node.y };
        let latest = null;
        let moved = false;
        const onMove = (moveEvent) => {
          latest = {
            x: Math.max(0, origin.nodeX + (moveEvent.clientX - origin.x) / dragScale),
            y: Math.max(0, origin.nodeY + (moveEvent.clientY - origin.y) / dragScale),
          };
          moved = true;
          flow.updateNode(node.id, latest);
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          if (moved && latest !== null) {
            const finalX = snapGrid === true ? Math.round(latest.x / FLOW_SNAP_GRID) * FLOW_SNAP_GRID : Math.round(latest.x);
            const finalY = snapGrid === true ? Math.round(latest.y / FLOW_SNAP_GRID) * FLOW_SNAP_GRID : Math.round(latest.y);
            flow.updateNode(node.id, { x: Math.max(0, finalX), y: Math.max(0, finalY) });
          }
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
      };
      const startResize = (event, node, direction) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        flow.setSelected({ kind: "node", id: node.id });
        const card = event.currentTarget !== null && event.currentTarget.closest !== undefined
          ? event.currentTarget.closest(".d32-flow-node")
          : null;
        const cardRect = card !== null && card !== undefined ? card.getBoundingClientRect() : null;
        const scale = view.scale > 0 ? view.scale : 1;
        const origin = {
          x: event.clientX,
          y: event.clientY,
          width: flowNodeWidth(node),
          height: flowNodeHeight(node) ?? (cardRect !== null ? Math.max(60, Math.round(cardRect.height / scale)) : 80),
        };
        const apply = (moveEvent) => {
          const dx = (moveEvent.clientX - origin.x) / scale;
          const dy = (moveEvent.clientY - origin.y) / scale;
          const patch = {};
          if (direction.indexOf("e") >= 0) patch.width = Math.min(640, Math.max(120, Math.round(origin.width + dx)));
          if (direction.indexOf("s") >= 0) patch.height = Math.min(640, Math.max(60, Math.round(origin.height + dy)));
          flow.updateNode(node.id, patch);
        };
        const onUp = () => {
          window.removeEventListener("pointermove", apply);
          window.removeEventListener("pointerup", onUp);
        };
        window.addEventListener("pointermove", apply);
        window.addEventListener("pointerup", onUp);
      };
      const beginPan = (event) => {
        if (event.button !== 0 && event.button !== 1) return;
        const target = event.target;
        const overNodeOrEdge = target !== null && target !== undefined && target.closest !== undefined
          && (target.closest(".d32-flow-node") !== null || target.closest(".d32-flow-edge-hit") !== null);
        if (target !== null && target !== undefined && target.closest !== undefined
          && (target.closest(".d32-flow-toolbar") !== null || target.closest(".d32-flow-minimap") !== null
            || target.closest("button, input, select, textarea") !== null)) return;
        if (event.button === 0 && overNodeOrEdge) return;
        event.preventDefault();
        if (event.button === 0) {
          flow.setSelected(null);
          setMultiSelected([]);
          if (pendingRef.current !== null) clearPending();
        }
        if (event.button === 0 && event.shiftKey === true) {
          const canvasNode = canvasRef.current;
          if (canvasNode === null || canvasNode === undefined) return;
          const canvasRect = canvasNode.getBoundingClientRect();
          const origin = { x: event.clientX - canvasRect.left, y: event.clientY - canvasRect.top };
          setMarquee({ x0: origin.x, y0: origin.y, x1: origin.x, y1: origin.y });
          const onMove = (moveEvent) => {
            setMarquee({
              x0: origin.x,
              y0: origin.y,
              x1: moveEvent.clientX - canvasRect.left,
              y1: moveEvent.clientY - canvasRect.top,
            });
          };
          const onUp = (upEvent) => {
            window.removeEventListener("pointermove", onMove);
            window.removeEventListener("pointerup", onUp);
            window.removeEventListener("pointercancel", onUp);
            const localRect = {
              left: Math.min(origin.x, upEvent.clientX - canvasRect.left),
              right: Math.max(origin.x, upEvent.clientX - canvasRect.left),
              top: Math.min(origin.y, upEvent.clientY - canvasRect.top),
              bottom: Math.max(origin.y, upEvent.clientY - canvasRect.top),
            };
            const clientRect = {
              left: canvasRect.left + localRect.left,
              right: canvasRect.left + localRect.right,
              top: canvasRect.top + localRect.top,
              bottom: canvasRect.top + localRect.bottom,
            };
            const picked = [];
            canvasNode.querySelectorAll("[data-flow-node]").forEach((element) => {
              const rect = element.getBoundingClientRect();
              if (rect.left < clientRect.right && rect.right > clientRect.left && rect.top < clientRect.bottom && rect.bottom > clientRect.top) {
                const id = element.getAttribute("data-flow-node");
                if (typeof id === "string" && id !== "") picked.push(id);
              }
            });
            setMultiSelected(picked);
            setMarquee(null);
            if (picked.length > 0) setNotice("已框选 " + String(picked.length) + " 个节点");
          };
          window.addEventListener("pointermove", onMove);
          window.addEventListener("pointerup", onUp);
          window.addEventListener("pointercancel", onUp);
          return;
        }
        const origin = { x: event.clientX, y: event.clientY, viewX: view.x, viewY: view.y };
        setPanning(true);
        const onMove = (moveEvent) => {
          setView((previous) => ({
            ...previous,
            x: origin.viewX + moveEvent.clientX - origin.x,
            y: origin.viewY + moveEvent.clientY - origin.y,
          }));
        };
        const onUp = () => {
          setPanning(false);
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
        };
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      };
      const startWire = (event, node, port) => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        const position = flowPortPosition(node, "output", port.id);
        if (position === null) return;
        const value = {
          from: { nodeId: node.id, port: port.id },
          cursor: position,
          startClientX: event.clientX,
          startClientY: event.clientY,
          moved: false,
        };
        pendingRef.current = value;
        setPending(value);
        setNotice("");
      };
      const inputClick = (node, port) => {
        const current = pendingRef.current;
        if (current === null) return;
        const problem = flow.connect(current.from.nodeId, current.from.port, node.id, port.id);
        if (problem !== "") setNotice(problem);
        clearPending();
      };
      const connectedInputs = new Set(flow.flow.edges.map((edge) => edge.to.nodeId + ":" + edge.to.port));
      const connectedOutputs = new Set(flow.flow.edges.map((edge) => edge.from.nodeId + ":" + edge.from.port));
      const displayImage = replay !== null && replayImage !== null ? replayImage : image;
      const symbolById = new Map((displayImage?.symbols ?? []).map((symbol) => [symbol.id, symbol]));
      const sourceSymbols = (displayImage?.symbols ?? []).filter((symbol) => flowBuildVariables(flow.flow).indexOf(symbol.id) >= 0);
      const nodeById = new Map(flow.flow.nodes.map((node) => [node.id, node]));
      const exportFlow = () => {
        const text = JSON.stringify({ version: FLOW_VERSION, nodes: flow.flow.nodes, edges: flow.flow.edges }, null, 2);
        const blob = new Blob([text], { type: "application/json;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url;
        link.download = "dsh-stm32-flow-" + new Date().toISOString().replace(/[:.]/gu, "-") + ".json";
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        setNotice("流程已导出");
      };
      const importFlow = (event) => {
        const file = event.target.files !== null && event.target.files !== undefined ? event.target.files[0] : undefined;
        event.target.value = "";
        if (file === undefined) return;
        const reader = new FileReader();
        reader.onload = () => {
          try {
            const parsed = JSON.parse(String(reader.result ?? ""));
            const next = flowSanitize(parsed);
            if (!Array.isArray(parsed?.nodes) || next.nodes.length === 0) {
              setNotice("导入失败：文件里没有有效节点");
              return;
            }
            if (flow.flow.nodes.length > 0 && !window.confirm("导入流程会覆盖当前流程，未保存修改将丢失。继续？")) return;
            flow.load(next);
            setNotice("已导入流程：" + String(next.nodes.length) + " 个节点");
          } catch (error) {
            setNotice("导入失败：不是有效的 JSON 流程文件");
          }
        };
        reader.readAsText(file, "utf-8");
      };
      const deleteSelected = () => {
        if (flow.selected === null) {
          setNotice("先在画布中选中节点或连线");
          return;
        }
        if (flow.selected.kind === "node") flow.removeNode(flow.selected.id);
        else flow.removeEdge(flow.selected.id);
        flow.setSelected(null);
      };
      const clearCanvas = () => {
        if (flow.flow.nodes.length === 0) return;
        if (!window.confirm("清空当前流程？节点和连线将被删除，未保存修改会丢失。")) return;
        flow.clear();
        setNotice("");
      };
      const state = monitor.status !== null && typeof monitor.status.state === "string" ? monitor.status.state : "idle";
      const triggerStatus = replay === null && monitor.status !== null && monitor.status.trigger !== null && monitor.status.trigger !== undefined
        ? monitor.status.trigger
        : null;
      const chartSamples = displaySamples.slice(-FLOW_HISTORY_LIMIT);
      const triggerIndex = triggerStatus !== null && triggerStatus.triggeredAt > 0
        ? chartSamples.findIndex((sample) => Number(sample.t) >= 0)
        : -1;
      const stateText = replay !== null
        ? "回放"
        : state === "running"
        ? (monitor.status !== null && monitor.status.reconnecting === true
          ? "重连中"
          : (monitor.status !== null && monitor.status.armed === true ? "等待触发" : "运行中"))
        : state === "paused" ? "已暂停" : (triggerStatus !== null && triggerStatus.timedOut === true ? "触发超时" : "未开始");
      const elfName = image !== null && typeof image.elfPath === "string" ? image.elfPath.split(/[\\/]/u).pop() : "";
      const edgesSvg = [];
      for (const edge of flow.flow.edges) {
        const fromNode = nodeById.get(edge.from.nodeId);
        const toNode = nodeById.get(edge.to.nodeId);
        if (fromNode === undefined || toNode === undefined) continue;
        const fromPos = flowPortPosition(fromNode, "output", edge.from.port);
        const toPos = flowPortPosition(toNode, "input", edge.to.port);
        if (fromPos === null || toPos === null) continue;
        const bend = Math.max(36, Math.abs(toPos.x - fromPos.x) * 0.45);
        const d = "M" + fromPos.x.toFixed(1) + " " + fromPos.y.toFixed(1) + " C" + (fromPos.x + bend).toFixed(1) + " " + fromPos.y.toFixed(1) + " " + (toPos.x - bend).toFixed(1) + " " + toPos.y.toFixed(1) + " " + toPos.x.toFixed(1) + " " + toPos.y.toFixed(1);
        const selected = flow.selected !== null && flow.selected.kind === "edge" && flow.selected.id === edge.id;
        edgesSvg.push(
          e("path", { key: "edge-hit-" + edge.id, className: "d32-flow-edge-hit", d: d, onPointerDown: (event) => { event.stopPropagation(); flow.setSelected({ kind: "edge", id: edge.id }); } }),
          e("path", { key: "edge-" + edge.id, className: "d32-flow-edge", d: d, "data-selected": selected ? "1" : "0" }),
        );
      }
      let pendingSvg = null;
      if (pending !== null) {
        const fromPos = (() => {
          const fromNode = nodeById.get(pending.from.nodeId);
          return fromNode === undefined ? null : flowPortPosition(fromNode, "output", pending.from.port);
        })();
        if (fromPos !== null) {
          const bend = Math.max(30, Math.abs(pending.cursor.x - fromPos.x) * 0.45);
          const d = "M" + fromPos.x.toFixed(1) + " " + fromPos.y.toFixed(1) + " C" + (fromPos.x + bend).toFixed(1) + " " + fromPos.y.toFixed(1) + " " + (pending.cursor.x - bend).toFixed(1) + " " + pending.cursor.y.toFixed(1) + " " + pending.cursor.x.toFixed(1) + " " + pending.cursor.y.toFixed(1);
          pendingSvg = e("path", { className: "d32-flow-edge-pending", d: d });
        }
      }
      return e(
        "div",
        { className: "d32-monitor" },
        e(
          "div",
          { className: "d32-monitor-head" },
          e("span", { className: "d32-monitor-head-title" }, "Monitor 流程"),
          e("span", { className: "d32-monitor-status" },
            e("span", { className: "d32-monitor-dot", "data-on": state === "running" || replay !== null ? "1" : "0", "data-paused": state === "paused" ? "1" : "0" }),
            stateText,
          ),
          e("span", { className: "d32-monitor-head-meta", title: image !== null ? String(image.elfPath) : "" },
            elfName === "" ? "" : elfName + " · ",
            monitor.status !== null && monitor.status.active === true ? "周期 " + String(monitor.status.intervalMs) + " ms · " + String(monitor.status.lastReadMs) + " ms/次" : "流程式实时监视",
          ),
          e("button", {
            type: "button",
            className: "d32-btn",
            style: Object.assign({}, MONITOR_BUTTON, viewMode === "flow" ? { borderColor: "var(--d32-accent)", color: "var(--d32-text)" } : {}),
            title: "流程画布视图",
            onClick: () => setViewMode("flow"),
          }, "流程"),
          e("button", {
            type: "button",
            className: "d32-btn",
            style: Object.assign({}, MONITOR_BUTTON, viewMode === "table" ? { borderColor: "var(--d32-accent)", color: "var(--d32-text)" } : {}),
            title: "监视表：变量值、变化、地址与类型",
            onClick: () => setViewMode("table"),
          }, "监视表"),
          e("button", {
            type: "button",
            className: "d32-btn",
            style: Object.assign({}, MONITOR_BUTTON, viewMode === "dashboard" ? { borderColor: "var(--d32-accent)", color: "var(--d32-text)" } : {}),
            title: "仪表盘：数值卡片、开关与进度条，可拖拽排序",
            onClick: () => setViewMode("dashboard"),
          }, "仪表盘"),
          e("button", {
            type: "button",
            className: "d32-btn",
            style: MONITOR_BUTTON,
            disabled: flow.canUndo !== true,
            title: "撤销（Ctrl+Z）",
            onClick: () => { if (flow.undo()) setNotice("已撤销"); },
          }, "撤销"),
          e("button", {
            type: "button",
            className: "d32-btn",
            style: MONITOR_BUTTON,
            disabled: flow.canRedo !== true,
            title: "重做（Ctrl+Y / Ctrl+Shift+Z）",
            onClick: () => { if (flow.redo()) setNotice("已重做"); },
          }, "重做"),
          e("button", {
            type: "button",
            className: "d32-btn",
            style: Object.assign({}, MONITOR_BUTTON, flow.dirty === true ? { borderColor: "var(--d32-warn)", color: "var(--d32-text)" } : {}),
            disabled: flow.dirty !== true,
            title: "保存流程并清除未保存标记（Ctrl+S）",
          onClick: () => {
            flow.save().then((result) => {
              setNotice(result.ok ? "流程已保存到工程文件" : "保存失败：" + result.error);
            });
          },
          }, flow.dirty === true ? "保存 *" : "已保存"),
          e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, title: "删除画布中选中的节点或连线", onClick: deleteSelected }, "删除"),
          e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, title: "清空当前流程", onClick: clearCanvas }, "清空"),
          e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, title: "把流程保存为 JSON 文件", onClick: exportFlow }, "导出"),
          e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, title: "从 JSON 文件导入流程", onClick: () => { if (fileInputRef.current !== null) fileInputRef.current.click(); } }, "导入"),
          e("input", { type: "file", accept: ".json,application/json", style: { display: "none" }, ref: fileInputRef, onChange: importFlow }),
          e("button", {
            type: "button",
            className: "d32-btn",
            style: MONITOR_BUTTON,
            disabled: monitor.samples.length === 0 || sourceSymbols.length === 0,
            title: "导出变量采样 CSV",
            onClick: () => exportMonitorCsv(monitor.samples, sourceSymbols),
          }, "CSV"),
        ),
        viewMode === "table"
          ? e(MonitorTableView, { symbols: sourceSymbols, samples: displaySamples })
          : viewMode === "dashboard"
          ? e(MonitorDashboardView, { symbols: sourceSymbols, samples: displaySamples, order: dashOrder, setOrder: setDashOrder })
          : e(
          "div",
          { className: "d32-flow-body" },
          e(
            "div",
            {
              className: "d32-flow-canvas",
              ref: canvasRef,
              "data-panning": panning ? "1" : "0",
              "data-flow-zoom": String(Math.round(view.scale * 100)),
              style: {
                backgroundPosition: view.x + "px " + view.y + "px",
                backgroundSize: (18 * view.scale) + "px " + (18 * view.scale) + "px",
              },
              onPointerDown: beginPan,
            },
            e(
              "div",
              {
                className: "d32-flow-toolbar",
                style: { position: "absolute", left: "10px", top: "10px", zIndex: 3, display: "flex", flexWrap: "wrap", gap: "4px", maxWidth: "calc(100% - 20px)" },
              },
              e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, title: "缩小画布", onClick: () => zoomViewBy(1 / 1.2) }, "缩小"),
              e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, title: "放大画布", onClick: () => zoomViewBy(1.2) }, "放大"),
              e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, title: "适应全部节点", onClick: fitFlowView }, "适应"),
              e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, title: "重置到 100% 并回到原点", onClick: resetView }, "100%"),
              e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, title: "自动整理流程布局", onClick: autoLayoutFlow }, "整理"),
              e("button", {
                type: "button",
                className: "d32-btn",
                style: Object.assign({}, MONITOR_BUTTON, snapGrid === true ? { borderColor: "var(--d32-accent)", color: "var(--d32-text)" } : {}),
            title: "松开鼠标后吸附到 16px 网格",
                onClick: () => setSnapGrid((value) => !value),
              }, snapGrid ? "网格 ✓" : "网格"),
              e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, title: "复制选中节点（Ctrl+C）", onClick: copySelectedNodes }, "复制"),
              e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, title: "粘贴节点（Ctrl+V）", onClick: pasteCopiedNodes }, "粘贴"),
            ),
            marquee === null
              ? null
              : e("div", {
                  className: "d32-flow-marquee",
                  style: {
                    position: "absolute",
                    left: Math.min(marquee.x0, marquee.x1) + "px",
                    top: Math.min(marquee.y0, marquee.y1) + "px",
                    width: Math.abs(marquee.x1 - marquee.x0) + "px",
                    height: Math.abs(marquee.y1 - marquee.y0) + "px",
                    border: "1px dashed var(--d32-accent)",
                    background: "rgba(79, 140, 255, 0.12)",
                    pointerEvents: "none",
                    zIndex: "2",
                  },
                }),
            flow.flow.nodes.length === 0
              ? null
              : e(FlowMiniMap, {
                  nodes: flow.flow.nodes,
                  view: view,
                  viewport: canvasSize,
                  onCenter: (worldX, worldY) => setView((previous) => ({
                    ...previous,
                    x: canvasSize.width / 2 - worldX * previous.scale,
                    y: canvasSize.height / 2 - worldY * previous.scale,
                  })),
                }),
            e(
              "div",
              { className: "d32-flow-world", ref: worldRef, style: { width: FLOW_WORLD.width + "px", height: FLOW_WORLD.height + "px", transform: "translate(" + view.x + "px, " + view.y + "px) scale(" + view.scale + ")", transformOrigin: "0 0" } },
              e(
                "svg",
                { width: FLOW_WORLD.width, height: FLOW_WORLD.height, viewBox: "0 0 " + FLOW_WORLD.width + " " + FLOW_WORLD.height, style: { position: "absolute", left: 0, top: 0, overflow: "visible", pointerEvents: "none" } },
                edgesSvg,
                pendingSvg,
              ),
              flow.flow.nodes.map((node) => e(FlowNodeCard, {
                key: node.id,
                node: node,
                selected: (flow.selected !== null && flow.selected.kind === "node" && flow.selected.id === node.id)
                  || multiSelected.indexOf(node.id) >= 0,
                state: result.values[node.id] ?? null,
                history: result.histories[node.id] ?? [],
                logs: result.logs?.[node.id] ?? [],
                trigger: triggerStatus,
                triggerIndex: triggerIndex,
                symbolById: symbolById,
                image: displayImage,
                connectedInputs: connectedInputs,
                connectedOutputs: connectedOutputs,
                onSelect: (picked) => {
                  setMultiSelected([]);
                  flow.setSelected({ kind: "node", id: picked.id });
                },
                onDragStart: startDrag,
                onResizeStart: startResize,
                onPortStart: startWire,
                onInputClick: inputClick,
                onDelete: (picked) => {
                  flow.removeNode(picked.id);
                  flow.setSelected(null);
                },
              })),
              flow.flow.nodes.length === 0
                ? e(
                    "div",
                    { className: "d32-flow-empty" },
                    e("div", null, "流程为空"),
                    e("div", null, "从左侧添加变量或其他节点。"),
                    e("div", null, "点击输出端口，再点击输入端口连接。"),
                  )
                : null,
              notice === ""
                ? null
                : e("div", { className: "d32-flow-notice" }, notice),
              pending !== null
                ? e("div", { className: "d32-flow-pending-hint" }, "松开或点击输入端口完成连线；Esc 取消")
                : null,
            ),
          ),
          flow.selected === null
            ? null
            : e(
                "div",
                { className: "d32-flow-inspector-column" },
                e(FlowInspector, { flow: flow, monitor: monitor }),
              ),
        ),
        e(
          "div",
          { className: "d32-flow-status" },
          "节点 " + String(flow.flow.nodes.length) + " · 连线 " + String(flow.flow.edges.length),
          "缩放 " + String(Math.round(view.scale * 100)) + "%",
          monitor.status !== null && monitor.status.active === true
            ? [
                "缓冲 " + String(monitor.status.sampleCount ?? monitor.samples.length) + " 条",
                "累计 " + String(monitor.status.totalSamples ?? 0) + " 条",
                "实际间隔 " + String(monitor.status.actualIntervalMs ?? 0) + " ms",
                "读取 " + String(monitor.status.avgReadMs ?? 0) + "/" + String(monitor.status.maxReadMs ?? 0) + " ms · 间隔 "
                  + String(monitor.status.minIntervalMs ?? 0) + "–" + String(monitor.status.maxIntervalMs ?? 0)
                  + " ms · 抖动 " + String(monitor.status.jitterMs ?? 0) + " ms",
                "丢弃 " + String(monitor.status.dropped ?? 0) + " 条",
                "后端 " + String(monitor.status.backend ?? ""),
              ].map((text, index) => e("span", { key: "flow-foot-" + String(index) }, text))
            : [e("span", { key: "flow-foot-idle" }, "未运行")],
          e("span", { style: { flex: "1 1 auto" } }),
          flow.dirty === true
            ? e("span", { key: "flow-foot-dirty", style: { color: "var(--d32-warn)" }, title: "流程有未保存修改，Ctrl+S 保存" }, "未保存修改")
            : null,
          flow.flowError !== ""
            ? e("span", { key: "flow-foot-error", style: { color: "var(--d32-err)" }, title: flow.flowError }, "工程流程异常")
            : null,
          e("span", { key: "flow-foot-note" },
            (monitor.status !== null && monitor.status.mode === "snapshot" ? "快照读取 · 读取时短暂暂停目标" : "非侵入读取 · 不暂停目标")
            + (monitor.status !== null && typeof monitor.status.targetName === "string" && monitor.status.targetName !== ""
              ? " · 目标 " + monitor.status.targetName
              : "")
            + " · 空白拖拽平移 · 滚轮缩放 · Delete 删除选中"),
        ),
      );
    }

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
