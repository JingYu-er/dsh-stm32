// 为什么要有这个套件：lib/client.js 是手写浏览器模块，不经 tsc，也没有浏览器测试环境。
// 它一旦写错（少一个 require、hooks 用错、槽位注册名写错），表现是"标签不出现"，
// 而且在插件日志里往往无声无息。这里用最小 React/存档器桩把模块跑起来，
// 钉住两件事：两个槽位都注册了；调试台组件能完成一次渲染。
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { tags as lezerTags } from "@lezer/highlight";

/** 最小 React 桩：只实现 client/client.js 用到的 API。 */
const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children }),
  Fragment: "Fragment",
  useState: (initial) => [typeof initial === "function" ? initial() : initial, () => undefined],
  useEffect: () => undefined,
  useCallback: (fn) => fn,
  useMemo: (fn) => fn(),
  useRef: (initial) => ({ current: initial ?? null }),
  createContext: () => ({ Provider: "Provider", Consumer: "Consumer" }),
};

function stubLocalStorage() {
  const map = new Map();
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
  };
}

test("工作台是三栏：左文件树、中代码区、右会话栏（S229 → S249）", async () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(source.includes("function ActivityBar("), "活动条要有独立组件，点它切换左栏页面");
  assert.ok(source.includes("function FileTree("), "左栏文件树要有独立组件");
  assert.ok(source.includes("function CodeView("), "中栏代码区要有独立组件");
  assert.ok(source.includes("function useFiles("), "文件清单与当前文件的读取要收在一处");
  assert.ok(source.includes('callApi("GET", "files?projectDir="'), "左栏的文件树要读 /files（带工程目录）");
  assert.ok(source.includes('"file?file=" + encodeURIComponent(path)'), "中栏代码区要读 /file");
  assert.ok(source.includes('"工程文件"'), "左栏标题");
  assert.ok(source.includes('"状态"'), "状态页要能由活动条切进来");
  assert.ok(source.includes('className: "d32-workbench"'), "工作台外壳");
  assert.ok(source.includes('"会话"'), "右栏标题");
  assert.ok(source.includes("flexDirection: \"row\""), "三栏是横向排布");
  // S230：照 VSCode 补的几件——可拖宽、顶部占位页签、底部面板、状态条。
  assert.ok(source.includes("function WbResizer("), "栏宽要能鼠标拖拽");
  assert.ok(source.includes("function useWbLayout("), "栏宽要记住，不能每次重开都回默认");
  assert.ok(source.includes('"demo1"') && source.includes('"demo2"'), "顶部先留两个占位页签");
  assert.ok(source.includes("function BottomDock("), "串口/RTT/监视收进底部面板");
  assert.ok(source.includes("function StatusStrip("), "状态改成底部一条，不再占页面顶部");
  assert.ok(source.includes("function EditorTabs("), "打开的代码要像编辑器一样有页签");
  // S249：编辑内核换成 CodeMirror 6（MIT），我们只接线。
  assert.ok(source.includes("function Cm6Editor("), "代码区用 CodeMirror 6 内核");
  assert.ok(source.includes("window.__DSH_STM32_CM6__"), "内核产物挂在 window 上，只加载一次");
  assert.ok(source.includes('apiUrl("static?path=cm6/cm6.min.js")'), "内核走插件自己的静态路由");
  assert.ok(source.includes("api.highlightActiveLineGutter()"), "行号与当前行由内核画");
  assert.ok(source.includes("api.cpp()"), "C/C++ 语法由内核的 lang-cpp 提供");
  assert.ok(source.includes("text: files.text === null ? null : files.draft,"), "交给内核的是整段文本，不是 /file 的 lines 结构（S249.1）");
});

test("S488：页面统一称画布，流程保存带 revision，空闲时后台修改自动载入", () => {
  const core = readFileSync(new URL("../client/src/01-core.js", import.meta.url), "utf8");
  const flow = readFileSync(new URL("../client/src/02-flow.js", import.meta.url), "utf8");
  const dashboard = readFileSync(new URL("../client/src/03-canvas-dashboard.js", import.meta.url), "utf8");
  assert.ok(core.includes('{ key: "canvas", label: "画布"') && core.includes('if (saved === "monitor") return "canvas";'), "画布是规范活动标识，旧 Monitor 活动值只用于迁移");
  assert.ok(!core.includes("activity === \"monitor\""), "活动判断不再使用旧名称");
  assert.ok(flow.includes('const CANVAS_INTERVAL_KEY = "dsh-stm32:canvas-interval"') && flow.includes("CANVAS_INTERVAL_LEGACY_KEY"), "间隔使用新键并读取旧键迁移");
  assert.ok(flow.includes('callApi("POST", "canvas/flow"') && flow.includes('callApi("GET", "canvas/flow?projectDir="'), "浏览器只调用新的画布接口名");
  assert.ok(flow.includes("expectedRevision: revisionRef.current") && flow.includes("if (force === true) body.force = true"), "手工保存携带乐观锁，覆盖需显式 force");
  assert.ok(flow.includes("result.status === 409") && flow.includes("conflictRef.current = message"), "服务端 revision 冲突进入冲突横幅而不直接覆盖");
  assert.ok(flow.includes("const timer = setInterval(async () => {") && flow.includes("}, 1200);") && flow.includes('pushHistory("remote-canvas")'), "空闲时轮询 revision 并把 Agent 修改载入本地撤销历史");
  assert.ok(flow.includes('if (dirtyRef.current === true || savingRef.current === true || conflictRef.current !== "") return;'), "本地有未保存编辑时不让远程修改覆盖");
  assert.ok(!flow.includes("function createMonitorSyncChannel") && flow.includes("function createCanvasSyncChannel"), "页面级广播和同步函数用 canvas 名称");
  assert.ok(dashboard.includes('"dsh-stm32:canvas-dashboard:"') && dashboard.includes('"dsh-stm32:monitor-dashboard:"'), "仪表盘存储新键优先、旧键只读兼容");
  assert.ok(!core.includes("d32-monitor") && !flow.includes("d32-monitor") && !dashboard.includes("d32-monitor"), "DOM 类名与样式选择器同时使用 canvas，避免只有样式改名导致页面裸样式");
  assert.ok(!flow.includes("03-monitor-dashboard") && !dashboard.includes("function MonitorPage"), "页面文件与组件名不再残留旧页名");
});

test("页签能同时开多个文件，关掉激活的那个才换正文（S232）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(source.includes("const [open, setOpen] = useState([]);"), "打开的文件要记成一个数组");
  assert.ok(source.includes("pickFile: pickFile"), "点已有页签只切正文，不重新取");
  assert.ok(source.includes("opened.map((path) =>"), "页签按打开顺序全部渲染");
  assert.ok(source.includes("event.stopPropagation();"), "点关闭不能顺带切到那个页签");
  assert.ok(source.includes("open: files.open,"), "编辑器页签要拿到全部打开的文件");
  assert.ok(source.includes("rest[index] ?? rest[index - 1] ?? \"\""), "关掉激活页签后优先接右邻居");
});

test("切工程以后文件树跟着换：列表与正文都带 projectDir（S237）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(source.includes('"files?projectDir=" + encodeURIComponent(projectDir)'), "文件列表带工程目录");
  assert.ok(source.includes('"&projectDir=" + encodeURIComponent(projectDir)'), "正文也带工程目录");
  assert.ok(source.includes("}, [projectDir]);"), "取正文的依赖里有 projectDir，切工程要重取");
});

test("调试台按 VSCode 的习惯给了快捷键，设置页能显示与调整（S238 → S249）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(source.includes("const WB_SHORTCUTS = ["), "快捷键清单是一份数据，设置页与实现共用");
  assert.ok(source.includes('{ keys: "Ctrl+S"'), "Ctrl+S 保存");
  assert.ok(source.includes('{ keys: "Ctrl+W"'), "Ctrl+W 关页签");
  assert.ok(source.includes('{ keys: "Ctrl+Tab"'), "Ctrl+Tab 切页签");
  assert.ok(source.includes('Tab / Shift+Tab'), "Tab 与 Shift+Tab 反缩进");
  assert.ok(source.includes('{ key: "Mod-s", preventDefault: true'), "Ctrl+S 真接了处理");
  assert.ok(source.includes('{ key: "Mod-w", preventDefault: true'), "Ctrl+W 真接了处理");
  assert.ok(source.includes('{ key: "Mod-Tab", preventDefault: true'), "Ctrl+Tab 真接了处理");
  assert.ok(source.includes('runProps("onCloseTab")'), "关页签走回调，不自己算");
  assert.ok(source.includes("api.indentWithTab"), "Tab 缩进交给内核，不再手写插空格");
  assert.ok(source.includes("const WB_KEYS_KEY ="), "Tab 宽度单独存一份");
  assert.ok(source.includes("dsh-stm32: settings section"), "设置节仍然注册");
  assert.ok(source.includes('label: () => "DSH Firmware 设置"'), "设置页使用 DSH Firmware 品牌名");
  assert.ok(source.includes('"重置调试台布局"'), "布局存坏了要能一键复位");
  assert.ok(source.includes('gridTemplateColumns: "190px minmax(0, 1fr)"'), "快捷键表两列（S250 去掉来源列），键位与说明不能竖排（S238）");
  assert.ok(source.includes('{ keys: "Ctrl+Alt+G", action: "跳到指定行" }'), "列出来的键位必须是内核真正绑了的（S250）");
  assert.ok(source.indexOf('"本插件实现"') < 0, "来源列已删除（S250）");
  assert.ok(source.includes("api.indentUnit.of("), "Tab 缩进宽度要真的接进内核（S250）");
  assert.ok(source.includes("api.EditorState.tabSize.of(tabSize)"), "制表宽度随设置（S250）");
  assert.ok(
    source.includes("const tabSize = props.tabSize === 4 ? 4 : 2;"),
    "缩进宽度先归一再进 facet，传空串会抛 Invalid indent unit（S251）",
  );
  assert.ok(source.includes("tabSize: readWbKeys().tabSize,"), "设置页的宽度要真的传到编辑区（S251）");
  assert.ok(source.includes("const warmKernel = useCallback(() => {"), "进调试台就预热内核（S251）");
  assert.ok(source.includes("window.setTimeout(() => attempt(left - 1), 1200);"), "内核没起来自动重试一次（S251）");
  assert.ok(source.includes('"内核 未就绪 · 点击重试"'), "状态条能看见内核状态并手动重试（S251）");
});

test("三块区域的宽度区间只有一份，拖到窄处不会在下次挂载被夹回去（S269）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(
    source.includes("const WB_LIMITS = { sidebar: [200, 560], dock: [160, 480], right: [200, 720] };"),
    "宽度区间集中在一份 WB_LIMITS",
  );
  assert.ok(source.includes("clampNumber(parsed.sidebar, WB_LIMITS.sidebar[0], WB_LIMITS.sidebar[1]"), "读取侧栏用同一份下限");
  assert.ok(source.includes("clampNumber(parsed.right, WB_LIMITS.right[0], WB_LIMITS.right[1]"), "读取右栏用同一份下限");
  assert.ok(source.includes('wb.startDrag("sidebar", "x", WB_LIMITS.sidebar[0], WB_LIMITS.sidebar[1])'), "拖拽侧栏用同一份区间");
  assert.ok(source.includes('wb.startDrag("right", "x", WB_LIMITS.right[0], WB_LIMITS.right[1])'), "拖拽右栏用同一份区间");
  assert.ok(source.includes('minWidth: "max-content"'), "文件树按内容宽度排，长文件名不被省略号截断");
  assert.ok(source.includes('className: "d32-sidebar-body"'), "侧栏正文有自己的滚动容器");
  assert.ok(source.includes('overflowX: "auto"'), "窄了出现横向滚动条");
});
test("内核起不来时在页面上说明原因，而不是整块视图消失（S236 → S249）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const cmStart = source.indexOf("function Cm6Editor(props)");
  const cmEnd = source.indexOf("function CodeView(props)");
  assert.ok(cmStart > 0 && cmEnd > cmStart, "Cm6Editor 与 CodeView 都在");
  const body = source.slice(cmStart, cmEnd);
  assert.ok(body.indexOf("const hostRef = React.useRef(null);") > 0, "编辑器挂载点要留 ref");
  assert.ok(
    body.indexOf("const [failure, setFailure] = React.useState(\"\");") < body.indexOf("return e("),
    "状态与 ref 都在返回之前创建，切空态不会改钩子数量",
  );
  assert.ok(body.includes("catch((error) => {"), "内核加载失败要兜住");
  assert.ok(body.includes('"编辑器内核没起来：" + failure'), "失败要在页面上写清楚，不能静默");
  assert.ok(source.includes("loadCm6()"), "加载器只在一处，重复调用复用同一个 Promise");
  assert.ok(source.includes("if (cm6Pending !== null) return cm6Pending;"), "并发调用不会重复插 script");
});

test("代码区能编辑：草稿、脏标记、Ctrl+S 保存（S233 → S249）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(source.includes("const [drafts, setDrafts] = useState({});"), "草稿按文件存");
  assert.ok(source.includes("dirty: editing && draft !== savedText"), "没保存过才算脏");
  assert.ok(source.includes('callApi("POST", "file?projectDir="'), "保存走 POST /file（带工程目录）");
  assert.ok(source.includes("file: current,") && source.includes("text: draft,"), "保存要带文件名与草稿");
  assert.ok(source.includes("baseSha: shas[current] ?? \"\""), "带上打开时读到的指纹，磁盘变过就拒绝覆盖（S279）");
  assert.ok(source.includes("dirtyFiles: Object.keys(drafts)"), "每个文件各自记脏");
  assert.ok(source.includes("delete next[path];"), "关页签要把那份草稿一起丢掉");
  assert.ok(source.includes("if (props.text !== null) {"), "打开文件就能直接编辑，不需要先点「编辑」");
  assert.ok(source.includes("api.EditorView.updateListener.of((update) => {"), "输入从内核的文档变动里读回来");
  assert.ok(source.includes("if (update.docChanged === true && next !== lastSentRef.current)"), "只有真改了才写回草稿");
  assert.ok(source.includes("propsRef.current.onChange(next, docPathRef.current);"), "写回的是当前文件的那份草稿");
  assert.ok(source.includes('if (propsRef.current.readOnly !== true) runProps("onSave")'), "Ctrl+S 直接保存（只读文件除外）");
  assert.ok(source.includes("props.dirty.indexOf(path) >= 0 ? \" ●\" : \"\""), "未保存的页签要打点");
  assert.ok(source.includes("files.dirtyFiles.indexOf(files.current) >= 0"), "面包屑也要显示未保存");
});

test("快捷键读的是此刻的 props，焦点不在编辑器也能保存（S274）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(source.indexOf("const handler = Object.assign({}, propsRef.current)") < 0, "不再用建视图那一刻的快照，否则 onSave 记得的是空草稿");
  assert.ok(source.includes("const runProps = (name) => {"), "快捷键统一经过 runProps 取最新回调");
  assert.ok(source.includes("const fn = propsRef.current[name];"), "取的是 ref 里的当前值");
  assert.ok(source.includes('runProps("onSave")') && source.includes('runProps("onNextTab")'), "保存与切页签都走 runProps");
  assert.ok(source.includes('{ key: "Ctrl-PageDown"') && source.includes('{ key: "Ctrl-PageUp"'), "VS Code 的 Ctrl+PageUp/PageDown 也接上");
  assert.ok(source.includes("const onPrevTab = () => {") || source.includes("onPrevTab: () => {"), "反向切页签要有实现");
  assert.ok(source.includes("window.addEventListener(\"keydown\", onKey)"), "焦点在文件树时 Ctrl+S 也能保存");
  assert.ok(source.includes("if (event.defaultPrevented === true) return;"), "编辑器已经处理过就不再重复保存");
  assert.ok(source.includes("没有需要保存的改动"), "没有改动也要给回话，不能看起来没反应");
  assert.ok(source.includes("先在左栏打开一个文件"), "没打开文件时说清楚该做什么");
  assert.ok(source.includes("wantFocusRef"), "切页签重建视图后把焦点还给编辑器");
  assert.ok(source.includes("if (view.hasFocus === true) wantFocusRef.current = true;"), "重建前记下有没有焦点");
  assert.ok(source.includes("savedTextRef.current"), "保存后按同一 tick 的磁盘正文判断是否还脏");
});

test("同一段文字不会粘两遍：写宿主有去重记号，隐藏也用离屏（S275）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(source.includes("const composerWrites = new WeakMap();"), "每个宿主输入框记一份「我上次写进去的文字」");
  assert.ok(source.includes("if (composerWrites.get(seat) === value) return;"), "同一份文字不重复写，视图被挂两次也只粘一次");
  assert.ok(source.includes("composerWrites.set(seat, value);"), "写之前先落记号，异步落地时也不会重复粘");
  assert.ok(source.includes("seat.style.position = \"fixed\";"), "隐藏宿主用离屏定位，隐藏元素没有选区，paste 会变成追加");
  assert.ok(source.indexOf("seat.style.display = \"none\";") < 0, "不再用 display:none 藏输入框");
  assert.ok(source.includes("if (readComposerText(seat) === value) return;\n          const again = window.getSelection();"), "paste 异步落地，下一帧先复核再决定要不要补一次");
});

test("client.js：注册设置面板与调试台两个槽位，调试台可渲染", async () => {
  const registered = [];
  let loaded = null;
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  globalThis.window = {
    __ModuleLoader__: {
      load: (definition) => {
        loaded = definition;
      },
    },
    localStorage: stubLocalStorage(),
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  globalThis.document = { baseURI: "http://127.0.0.1/" };
  try {
    await import("../lib/client.js");
    assert.ok(loaded !== null, "client.js 必须调用 __ModuleLoader__.load");
    assert.equal(loaded.id, "dsh-firmware");
    const exports = loaded.factory((name) => {
      if (name === "react") return React;
      if (name === "react/jsx-runtime") return { jsx: React.createElement, jsxs: React.createElement };
      return {};
    });
    // 宿主客户端服务也要声明（S229）：三栏界面要读会话与消息，uiSession/uiConversation/sessions 缺一不可。
    assert.deepEqual(exports.inject, ["slots", "uiSession", "uiConversation", "sessions"]);
    const ctx = {
      effect: (callback) => callback(),
      slots: {
        inject: (name, callback) => {
          assert.ok(name === "settings.section" || name === "conversation.view", name);
          return callback();
        },
        register: (definition, component) => {
          registered.push({ definition, component });
          return () => undefined;
        },
      },
    };
    exports.apply(ctx);
    assert.equal(registered.length, 2);
    const settings = registered.find((item) => item.definition.name === "settings.section");
    const debug = registered.find((item) => item.definition.name === "conversation.view");
    assert.ok(settings !== undefined, "设置面板槽位不能丢");
    assert.equal(settings.definition.id, "stm32");
    assert.equal(settings.definition.label(), "DSH Firmware 设置");
    assert.ok(debug !== undefined, "调试台槽位必须注册");
    assert.equal(debug.definition.id, "stm32-debug");
    assert.equal(debug.definition.label(), "调试台");
    assert.equal(typeof debug.component, "function");
    assert.equal(typeof debug.definition.inject, "function", "必须从宿主拿 sessionId，否则不能按会话过滤事件");
    assert.deepEqual(debug.definition.inject("session-abc"), { sessionId: "session-abc" });

    // 渲染一次：桩 React 只造元素不执行组件，这里递归展开函数组件，
    // 能暴露"少字段/引用未定义"这类错误，也能验证关键文案确实进了树。
    const renderText = (node) => {
      if (node === null || node === undefined || node === false || node === true) return "";
      if (typeof node === "string" || typeof node === "number") return String(node);
      if (Array.isArray(node)) return node.map(renderText).join(" ");
      // 真 React 会把 children 塞进 props.children；桩把它留在 node.children，
      // 展开组件时补回去，否则面板正文（DebugPanel 的 props.children）会被吞掉。
      const props = Object.assign({}, node.props, { children: node.children });
      // class 组件（错误边界）不能直接当函数调：先实例化再取 render() 的结果。
      if (typeof node.type === "function" && typeof node.type.prototype?.render === "function") {
        return renderText(new node.type(props).render());
      }
      if (typeof node.type === "function") return renderText(node.type(props));
      return renderText(node.children);
    };
    const text = renderText(debug.component({}));
    assert.ok(text.includes("调试台"), text.slice(0, 200));
    // S230：整页改成 VSCode 式工作台——顶部标题条 + 底部状态条，中间三栏。
    assert.ok(
      text.includes("从左侧打开文件") || text.includes("正在读取工程文件"),
      "中栏空态给下一步：" + text.slice(0, 400),
    );
    assert.equal(text.includes("串口"), false, "底栏默认收起，串口 / RTT / 监视不占主区（S232）：" + text.slice(0, 400));
    assert.ok(text.includes("通道"), "活动条要给底栏留入口（S232）：" + text.slice(0, 400));
    assert.ok(text.includes("工程文件"), "左栏默认是工程文件：" + text.slice(0, 400));
    assert.ok(text.includes("没有打开的文件"), "中栏空态要说明下一步：" + text.slice(0, 400));
    const navSource = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
    assert.equal(navSource.includes("navItem("), false, "左侧导航已撤（单页不需要它）");
    assert.ok(navSource.includes("display: flex; flex-direction: column; flex: 1 1 auto;"), "整页是纵向单列，内容铺满（S239 起不再用 grid 模板）");
    for (const gone of ["overview", "events", "pinout", "clocks", "interrupts", "changes", "faults", "config", "artifacts"]) {
      assert.equal(navSource.includes('navItem("' + gone), false, "旧页签 " + gone + " 不该再出现在导航里");
    }
    // 底栏默认收起，三个通道的标题只在展开后出现——从源码钉住它仍然在。
    assert.ok(navSource.includes("const CHANNEL_DEFS"), "底部面板的三通道定义要留着（S232）");
    // S311 起活动条多了「监视」这一项，所以这里盯的是两块面板本体没被渲染，而不是那两个字。
    assert.ok(
      !text.includes("RTT") && !text.includes("还没有监视的变量"),
      "活动条切到文件页时不该渲染 RTT 控件 / 监视面板：" + text.slice(0, 600),
    );
    assert.equal(navSource.includes("筛选工具名或摘要"), false, "事件筛选条随时间线一起撤了");
    assert.ok(text.includes("连接"), "统计条要有连接状态：" + text.slice(0, 600));
    // 通道/时间线/断点面板只在切到对应页签时渲染，文案改从源码钉住。
    const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
    for (const marker of ["命中历史", "自动采样", "发送", "暂无数值型监视采样", "在途调用"]) {
      assert.ok(source.includes(marker), "源码里要有 " + marker);
    }
    assert.ok(source.includes("useProbeSummary"), "概览页要用工具链探测摘要");
    assert.ok(source.includes("capabilitiesText"), "概览页要显示编译/烧录/调试/生成四项能力");
    assert.ok(source.includes('"工具链"'), "概览页要有工具链一行");
    assert.ok(source.includes("复制 payload"), "事件详情要能复制 payload");
    assert.ok(source.includes("parseHitLocation"), "停点要能解析出源码位置");
    assert.ok(source.includes("parseCompileError") && source.includes("CompileErrors"), "编译错误要能点击跳源码");
    assert.ok(source.includes("SerialCard") && source.includes("刷新端口"), "串口卡片要能开会话、列端口");
    assert.ok(source.includes("onShowFailures"), "失败提示要能跳到实时通道的失败筛选");
    assert.ok(source.includes("清理旧证据") && source.includes("evidence/prune"), "证据目录要能显示占用并清理旧证据");
    assert.ok(source.includes("useIocSync"), "引脚页要显示 .ioc 与生成代码是否同步");
    assert.ok(source.includes("WatchAdmin") && source.includes("监视登记表"), "实时通道要能编辑监视登记表");
    assert.ok(source.includes("BuildCard") && source.includes("构建与烧录"), "面板要能直接构建与烧录");
    assert.ok(source.includes("pinMapRows") && source.includes("PinMap"), "引脚页要有按端口排布的图");
    assert.ok(source.includes("ioc-diff/restore") && source.includes("恢复中…"), "变更页要能把某个键写回基线");
    assert.ok(source.includes("interrupts/priority") && source.includes("保存中…"), "中断页要能改优先级");
    assert.ok(source.includes("已回填当前参数"), "串口卡片要能把当前参数填回输入框");
    assert.ok(source.includes("staleLib") && source.includes("有新构建"), "状态条要能看出 lib 比进程新");
    assert.ok(source.includes("最近发送") && source.includes("resend"), "串口发送要有历史与重发");
    assert.ok(source.includes("校验和"), "产物页要显示 elf 校验和");
    assert.ok(source.includes("clockFlowRows") && source.includes("ClockFlow"), "时钟页要有流向图");
    assert.ok(source.includes("fault-chip-"), "故障页要能按分类筛选");
    assert.ok(source.includes("fault-group-"), "故障页要能按规则合并显示");
    assert.ok(source.includes("按规则合并"), "故障页要显示分组标题");
    assert.ok(source.includes("toolDurations"), "时间线要能算每次调用的耗时");
    assert.ok(source.includes("TOOL_SLOW_MS"), "慢调用要有阈值常量");
    assert.ok(source.includes("evidence-group-"), "证据列表要按会话分组");
    assert.ok(source.includes("最近 gdb 输出"), "会话卡要显示最近的 gdb 原始输出");
    assert.ok(source.includes("ioc-keys?"), "引脚页要能查该脚在 .ioc 里的键");
    assert.ok(source.includes("exportChannelLines"), "通道要能导出当前窗口的文本");
    assert.ok(source.includes("ioc-diff/restore-all"), "变更页要能一次恢复全部差异");
    assert.ok(source.includes("pinMatches"), "引脚页要能按引脚/信号筛选");
    assert.ok(source.includes('"最近事件"'), "概览要能看到最近事件时间");
    assert.ok(source.includes("筛选中断名"), "中断页要能按名字筛选");
    assert.ok(source.includes("关闭会话"), "会话卡要能关闭会话");
    assert.ok(source.includes("kindCounts"), "时间线要能按工具名快速筛选");
    assert.ok(source.includes("copyGroup"), "故障组要能复制规则与提示");
    assert.ok(source.includes("exportPinsCsv"), "引脚表要能导出 CSV");
    assert.ok(source.includes("runningNow"), "概览要显示在途调用");
    assert.ok(source.includes("onShowChannels"), "在途行要能跳到实时通道");
    assert.ok(source.includes("按优先级"), "中断页要能切换排序");
    assert.ok(source.includes("function pinBoxSides("), "方框视图按封装脚位排布（S77）");
    assert.ok(source.includes("只看分类") && source.includes("只看规则"), "分类与规则同时生效时要能一键退回单条件");
    assert.ok(source.includes("function PinBox("), "方框视图组件要在（S77）");
    // S110：改成芯片封装画法——本体 + 四边小长条引脚，不是一圈方块格子。
    assert.ok(source.includes('e("rect", Object.assign({}, common'), "引脚要画成小长条（S110）");
    assert.ok(source.includes("const pitch = 13;"), "引脚按等距排布（S110）");
    assert.ok(source.includes('e("circle", {'), "1 脚要有圆点标记（S110）");
    // S112：方框里要写芯片型号，而不是只写封装名。
    assert.ok(source.includes("function chipIdentity("), "要有型号取值助手（S112）");
    assert.ok(source.includes("chip: chipIdentity(pinout)"), "方框要拿到芯片型号（S112）");
    assert.ok(source.includes("批量应用"), "中断页要能批量改优先级");
    assert.ok(source.includes("summaryMarkdown"), "操作记录要能整理成 Markdown");
    assert.ok(source.includes("CompileWarnings"), "编译警告要能在详情里列出");
    assert.ok(source.includes("function ClockFlow("), "时钟图模式必须真有组件实现（S76）");
    assert.ok(source.includes("d32-page"), "面板根节点要挂样式类（S85）");
    assert.ok(source.includes("ensureDebugStyleTag"), "样式表只注入一次（S85）");
    assert.ok(source.includes("--d32-accent") && source.includes("--d32-accent: #0078d4;"), "强调色落到 --d32-accent（S89 → S256 取 VS Code Dark Modern）");
    assert.ok(source.includes("D32_WARN"), "警告色不再写死 #e8b339（S88）");
    assert.ok(source.includes("D32_LABEL_MONO") && source.includes("D32_UI_FONT"), "小标与界面字体走系统栈，不再等宽大写（S231）");
    assert.ok(source.includes("--d32-bg: #1f1f1f;") && source.includes("--d32-r: 2px;"), "配色与圆角照 VS Code Dark Modern，颜色全走 --d32-* 令牌（S231 → S256 → S260 → S262）");
    assert.ok(source.includes('"data-on":'), "页签要标出选中态（S89；S262 统一用 data-on 属性）");
    // S221：选中项改成墨色下划线 + 加粗，不再用强调色（一页一个强调色，页签不抢）。
    assert.ok(source.includes('border-bottom-color: var(--d32-accent)'), "选中页签用强调色下划线（S262 统一成一层；编辑器页签用上沿）");
    assert.ok(!source.includes("boxShadow: \"var(--dsw-shadow-lv1)\""), "面板不再套卡片阴影（S89）");
    assert.equal(source.includes("d32-events"), false, "事件时间线从这一页撤掉（S228）");
    assert.ok(source.includes("exportFaultsCsv"), "失败事件要能导出 CSV");
    assert.ok(source.includes("overLimit"), "时钟页要标出超限频率");
    assert.ok(source.includes("exportWatchCsv"), "监视采样明细要能导出 CSV");
    assert.ok(source.includes("collectBuildShas"), "产物页要能比较两次构建的 elf");
    assert.ok(source.includes("warnParts"), "概览要把在途与失败合成一行告警");
    assert.ok(source.includes("failToast") && source.includes("新失败"), "新失败要在面板顶部主动提示");
    assert.ok(source.includes("readDebugEventSeq") && source.includes("writeDebugEventSeq"), "事件要能深链到地址栏");
    assert.ok(source.includes("ProbeCard") && source.includes("probe-info"), "探针信息卡要读 /probe-info");
    assert.ok(source.includes("DEBUG_PROJECT_KEY"), "工程选择要按会话记住");
    assert.ok(source.includes("function useProjects("), "面板要读工程索引");
    // S222：回放横幅整条去掉——「哪份文件、几条」不是调试要看的。
    assert.equal(source.includes("已回到最近一份回放"), false, "不再显示回放横幅");
    assert.equal(source.includes("已载入最近一份历史记录（"), false, "不再把完整证据路径拼进横幅");
    assert.ok(source.includes("fallbackProjectDir"), "没有会话时要退到工作区里的第一个工程");
    assert.ok(source.includes("当前没有在途的工具调用"), "在途区文案在源码里（默认概览不渲染通道面板）");
    // S222：原理图（流程图）属于硬件台，调试台不再画它，也不再请 /schematic。
    assert.equal(source.includes('tabButton("schematic"'), false, "调试台没有流程图页签");
    assert.equal(source.includes("function SchematicPanel("), false, "不再内联原理图面板");
    assert.equal(source.includes("function layoutSchematic("), false, "不再带框图布局代码");
    assert.equal(source.includes("schematic?projectDir="), false, "不再请求 /schematic");
    assert.equal(source.includes('schematic: "流程图"'), false, "页签表里没有流程图");
    assert.ok(source.includes("function setApiSessionId(") && source.includes("function withSessionParam("), "请求要带会话 id（S91）");
    assert.ok(source.includes("setApiSessionId(sessionId)"), "面板挂载时写入当前会话 id（S91）");
  } finally {
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
  }
});

test("流程图页随页签一起撤掉：调试台不碰原理图（S135 → S222）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.equal(source.includes("\"一键评审\""), false, "调试台不再有一键评审按钮");
  assert.equal(source.includes("schematic/review?projectDir="), false, "调试台不再请求 /schematic/review");
  // 服务端能力还在（工具 stm32_sch_review 与路由保留），只是没有面板入口。
  const api = readFileSync(new URL("../src/engine/web-api.ts", import.meta.url), "utf8");
  assert.equal(api.includes("\"/schematic/review\""), true, "服务端路由保留");
});

test("面板源码里用到的 D32_* 常量都必须定义过（S170.1）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const used = [...new Set(source.match(/\bD32_[A-Z0-9_]+\b/g) || [])];
  const missing = used.filter((name) => !new RegExp("const " + name + "\\b").test(source));
  assert.deepEqual(missing, [], "引用了没定义的常量：" + missing.join("、") + "（缺一个整个面板都会渲染失败）");
});

test("原理图页签不放编辑区：改图在 KiCad 里做，再按需导入（S170.1）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.equal(source.includes("function useSchEdits("), false, "编辑区已撤掉");
  assert.equal(source.includes("\"连起来\""), false, "引脚连线按钮已撤掉");
});

test("时钟页超限的 APB 分频能直接写回 .ioc（S227）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(source.includes("clockFixTarget"), "要有把超限换算成分频枚举的函数");
  assert.ok(source.includes("RCC_HCLK_DIV"), "写的值必须是 CubeMX 的枚举名");
  assert.ok(source.includes("ioc/entry"), "要调单项写回接口");
  assert.ok(source.includes("改为 ÷"), "按钮文案要说清改哪一档");
  assert.ok(source.includes("stm32_generate") || source.includes("才进代码"), "写回后要提示重新生成");
});
test("引脚页的 GPIO 方向能直接写回 .ioc（S227）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(source.includes("onToggleMode"), "行里要有切换方向的入口");
  assert.ok(source.includes(".Signal"), "写回的键必须是 pin.Signal");
  assert.ok(source.includes("改为输入") && source.includes("改为输出"), "两种方向都要有按钮文案");
  assert.ok(source.includes("GPIO_Output") && source.includes("GPIO_Input"), "值必须是 CubeMX 的信号名");
});
test("面板顶部按瑞士风骨架排：eyebrow、大标题、副句、四格统计（S221）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(/e\(\s*"header"/u.test(source), "报头要是 header 元素");
  assert.ok(source.includes("[ 调试台 ]"), "eyebrow 要带方括号标签");
  assert.ok(source.includes('e("h1", { style: debugStyles.title }, props.page)'), "要有随页签的大标题");
  assert.ok(source.includes("debugStyles.lead"), "要有副句");
  assert.ok(source.includes("d32-stat"), "统计格要有 d32-stat 类");
  assert.ok(source.includes('statCell("连接"'), "统计第一格是连接状态");
  assert.ok(source.includes('fontSize: "28px"'), "大标题 28px");
  assert.ok(source.includes("repeat(4, minmax(0, 1fr))"), "统计条四等分");
  const emptyBlock = source.slice(source.indexOf("      empty: {"), source.indexOf("      mono:"));
  assert.equal(emptyBlock.includes("D32_FONT_CODE"), false, "空态不该用等宽字体");
});

test("内容区占满主列：不再有右侧停靠的分隔条与固定宽度（S223）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.equal(source.includes('divider-right'), false, "主列里不该再留 6px 拖宽条（它会占掉 grid 的第一格）");
  assert.equal(source.includes('flex: "0 0 " + String(layout.right)'), false, "内容面板不该再按 layout.right 定宽");
  assert.ok(source.includes('className: "d32-workbench"'), "内容区是工作台外壳（S229 起）");
  assert.ok(source.includes('flex: "1 1 auto"'), "内容面板要撑满主列");
});

test("单页铺满一列，内容列不自建滚动（S224 → S228）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.equal(source.includes(".d32-rail {"), false, "左侧导航样式已撤");
  assert.ok(source.includes("const leftEdge = Math.max(0, Math.round(hostRect.left));"), "整页按视口收口，不再按祖先算宽（S258 → S259）");
  assert.equal(source.includes("!important"), true, "样式表仍有少量 !important（只剩内核内部需要的那两处）");
  const mainStart = source.indexOf(".d32-main {");
  const mainRule = source.slice(mainStart, source.indexOf("\n", mainStart));
  assert.equal(mainRule.includes("overflow: auto"), false, "内容列不再自建滚动区，滚动交给宿主");
});



test("两个输入框只在切页签那一下互换内容（S278）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  // 判据是「面板输入框自己还有没有盒子」：宿主切页签不卸载本视图、也不改 visibilityState。
  assert.match(CLIENT, /node\.getClientRects\(\)\.length > 0/u);
  assert.match(CLIENT, /const timer = window\.setInterval\(tick, 200\);/u);
  // 进：整篇抄过来；出：只在这边真的编辑过时才写回，避免盖掉对话里刚打的字。
  assert.match(CLIENT, /if \(visible\) \{\s*\n\s*adoptOnce\(\);/u);
  assert.match(CLIENT, /if \(touchedRef\.current !== true\) return;/u);
  assert.match(CLIENT, /target\.matches\("\[data-d32-composer\]"\)/u);
  // 逐字同步与轮询判断已经删掉，避免回到 S270–S277 的老路。
  assert.equal(CLIENT.includes("composerTypingHere"), false);
  assert.equal(CLIENT.includes("window.setTimeout(writeNow, 120)"), false);
});

test("右栏就是本会话的镜像：读宿主会话事件、发送走会话自己那条路（S242）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  // 视图拿不到会话 id，只能从宿主留在 DOM 上的标记读；读不到就等一帧再读一次。
  assert.match(CLIENT, /function useChatSessionId\(shellRef\)/u);
  assert.match(CLIENT, /closest\("\[data-conversation-session\]"\)/u);
  assert.match(CLIENT, /window\.setTimeout\(read, 400\)/u);

  // 宿主在会话区下面只画一个输入框，所有视图共用：只能藏，不能拿走。
  assert.match(CLIENT, /function useComposerBridge\(shellRef, onAdopt, getDraft, sessionKey\)/u);
  assert.match(CLIENT, /closest\("\[data-conversation-content\]"\)/u);
  assert.match(CLIENT, /querySelector\("\[data-composer-seat\]"\)/u);
  // 隐藏方式在 S275 改过：display:none 拿不到选区，paste 会变成追加；改成离屏并保留原样式还原。
  assert.match(CLIENT, /seat\.style\.position = "fixed";/u);
  assert.match(CLIENT, /seat\.removeAttribute\("style"\)/u);

  assert.match(CLIENT, /callApi\("GET", "chat\/events\?sessionId=" \+ encodeURIComponent\(sessionId\)\)/u);
  assert.match(CLIENT, /callApi\("POST", "chat\/send", \{ sessionId: sessionId, text: text \}\)/u);
  assert.match(CLIENT, /window\.setInterval\(pull, CHAT_POLL_MS\)/u);

  // Enter 发送，Shift+Enter 换行；输入法用 Enter 选词时不能当成发送。
  assert.match(CLIENT, /if \(event\.isComposing === true \|\| event\.keyCode === 229\) return;/u);
  assert.match(CLIENT, /if \(event\.shiftKey === true \|\| event\.altKey === true/u);

  // 思考与工具调用默认收起：一条消息只一个外层折叠，展开后每步再一个，都能单独展开。
  assert.match(CLIENT, /function DockFold\(props\)/u);
  assert.match(CLIENT, /思考与工具调用 · /u);
  assert.match(CLIENT, /function dockStepsLabel\(steps\)/u);
  assert.match(CLIENT, /function dockStepLabel\(step, index\)/u);
  assert.match(CLIENT, /props\.children \?\? props\.items\.map\(\(item, index\) =>/u);
  assert.match(CLIENT, /const steps = mine === true \|\| !Array\.isArray\(message\.steps\) \? \[\] : message\.steps;/u);
  assert.match(CLIENT, /children: steps\.map\(\(step, stepIndex\) =>/u);

});

test("量高度不去动宿主那个滚动容器，切回对话页不会跳回最早一条（S252.2）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  // 只按视口算：不动 scrollTop、不锁 overflowY——那个容器里装的是对话列表。
  assert.equal(CLIENT.includes("scroller.scrollTop = 0;"), false, "不再把宿主容器滚到顶");
  assert.equal(CLIENT.includes("scroller.style.overflowY = \"hidden\";"), false, "不再锁宿主的纵向滚动");
  assert.match(CLIENT, /const available = window\.innerHeight - top - 16;/u);
  assert.match(CLIENT, /const rect = el\.getBoundingClientRect\(\);/u);
  assert.match(CLIENT, /window\.addEventListener\("resize", measure\);/u);
});

test("活动条那三个按钮只切左栏，不再顺手把右栏收起来（S252.4）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const start = CLIENT.indexOf("e(ActivityBar, {");
  if (start < 0) throw new Error("ActivityBar");
  const block = CLIENT.slice(start, start + 700);
  assert.equal(block.includes("rightOpen: false"), false, "点按钮不再收起右栏");
  assert.equal(block.includes('key === "chat"'), false, "活动条不再有会话那一项");
  assert.match(block, /if \(key === "channels"\)/u);
  assert.match(block, /setActivity\(key\);/u);
});

test("右栏的草稿按会话存下来，并与宿主输入框双向同步（S252 / S254）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  // 草稿归上层所有：ChatDock 不再自己 useState("")，输入内容通过 props 进来。
  assert.match(CLIENT, /draft: chatDraft,/u);
  assert.match(CLIENT, /const draft = props\.draft === undefined \? "" : props\.draft;/u);
  assert.match(CLIENT, /const setDraft = props\.onDraftChange;/u);
  // 按会话存一份，切走再回来还在；键里带会话 id，换会话不串。
  assert.match(CLIENT, /const chatDraftKey = \(sessionId\) => "dsh-stm32:chat-draft:" \+ sessionId;/u);
  assert.match(CLIENT, /window\.localStorage\.setItem\(chatDraftKey\(sessionId\), text\);/u);
  assert.match(CLIENT, /const stored = readChatDraft\(chatSessionId\);/u);
  // 宿主的输入框是 Lexical 的 contenteditable：先全选，再派发 paste，整篇替换才能连删字一起同步。
  assert.match(CLIENT, /function readComposerText\(seat\)/u);
  assert.match(CLIENT, /function writeComposer\(seat, text\)/u);
  assert.match(CLIENT, /if \(readComposerText\(seat\) === value\) return;/u);
  assert.match(CLIENT, /range\.selectNodeContents\(editor\);/u);
  assert.match(CLIENT, /editor\.dispatchEvent\(new window\.ClipboardEvent\("paste", \{ clipboardData: data, bubbles: true, cancelable: true \}\)\);/u);
  // 两边都能改（S270）：挂载时把宿主已有的字记成基线，之后只有「不是我推过去的」才接管。
  assert.match(CLIENT, /function useComposerBridge\(shellRef, onAdopt, getDraft, sessionKey\)/u);
  assert.match(CLIENT, /adoptRef\.current\(readComposerText\(seat\)\);/u);
  assert.match(CLIENT, /const pushOnce = useCallback\(\(\) => \{/u, "离开时整篇写回");
  assert.match(CLIENT, /writeComposer\(seat, String\(draftRef\.current\(\) \?\? ""\)\);/, "写回取最新草稿");
  // 反向：不允许再把 draft 整篇推给宿主——那是把宿主内容覆盖成空串的元凶。
  assert.equal(CLIENT.includes("useComposerBridge(shellRef, chatDraft"), false, "桥不吃 draft");
  // 打字期间不许再逐字写宿主：focus + paste 会把焦点抢走，宿主一重渲染就回不来（S273）。
  assert.equal(CLIENT.includes("pushComposer(next);"), false, "onChange 里不再推宿主");
  assert.match(CLIENT, /const pushComposer = useComposerBridge\(shellRef, \(inherited\) => \{/u);
  assert.equal(CLIENT.includes("writeComposer(composerSeatOf(shellRef), draft)"), false, "没有 draft→宿主的推送 effect");
  assert.equal(CLIENT.includes("pushComposer(next);"), false, "打字时不再逐字推宿主（S273）");
});
test("工作台按宿主给的那块矩形铺满，尺寸按视口收口，不再跑到屏幕外（S255 → S258）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  // 量宿主会话区的矩形，再按固定定位铺上去：不参与祖先的宽度计算。
  assert.match(CLIENT, /function useHostRect\(shellRef\)/u);
  assert.match(CLIENT, /node\.closest\("\[data-conversation-content\]"\),? \?\? node\.parentElement|node\.closest\("\[data-conversation-content\]"\),? \?\? node\.parentElement/u);
  assert.match(CLIENT, /const box = host\.getBoundingClientRect\(\);/u);
  assert.equal(CLIENT.includes("const left = Math.max(0, box.left);"), true, "矩形夹在视口里");
  assert.equal(CLIENT.includes("width: Math.max(0, Math.min(box.width, window.innerWidth - left)),"), true, "宽度不超过视口");
  // 祖先带 transform 时 fixed 相对它定位：归零量一次再补差值（S255.1）。
  // 尺寸与坐标都带 important：样式表里的 !important 会压过普通内联样式（S255.2）。
  assert.equal(CLIENT.includes('node.style.setProperty(name, value, "important");'), true, "用 important 写尺寸");
  assert.equal(CLIENT.includes('put("left", "0px");'), true, "归零量一次");
  // 左边从宿主会话区的左边界起：从 0 起会盖住宿主侧栏（S259）。
  assert.equal(CLIENT.includes("const leftEdge = Math.max(0, Math.round(hostRect.left));"), true, "左边借宿主左边界");
  assert.equal(CLIENT.includes("const topEdge = Math.max(0, Math.round(hostRect.top));"), true, "上边借宿主上边界");
  assert.equal(CLIENT.includes('put("left", Math.round(leftEdge - box.left) + "px");'), true, "补上横向差值");
  assert.equal(CLIENT.includes('put("top", Math.round(topEdge - box.top) + "px");'), true, "补上纵向差值");
  // 尺寸按视口收口：宿主的会话区可能比可视区域更宽更高（S258）。
  assert.equal(CLIENT.includes("const width = Math.max(0, Math.round(window.innerWidth - leftEdge));"), true, "宽度到视口右边");
  assert.equal(CLIENT.includes("const height = Math.max(0, Math.round(window.innerHeight - topEdge));"), true, "高度到视口底");
  assert.equal(CLIENT.includes('put("width", width + "px");'), true, "宽度按视口算");
  assert.equal(CLIENT.includes('put("height", height + "px");'), true, "高度按视口算");
  assert.equal(CLIENT.includes(".d32-app { position: relative; display: flex; flex-direction: column; min-width: 0; min-height: 0; overflow: hidden;"), true, "样式表不再抢尺寸（S262 只留一层，没有 !important）");
  assert.match(CLIENT, /new window\.ResizeObserver\(measure\)/u);
  assert.equal(CLIENT.includes("if (!(box.width > 0) || !(box.height > 0)) {"), true, "量不到尺寸就退回自适应高度");
  // 量到之后，根节点用固定定位顶上去。
  assert.match(CLIENT, /const hostRect = useHostRect\(shellRef\);/u);
  assert.equal(CLIENT.includes('put("position", "fixed");'), true, "固定定位由效果写");
});
test("框选代码后浮出「引用到对话」，点一下变成对话里的引用（S252）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  // 选区一落下就取原文与坐标；选区清空就撤掉按钮。
  assert.match(CLIENT, /const \[quoteAt, setQuoteAt\] = React\.useState\(null\);/u);
  assert.match(CLIENT, /if \(selection\.empty === true \|\| area === null\) \{/u);
  assert.match(CLIENT, /text: update\.state\.sliceDoc\(selection\.from, selection\.to\),/u);
  assert.match(CLIENT, /const spot = update\.view\.coordsAtPos\(selection\.from\);/u);
  // 按钮本身：mousedown 不让编辑器丢选区，点一下把引用交给上层。
  assert.match(CLIENT, /className: "d32-quote",/u);
  assert.match(CLIENT, /onMouseDown: \(event\) => event\.preventDefault\(\),/u);
  assert.match(CLIENT, /props\.onQuote\(quoteAt\.text, props\.current, quoteAt\.from, quoteAt\.to, contextOf\(/u);
  assert.match(CLIENT, /"引用到对话",/u);
  // CodeView 要把这个回调透给内核，否则按钮永远不渲染（S252.3）。
  assert.match(CLIENT, /onQuote: props\.onQuote,/u);
  // 引用写成 markdown 引用块，拼在草稿最前面；同时把右栏拉出来。
  // 引用落成一个小块（S252.6）：输入框里只显示 `文件名 起-止`，发送时才展开成引用块。
  assert.match(CLIENT, /const \[chatQuotes, setChatQuotes\] = React\.useState\(\[\]\);/u);
  assert.match(CLIENT, /className: "d32-quote-chip",/u);
  assert.match(CLIENT, /String\(item\.path\)\.startsWith\("wave:"\)/u);
  assert.match(CLIENT, /const quoted = quotes/u);
  assert.match(CLIENT, /wb\.update\(\{ rightOpen: true \}\);/u);
});

test("撤回与重做交给内核的 history，不再自己重放整份文本（S247 → S249）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(source.includes("api.history()"), "撤销栈由内核维护");
  assert.ok(source.includes("...api.historyKeymap"), "撤销键位（含平台差异）由内核给");
  assert.equal(source.includes("const historyRef = React.useRef"), false, "自己那套历史栈已经下线");
  assert.equal(source.includes("function editCaretFromDom("), false, "自己算光标位置的那套也下线了");
  assert.ok(source.includes("const lastSentRef = React.useRef("), "外部换正文时才回灌，避免把光标冲掉");
  assert.ok(source.includes("if (text === lastSentRef.current) return;"), "自己刚发出去的那份不再灌回去");
});

test("换文件或重新读取时把正文灌回内核，光标不再被冲掉（S248 → S249）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(source.includes("view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: text } });"), "外部改动才替换文档");
  assert.ok(source.includes("}, [props.text]);"), "只在正文 prop 变化时回灌");
  assert.ok(source.includes("}, [props.current]);"), "换文件要重建文档，历史与光标跟着重置");
  assert.ok(source.includes("view.destroy()"), "换文件时销毁旧视图，不留监听器");
  assert.ok(source.includes("propsRef.current.onCursor(line.number, head - line.from + 1);"), "光标位置报给状态条");
});

test("编辑器的 DOM 归内核管，React 只留一个空容器（S246 → S249）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(source.includes('e("div", { ref: hostRef, style: { height: "100%", minHeight: 0 } })'), "挂载点是个空 div，React 不往里塞子节点");
  assert.ok(source.includes("new api.EditorView({ state, parent: host })"), "文档由 EditorView 自己接管");
  assert.equal(source.includes("function paintEditor("), false, "手写的 DOM 重绘已经下线");
  assert.equal(source.includes("EDIT_TOKEN_CLASS"), false, "手写着色词表也下线了");
  assert.ok(source.includes("class ViewBoundary extends ViewBoundaryBase"), "错误边界仍然兜底");
  assert.ok(source.includes("调试台渲染出错："), "真出错时页面上能看到原因");
});

test("右栏开关搬到最右侧的活动条上，标题栏不再有会话按钮（S243 → S283）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  // 默认展开：右栏是这一页的主体之一，不该等用户先找到活动条上的按钮。
  assert.match(CLIENT, /const base = \{ sidebar: 300, dock: 240, right: 340, rightOpen: true, dockOpen: false \};/u);
  assert.match(CLIENT, /onClose: \(\) => wb\.update\(\{ rightOpen: false \}\)/u);
  // 标题栏那个按钮已删：开合归最右侧活动条，点当前面板收起、点另一个换面板（S283）。
  assert.equal(CLIENT.includes('className: "d32-chat-toggle"'), false, "标题栏不再有会话按钮");
  assert.equal(CLIENT.includes("onToggleChat"), false, "标题栏不再接管开合");
  assert.match(CLIENT, /if \(wb\.layout\.rightOpen === true && rightMode === mode\) \{\s*\n\s*wb\.update\(\{ rightOpen: false \}\);\s*\n\s*return;/u);
  // 活动条排在右栏内容之后：内容在左、按钮贴最右边缘。
  const pane = CLIENT.indexOf('className: "d32-right-pane"');
  const strip = CLIENT.indexOf("e(RightActivity, {");
  assert.ok(pane > 0 && strip > pane, "活动条要在右栏内容之后渲染");
  assert.match(CLIENT, /const WB_LAYOUT_KEY = "dsh-stm32:workbench:v2";/u);
});

test("外观照 VS Code 2026 的 Dark/Light Modern：语义色、语法色、尺寸令牌与 Codicons（S256）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  // 明暗从宿主底色算，不从宿主枚举猜。
  assert.match(CLIENT, /function readHostScheme\(\)/u);
  assert.match(CLIENT, /const raw = body === null \? "" : window\.getComputedStyle\(body\)\.backgroundColor;/u);
  assert.match(CLIENT, /return \(r \* 0\.299 \+ g \* 0\.587 \+ b \* 0\.114\) \/ 255 > 0\.6 \? "light" : "dark";/u);
  assert.match(CLIENT, /function useHostScheme\(\)/u);
  assert.match(CLIENT, /observer\.observe\(node, \{ attributes: true, attributeFilter: \["class", "style", "data-theme", "data-color-scheme"\] \}\);/u);
  // 两套语义色：Dark Modern 的 #1f1f1f / #0078d4，Light Modern 的 #ffffff / #005fb8。
  assert.equal(CLIENT.includes("--d32-bg: #1f1f1f;"), true, "深色取 Dark Modern 的编辑器底色");
  assert.equal(CLIENT.includes("--d32-accent: #0078d4;"), true, "深色强调色");
  assert.equal(CLIENT.includes('[data-scheme=\\"light\\"]'), true, "浅色覆盖层");
  assert.equal(CLIENT.includes("--d32-bg: #ffffff;"), true, "浅色取 Light Modern");
  assert.equal(CLIENT.includes("--d32-accent: #005fb8;"), true, "浅色强调色");
  // 语法色取 Dark+ / Light+ 的实际取值。
  assert.equal(CLIENT.includes("--d32-syn-keyword: #c586c0;"), true, "Dark+ 关键字色");
  assert.equal(CLIENT.includes("--d32-syn-string: #ce9178;"), true, "Dark+ 字符串色");
  assert.equal(CLIENT.includes("--d32-syn-keyword: #0000ff;"), true, "Light+ 关键字色");
  assert.match(CLIENT, /\{ tag: \[api\.tags\.keyword, api\.tags\.controlKeyword, api\.tags\.operatorKeyword\], color: "var\(--d32-syn-keyword\)" \},/u);
  // 尺寸令牌：2/4/6/8 的圆角梯度 + Segoe UI / Consolas。
  assert.equal(CLIENT.includes("--d32-r: 2px;"), true, "2px 圆角");
  assert.equal(CLIENT.includes("--d32-line-2: #3c3c3c;"), true, "发丝线与输入框描边走 VS Code 取值");
  assert.equal(CLIENT.includes('--d32-font: \\\"Segoe UI\\\"'), true, "正文 Segoe UI");
  assert.equal(CLIENT.includes("--d32-mono: Consolas"), true, "代码 Consolas");
  // Codicons：字体与样式走静态路由，注入失败不连累视图。
  assert.match(CLIENT, /function loadCodicons\(\)/u);
  assert.equal(CLIENT.includes('apiUrl("static?path=codicons/codicon.ttf")'), true, "字体走静态路由");
  assert.equal(CLIENT.includes('apiUrl("static?path=codicons/codicon.css")'), true, "样式走静态路由");
  assert.match(CLIENT, /if \(typeof document\.createElement !== "function" \|\| document\.head === null \|\| document\.head === undefined\) return;/u);
  assert.match(CLIENT, /function icon\(name, extra\)/u);
  assert.equal(CLIENT.includes('className: "codicon codicon-" + name'), true, "图标用 codicon 类");
  // 活动条与页签都换成图标。
  assert.equal(CLIENT.includes('icon: "files"'), true, "活动条文件图标");
  assert.equal(CLIENT.includes('icon: "pulse"'), true, "活动条通道图标（波形工作台，S292）");
  assert.equal(CLIENT.includes('icon("close")'), true, "页签关闭图标");
  assert.equal(CLIENT.includes('icon(open ? "chevron-down" : "chevron-right"'), true, "目录展开图标");
  assert.equal(CLIENT.includes('"data-scheme": scheme'), true, "页面挂 data-scheme");
});

test("高亮用的标签名必须真的存在，写错一个就会把编辑器带崩（S257）", () => {
  // @lezer/highlight 里没有 enum / selfName 这类标签；写错时标签表里会混进 undefined，
  // HighlightStyle 构建时读 tag.id 抛 "Cannot read properties of undefined (reading 'id')"，
  // 表现是整块编辑器显示"编辑器内核没起来"。
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const used = new Set([...CLIENT.matchAll(/api\.tags\.([A-Za-z]+)/gu)].map((match) => match[1]));
  assert.equal(used.size > 5, true, "应当能从源码里抽到标签名");
  const missing = [...used].filter((name) => typeof lezerTags[name] === "undefined");
  assert.deepEqual(missing, [], "这些标签在 @lezer/highlight 里不存在");
  // 运行时也要兜住：构建 HighlightStyle 前先滤掉取不到的标签。
  assert.equal(CLIENT.includes(".filter((rule) => (Array.isArray(rule.tag) === true ? rule.tag.every(tagOk) : tagOk(rule.tag)))"), true, "滤掉缺失的标签");
});

test("骨架件不能被内容挤变形：活动条、右栏、页签、状态条都是定宽（S271）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  // 这一条盯的是「打开文件后活动条变窄」那类问题：flex 行里只要漏写 flex/grow/shrink，
  // 元素宽度就会跟着内容与其他兄弟一起漂移。
  assert.match(
    CLIENT,
    /className: "d32-activity",\s*\n\s*style: \{ flex: "0 0 56px", flexShrink: 0, flexGrow: 0, width: "56px", minWidth: "56px", maxWidth: "56px" \}/u,
    "活动条必须锁死 56px，四件套一起给",
  );
  assert.match(
    CLIENT,
    /flex: "0 0 var\(--d32-w-right, 340px\)",\s*\n\s*flexShrink: 0,\s*\n\s*width: "var\(--d32-w-right, 340px\)",\s*\n\s*minWidth: "var\(--d32-w-right, 340px\)",\s*\n\s*maxWidth: "var\(--d32-w-right, 340px\)",/u,
    "右栏宽度跟存档一致，不再被内容拉伸",
  );
  assert.match(CLIENT, /flex: "0 0 auto",\s*\n\s*maxWidth: "220px",\s*\n\s*minWidth: 0,\s*\n\s*overflow: "hidden",/u, "页签不被压窄，超长文件名自己省略");
  assert.match(CLIENT, /gap: "6px", whiteSpace: "nowrap", flex: "0 0 auto" \}/u, "状态条每一格定宽");
});

test("底栏高度吃的是 CSS 变量，拼 px 会让整条 flex 声明失效（S271）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.equal(
    CLIENT.includes('flex: props.open === true ? "0 0 " + String(props.height) + "px" : "0 0 30px"'),
    false,
    "var(--d32-h-dock, 240px) 后面不能再拼 px",
  );
  assert.match(CLIENT, /String\(props\.height\)\.indexOf\("var\("\) === 0/u, "var(...) 原样传，普通数字才补 px");
});

test("离开调试台时把草稿整篇写回宿主输入框（S271）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.match(CLIENT, /window\.addEventListener\("pagehide", pushOnce\)/u);
  assert.match(CLIENT, /const adoptOnce = useCallback\(\(\) => \{/u, "进入时把宿主内容整篇接过来");
  assert.match(CLIENT, /adoptRef\.current\(readComposerText\(seat\)\);/u);
  assert.match(CLIENT, /document\.addEventListener\("visibilitychange", onHidden\)/u);
  assert.match(CLIENT, /draftRef\.current\(\).*\?\? ""/u, "离开时从 draftRef 取最新草稿");
});

test("页签条高度不随文件数变：横向滚动条不占高度（S272）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  // 条一溢出就出现 12px 横向滚动条，把页签挤矮 —— 实测条高 35 但页签只剩 23。
  assert.match(CLIENT, /scrollbar-width: none; overflow-y: hidden; \}/u, "页签条隐藏横向滚动条，纵向不许溢出");
  assert.match(CLIENT, /\.d32-editor-tabs::-webkit-scrollbar \{ height: 0; width: 0; display: none; \}/u, "WebKit 下滚动条不占位");
  assert.match(CLIENT, /\.d32-editor-tabs \[data-tab\] \{ align-self: stretch; \}/u, "页签自己撑满整条");
});

test("选区只读直答：按钮、卡片与「不改文件」的提示都在（S279/S280）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  // 选区浮层两个按钮：问一下 + 引用到对话。
  assert.match(CLIENT, /"问一下"/u);
  // 问一下传的是字符偏移，行号单独给显示用（S285）。
  assert.match(CLIENT, /props\.onAsk\(quoteAt\.text, props\.current, quoteAt\.fromOffset, quoteAt\.toOffset, quoteAt\.from, quoteAt\.to\)/u);
  assert.match(CLIENT, /fromOffset: selection\.from,/u);
  // 卡片组件与它的边界声明。
  // 卡片先做成弹层，S282 改成右栏面板；组件名换成 AssistPanel。
  assert.match(CLIENT, /function AssistPanel\(props\)/u);
  assert.match(CLIENT, /"选区直答"/u);
  assert.match(CLIENT, /className: "d32-assist",/u);
  assert.match(CLIENT, /只回答，不改文件/u);
  // 请求只带选区与问题，不带任何写文件的动作。
  assert.match(CLIENT, /callApi\("POST", "assist", \{/u);
  assert.equal(/callApi\("POST", "assist", \{[^}]*"text":/u.test(CLIENT), false);
  // 引用块加料：锚点 + 指纹 + 上下文；行号优先取 fromLine（S285）。
  assert.match(CLIENT, /item\.fromLine === undefined \? item\.from : item\.fromLine/u);
  assert.match(CLIENT, /sha " \+ String\(item\.sha\)/u);
  assert.match(CLIENT, /上下文（第 /u);
});

test("引用块带文件指纹：useFiles 把 sha 暴露给调用方（S280）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.match(CLIENT, /\n        shas: shas,\n/u);
  assert.match(CLIENT, /sha: String\(\(files\.shas && files\.shas\[String\(path\)\]\) \|\| ""\)\.slice\(0, 12\)/u);
});

test("进出调试台各抄一次：键入不再抢焦点（S273/S278）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  // 进入：整篇抄宿主的；离开：整篇写回；两头都由同一个桥负责。
  assert.match(CLIENT, /adoptRef\.current\(readComposerText\(seat\)\);/u);
  assert.match(CLIENT, /\}, \[sessionKey\]\);/u, "会话 id 晚到也算一次进入");
  assert.match(CLIENT, /chatDraftRef\.current\), chatSessionId\);/u);
  assert.equal(CLIENT.includes("pushComposer(next);"), false);
  assert.match(CLIENT, /window\.addEventListener\("pagehide", pushOnce\)/u, "离开时整篇写回");
});

test("引用块的围栏语言与上下文行数按扩展名来（S281）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.match(CLIENT, /const languageOf = \(path\) => \{/u, "围栏语言按扩展名给");
  assert.ok(CLIENT.includes('if (ext === "ioc") return "ini";'), ".ioc 标 ini，不标 c");
  assert.match(CLIENT, /const contextSpanOf = \(path\) =>/u, "上下文行数也按类型");
  assert.ok(CLIENT.includes("(ioc|conf|ini|cfg|json|txt)$"), "配置文件取 2 行上下文");
  assert.ok(CLIENT.includes("const fence = lang === \"\" ? \"~~~\" : \"~~~\" + lang;"), "语言为空就不带标记");
  assert.ok(CLIENT.includes('"> 选中的这段：\\n\\n" + fence + "\\n"'), "选中段用同一套围栏");
  assert.ok(CLIENT.includes("contextOf(quoteAt.from, quoteAt.to, props.current)"), "上下文按当前文件类型切");
});

test("S287 点发送必须有回执：空字、在发、没有会话 id 都说明白", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  // 静默返回就是这次「点了没反应」的根因：三条早退路径都必须留下可见原因。
  assert.match(source, /if \(text === ""\) \{\s*setFail\("输入框是空的/u);
  assert.match(source, /if \(busy === true\) \{\s*setFail\("上一条还在发送/u);
  assert.match(source, /if \(sessionId === ""\) \{\s*setFail\("还没拿到会话 id/u);
  assert.doesNotMatch(source, /if \(text === "" \|\| busy === true \|\| sessionId === ""\) return;/u);
  // 成功也要有回执，并且能在界面上读到。
  assert.match(source, /setNote\("已发送 · "/u);
  assert.match(source, /"data-d32-send-note": "1"/u);
  assert.match(source, /"data-d32-send": "1"/u);
});

test("右侧活动条与直答记录：会话 / 问一下，记录按工程留在本机（S282）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.match(CLIENT, /function RightActivity\(props\)/u);
  assert.equal(CLIENT.includes('{ key: "chat", icon: "comment-discussion", label: "会话" }'), true, "会话面板");
  assert.equal(CLIENT.includes('{ key: "assist", icon: "lightbulb", label: "问一下" }'), true, "直答面板");
  assert.equal(CLIENT.includes('className: "d32-activity d32-right-activity"'), true, "和左栏同款活动条");
  assert.match(CLIENT, /rightMode === "assist"\s*\n\s*\? e\(AssistPanel/u);
  assert.match(CLIENT, /function AssistPanel\(props\)/u);
  /* 记录按工程存，关掉面板再打开还在。 */
  assert.match(CLIENT, /"dsh-stm32:assist-threads:" \+ String\(projectDir \?\? ""\)/u);
  assert.match(CLIENT, /function writeAssistThreads\(projectDir, threads\)/u);
  assert.equal(CLIENT.includes("const ASSIST_THREADS_LIMIT = 20;"), true, "最多留 20 条");
  assert.match(CLIENT, /dsh-stm32:right-mode/u);
  /* 追问要把历史带上，否则模型不知道前面聊过什么。 */
  assert.equal(CLIENT.includes("history: history.slice(-6),"), true, "追问带最近 3 轮");
  assert.equal(CLIENT.includes("props.onThreads(next);"), true, "答完写回记录");
  assert.equal(CLIENT.includes("className: \"d32-assist-select\""), true, "历史会话可切换");
  assert.equal(CLIENT.includes("问过的记录会留在这里，关掉面板也不会丢。"), true, "空态说明记录会留");
});

test("引用块的两个辅助函数必须活在模块级，ChatDock 才够得到（S288）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const dockAt = CLIENT.indexOf("    function ChatDock(props) {");
  const langAt = CLIENT.indexOf("  const languageOf = (path) => {");
  assert.ok(dockAt > 0, "ChatDock 应在源码里");
  assert.ok(langAt > 0 && langAt < dockAt, "languageOf 要在 ChatDock 之前、模块级定义");
  assert.ok(CLIENT.indexOf("  const contextSpanOf = (path) => (") < dockAt, "contextSpanOf 也要在模块级");
  assert.ok(
    CLIENT.includes("if (typeof props.onClearQuotes === \"function\") props.onClearQuotes();"),
    "发送成功要清掉引用块",
  );
});
test("S290 状态页只报状态，串口配置挪到通道页", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(CLIENT.includes('e(ProjectStatusCard, { key: "project-card"'), "状态页要有工程只读卡");
  assert.ok(CLIENT.includes("ChannelStatusCard, {"), "状态页要有通道只读卡");
  assert.ok(CLIENT.includes("ChannelStatusCard, {") && !CLIENT.includes("去通道页"), "通道卡只报状态，不再带跳转按钮（S374）");
  // S305：底部面板整块移除，串口配置只剩通道页左栏这一份。
  assert.equal(CLIENT.split("e(SerialCard, {").length - 1, 0, "串口配置卡不再单独渲染");
  assert.ok(CLIENT.includes('block("serial", "串口参数"'), "串口参数在通道页左栏");
  assert.ok(!CLIENT.includes("wb.layout.dockOpen === true"), "底部面板已从布局移除");
});

test("S293 串口端口自动检测：下拉列出设备，鼠标悬停给描述", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  // 端口控件必须是 select（输入框靠人记 COM 号，插拔后就错了）。
  assert.ok(CLIENT.includes('className: "d32-wave-select",'), "通道页端口要用下拉");
  assert.ok(!CLIENT.includes("onMouseDown: refreshPorts,"), "打开下拉不能再重扫端口（会把已选端口顶回去）");
  assert.ok(CLIENT.includes("if (serial === null || serial.open !== true) return;"), "已打开的端口要回填到下拉");
  assert.ok(CLIENT.includes("title: ports.length > 0 ? portTitleOf(ports)"), "下拉要带整份端口清单的 tooltip");
  assert.ok(CLIENT.includes("d32-wave-port-desc"), "下拉下面要有一行当前设备描述");
  assert.ok(CLIENT.includes('window.addEventListener("focus", rescan)'), "窗口回到前台要重扫");
  // 描述里的 " (COM5)" 尾巴要剥掉，设备名与 VID:PID 用 · 连接。
  const detail = CLIENT.indexOf("const portDetailOf = (item) => {");
  assert.ok(detail > 0, "portDetailOf 应存在于模块级");
  assert.ok(CLIENT.includes("replace(/\\s*\\(COM\\d+\\)\\s*$/u, \"\")"), "剥掉 (COMx) 尾巴");
  assert.ok(CLIENT.includes('join(" · ")'), "设备名与 VID:PID 用 · 连接");
});

test("波形页底栏带收发控制台：Rx/Tx 可筛、跟随、折叠回 62px（S295）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(CLIENT.includes("function WaveConsole(props)"), "控制台组件应在");
  assert.ok(CLIENT.includes('showRx ? "1" : "0"'), "Rx 开关带 data-on");
  assert.ok(CLIENT.includes('showTx ? "1" : "0"'), "Tx 开关带 data-on");
  assert.ok(CLIENT.includes('text.startsWith("→")'), "→ 开头的行算发送");
  assert.ok(CLIENT.includes('"0", title: "自动滚到最新一行"'), "跟随开关");
  assert.ok(CLIENT.includes('String(waveConsoleOpen ? waveDockH : 62) + "px"'), "展开按拖动高度、收起 62px");
  assert.ok(CLIENT.includes("onToggleConsole"), "工具栏有折叠入口");
  assert.ok(CLIENT.includes('style: { flex: "0 0 auto" }'), "工具栏不被压扁");
});

test("波形页底栏高度可拖：62px–80% 视口，按工程记住（S296）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(CLIENT.includes("const [waveDockH, setWaveDockH] = useState"), "高度是状态");
  assert.ok(CLIENT.includes("dsh-stm32:wave-dock-h:"), "按工程存盘");
  assert.ok(CLIENT.includes("Math.round(window.innerHeight * 0.8)"), "上限 80% 视口");
  assert.ok(CLIENT.includes("Math.max(62, next)"), "下限 62px");
  assert.ok(CLIENT.includes('vertical: true,\n                        title: "拖动调节收发控制台高度"'), "拖动条挂在底栏顶部");
  assert.ok(CLIENT.includes('String(waveConsoleOpen ? waveDockH : 62) + "px"'), "收起仍回 62px");
});

test("串口一开自动开常驻通道，空态提示分三层（S297）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(CLIENT.includes("serialTapArmedRef"), "只自动开一次");
  assert.ok(CLIENT.includes('taps.toggle("serial", true)'), "自动开 serial tap");
  assert.ok(CLIENT.includes("串口已打开，但一个字节都没收到"), "没字节时提示查波特率与固件");
  assert.ok(CLIENT.includes("但没有一行是数值"), "有行无数值时指出格式");
  assert.ok(CLIENT.includes("lineCount: (wave.streamLines.length > 0"), "行数传给画布（S331 起取自 SSE 行）");
  assert.ok(CLIENT.includes("演示固件先发 o 才开始流"), "告诉用户演示固件要发 o");
});

test("协议改成下拉，带说明与示例（S302）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(CLIENT.includes("const WAVE_PROTOCOLS = ["), "协议表还在");
  assert.ok(CLIENT.includes("example: \"1.25,0.50,-0.30\""), "文本协议给了示例");
  assert.ok(CLIENT.includes("example: \"3 通道：12 字节数据 + 4 字节帧尾\""), "二进制协议给了示例");
  assert.ok(CLIENT.includes("extraExample: \"5A 5A 03 0C 00 01 1F 85 3F"), "自定义帧给了帧样例");
  assert.ok(CLIENT.includes('".d32-wave-proto {'), "下拉容器有样式");
  assert.ok(CLIENT.includes("function protocolTip(item)"), "说明走 tooltip");
  assert.ok(CLIENT.includes("title: protocolTip(protocolOf(cfg.protocol))"), "下拉的提示跟着选择变");
  assert.ok(CLIENT.includes("title: protocolTip(item)"), "每个选项各有自己的提示");
  assert.ok(!CLIENT.includes("d32-wave-proto-body"), "左栏不再常驻长段说明");
  assert.ok(CLIENT.includes("注意："), "提示里带注意事项");
  assert.ok(CLIENT.includes('e("select", {') || CLIENT.includes('"select"'), "用 select 而不是按钮组");
});

test("波特率可手填也可下拉选常用值（S306/S312）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(CLIENT.includes('list: "d32-wave-bauds"'), "输入框挂 datalist，一个框里既能打字也能下拉");
  assert.ok(CLIENT.includes('e(\n                "datalist",\n                { id: "d32-wave-bauds" },'), "常用值来自 datalist");
  assert.ok(CLIENT.includes('type: "text"'), "波特率是输入框");
  assert.ok(CLIENT.includes('inputMode: "numeric"'), "移动端弹数字键盘");
  assert.ok(CLIENT.includes("波特率要填一个正整数"), "空值给提示而不是按 0 打开");
  assert.equal(CLIENT.includes("d32-wave-baud-preset"), false, "不再用并排的第二个下拉（S312 合并成一个框）");
});

test("横轴按时间窗取点，窗口可选 2/5/10/30 秒与全部（S308/S315）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(CLIENT.includes("windowMs: 0,"), "默认看全部（滑块说了算）");
  assert.ok(CLIENT.includes("const windowMs = Number(props.windowMs) || 0;"), "画布读窗口参数");
  assert.ok(CLIENT.includes("const width = windowMs > 0 && span > windowMs ? windowMs / span : 1;"), "预设换算成占比");
  assert.ok(CLIENT.includes("const win = aimWindow();"), "切片以当前可视窗口为准");
  assert.ok(CLIENT.includes('title: "横轴显示最近多长时间"'), "工具栏有窗口下拉");
  assert.ok(CLIENT.includes('{ value: "0", label: "全部" }'), "支持看全部");
  assert.ok(CLIENT.includes("windowMs: waveCfg.windowMs,"), "调用处把配置传进画布");
});

test("编码切换同时影响发送与控制台已有行（S307）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(CLIENT.includes("function lineInEncoding(line, encoding)"), "有按编码改写行的函数");
  assert.ok(CLIENT.includes("lineInEncoding(line, waveCfg.encoding)"), "控制台渲染时按当前编码改写");
  assert.ok(CLIENT.includes("{ hex: true }"), "HEX 模式发送带 hex 标记");
  assert.ok(CLIENT.includes("function utf8TextToHex(text)"), "原文能编成十六进制");
  assert.ok(CLIENT.includes("function hexTextToUtf8(text)"), "十六进制能译回原文");
  const SERIAL = readFileSync(new URL("../src/engine/serial.ts", import.meta.url), "utf8");
  assert.ok(SERIAL.includes("export function parseHexText"), "服务端有十六进制解析");
  assert.ok(SERIAL.includes("hex?: boolean"), "发送请求能带 hex 标记");
});

test("窄窗口下工具栏换行而不是被裁掉（S310）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(CLIENT.includes("flex-wrap: wrap") && CLIENT.includes("min-height: 30px"), "工具栏行允许换行");
  assert.ok(!CLIENT.includes("height: 30px; padding: 0 10px; border-bottom: 1px solid var(--d32-hair); white-space: nowrap; overflow: hidden;"), "不再用固定高度+溢出隐藏");
  assert.ok(CLIENT.includes("overflow: visible;"), "溢出可见，按钮不会被裁");
});

test("监视页：WatchPanel、采样请求与空态文案（S311；活动条入口在 S375 并入调试页）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  // 入口：活动条第四项，图标沿用 codicon，点它只切左栏内容。
  assert.ok(!CLIENT.includes('label: "监视", title: "变量监视'), "活动条不再单列监视（S375 并入调试页）");
  assert.ok(CLIENT.includes("function WatchPanel(props)"), "监视栏要有独立组件");
  assert.ok(CLIENT.includes('e(WatchPanel, { key: "watch-panel" })'), "切到监视页时左栏渲染它");
  assert.ok(CLIENT.includes('activity === "watch"'), "左栏标题与内容都按 watch 分支");
  // 接口：挂载拉登记表，增 / 删 / 采样 / 清空各一条。
  assert.ok(CLIENT.includes('callApi("GET", "watch")'), "挂载时读一次登记表");
  assert.ok(CLIENT.includes('callApi("POST", "watch"'), "增删采样都走 POST watch");
  assert.ok(CLIENT.includes('{ action: "add", kind: "value", expressions: [text] }'), "添加带 kind=value 与表达式数组");
  assert.ok(CLIENT.includes('{ action: "sample" }'), "采样一次");
  assert.ok(CLIENT.includes('{ action: "remove", ids: [entry.id] }'), "按 id 删除单项");
  assert.ok(CLIENT.includes('{ action: "clear" }'), "清空登记表");
  // 文案与形态：空输入提示、空态、底部一行说明、表达式等宽 + 右侧 × 删除。
  assert.ok(CLIENT.includes("先填一个变量名，例如 g_led_blink_count"), "空输入给提示");
  assert.ok(
    CLIENT.includes("还没有监视的变量。加一个变量名就能周期读它的值，不需要改固件。"),
    "空态要说明下一步",
  );
  assert.ok(CLIENT.includes("每次采样会把芯片停一下，所以不适合高频波形；要看波形请用通道页。"), "底部灰字说明");
  assert.ok(CLIENT.includes("d32-watch-expr") && CLIENT.includes('"×"'), "表达式等宽，右边一个 × 删除");
  assert.ok(CLIENT.includes('?? "—"'), "没采到值时显示 —");
  // 装置桩：GET watch 给一条登记，POST 四种动作都回一份 watch 对象。
  const HOST = readFileSync(new URL("../client-src/harness/host.js", import.meta.url), "utf8");
  assert.ok(HOST.includes('path === "/watch"'), "装置桩要接住 GET/POST watch");
  assert.ok(HOST.includes('action === "sample"'), "装置桩要回采样结果");
  assert.ok(HOST.includes('expression: "g_led_blink_count"'), "桩里的登记表有一条示例变量");
});

test("来源支持串口 / 蓝牙 / RTT 三段标签，RTT 走 rtt/start|stop/status（S311/S360）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  // 数据源是一个下拉（S360 先做成三段标签，S363 按用户要求收回下拉省空间）。
  assert.ok(CLIENT.includes('e("option", { value: "serial" }, "串口")'), "下拉里有串口");
  assert.ok(CLIENT.includes('e("option", { value: "bt" }, "蓝牙（SPP / BLE）")'), "下拉里有蓝牙");
  assert.ok(CLIENT.includes('e("option", { value: "rtt" }, "RTT")'), "下拉里有 RTT");
  assert.ok(!CLIENT.includes("className: \"d32-wave-source-tab"), "三段标签已经撤掉");
  assert.ok(CLIENT.includes('source: "serial",'), "默认来源是串口");
  assert.ok(CLIENT.includes('rttAddress: "0x20000000",'), "控制块地址默认 0x20000000");
  assert.ok(CLIENT.includes('title: "RTT 控制块地址，固件里的 _SEGGER_RTT 符号地址"'), "地址框带说明");
  // 动作：打开 / 关闭 / 状态，以及一行说明。
  assert.ok(CLIENT.includes('callApi("POST", "rtt/start", { address: address })'), "打开走 rtt/start");
  assert.ok(CLIENT.includes('callApi("POST", "rtt/stop", {})'), "关闭走 rtt/stop");
  assert.ok(CLIENT.includes('callApi("GET", "rtt/status")'), "选到 RTT 时对一次状态");
  assert.ok(CLIENT.includes('"RTT 已打开"') && CLIENT.includes('"RTT 未打开"'), "状态行两态都在");
  assert.ok(CLIENT.includes("OpenOCD 走 Tcl 快路径") && CLIENT.includes("只做 RTT"), "说明行要讲清两种后端的分工");
  // 数据流：来源进查询参数，选 RTT 时拼成 wave/stream?source=rtt&protocol=…&dt=…。
  assert.ok(
    CLIENT.includes('"wave/stream?source=" + encodeURIComponent(source) + "&protocol="'),
    "流地址按来源拼",
  );
  assert.ok(
    CLIENT.includes('const source = options.source === "rtt" ? "rtt" : options.source === "bt" ? "bt" : options.source === "wifi" ? "wifi" : "serial";'),
    "来源归一成 serial / rtt / bt / wifi",
  );
  assert.ok(CLIENT.includes("source: waveStreamSource(waveCfg),"), "配置里的来源先按 SPP 归一，再传给数据流");
  assert.ok(CLIENT.includes("}, [active, source, protocol, dt]);"), "换来源要重连数据流");
  assert.equal(
    "wave/stream?source=" + encodeURIComponent("rtt") + "&protocol=" + encodeURIComponent("text") + "&dt=" + String(50),
    "wave/stream?source=rtt&protocol=text&dt=50",
    "RTT 来源拼出来的查询串",
  );
  // 装置桩：三条 RTT 路由都要有回执。
  const HOST = readFileSync(new URL("../client-src/harness/host.js", import.meta.url), "utf8");
  assert.ok(HOST.includes('path === "/rtt/start"'), "桩要接住 rtt/start");
  assert.ok(HOST.includes('path === "/rtt/stop"'), "桩要接住 rtt/stop");
  assert.ok(HOST.includes('path === "/rtt/status"'), "桩要接住 rtt/status");
  assert.ok(HOST.includes("opened: true"), "rtt/start 回执带 opened");
});

test("采样参数与三条说明放左栏，底栏只留窗口与绘图控件（S314）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(CLIENT.includes("服务端往面板推数据的间隔，20–1000 ms"), "Δt 的说明在左栏");
  assert.ok(CLIENT.includes("每通道环形缓冲的帧数上限，默认 50000"), "缓冲的说明在左栏");
  assert.ok(CLIENT.includes("画布最多画多少个点（关 / 100 / 500 / 1000）"), "对齐的说明在左栏");
  assert.ok(CLIENT.includes('field(\n            "points",\n            "对齐",'), "对齐控件在采样块里");
  assert.equal(CLIENT.includes('d32-wave-tb-label" }, "Δt"'), false, "底栏不再有 Δt");
  assert.equal(CLIENT.includes('d32-wave-tb-label" }, "缓冲"'), false, "底栏不再有缓冲");
  assert.equal(CLIENT.includes('d32-wave-tb-label" }, "对齐"'), false, "底栏不再有对齐");
});

test("时间轴双滑块、Y 自适应、拖拽平移与 Ctrl/Shift 滚轮缩放（S315）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(CLIENT.includes("const [winFrac, setWinFrac] = useState(null);"), "视窗按占比保存");
  assert.ok(CLIENT.includes("const aimWindow = () => winOfFrac("), "窗口有唯一来源");
  assert.ok(CLIENT.includes("const [autoY, setAutoY] = useState(true);"), "Y 默认自适应");
  assert.ok(CLIENT.includes("if (start.mode === \"l\") {"), "左右两端分别处理");
  assert.ok(CLIENT.includes("if (event.ctrlKey === true) {"), "Ctrl+滚轮走纵轴缩放");
  assert.ok(CLIENT.includes("if (event.shiftKey === true) {"), "Shift+滚轮走横轴缩放");
  assert.ok(CLIENT.includes("/* 普通滚轮：横向滚时间"), "普通滚轮横向滚时间");
  assert.ok(CLIENT.includes("const onPanDown = (event) => {"), "拖拽平移有时间轴分量");
  assert.ok(CLIENT.includes("onDoubleClick: () => setWinFrac({ a: 0, b: 1 })"), "双击轨道回到全部");
  assert.ok(CLIENT.includes('className: "d32-wave-brush"'), "有时间轴双滑块");
  assert.ok(CLIENT.includes('className: "d32-wave-ybar"'), "有纵向位置条（方案 B）");
  assert.ok(CLIENT.includes("yExtentRef.current = { y0: minValue, y1: maxValue };"), "满量程记给位置条");
});

test("绘制按像素列取 min/max，点数不随采样率增长（S318）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(CLIENT.includes("const budget = Math.max(2, Math.round(plotWidth));"), "按像素宽度定预算");
  assert.ok(CLIENT.includes("if (total > budget * 2) {"), "超出预算才降采样");
  assert.ok(CLIENT.includes("window.__waveDraw = {"), "绘制耗时留了可读的口子");
});

test("帧数据不进 React state，画布自己 rAF 读 ref（S319）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(CLIENT.includes("const dataRef = React.useRef({ list: [], version: 0 });"), "帧数据放 ref");
  assert.ok(!CLIENT.includes("setFrames("), "不应再有 setFrames");
  assert.ok(CLIENT.includes("getData: () => dataRef.current,"), "对外给读数据的口");
  assert.ok(CLIENT.includes("const data = typeof dataOf === \"function\" ? dataOf() : null;"), "画布 rAF 里读 ref");
  assert.ok(CLIENT.includes("data.version !== seen"), "按版本号触发重绘");
});

test("视窗缩窄后横轴真的变窄：不再按 2400 行硬截断（S320）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(!CLIENT.includes('if (list.length > 2400) list = list.slice(list.length - 2400);'), "行数硬截断会让任何窗口都变成最近 2400 帧");
  assert.ok(CLIENT.includes("t0 = Number(list[0][0]);"), "横轴仍取窗口首帧");
  assert.ok(CLIENT.includes("if (win !== null && list.length > 2) {"), "窗口切片仍在");
});

test("窗口右端要裁、绘制要 clip，越界采样不许画到轴外（S321）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(CLIENT.includes("if (!(Number.isFinite(t) && t <= win.t1)) {"), "右端按 win.t1 收尾");
  assert.ok(CLIENT.includes("context.rect(padLeft, padTop, plotWidth, plotHeight);"), "绘制前裁到绘图区");
  assert.ok(CLIENT.includes("context.restore();"), "裁完要还原");
});

test("波形画布换成 uPlot 内核，加载失败要退回内置 canvas（S322）", () => {
  const CLIENT = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.match(CLIENT, /function loadUplot\(/u, "要有 uPlot 的加载器");
  assert.ok(CLIENT.includes("uplot/uPlot.iife.min.js"), "加载器要指向 vendor 的单文件");
  assert.ok(CLIENT.includes("uplot/uPlot.min.css"), "样式也要走 /static");
  // setState 收到函数会当 updater 调用，uPlot 构造函数本身是函数，必须包一层。
  assert.ok(CLIENT.includes("setUplotApi(() => api)"), "uPlot 实例不能直接塞进 setState");
  assert.ok(!CLIENT.includes("setUplotApi(api)"), "直接塞会被 React 当 updater 调用");
  // 没有 uPlot、或布局高度还没量出来（< 40px）时，必须退回内置 canvas；
  // 条形图/直方图/频域始终走内置 canvas，uPlot 只负责波形图。
  assert.ok(CLIENT.includes('view.kind === "wave" && uplotApi !== null && size.height >= 40 ? "none" : "block"'), "没有 uPlot、高度未知或非波形图时要显示内置 canvas");
  assert.ok(CLIENT.includes('e("canvas", {'), "要有 canvas 兜底分支");
  assert.ok(CLIENT.includes('view.kind === "wave" && uplotApi !== null && size.height >= 40 ? "block" : "none"'), "uPlot 只显示波形图");
  assert.ok(CLIENT.includes("plot.setSize("), "容器变了要 setSize，不要重建实例");
  assert.ok(CLIENT.includes('className: "d32-wave-uplot"'), "uPlot 的挂载点要一直在（切回 canvas 时也不能塌）");
});

test("脏帧进不了画布：通道数不符、非有限值、时间倒流一律丢弃并计数（S326）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const start = source.indexOf("function sanitizeWaveRows");
  assert.ok(start > 0, "client/client.js 要有 sanitizeWaveRows");
  const end = source.indexOf("function useWaveStream", start);
  const body = source.slice(start, end);
  const fn = new Function(body + "\nreturn sanitizeWaveRows;")();
  const rows = [
    [10, 1, 2],
    [11, 1, 2],
    [12, 1, 2],
    [11.5, 1, 2],
    [13, 1, Number.NaN],
    [14, 1],
    [15, 1, 2],
  ];
  const checked = fn(rows, 2, null);
  assert.equal(checked.kept.length, 4, "只留 4 条干净的（含 15 那条）");
  assert.equal(checked.bad, 2, "非有限值 1 条 + 通道数不符 1 条");
  assert.equal(checked.backwards, 1, "时间倒流 1 条");
  assert.equal(checked.lastT, 15, "游标跟到最后一个被接收的时间");
  /* 通道数还没到（meta 未达）时不能按 0 卡列数，否则整批帧都会被判成脏帧（S327）。 */
  const unknown = fn(rows, 0, null);
  assert.equal(unknown.kept.length, 5, "通道数未知时只按列数<2、非有限、倒流来卡");
  assert.equal(unknown.bad, 1, "只剩非有限值那 1 条");
  assert.equal(unknown.backwards, 1, "时间倒流仍要拦");
  assert.ok(source.includes("dropped: dropped"), "守卫计数要透给工具栏");
  assert.ok(source.includes('" · 丢弃 " + String(props.dropped)'), "工具栏要显示丢弃数");
});

test("meta 早到且 channels=0 时，首帧列数要补上通道数（S358）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const start = source.indexOf("function inferWaveChannels");
  assert.ok(start > 0, "client/client.js 要有 inferWaveChannels");
  const end = source.indexOf("function sanitizeWaveRows", start);
  const body = source.slice(start, end);
  const fn = new Function(body + "\nreturn inferWaveChannels;")();
  assert.equal(fn({ frames: [[1, 10, 9, 8]], channels: 0 }, 0), 3, "按首帧补 3 通道");
  assert.equal(fn({ frames: [[1, 10, 9]], channels: 0 }, 0), 2, "按首帧补 2 通道");
  assert.equal(fn({ frames: [[1, 10, 9]], channels: 0 }, 2), 2, "已知通道数不被单帧改掉");
  assert.equal(fn({ frames: [[1, 10, 9, 8]], channels: 1 }, 1), 3, "已知通道数偏低时按整批列数补高（S417）");
  assert.equal(fn({ frames: [[1, 10, 9, 8]], channels: 0 }, 3), 3, "batch 自带 3 列时不被旧状态压低");
  assert.equal(fn({ frames: [], channels: 7 }, 0), 7, "服务端报的通道数优先");
  assert.equal(fn({ frames: [[1]] }, 0), 0, "只有时间列时不猜通道");
});

test("批处理时要把补到的通道数同步给 React state（S358）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(source.includes("const channelHint = inferWaveChannels(payload, channelsRef.current);"), "batch 要调用补洞");
  assert.ok(source.includes("channelsRef.current = channelHint;"), "补到后要写回 ref");
  assert.ok(source.includes("setChannelCount(channelHint);"), "补到后要更新 state，否则画布仍按 0 通道");
});

test("重连只补增量，不清整段历史（S417）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(source.includes("const sameStream = streamKeyRef.current === streamKey;"), "要区分重连与换源");
  assert.ok(source.includes("&since="), "重连要带 since，服务端只补缺口");
  assert.ok(source.includes("lastTimeRef.current = resumeAt > 0 ? resumeAt : null;"), "重连后游标要接上旧末帧");
  assert.ok(source.includes("if (metaChannels > 0) channelsRef.current = metaChannels;"), "meta=0 不能抹掉已确认的通道数");
  assert.ok(!source.includes("/* 不清空：切走期间服务端一直在采，回来时按末尾时间补齐缺口。 */"), "旧注释不能与实现相反");
});

test("换源/换协议时旧通道数不能留（S358）", () => {
  const source = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(source.includes("channelsRef.current = 0;"), "重建流时通道数要清零");
  assert.ok(source.includes("setChannelCount(0);"), "清零后要同步给画布");
});

test("泵跟着串口走：打开启动、关闭停止，SSE 不再管泵（S328）", () => {
  const api = readFileSync(new URL("../src/engine/web-api.ts", import.meta.url), "utf8");
  const bridge = readFileSync(new URL("../src/engine/wave-bridge.ts", import.meta.url), "utf8");
  assert.ok(api.includes("if (opened.ok) ensureWavePump(env);"), "打开串口后启动泵");
  assert.ok(api.includes("if (closed.ok) stopWavePump();"), "关闭串口后停泵");
  assert.ok(bridge.includes("export function ensureWavePump"), "要有幂等启动");
  assert.ok(bridge.includes("export function stopWavePump"), "要有停止");
  assert.ok(bridge.includes("export function waveSnapshotSince"), "要有按时间补齐");
  assert.ok(bridge.includes("if (timer !== undefined) return;"), "重复启动不能叠定时器");
});

test("切回来按 since 增量补齐：只发缺口，不重发整段历史（S330/S417）", () => {
  const api = readFileSync(new URL("../src/engine/web-api.ts", import.meta.url), "utf8");
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(api.includes('write({ type: "backfill"'), "服务端连上要发 backfill");
  assert.ok(api.includes("waveSnapshotSince(since, streamStatus.capacity || 50000, streamSource)"), "backfill 从 since 开始");
  assert.ok(api.includes("const since = typeof options.since === \"number\""), "流要接收 since");
  assert.ok(client.includes('if (payload.type === "backfill")'), "客户端要认 backfill");
  assert.ok(client.includes("for (let i = firstBackfill; i < clean.length; i += 1) previous.push(clean[i]);"), "并进已有缓冲，不清空");
});

test("波形拖拽在捕获阶段接管，uPlot 盖层不能吞掉选区（S355）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("onPointerDownCapture: onPanDown"), "按下必须在捕获阶段拿到，否则 uPlot 的 u-over 会先 stopPropagation");
  assert.ok(client.includes("onPointerMoveCapture: onPanMove"), "拖动也要在捕获阶段");
  assert.ok(client.includes("target.closest("), "控件上的按下不能触发平移");
  assert.ok(client.includes("}, [frames, frameTick]);"), "缓冲原地追加时 extent 必须靠 frameTick 重算");
});

test("视图状态要能在切页签后恢复，而且不被预设冲掉（S331）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('"dsh-stm32:wave-view:" + String(projectDir)'), "视图状态按工程落盘");
  assert.ok(client.includes('viewStoreKey + ":canvas"'), "滑块与 Y 窗也按工程落盘");
  assert.ok(client.includes("if (presetRef.current === props.windowMs) return;"), "预设只在换了预设时生效");
  assert.ok(client.includes("waveViewRestoredRef"), "恢复要早于落盘");
  assert.ok(!client.includes("wave/lines"), "旧的轮询行通路已删");
  assert.ok(!client.includes("wave/snapshot?"), "旧的 HTTP 补齐已删");
});

test("协议下拉只留短名，括号内容进 tooltip（S333）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const block = client.slice(client.indexOf("const WAVE_PROTOCOLS"), client.indexOf("const WAVE_BAUDS"));
  const labels = block.match(/label: "[^"]*"/gu) ?? [];
  assert.equal(labels.length, 4, "四个协议标签都在");
  for (const item of labels) assert.ok(!item.includes("（"), "标签里不再带括号：" + item);
  const hints = block.match(/shortHint: "[^"]*"/gu) ?? [];
  assert.equal(hints.length, 4, "每项都带短说明");
  assert.ok(client.includes('item.label + (item.shortHint !== undefined ? "（" + item.shortHint + "）" : "")'), "tooltip 首行拼回括号说明");
});

test("采样三项的说明挪进 label 的 tooltip，不再各占一行（S338）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("const field = (key, label, control, hint)"), "field 支持第 4 个参数");
  assert.ok(client.includes("title: hint !== undefined ? hint : null"), "hint 进 label 的 title");
  for (const text of [
    "服务端往面板推数据的间隔",
    "每通道环形缓冲的帧数上限",
    "画布最多画多少个点",
  ]) {
    assert.ok(!client.includes('e("div", { className: "d32-wave-hint" }, "' + text), "这行说明不再单独渲染：" + text);
    assert.ok(client.includes(text), "tooltip 文案还在：" + text);
  }
});

test("波形页能把区间发给对话：取数 + 渲染 + 统计表（S340）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("wave/range?render=1"), "要真的走区间取数并出图");
  assert.ok(client.includes('aria-label": "引用到对话"'), "工具栏要有引用入口（S355）");
  assert.ok(!client.includes('发区间'), "旧的发区间按钮已移除");
  assert.ok(client.includes('callApi("POST", "chat/send"'), "发到主对话");
  assert.ok(client.includes("| 通道 | min | max | mean | rms |"), "带统计表，agent 不用再问");
});

test("通道隐藏、协议筛选与滑块选区都接到了画布上（S341）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function waveCompact(rows, protocol, gapFactor)"), "客户端要有同一份压缩逻辑");
  assert.ok(client.includes('waveCompact(list, String(props.protocol ?? ""))'), "绘制前按当前协议筛行");
  assert.ok(client.includes("plot.setSeries(index + 1, { show: (view.hidden ?? {})[index] !== true })"), "隐藏通道要真的藏起来");
  assert.ok(client.includes("view.hidden, size.width, props.protocol"), "隐藏位与协议都要能触发重画");
  assert.ok(client.includes('"&from=" + String(Math.round(picked.from))'), "发区间要带滑块选区");
  assert.ok(client.includes("图上框选"), "消息里要写明这是选区而不是整窗");
});

test("窗口按压缩后的比例切，原始字节也要有行（S342）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const compact = client.indexOf("const compacted = waveCompact(");
  const frac = client.indexOf("const frac = fracOfWin(win);", compact);
  assert.ok(compact >= 0 && frac > compact, "先压缩、再按比例换算");
  assert.ok(client.includes("viewFrom = c0 + (c1 - c0) * frac.a"), "左界按压缩后的轴换算");
  assert.ok(client.includes("viewTo = c0 + (c1 - c0) * frac.b"), "右界按压缩后的轴换算");
  assert.ok(client.includes('plot.setScale("x", { min: viewFrom, max: viewTo })'), "横轴用换算后的范围");
  const head = client.slice(compact, client.indexOf("plot.setData", compact));
  assert.ok(!head.includes("t >= win.t0"), "压缩后的这段不再用绝对时间切");
});

test("数据流断了要自己重连，行合并也只有一份实现（S343）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function waveMergeLines(previous, fresh, cap)"), "行合并抽成模块级");
  assert.ok((client.match(/waveMergeLines\(/g) || []).length >= 1, "行合并只有一份实现且被调用");
  assert.ok(!client.includes("joined.length > 400 ? joined.slice(joined.length - 400) : joined"), "旧的内联合并已删");
  assert.ok(client.includes("setStatus(\"reconnecting\")"), "断流要有明确状态");
  assert.ok(client.includes("while (alive) {"), "外层要有重连循环");
  assert.ok(client.includes("window.setTimeout(resolve, 800)"), "正常结束 800ms 后重连");
  assert.ok(client.includes("window.setTimeout(resolve, 1500)"), "异常 1.5s 后重连");
});

test("原始字节也要连着流，控制台的行独立定时器刷新（S347）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(!client.includes('if (protocol === "raw") {'), "raw 不许把流关掉");
  assert.ok(client.includes("window.setInterval(flushLines, 300)"), "行要有独立定时器");
  assert.ok(client.includes("const flushLines = () => {"), "行刷新函数存在");
});

test("行队列与帧队列分开：收包只入队，绘制在 rAF 里取（S349）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("frameQueueRef"), "帧队列存在");
  assert.ok(client.includes("drainRef"), "取帧的 rAF 句柄存在");
  assert.ok(client.includes("queue.length > 20000"), "帧队列有上限");
  assert.ok(!client.includes("pendingRef.current = pendingRef.current.concat(incoming)"), "收包不再直接合并");
});

test("自动 Y 用分位数，单点尖峰不该把整段压扁（S351）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const start = client.indexOf("function waveRobustRange(rows, channelCount) {");
  assert.ok(start > 0, "要有稳健范围函数");
  /* 从源码里抠出这个纯函数，直接跑行为（不是断言源码文本）。 */
  let depth = 0;
  let end = start;
  for (let index = client.indexOf("{", start); index < client.length; index += 1) {
    if (client[index] === "{") depth += 1;
    else if (client[index] === "}") {
      depth -= 1;
      if (depth === 0) {
        end = index + 1;
        break;
      }
    }
  }
  const body = client.slice(start, end);
  const factory = new Function(body + "\nreturn waveRobustRange;");
  const robust = factory();

  const rows = [];
  for (let index = 0; index < 600; index += 1) {
    rows.push([index * 5, Math.sin(index / 10), Math.cos(index / 13)]);
  }
  const clean = robust(rows, 2);
  const spiked = rows.map((row, index) => (index === 9 ? [row[0], 45, row[2]] : row));
  const dirty = robust(spiked, 2);
  assert.ok(clean !== null && dirty !== null, "正常数据要给出范围");
  assert.ok(Math.abs(dirty.max - clean.max) < 0.05, "尖峰不该抬高上界");
  assert.ok(Math.abs(dirty.min - clean.min) < 0.05, "尖峰不该压低上界");
  assert.ok(dirty.max - dirty.min < 3, "范围仍在信号量级内");
  assert.ok(dirty.clipped === true, "裁掉尖峰时要标记");
});

test("波形页的滚轮手势也进快捷键表（S352）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('{ keys: "Ctrl + 滚轮"'), "Ctrl+滚轮要有条目");
  assert.ok(client.includes('{ keys: "Shift + 滚轮"'), "Shift+滚轮要有条目");
  assert.ok(client.includes("缩放纵轴") && client.includes("缩放时间轴"), "说明要写清缩哪个轴");
});

test("图上框选后留下选区，点按钮带 from/to 发到对话（S354）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("const [quoteFrac, setQuoteFrac] = React.useState(null);"), "要有框选状态");
  assert.ok(client.includes('className: "d32-wave-quote"'), "选区要画在图上");
  assert.ok(client.includes("引用到对话"), "选区上要有引用按钮");
  assert.ok(client.includes("const visible = winNow !== null ? winNow : extent;"), "按当前可见窗口换算");
  assert.ok(client.includes("const from = quoteRange !== null ? quoteRange.from : visible.t0 + span * q.a;"), "按选区换算起点");
  assert.ok(client.includes("const to = quoteRange !== null ? quoteRange.to : visible.t0 + span * q.b;"), "按选区换算终点");
  assert.ok(client.includes("props.onQuoteRange({ from: from, to: to, origin: extent.t0 })"), "点按钮要把区间和起点交出去");
  assert.ok(client.includes("const sendRangeToChat = async (bounds) =>"), "发送函数要能接收指定区间");
  assert.ok(client.includes("const picked = bounds === undefined || bounds === null ? null : bounds;"), "框选优先于整窗");
  assert.ok(client.includes("图上框选"), "消息里要写明这是框选");
  assert.ok(!client.includes("if (frac !== null && frac.b - frac.a >= 0.005) setWinFrac"), "框选不再顺手改窗口");
});

test("换来源/协议清旧框选，点一下不拖不复活旧选区（S421）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("[props.source, props.protocol]"), "来源/协议变化要清掉旧框选");
  assert.ok(client.includes("source: waveCfg.source"), "画布要拿到当前来源");
  assert.ok(client.includes("quoteFracRef.current = null;"), "按下时清掉旧比例，点一下不拖不复活");
  assert.ok(client.includes("setQuoteFrac(null);\n                setQuoteRange(null);"), "提交后两套选区状态都清");
});

test("引用按钮在图上，选区与鼠标同源，引用后变成可删除的芯片（S355）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("const plotRect = () => {"), "绘图区矩形要有唯一来源");
  assert.ok(client.includes("hostLeft: hostRef.current === null ? 0 : hostRef.current.getBoundingClientRect().left"), "换算要减宿主左边界");
  assert.ok(client.includes('aria-label": "引用到对话"'), "齿轮左边要有引用按钮");
  assert.ok(client.includes('window.dispatchEvent(new CustomEvent("dsh-wave-quote"'), "引用走事件");
  assert.ok(client.includes('window.addEventListener("dsh-wave-quote"'), "对话侧要接引用");
  assert.ok(client.includes('String(item.path).startsWith("wave:")'), "波形芯片不显示 0-0");
  assert.ok(!client.includes('"发区间"'), "发区间按钮已移除");
  assert.ok(!client.includes('"data-on": props.paused === true ? "1" : "0"'), "暂停按钮已移除");
});

test("引用按钮在图上，选区与鼠标同源，引用后变成可删除的芯片（S355）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("const plotRect = () => {"), "绘图区矩形要有唯一来源");
  assert.ok(client.includes("hostLeft: hostRef.current === null ? 0 : hostRef.current.getBoundingClientRect().left"), "换算要减宿主左边界");
  assert.ok(client.includes('aria-label": "引用到对话"'), "齿轮左边要有引用按钮");
  assert.ok(client.includes('window.dispatchEvent(new CustomEvent("dsh-wave-quote"'), "引用走事件");
  assert.ok(client.includes('window.addEventListener("dsh-wave-quote"'), "对话侧要接引用");
  assert.ok(client.includes('String(item.path).startsWith("wave:")'), "波形芯片不显示 0-0");
  assert.ok(!client.includes('"发区间"'), "发区间按钮已移除");
  assert.ok(!client.includes('"data-on": props.paused === true ? "1" : "0"'), "暂停按钮已移除");
});

test("波形引用按钮加芯片并打开对话栏（S356）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("const appendWaveQuote = (from, to, summary, origin, kind) => {"), "引用要落到芯片");
  assert.ok(client.includes("function waveQuoteLabel(origin, from, to)"), "区间标签要转成相对秒");
  assert.ok(client.includes("name: waveQuoteChipLabel(kind, origin, a, b)"), "芯片名称用相对秒，不显示 13 位毫秒");
  assert.ok(client.includes("callApi(\"POST\", \"wave/range?render=1"), "区间取数要 POST，宿主按 POST 校验");
  assert.ok(client.includes("onQuoteRange: (bounds) => void addWaveQuote(bounds)"), "画布回调走加芯片路径");
  assert.ok(client.includes("setRangeNote(\"已加入引用\")"), "加了引用要有可见回执");
  assert.ok(client.includes("const isWave = String(item.path).startsWith(\"wave:\");"), "发送时波形引用不拼 #L0");
  assert.ok(client.includes("focusComposer();"), "加完引用把焦点送回输入框");
});

test("控制台首屏就把已有行铺满，切回页签不重播（S355）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("const initialLines = React.useRef("), "首屏用已有行初始化");
  assert.ok(client.includes("React.useRef(initialLines.current)"), "shown/prev 都从同一份初值起");
});

test("点过引用按钮就直接拖拽框选，不用再按 Shift（S356）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("const [quoteMode, setQuoteMode] = React.useState(false)"), "选区模式要有独立状态");
  assert.ok(client.includes("(event.shiftKey === true || quoteMode === true)"), "Shift 与选区模式都能起框选");
  assert.ok(client.includes("setQuoteMode(false)"), "框选结束要退出选区模式");
  assert.ok(client.includes('disabled: false,'), "引用按钮不能再因为没选区而禁用");
  assert.ok(client.includes('"aria-pressed": quoteMode === true ? "true" : "false"'), "按钮要能看出是否在选区模式");
  assert.ok(client.includes("点一下进入选区模式"), "提示要说明先点再拖");
});

test("数据源与蓝牙模式都用下拉，省出空间（S363）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('value: source,'), "数据源下拉绑定 source");
  assert.ok(client.includes('value: btMode,'), "蓝牙模式下拉绑定 btMode");
  assert.ok(client.includes('e("option", { value: "ble" }, "低功耗（BLE）")'), "模式里有 BLE");
  assert.ok(!client.includes("d32-bt-mode"), "单选按钮已经撤掉");
  assert.ok(client.includes(".d32-wave-select {"), "下拉要有统一宽度样式");
});

test("WiFi 与 RTT 都能作为数据源：参数、连接动作与来源白名单（S364）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('callApi("POST", "wifi/open"'), "要有 WiFi 连接动作");
  assert.ok(client.includes('callApi("GET", "wifi/status")'), "要有 WiFi 状态查询");
  assert.ok(client.includes('e("option", { value: "wifi" }, "WiFi")'), "数据源下拉要有 WiFi");
  assert.ok(
    client.includes('cfg.source === "wifi" ? "wifi" : "serial"'),
    "source 归一化必须认 wifi，否则 WiFi 面板永远回落到串口",
  );
  assert.ok(
    client.includes('options.source === "bt" ? "bt"') && client.includes('patch({ source: "bt", btMode: "ble" })'),
    "BLE 连接后必须切到 bt 流；波形流也必须认 bt，否则数据只进桶不画",
  );
  assert.ok(client.includes("wifiHost"), "要有 WiFi 地址字段");
  assert.ok(client.includes("192.168.4.1"), "默认地址要给模块常见值");
  assert.ok(client.includes('callApi("POST", "rtt/start"'), "RTT 打开走 rtt/start");
  assert.ok(client.includes("只做 RTT"), "RTT 要说明 probe-rs 只做 RTT");
  const api = readFileSync(new URL("../src/engine/web-api.ts", import.meta.url), "utf8");
  assert.ok(api.includes('WEB_API_PREFIX + "/wifi/open"'), "路由要在白名单里");
  assert.ok(api.includes("ensureWavePump"), "WiFi 连接后要把泵拉起来");
});

test("BLE 扫描能列设备，选一个再点连接；扫描路由必须允许 GET（S365）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('callApi("POST", "bluetooth/ble/connect"'), "要有连接动作");
  assert.ok(!client.includes("void linkBle(address)"), "选中设备只记地址，不自动连接");
  assert.ok(client.includes("void linkBle(cfg.bleAddress)"), "点连接按钮才连接");
  assert.ok(client.includes("void unlinkBle()"), "已连接后按钮可断开");
  assert.ok(client.includes("可订阅 "), "连接后要显示可订阅特征");
  const api = readFileSync(new URL("../src/engine/web-api.ts", import.meta.url), "utf8");
  const gate = api.slice(api.indexOf("const dualVerb ="), api.indexOf("if (!dualVerb && needsBody"));
  assert.ok(gate.includes('"/bluetooth/ble/scan"'), "扫描要进 dualVerb，否则 GET 被挡成 405");
  assert.ok(gate.includes('"/bluetooth/ble/scan/status"'), "扫描状态要进 dualVerb，否则轮询被挡成 405");
  assert.ok(api.includes('WEB_API_PREFIX + "/bluetooth/ble/connect"'), "连接路由要登记");
});

test("BLE 没名字的设备要能认出来：按服务判断像不像串口透传（S366）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function bleLooksSerial(uuids)"), "要有服务判定");
  assert.ok(client.includes("0000ffe0"), "HM-10/HC-08 的 FFE0 要认");
  assert.ok(client.includes("function bleDeviceLabel(item)"), "要有设备标签");
  assert.ok(client.includes("· 像串口透传"), "认出来要标在名字后面");
  const api = readFileSync(new URL("../src/engine/web-api.ts", import.meta.url), "utf8");
  const gate = api.slice(api.indexOf("const dualVerb ="), api.indexOf("if (!dualVerb && needsBody"));
  assert.ok(gate.includes('"/bluetooth/devices"'), "已配对蓝牙列表也要允许 GET，否则同样 405");
});

test("调试页三按钮，状态页不再兼职构建（S374）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('{ key: "debug", label: "调试", title: "构建、调试、烧录", icon: "debug" }'), "活动条要有调试项");
  assert.ok(client.includes("function DebugPage(props)"), "要有独立调试页");
  assert.ok(client.includes('activity === "debug"'), "侧栏要能切到调试页");
  assert.ok(client.includes('detail: { cmd: "start" }'), "调试按钮交给 DebugPage 的 start 流程");
  assert.ok(client.includes('id: "build"'), "构建卡收进调试页底部");
  assert.ok(!client.includes("去通道页"), "去通道页按钮已删");
});

test("断点调试面板：工具条、断点、变量、堆栈与监视（S375）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function DebugToolbar(props)"), "编辑器上沿要有调试工具条");
  assert.ok(client.includes("function DebugPage(props)"), "调试页还在");
  assert.ok(client.includes("d32-debug-event"), "工具条与调试页之间用事件通信");
  assert.ok(client.includes('callApi("POST", "debug/eval"'), "面板走 debug/eval 路由");
  assert.ok(client.includes('callApi("POST", "debug/breakpoints"'), "能下断点（走结构化接口）");
  assert.ok(client.includes('gdb(["bt"])'), "能取调用堆栈（CLI bt）");
  assert.ok(client.includes('gdb(["info locals"])'), "能取局部变量（CLI info locals）");
  assert.ok(client.includes('gdb(["info breakpoints"])'), "能列断点（CLI info breakpoints）");
  assert.ok(!client.includes('title: "实时监视"'), "实时监视入口已删除");
  assert.ok(client.includes("与 agent 共用"), "监视表要与 agent 共用");
  assert.ok(!client.includes('label: "监视", title: "变量监视：按表达式读内存里的值"'), "活动条的监视项已并入调试页");
  assert.ok(client.includes('.cm-gutterElement'), "点行号 gutter 能打断点");
});

test("主/副后端可选、clangd 缺失可一键安装（M2/M6）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('callApi("GET", "debug/backends")'), "调试页要拉后端列表");
  assert.ok(client.includes('callApi("POST", "debug/backend"'), "选后端要能保存");
  assert.ok(!client.includes('callApi("POST", "lsp/install"'), "调试页不再显示 clangd 安装（随工具链装）");
  /* S391：这个接口只收 POST；工程仍要随请求带上。 */
  assert.ok(client.includes('callApi("POST", "lsp/status"'), "语言服务状态仍要可查（语义着色 legend）");
  const api = readFileSync(new URL("../src/engine/web-api.ts", import.meta.url), "utf8");
  assert.ok(api.includes('WEB_API_PREFIX + "/debug/backends"') && api.includes('WEB_API_PREFIX + "/lsp/install"'), "两条路由要在白名单里");
  const prs = readFileSync(new URL("../src/engine/probe-rs.ts", import.meta.url), "utf8");
  assert.ok(prs.includes('"attach", "--chip", chip, "--scan-region", "ram"'), "probe-rs 要显式 chip 与扫描区域");
  assert.ok(prs.includes("probe-rs 需要显式芯片名"), "缺 chip 要给出明确原因");
});

test("Ctrl+Shift+I 走 clangd 全文档格式化（S369）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("const formatDocument = () => {"), "要有格式化函数");
  assert.ok(client.includes("textDocument/formatting"), "走标准 LSP 格式化方法");
  assert.ok(client.includes('key: "Mod-Shift-i"'), "快捷键要绑定");
  assert.ok(client.includes("right.from - left.from"), "编辑要倒序应用，否则偏移全错");
});

test("LSP 界面按 VS Code 收尾：菜单键盘、贴边、实时文本、参数提示（S392/S393/S394）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  /* S392：悬停框只顶掉悬停框，不能把右键菜单一起删掉。 */
  assert.ok(client.includes('.d32-lsp-pop:not(.d32-lsp-menu)'), "悬停框的增删都要放过右键菜单");
  /* S393：菜单能用键盘走，且不越出视口。 */
  assert.ok(client.includes('menuBox.setAttribute("role", "menu")'), "菜单要有 role=menu");
  assert.ok(client.includes('event.key === "ArrowDown"') && client.includes('event.key === "ArrowUp"'), "上下键要能选菜单项");
  assert.ok(client.includes("boxRect.left > maxLeft"), "悬停/菜单要贴边夹取");
  assert.ok(client.includes('view.scrollDOM.addEventListener("scroll"'), "滚动要收起悬停框");
  /* S394：参数提示，并且请求要带编辑器里的实时文本（React 状态慢一拍会让 clangd 返回空）。 */
  assert.ok(client.includes('"textDocument/signatureHelp"'), "要有参数提示");
  assert.ok(client.includes("var liveText = props.view && props.view.state"), "LSP 请求要带实时文本");
  assert.ok(client.includes("textOverride"), "ask 要接受实时文本覆盖");
});

test("clangd 补全接进了编辑器（S376）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function completionTypeOf(kind)"), "要有 LSP kind → 图标类型的映射");
  assert.ok(client.includes("function completionOptions(response)"), "要有 result 三种形态的解析");
  assert.ok(client.includes("typeof api.autocompletion === \"function\""), "补全扩展要特性检测后再挂");
  assert.ok(client.includes('key: "Ctrl-Space"'), "要能手动触发补全");
  assert.ok(client.includes('method: "textDocument/completion"'), "走标准 LSP 补全方法");
  assert.ok(client.includes("validFor: /^[A-Za-z0-9_]*$/u"), "补全要声明有效前缀，避免每键重算");
});

test("跨文件重命名：先改当前文件，其余文件弹确认再保存（S378）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function lspWorkspaceFiles(result)"), "要能按文件分组 WorkspaceEdit");
  assert.ok(client.includes("function lspApplyOtherFiles(ctx)"), "其它文件要弹确认");
  assert.ok(client.includes('callApi("POST", "lsp/apply-workspace-edit"'), "确认后要请求保存接口");
  assert.ok(client.includes("重命名会同时修改 "), "确认框要说清会改几个文件");
  assert.ok(client.includes('"已保存 " + written.length + " 个文件'), "保存后要回显文件数");
  const api = readFileSync(new URL("../src/engine/web-api.ts", import.meta.url), "utf8");
  assert.ok(api.includes('"/lsp/apply-workspace-edit"'), "路由要在白名单里");
});

test("查引用面板要真的弹出来：props 摊平 + 逐层取 result（S379）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('if (typeof base.ask !== "function" && base.current !== null && typeof base.current === "object") base = base.current;'), "安装方两种包装都要认");
  assert.ok(client.includes("return { ok: true, result: lspResultOf(body)"), "lspAsk 复用逐层取 result");
  assert.ok(client.includes('showRefs: (list) => setLspRefs(list)'), "面板状态要接到编辑器");
  assert.ok(client.includes(".d32-lsp-refs"), "面板要有自己的样式钩子");
  assert.ok(client.includes('"查找所有引用", "Shift+Alt+F12", "references-all"'), "菜单项要指向 references-all");
});

test("SVD 外设树、条件断点与观察点都接进了调试页（S380）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('callApi("POST", "svd/tree", { projectDir: projectDir })'), "要请求 SVD 树（接口收 POST）");
  assert.ok(client.includes('title: "外设树"'), "调试页要有外设树分区");
  assert.ok(client.includes("const readSvdRegister = React.useCallback(async (per, reg) => {"), "寄存器展开即读");
  assert.ok(client.includes("const readSvdPeripheral = React.useCallback(async (per) => {"), "展开外设一次读完");
  assert.ok(client.includes('gdb(["x/1xw 0x"'), "按地址读寄存器");
  assert.ok(client.includes("d32-bp-cond"), "条件断点输入框");
  assert.ok(client.includes("d32-bp-hit"), "命中次数输入框");
  assert.ok(client.includes('action: "watch"'), "观察点按钮");
  const api = readFileSync(new URL("../src/engine/web-api.ts", import.meta.url), "utf8");
  assert.ok(api.includes('"condition", "hitcount", "enable", "watch"'), "服务端要认这些动作");
  assert.ok(api.includes("调试会话正在进行：RTT"), "RTT 与调试要互斥提示");
  assert.ok(api.includes("RTT 正在占用探针"), "反过来也要提示");
  assert.ok(api.includes("idleTtlMs: 5 * 60_000, hardTtlMs: 12 * 60 * 60_000"), "面板调试会话租约已加长");
  assert.ok(api.includes('debugSessions.stop("面板烧录前自动关闭")'), "烧录前服务端也会收调试");
});

test("悬停框要不透明并按代码块排版（S381）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("background-color: var(--d32-raise"), "悬停框要有不透明底色");
  assert.ok(client.includes("d32-lsp-code"), "代码块要单独排版");
  assert.ok(!client.includes('node.textContent = String(text).slice(0, 4000)'), "不再整段当纯文本塞");
});

test("悬停不按 Ctrl，停住 0.5 秒才出框（S382/S383）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(!client.includes("if (event.ctrlKey !== true) return;"), "悬停不再要求 Ctrl");
  assert.ok(!client.includes("d32-lsp-pop-hint" + String.fromCharCode(34)), "悬停框底部那行小字已去掉（S385）");
  assert.ok(client.includes("showHover(cx, cy);") && client.includes("}, event.ctrlKey === true ? 100 : 500);"), "停住 1 秒才触发");
  assert.ok(client.includes("Math.abs(cx - hoverAnchor.x) <= 6"), "挪动超过 6px 要重新计时");
});

test("LSP 跳转与提示分家（S385）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function lspSamePath(a, b)"), "要能比较绝对路径与工程相对路径");
  assert.ok(client.includes('"d32-reveal-line"'), "要能把光标定位到目标行");
  assert.ok(client.includes("note: notify"), "「没找到」走轻提示，不能盖掉编辑器");
  assert.ok(/note:s*(message) => setFailure/u.test(client) === false, "禁止再把提示写成内核故障");
});

test("悬停/右键/跳转的三处互斥与路径归一（S386）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('document.addEventListener("contextmenu", cancelHover, true)'), "右键用文档捕获收悬停");
  assert.ok(client.includes('if (document.querySelector(".d32-lsp-menu") !== null) return;'), "悬停定时器里二次确认菜单没开");
  assert.ok(client.includes("if (hoverResult === null ||"), "空白处悬停不渲染");
  assert.ok(client.includes('const root = String(projectDir).replace(/\\\\/gu, "/").replace(/\\/+$/u, "");'), "openFile 内部按工程根归一");
  assert.ok(client.includes("setOpen((prev) => (prev.indexOf(rel) >= 0 ? prev : prev.concat([rel])));"), "归一后的相对路径查页签");
});

test("S395：snippet 落文本、引用内联 Peek、同符号高亮、代码动作灯泡", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  // 结构：本轮的五个入口都在
  assert.ok(client.includes("function lspPlainSnippet(text)"), "snippet 要能转纯文本");
  assert.ok(client.includes("function lspOffsetOf(doc, position)"), "LSP 位置要能换算成文档偏移");
  assert.ok(client.includes("function lspMarkExtension(api)"), "装饰层要单独成工厂");
  assert.ok(client.includes("function lspPeekReferences(props, items, anchor)"), "引用要能内联 Peek");
  assert.ok(client.includes("function apiPayload(response)"), "接口载荷要能逐层取");
  assert.ok(client.includes("StateEffect.appendConfig.of(marks.field)"), "装饰层要动态追加，不改建视图");
  assert.ok(client.includes("d32-lsp-occurrence"), "同符号高亮样式");
  assert.ok(client.includes("d32-lsp-occurrence-write"), "写访问要区分颜色");
  assert.ok(client.includes("d32-lsp-bulb"), "代码动作灯泡样式");
  assert.ok(client.includes("data-keep"), "悬停框要能被鼠标进入后留住");
  assert.ok(client.includes("setTimeout(run, 180)"), "悬停收框要延迟，给鼠标移进去的时间");
  // 入口语义按 VS Code 分家：转到引用=Peek，查找所有引用=侧栏
  assert.ok(client.includes("lspReferencesTo(p, function (list) { lspPeekReferences(p, list, peekAnchor); });"), "右键「转到引用」走 Peek");
  assert.ok(client.includes("lspReferencesTo(peekView, function (list) { lspPeekReferences(peekView, list, peekHead); });"), "Shift+F12 走 Peek");
  assert.ok(client.includes("event.key === \"F12\" && event.shiftKey === true && event.altKey === true"), "Shift+Alt+F12 留给侧栏");
  // clangd 的快速修复把编辑放在 action.arguments 上，不认它点了没反应
  assert.ok(client.includes("Array.isArray(action.arguments)"), "要认 clangd.applyFix 的顶层 arguments");
  assert.ok(client.includes('callApi("GET", "lsp/diagnostics?projectDir="'), "做代码动作前要取当前行诊断");
  assert.ok(client.includes('lspAsk(p, "textDocument/documentHighlight"'), "同符号高亮走标准方法");
  assert.ok(client.includes('lspAsk(p, "textDocument/codeAction"'), "代码动作走标准方法");
  // 行为：把三个纯函数从源码里取出来直接跑（测的是真正会发出去的那份实现）
  const grab = (name) => {
    const start = client.indexOf("function " + name + "(");
    assert.ok(start >= 0, name + " 必须在 client.js 里");
    // 函数体内的正则里有花括号，不能用花括号配对；顶层函数的收尾是行首的 }。
    const end = client.indexOf("\n}\n", start);
    assert.ok(end > start, name + " 要有顶层收尾");
    return client.slice(start, end + 2);
  };
  const lspPlainSnippet = new Function("return (" + grab("lspPlainSnippet") + ")")();
  assert.equal(lspPlainSnippet("printf(${1:%s}\\n$0)"), "printf(%s\\n)", "带默认值的占位符取默认值");
  assert.equal(lspPlainSnippet("foo$1bar"), "foobar", "编号占位符删掉");
  assert.equal(lspPlainSnippet("cost\\$1"), "cost$1", "转义的 $ 要还原");
  const lspRelPathOf = new Function("return (" + grab("lspRelPathOf") + ")")();
  const bs = String.fromCharCode(92);
  assert.equal(lspRelPathOf("D:/p", "D:" + bs + "p" + bs + "Core" + bs + "Src" + bs + "main.c"), "Core/Src/main.c");
  assert.equal(lspRelPathOf("D:/P", "d:/p/Core/Src/main.c"), "Core/Src/main.c", "大小写不同也要认");
  assert.equal(lspRelPathOf("D:/p", "E:/other/x.c"), "E:/other/x.c", "工程外路径原样返回");
  const lspOffsetOf = new Function("return (" + grab("lspOffsetOf") + ")")();
  const doc = { lines: 2, line: (n) => (n === 1 ? { from: 0, length: 5 } : { from: 6, length: 7 }) };
  assert.equal(lspOffsetOf(doc, { line: 1, character: 2 }), 8);
  assert.equal(lspOffsetOf(doc, { line: 9, character: 99 }), 13, "越界要夹住，不能把 dispatch 打崩");
  assert.equal(lspOffsetOf(doc, undefined), -1);
  const apiPayload = new Function("return (" + grab("apiPayload") + ")")();
  assert.deepEqual(apiPayload({ ok: true, value: { ok: true, file: { lines: [] } } }).file, { lines: [] });
  assert.deepEqual(apiPayload({ ok: true, data: { diagnostics: [] } }).diagnostics, []);
  assert.deepEqual(apiPayload({ ok: true, value: { ok: true, files: [], skipped: [] } }).files, []);
});

test("S396：内联 Peek 挂在 body 上，叉号不被会话栏盖住", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes(".d32-lsp-peek { position: fixed; z-index: 800;"), "Peek 要固定定位并高于会话栏");
  assert.ok(client.includes("document.body.appendChild(box);"), "Peek 不能放在编辑器 host 里（会被裁剪/遮挡）");
  assert.ok(client.includes("var closeBox = function () {"), "关闭要集中到一个函数（只剩 ×/Esc 两个入口）");
  assert.ok(client.includes("window.innerHeight - 312"), "纵向要按视口夹取");
});

test("S397：Peek 点引用不关框、只在 ×/Esc 关；预览有语法高亮且可滚动", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("S397：VS Code 的 Peek 点引用只跳转、不关框"), "点引用只跳转");
  assert.ok(!client.includes("selected = index;\n      closeBox();"), "点引用不能顺手关掉 Peek");
  assert.ok(!client.includes('document.addEventListener("mousedown", outside, true)'), "点外面不关（只有 ×/Esc）");
  assert.ok(!client.includes('view.scrollDOM.addEventListener("scroll", closeBox'), "滚动编辑器也不关");
  assert.ok(client.includes("code.innerHTML = rows.length > 0"), "预览要按高亮后的 HTML 渲染");
  for (const cls of ["d32-syn-kw", "d32-syn-type", "d32-syn-fn", "d32-syn-str", "d32-syn-num", "d32-syn-com", "d32-syn-pp"]) {
    assert.ok(client.includes(cls), "要有语法着色类：" + cls);
  }
  // 行为：把高亮器从源码里取出来跑
  const grab = (name) => {
    const start = client.indexOf("function " + name + "(");
    assert.ok(start >= 0, name + " 必须在 client.js 里");
    const end = client.indexOf("\n}\n", start);
    assert.ok(end > start, name + " 要有顶层收尾");
    return client.slice(start, end + 2);
  };
  const constStart = client.indexOf("var LSP_C_KEYWORDS");
  const fnStart = client.indexOf("function lspEscapeHtml");
  assert.ok(constStart >= 0 && fnStart > constStart, "关键字表与高亮函数要挨着");
  const src = client.slice(constStart, fnStart) + grab("lspEscapeHtml") + grab("lspCommentStateAt") + grab("lspHighlightCLine");
  const lspHighlightCLine = new Function(src + "; return lspHighlightCLine;")();
  const plain = lspHighlightCLine("int x = 42; // note", { inComment: false });
  assert.ok(plain.html.includes('class="d32-syn-type">int'), "类型要着色");
  assert.ok(plain.html.includes('class="d32-syn-num">42'), "数字要着色");
  assert.ok(plain.html.includes('class="d32-syn-com">// note'), "行注释要着色");
  assert.equal(plain.inComment, false);
  const open = lspHighlightCLine("/* start", { inComment: false });
  assert.equal(open.inComment, true, "未闭合块注释要延续到下一行");
  const close = lspHighlightCLine(" end */ int y;", open);
  assert.ok(close.html.includes('class="d32-syn-type">int'), "注释结束后要恢复正常着色");
  assert.equal(close.inComment, false);
  const pp = lspHighlightCLine("#include <stdio.h>", { inComment: false });
  assert.ok(pp.html.includes('class="d32-syn-pp">#include &lt;stdio.h&gt;'), "预处理行要转义并着色");
  const fnCall = lspHighlightCLine("HAL_Delay(1);", { inComment: false });
  assert.ok(fnCall.html.includes('class="d32-syn-fn">HAL_Delay'), "函数调用要着色");
});

test("S398：语义着色、codeAction/resolve、悬停快捷入口与补全详情卡片", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const host = readFileSync(new URL("../src/engine/lsp-client.ts", import.meta.url), "utf8");
  const api = readFileSync(new URL("../src/engine/web-api.ts", import.meta.url), "utf8");
  assert.ok(host.includes("semanticTokens\\/(?:full|range)"), "宿主放行 semanticTokens/full");
  assert.ok(host.includes("codeAction\\/resolve"), "宿主放行 codeAction/resolve（顶层方法，无 textDocument/ 前缀）");
  assert.ok(host.includes("semanticTokensLegend"), "宿主把 legend 暴露给面板");
  assert.ok(api.includes("capabilities: lspServerCapabilities(projectDir)"), "/lsp/status 要带 capabilities");
  assert.ok(client.includes('lspAsk(p, "textDocument/semanticTokens/full"'), "面板请求语义 token");
  assert.ok(client.includes('lspAsk(p, "codeAction/resolve", action)'), "没有 edit 时走 resolve");
  assert.ok(client.includes("d32-lsp-hover-actions"), "悬停框要有快捷入口");
  assert.ok(client.includes("lspReferencesTo(props, function (list) { lspPeekReferences(props, list, coords); }, coords)"), "悬停里查引用要按悬停位置");
  assert.ok(client.includes(".cm-tooltip.cm-completionInfo { max-height: 200px; overflow: auto;"), "补全详情卡片定高可滚动");
  const grab = (name) => {
    const start = client.indexOf("function " + name + "(");
    assert.ok(start >= 0, name + " 必须在 client.js 里");
    const end = client.indexOf("\n}\n", start);
    assert.ok(end > start, name + " 要有顶层收尾");
    return client.slice(start, end + 2);
  };
  const decode = new Function(grab("decodeSemanticTokens") + grab("lspSemanticClasses") + "; return { decodeSemanticTokens, lspSemanticClasses };")();
  const legend = { tokenTypes: ["variable", "function", "type"], tokenModifiers: ["declaration", "deprecated", "static"] };
  const tokens = decode.decodeSemanticTokens([0, 0, 5, 0, 0, 0, 6, 4, 1, 0, 2, 2, 3, 2, 2], legend);
  assert.deepEqual(tokens, [
    { line: 0, start: 0, length: 5, type: "variable", modifiers: [] },
    { line: 0, start: 6, length: 4, type: "function", modifiers: [] },
    { line: 2, start: 2, length: 3, type: "type", modifiers: ["deprecated"] },
  ]);
  assert.equal(decode.lspSemanticClasses({ type: "variable", modifiers: ["deprecated", "static"] }), "d32-sem d32-sem-variable d32-sem-deprecated d32-sem-static");
  assert.equal(decode.lspSemanticClasses({ type: "function", modifiers: [] }), "d32-sem d32-sem-function");
});

test("S399：补全浮层用深色工作台配色（压过 CM6 浅色 base theme）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("div.cm-tooltip.cm-tooltip-above, div.cm-tooltip.cm-tooltip-below"), "要用 div + 位置类提高特异性");
  assert.ok(client.includes("div.cm-tooltip.cm-tooltip-autocomplete > ul { background: var(--d32-raise)"), "列表底色跟随 DSH 令牌");
  assert.ok(client.includes("li[aria-selected] { background: var(--d32-sel);"), "选中行跟随 DSH 选中色");
  assert.ok(client.includes("max-width: 540px"), "浮层要限宽");
  assert.ok(client.includes("min-height: 22px"), "行高对齐 VS Code");
});

test("S400：gdb 断点/栈/变量/停住位置解析", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const grab = (name) => {
    const start = client.indexOf("function " + name + "(");
    assert.ok(start >= 0, name + " 必须在 client.js 里");
    const end = client.indexOf("\n}\n", start);
    assert.ok(end > start, name + " 要有顶层收尾");
    return client.slice(start, end + 2);
  };
  const api = new Function(
    grab("parseBreakpointTable") + grab("parseStackFrames") + grab("parseVariables") + grab("parseStopped") +
      "; return { parseBreakpointTable, parseStackFrames, parseVariables, parseStopped };",
  )();
  const bps = api.parseBreakpointTable([
    "Num     Type           Disp Enb Address    What",
    "1       breakpoint     keep y   0x08000c4e in main at Core/Src/main.c:62",
    "\tstop only if i==5",
    "\tbreakpoint already hit 3 times",
    "2       hw watchpoint  keep y              g_work_loops",
    "\tignore next 2 hits",
    "3       breakpoint     keep n   0x08000d22 in loop at Core/Src/main.c:120",
  ].join("\n"));
  assert.equal(bps.length, 3);
  assert.deepEqual(
    { num: bps[0].num, enabled: bps[0].enabled, file: bps[0].file, line: bps[0].line, condition: bps[0].condition, hits: bps[0].hits },
    { num: 1, enabled: true, file: "Core/Src/main.c", line: 62, condition: "i==5", hits: 3 },
  );
  assert.equal(bps[1].type, "hw watchpoint");
  assert.equal(bps[1].expr, "g_work_loops");
  assert.equal(bps[1].hitIgnore, 2);
  assert.equal(bps[2].enabled, false);

  const frames = api.parseStackFrames('^done,stack=[frame={level="0",addr="0x1",func="main",file="Core/Src/main.c",line="143"},frame={level="1",func="HAL_GPIO_TogglePin",file="Drivers/stm32f1xx_hal_gpio.c",line="210"}]');
  assert.equal(frames.length, 2);
  assert.deepEqual(frames[0], { level: 0, func: "main", file: "Core/Src/main.c", line: 143, loc: "Core/Src/main.c:143" });
  const cliFrames = api.parseStackFrames("#0  0x08000c4e in main () at Core/Src/main.c:143\n#1  0x08000a10 in HAL_GPIO_TogglePin () at Drivers/x.c:210");
  assert.equal(cliFrames.length, 2);
  assert.equal(cliFrames[1].func, "HAL_GPIO_TogglePin");

  const vars = api.parseVariables('^done,locals=[{name="i",value="5"},{name="g_work_loops",value="18"}]');
  assert.deepEqual(vars, [{ name: "i", value: "5" }, { name: "g_work_loops", value: "18" }]);
  assert.deepEqual(api.parseVariables("i = 5\ntx = 0x20000000"), [{ name: "i", value: "5" }, { name: "tx", value: "0x20000000" }]);

  const stopMi = api.parseStopped('^running\n*stopped,reason="end-stepping-range",frame={func="main",file="Core/Src/main.c",line="144"}');
  assert.deepEqual(stopMi, { reason: "end-stepping-range", file: "Core/Src/main.c", line: 144, func: "main" });
  const stopCli = api.parseStopped("Breakpoint 1, main () at Core/Src/main.c:62");
  assert.equal(stopCli.file, "Core/Src/main.c");
  assert.equal(stopCli.line, 62);
  assert.equal(stopCli.func, "main");
});

test("S400：断点行号槽/当前行/状态栏接线", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("api.gutterLineClass.compute([gutterField]"), "断点与当前行要合并成一个 gutter facet（combine 是后者覆盖前者）");
  assert.ok(!client.includes("gutterLineClass.of(self)"), "of(self) 会让行号槽消失");
  assert.ok(client.includes("d32-bp-dot"), "断点红点");
  assert.ok(client.includes("d32-dbg-current"), "当前停住行");
  assert.ok(client.includes("d32-debug-breakpoints"), "面板把断点行推给编辑器");
  assert.ok(client.includes("d32-debug-location"), "停住位置推给编辑器");
  assert.ok(client.includes('event.key !== "F9"'), "F9 切换断点");
  assert.ok(client.includes('btn("停止", "stop", "debug-stop"'), "工具栏要有停止");
  assert.ok(client.includes("e(DebugSessionHeader, {"), "侧栏会话头显示状态");
  assert.ok(client.includes("status: status"), "状态从 DebugPage 传入会话头");
  assert.ok(client.includes("d32-bp-edit"), "断点行要能就地改条件和命中次数");
  assert.ok(client.includes("saveBreakpoint(row.num, bpEdit.condition"), "保存走 condition/hitcount API");
  assert.ok(client.includes('window.dispatchEvent(new CustomEvent("d32-debug-event", { detail: { cmd: "start" } }))'), "调试按钮开会话后自动跑到 main 并刷新");

  const grab = (name) => {
    const start = client.indexOf("function " + name + "(");
    assert.ok(start >= 0, name + " 必须在 client.js 里");
    const end = client.indexOf("\n}\n", start);
    return client.slice(start, end + 2);
  };
  const regApi = new Function(grab("parseRegisterNames") + grab("parseRegisterValues") + "; return { parseRegisterNames, parseRegisterValues };")();
  const names = regApi.parseRegisterNames('^done,names=["r0","r1","sp","lr","pc","xpsr"]');
  assert.deepEqual(names, ["r0", "r1", "sp", "lr", "pc", "xpsr"]);
  const values = regApi.parseRegisterValues('^done,register-values=[{number="0",value="0x1"},{number="13",value="0x20001000"}]');
  assert.deepEqual(values, [{ number: 0, value: "0x1" }, { number: 13, value: "0x20001000" }]);
  assert.ok(client.includes('title: "寄存器"'), "要显示寄存器");
  const regList = new Function(grab("parseRegisterList") + "; return parseRegisterList;")();
  const realRegs = regList("r0             0x3d6391c0          1029935552\nsp             0x20004ee0          0x20004ee0\npc             0x8003bfe           0x8003bfe <wave_sample+286>\nxPSR           0x21000000          553648128");
  assert.deepEqual(realRegs.slice(0, 3), [{ name: "r0", value: "0x3d6391c0" }, { name: "sp", value: "0x20004ee0" }, { name: "pc", value: "0x8003bfe" }]);
  assert.ok(!client.includes("语言服务（clangd）"), "调试页不该再显示 clangd 安装状态");
});


test("S402：调试停住/跳转把执行行滚到视口中央，跨文件换正文后重放", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function d32CenterEditorLine(view, api, lineNumber)"), "要有统一的居中滚动助手");
  assert.ok(client.includes('api.EditorView.scrollIntoView(pos, { y: "center" })'), "用 CM6 的 scrollIntoView 居中");
  assert.ok(client.includes("d32CenterEditorLine(view, api, Number(detail.line))"), "停住位置走居中滚动");
  assert.ok(client.includes("d32CenterEditorLine(view, api, n)"), "调用堆栈/引用跳转也走居中滚动");
  assert.equal(client.includes("block.top - view.scrollDOM.clientHeight / 2"), false, "旧的最小滚动算法已删");
  assert.ok(client.includes("const pending = window.__d32DebugLocation;"), "跨文件换正文后要重放停住位置");
  assert.ok(client.includes('window.dispatchEvent(new CustomEvent("d32-debug-location", { detail: pending }))'), "重放走同一个定位事件");
  assert.ok(client.includes("entries.sort(function (a, b) { return a.from - b.from; })"), "断点与当前行必须一起按位置排序");
  assert.ok(client.includes("entries.forEach(function (entry) { builder.add(entry.from, entry.from, entry.marker); })"), "排序后再写 RangeSetBuilder");
  assert.equal(client.includes("builder.add(line.from, line.from"), false, "不能先加断点再加当前行，否则当前行在断点上方会抛排序错误");
});


test("S402：当前行在断点上方时 gutter 标记仍按位置排序（回归）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const start = client.indexOf("function debugMarkExtension(api) {");
  assert.ok(start >= 0, "debugMarkExtension 必须在 client.js 里");
  const end = client.indexOf("\n}\n", start);
  assert.ok(end > start, "debugMarkExtension 要有顶层收尾");
  const factory = new Function(client.slice(start, end + 3) + "; return debugMarkExtension;")();
  class GutterMarker {}
  const makeEffect = () => {
    const type = {};
    type.of = (value) => ({ is: (other) => other === type, value });
    return type;
  };
  class RangeSetBuilder {
    constructor() { this.lastFrom = -1; this.ranges = []; }
    add(from, to, marker) {
      if (from < this.lastFrom) throw new Error("Ranges must be added sorted by from position");
      this.lastFrom = from;
      this.ranges.push({ from, to, marker });
    }
    finish() { return this.ranges; }
  }
  const api = {
    StateEffect: { define: makeEffect },
    StateField: { define: (spec) => spec },
    GutterMarker,
    gutterLineClass: { compute: (deps, fn) => ({ compute: fn }) },
    RangeSetBuilder,
    Decoration: { none: null, set: (ranges) => ({ ranges }), line: () => ({ range: (from) => ({ from }) }) },
  };
  const marks = factory(api);
  const gutterField = marks.bpField[0];
  const provider = marks.bpField[1];
  const doc = { lines: 707, line: (number) => ({ from: number * 100, number }) };
  const state = { doc, field: (field) => (field === gutterField ? { bps: [{ line: 214, enabled: true }], current: 190 } : null) };
  const ranges = provider.compute(state);
  assert.deepEqual(ranges.map((range) => range.from), [19000, 21400], "当前行 190 必须排在断点 214 前面");
  assert.equal(ranges[0].marker.elementClass, "d32-dbg-arrow", "190 是当前行箭头");
  assert.equal(ranges[1].marker.elementClass, "d32-bp-dot", "214 是断点红点");
});


test("S403：工程外调试文件按绝对路径只读打开，不再报打不开", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function d32IsExternalPath(path)"), "要有工程外路径判断");
  assert.ok(client.includes('(isExternal ? "&external=1" : "")'), "外部文件带 external=1 读");
  assert.ok(client.includes("api.EditorState.readOnly.of(props.readOnly === true)"), "外部文件编辑器只读");
  assert.ok(client.includes("api.EditorView.editable.of(props.readOnly !== true)"), "外部文件不可编辑");
  assert.ok(client.includes("工程外文件只读，不能保存"), "保存前端拦截");
  assert.ok(client.includes("readOnly: files.readOnly === true"), "页签状态把只读传给编辑器");
  assert.ok(client.includes("源码不在本机"), "外部源码缺失时开只读占位，而不是拒绝");
  const normStart = client.indexOf("function d32NormPath(text) {");
  const normEnd = client.indexOf("\n}\n", normStart);
  const extStart = client.indexOf("function d32IsExternalPath(path) {");
  const extEnd = client.indexOf("\n}\n", extStart);
  assert.ok(normStart >= 0 && normEnd > normStart && extStart >= 0 && extEnd > extStart, "两个路径函数都要能提取");
  const factory = new Function(
    client.slice(normStart, normEnd + 3) + client.slice(extStart, extEnd + 3) + "; return { d32IsExternalPath };",
  )();
  assert.equal(factory.d32IsExternalPath("D:/W/B/src/gcc-16.2.0/libgcc/config/arm/ieee754-sf.S"), true);
  assert.equal(factory.d32IsExternalPath("D:\\W\\B\\src\\gcc-16.2.0\\libgcc\\config\\arm\\ieee754-sf.S"), true);
  assert.equal(factory.d32IsExternalPath("/usr/include/stdint.h"), true);
  assert.equal(factory.d32IsExternalPath("Core/Src/main.c"), false);
  assert.equal(factory.d32IsExternalPath("Drivers/STM32F1xx_HAL_Driver/Src/stm32f1xx_hal_uart.c"), false);
});


test("S404：切到别的文件时，旧的调试位置不再把页签拽回去", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(
    client.includes("if (lastLocation && d32SamePath(lastLocation.file, getFile())) locate(lastLocation);"),
    "编辑器重建时只对同一文件补定位",
  );
  assert.ok(!client.includes("if (window.__d32DebugLocation) locate(window.__d32DebugLocation);"), "不再无条件重放旧位置");
});


test("S405：步入只停在工程代码，工程外调用按步过处理", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function d32InsideProject(path, projectDir)"), "要有工程内判断");
  assert.ok(!client.includes("debugAllowExternal"), "不再提供进入工程外的开关");
  assert.ok(client.includes('if (cmd === "stepIn") {'), "步入统一走工程内判断");
  assert.ok(client.includes('skipped === "" ? label : "步过"'), "工程外调用在状态栏按步过显示");
  assert.ok(client.includes("（工程外调用）"), "状态栏说明这是工程外调用");
  assert.ok(client.includes("gdb([control.stepOut])"), "停到工程外时用 finish 相当于步过");
  const normStart = client.indexOf("function d32NormPath(text) {");
  const normEnd = client.indexOf("\n}\n", normStart);
  const extStart = client.indexOf("function d32IsExternalPath(path) {");
  const extEnd = client.indexOf("\n}\n", extStart);
  const inStart = client.indexOf("function d32InsideProject(path, projectDir) {");
  const inEnd = client.indexOf("\n}\n", inStart);
  assert.ok(normStart >= 0 && extStart >= 0 && inStart >= 0 && normEnd > normStart && extEnd > extStart && inEnd > inStart);
  const factory = new Function(
    client.slice(normStart, normEnd + 3) + client.slice(extStart, extEnd + 3) + client.slice(inStart, inEnd + 3) + "; return { d32InsideProject };",
  )();
  assert.equal(factory.d32InsideProject("D:/JingYu/program/Core/Src/main.c", "D:/JingYu/program"), true);
  assert.equal(factory.d32InsideProject("D:/JingYu/program2/Core/Src/main.c", "D:/JingYu/program"), false, "前缀相同的兄弟目录不算工程内");
  assert.equal(factory.d32InsideProject("D:/W/B/src/gcc-16.2.0/libgcc/config/arm/ieee754-sf.S", "D:/JingYu/program"), false);
  assert.equal(factory.d32InsideProject("Core/Src/main.c", "D:/JingYu/program"), true, "相对路径按工程内处理");
});


test("S406：调试状态移到侧栏，工具栏按钮不再被文字长度推动", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function DebugSessionHeader(props)"), "会话头要有独立组件");
  assert.ok(client.includes("e(DebugSessionHeader, {"), "会话头渲染在调试侧栏");
  assert.ok(!client.includes('className: "d32-debug-status"'), "工具栏不再渲染状态文字");
  assert.ok(!client.includes('e("span", { key: "st", className: "d32-debug-status"'), "工具栏里没有状态 span");
});

test("S407：点行号槽用 lineBlockAtHeight 定位，能直接切换断点", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const start = client.indexOf('view.dom.addEventListener("mousedown", function (event) {');
  assert.ok(start >= 0, "要监听行号槽 mousedown");
  const end = client.indexOf("}, true);", start);
  const block = client.slice(start, end);
  assert.ok(block.includes("view.lineBlockAtHeight(event.clientY - view.documentTop)"), "行号槽按 y 换算行块（posAtCoords 在正文外取不到位置）");
  assert.equal(block.includes("view.posAtCoords"), false, "行号槽不能再用 posAtCoords（注释里的说明不算）");
  assert.ok(block.includes("event.button !== 0"), "只响应左键");
  assert.ok(client.includes('cursor: pointer'), "行号槽要有可点击手型");
  assert.ok(block.includes('cmd: "toggleBreak"'), "点行号槽切换断点");
});

test("S408：重开页面后断点表先拉回，点同一行是切换而不是重复添加", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("React.useEffect(() => { refreshBps(); }, [refreshBps]);"), "调试页挂载时先同步已有断点");
  assert.ok(client.includes('const current = await gdb(["info breakpoints"]);'), "切换断点前向 gdb 查当前表");
  assert.ok(client.includes("const rows = current.ok ? parseBreakpointTable(current.text) : gdbBpsRef.current;"), "以 gdb 当前表为准");
  assert.ok(client.includes('const found = rows.find((row) => row.line === line && d32SamePath(row.file || row.loc, file));'), "找到同位置断点就删");
  assert.equal(client.includes("const found = bps.find((row) => row.line === line"), false, "不能再依赖可能过期的 bps");
});

test("S409：没开会话时点行号槽先记本地断点，开会话后自动应用", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function mergeDebugBreakpoints(gdbRows, pending)"), "要有 gdb 断点与本地待应用断点的合并");
  assert.ok(client.includes('"dsh-stm32.debug.pending.v1:" + projectDir'), "待应用断点按工程持久化");
  assert.ok(client.includes("if (sessionActiveRef.current !== true)"), "没开会话走本地断点分支");
  assert.ok(client.includes("pending.push({ file: file, line: line, enabled: true });"), "点行号槽先记本地断点");
  assert.ok(client.includes("const applyPending = React.useCallback(async () => {"), "开会话后要有应用待办断点的动作");
  assert.ok(client.includes("void applyPending();"), "会话变为 active 时自动应用");
  assert.ok(client.includes("待应用"), "断点列表要标出还未交给 gdb 的断点");
  assert.ok(client.includes('key: row.pending === true ? "p:" + row.file + ":" + row.line : row.num'), "待应用断点行要有稳定 key");
});

test("S410：没有断点时，开始调试默认复位跑到 main", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("const runToMain = async () => {"), "要有从 main 开始的逻辑");
  assert.ok(client.includes('gdb(["monitor reset halt", "tbreak main", "continue"])'), "复位后用临时断点停在 main");
  assert.ok(client.includes("const hadPending = pendingRef.current.length > 0;"), "先看有没有待应用断点");
  assert.ok(client.includes('window.dispatchEvent(new CustomEvent("d32-debug-event", { detail: { cmd: "start" } }))'), "构建卡片里的调试按钮必须走 start 事件");
  const startIndex = client.indexOf('if (cmd === "start")');
  const stopIndex = client.indexOf('if (cmd === "stop")', startIndex);
  const startBlock = client.slice(startIndex, stopIndex);
  assert.ok(/if \(!hadPending && gdbBpsRef\.current\.length === 0\) \{\s*void runToMain\(\);\s*return;/.test(startBlock), "没有断点才自动跑到 main");
  assert.ok(
    startBlock.indexOf("void runToMain();") < startBlock.indexOf("void refreshScopes();"),
    "要先跑到 main 再刷新全局量；刷新 80 个 print 排在前面会把停在 Reset_Handler 的时间拖长",
  );
  assert.ok(client.includes('"已停在 main · "'), "状态行要说明停在 main");
});

test("工程根下的固件目录：调试页按 /files 解析出的 rootDir 取相对路径", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('const [rootDir, setRootDir] = useState("");'), "useFiles 要保存解析后的程序目录");
  assert.ok(client.includes('setRootDir(res.value.projectDir)'), "从 /files 的 projectDir 字段取程序目录");
  assert.ok(client.includes("rootDir: rootDir,"), "useFiles 要把 rootDir 暴露出去");
  assert.ok(
    client.includes('e(DebugPage, { key: "debug-page", projectDir: (typeof files.rootDir === "string" && files.rootDir !== "" ? files.rootDir : projectDir) })'),
    "调试页用程序目录，停止位置才能相对 Core/Src/main.c 而不是 program/Core/Src/main.c",
  );
});

test("S416：断点异步命中轮询、执行行跟随、外设寄存器批量读取（VS Code 调试体验）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const api = readFileSync(new URL("../src/engine/web-api.ts", import.meta.url), "utf8");
  const session = readFileSync(new URL("../src/engine/debug-session.ts", import.meta.url), "utf8");
  assert.ok(client.includes("setInterval(poll, 500)"), "调试会话 500 ms 轮询停止状态，不能只靠 5 s 的对齐");
  assert.ok(client.includes("const stop = value.stop;"), "读取服务端 stop 快照");
  assert.ok(client.includes("stopHandlerRef.current(stop.stop)"), "异步命中断点要交给统一定位逻辑");
  assert.ok(client.includes("if (answer && answer.stopState && answer.stopState.running === true) return null;"), "目标在跑时不能把回答当停住（否则会补发 bt 把目标打断）");
  assert.ok(client.includes("let fresh = stopped !== null;"), "继续运行没有停住结果时不能刷新面板（refresh 会让服务端先 interrupt）");
  assert.ok(client.includes("if (targetRunningRef.current === true) return;"), "refreshStopViews 在目标运行中要直接跳过");
  assert.ok(client.includes("if (/目标已继续运行|未命中断点|运行中/u.test(String(text ?? \"\"))) return null;"), "运行提示文本不能再补 bt");
  assert.ok(client.includes("const handleStop = React.useCallback((stop) => {"), "停止处理要发 d32-debug-location 并刷新面板");
  assert.ok(client.includes("d32-debug-location"), "停住位置仍推给编辑器");
  assert.ok(client.includes("const gdbSections = React.useCallback(async (parts) => {"), "核心数据合成一次 eval");
  assert.ok(client.includes("python exec("), "全局量优先一次 Python 求值");
  assert.ok(client.includes("parseGdbMemoryWords(result.text)"), "外设寄存器一次读整段内存");
  assert.ok(client.includes("x/\" + String(count) + \"xw 0x\""), "批量 x/Nxw 读法");
  assert.ok(api.includes("stop: debugSessions.stopState()"), "/debug 返回异步停止快照");
  assert.ok(api.includes("stopState: debugSessions.stopState()"), "/debug/eval 返回停止快照");
  assert.ok(session.includes("stopState(): MiStopState"), "DebugSessionManager 暴露停止快照");
  assert.ok(session.includes('if (/^(?:interrupt|pause)$/iu.test(normalized))'), "F6 暂停走 ensureHalted 而不是把 interrupt 当 console 命令");
  assert.ok(client.includes('window.addEventListener("d32-debug-running", onRunning)'), "工具条要监听运行/停止状态");
  assert.ok(client.includes('running === true\n            ? btn("暂停", "pause", "debug-pause", "F6", false)\n            : btn("继续", "continue", "debug-continue", "F5", false)'), "继续/暂停合成一个按状态切换的按钮（VS Code 工具栏）");
  assert.ok(client.includes('runningRef.current ? ["pause", "暂停"] : ["continue", "继续"]'), "F5 随运行状态切换继续/暂停");

  const grab = (name) => {
    const start = client.indexOf("function " + name + "(");
    assert.ok(start >= 0, name + " 必须在 client.js 里");
    const end = client.indexOf("\n  }\n", start);
    assert.ok(end > start, name + " 结束位置");
    return client.slice(start, end + 4);
  };
  const wordsApi = new Function(grab("parseGdbMemoryWords") + "; return parseGdbMemoryWords;")();
  const words = wordsApi("0x40007000:\t0x00002000\t0x00000000\n0x40007008:\t0xdeadbeef\nCannot access memory at address 0x40007000");
  assert.equal(words.get(0x40007000), "0x00002000");
  assert.equal(words.get(0x40007004), "0x00000000");
  assert.equal(words.get(0x40007008), "0xdeadbeef");
  assert.equal(words.size, 3, "错误行不能把地址当成寄存器值");
});

test("S417：文件栏是 VS Code 式工程目录树（工程根 + 子目录层级 + 文件夹先于文件）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const start = client.indexOf("function buildProjectTree(");
  const marker = "\n    }\n";
  const end = client.indexOf(marker, start);
  assert.ok(start >= 0 && end > start, "buildProjectTree 必须在 client.js 里");
  const buildProjectTree = new Function(client.slice(start, end + marker.length) + "; return buildProjectTree;")();
  const tree = buildProjectTree([
    { path: "Core/Src/main.c" },
    { path: "CMakeLists.txt" },
    { path: "cmake/stm32cubemx/CMakeLists.txt" },
    { path: "Core/Inc/main.h" },
    { path: "Core/Src/stm32f1xx_it.c" },
  ]);
  assert.deepEqual(tree.files.map((item) => item.path), ["CMakeLists.txt"], "根目录文件不能散落成第二个根分组");
  assert.deepEqual(tree.dirs.map((dir) => dir.name), ["cmake", "Core"], "子目录按名称排序，目录在前");
  assert.deepEqual(tree.dirs[0].dirs.map((dir) => dir.name), ["stm32cubemx"]);
  assert.deepEqual(tree.dirs[1].dirs.map((dir) => dir.name), ["Inc", "Src"]);
  assert.deepEqual(tree.dirs[1].dirs[1].files.map((item) => item.path), ["Core/Src/main.c", "Core/Src/stm32f1xx_it.c"]);
  assert.ok(client.includes('icon(open ? "folder-opened" : "folder",'), "目录用文件夹图标");
  assert.ok(client.includes('renderDir(tree, 0, "root", rootName, rootPath)'), "工程根作为一个可折叠的根节点");
  assert.ok(client.includes('rootDir: files.rootDir'), "标题要显示服务端解析出的工程目录名");
  assert.ok(!client.includes('"（工程根目录）"'), "根文件不再单独塞进（工程根目录）分组");
});

test("S418：文件栏支持资源管理器式新建/重命名/删除文件与文件夹，空文件夹也显示", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const start = client.indexOf("function buildProjectTree(");
  const marker = "\n    }\n";
  const end = client.indexOf(marker, start);
  assert.ok(start >= 0 && end > start, "buildProjectTree 必须在 client.js 里");
  const buildProjectTree = new Function(client.slice(start, end + marker.length) + "; return buildProjectTree;")();
  const tree = buildProjectTree([], ["Empty", "Core/Generated"]);
  assert.deepEqual(tree.dirs.map((dir) => dir.name), ["Core", "Empty"], "空文件夹也要进树");
  assert.equal(tree.dirs[0].dirs[0].name, "Generated");
  assert.equal(tree.dirs[1].files.length, 0);
  assert.ok(client.includes("buildProjectTree(files, dirs)"), "目录清单也要并入树");
  assert.ok(client.includes('className: "d32-pane-actions"'), "资源管理器标题栏放新建与刷新按钮");
  assert.ok(client.includes('fileTreeActions.current.newFile()'), "标题栏新建文件按钮");
  assert.ok(client.includes('fileTreeActions.current.newFolder()'), "标题栏新建文件夹按钮");
  assert.ok(client.includes('fileTreeActions.current.refresh()'), "标题栏刷新按钮");
  assert.ok(client.includes('className: "d32-tree-actions"'), "每个文件夹行有悬停操作");
  assert.ok(client.includes('rowAction("新建文件", "new-file", "file")'), "文件夹行悬停新建文件");
  assert.ok(client.includes('rowAction("新建文件夹", "new-folder", "dir")'), "文件夹行悬停新建文件夹");
  assert.ok(client.includes(".d32-tree-folder:hover .d32-tree-actions, .d32-tree-folder:focus-within .d32-tree-actions { visibility: visible; }"), "悬停或聚焦时显示操作按钮");
  assert.ok(client.includes('className: "d32-tree-menu"'), "右键菜单");
  assert.ok(client.includes('onContextMenu: (event) => openMenu'), "文件和目录都要能右键");
  assert.ok(client.includes('menuItem("重命名", "edit"'), "重命名菜单项");
  assert.ok(client.includes('menuItem("删除", "trash"'), "删除菜单项");
  assert.ok(client.includes('className: "d32-tree-input"'), "行内名称输入框");
  assert.ok(client.includes('"files/op?projectDir="'), "写操作走 /files/op");
  assert.ok(client.includes('action: kind === "dir" ? "createDir" : "createFile"'), "新建文件与文件夹分别提交");
  assert.ok(client.includes('action: "rename"'), "重命名提交");
  assert.ok(client.includes('action: "delete"'), "删除提交");
  assert.ok(client.includes('window.confirm(lines.join("\\n"))'), "删除前确认并提示未保存改动");
  assert.ok(client.includes("const affected = (oldPath) => oldPath === op.path || (op.kind === \"dir\" && oldPath.startsWith(op.path + \"/\"));"), "删除目录时要清掉其下所有页签");
  assert.ok(client.includes("window.__d32DebugOpened.forEach((oldPath) => next.add(mapOne(oldPath)));"), "重命名同步调试打开集合");
});

test("S419：工程下拉可以选择本机文件夹（弹窗浏览 /folders + 自定义当前工程项）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function DirectoryPickerModal("), "文件夹选择弹窗组件");
  assert.ok(client.includes('callApi("GET", "folders"'), "弹窗通过 /folders 浏览子目录");
  assert.ok(client.includes('"选择文件夹…"'), "工程下拉末尾有选择文件夹入口");
  assert.ok(client.includes("setDirPickerOpen(true)"), "选中选择项后打开弹窗，不直接改工程");
  assert.ok(client.includes('"选择当前文件夹"'), "确认选择当前文件夹");
  assert.ok(client.includes("const customProject ="), "选中的非工作区工程也要在下拉里显示");
  assert.ok(client.includes("dir: currentProject,"), "自定义选项的值就是选中的目录");
});

test("S420：选择文件夹直接弹系统原生选择框，失败时才退回面板目录浏览", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('callApi("POST", "folders/pick"'), "直接请求系统文件夹选择器");
  assert.ok(client.includes("void pickProjectFolder();"), "选中选择项后直接弹原生对话框");
  assert.ok(client.includes('title: folderPickBusy'), "等待对话框时禁用工程下拉并提示");
  assert.ok(client.includes("pick.canceled === true"), "取消选择不改当前工程");
  assert.ok(client.includes('folderPickBusy ? "选择文件夹…（等待系统对话框）" : "选择文件夹…"'), "等待状态文案");
  assert.ok(client.includes("setDirPickerOpen(true);"), "原生对话框不可用时保留回退");
});

test("S421：文件栏右键菜单在文件资源管理器中显示文件/文件夹", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('menuItem("在文件资源管理器中显示", "link-external"'), "右键菜单入口");
  assert.ok(client.includes("onReveal: files.revealEntry"), "文件树接到 useFiles 的 revealEntry");
  assert.ok(client.includes("const revealEntry = useCallback("), "useFiles 提供 revealEntry");
  assert.ok(client.includes('action: "reveal"'), "提交 reveal 动作");
  assert.ok(client.includes('"已在文件资源管理器中打开工程目录"'), "工程根定位提示");
  assert.ok(client.includes('"已在文件资源管理器中显示 " + reveal.path'), "文件/文件夹定位提示");
});

test("S422：诊断浮层使用调试台深色主题，不再吃 CM6 的浅色默认样式", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("div.cm-tooltip > ul.cm-tooltip-lint"), "诊断列表背景走 DSH 变量");
  assert.ok(client.includes("ul.cm-tooltip-lint .cm-diagnostic-error"), "错误级别左边框颜色");
  assert.ok(client.includes("ul.cm-tooltip-lint .cm-diagnosticText"), "诊断文字颜色");
  assert.ok(client.includes("background: var(--d32-panel)"), "深色/浅色两套主题都适配");
});

test("S423：文件栏行悬停高亮不被行内透明背景覆盖", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const start = client.indexOf("const rowStyle = (depth) => ({");
  const end = client.indexOf("});", start);
  assert.ok(start >= 0 && end > start, "rowStyle 定义存在");
  const rowStyle = client.slice(start, end);
  assert.equal(rowStyle.includes('background: "transparent"'), false, "行内背景会覆盖 hover 样式");
  assert.equal(rowStyle.includes('color: "var(--d32-text)"'), false, "行内颜色会覆盖选中文字颜色");
  assert.ok(client.includes(".d32-file:hover, .d32-group:hover, .d32-tree-folder:hover"), "文件、目录与工程根行都能悬停高亮");
  assert.ok(client.includes(".d32-file:focus-visible, .d32-tree-folder:focus-visible"), "键盘聚焦也有可见反馈");
});

test("S411：SVD 寄存器读取后按位域解码，不再只显示原始地址行", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("const fields = {};"), "读取后要按字段拆位");
  assert.ok(client.includes("fields[String(field.name)] = (numeric >>> offset) & mask;"), "每个位域单独存值");
  assert.ok(client.includes('"0x" + numeric.toString(16).toUpperCase().padStart(8, "0")'), "值显示成 8 位十六进制");
  assert.ok(client.includes("svdFieldValue(per, reg, field)"), "位域值贴在寄存器下面显示");
});

test("S412：eval 空输出回退 message；会话到期后状态行不再停在已暂停", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("text: output.trim() === \"\" ? message : output"), "output 为空时用 message 说明原因");
  assert.ok(client.includes("const wasActive = sessionActiveRef.current === true;"), "轮询要记住上一拍是否 active");
  assert.ok(client.includes('const text = "会话已结束（探针空闲）";'), "会话自己结束时要更新状态行");
  assert.ok(client.includes("const keep = mergeDebugBreakpoints(gdbBpsRef.current, pendingRef.current);"), "会话自己结束时把 gdb 断点转成待应用");
});

test("S413：SVD 展开外设后寄存器紧跟在该外设下面，空外设也有说明", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("...(svd.tree.peripherals ?? []).reduce((nodes, per) => {"), "按外设逐个拼节点");
  assert.equal(client.includes('mono("寄存器（前 40 个）"'), false, "去掉多余的「寄存器（前 40 个）」标题");
  assert.ok(client.includes('mono("（这个外设没有寄存器）", "none-" + per.name)'), "没有寄存器的外设要明确提示");
  assert.ok(client.includes("svdValueOf(per, reg)"), "读值留在当前外设块里");
});

test("S414：选中寄存器的位域和读取按钮紧跟该寄存器行", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("if (svd.reg !== reg.name) return;"), "寄存器没有选中就不插详情");
  assert.ok(client.includes("const opening = svd.reg !== reg.name;"), "展开寄存器时顺手读取");
  assert.ok(client.includes('key: "f-" + key'), "位域紧跟在选中寄存器之后");
  assert.equal(client.includes("const reg = registers.find((item) => item.name === svd.reg);"), false, "详情直接用当前 reg，不跳到列表末尾再查");
});

test("S415：调试栏按 VS Code 排：会话头、变量/监视/堆栈/断点与置顶构建", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function DebugSessionHeader(props)"), "顶部会话头");
  assert.ok(client.includes("e(DebugSessionHeader, {"), "会话头挂在调试侧栏");
  const vars = client.indexOf('id: "vars"');
  const watch = client.indexOf('id: "watch"');
  const stack = client.indexOf('id: "stack"');
  const bps = client.indexOf('id: "bps"');
  const svd = client.indexOf('id: "svd"');
  const build = client.indexOf('id: "build"');
  assert.ok(build > 0 && build < vars && vars < watch && watch < stack && stack < bps && bps < svd, "构建卡置顶，其余按 VS Code 顺序排");
  assert.ok(!client.includes('title: "调试控制台"') && !client.includes('id: "live"'), "实时监视与调试控制台已删除");
  assert.ok(client.includes("title: \"构建与烧录\", icon: \"tools\", defaultOpen: false"), "构建卡默认收起");
  assert.ok(client.includes("report.samples"), "监视采样兼容 samples 形状");
  assert.ok(client.includes("toggleVar"), "变量支持一层展开");
  assert.ok(client.includes("const displayVarValue = (raw) =>"), "char 数组按 C 字符串显示");
  assert.ok(client.includes("const nul = quoted[1].search"), "char 数组在 NUL 处截断");
  assert.ok(client.includes('callApi("POST", "debug/touch"'), "调试页会心跳续租");
  assert.ok(client.includes('path === "flash"') && client.includes('await callApi("POST", "debug/stop", {});'), "烧录前自动收调试");
  assert.ok(!client.includes("三个动作都记进时间线") && !client.includes("已按芯片裁剪"), "两个小字已删除");
  assert.ok(client.includes("setBpAdding(false)"), "添加断点后收起输入行");
  assert.ok(client.includes("onContextMenu"), "断点行支持右键菜单");
  assert.ok(client.includes("d32-dbg-menu"), "右键菜单有样式钩子");
});

test("S366：SPP 走 serial 桶，BLE 有连接/断开按钮", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function waveStreamSource("), "SPP 的来源要单独归一");
  assert.ok(client.includes('return source === "bt" && cfg?.btMode !== "ble" ? "serial" : source;'), "SPP 映射到 serial 桶");
  assert.ok(client.includes("source: waveStreamSource(waveCfg)"), "波形流用归一后的来源");
  assert.ok(client.includes('"bluetooth/ble/disconnect"'), "断开走真实接口");
  assert.ok(client.includes('callApi("GET", "bluetooth/ble/status")'), "刷新后回收 BLE 连接状态");
  assert.ok(client.includes("const unlinkBle = async () =>"), "有断开函数");
  assert.ok(client.includes('key: "bt-port-row"'), "SPP 有打开/关闭行");
  assert.ok(client.includes('onClick: openSerial, title: "按当前参数打开蓝牙虚拟串口"'), "SPP 复用串口打开");
  assert.ok(client.includes('bleLink.ok === true ? "断开" : "连接"'), "BLE 按钮在连接与断开之间切换");
  assert.ok(client.includes('onChange: (event) => patch({ bleAddress: String(event.target.value) })'), "选设备只记地址，不自动连接");
  assert.ok(client.includes("disabled: bleLink.ok === true || bleLink.busy === true"), "已连接或连接中禁用设备下拉");
});

test("S424：画布是独立的左侧活动视图，流程画布、节点库、连线与实时曲线齐备", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('{ key: "canvas", label: "画布", title: "流程画布：变量节点、运算、曲线与 CSV"'), "左侧活动条有画布按钮");
  assert.ok(client.includes('? "画布"') && client.includes('className: "d32-canvas-head-title" }, "流程画布"'), "画布页标题与流程画布头部同步改名");
  assert.ok(client.includes("function FlowSidebar(props)"), "有流程侧栏");
  assert.ok(client.includes("function CanvasPage(props)"), "有 Monitor 工作区");
  assert.ok(client.includes("function useMonitor(projectDir, flowOptions)"), "有独立轮询钩子");
  assert.ok(client.includes("function useFlow(projectDir)"), "有流程状态与持久化钩子");
  assert.ok(client.includes("function evaluateFlow(flow, samples, image)"), "有流程求值器");
  assert.ok(client.includes("function FlowNodeCard(props)"), "有流程节点组件");
  assert.ok(client.includes("function FlowInspector(props)"), "有节点属性面板");
  assert.ok(client.includes("function flowValidate(flow, image)"), "有运行前流程校验");
  assert.ok(client.includes('callApi("GET", "monitor/symbols?projectDir="'), "解析 ELF 变量表");
  assert.ok(client.includes('callApi("GET", "monitor/state"'), "增量拉取采样");
  assert.ok(client.includes('callApi("POST", "monitor/start"'), "开始采集走真实后端");
  assert.ok(client.includes("function exportCanvasCsv("), "支持导出 CSV");
  assert.ok(client.includes('className: "d32-flow-canvas"'), "流程画布有独立样式钩子");
  assert.ok(client.includes('className: "d32-flow-edge"'), "连接线有样式钩子");
  assert.ok(client.includes('className: "d32-flow-node"'), "流程节点有样式钩子");
  assert.ok(client.includes('activity === "canvas"'), "编辑器区域有画布分支");
});

test("S425：Monitor 增加探针配置、ELF 配置与变量组配置节点", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('label: "探针配置"'), "有探针配置节点");
  assert.ok(client.includes('label: "ELF 配置"'), "有 ELF 配置节点");
  assert.ok(client.includes('label: "变量组"'), "有变量组配置节点");
  assert.ok(client.includes("FLOW_CONFIG_TYPES"), "配置节点单列一组");
  assert.ok(client.includes("function flowGroupVariables(flow)"), "变量组变量读取");
  assert.ok(client.includes("function flowMonitorConfig(flow)"), "流程配置提取");
  assert.ok(client.includes('&elfPath=" + encodeURIComponent(elfPath)'), "解析 ELF 时可指定路径");
  assert.ok(client.includes('...(useElfPath === "" ? {} : { elfPath: useElfPath })'), "启动 Monitor 时传入 ELF 路径");
  assert.ok(client.includes('...(useConfigFile === "" ? {} : { configFile: useConfigFile })'), "启动 Monitor 时传入 OpenOCD 配置");
  assert.ok(client.includes('...(useAdapterSpeed > 0 ? { adapterSpeed: useAdapterSpeed } : {})'), "启动 Monitor 时传入适配器速率");
  assert.ok(client.includes("变量节点「"), "变量组缺少变量时给出明确提示");
  assert.ok(client.includes("d32-flow-node-badge"), "配置节点有配置标记");
});

test("S426：Monitor 支持触发、快照、多核访问端口与探针连接测试", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('triggerMode: triggerMode'), "变量组保存触发方式");
  assert.ok(client.includes('triggerThreshold: Number.isFinite(threshold) ? threshold : 0'), "变量组保存触发阈值");
  assert.ok(client.includes('mode: source.mode === "snapshot" ? "snapshot" : "direct"'), "变量组保存采集模式");
  assert.ok(client.includes("上升沿：前值 < 阈值且当前值 ≥ 阈值"), "触发边沿语义有说明");
  assert.ok(client.includes("快照读取会在每次采样时短暂 halt 目标"), "快照模式说明");
  assert.ok(client.includes('accessPort: Number.isInteger(port) && port >= 0 && port <= 255 ? port : 0'), "探针保存访问端口");
  assert.ok(client.includes('targetName'), "探针保存目标核名称");
  assert.ok(client.includes('monitor/probe-test'), "探针连接测试接口");
  assert.ok(client.includes('testProbe: testProbe'), "useMonitor 暴露连接测试");
});

test("S427：流程画布支持空白拖拽平移与滚轮缩放", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("const FLOW_ZOOM_MIN = 0.1;"), "无限画布滚轮缩放下限");
  assert.ok(client.includes("const FLOW_ZOOM_MAX = 4;"), "无限画布滚轮缩放上限");
  assert.ok(client.includes("const [view, setView] = useState({ x: 0, y: 0, scale: 1 });"), "画布视图状态");
  assert.ok(client.includes("const beginPan = (event) =>"), "空白拖拽平移入口");
  assert.ok(client.includes('node.addEventListener("wheel", onWheel, { passive: false });'), "空白滚轮缩放监听");
  assert.ok(client.includes('"data-panning": panning ? "1" : "0"'), "平移中状态标记");
  assert.ok(client.includes('"data-flow-zoom": String(Math.round(view.scale * 100))'), "缩放百分比标记");
  assert.ok(client.includes('transform: "translate(" + view.x + "px, " + view.y + "px) scale(" + view.scale + ")"'), "画布变换");
  assert.ok(client.includes("return { x: (clientX - rect.left - view.x) / scale, y: (clientY - rect.top - view.y) / scale };"), "按当前视图平移与缩放换算世界坐标");
  assert.ok(!client.includes("FLOW_WORLD"), "画布不再依赖固定世界边界");
  assert.ok(client.includes("(moveEvent.clientX - origin.x) / dragScale"), "缩放后的节点拖拽步长");
  assert.ok(client.includes("/* 节点、连线与工具栏按钮都响应滚轮缩放；只跳过可输入控件，避免与数值/文本选择滚动冲突。"), "滚轮缩放应覆盖节点、连线与工具栏按钮区域");
  const flowWheel = client.slice(client.indexOf("/* 节点、连线与工具栏按钮都响应滚轮缩放"), client.indexOf("node.addEventListener(\"wheel\", onWheel"));
  assert.ok(!flowWheel.includes(".d32-flow-node") && !flowWheel.includes(".d32-flow-edge-hit"), "滚轮缩放不应跳过节点/连线");
  assert.ok(flowWheel.includes('target.closest("input, select, textarea") !== null') && !flowWheel.includes('closest("button, input, select, textarea")'), "按钮不阻断滚轮：点击整理后指针仍停在工具栏按钮上时缩放也必须生效");
});

test("S428：Monitor 触发配置支持电平/保持/超时/连续/预触发与当前值、触发标记", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('e("option", { value: "high" }, "高电平触发（≥ 阈值）")'), "高电平触发选项");
  assert.ok(client.includes('e("option", { value: "low" }, "低电平触发（≤ 阈值）")'), "低电平触发选项");
  assert.ok(client.includes('e("option", { value: "continuous" }, "连续触发（条件复位后重新等待）")'), "连续触发选项");
  assert.ok(client.includes('"预触发样本数"'), "预触发样本数字段");
  assert.ok(client.includes('"保持时间 (ms)"'), "触发保持时间字段");
  assert.ok(client.includes('"触发超时 (ms)"'), "触发超时字段");
  assert.ok(client.includes("当前触发变量值："), "等待触发时显示当前值");
  assert.ok(client.includes('key: "trigger-marker"'), "实时曲线绘制触发标记");
  assert.ok(client.includes("trigger.timedOut === true"), "界面识别触发超时状态");
  assert.ok(client.includes("preTriggerSamples: triggerPreSamples"), "预触发配置透传到后端");
  assert.ok(client.includes("holdMs: triggerHoldMs"), "保持时间透传到后端");
  assert.ok(client.includes("timeoutMs: triggerTimeoutMs"), "触发超时透传到后端");
});

test("S429：Monitor 界面展示重连中状态与错误分类建议", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("status.reconnecting === true"), "侧栏识别重连中状态");
  assert.ok(client.includes("monitor.status.reconnecting === true"), "标题栏识别重连中状态");
  assert.ok(client.includes('"重连中"'), "重连中状态文本");
  assert.ok(client.includes("monitor.status.errorAdvice"), "展示错误建议");
  assert.ok(client.includes('"建议：" + monitor.status.errorAdvice'), "错误建议前缀");
  assert.ok(client.includes("monitor.status.note"), "展示后端状态提示");
});

test("S430：Monitor 变量检查器支持写入变量与确认提示", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('callApi("POST", "monitor/write", { variable, value })'), "调用 monitor/write API");
  assert.ok(client.includes("writeVariable: writeVariable"), "useMonitor 暴露写入方法");
  assert.ok(client.includes('"写入变量值"'), "变量写入输入框");
  assert.ok(client.includes("写入期间会短暂暂停目标并立即恢复"), "写入前确认提示");
  assert.ok(client.includes("Flash/系统存储拒绝写入"), "写地址限制说明");
  assert.ok(client.includes("只允许写标量变量与 RAM 地址"), "标量/RAM 提示");
});

test("S431：画布页已移除 Monitor 记录与回放界面及客户端调用", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  for (const text of ["记录与回放", "开始记录", "停止回放", "导出 JSON", "monitor/record/start", "monitor/record/stop", "monitor/recordings?projectDir=", "monitor/recording?projectDir="]) {
    assert.ok(!client.includes(text), "画布页不再包含记录回放入口：" + text);
  }
  for (const helper of ["useMonitorRecording", "flowReplayBinding", "monitorRecordingCsvText", "monitorRecordingJsonText", "downloadMonitorRecording"]) {
    assert.ok(!client.includes(helper), "客户端不再保留记录回放实现：" + helper);
  }
  assert.ok(!client.includes("recording: monitorRecording"), "Monitor 页面不再接收记录回放状态");
});

test("S432：Monitor 监视表与仪表盘视图（含网格布局与插入流程）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function CanvasTableView(props)"), "监视表组件");
  assert.ok(client.includes("function CanvasDashboardView(props)"), "仪表盘组件");
  assert.ok(client.includes('"监视表"'), "监视表视图入口");
  assert.ok(client.includes('"仪表盘"'), "仪表盘视图入口");
  assert.ok(client.includes("当前值") && client.includes("变化") && client.includes("地址") && client.includes("类型"), "监视表列");
  assert.ok(client.includes("d32-dash-switch"), "开关组件");
  assert.ok(client.includes("d32-dash-progress-bar"), "进度条组件");
  assert.ok(client.includes("canvasDashboardLayoutKey") && client.includes("dsh-stm32:monitor-dashboard-layout:"), "网格布局按工程保存");
  assert.ok(client.includes("canvasDashboardGridKey") && client.includes("dsh-stm32:monitor-dashboard-grid:"), "网格行列数按工程保存");
  assert.ok(client.includes("readCanvasDashboardLayout") && client.includes("writeCanvasDashboardLayout"), "读取/保存卡片格子位置与跨度");
  assert.ok(client.includes("clampCanvasDashboardPlacement") && client.includes("colSpan") && client.includes("rowSpan"), "格子坐标与跨度");
  assert.ok(client.includes("gridColumn:") && client.includes("gridRow:"), "卡片按 CSS 网格定位");
  assert.ok(client.includes("onPointerDown: startMove") && client.includes("onPointerDown: startResize"), "拖动移动与右下角调整大小");
  assert.ok(client.includes('className: "d32-dash-resize"'), "调整大小手柄");
  assert.ok(client.includes('"插入到仪表盘"') && client.includes("[data-flow-node]"), "流程节点右键菜单插入仪表盘");
  assert.ok(client.includes("startPlacement") && client.includes('className: "d32-dash-mini-grid"') && client.includes('className: "d32-dash-mini-occupied"') && client.includes('className: "d32-dash-place-box"'), "缩略网格框选格子放置");
  assert.ok(client.includes("CANVAS_DASHBOARD_DEFAULT_GRID") && client.includes("cols: 12") && client.includes("rows: 8"), "默认网格 12x8");
  assert.ok(client.includes("重置布局"), "重置布局按钮");
  assert.ok(client.includes("table: {") && client.includes('label: "监视表"'), "监视表节点");
  assert.ok(client.includes("e(CanvasTableView, { symbols: Array.isArray(props.symbols) ? props.symbols : [], samples: Array.isArray(props.samples) ? props.samples : [], hiddenVariables: Array.isArray(node.config?.hiddenVariables) ? node.config.hiddenVariables : [] })"), "监视表节点接入采样，并把显示隐藏偏好传给表格");
  assert.ok(!client.includes('["table", "监视表"]'), "不再有独立监视表页面");
});

test("S441：Monitor 监视表增加最小/最大/平均/RMS 统计列", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function monitorSampleStats(values)"), "统计口径集中在一个纯函数里");
  assert.ok(client.includes('["变量", "当前值", "变化", "最小", "最大", "平均", "RMS", "地址", "类型", "原始字节"]'), "监视表头要有统计列");
  assert.ok(client.includes("monitorSampleStats(samples.map((sample) => monitorSampleNumber(sample.values?.[symbol.id])))"), "统计基于当前缓冲区样本");
  assert.ok(client.includes("monitorStatText(stats.min)") && client.includes("monitorStatText(stats.rms)"), "统计值要有统一格式化");
});

test("S433：Monitor 流程支持撤销/重做、未保存保护与快捷键", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("const flowHistoryRef = React.useRef([])"), "历史栈");
  assert.ok(client.includes("const flowFutureRef = React.useRef([])"), "重做栈");
  assert.ok(client.includes("const undo = useCallback(() =>"), "撤销函数");
  assert.ok(client.includes("const redo = useCallback(() =>"), "重做函数");
  assert.ok(client.includes("const guardUnsaved = useCallback"), "未保存保护函数");
  assert.ok(client.includes('window.addEventListener("beforeunload", onBeforeUnload)'), "刷新前提示");
  assert.ok(client.includes('event.key.toLowerCase') || client.includes("String(event.key).toLowerCase()"), "读取快捷键");
  assert.ok(client.includes('key === "z" && event.shiftKey !== true'), "Ctrl+Z 撤销");
  assert.ok(client.includes('key === "y" || (key === "z" && event.shiftKey === true)'), "Ctrl+Y/Ctrl+Shift+Z 重做");
  assert.ok(client.includes("未保存修改会丢失"), "覆盖流程前确认");
  assert.ok(client.includes("flow.canUndo") && client.includes("flow.canRedo"), "撤销/重做按钮状态");
  assert.ok(client.includes("const [saving, setSaving] = useState(false);"), "自动保存状态");
  assert.ok(client.includes("void save();") && client.includes("}, 300);"), "流程修改后自动保存");
  assert.ok(client.includes("自动保存中…") && client.includes("待自动保存") && client.includes("已自动保存"), "自动保存状态文案");
  assert.ok(!client.includes('flow.dirty === true ? "保存 *" : "已保存"'), "顶部保存按钮已移除");
});

test("S445：Monitor 顶部只保留状态，视图切换移到左侧，流程操作移入画布右键菜单", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('title: "画布视图"'), "视图切换下拉在左侧栏");
  assert.ok(client.includes('className: "d32-flow-ctx-menu"'), "流程画布右键菜单");
  assert.ok(client.includes('label: "撤销", hint: "Ctrl+Z"'), "右键菜单含撤销");
  assert.ok(client.includes('label: "重做", hint: "Ctrl+Y"'), "右键菜单含重做");
  assert.ok(client.includes('label: "导入流程…"'), "右键菜单含导入流程");
  assert.ok(client.includes('label: "导出流程 JSON"'), "右键菜单含导出流程");
  assert.ok(client.includes('label: "导出采样 CSV"'), "右键菜单含导出采样 CSV");
  assert.ok(client.includes("onContextMenu: (event) => {"), "画布监听右键菜单");
  assert.ok(!client.includes('title: "把流程保存为 JSON 文件", onClick: exportFlow }, "导出")'), "顶部导出按钮已移除");
  assert.ok(!client.includes('title: "导出变量采样 CSV",'), "顶部 CSV 按钮已移除");
});

test("S434：Monitor 画布操作增强（缩放/适应/小地图/框选/复制粘贴/吸附/整理/中键平移）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function zoomViewBy(factor)"), "缩放函数");
  assert.ok(client.includes("function fitFlowView(nodesArg)"), "适应画布函数");
  assert.ok(client.includes("function resetView()"), "重置 100% 函数");
  assert.ok(client.includes("function autoLayoutFlow()"), "自动整理布局");
  assert.ok(client.includes("function FlowMiniMap(props)"), "小地图组件");
  assert.ok(client.includes('className: "d32-flow-minimap"'), "小地图容器");
  assert.ok(client.includes("const FLOW_SNAP_GRID = 16;"), "网格吸附尺寸");
  assert.ok(client.includes("const finalX = Math.round(latest.x / FLOW_SNAP_GRID) * FLOW_SNAP_GRID;"), "松开后固定吸附");
  assert.ok(client.includes("const [multiSelected, setMultiSelected] = useState([]);"), "多选状态");
  assert.ok(client.includes("const [marquee, setMarquee] = useState(null);"), "框选矩形状态");
  assert.ok(client.includes('className: "d32-flow-marquee"'), "框选可视框");
  assert.ok(client.includes('event.button !== 0 && event.button !== 1'), "支持中键平移");
  assert.ok(client.includes("function copySelectedNodes()"), "复制节点");
  assert.ok(client.includes("function pasteCopiedNodes()"), "粘贴节点");
  assert.ok(client.includes('key === "c"') && client.includes('key === "v"'), "Ctrl+C/Ctrl+V");
  assert.ok(client.includes('"适应"') && client.includes('"100%"') && client.includes('"整理"'), "工具栏按钮");
  assert.ok(!client.includes('title: "复制选中节点（Ctrl+C）"') && !client.includes('title: "粘贴节点（Ctrl+V）"'), "工具栏已移除复制/粘贴按钮");
  assert.ok(!client.includes("snapGrid") && !client.includes('"网格 ✓"'), "已移除用途不明显的网格吸附开关");
});

test("S435：Monitor 流程节点扩展（映射/滤波/限幅/取反/选择器/函数/触发/日志）求值与校验", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const grab = (name) => {
    const start = client.indexOf("function " + name + "(");
    assert.ok(start >= 0, name + " 必须在 client.js 里");
    const end = client.indexOf("\n    }\n", start) >= 0 ? client.indexOf("\n    }\n", start) : client.indexOf("\n}\n", start);
    assert.ok(end > start, name + " 要有顶层收尾");
    return client.slice(start, end + (client.indexOf("\n    }\n", start) >= 0 ? 7 : 3));
  };
  const constStart = client.indexOf("const FLOW_STORAGE_PREFIX");
  const constEnd = client.indexOf("function readCanvasInterval");
  assert.ok(constStart >= 0 && constEnd > constStart, "流程常量块");
    const src = client.slice(constStart, constEnd) + grab("flowTopo") + grab("flowAsNumber") + grab("flowTruth") + grab("flowFormatValue") + grab("flowSamplePlotTime") + grab("flowExpandRuntime") + grab("evaluateFlow")
    + "; return { evaluateFlow };";
  const api = new Function(src)();
  const nodes = [
    { id: "v", type: "variable", config: { symbolId: "x" } },
    { id: "m", type: "map", config: { scale: 2, offset: 1 } },
    { id: "f", type: "filter", config: { alpha: 0.5 } },
    { id: "l", type: "limit", config: { min: 4, max: 8 } },
    { id: "i", type: "invert", config: {} },
    { id: "c", type: "func", config: { op: "clamp", min: 0, max: 6 } },
    { id: "s", type: "select", config: {} },
    { id: "t", type: "trigger", config: { mode: "rising", threshold: 5 } },
    { id: "g", type: "log", config: {} },
  ];
  const edges = [
    ["v", "value", "m", "in"], ["m", "value", "f", "in"], ["f", "value", "l", "in"],
    ["l", "value", "i", "in"], ["m", "value", "c", "in"], ["l", "value", "s", "cond"],
    ["m", "value", "s", "a"], ["c", "value", "s", "b"], ["m", "value", "t", "in"], ["i", "value", "g", "in"],
  ].map(([fromNode, fromPort, toNode, toPort], index) => ({
    id: "e" + index,
    from: { nodeId: fromNode, port: fromPort },
    to: { nodeId: toNode, port: toPort },
  }));
  const samples = [1, 2, 3, 4].map((x, index) => ({
    seq: index + 1, t: index * 100, at: 1000 + index * 100,
    values: { x: { ok: true, value: x, text: String(x), raw: "0x0" + x } },
  }));
  const out = api.evaluateFlow({ nodes, edges }, samples, { symbols: [{ id: "x", name: "x", selectable: true }] });
  assert.equal(out.values.m.value, 9);
  assert.equal(out.values.f.value, 7.25);
  assert.equal(out.values.l.value, true);
  assert.equal(out.values.i.value, false);
  assert.equal(out.values.c.value, 6);
  assert.equal(out.values.s.value, 9);
  assert.equal(out.values.t.value, false);
  assert.equal(out.logs.g.length, 4);
  assert.ok(out.logs.g.at(-1).includes("300 ms"));
  assert.ok(client.includes("const FLOW_FUNC_OPS ="), "数学函数表");
  assert.ok(client.includes('label: "线性映射"'), "线性映射节点");
  assert.ok(client.includes('label: "平滑滤波"'), "平滑滤波节点");
  assert.ok(client.includes('label: "上下限判断"'), "上下限判断节点");
  assert.ok(client.includes('label: "取反"'), "取反节点");
  assert.ok(client.includes('label: "选择器"'), "选择器节点");
  assert.ok(client.includes('label: "数学函数"'), "数学函数节点");
  assert.ok(client.includes('label: "流程内触发"'), "流程内触发节点");
  assert.ok(client.includes('label: "日志显示"'), "日志显示节点");
  assert.ok(client.includes("线性映射「"), "映射配置校验");
  assert.ok(client.includes("平滑滤波「"), "滤波配置校验");
  assert.ok(client.includes("流程内触发「"), "触发配置校验");
});

test("S436：Monitor 流程保存到工程文件（读取/迁移/保存/失败提示）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('callApi("GET", "canvas/flow?projectDir="'), "从工程文件读取流程");
  assert.ok(client.includes('callApi("POST", "canvas/flow"'), "保存流程到工程文件");
  assert.ok(client.includes("旧版流程已迁移，但写回工程失败"), "v1 迁移写回提示");
  assert.ok(client.includes("流程已保存到工程文件"), "保存成功提示");
  assert.ok(client.includes("读取工程流程失败"), "读取失败提示");
  assert.ok(client.includes("flowError"), "流程错误状态");
  assert.ok(client.includes("writeFlow(flowProject, snapshot)"), "localStorage 失败兜底");
});

test("S437：Monitor 多核目标核列表与多会话只读查看界面", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('callApi("POST", "monitor/targets"'), "列出目标核接口");
  assert.ok(client.includes("列出目标核"), "探针配置列出目标核按钮");
  assert.ok(client.includes("target.accessPort"), "目标核 AP 编号展示");
  assert.ok(client.includes("只读查看 · 另一个会话正在控制探针"), "只读查看提示");
  assert.ok(client.includes("monitor.readOnly === true"), "只读时禁用控制按钮");
  assert.ok(client.includes("readOnly: access !== null"), "useMonitor 暴露只读标记");
});

test("S438：Monitor 小地图右上角、平滑拖动、变量滚动窗与节点边缘缩放", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('position: "absolute", right: "10px", top: "10px"'), "小地图位于画布右上角");
  assert.ok(client.includes("d32-canvas-var-scroll"), "变量列表滚动窗口");
  assert.ok(client.includes(".d32-canvas-var-scroll { max-height: 280px; overflow-y: auto;"), "变量列表限高滚动");
  assert.ok(client.includes("function flowNodeHeight(node)"), "节点自定义高度");
  assert.ok(client.includes("onResizeStart: startResize"), "节点缩放回调");
  assert.ok(client.includes('"data-flow-resize": "e"') && client.includes('"data-flow-resize": "s"') && client.includes('"data-flow-resize": "se"'), "节点右/下/右下缩放手柄");
  assert.ok(client.includes("节点拖动吸附到 16px 网格") === false);
  assert.ok(client.includes("flow.updateNode(node.id, latest)"), "拖动中平滑更新（网格仅松手吸附）");
  assert.ok(client.includes('...(Number.isFinite(Number(source.width)) && Number(source.width) >= 120'), "流程节点保存自定义宽度");
});

test("S442：Monitor 公式与统计节点节点库、默认配置、求值与校验", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('label: "公式"') && client.includes('label: "统计"'), "节点库有公式与统计节点");
  assert.ok(client.includes("function flowSafeFormula(expression, vars)"), "表达式求值器");
  assert.ok(client.includes("FLOW_STATS_OPS"), "统计口径表");
  const grab = (name) => {
    const start = client.indexOf("function " + name + "(");
    assert.ok(start >= 0, name + " 必须在 client.js 里");
    const end = client.indexOf("\n    }\n", start);
    assert.ok(end > start, name + " 要有收尾");
    return client.slice(start, end + 7);
  };
  const constStart = client.indexOf("const FLOW_STORAGE_PREFIX");
  const constEnd = client.indexOf("function readCanvasInterval");
    const src = client.slice(constStart, constEnd) + grab("flowTopo") + grab("flowAsNumber") + grab("flowTruth") + grab("flowFormatValue") + grab("flowSamplePlotTime") + grab("flowExpandRuntime") + grab("evaluateFlow")
    + "; return { evaluateFlow, flowSafeFormula };";
  const api = new Function(src)();
  assert.equal(api.flowSafeFormula("a * 2 + sin(b)", { a: 1, b: 0, c: 0 }).value, 2);
  assert.equal(api.flowSafeFormula("a + unknown", { a: 1 }).ok, false, "未知标识符要拒绝");
  assert.equal(api.flowSafeFormula("a / 0", { a: 1 }).ok, false, "非有限结果要拒绝");
  const nodes = [
    { id: "v", type: "variable", config: { symbolId: "x" } },
    { id: "b", type: "constant", config: { value: 3 } },
    { id: "f", type: "formula", config: { expression: "a * 2 + b" } },
    { id: "s", type: "stats", config: { op: "avg", window: 2 } },
  ];
  const edges = [
    ["v", "value", "f", "a"], ["b", "value", "f", "b"], ["v", "value", "s", "in"],
  ].map(([fromNode, fromPort, toNode, toPort], index) => ({
    id: "e" + index, from: { nodeId: fromNode, port: fromPort }, to: { nodeId: toNode, port: toPort },
  }));
  const samples = [1, 2, 3].map((x, index) => ({
    seq: index + 1, t: index * 100, at: 1000 + index * 100,
    values: { x: { ok: true, value: x, text: String(x), raw: "0x0" + x } },
  }));
  const out = api.evaluateFlow({ nodes, edges }, samples, { symbols: [{ id: "x", name: "x", selectable: true }] });
  assert.equal(out.values.f.value, 9);
  assert.equal(out.values.s.value, 2.5);
  assert.ok(client.includes('流程内触发「') || client.includes('统计「'), "校验说明存在");
});

test("S443：Monitor 仪表盘通用控件、多曲线与可视化节点", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function CanvasDashCard(props)"), "仪表盘卡片组件");
  assert.ok(client.includes("CANVAS_DASH_WIDGETS"), "控件类型表");
  for (const label of ["Gauge", "Slider"]) {
    assert.ok(label === "Gauge" ? client.includes('gauge: "仪表盘"') : client.includes('slider: "滑块"'), label + " 控件");
  }
  assert.ok(client.includes('input: "输入框"') && client.includes('button: "按钮"') && client.includes('dropdown: "下拉"') && client.includes('template: "模板"'), "输入/按钮/下拉/模板控件");
  assert.ok(client.includes("canvasDashConfigKey"), "仪表盘控件配置按工程保存");
  assert.ok(!client.includes("function MonitorCurvesView("), "多曲线页面组件已移除");
  assert.ok(client.includes("CANVAS_CURVE_COLORS"), "多曲线配色");
  assert.ok(!client.includes('["curves", "多曲线"]'), "不再有独立多曲线页面");
  assert.ok(client.includes("curves: {") && client.includes('label: "多曲线"'), "多曲线节点");
  assert.ok(!client.includes('["visual", "可视化"]'), "不再有独立可视化页面");
  assert.ok(!client.includes("function MonitorVisualsView("), "可视化页面组件已移除");
  assert.ok(client.includes("radar: {") && client.includes('label: "雷达图"'), "雷达图节点");
  assert.ok(client.includes("attitude: {") && client.includes('label: "3D 姿态"'), "3D 姿态节点");
  assert.ok(client.includes("activity: {") && client.includes('label: "信号活动"'), "信号活动节点");
  assert.ok(client.includes('"graph", "radar", "attitude", "activity", "led", "notify", "note", "table", "curves"'), "节点库包含可视化/监视表/多曲线以及新增的 LED/告警/注释节点");
});

test("S446：Monitor 可视化节点求值（雷达/3D 姿态/信号活动）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const grab = (name) => {
    const start = client.indexOf("function " + name + "(");
    assert.ok(start >= 0, name + " 必须在 client.js 里");
    const end = client.indexOf("\n    }\n", start);
    assert.ok(end > start, name + " 要有收尾");
    return client.slice(start, end + 7);
  };
  const constStart = client.indexOf("const FLOW_STORAGE_PREFIX");
  const constEnd = client.indexOf("function readCanvasInterval");
    const src = client.slice(constStart, constEnd) + grab("flowTopo") + grab("flowAsNumber") + grab("flowTruth") + grab("flowFormatValue") + grab("flowSamplePlotTime") + grab("flowExpandRuntime") + grab("evaluateFlow")
    + "; return { evaluateFlow };";
  const api = new Function(src)();
  const nodes = [
    { id: "v", type: "variable", config: { symbolId: "x" } },
    { id: "c2", type: "constant", config: { value: 20 } },
    { id: "c3", type: "constant", config: { value: 30 } },
    { id: "r", type: "radar", config: {} },
    { id: "a", type: "attitude", config: {} },
    { id: "act", type: "activity", config: {} },
  ];
  const edges = [
    ["v", "value", "r", "v1"], ["c2", "value", "r", "v2"], ["c3", "value", "r", "v3"],
    ["v", "value", "a", "roll"], ["c2", "value", "a", "pitch"], ["c3", "value", "a", "yaw"],
    ["v", "value", "act", "in"],
  ].map(([fromNode, fromPort, toNode, toPort], index) => ({
    id: "e" + index, from: { nodeId: fromNode, port: fromPort }, to: { nodeId: toNode, port: toPort },
  }));
  const samples = [1, 2, 2].map((x, index) => ({
    seq: index + 1, t: index * 100, at: 1000 + index * 100,
    values: { x: { ok: true, value: x, text: String(x), raw: "0x0" + x } },
  }));
  const out = api.evaluateFlow({ nodes, edges }, samples, { symbols: [{ id: "x", name: "x", selectable: true }] });
  assert.equal(out.values.r.ok, true);
  assert.equal(out.values.r.value.axes.length, 3, "雷达图收集 3 个轴");
  assert.equal(out.values.r.value.axes[0].label, "x", "雷达轴显示上游变量名");
  assert.equal(out.values.r.value.axes[0].ratio, 1, "雷达按输入历史量程归一化");
  assert.deepEqual(out.values.a.value, { roll: 2, pitch: 20, yaw: 30 }, "3D 姿态输出三轴值");
  assert.deepEqual(out.values.act.value.values, [1, 2, 2], "信号活动保留最近 40 样本");
  assert.equal(out.values.act.value.changes, 1, "信号活动统计相邻跳变次数");
  assert.ok(client.includes("node.type === \"radar\"") && client.includes("node.type === \"attitude\"") && client.includes("node.type === \"activity\""), "节点卡片有专用预览");
});

test("S447：Monitor 多曲线与监视表节点", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("node.type === \"curves\"") && client.includes("node.type === \"table\""), "多曲线/监视表节点分支");
  assert.ok(client.includes("e(CanvasTableView, { symbols: Array.isArray(props.symbols) ? props.symbols : [], samples: Array.isArray(props.samples) ? props.samples : [], hiddenVariables: Array.isArray(node.config?.hiddenVariables) ? node.config.hiddenVariables : [] })"), "监视表节点渲染表格并应用逐行显示偏好");
    assert.ok(!client.includes("至少连接 1 个输入") && !client.includes('"1–8 路 · " + String(FLOW_HISTORY_LIMIT) + " 样本叠加"'), "多曲线节点不再显示无输入占位提示与预览说明行");
  const grab = (name) => {
    const start = client.indexOf("function " + name + "(");
    assert.ok(start >= 0, name + " 必须在 client.js 里");
    const end = client.indexOf("\n    }\n", start);
    assert.ok(end > start, name + " 要有收尾");
    return client.slice(start, end + 7);
  };
  const constStart = client.indexOf("const FLOW_STORAGE_PREFIX");
  const constEnd = client.indexOf("function readCanvasInterval");
    const src = client.slice(constStart, constEnd) + grab("flowTopo") + grab("flowAsNumber") + grab("flowTruth") + grab("flowFormatValue") + grab("flowSamplePlotTime") + grab("flowExpandRuntime") + grab("evaluateFlow")
    + "; return { evaluateFlow };";
  const api = new Function(src)();
  const nodes = [
    { id: "v", type: "variable", config: { symbolId: "x" } },
    { id: "c", type: "constant", config: { value: 5 } },
    { id: "cur", type: "curves", config: {} },
    { id: "tab", type: "table", config: {} },
  ];
  const edges = [
    ["v", "value", "cur", "in"], ["c", "value", "cur", "in"],
  ].map(([fromNode, fromPort, toNode, toPort], index) => ({
    id: "e" + index, from: { nodeId: fromNode, port: fromPort }, to: { nodeId: toNode, port: toPort },
  }));
  const samples = [1, 2, 3].map((x, index) => ({
    seq: index + 1, t: index * 100, at: 1000 + index * 100,
    values: { x: { ok: true, value: x, text: String(x), raw: "0x0" + x } },
  }));
  const out = api.evaluateFlow({ nodes, edges }, samples, { symbols: [{ id: "x", name: "x", selectable: true }] });
  assert.equal(out.values.cur.value.series.length, 2, "多曲线收集 2 路输入");
  assert.equal(out.values.cur.value.series[0].label, "x", "多曲线使用上游变量名");
  assert.deepEqual(out.values.cur.value.series[0].values, [1, 2, 3], "多曲线保留历史样本");
  assert.equal(out.values.tab.ok, true, "监视表节点求值正常");
});

test("S444：Monitor 实时曲线配置与 ELF 位域/附加符号提供器前端入口", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("FLOW_GRAPH_TYPES"), "曲线/柱状类型表");
  assert.ok(client.includes("windowSamples"), "窗口样本数配置");
  assert.ok(client.includes("graphYMin") && client.includes("graphYMax"), "Y 轴手动范围");
  assert.ok(client.includes("graphFill"), "曲线填充开关");
  assert.ok(client.includes("导入清单"), "导入变量清单入口");
  assert.ok(client.includes("exe-config"), "exe-config 导入说明");
  assert.ok(client.includes("json-symbols"), "附加符号提供器选项");
  assert.ok(client.includes("bitSize"), "位域字段进入前端模型");
});

test("S448：Monitor 仪表盘节点+端口模型、显示节点嵌入与完整卡片操作", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("canvasDashboardDocumentKey") && client.includes("dsh-stm32:monitor-dashboard-v2:"), "仪表盘 v2 工程存储");
  assert.ok(client.includes("normalizeCanvasDashboardWidgets") && client.includes("migrateLegacyCanvasDashboard"), "旧仪表盘数据迁移");
  assert.ok(client.includes("CANVAS_DASH_EMBED_TYPES") && client.includes("CanvasEmbeddedNodeView"), "显示型节点嵌入");
  assert.ok(client.includes("canvasDashboardPortConfig") && client.includes("nodeId") && client.includes("port"), "节点+端口绑定");
  assert.ok(client.includes("nodeHistories") && client.includes("result.nodeHistories"), "计算节点历史进入仪表盘");
  assert.ok(client.includes("onLayoutStart") && client.includes("onContextMenu"), "卡片布局历史与右键菜单");
  assert.ok(client.includes("duplicateWidget") && client.includes("removeWidget") && client.includes("locked"), "复制/移除/锁定卡片");
  assert.ok(client.includes("readOnly") && client.includes("节点只读，不支持写入"), "读写权限区分");
  assert.ok(client.includes("exportDashboard") && client.includes("importDashboard"), "仪表盘 JSON 导入导出");
  assert.ok(client.includes("已清理") && client.includes("失效卡片"), "节点失效卡片清理");
  assert.ok(client.includes("canvas/dashboard"), "仪表盘工程文件接口");
  assert.ok(client.includes("d32-dash-prop-panel") && client.includes("卡片属性"), "卡片属性面板");
  assert.ok(client.includes("d32-dash-card-menu") && client.includes("从仪表盘移除"), "卡片右键菜单");
});

test("S449：插入仪表盘使用缩略网格，并显示占用格、禁止框选占用位置", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('className: "d32-dash-place-modal"'), "插入仪表盘弹出缩略网格对话框");
  assert.ok(client.includes('className: "d32-dash-mini-grid"'), "缩略网格");
  assert.ok(client.includes('className: "d32-dash-mini-occupied"') && client.includes('title: title'), "缩略网格显示已占用位置");
  assert.ok(client.includes("miniCellAt") && client.includes("miniCellW") && client.includes("miniCellH"), "缩略网格按格子换算");
  assert.ok(client.includes("该格子已被占用，不能放置") && client.includes("选区包含已占用位置，请重新框选"), "占用位置不可框选");
  assert.ok(client.includes("pointerEvents: \"none\"") && client.includes("const startRect ="), "占用块不接收指针，起点也被拒绝");
});

test("S450：插入仪表盘后停留在流程画布，缩略网格作为独立弹窗可连续插入", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function CanvasDashboardPlaceModal(props)"), "独立于仪表盘视图的放置弹窗");
  assert.ok(client.includes('viewMode !== "dashboard" && dashboardPending !== null'), "画布视图下渲染放置弹窗");
  const insertRun = client.slice(client.indexOf('label: "插入到仪表盘"'), client.indexOf('const flowMenuEntries'));
  assert.ok(insertRun.includes("setDashboardPending({ nodeId: contextNode.id, port: contextPort.port });"), "记录待插入节点");
  assert.ok(!insertRun.includes('setViewMode("dashboard")'), "插入后不切换视图");
});

test("S451：缩略网格框选后需点击确定才插入，未确定前可重新框选", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const placeModal = client.slice(client.indexOf("function CanvasDashboardPlaceModal(props)"), client.indexOf("function CanvasPage(props)"));
  assert.ok(placeModal.includes("const confirmPlacement = () =>"), "独立放置弹窗提供确认函数");
  assert.ok(placeModal.includes('className: "d32-btn d32-dash-place-confirm"') && placeModal.includes('}, "确定")'), "放置弹窗有确定按钮");
  assert.ok(placeModal.includes("disabled: placing === null || placingClash"), "未框选或冲突时确定按钮禁用");
  const onUpStart = placeModal.indexOf("const onUp = () =>");
  const confirmStart = placeModal.indexOf("const confirmPlacement = () =>");
  const onUpBody = placeModal.slice(onUpStart, confirmStart);
  assert.ok(onUpBody.includes("setPlacing(current)") && !onUpBody.includes("writeCanvasDashboardDocument"), "松手只保留选区，不立即保存插入");
  assert.ok(placeModal.includes("onClick: confirmPlacement"), "确定按钮触发插入");
  const confirmAt = placeModal.lastIndexOf('className: "d32-btn d32-dash-place-confirm"');
  const cancelAt = placeModal.lastIndexOf('onClick: cancel }, "取消")');
  assert.ok(confirmAt >= 0 && cancelAt > confirmAt, "确定按钮在左、取消按钮在右");
});

test("S452：节点库与配置节点支持拖拽进流程画布，按落点创建节点", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('const addNode = useCallback((type, extra, position) =>'), "addNode 支持指定落点");
  assert.ok(client.includes("flowNodeWidth(probe)") && client.includes("flowNodeHeight(probe)"), "拖拽落点按节点尺寸居中");
  assert.ok(client.includes("const flowPaletteDragOver") && client.includes("const flowPaletteDrop"), "流程画布拖放处理");
  assert.ok(client.includes('onDragOver: flowPaletteDragOver') && client.includes('onDrop: flowPaletteDrop'), "流程画布绑定拖放事件");
  const configPalette = client.slice(client.indexOf('"配置"'), client.indexOf('"节点库"'));
  const nodePalette = client.slice(client.indexOf('"节点库"'), client.indexOf('"示例流程"'));
  assert.ok(configPalette.includes("draggable: !blocked") && configPalette.includes("application/x-dsh-flow-type") && configPalette.includes("disabled: blocked"), "配置节点可拖拽，但已存在同类型配置节点或在模块编辑时禁用，避免重复添加");
  assert.ok(nodePalette.includes("draggable: true") && nodePalette.includes("application/x-dsh-flow-type"), "节点库可拖拽");
  assert.ok(client.includes("flow.addNode(type, undefined, world)"), "拖拽按落点创建节点");
});

test("S453：串口/蓝牙/WiFi/RTT 可作为流程数据源节点，按检测通道数生成动态输出口", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('const FLOW_CHANNEL_TYPES = ["serial", "bt", "wifi", "rtt"]'), "定义四类通道数据源节点");
  assert.ok(client.includes('serial: {\n        label: "串口"') && client.includes('bt: {\n        label: "蓝牙"') && client.includes('wifi: {\n        label: "WiFi"') && client.includes('rtt: {\n        label: "RTT"'), "节点表包含四类数据源");
  assert.ok(client.includes('const FLOW_PALETTE_ORDER = ["serial", "bt", "wifi", "rtt"'), "节点库包含通道数据源");
  assert.ok(client.includes("function flowNodeOutputs(node, definitions)") && client.includes('id: "ch" + String(index + 1)'), "输出口按通道数/模块定义动态生成");
  assert.ok(!client.includes("!fromCatalog.outputs.some((port) => port.id === String(from.port))"), "flowSanitize 不再使用固定输出端口");
  assert.ok(client.includes("const inputs = flowNodeInputs(node, definitions);") && client.includes("const list = side === \"input\" ? inputs : flowNodeOutputs(node, definitions);"), "端口坐标按动态输入/输出口计算");
  assert.ok(client.includes("if (variableNodes.length === 0 && channelNodes.length === 0 && !hasInject && !usesVariableGroup)"), "允许仅通道数据源、仅手动注入或引用变量组的监视表流程");
  assert.ok(client.includes("if (!(flow?.nodes ?? []).some((node) => node.type === \"variable\")) return [];"), "无变量节点时不向后端申请变量采样");
  assert.ok(client.includes("sample.channels[node.id]") && client.includes('type: "channels", value: valuesList, outputs: outputs'), "求值器支持通道输出端口");
  assert.ok(client.includes("function flowMergeChannelSamples(") && client.includes("function useFlowChannelSources("), "通道数据参与流程样本合并");
  assert.ok(client.includes("function flowChannelSourceReady(") && client.includes("function flowChannelStreamSeed("), "未配置完成的数据源不提前连接，配置变化会重连");
  assert.ok(client.includes("fixedSource") && client.includes("flowSourceWaveConfig(node)"), "数据源节点检查器复用通道页配置组件");
  assert.ok(client.includes('"运行中（通道）"') && client.includes("channelRuntime.start()"), "通道数据源支持独立运行状态");
});

test("S454：流程节点调整大小后内部图表与内容自适应", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function FlowPlotArea(props)") && client.includes("new ResizeObserver(measure)"), "图表使用容器尺寸监听");
  assert.ok(client.includes("props.children(size.width, size.height)"), "图表按实测宽高渲染");
  assert.ok(client.includes("function FlowCurveChart(props)") && client.includes("e(FlowCurveChart, Object.assign("), "实时曲线使用可交互曲线组件");
  assert.ok(client.includes('style: { display: "block", width: "100%", height: "100%" }'), "图表 SVG 填充节点内容区");
  assert.ok(client.includes("const displayFont = height === null") && client.includes("Math.min(height * 0.42, width * 0.22)"), "数值显示按节点尺寸缩放字号");
  assert.ok(client.includes("const logLimit = height === null") && client.includes('maxHeight: height === null ? "96px" : "none"'), "日志显示随高度展示更多行");
  assert.ok(client.includes('style: { flex: "1 1 auto", minHeight: "120px", maxHeight: height === null ? "280px" : "none", overflow: "auto" }'), "监视表节点随高度扩展");
  assert.ok(client.includes(".d32-flow-node-body { flex: 1 1 auto; min-height: 0; padding: 4px 0 6px; overflow-x: hidden; overflow-y: auto; display: flex; flex-direction: column; }"), "节点内容区纵向滚动，边界上的端口外伸不制造横向滚动条");
  assert.ok(client.includes(".d32-flow-node-chart { flex: 1 1 auto; min-height: 0; display: flex; flex-direction: column; padding: 2px 10px 0; }"), "图表容器可随节点伸展");
  const graphBranch = client.slice(client.indexOf('} else if (node.type === "graph") {'), client.indexOf('} else if (node.type === "radar") {'));
  assert.ok(!graphBranch.includes("212, 64") && !graphBranch.includes("viewBox: \"0 0 212 64\""), "实时曲线不再使用固定 212×64 画布");
});

test("S455：通道数据源节点按物理数据源共享连接并校验配置冲突", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function flowChannelConnectionKey(node)") && client.includes("function flowChannelBucketLabel(source)"), "通道节点提供连接配置键与数据源名称");
  assert.ok(client.includes("const channelBuckets = new Map();") && client.includes("同一接口只能使用一套配置"), "flowValidate 校验同数据源配置冲突");
  assert.ok(!client.includes("for (const type of FLOW_CHANNEL_TYPES)"), "不再按节点类型限制只能存在一个数据源节点");
  const hook = client.slice(client.indexOf("function useFlowChannelSources"), client.indexOf("function flowValidateChannelNode"));
  assert.ok(hook.includes("const groups = new Map();") && hook.includes("groups.set(streamSource") && hook.includes("group.nodes.push(node)"), "同数据源同配置节点分组共享流");
  assert.ok(hook.includes("stateRef.current.controllers[streamSource] = controller;"), "每个物理数据源只建立一条连接");
  assert.ok(hook.includes("for (const node of group.nodes) stateRef.current.rowsByNode[node.id] = next;"), "共享样本分发给组内全部节点");
  assert.ok(hook.includes("for (const node of group.nodes)") && hook.includes("statusByNode[node.id] = Object.assign"), "连接状态同步到组内全部节点");
  assert.ok(client.includes("channelStatus: channelRuntime !== null") && client.includes("channelError"), "通道节点预览显示连接冲突错误");
});

test("S456：仪表盘嵌入节点内容随卡片尺寸自适应，成功提示使用信息样式", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const embedded = client.slice(client.indexOf("function CanvasEmbeddedNodeView"), client.indexOf("function CanvasDashCard"));
  assert.ok(embedded.includes("e(FlowPlotArea") && embedded.includes("plotWidth, plotHeight"), "仪表盘嵌入图表使用实测尺寸");
  assert.ok(!embedded.includes('viewBox: "0 0 240 70"') && !embedded.includes('viewBox: "0 0 150 144"'), "仪表盘嵌入图表不再使用固定画布");
  assert.ok(embedded.includes("const size = Math.max(16, Math.min(96, Math.round(Math.min(plotHeight * 0.62, plotWidth / 5))))"), "仪表盘数值显示按卡片尺寸缩放");
  assert.ok(embedded.includes("const maxLines = Math.max(3, Math.min(200, Math.floor(plotHeight / 15)))"), "仪表盘日志按高度裁剪显示行数");
  assert.ok(embedded.includes("minHeight: 0") && embedded.includes('height: "100%"'), "嵌入节点占满卡片内容区");
  assert.ok(client.includes(".d32-canvas-notice {") && client.includes('className: monitor.error !== "" ? "d32-canvas-error" : "d32-canvas-notice"'), "成功提示使用信息样式而不是错误样式");
});

test("S457：多标签页编辑流程/仪表盘时广播冲突并暂停自动保存", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("const DSH_CANVAS_TAB_ID =") && client.includes('const DSH_CANVAS_SYNC_CHANNEL = "dsh-stm32-canvas-sync"'), "存在标签页标识与广播频道");
  assert.ok(client.includes("function createCanvasSyncChannel(onMessage)") && client.includes("new BroadcastChannel(DSH_CANVAS_SYNC_CHANNEL)"), "通过 BroadcastChannel 同步保存事件");
  assert.ok(client.includes("function CanvasConflictBanner(props)") && client.includes("重新加载") && client.includes("继续编辑并覆盖"), "冲突横幅提供重新加载与覆盖操作");
  assert.ok(client.includes('message.type === "flow-saved" && message.tab !== DSH_CANVAS_TAB_ID'), "流程保存事件会提示其他标签页");
  assert.ok(client.includes('message.type === "dashboard-saved" && message.tab !== DSH_CANVAS_TAB_ID'), "仪表盘保存事件会提示其他标签页");
  assert.ok(client.includes('if (conflictRef.current !== "") return { ok: false, error: "另一个标签页已更新工程流程'), "冲突期间阻止流程自动覆盖");
  assert.ok(client.includes('if (conflictRef.current !== "") return;') && client.includes('type: "dashboard-saved"'), "冲突期间暂停仪表盘自动保存");
  assert.ok(client.includes("const reloadConflict = useCallback") && client.includes("const keepConflict = useCallback") && client.includes("reloadDashboardConflict") && client.includes("keepDashboardConflict"), "流程和仪表盘都提供冲突解决动作");
  assert.ok(client.includes("e(CanvasConflictBanner, { flow: flow })") && client.includes("e(CanvasConflictBanner, {"), "流程侧栏、监视页和仪表盘显示冲突横幅");
});

test("S458：混合采样按时间戳线性对齐，客户端拆分后仍拼成单入口", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const merge = client.slice(client.indexOf("function flowMergeChannelSamples("), client.indexOf("function useFlowChannelSources("));
  assert.ok(merge.includes("按真实时间戳线性插值") && merge.includes("const ratio = (at - prevAt) / (nextAt - prevAt)"), "通道样本按时间戳做线性插值");
  assert.ok(merge.includes("a + (b - a) * ratio"), "插值结果按前后样本线性计算");
  assert.ok(client.includes("const useBackend = options.backend === \"probe-rs-cli\" ? \"probe-rs-cli\" : \"openocd-tcl\";"), "流程开始请求传递 Monitor 内存后端");
  assert.ok(client.includes('useProbeRsCli ? "probe-rs-cli" : "openocd-tcl"') && client.includes("当前后端：probe-rs CLI"), "探针节点可选择 probe-rs CLI 并显示能力提示");
  const parts = readdirSync(new URL("../client/src", import.meta.url)).filter((name) => name.endsWith(".js"));
  assert.ok(parts.includes("02-flow.js") && parts.includes("03-canvas-dashboard.js") && parts.includes("04-debug-console.js"), "客户端源码按职责拆分");
  assert.ok(client.startsWith("window.__ModuleLoader__.load({") && client.includes("exports.apply = apply;"), "构建产物仍保持单文件客户端入口");
});

test("S459：Monitor 节点展示按尺寸分层，状态、摘要与嵌入式表格不重复", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function flowNodeSizeInfo(width, height)") && client.includes("const compact = width < 190"), "节点尺寸分为紧凑、常规与宽节点");
  assert.ok(client.includes("function flowNodeStatusInfo(node, state, channelStatus)") && client.includes('return { key: "live", label: "实时", title: "输出正常" };'), "节点显示实时/错误/待机状态");
  assert.ok(client.includes("data-size") && client.includes("data-status") && client.includes("d32-flow-node-state-dot"), "节点 DOM 标记尺寸与状态点");
  assert.ok(client.includes("d32-flow-node-meta") && client.includes("d32-flow-node-bool"), "节点具有类型/地址摘要与布尔强调样式");
  assert.ok(client.includes("等待采样…") && client.includes("d32-flow-node-legend"), "空曲线与图例使用统一占位和有界摘要");
  assert.ok(client.includes('className: "d32-flow-node-error", title: state.error'), "错误文本可悬停查看完整内容");
  assert.ok(client.includes("embedded ? (symbol?.typeName ?") && !client.includes('"节点显示"'), "仪表盘嵌入节点不再重复节点显示文案");
  assert.ok(client.includes("d32-canvas-col-addr") && client.includes("@container (max-width: 620px)"), "监视表按容器宽度隐藏次要列");
  assert.ok(client.includes("d32-flow-node-legend span + span::before"), "多段图例之间有统一样式分隔");
});

test("S460：Monitor 曲线节点与通道图使用同一套交互（XY 轴、缩放平移、范围轴与引用到对话）", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("function FlowCurveChart(props)") && client.includes("d32-flow-chart"), "流程节点使用共享交互式曲线组件");
  assert.ok(client.includes("event.ctrlKey === true") && client.includes("event.shiftKey === true") && client.includes('addEventListener("wheel", onWheel, { passive: false })'), "支持 Shift/Ctrl 滚轮轴向缩放");
  assert.ok(client.includes('if (props.canvasWheelZoom === true && event.ctrlKey !== true && event.metaKey !== true && event.shiftKey !== true) return;'), "画布内嵌曲线不拦截普通滚轮，让它冒泡到画布缩放；仅带修饰键的轴向缩放仍由曲线消费");
  assert.ok(client.includes("d32-flow-chart-brush-handle-left") && client.includes("d32-flow-chart-ybar-handle-top"), "底部 X 范围条与右侧 Y 范围条均可拖拽");
  assert.ok(client.includes('new CustomEvent("dsh-wave-quote"') && client.includes("d32-flow-chart-quote-selection"), "框选区间后可引用到对话");
  assert.ok(client.includes("flowChartTimeText(win.t0, extent.t0)") && client.includes("flowChartTickText(currentY.y0)"), "曲线节点显示当前 X/Y 范围");
  assert.ok(client.includes("historiesTimes") && client.includes("historyTimes: result.historyTimes"), "流程求值器提供与历史等长的时间戳");
  assert.ok(client.includes('kind === "flow-graph"') && client.includes('kind === "flow-curves"'), "引用芯片区分曲线与多曲线");
  const embedded = client.slice(client.indexOf("function CanvasEmbeddedNodeView"), client.indexOf("function CanvasDashCard"));
  assert.ok(embedded.includes("e(FlowCurveChart, Object.assign("), "仪表盘嵌入曲线也使用共享交互组件");
});

test("S461：Monitor 曲线缓存大容量化与绘制降采样", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("const FLOW_HISTORY_LIMIT = 20000;"), "流程历史与样本缓存提升至 20000");
  assert.ok(client.includes("const FLOW_GRAPH_WINDOW_DEFAULT = 5000;") && client.includes("const FLOW_GRAPH_WINDOW_MAX = FLOW_HISTORY_LIMIT;"), "实时曲线窗口默认 5000、上限 20000");
  assert.ok(client.includes("const FLOW_CHANNEL_ROW_LIMIT = FLOW_HISTORY_LIMIT;") && client.includes("const CANVAS_SAMPLE_LIMIT = FLOW_HISTORY_LIMIT;"), "通道行缓存与 Monitor 样本缓存同步扩容");
  assert.ok(client.includes("windowSamplesVersion: 2") && client.includes("const legacyWindow = source.windowSamplesVersion !== 2 && windowSamples === 120;"), "旧流程 120 点窗口自动迁移");
  assert.ok(client.includes("function flowChartDownsamplePoints(points, maxPoints)") && client.includes("const renderPointLimit = Math.max(400, Math.min(4000, Math.round(plotWidth * 2)));"), "大样本曲线按像素宽度 min/max 降采样");
  assert.ok(client.includes("nodeHistories[nodeId] = nodeHistories[nodeId].slice(-FLOW_HISTORY_LIMIT);") && client.includes("return merged.length > CANVAS_SAMPLE_LIMIT ? merged.slice(-CANVAS_SAMPLE_LIMIT) : merged;"), "求值历史与客户端样本缓冲使用新上限");
  const service = readFileSync(new URL("../src/engine/monitor/service.ts", import.meta.url), "utf8");
  assert.ok(service.includes("const MAX_BUFFER_SAMPLES = 20000;") && service.includes("const MAX_RETURN_SAMPLES = MAX_BUFFER_SAMPLES;"), "Monitor 服务端缓冲与初始返回上限提升");
});

test("S462：文件编辑器查找替换为右上角 VS Code 式面板并支持 Ctrl+/ 行注释", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const entry = readFileSync(new URL("../client-src/cm6-entry.js", import.meta.url), "utf8");
  const vendor = readFileSync(new URL("../client/vendor/cm6/cm6.min.js", import.meta.url), "utf8");
  assert.ok(client.includes("function d32FindCreatePanel(api, view)") && client.includes('setAttribute("main-field", "true")'), "查找面板接入 CM6 搜索状态并保留 [main-field] 焦点契约");
  assert.ok(client.includes('api.search({ top: true, createPanel: (panelView) => d32FindCreatePanel(api, panelView) })'), "编辑器注册自定义顶部查找面板");
  assert.ok(client.includes('"chevron-right"') && client.includes("d32-find-replace-row") && client.includes("preserveCase"), "支持折叠替换行与保留大小写");
  assert.ok(client.includes("d32-find-count") && client.includes("无结果") && client.includes("api.findPrevious(view)") && client.includes("api.findNext(view)"), "显示当前/总数并支持上下跳转");
  assert.ok(client.includes('event.ctrlKey === true && event.altKey === true') && client.includes("d32FindReplaceAllPreserve") && client.includes("d32FindReplaceOnePreserve"), "替换当前/全部替换并支持保留大小写");
  assert.ok(client.includes("query.test === undefined") && client.includes("from >= range.from && to <= range.to"), "选区查找用 SearchQuery.test 限定匹配范围");
  assert.ok(client.includes('{ key: "Mod-f", preventDefault: true, run: (target) => d32FindOpen(api, target, false) }') && client.includes('{ key: "Mod-h", preventDefault: true, run: (target) => d32FindOpen(api, target, true) }'), "Ctrl+F 打开查找，Ctrl+H 打开替换");
  assert.ok(client.includes('{ key: "Mod-/", preventDefault: true, run: (target) =>') && client.includes("api.toggleComment(target)"), "Ctrl+/ 切换行注释");
  assert.ok(client.includes(".d32-cm6 .cm-panels.cm-panels-top { position: absolute; top: 6px; right: 18px;"), "查找面板悬浮在编辑器右上角");
  assert.ok(client.includes('{ keys: "Ctrl+H", action: "查找与替换（右上角）'), "快捷键清单列出 Ctrl+H");
  assert.ok(entry.includes("toggleComment") && entry.includes("search,") && entry.includes("SearchQuery") && entry.includes("setSearchQuery") && entry.includes("replaceNext") && entry.includes("replaceAll"), "CM6 vendor entry 导出查找替换与注释所需 API");
  assert.ok(vendor.includes("openSearchPanel") && vendor.includes("toggleComment") && vendor.includes("SearchQuery"), "CM6 预构建产物包含新增导出");
});

test("S463：曲线节点图形类型与通道一致（波形/条形图/直方图/频域）并共用计算/配置", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('const FLOW_GRAPH_TYPES = { line: "波形", bar: "条形图", histogram: "直方图", spectrum: "频域" };'), "曲线节点图形名称与通道一致");
  assert.ok(client.includes('{ value: "wave", label: "波形" }') && client.includes('{ value: "histogram", label: "直方图" }') && client.includes('{ value: "spectrum", label: "频域" }'), "通道图形类型表保留同样的标签");
  assert.ok(client.includes("waveBarSeries(rows, visibleSeries.map((_, index) => index), bucketCount, aggregate)"), "条形图按时间桶聚合并支持平均/最大/最小");
  assert.ok(client.includes("waveHistogram(columns, binCount)"), "直方图与通道共用分箱统计");
  assert.ok(client.includes("waveFft(points.map((point) => point[1]), sampleRate, { maxSize: fftSize, window: fftWindow })"), "频域与通道共用 FFT 计算");
  assert.ok(client.includes('node.type === "graph" || node.type === "curves"'), "实时曲线与多曲线共用图形配置");
  assert.ok(client.includes('key: "graphBarBuckets"') && client.includes('key: "graphBarAggregate"') && client.includes('key: "graphHistogramBins"'), "条形图与直方图参数进入属性面板");
  assert.ok(client.includes('key: "graphFftSize"') && client.includes('key: "graphFftWindow"') && client.includes('key: "graphSpectrumDb"'), "频域 FFT 点数、窗函数与幅度单位进入属性面板");
  assert.ok(client.includes("flowChartViewProps(node.config)"), "节点卡片与仪表盘嵌入均传入图形配置");

  const constStart = client.indexOf("const FLOW_STORAGE_PREFIX");
  const constEnd = client.indexOf("function flowCreateNode");
  const src = client.slice(constStart, constEnd)
    + "; return { flowChartConfig: flowChartConfig, flowChartViewProps: flowChartViewProps, flowChartKind: flowChartKind };";
  const api = new Function(src)();
  const cfg = api.flowChartConfig({ chartType: "spectrum", fftSize: 512, fftWindow: "hamming", spectrumDb: true, barBuckets: 48, barAggregate: "max", bins: 16, yMin: 0, yMax: 10 });
  assert.equal(cfg.chartType, "spectrum", "保留频域类型");
  assert.equal(cfg.fftSize, 512, "保留 FFT 点数");
  assert.equal(cfg.fftWindow, "hamming", "保留窗函数");
  assert.equal(cfg.spectrumDb, true, "保留 dB 单位");
  assert.equal(cfg.barBuckets, 48, "保留分桶数");
  assert.equal(cfg.barAggregate, "max", "保留聚合方式");
  assert.equal(cfg.bins, 16, "保留分箱数");
  assert.equal(api.flowChartKind("wave"), "line", "旧 wave 值兼容为波形");
  assert.deepEqual(api.flowChartViewProps({ chartType: "histogram", bins: 32 }), {
    chartType: "histogram", barBuckets: undefined, barAggregate: undefined, bins: 32,
    fftSize: undefined, fftWindow: undefined, spectrumDb: false, fill: false,
    yMin: undefined, yMax: undefined, kindLabel: "直方图",
  }, "图形配置透传到共享曲线组件");
});

test("S464：多曲线节点使用单个多路输入口并兼容旧版 v1–v8 连线", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes('{ id: "in", label: "输入", type: "number", optional: true, multiple: true, maxConnections: FLOW_CURVES_MAX_INPUTS }'), "多曲线只有一个多路输入口");
  assert.ok(!client.includes('label: "曲线 8"'), "不再渲染一排 8 个独立输入口");
  assert.ok(client.includes("function flowResolveInputPort(nodeOrType, portId, definitions)") && client.includes("/^v[1-8]$/u.test(raw)"), "旧版 v1–v8 端口解析为统一输入口");
  assert.ok(client.includes("const incoming = current.edges.filter((edge) => edge.to.nodeId === toNodeId && edge.to.port === canonicalPort);")
    && client.includes("current.edges.slice()"), "新增连线时保留多曲线已有连接");
  const grab = (name) => {
    const start = client.indexOf("function " + name + "(");
    assert.ok(start >= 0, name + " 必须在 client.js 里");
    const end = client.indexOf("\n    }\n", start);
    assert.ok(end > start, name + " 要有收尾");
    return client.slice(start, end + 7);
  };
  const constStart = client.indexOf("const FLOW_STORAGE_PREFIX");
  const constEnd = client.indexOf("function readCanvasInterval");
    const src = client.slice(constStart, constEnd) + grab("flowTopo") + grab("flowAsNumber") + grab("flowTruth") + grab("flowFormatValue") + grab("flowSamplePlotTime") + grab("flowExpandRuntime") + grab("evaluateFlow")
    + "; return { evaluateFlow };";
  const api = new Function(src)();
  const nodes = [
    { id: "v", type: "variable", config: { symbolId: "x" } },
    { id: "c", type: "constant", config: { value: 5 } },
    { id: "cur", type: "curves", config: {} },
  ];
  const sample = { seq: 1, t: 0, at: 1000, values: { x: { ok: true, value: 3, text: "3", raw: "0x03" } } };
  const image = { symbols: [{ id: "x", name: "x", selectable: true }] };
  const edgesFor = (ports) => ports.map((port, index) => ({
    id: "e" + index,
    from: { nodeId: index === 0 ? "v" : "c", port: "value" },
    to: { nodeId: "cur", port: port },
  }));
  const out = api.evaluateFlow({ nodes, edges: edgesFor(["in", "in"]) }, [sample], image);
  assert.equal(out.values.cur.value.series.length, 2, "同一输入口可连接 2 路数据");
  assert.equal(out.values.cur.value.series[0].label, "x", "变量曲线沿用变量名");
  assert.notEqual(out.values.cur.value.series[0].port, out.values.cur.value.series[1].port, "各路曲线使用不同内部键");
  const legacy = api.evaluateFlow({ nodes, edges: edgesFor(["v1", "v2"]) }, [sample], image);
  assert.equal(legacy.values.cur.value.series.length, 2, "旧版 v1–v8 连线仍可求值");
  const manyNodes = Array.from({ length: 10 }, (_, index) => ({ id: "c" + index, type: "constant", config: { value: index + 1 } }));
  manyNodes.push({ id: "cur", type: "curves", config: {} });
  const manyEdges = Array.from({ length: 10 }, (_, index) => ({
    id: "m" + index,
    from: { nodeId: "c" + index, port: "value" },
    to: { nodeId: "cur", port: "in" },
  }));
  const capped = api.evaluateFlow({ nodes: manyNodes, edges: manyEdges }, [{ seq: 1, t: 0, at: 1000, values: {} }], image);
  assert.equal(capped.values.cur.value.series.length, 8, "单个多路输入口最多接收 8 路");
});

test("S465：图标按钮的叉号/加号与同类小按钮统一居中", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const centered = (selector) => {
    const start = client.indexOf(selector + " {");
    assert.ok(start >= 0, selector + " 的样式存在");
    const end = client.indexOf("}", start);
    const rule = client.slice(start, end);
    assert.ok(rule.includes("display: inline-flex") && rule.includes("align-items: center") && rule.includes("justify-content: center"), selector + " 用 flex 居中图标");
  };
  for (const selector of [
    ".d32-flow-node-close",
    ".d32-flow-var-add",
    ".d32-watch-del",
    ".d32-bp-remove",
    ".d32-bp-edit-btn",
    ".d32-lsp-refs-close",
    ".d32-wave-btn",
    ".d32-wave-mini",
    ".d32-wave-toggle",
    ".d32-wave-tb-btn",
    ".d32-wave-quote-btn",
    ".d32-flow-chart-quote",
    ".d32-tb-btn",
  ]) centered(selector);
  assert.ok(client.includes('icon("close", { style: { fontSize: "12px", lineHeight: 1 } })'), "流程节点关闭按钮改用 Codicon 图标");
  assert.ok(client.includes('icon("add", { style: { fontSize: "15px", lineHeight: 1 } })'), "变量列表加号改用 Codicon 图标");
  assert.ok(!client.includes('icon("play", { style: { fontSize: "12px", lineHeight: 1 } })'), "随记录回放入口一并移除旧的播放图标按钮");
  assert.ok(client.includes('justifyContent: "center"') && client.includes('width: "22px"') && client.includes('height: "22px"'), "失败提示的关闭按钮也固定为居中图标按钮");
});

test("S466：Monitor 所有曲线图形都显示范围条并支持拖拽", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const start = client.indexOf("function FlowCurveChart(props)");
  const end = client.indexOf("function FlowNodeCard(props)");
  assert.ok(start >= 0 && end > start, "FlowCurveChart 存在");
  const chart = client.slice(start, end);
  assert.ok(!chart.includes("if (!timeSelectable) return;"), "非时间类图形也允许拖拽平移");
  assert.ok(!chart.includes("timeSelectable ? e("), "X/Y 范围条不再只对时间类图形渲染");
  assert.ok(chart.includes('title: timeSelectable') && chart.includes('"Shift+滚轮缩放样本窗'), "非时间类图形显示样本窗口交互提示");
  assert.ok(chart.includes("timeSelectable && (event.shiftKey === true || quoteMode === true)"), "框选引用只对时间类图形启用");
});

test("S467：清空采样同时覆盖已停止的画布与活动通道流，不复活旧样本", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const clearStart = client.indexOf('}, "清空采样"),');
  const clearButton = client.slice(Math.max(0, clearStart - 650), clearStart);
  assert.ok(clearButton.includes("if (monitorActive || monitor.samples.length > 0) void monitor.clear();"), "停止后的 Monitor 有旧样本时仍调用清空");
  assert.ok(clearButton.includes("if (channelRuntime !== null) channelRuntime.clear();"), "同时清通道运行时");
  const hookStart = client.indexOf("function useFlowChannelSources(");
  const hookEnd = client.indexOf("function flowValidateChannelNode(", hookStart);
  const hook = client.slice(hookStart, hookEnd);
  assert.ok(hook.includes("const collectingNow = collecting === true;") && hook.includes("collectingRef.current = collectingNow;"), "暂停/停止时不向共享缓存追加数据");
  assert.ok(hook.includes("if (!Array.isArray(frames) || collectingRef.current !== true) return;"), "采集中断后丢弃新到帧");
  assert.ok(!hook.includes("let rows = Array.isArray(stateRef.current.rowsByNode[leader.id])"), "不再用建连闭包持有旧 rows 数组");
  assert.ok(hook.includes("const current = stateRef.current.rowsByNode[leader.id];"), "追加帧前读取共享缓存，清空立即生效");
  assert.ok(hook.includes("cutoffRef.current = Date.now();") && hook.includes("!Number.isFinite(rawT) || rawT < cutoff"), "清空时标早于动作的缓冲旧帧不再写回");
  const core = readFileSync(new URL("../client/src/01-core.js", import.meta.url), "utf8");
  assert.ok(core.includes("useFlowChannelSources(flow, activity === \"canvas\", flowChannelCollecting)"), "运行时把采集许可传给通道数据源");
  const page = readFileSync(new URL("../client/src/03-canvas-dashboard.js", import.meta.url), "utf8");
  assert.ok(page.includes("const channelActive = channelRuntime !== null && channelRuntime.running === true;"), "暂停继续显示冻结样本");
  assert.ok(!page.includes("channelRuntime.running === true && channelRuntime.paused !== true;"), "暂停不再把通道样本隐藏");
  assert.ok(!client.includes("rec.status?.active") && !client.includes("monitor/record/start"), "通道-only 流程不再显示 Monitor 记录入口");
  assert.ok(client.includes("const monitorRelevant = monitorActive || flowBuildVariables(flow.flow).length > 0;"), "按当前流程是否使用 Monitor 判断提示是否相关");
  assert.ok(client.includes("const base = hasVariables ? displaySamples.slice(-FLOW_HISTORY_LIMIT) : [];"), "纯通道流程不消费上一个 Monitor 流程残留的样本");
});

test("S468：自动整理按真实卡片尺寸避让，适应视图按真实高度计算边界", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const layoutStart = client.indexOf("function flowAutoLayoutNodes(");
  const layoutEnd = client.indexOf("\n    }\n", layoutStart);
  assert.ok(layoutStart >= 0 && layoutEnd > layoutStart, "flowAutoLayoutNodes 存在");
  const layout = new Function(client.slice(layoutStart, layoutEnd + 7) + "; return flowAutoLayoutNodes;")();
  const nodes = [
    { id: "rtt", type: "rtt", x: 0, y: 0, config: { channels: 3 } },
    { id: "serial", type: "serial", x: 0, y: 0, config: { channels: 8 } },
    { id: "graph", type: "graph", x: 0, y: 0, config: { chartType: "bar" } },
  ];
  const edges = [{ id: "e", from: { nodeId: "serial", port: "ch1" }, to: { nodeId: "graph", port: "in" } }];
  const sizes = { rtt: { width: 210, height: 167 }, serial: { width: 230, height: 220 }, graph: { width: 418, height: 348 } };
  const out = layout(nodes, edges, sizes);
  const boxes = out.map((node) => ({ ...node, width: sizes[node.id].width, height: sizes[node.id].height }));
  for (let i = 0; i < boxes.length; i += 1) {
    for (let j = i + 1; j < boxes.length; j += 1) {
      const a = boxes[i];
      const b = boxes[j];
      const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
      const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
      assert.ok(!(overlapX > 0 && overlapY > 0), a.id + " 与 " + b.id + " 不重叠");
    }
  }
  assert.ok(out.find((node) => node.id === "serial").y >= out.find((node) => node.id === "rtt").y + 167 + 36, "同列下一张卡片让开上一张的实际高度");
  assert.ok(out.find((node) => node.id === "graph").x >= out.find((node) => node.id === "serial").x + 230 + 56, "下一列让开本列最宽的实际宽度");
  assert.deepEqual(out.find((node) => node.id === "serial").config, { channels: 8 }, "整理不改节点配置");
  const fitStart = client.indexOf("function fitFlowView(");
  const fitEnd = client.indexOf("function autoLayoutFlow(", fitStart);
  const fit = client.slice(fitStart, fitEnd);
  assert.ok(fit.includes("const sizes = measureFlowNodeBoxes();") && fit.includes("maxY = Math.max(maxY, node.y + height);"), "适应视图使用实测节点高度");
  assert.ok(!fit.includes("node.y + 110"), "不再按固定 110px 估算卡片高度");
  const auto = client.slice(fitEnd, client.indexOf("const clearPending =", fitEnd));
  assert.ok(auto.includes("flowAutoLayoutNodes(nodes, flow.flow.edges, measureFlowNodeBoxes())"), "整理使用实测节点尺寸");
});

test("S469：框选批量删除只记一条历史，一次撤销全部恢复", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const removeStart = client.indexOf("const removeNodes = useCallback(");
  const removeEnd = client.indexOf("const removeEdge = useCallback(", removeStart);
  assert.ok(removeStart >= 0 && removeEnd > removeStart, "useFlow 暴露批量删除");
  const remove = client.slice(removeStart, removeEnd);
  assert.ok(remove.includes("current.nodes.filter((node) => !drop.has(node.id))") && remove.includes("commitActive(next);"), "批量删除只提交一次快照，模块编辑器内也只更新定义");
  assert.ok(remove.includes("current.edges.filter((edge) => !drop.has(edge.from.nodeId) && !drop.has(edge.to.nodeId))"), "同时清理关联边");
  const keyStart = client.indexOf('if (event.key === "Delete" || event.key === "Backspace")');
  const key = client.slice(keyStart, keyStart + 500);
  assert.ok(key.includes("flow.removeNodes(multiSelected);"), "多选 Delete/Backspace 调用批量删除");
  assert.ok(!key.includes("for (const id of multiSelected) flow.removeNode(id);"), "不再逐个提交多选删除");
  assert.ok(client.includes("removeNodes: removeNodes,"), "hook 返回值可调用");
});

test("S470：仪表盘按所选通道端口取值，并为无 text 的数值输出生成显示文本", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const cardStart = client.indexOf("const nodeState = result.values?.[node.id];", client.indexOf("const renderWidgetCard"));
  const card = client.slice(cardStart, cardStart + 1100);
  assert.ok(cardStart > 0 && card.includes("nodeState.outputs?.[widget.port]"), "通道卡片读取所选 CH 端口");
  assert.ok(card.includes("result.portHistories?.[node.id]?.[widget.port]"), "通道卡片历史只取该通道");
  assert.ok(client.includes("const displayText = current?.ok === true ? (current.text ?? flowFormatValue(current.value, current.type)) : \"—\";"), "数值卡片支持只有 value/type 的节点输出");
  const grab = (name) => {
    const start = client.indexOf("function " + name + "(");
    const end = client.indexOf("\n    }\n", start);
    assert.ok(start >= 0 && end > start, name + " 必须在 client.js 里");
    return client.slice(start, end + 7);
  };
  const constStart = client.indexOf("const FLOW_STORAGE_PREFIX");
  const constEnd = client.indexOf("function readCanvasInterval");
  const api = new Function(
    client.slice(constStart, constEnd) + grab("flowTopo") + grab("flowAsNumber") + grab("flowTruth") + grab("flowFormatValue") + grab("flowSamplePlotTime") + grab("flowExpandRuntime") + grab("evaluateFlow")
      + "; return { evaluateFlow };",
  )();
  const nodes = [
    { id: "serial", type: "serial", config: { port: "COM5", protocol: "text", channels: 2 } },
    { id: "dbl", type: "math", config: { op: "mul" } },
    { id: "c", type: "constant", config: { value: 2 } },
  ];
  const edges = [{ id: "e", from: { nodeId: "serial", port: "ch1" }, to: { nodeId: "dbl", port: "a" } }, { id: "e2", from: { nodeId: "c", port: "value" }, to: { nodeId: "dbl", port: "b" } }];
  const samples = [{ seq: 1, t: 0, at: 1000, values: {}, channels: { serial: [3, 7] } }, { seq: 2, t: 100, at: 1100, values: {}, channels: { serial: [5, 9] } }];
  const out = api.evaluateFlow({ nodes, edges }, samples, null);
  assert.equal(out.values.serial.outputs.ch1.value, 5, "ch1 最新值");
  assert.equal(out.values.serial.outputs.ch2.value, 9, "ch2 最新值");
  assert.deepEqual(out.portHistories.serial.ch1, [3, 5], "ch1 独立历史");
  assert.deepEqual(out.portHistories.serial.ch2, [7, 9], "ch2 独立历史");
  assert.equal(out.values.dbl.value, 10, "数学节点输出 5×2");
});

test("S471：行列缩小或重置布局无空间时拒绝覆盖，避免卡片重叠", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const start = client.indexOf("const layoutsOverlap = (layouts) => {");
  const end = client.indexOf("};", start);
  assert.ok(start > 0 && end > start, "layoutsOverlap 存在");
  const source = "const rectClash = (left, right) => left.col < right.col + right.colSpan && left.col + left.colSpan > right.col && left.row < right.row + right.rowSpan && left.row + left.rowSpan > right.row;" + client.slice(start, end + 2) + "; return layoutsOverlap;";
  const overlaps = new Function(source)();
  assert.equal(overlaps({ a: { col: 0, row: 0, colSpan: 6, rowSpan: 3 }, b: { col: 4, row: 3, colSpan: 6, rowSpan: 4 }, c: { col: 0, row: 0, colSpan: 6, rowSpan: 4 } }), true, "检测到重叠回退");
  assert.equal(overlaps({ a: { col: 0, row: 0, colSpan: 6, rowSpan: 3 }, b: { col: 6, row: 0, colSpan: 6, rowSpan: 3 } }), false, "并排正常");
  const change = client.slice(client.indexOf("const changeGrid = (nextCols, nextRows) => {"), client.indexOf("const resetLayout = () => {"));
  assert.ok(change.includes("if (layoutsOverlap(resolved))") && change.includes("网格空间不足，无法调整行列"), "无空间时拒绝调整行列");
  const reset = client.slice(client.indexOf("const resetLayout = () => {"), client.indexOf("const exportDashboard = () => {"));
  assert.ok(reset.includes("if (layoutsOverlap(resolveLayouts(resetWidgets, current.grid)))") && reset.includes("网格空间不足，无法重置布局"), "无空间时拒绝重置");
});

test("S472：待机画布不按旧通道缓存覆盖用户的通道数配置", () => {
  const core = readFileSync(new URL("../client/src/01-core.js", import.meta.url), "utf8");
  const marker = "/* 只有真正采集时才按在线列数同步端口；待机页面的旧通道缓存不能覆盖用户配置。 */";
  const start = core.indexOf(marker);
  assert.ok(start > 0, "自动同步有采集态门控注释");
  const effect = core.slice(start, start + 1300);
  assert.ok(effect.includes('if (activity !== "canvas" || flowChannelRunning !== true || flowChannelPaused === true) return;'), "仅运行且未暂停时同步");
  assert.ok(effect.includes("[activity, flowChannelRunning, flowChannelPaused, flowChannelSources.version, flow.flow.nodes, flow.updateConfig]"), "状态变化会触发自动同步检查");
});

test("S473：暂停只冻结曲线并保留缓存，继续从原图接着画；不再保留重复的停止按钮", () => {
  const core = readFileSync(new URL("../client/src/01-core.js", import.meta.url), "utf8");
  const stopStart = core.indexOf("stop: () => {\n            /* 停止只冻结当前曲线");
  const stopEnd = core.indexOf("          pause: () =>", stopStart);
  assert.ok(stopStart > 0 && stopEnd > stopStart, "通道停止实现存在");
  const stop = core.slice(stopStart, stopEnd);
  assert.ok(stop.includes("if (flowChannelRunning) setFlowChannelPaused(true);"), "停止转为冻结");
  assert.ok(!stop.includes("setFlowChannelRunning(false)"), "停止不再把会话退回未运行");
  assert.ok(!stop.includes("reset()"), "停止不清空通道缓存");
  const flow = readFileSync(new URL("../client/src/02-flow.js", import.meta.url), "utf8");
  assert.ok(!flow.includes('}, "停止"),') && !flow.includes('title: "停止采集并保留当前曲线，之后可点击继续"'), "侧栏不再重复渲染停止按钮");
  const clearAt = flow.indexOf('}, "清空采样"),');
  const actionButtons = flow.slice(flow.lastIndexOf('e(\n          "div",', clearAt), clearAt + '}, "清空采样"),'.length);
  assert.ok(actionButtons.includes('}, running ? "暂停" : "继续")') && actionButtons.includes('}, "清空采样")'), "运行时只保留暂停/继续与清空采样");
  assert.ok(!actionButtons.includes('"停止"'), "暂停与清空之间没有多余的停止按钮");
  const pauseButton = flow.slice(flow.indexOf("void (state === \"running\" ? monitor.pause() : monitor.resume());"), flow.indexOf("}, running ? \"暂停\" : \"继续\")"));
  assert.ok(pauseButton.includes("if (channelRuntime !== null && channelRuntime.running === true)") && pauseButton.includes("channelRuntime.resume()") && pauseButton.includes("channelRuntime.pause()"), "混合流程的暂停/继续同时控制两套运行时");
});

test("S474：探针配置与 ELF 配置默认放进画布且不重复、不压住已有节点", () => {
  const flow = readFileSync(new URL("../client/src/02-flow.js", import.meta.url), "utf8");
  const dashboard = readFileSync(new URL("../client/src/03-canvas-dashboard.js", import.meta.url), "utf8");
  const helper = flow.slice(flow.indexOf("function flowWithDefaultConfigNodes(flow)"), flow.indexOf("/**\n     * 按拓扑层级自动摆位"));
  assert.ok(helper.includes('for (const type of ["probe", "elf"])'), "默认只补探针配置和 ELF 配置两类节点");
  assert.ok(helper.includes("if (nodes.some((node) => node.type === type)) continue;"), "已有同类配置节点时不重复添加");
  assert.ok(helper.includes("flowDefaultSpot(nodes, flowNodeWidth(node), 76)"), "按已有节点占用位置寻找默认位置");
  assert.ok(flow.includes("const hits = (x, y) => nodes.some((node) => {") && flow.includes("return x < node.x + otherWidth + 24"), "默认节点位置避开已有节点并保留间隔");
  assert.ok(flow.includes("function flowStarter() {\n      return flowWithDefaultConfigNodes(flowEmpty());"), "新画布由两个默认配置节点起步");
  const read = flow.slice(flow.indexOf("function readFlow(projectDir)"), flow.indexOf("function writeFlow(projectDir, flow)"));
  assert.ok(read.includes("if (raw === null || raw === \"\") return flowStarter();") && read.includes("return flowWithDefaultConfigNodes(flowSanitize(JSON.parse(raw)));"), "本地流程读取也补齐默认配置节点");
  assert.ok(flow.includes("const next = flowWithDefaultConfigNodes(sanitized);") && flow.includes("if (value.migrated === true || addedDefaults)"), "旧工程流程补入默认配置节点后写回");
  assert.ok(flow.includes("commit(Object.assign(flowStarter(), { definitions:") && flow.includes("commit(flowWithDefaultConfigNodes(flowSanitize(next)));"), "清空保留默认节点与模块定义，加载流程不丢默认节点");
  assert.ok(dashboard.includes("只保留默认的探针配置与 ELF 配置节点"), "清空提示说明保留两个默认节点");
});

test("S475：暂停不计入图表时间轴，变量 Monitor 与通道流程都不留下空白段", () => {
  const flow = readFileSync(new URL("../client/src/02-flow.js", import.meta.url), "utf8");
  const service = readFileSync(new URL("../src/engine/monitor/service.ts", import.meta.url), "utf8");
  assert.ok(flow.includes("function flowSamplePlotTime(sample)") && flow.includes("return Number.isFinite(logical) ? logical : Number(sample?.at);"), "图表优先使用不含暂停的逻辑时间 t，旧数据回退 at");
  assert.ok(!flow.includes("props.samples.slice(-visible.length).map((sample) => Number(sample.at ?? sample.t))") && !flow.includes("props.samples.map((sample) => Number(sample.at ?? sample.t))"), "变量采样图表不再用墙钟 at 画时间轴");
  assert.ok(flow.includes("props.samples.slice(-visible.length).map((sample) => flowSamplePlotTime(sample))") && flow.includes("props.samples.map((sample) => flowSamplePlotTime(sample))"), "实时曲线和多曲线统一使用逻辑时间");
  assert.ok(flow.includes("Number.isFinite(Number(trigger.triggeredT)) ? Number(trigger.triggeredT) : null"), "触发线也使用逻辑时间坐标");
  const hookStart = flow.indexOf("function useFlowChannelSources(flow, active, collecting)");
  const hook = flow.slice(hookStart, flow.indexOf("function flowValidateChannelNode(", hookStart));
  assert.ok(hook.includes("const clockRef = React.useRef({ pausedTotalMs: 0, pausedAt: 0 });"), "通道流按运行时钟累计暂停时长");
  assert.ok(hook.includes("clock.pausedTotalMs += Math.max(0, Date.now() - clock.pausedAt);"), "继续时记入刚刚冻结的时长");
  assert.ok(hook.includes("const t = rawT - clockRef.current.pausedTotalMs;"), "继续后的原始帧时间戳压缩掉暂停间隔");
  assert.ok(hook.includes("cutoffRef.current = Math.max(cutoffRef.current, Date.now());"), "暂停/清空期间缓存的旧帧不会混进新时间轴");
  assert.ok(hook.includes("clockRef.current.pausedTotalMs = 0;") && hook.includes("clockRef.current.pausedAt = collectingRef.current === true ? 0 : cutoffRef.current;"), "清空重置时间平移");
  assert.ok(service.includes("runtime.pausedTotalMs += Math.max(0, resumedAt - runtime.pausedAt)") && service.includes("const sampleT = at - runtime.startedAt - runtime.pausedTotalMs;"), "服务端样本 t 扣除暂停时长，at 保留真实 Unix 时间");
  assert.ok(service.includes("runtime.triggeredT = 0;") && service.includes("triggeredT: runtime.triggeredT"), "触发标记同步返回逻辑时间位置");
});

test("S476：无限画布不设边界，负坐标与远坐标节点仍可绘制、缩放到 10% 并动态取景", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const flow = readFileSync(new URL("../client/src/02-flow.js", import.meta.url), "utf8");
  const dashboard = readFileSync(new URL("../client/src/03-canvas-dashboard.js", import.meta.url), "utf8");
  assert.ok(!client.includes("FLOW_WORLD"), "客户端不再有固定世界边界常量");
  assert.ok(client.includes("const FLOW_ZOOM_MIN = 0.1;") && client.includes("const FLOW_ZOOM_MAX = 4;"), "无限画布支持 10%–400% 缩放");
  assert.ok(flow.includes("x: Math.round(Number(drop.x) - width / 2)") && flow.includes("y: Math.round(Number(drop.y) - height / 2)"), "从节点库拖入时按落点定位，不夹回固定边界");
  assert.ok(!flow.includes("Math.min(FLOW_WORLD") && dashboard.includes("x: origin.nodeX + (moveEvent.clientX - origin.x) / dragScale") && dashboard.includes("flow.updateNode(node.id, { x: finalX, y: finalY });"), "节点可拖到负坐标与远景，不再强制 Math.max(0)");
  assert.ok(dashboard.includes("const dragScale = Number.isFinite(view.scale) && view.scale > 0 ? view.scale : 1;") && dashboard.includes("return { x: (clientX - rect.left - view.x) / scale, y: (clientY - rect.top - view.y) / scale };"), "拖拽与接线按当前视图矩阵换算坐标");
  const grab = (name, source = dashboard) => {
    const start = source.indexOf("function " + name + "(");
    assert.ok(start >= 0, name + " 存在");
    const end = source.indexOf("\n    }\n", start);
    assert.ok(end > start, name + " 完整");
    return source.slice(start, end + 7);
  };
  const api = new Function("flowNodeWidth", "flowNodeHeight", grab("flowMiniMapBounds") + "\n" + grab("flowCanvasSvgBounds") + "; return { flowMiniMapBounds, flowCanvasSvgBounds };")(
    (node) => Number.isFinite(node.width) ? node.width : 196,
    (node) => Number.isFinite(node.height) ? node.height : null,
  );
  const nodes = [{ id: "neg", x: -4200, y: -3100, width: 196 }, { id: "far", x: 12000, y: 9000, width: 236, height: 360 }];
  const svg = api.flowCanvasSvgBounds(nodes);
  assert.ok(svg.x <= -4200 && svg.y <= -3100, "动态 SVG 边界覆盖负坐标");
  assert.ok(svg.x + svg.width >= 12236 && svg.y + svg.height >= 9360, "动态 SVG 边界覆盖远处节点");
  const map = api.flowMiniMapBounds(nodes, { x: 0, y: 0, scale: 1 }, { width: 900, height: 520 });
  assert.ok(map.x <= -4200 && map.y <= -3100 && map.x + map.width >= 12236 && map.y + map.height >= 9360, "小地图同时覆盖全部节点和当前视口");
  const panned = api.flowMiniMapBounds(nodes, { x: 50000, y: 30000, scale: 0.5 }, { width: 900, height: 520 });
  assert.ok(panned.x <= -100000 && panned.y <= -29200, "视野平移到负世界坐标后，小地图仍包含视口矩形");
  assert.ok(dashboard.includes("viewBox: bounds.x + \" \" + bounds.y + \" \" + bounds.width + \" \" + bounds.height"), "小地图使用动态 viewBox");
  assert.ok(dashboard.includes("viewBox: [canvasSvgBounds.x, canvasSvgBounds.y, canvasSvgBounds.width, canvasSvgBounds.height].join(\" \")"), "连线层使用节点范围的动态 viewBox");
  assert.ok(client.includes(".d32-flow-world { position: absolute; left: 0; top: 0; width: 0; height: 0; overflow: visible; transform-origin: 0 0; }"), "无限世界层不占固定尺寸，子节点与连线可溢出绘制");
  const placement = new Function("flowNodeWidth", "flowNodeHeight", grab("flowDefaultSpot", flow) + "; return flowDefaultSpot;")((node) => node.width ?? 196, (node) => node.height ?? null);
  const blockers = [];
  for (let row = 0; row <= 10; row += 1) for (let col = 0; col < 4; col += 1) blockers.push({ id: "b" + row + "-" + col, x: 48 + col * 300, y: 48 + row * 168, width: 196, height: 180 });
  const beyond = placement(blockers, 196, 180);
  assert.ok(beyond.y > 1400, "旧世界高度被占满后仍能继续向下找到新位置");
});
test("S477：节点库按用途分成四类树，可独立展开折叠并保存状态", () => {
  const flow = readFileSync(new URL("../client/src/02-flow.js", import.meta.url), "utf8");
  const orderSource = flow.match(/const FLOW_PALETTE_ORDER = (\[[^\n]+\]);/u);
  const groupsSource = flow.match(/const FLOW_PALETTE_GROUPS = (\[[\s\S]*?\]);\n    const FLOW_PALETTE_OPEN_KEY/u);
  assert.ok(orderSource && groupsSource, "节点顺序与分类表存在");
  const order = JSON.parse(orderSource[1]);
  const groups = new Function("return " + groupsSource[1])();
  assert.deepEqual(groups.map((group) => group.label), ["数据源", "运算与处理", "逻辑与控制", "可视化"], "四类节点库名称");
  assert.deepEqual(groups.map((group) => group.types.length), [6, 8, 7, 11], "新增手动注入、LED、告警、注释后各分类数量");
  assert.ok(groups[1].types.includes("rbe") && groups[2].types.includes("timing"), "变化检测归运算与处理，延时与定时归逻辑与控制");
  assert.ok(groups[0].types.includes("inject") && groups[3].types.includes("led") && groups[3].types.includes("notify") && groups[3].types.includes("note"), "手动注入归数据源，LED/告警/注释归可视化");
  const catalogBody = flow.slice(flow.indexOf("const FLOW_CATALOG = {"), flow.indexOf("/* 多曲线使用单个输入口承载多路连接"));
  const catalogTypes = new Set(Array.from(catalogBody.matchAll(/^      ([a-z]+): \{$/gmu), (match) => match[1]));
  assert.ok(catalogTypes.size >= 20, "节点目录解析成功");
  assert.equal(groups.length, 4);
  for (const group of groups) {
    assert.ok(group.id && group.label && Array.isArray(group.types) && group.types.length > 0, "每个分类有标识、名称与节点");
    assert.equal(new Set(group.types).size, group.types.length, "同一分类内无重复节点");
    for (const type of group.types) assert.ok(catalogTypes.has(type), "分类中的节点存在于节点目录：" + type);
  }
  const flattened = groups.flatMap((group) => group.types);
  assert.equal(new Set(flattened).size, flattened.length, "节点不跨分类重复");
  assert.deepEqual(flattened.slice().sort(), order.slice().sort(), "分类树覆盖节点库全部非配置节点");
  assert.ok(flow.includes("useState(readFlowPaletteOpen)"), "分类展开状态独立初始化");
  assert.ok(flow.includes('className: "d32-flow-palette-group-head"') && flow.includes('role: "treeitem"') && flow.includes('"aria-expanded": open') && flow.includes('"aria-controls": "d32-flow-palette-group-" + group.id'), "每类有可访问的展开折叠标题");
  assert.ok(flow.includes("onClick: () => togglePaletteGroup(group.id)") && flow.includes("[id]: previous[id] !== true") && flow.includes("localStorage.setItem(FLOW_PALETTE_OPEN_KEY, JSON.stringify(next))"), "每类独立切换并持久化");
  assert.ok(flow.includes("open\n                ? e(\"div\"") && flow.includes("role: \"tree\"") && flow.includes('"aria-label": "节点库分类"'), "折叠类只隐藏自身节点");
  assert.ok(flow.includes('title: item.hint') && flow.includes("onClick: () => flow.addNode(type)") && flow.includes('event.dataTransfer.setData("application/x-dsh-flow-type", type)'), "分类后的节点保留悬停说明、点击添加与拖拽");
});

test("S478：新增变化检测 RBE、延时/去抖/展宽与窗口标准差，并校验配置", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const grab = (name) => {
    const start = client.indexOf("function " + name + "(");
    assert.ok(start >= 0, name + " 必须在 client.js 里");
    const end = client.indexOf("\n    }\n", start);
    assert.ok(end > start, name + " 要有收尾");
    return client.slice(start, end + 7);
  };
  const constStart = client.indexOf("const FLOW_STORAGE_PREFIX");
  const constEnd = client.indexOf("function readCanvasInterval");
  const src = client.slice(constStart, constEnd) + grab("flowTopo") + grab("flowAsNumber") + grab("flowTruth") + grab("flowFormatValue") + grab("flowSamplePlotTime") + grab("flowExpandRuntime") + grab("evaluateFlow")
    + "; return { evaluateFlow, FLOW_STATS_OPS, FLOW_TIMING_MODES, FLOW_CATALOG };";
  const api = new Function(src)();
  assert.equal(api.FLOW_CATALOG.rbe.label, "变化检测");
  assert.equal(api.FLOW_CATALOG.timing.label, "延时与定时");
  assert.deepEqual(api.FLOW_CATALOG.rbe.outputs.map((port) => port.id), ["value", "changed"], "变化检测同时输出保持值与变化布尔");
  assert.equal(api.FLOW_STATS_OPS.std, "窗口标准差");
  assert.deepEqual(Object.keys(api.FLOW_TIMING_MODES), ["delay", "debounce", "stretch"]);
  assert.ok(client.includes('FLOW_STATS_OPS = { avg: "窗口平均", min: "窗口最小", max: "窗口最大", rms: "窗口 RMS", std: "窗口标准差", p2p: "峰峰值", last: "最新值" }'));
  assert.ok(client.includes('node.type === "rbe"') && client.includes("变化检测「") && client.includes("的死区必须是非负数字"), "RBE 配置校验");
  assert.ok(client.includes("延时与定时「") && client.includes("的时间必须在 0–600000 ms 之间"), "定时时间范围校验");
  assert.ok(client.includes('key: "rbeDeadband"') && client.includes('key: "timingMode"') && client.includes('key: "timingMs"') && client.includes('key: "timingInitial"'), "新节点有检查器配置项");
  assert.ok(client.includes("首个有效样本置位 changed") && client.includes("输入改变后需保持至少 ms 才更新") && client.includes("期间可再次触发延长"), "节点内说明三种处理语义");
  const variable = { id: "x", type: "variable", config: { symbolId: "x" } };
  const image = { symbols: [{ id: "x", name: "x", selectable: true }] };
  const edge = (id, fromNode, fromPort, toNode, toPort) => ({ id: id, from: { nodeId: fromNode, port: fromPort }, to: { nodeId: toNode, port: toPort } });
  const makeSamples = (values, dt = 100) => values.map((value, index) => ({
    seq: index + 1, t: index * dt, at: 5000 + index * dt,
    values: { x: { ok: true, value: value, text: String(value), raw: "0x00" } },
  }));
  const stdOut = api.evaluateFlow({ nodes: [variable, { id: "s", type: "stats", config: { op: "std", window: 3 } }], edges: [edge("e0", "x", "value", "s", "in")] }, makeSamples([1, 2, 3]), image);
  assert.ok(Math.abs(stdOut.values.s.value - Math.sqrt(2 / 3)) < 1e-12, "标准差按窗口总体标准差计算");
  const stdOut2 = api.evaluateFlow({ nodes: [variable, { id: "s", type: "stats", config: { op: "std", window: 3 } }], edges: [edge("e0", "x", "value", "s", "in")] }, makeSamples([1, 2, 3, 4]), image);
  assert.ok(Math.abs(stdOut2.values.s.value - Math.sqrt(2 / 3)) < 1e-12, "标准差窗口随最新样本滑动");
  const rbeNodes = [variable, { id: "r", type: "rbe", config: { deadband: 0.5 } }, { id: "gv", type: "graph", config: {} }, { id: "gc", type: "graph", config: {} }];
  const rbeEdges = [edge("e0", "x", "value", "r", "in"), edge("e1", "r", "value", "gv", "in"), edge("e2", "r", "changed", "gc", "in")];
  const rbeOut = api.evaluateFlow({ nodes: rbeNodes, edges: rbeEdges }, makeSamples([10, 10.5, 10.6, 12, 12.4]), image);
  assert.deepEqual(rbeOut.histories.gv, [10, 10, 10.6, 12, 12], "死区内保持上次有效值，超过死区才更新输出值");
  assert.deepEqual(rbeOut.histories.gc, [1, 0, 1, 1, 0], "首个样本与超过死区的样本产生 changed 脉冲，恰好等于死区不触发");
  assert.equal(rbeOut.values.r.value, 12);
  assert.equal(rbeOut.values.r.outputs.changed.value, false);
  assert.ok(!Number.isNaN(stdOut.values.s.value) && rbeOut.values.r.raw === undefined, "输出仍为连续数值供曲线、仪表盘使用");
  const timing = (mode, ms, values, initial) => {
    const cfg = { mode: mode, ms: ms };
    if (initial !== undefined) cfg.initial = initial;
    return api.evaluateFlow({
      nodes: [variable, { id: "t", type: "timing", config: cfg }, { id: "g", type: "graph", config: {} }],
      edges: [edge("e0", "x", "value", "t", "in"), edge("e1", "t", "value", "g", "in")],
    }, makeSamples(values), image).histories.g;
  };
  assert.deepEqual(timing("delay", 150, [1, 2, 3, 4], -1), [-1, -1, 1, 2], "固定延时输出150ms前的输入，最早用初始值补齐");
  assert.deepEqual(timing("delay", 0, [1, 2, 3], -1), [1, 2, 3], "0ms 延时透传当前输入");
  assert.deepEqual(timing("debounce", 150, [0, 1, 0, 1, 1, 1, 0], 0), [0, 0, 0, 0, 0, 1, 1], "去抖忽略短脉冲，输入稳定满150ms才改输出");
  assert.deepEqual(timing("stretch", 150, [1, 0, 0, 0, 1, 0, 0], 0), [1, 1, 0, 0, 1, 1, 0], "脉冲展宽在回零后继续保持150ms且可重触发");
});

test("S479：变量写入结果包含读回校验字段，界面明确提示失败与逐字节确认", () => {
  const service = readFileSync(new URL("../src/engine/monitor/service.ts", import.meta.url), "utf8");
  const types = readFileSync(new URL("../src/engine/monitor/types.ts", import.meta.url), "utf8");
  const flow = readFileSync(new URL("../client/src/02-flow.js", import.meta.url), "utf8");
  const dashboard = readFileSync(new URL("../client/src/03-canvas-dashboard.js", import.meta.url), "utf8");
  assert.ok(types.includes("verified: boolean;") && types.includes("readRaw: string;"), "写记录公开 verified/readRaw");
  assert.ok(service.includes("readBack = await connection.readMemory(symbol.address, symbol.size)") && service.includes("!actual.equals(encoded.bytes)"), "写入后读回同地址同长度并逐字节比较");
  assert.ok(!service.includes("return finish(true, \"已写入 \" + symbol.name"), "未读回确认时不能报告写入成功");
  assert.ok(service.includes("写入读回校验失败：期望") && service.includes("已写入并读回确认"), "成功与校验失败文案区分明确");
  assert.ok(flow.includes("写入后自动读回并逐字节确认") && flow.includes("写入变量值"), "变量检查器保留写入确认并提示读回校验");
  assert.ok(dashboard.includes("notice.startsWith(\"写入失败\") ? \"var(--d32-err)\"") && dashboard.includes("d32-dash-switch") && dashboard.includes("d32-dash-slider") && dashboard.includes("d32-dash-write"), "仪表盘写入控件保留且失败提示用错误色");
});

test("S480：手动注入、注释、LED 状态灯与告警提示节点的目录、求值与界面接线", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  const dash = readFileSync(new URL("../client/src/03-canvas-dashboard.js", import.meta.url), "utf8");
  const grab = (name) => {
    const start = client.indexOf("function " + name + "(");
    assert.ok(start >= 0, name + " 必须在 client.js 里");
    const end = client.indexOf("\n    }\n", start);
    assert.ok(end > start, name + " 要有收尾");
    return client.slice(start, end + 7);
  };
  const constStart = client.indexOf("const FLOW_STORAGE_PREFIX");
  const constEnd = client.indexOf("function readCanvasInterval");
  const src = client.slice(constStart, constEnd) + grab("flowTopo") + grab("flowAsNumber") + grab("flowTruth") + grab("flowFormatValue") + grab("flowSamplePlotTime") + grab("flowExpandRuntime") + grab("evaluateFlow")
    + "; return { evaluateFlow, FLOW_CATALOG, FLOW_LED_COLORS, FLOW_NOTIFY_LEVELS };";
  const api = new Function(src)();
  assert.equal(api.FLOW_CATALOG.inject.label, "手动注入");
  assert.equal(api.FLOW_CATALOG.note.label, "注释");
  assert.equal(api.FLOW_CATALOG.led.label, "LED 状态灯");
  assert.equal(api.FLOW_CATALOG.notify.label, "告警提示");
  assert.deepEqual(api.FLOW_CATALOG.inject.outputs.map((port) => port.id), ["value"]);
  assert.equal(api.FLOW_CATALOG.note.inputs.length + api.FLOW_CATALOG.note.outputs.length, 0, "注释不接线、不参与取样");
  assert.equal(api.FLOW_CATALOG.led.outputs.length, 0);
  assert.equal(api.FLOW_CATALOG.notify.outputs.length, 0);
  assert.deepEqual(Object.keys(api.FLOW_NOTIFY_LEVELS), ["info", "warn", "error"]);
  assert.deepEqual(Object.keys(api.FLOW_LED_COLORS), ["green", "red", "amber", "blue"]);
  const variable = { id: "x", type: "variable", config: { symbolId: "x" } };
  const image = { symbols: [{ id: "x", name: "x", selectable: true }] };
  const edge = (id, fromNode, fromPort, toNode, toPort) => ({ id: id, from: { nodeId: fromNode, port: fromPort }, to: { nodeId: toNode, port: toPort } });
  const makeSamples = (values, dt = 100) => values.map((value, index) => ({
    seq: index + 1, t: index * dt, at: 10000 + index * dt,
    values: { x: { ok: true, value: value, text: String(value), raw: "0x00" } },
  }));
  const injectNode = { id: "i", type: "inject", config: { value: 12.5 } };
  const injectOut = api.evaluateFlow({ nodes: [injectNode], edges: [] }, [], image);
  assert.equal(injectOut.values.i.ok, true);
  assert.equal(injectOut.values.i.value, 12.5, "纯手动注入无硬件样本也可本地求值");
  const changedInject = api.evaluateFlow({ nodes: [{ id: "i", type: "inject", config: { value: -7 } }, { id: "g", type: "graph", config: {} }], edges: [edge("e0", "i", "value", "g", "in")] }, [], image);
  assert.equal(changedInject.values.i.value, -7, "修改注入配置后下一次求值直接使用新值");
  assert.deepEqual(changedInject.histories.g, [-7], "注入值可立即驱动下游可视化节点");
  const noteOut = api.evaluateFlow({ nodes: [{ id: "n", type: "note", config: { text: "接线说明 A→B" } }], edges: [] }, [{ t: 0, at: 10000 }], image);
  assert.equal(noteOut.values.n.type, "note");
  assert.equal(noteOut.values.n.value, "接线说明 A→B");
  const ledOut = api.evaluateFlow({
    nodes: [variable, { id: "l", type: "led", config: { color: "red" } }],
    edges: [edge("e0", "x", "value", "l", "in")],
  }, makeSamples([0, 1, 0, -2]), image);
  assert.deepEqual(ledOut.nodeHistories.l, [0, 1, 0, 1], "LED 将非零数或真映射为亮，零或假映射为灭");
  assert.equal(ledOut.values.l.type, "led");
  assert.equal(ledOut.values.l.value, true, "最后一个非零输入点亮");
  const alarms = [0, 1, 1, 0, 1, 1].map((value, index) => ({
    seq: index + 1, t: index * 100, at: 20000 + index * 100,
    values: { x: { ok: true, value: value, text: String(value), raw: "0x00" } },
  }));
  const notifyOut = api.evaluateFlow({
    nodes: [variable, { id: "al", type: "notify", config: { message: "温度超过上限", level: "error" } }],
    edges: [edge("e0", "x", "value", "al", "in")],
  }, alarms, image);
  assert.equal(notifyOut.values.al.type, "notify");
  assert.equal(notifyOut.values.al.value.count, 2, "仅两次假→真上升沿触发，持续为真不重复计数，下降沿不算");
  assert.equal(notifyOut.values.al.value.on, true);
  assert.equal(notifyOut.values.al.value.lastTriggeredAt, 20400);
  assert.equal(notifyOut.values.al.value.message, "温度超过上限");
  assert.equal(notifyOut.values.al.value.level, "error");
  const quiet = api.evaluateFlow({
    nodes: [variable, { id: "al", type: "notify", config: { message: "", level: "bogus" } }],
    edges: [edge("e0", "x", "value", "al", "in")],
  }, makeSamples([0, 0, 0]), image);
  assert.equal(quiet.values.al.value.count, 0);
  assert.equal(quiet.values.al.value.message, "触发告警");
  assert.equal(quiet.values.al.value.level, "warn");
  const simulatedAlarm = api.evaluateFlow({
    nodes: [{ id: "i", type: "inject", config: { value: 1 } }, { id: "al", type: "notify", config: { message: "模拟报警", level: "info" } }, { id: "l", type: "led", config: { color: "green" } }],
    edges: [edge("e0", "i", "value", "al", "in"), edge("e1", "i", "value", "l", "in")],
  }, [], image);
  assert.equal(simulatedAlarm.values.al.value.count, 1);
  assert.equal(simulatedAlarm.values.al.value.synthetic, true);
  assert.equal(simulatedAlarm.values.al.value.on, true);
  assert.equal(simulatedAlarm.values.l.value, true, "纯手动模拟也能点亮 LED");
  const resetAlarm = api.evaluateFlow({
    nodes: [{ id: "i", type: "inject", config: { value: 0 } }, { id: "al", type: "notify", config: { message: "模拟报警", level: "info" } }],
    edges: [edge("e0", "i", "value", "al", "in")],
  }, [], image);
  assert.equal(resetAlarm.values.al.value.on, false);
  assert.equal(resetAlarm.values.al.value.count, 0);
  assert.ok(client.includes("inputSamples.length === 0 && nodes.some((node) => node.type === \"inject\")"), "无硬件样本时给纯注入流程合成求值时钟");
  assert.ok(client.includes('const hasInject = flow.nodes.some((node) => node.type === "inject")') && client.includes("一个「手动注入」节点"), "流程校验允许纯手动注入流程");
  assert.ok(client.includes("手动注入是本地模拟输入：修改注入值后下游立即更新，无需启动硬件采集。"), "点击运行时说明纯注入流程无需硬件采集");
  assert.ok(client.includes("function FlowLedLamp(props)") && client.includes("function FlowNotifyBadge(props)") && client.includes("function FlowInjectField(props)") && client.includes("function FlowNoteView(props)"), "四个新节点的画布控件存在");
  assert.ok(client.includes("onInjectValue: node.type === \"inject\" ? (value) => flow.updateConfig(node.id, { value: value }) : undefined"), "画布手动注入把数值写回本地节点配置");
  assert.ok(client.includes('key: "injectValue"') && client.includes('key: "noteText"') && client.includes('key: "ledColor"') && client.includes('key: "notifyMessage"') && client.includes('key: "notifyLevel"'), "四个新节点的检查器配置项");
  assert.ok(client.includes('d32-btn d32-flow-inject-apply') && client.includes('"aria-label": (props.label ?? "手动注入") + " 数值"'), "注入节点有可访问的数字输入与注入按钮");
  assert.ok(dash.includes('injectNode = node.type === "inject"') && dash.includes("onInject: injectNode ? (value) => flow.updateConfig(node.id, { value: value }) : null"), "仪表盘中的注入节点不复用目标内存写入而改本地模拟值");
  assert.ok(dash.includes('setNotice("已注入 " + flowFormatValue(number, "number") + "（仅本地模拟）")'), "仪表盘注入有明确反馈");
  assert.ok(dash.includes("CANVAS_DASH_EMBED_TYPES = {") && dash.includes("led: true, notify: true, note: true"), "LED、告警、注释可嵌入仪表盘");
  assert.ok(dash.includes('className: "d32-dash-embedded-led"') && dash.includes('className: "d32-dash-embedded-notify"') && dash.includes('className: "d32-dash-embedded-note"'), "仪表盘嵌入视图支持三种新节点");
  assert.ok(dash.includes('className: "d32-canvas-alerts"') && dash.includes('className: "d32-canvas-alert"') && dash.includes('data-level": alert.level') && dash.includes("previous.slice(1)), 6000)"), "告警以带级别的页面浮层展示并约 6 秒自动消失");
  assert.ok(dash.includes("notifiedRef.current[node.id] === stamp") && dash.includes("lastTriggeredAt"), "页面通知按最近上升沿时间去重，不随重绘重复弹窗");
  assert.ok(dash.includes("if (info?.synthetic === true)") && dash.includes('const token = "sim-" + String(++syntheticSeqRef.current)') && dash.includes("delete notifiedRef.current[node.id]") && dash.includes('alert.synthetic === true ? "本地模拟"'), "纯注入复位后再次置位可重新弹窗且用唯一通知标识，显示本地模拟而非1970时间；真实历史脉冲仍按时间戳去重");
  assert.ok(client.includes("只在页面内提醒，不依赖浏览器桌面通知权限"), "通知语义明确为页内提示，不谎称系统桌面推送");
});

test("S483：变量组不再把未加载、加载失败和无候选变量混称为等待 ELF，并支持自动重试与手动重新解析", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("const symbolRetryRef = React.useRef(0);") && client.includes("symbolRetryRef.current >= 3") && client.includes("1200 * symbolRetryRef.current"), "ELF 变量表加载失败时最多自动退避重试 3 次");
  assert.ok(client.includes("if (!result.ok) {\n              setImage(null);\n              setError(result.error);\n              retryAfterFailure();"), "符号接口失败会记录实际错误并安排重试");
  assert.ok(client.includes('const refreshSymbols = useCallback(() => {\n        symbolRetryRef.current = 0;') && client.includes("setSymbolsTick((value) => value + 1);"), "手动刷新会重置失败计数并重新请求");
  assert.ok(client.includes('const symbolState = symbols.length > 0 ? "ready"') && client.includes('? "正在解析 ELF 变量表…"') && client.includes('"ELF 变量表加载失败：" + props.monitor.error') && client.includes("没有可用的 ELF 变量表。请先编译工程并确认「ELF 配置」路径正确"), "变量组变量区明确区分加载中、接口失败、没有变量表、无可用变量");
  assert.ok(client.includes('"data-group-symbol-state": symbols.length === 0 ? symbolState : "filtered"') && client.includes('style: symbols.length === 0 && symbolState === "error" ? { color: "var(--d32-err)" } : undefined'), "错误状态以错误配色并带稳定验收标记");
  assert.ok(client.includes('title: "重新读取当前 ELF 的变量表；失败时会自动重试"') && client.includes('props.monitor.loading ? "解析中…" : "重新解析"'), "变量组检查器内可直接重新解析");
  assert.ok(!client.includes("等待 ELF 变量表…"), "不再用无限等待文案掩盖加载失败或缺少 ELF");
});

test("S484：变量读取只能选择变量组已勾选的变量，取消勾选同步清理悬空绑定，并阻止重复配置节点及模块循环插入", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("const groupVariableIds = inspectorGroup === undefined ? null : flowGroupVariables(flow.flow);") && client.includes("const allowedVariableSymbols = groupVariableIds === null ? symbols : symbols.filter((symbol) => groupVariableIds.indexOf(symbol.id) >= 0);"), "已有变量组时变量读取下拉仅从组内已勾选且可采样的变量取候选；没有变量组时保持原行为");
  assert.ok(client.includes('"data-variable-symbol-select": "1"') && client.includes("这里只列出变量组中已勾选的变量"), "变量选择器明确说明其候选范围受变量组约束");
  assert.ok(client.includes('key: "__outside_group", value: currentSymbolId, disabled: true') && client.includes('"data-variable-group-mismatch": "1", role: "alert"'), "旧流程中已保存但不在组内的变量不会被偷偷替换，会保留显示并明确报错");
  assert.ok(client.includes("变量组尚未勾选任何变量。请先选中「变量组」节点，在变量清单中勾选要使用的变量。"), "空变量组时直接引导先勾选来源");
  assert.ok(client.includes("变量组勾选清单是变量读取选择范围的唯一来源；取消勾选时同步清掉悬空选择，保持编辑期就合法。") && client.includes("return symbolId !== \"\" && !allowed.has(symbolId)") && client.includes('{ symbolId: "" }') && client.includes("allowed.has(node.config.triggerVariable)"), "变量组变化时原子清理所有变量读取节点和触发变量的失效绑定");
  assert.ok(client.includes("取消勾选「") && client.includes("个变量读取选择") && client.includes('trigger ? "和触发变量" : ""') && client.includes("。继续？"), "取消被引用变量前有明确确认");
  assert.ok(client.includes("event.target.checked = true;") && client.includes("return;"), "取消确认后恢复勾选状态且不提交修改");
  assert.ok(client.includes('if (editingDefinitionRef.current === "" && (type === "probe" || type === "elf" || type === "group") && current.nodes.some((item) => item.type === type)) {'), "新增节点时从源头阻止第二份探针/ELF/变量组配置");
  assert.ok(client.includes('title: editingDefinitionId !== "" ? "模块内部不能添加硬件与采集配置节点" : exists ? item.label + "已存在（每类配置节点只能有一个）" : item.hint') && client.includes("disabled: blocked") && client.includes("draggable: !blocked"), "侧栏配置按钮在已存在或模块编辑时明确禁用，不再制造运行必失败的状态");
  assert.ok(client.includes("function flowModuleWouldCycle(definitions, ownerId, candidateId)") && client.includes("该模块已经直接或间接依赖当前模块，插入会形成循环引用") && client.includes("disabled: wouldCycle"), "模块编辑器提前禁用会直接或间接形成循环的嵌套候选");
});

test("S485：监视表默认显示变量组全部变量，每个变量可独立勾选是否显示，隐藏只影响显示而不影响采样", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.ok(client.includes("默认以表格显示变量组中的全部变量，可在节点属性中逐项勾选是否显示"), "监视表节点目录说明其默认范围与逐项显示开关");
  assert.ok(client.includes("if (groupNode !== undefined && (flow.nodes ?? []).some((node) => node.type === \"variable\" || node.type === \"table\")) return flowGroupVariables(flow);"), "变量组在有变量读取或监视表时提供整组采样清单，不会被读取节点子集裁剪");
  assert.ok(client.includes("const tableNodes = flow.nodes.filter((node) => node.type === \"table\");") && client.includes("const usesVariableGroup = groupNode !== undefined && (variableNodes.length > 0 || tableNodes.length > 0);"), "仅有变量组和监视表的流程也被视为有效采样配置");
  assert.ok(client.includes("if (type === \"table\") {") && client.includes("return { hiddenVariables: hidden };") && client.includes("source.hiddenVariables.filter((item) => typeof item === \"string\" && item !== \"\")"), "表节点显示偏好随节点配置清洗和保存，旧节点缺省为空即全部显示");
  const tableSlice = client.slice(client.indexOf("function CanvasTableView(props)"), client.indexOf("function flowMiniMapBounds"));
  assert.ok(tableSlice.includes("const hiddenVariables = Array.isArray(props.hiddenVariables) ? props.hiddenVariables : [];") && tableSlice.includes("const visibleSymbols = symbols.filter((symbol) => hiddenVariables.indexOf(symbol.id) < 0);"), "表格默认无隐藏项，逐行根据 hiddenVariables 决定是否显示");
  assert.ok(tableSlice.includes("e(\"tbody\", null, visibleSymbols.map((symbol) => {") && tableSlice.includes('"data-table-visible-count": String(visibleSymbols.length), "data-table-total-count": String(symbols.length)'), "表体只渲染未隐藏变量，并记录可见/总数量供验收");
  assert.ok(tableSlice.includes('"data-table-view-state": "all-hidden"') && tableSlice.includes("隐藏只影响显示，不影响采样"), "全部隐藏时给出明确空状态及采样不受影响的提示");
  assert.ok(client.includes("hiddenVariables: Array.isArray(node.config?.hiddenVariables) ? node.config.hiddenVariables : []"), "流程画布表节点与仪表盘嵌入表节点都把各自节点的显示偏好传给同一表格组件");
  assert.ok(client.includes("visibleTableCount === tableSymbols.length ? String(tableSymbols.length) + \" 个变量\" : \"显示 \" + String(visibleTableCount) + \" / \" + String(tableSymbols.length) + \" 个变量\""), "表节点标题实时反馈显示数量/总数");
  assert.ok(client.includes('"data-table-visibility-mode": "all-by-default"') && client.includes("勾选只控制该监视表是否显示这一行，不影响采样、变量组或其它节点。"), "属性面板明确默认全选与仅影响显示");
  assert.ok(client.includes('"aria-label": "监视表显示变量", "data-table-visibility-list": "1"') && client.includes('"data-table-variable": symbolId') && client.includes("checked: shown"), "每个候选变量都有独立受控勾选框");
  assert.ok(client.includes("? hiddenTableVariables.filter((id) => id !== symbolId)") && client.includes(": (hiddenTableVariables.indexOf(symbolId) >= 0 ? hiddenTableVariables : hiddenTableVariables.concat([symbolId]))") && client.includes("updateConfig({ hiddenVariables: nextHidden });"), "取消/恢复勾选仅增删该表节点的隐藏显示清单，不修改变量组或采样");
  assert.ok(client.includes('"aria-label": "监视表显示变量"') && client.includes("默认显示变量组中的全部变量。"), "属性面板对分组内全部变量默认 checked 且逐项可操作");
});

test("S486：画布内嵌实时曲线/多曲线节点不再吞掉普通滚轮，修饰键轴向缩放继续保留", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  assert.equal((client.match(/canvasWheelZoom: true/g) || []).length, 2, "流程节点中的实时曲线与多曲线都声明画布普通滚轮优先");
  const chart = client.slice(client.indexOf("function FlowCurveChart(props)"), client.indexOf("function flowMiniMapBounds"));
  const passIndex = chart.indexOf("if (props.canvasWheelZoom === true && event.ctrlKey !== true && event.metaKey !== true && event.shiftKey !== true) return;");
  const preventIndex = chart.indexOf("event.preventDefault();", chart.indexOf("React.useEffect(() => {\n        const host = plotRef.current;"));
  const stopIndex = chart.indexOf("event.stopPropagation();", preventIndex);
  assert.ok(passIndex >= 0 && preventIndex > passIndex && stopIndex > preventIndex, "普通滚轮在曲线 preventDefault/stopPropagation 之前直接放行，沿 DOM 冒泡到 .d32-flow-canvas");
  assert.ok(chart.includes('if (event.ctrlKey === true || event.metaKey === true) {') && chart.includes('if (event.shiftKey === true) {') && chart.includes('const step = (event.deltaY < 0 ? -1 : 1)'), "保留 Ctrl/Meta 纵轴缩放、Shift 横轴缩放和独立图表的普通滚轮平移");
  assert.ok(chart.includes('props.canvasWheelZoom === true ? "普通滚轮缩放画布" : "普通滚轮平移"'), "流程节点提示明确普通滚轮用于缩放画布，独立曲线仍为平移");
  assert.ok(client.includes('target.closest("input, select, textarea") !== null'), "画布普通滚轮仍只跳过输入控件，不跳过曲线 SVG 或按钮");
});

test("S487：全局控件缺省样式零特异性，流程组件的端口、关闭钮和折叠钮不被覆盖，端口不遮字", () => {
  const client = readFileSync(new URL("../client/client.js", import.meta.url), "utf8");
  for (const selector of [
    ":where(.d32-page button)",
    ":where(.d32-page button:hover:not(:disabled))",
    ":where(.d32-page button:active:not(:disabled))",
    ":where(.d32-page button:disabled)",
    ':where(.d32-page button[data-variant=\\"primary\\"])',
    ':where(.d32-page button[data-variant=\\"primary\\"]:hover:not(:disabled))',
    ":where(.d32-page button:focus-visible)",
    ':where(.d32-page input:not([class*=\\"cm-\\"]), .d32-page textarea:not([class*=\\"cm-\\"]), .d32-page select)',
    ':where(.d32-page input:not([class*=\\"cm-\\"]):focus, .d32-page textarea:not([class*=\\"cm-\\"]):focus, .d32-page select:focus)',
  ]) assert.ok(client.includes(selector), "缺省皮肤必须用 :where 零特异性：" + selector);
  for (const oldBase of [
    '".d32-page button { font-family',
    '".d32-page button:hover:not(:disabled) {',
    '".d32-page button:active:not(:disabled) {',
    '".d32-page button:disabled {',
    '".d32-page input:not([class*=\\"cm-\\"]),',
  ]) assert.ok(!client.includes(oldBase), "不能保留会压过组件类规则的高权重缺省选择器：" + oldBase);
  assert.ok(client.includes(".d32-flow-node-close { flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; width: 18px; height: 18px; padding: 0 !important; border: 0; background: transparent; color: var(--d32-text-3); cursor: pointer; font-size: 13px; line-height: 1; }"), "节点关闭钮恢复为无边框的弱化图标");
  assert.ok(client.includes(".d32-flow-port { position: absolute; top: 5px; width: 10px; height: 10px; box-sizing: border-box; padding: 0; border-radius: 50%; border: 1px solid var(--d32-panel); background: var(--d32-accent); cursor: crosshair; z-index: 2; }"), "端口保持 10×10 圆点、零内边距");
  assert.ok(client.includes(".d32-flow-port[data-flow-port='input'] { left: -5px; background: var(--d32-text-2); }") && client.includes(".d32-flow-port[data-flow-port='output'] { right: -5px; background: var(--d32-accent); }"), "端口仍骑在节点边界，连线几何锚点不变");
  assert.ok(client.includes(".d32-flow-chart-quote { position: absolute; z-index: 6; right: 2px; top: 2px; display: inline-flex; align-items: center; justify-content: center; height: 18px; padding: 0 6px; border: 1px solid var(--d32-line-2); border-radius: 3px; background: rgba(0, 0, 0, 0.55); color: var(--d32-text-2); font-family: var(--d32-font); font-size: 9px; line-height: 1; cursor: pointer; }"), "曲线的引用按钮恢复紧凑样式");
  assert.ok(client.includes(".d32-flow-var-add { flex: 0 0 auto; display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; padding: 0 !important; border: 1px solid var(--d32-line); border-radius: 4px; background: transparent; color: var(--d32-text-2); cursor: pointer; font-size: 14px; line-height: 1; }"), "变量添加钮恢复轻量图标样式");
  assert.ok(client.includes(".d32-flow-palette-group-head { display: flex; align-items: center; gap: 5px; width: 100%; height: 27px; padding: 0 7px; border: 0; background: var(--d32-raise); color: var(--d32-text); font-family: var(--d32-font); font-size: 11.5px; font-weight: 600; text-align: left; cursor: pointer; }"), "节点库分组头保持紧凑高度与内边距");
  assert.ok(client.includes(".d32-flow-node-body { flex: 1 1 auto; min-height: 0; padding: 4px 0 6px; overflow-x: hidden; overflow-y: auto; display: flex; flex-direction: column; }"), "节点只在纵向放不下时滚动，端口外伸不产生横向滚动条");
});
