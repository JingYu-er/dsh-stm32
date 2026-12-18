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
    const FLOW_HISTORY_LIMIT = 20000;
    const FLOW_GRAPH_WINDOW_DEFAULT = 5000;
    const FLOW_GRAPH_WINDOW_MAX = FLOW_HISTORY_LIMIT;
    const FLOW_CHANNEL_ROW_LIMIT = FLOW_HISTORY_LIMIT;
    const MONITOR_SAMPLE_LIMIT = FLOW_HISTORY_LIMIT;
    const FLOW_MATH_OPS = { add: "A + B", sub: "A − B", mul: "A × B", div: "A ÷ B", min: "min(A, B)", max: "max(A, B)" };
    const FLOW_FUNC_OPS = { sin: "sin(x)", cos: "cos(x)", abs: "abs(x)", clamp: "clamp(x, 下限, 上限)" };
    const FLOW_TRIGGER_MODES = { rising: "上升沿", falling: "下降沿" };
    const FLOW_COMPARE_OPS = { gt: "A > B", gte: "A ≥ B", lt: "A < B", lte: "A ≤ B", eq: "A = B", ne: "A ≠ B" };
    const FLOW_LOGIC_OPS = { and: "A 与 B", or: "A 或 B", xor: "A 异或 B" };
    const FLOW_STATS_OPS = { avg: "窗口平均", min: "窗口最小", max: "窗口最大", rms: "窗口 RMS", p2p: "峰峰值", last: "最新值" };
    const FLOW_GRAPH_TYPES = { line: "波形", bar: "条形图", histogram: "直方图", spectrum: "频域" };
    const FLOW_CHART_BUCKET_OPTIONS = [8, 16, 24, 32, 48, 64];
    const FLOW_CHART_FFT_SIZE_OPTIONS = [256, 512, 1024, 2048, 4096];
    const FLOW_CHART_FFT_WINDOWS = { hann: "Hann", hamming: "Hamming", blackman: "Blackman", rect: "矩形" };
    const FLOW_CHART_BAR_AGGREGATES = { mean: "平均", max: "最大", min: "最小" };
    const FLOW_CHANNEL_TYPES = ["serial", "bt", "wifi", "rtt"];
    const FLOW_CURVES_MAX_INPUTS = 8;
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
      serial: {
        label: "串口",
        icon: "plug",
        hint: "串口数据源：协议与通道页一致，输出口随检测到的通道数生成",
        inputs: [],
        outputs: [],
        width: 210,
      },
      bt: {
        label: "蓝牙",
        icon: "broadcast",
        hint: "蓝牙数据源：支持 SPP 虚拟串口与 BLE 通知，输出口随检测到的通道数生成",
        inputs: [],
        outputs: [],
        width: 210,
      },
      wifi: {
        label: "WiFi",
        icon: "globe",
        hint: "WiFi 数据源：TCP 或 UDP 读取通道，输出口随检测到的通道数生成",
        inputs: [],
        outputs: [],
        width: 210,
      },
      rtt: {
        label: "RTT",
        icon: "radio-tower",
        hint: "RTT 数据源：OpenOCD 或 probe-rs 读取通道，输出口随检测到的通道数生成",
        inputs: [],
        outputs: [],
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
      formula: {
        label: "公式",
        icon: "symbol-operator",
        hint: "表达式计算：可用 a、b、c 与 sin/cos/sqrt/min/max 等函数",
        inputs: [{ id: "a", label: "A", type: "number" }, { id: "b", label: "B", type: "number" }, { id: "c", label: "C", type: "number" }],
        outputs: [{ id: "value", label: "结果", type: "number" }],
      },
      stats: {
        label: "统计",
        icon: "graph",
        hint: "窗口平均值/最小/最大/RMS/峰峰值/最新值",
        inputs: [{ id: "in", label: "输入", type: "number" }],
        outputs: [{ id: "value", label: "统计值", type: "number" }],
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
      radar: {
        label: "雷达图",
        icon: "graph",
        hint: "连接 3–8 个数值输入，按各轴最近 120 样本量程归一化绘制雷达图",
        width: 260,
        inputs: [
          { id: "v1", label: "轴 1", type: "number", optional: true },
          { id: "v2", label: "轴 2", type: "number", optional: true },
          { id: "v3", label: "轴 3", type: "number", optional: true },
          { id: "v4", label: "轴 4", type: "number", optional: true },
          { id: "v5", label: "轴 5", type: "number", optional: true },
          { id: "v6", label: "轴 6", type: "number", optional: true },
          { id: "v7", label: "轴 7", type: "number", optional: true },
          { id: "v8", label: "轴 8", type: "number", optional: true },
        ],
        outputs: [],
      },
      attitude: {
        label: "3D 姿态",
        icon: "pulse",
        hint: "连接 Roll / Pitch / Yaw（单位度），显示 3D 姿态立方体；未连接的轴按 0 度",
        width: 260,
        inputs: [
          { id: "roll", label: "Roll", type: "number", optional: true },
          { id: "pitch", label: "Pitch", type: "number", optional: true },
          { id: "yaw", label: "Yaw", type: "number", optional: true },
        ],
        outputs: [],
      },
      activity: {
        label: "信号活动",
        icon: "pulse",
        hint: "显示输入最近 40 个样本的跳变热力条和变化次数",
        width: 260,
        inputs: [{ id: "in", label: "输入", type: "number" }],
        outputs: [],
      },
      table: {
        label: "监视表",
        icon: "table",
        hint: "以表格显示流程中所有变量的当前值、变化、最小/最大/平均/RMS、地址、类型与原始字节",
        width: 520,
        inputs: [],
        outputs: [],
      },
      curves: {
        label: "多曲线",
        icon: "graph-line",
        hint: "将 1–8 路数值输入接入同一输入口，在同一坐标系叠加显示各输入最近 " + FLOW_HISTORY_LIMIT + " 样本曲线（共用量程）",
        width: 280,
        inputs: [
          { id: "in", label: "输入", type: "number", optional: true, multiple: true, maxConnections: FLOW_CURVES_MAX_INPUTS },
        ],
        outputs: [],
      },
    };
    /* 多曲线使用单个输入口承载多路连接；兼容旧版 v1–v8 独立输入口。 */
    function flowResolveInputPort(nodeType, portId) {
      const catalog = FLOW_CATALOG[nodeType];
      if (catalog === undefined) return null;
      const raw = String(portId ?? "");
      const direct = catalog.inputs.find((port) => port.id === raw);
      if (direct !== undefined) return direct;
      if (nodeType === "curves" && /^v[1-8]$/u.test(raw)) {
        return catalog.inputs.find((port) => port.id === "in") ?? null;
      }
      return null;
    }
    const FLOW_CONFIG_TYPES = ["probe", "elf", "group"];
    const FLOW_PALETTE_ORDER = ["serial", "bt", "wifi", "rtt", "variable", "constant", "math", "formula", "stats", "func", "map", "filter", "limit", "compare", "invert", "logic", "select", "trigger", "display", "log", "graph", "radar", "attitude", "activity", "table", "curves"];

    /** 通道类数据源节点按检测到的通道数生成动态输出口（CH1、CH2…）。 */
    function flowChannelCount(node) {
      const raw = Number(node?.config?.channels);
      return Number.isInteger(raw) && raw > 0 ? Math.min(64, raw) : 0;
    }

    function flowNodeOutputs(node) {
      const catalog = FLOW_CATALOG[node?.type];
      if (FLOW_CHANNEL_TYPES.indexOf(node?.type) >= 0) {
        const count = flowChannelCount(node);
        return Array.from({ length: count }, (_, index) => ({
          id: "ch" + String(index + 1),
          label: "CH" + String(index + 1),
          type: "number",
        }));
      }
      return catalog !== undefined && Array.isArray(catalog.outputs) ? catalog.outputs : [];
    }

    function flowSourceProtocol(node) {
      const protocol = String(node?.config?.protocol ?? "text");
      return WAVE_PROTOCOLS.some((item) => item.key === protocol) ? protocol : "text";
    }

    function flowSourceWaveConfig(node) {
      const cfg = flowDefaultConfig(node.type, node.config);
      cfg.source = node.type;
      cfg.protocol = flowSourceProtocol(node);
      return cfg;
    }

    function flowChannelPortId(index) {
      return "ch" + String(index + 1);
    }

    /**
     * 把通道数据源的行合并进流程样本。
     * 有 monitor 样本时以 monitor 为时钟；仅通道源时按各源时间合并出合成样本。
     */
    function flowMergeChannelSamples(displaySamples, rowsByNode, sourceNodes, useMonitorClock) {
      if (!Array.isArray(sourceNodes) || sourceNodes.length === 0 || rowsByNode === null || typeof rowsByNode !== "object") return displaySamples;
      const rowsOf = (id) => {
        const list = Array.isArray(rowsByNode[id]) ? rowsByNode[id] : [];
        return list.filter((row) => Array.isArray(row) && row.length >= 2 && Number.isFinite(Number(row[0])));
      };
      if (!sourceNodes.some((node) => rowsOf(node.id).length > 0)) return displaySamples;
      /** 按真实时间戳线性插值；目标时刻在首个样本之前返回 null，在末尾之后保持末值。 */
      const lookup = (rows, at) => {
        if (!Number.isFinite(at) || rows.length === 0) return null;
        let low = 0;
        let high = rows.length - 1;
        while (low < high) {
          const mid = (low + high) >> 1;
          if (Number(rows[mid][0]) < at) low = mid + 1;
          else high = mid;
        }
        const next = rows[low];
        const nextAt = Number(next[0]);
        if (!(nextAt >= at)) return next.slice(1).map((value) => Number(value));
        if (nextAt === at || low === 0) {
          return low === 0 && nextAt > at ? null : next.slice(1).map((value) => Number(value));
        }
        const prev = rows[low - 1];
        const prevAt = Number(prev[0]);
        if (!(nextAt > prevAt)) return prev.slice(1).map((value) => Number(value));
        const ratio = (at - prevAt) / (nextAt - prevAt);
        return prev.slice(1).map((value, index) => {
          const a = Number(value);
          const b = Number(next[index + 1]);
          if (Number.isFinite(a) && Number.isFinite(b)) return a + (b - a) * ratio;
          return Number.isFinite(a) ? a : (Number.isFinite(b) ? b : NaN);
        });
      };
      if (useMonitorClock === true && Array.isArray(displaySamples) && displaySamples.length > 0) {
        return displaySamples.map((sample) => {
          const channels = Object.assign({}, sample.channels ?? {});
          const at = Number(sample.at ?? sample.t);
          for (const node of sourceNodes) {
            const values = lookup(rowsOf(node.id), at);
            if (values !== null) channels[node.id] = values;
          }
          return Object.assign({}, sample, { channels: channels });
        });
      }
      const timeline = [];
      for (const node of sourceNodes) {
        for (const row of rowsOf(node.id)) {
          timeline.push({ t: Number(row[0]), nodeId: node.id, values: row.slice(1).map((value) => Number(value)) });
        }
      }
      timeline.sort((left, right) => left.t - right.t);
      const merged = [];
      for (const item of timeline) {
        const channels = {};
        for (const node of sourceNodes) {
          const values = lookup(rowsOf(node.id), item.t);
          if (values !== null) channels[node.id] = values;
        }
        merged.push({ seq: merged.length + 1, t: item.t, at: item.t, values: {}, channels: channels });
        if (merged.length > FLOW_HISTORY_LIMIT) merged.shift();
      }
      return merged.map((sample, index) => Object.assign({}, sample, { seq: index + 1 }));
    }

    /**
     * 通道类流程数据源：按节点配置连接 wave/stream SSE，缓存每个数据源的通道数与最近行。
     * 只在 Monitor 页面活动时保持连接，离开即断开；配置变化由签名触发重连。
     */
    function useFlowChannelSources(flow, active) {
      const [snapshot, setSnapshot] = React.useState({ version: 0, channelsByNode: {}, rowsByNode: {}, statusByNode: {} });
      const stateRef = React.useRef({ channelsByNode: {}, rowsByNode: {}, statusByNode: {}, controllers: {} });
      const versionRef = React.useRef(0);
      const timerRef = React.useRef(null);
      const nodes = (flow.flow?.nodes ?? []).filter((node) => FLOW_CHANNEL_TYPES.indexOf(node.type) >= 0 && flowChannelSourceReady(node));
      const signature = active
        ? nodes.map(flowChannelStreamSeed).join(";")
        : "";
      const reset = React.useCallback(() => {
        const state = stateRef.current;
        for (const key of Object.keys(state.rowsByNode)) state.rowsByNode[key] = [];
        versionRef.current += 1;
        setSnapshot({
          version: versionRef.current,
          channelsByNode: Object.assign({}, state.channelsByNode),
          rowsByNode: Object.assign({}, state.rowsByNode),
          statusByNode: Object.assign({}, state.statusByNode),
        });
      }, []);
      React.useEffect(() => {
        const controllers = stateRef.current.controllers;
        for (const key of Object.keys(controllers)) {
          try { controllers[key].abort(); } catch { /* 忽略 */ }
        }
        stateRef.current.controllers = {};
        if (timerRef.current !== null) {
          window.clearTimeout(timerRef.current);
          timerRef.current = null;
        }
        if (!active) {
          stateRef.current.channelsByNode = {};
          stateRef.current.rowsByNode = {};
          stateRef.current.statusByNode = {};
          versionRef.current += 1;
          setSnapshot({ version: versionRef.current, channelsByNode: {}, rowsByNode: {}, statusByNode: {} });
          return undefined;
        }
        const list = (flow.flow?.nodes ?? []).filter((node) => FLOW_CHANNEL_TYPES.indexOf(node.type) >= 0 && flowChannelSourceReady(node));
        if (list.length === 0) return undefined;
        let cancelled = false;
        const cleanups = [];
        const publishSnapshot = () => {
          if (cancelled) return;
          const state = stateRef.current;
          versionRef.current += 1;
          setSnapshot({
            version: versionRef.current,
            channelsByNode: Object.assign({}, state.channelsByNode),
            rowsByNode: Object.assign({}, state.rowsByNode),
            statusByNode: Object.assign({}, state.statusByNode),
          });
        };
        const schedulePublish = () => {
          if (cancelled || timerRef.current !== null) return;
          timerRef.current = window.setTimeout(() => {
            timerRef.current = null;
            publishSnapshot();
          }, 200);
        };
        for (const node of list) stateRef.current.statusByNode[node.id] = {};
        const groups = new Map();
        for (const node of list) {
          const streamSource = waveStreamSource(flowSourceWaveConfig(node));
          const connectionKey = flowChannelConnectionKey(node);
          const group = groups.get(streamSource);
          if (group === undefined) {
            groups.set(streamSource, { source: streamSource, connectionKey: connectionKey, nodes: [node] });
          } else if (group.connectionKey === connectionKey) {
            group.nodes.push(node);
          } else {
            stateRef.current.statusByNode[node.id] = {
              connected: false,
              error: "数据源配置冲突：同一" + flowChannelBucketLabel(streamSource) + "接口只能使用一套配置",
            };
          }
        }
        for (const group of groups.values()) {
          const leader = group.nodes[0];
          const cfg = flowSourceWaveConfig(leader);
          const streamSource = group.source;
          const protocol = flowSourceProtocol(leader);
          let channels = group.nodes.reduce((max, node) => Math.max(max, stateRef.current.channelsByNode[node.id] ?? flowChannelCount(node)), 0);
          let rows = Array.isArray(stateRef.current.rowsByNode[leader.id]) ? stateRef.current.rowsByNode[leader.id] : [];
          for (const node of group.nodes) {
            stateRef.current.channelsByNode[node.id] = channels;
            stateRef.current.rowsByNode[node.id] = rows;
          }
          let stopped = false;
          let controller = null;
          let retryTimer = null;
          const updateStatus = (patch) => {
            for (const node of group.nodes) {
              stateRef.current.statusByNode[node.id] = Object.assign({}, stateRef.current.statusByNode[node.id], patch);
            }
            schedulePublish();
          };
          const syncRows = (next) => {
            rows = next;
            for (const node of group.nodes) stateRef.current.rowsByNode[node.id] = next;
          };
          const syncChannels = () => {
            for (const node of group.nodes) {
              if (channels > 0) stateRef.current.channelsByNode[node.id] = channels;
            }
          };
          const appendFrames = (frames) => {
            if (!Array.isArray(frames)) return;
            let maxChannels = channels;
            const next = rows.slice();
            for (const row of frames) {
              if (!Array.isArray(row) || row.length < 2) continue;
              const t = Number(row[0]);
              if (!Number.isFinite(t)) continue;
              const values = row.slice(1).map((value) => Number(value));
              if (values.length > maxChannels) maxChannels = values.length;
              next.push([t].concat(values));
            }
            channels = maxChannels;
            if (next.length > FLOW_CHANNEL_ROW_LIMIT) next.splice(0, next.length - FLOW_CHANNEL_ROW_LIMIT);
            syncRows(next);
            syncChannels();
            schedulePublish();
          };
          const connect = async () => {
            if (stopped) return;
            controller = new AbortController();
            stateRef.current.controllers[streamSource] = controller;
            updateStatus({ connected: false, error: "" });
            try {
              const since = Math.max(0, Date.now() - 5000);
              const query = "source=" + encodeURIComponent(streamSource)
                + "&protocol=" + encodeURIComponent(protocol)
                + "&dt=50&since=" + String(since);
              const response = await fetch("/dsh-stm32/api/wave/stream?" + query, {
                signal: controller.signal,
                credentials: "include",
                headers: { Accept: "text/event-stream" },
              });
              if (!response.ok || response.body === null) throw new Error("请求失败（HTTP " + String(response.status) + "）");
              updateStatus({ connected: true, error: "" });
              const reader = response.body.getReader();
              const decoder = new TextDecoder();
              let buffer = "";
              const dispatch = (name, data) => {
                try {
                  const payload = JSON.parse(data);
                  const kind = payload !== null && typeof payload === "object" && typeof payload.type === "string" && payload.type !== ""
                    ? payload.type
                    : name;
                  if (kind === "meta") {
                    const count = Number(payload.channels);
                    if (Number.isInteger(count) && count > 0) channels = Math.max(channels, count);
                    syncChannels();
                    updateStatus({
                      connected: true,
                      pumping: payload.pumping === true,
                      error: typeof payload.pumpError === "string" ? payload.pumpError : "",
                      channels: channels,
                    });
                  } else if (kind === "backfill") {
                    const count = Number(payload.channels);
                    if (Number.isInteger(count) && count > 0) {
                      channels = Math.max(channels, count);
                      syncChannels();
                    }
                    appendFrames(payload.frames);
                  } else if (kind === "batch") {
                    appendFrames(payload.frames);
                  }
                } catch { /* 忽略格式异常的推送 */ }
              };
              while (!stopped) {
                const chunk = await reader.read();
                if (chunk.done) break;
                buffer += decoder.decode(chunk.value, { stream: true });
                let index = buffer.indexOf("\n\n");
                while (index >= 0) {
                  const block = buffer.slice(0, index);
                  buffer = buffer.slice(index + 2);
                  let eventName = "";
                  const dataLines = [];
                  for (const line of block.split(/\r?\n/u)) {
                    if (line.startsWith("event:")) eventName = line.slice(6).trim();
                    else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
                  }
                  if (dataLines.length > 0) dispatch(eventName || "message", dataLines.join("\n"));
                  index = buffer.indexOf("\n\n");
                }
              }
            } catch (error) {
              if (!stopped && error?.name !== "AbortError") updateStatus({ connected: false, error: describeError(error) });
            }
            if (!stopped) {
              updateStatus({ connected: false });
              retryTimer = window.setTimeout(() => void connect(), 1000);
            }
          };
          void connect();
          cleanups.push(() => {
            stopped = true;
            if (retryTimer !== null) window.clearTimeout(retryTimer);
            try { if (controller !== null) controller.abort(); } catch { /* 忽略 */ }
          });
        }
        schedulePublish();
        return () => {
          cancelled = true;
          for (const cleanup of cleanups) cleanup();
        };
      }, [active, signature]);
      return Object.assign({}, snapshot, { reset: reset });
    }

    function flowValidateChannelNode(node) {
      const cfg = flowSourceWaveConfig(node);
      if (!WAVE_PROTOCOLS.some((item) => item.key === flowSourceProtocol(node))) {
        return "数据源节点「" + flowNodeTitle(node) + "」的协议无效";
      }
      if (node.type === "serial") {
        if (String(cfg.port ?? "").trim() === "") return "串口节点「" + flowNodeTitle(node) + "」尚未选择端口";
      } else if (node.type === "bt") {
        if (cfg.btMode === "ble") {
          if (String(cfg.bleAddress ?? "").trim() === "") return "蓝牙节点「" + flowNodeTitle(node) + "」尚未选择 BLE 设备";
        } else if (String(cfg.port ?? "").trim() === "") {
          return "蓝牙节点「" + flowNodeTitle(node) + "」尚未选择虚拟串口";
        }
      } else if (node.type === "wifi") {
        if (String(cfg.wifiHost ?? "").trim() === "") return "WiFi 节点「" + flowNodeTitle(node) + "」尚未填写主机地址";
        const port = Number(cfg.wifiPort);
        if (!Number.isInteger(port) || port <= 0 || port > 65535) return "WiFi 节点「" + flowNodeTitle(node) + "」的端口必须是 1–65535";
      } else if (node.type === "rtt") {
        if (cfg.rttBackend === "probe-rs") {
          if (String(cfg.rttChip ?? "").trim() === "") return "RTT 节点「" + flowNodeTitle(node) + "」尚未填写芯片名";
        } else if (String(cfg.rttAddress ?? "").trim() === "") {
          return "RTT 节点「" + flowNodeTitle(node) + "」尚未填写控制块地址";
        }
      }
      return "";
    }

    function flowChannelSourceReady(node) {
      const cfg = flowSourceWaveConfig(node);
      if (node.type === "serial") return String(cfg.port ?? "").trim() !== "";
      if (node.type === "bt") {
        return cfg.btMode === "ble"
          ? String(cfg.bleAddress ?? "").trim() !== ""
          : String(cfg.port ?? "").trim() !== "";
      }
      if (node.type === "wifi") {
        const port = Number(cfg.wifiPort);
        return String(cfg.wifiHost ?? "").trim() !== "" && Number.isInteger(port) && port > 0 && port <= 65535;
      }
      if (node.type === "rtt") {
        return cfg.rttBackend === "probe-rs"
          ? String(cfg.rttChip ?? "").trim() !== ""
          : String(cfg.rttAddress ?? "").trim() !== "";
      }
      return false;
    }

    function flowChannelConnectionKey(node) {
      const cfg = flowSourceWaveConfig(node);
      return [
        node.type,
        flowSourceProtocol(node),
        waveStreamSource(cfg),
        cfg.port,
        cfg.baudRate,
        cfg.btMode,
        cfg.bleAddress,
        cfg.wifiHost,
        cfg.wifiPort,
        cfg.wifiKind,
        cfg.rttBackend,
        cfg.rttChip,
        cfg.rttAddress,
      ].join("|");
    }

    function flowChannelStreamSeed(node) {
      return node.id + "|" + flowChannelConnectionKey(node);
    }

    function flowChannelBucketLabel(source) {
      if (source === "serial") return "串口（含蓝牙 SPP）";
      if (source === "bt") return "蓝牙 BLE";
      if (source === "wifi") return "WiFi";
      if (source === "rtt") return "RTT";
      return String(source);
    }

    function flowSafeFormula(expression, vars) {
      const source = String(expression ?? "").trim();
      if (source === "") return { ok: false, error: "表达式为空" };
      if (source.length > 200) return { ok: false, error: "表达式过长" };
      if (!/^[0-9A-Za-z_+\-*/().,%^ <>=!\s]+$/u.test(source)) return { ok: false, error: "表达式包含不支持的字符" };
      const identifiers = source.match(/[A-Za-z_][A-Za-z0-9_]*/gu) ?? [];
      const allowedVars = { a: true, b: true, c: true };
      const allowedFuncs = { sin: true, cos: true, tan: true, abs: true, sqrt: true, exp: true, log: true, log10: true, floor: true, ceil: true, round: true, min: true, max: true, pow: true };
      const allowedConstants = { PI: true, E: true, true: true, false: true };
      for (const id of identifiers) {
        if (allowedVars[id] !== true && allowedFuncs[id] !== true && allowedConstants[id] !== true) {
          return { ok: false, error: "不支持的标识符：" + id };
        }
        if (allowedVars[id] === true && !Number.isFinite(Number(vars[id]))) {
          return { ok: false, error: "输入 " + id + " 未连接或不是有效数值" };
        }
      }
      try {
        const fn = new Function("a", "b", "c", "sin", "cos", "tan", "abs", "sqrt", "exp", "log", "log10", "floor", "ceil", "round", "min", "max", "pow", "PI", "E", "return (" + source.replace(/\^/gu, "**") + ");");
        const result = fn(vars.a, vars.b, vars.c, Math.sin, Math.cos, Math.tan, Math.abs, Math.sqrt, Math.exp, Math.log, Math.log10, Math.floor, Math.ceil, Math.round, Math.min, Math.max, Math.pow, Math.PI, Math.E);
        return Number.isFinite(result) ? { ok: true, value: result } : { ok: false, error: "表达式结果不是有限数值" };
      } catch (error) {
        return { ok: false, error: "表达式语法错误" };
      }
    }

    function flowGraphPoint(values, width, height, lowArg, highArg) {
      if (!Array.isArray(values) || values.length === 0) return { min: 0, max: 1, points: [] };
      let low = Number.isFinite(Number(lowArg)) ? Number(lowArg) : Math.min(...values);
      let high = Number.isFinite(Number(highArg)) ? Number(highArg) : Math.max(...values);
      if (!(high > low)) { high = low + 1; }
      const span = high - low;
      const step = values.length > 1 ? width / (values.length - 1) : 0;
      const points = values.map((value, index) => ({
        x: values.length > 1 ? index * step : width / 2,
        y: height - 1 - ((Number(value) - low) / span) * (height - 2),
      }));
      return { min: low, max: high, points: points };
    }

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

    function flowNodeSizeInfo(width, height) {
      const compact = width < 190 || (height !== null && height > 0 && height < 140);
      const spacious = width >= 320 || (height !== null && height >= 240);
      return { compact, spacious };
    }

    function flowNodeStatusInfo(node, state, channelStatus) {
      if (FLOW_CHANNEL_TYPES.indexOf(node?.type) >= 0) {
        if (channelStatus !== null && channelStatus !== undefined && typeof channelStatus === "object") {
          if (typeof channelStatus.error === "string" && channelStatus.error !== "") return { key: "error", label: "错误", title: channelStatus.error };
          if (channelStatus.connected === true) return { key: "live", label: "已连接", title: "数据源已连接" };
          if (channelStatus.connected === false) return { key: "idle", label: "未连接", title: "数据源未连接" };
        }
        return { key: "idle", label: "待机", title: "尚未打开数据源" };
      }
      if (state === null || state === undefined) return { key: "idle", label: "待机", title: "等待采样" };
      if (state.ok !== true) return { key: "error", label: "错误", title: state.error ?? "节点计算失败" };
      return { key: "live", label: "实时", title: "输出正常" };
    }

    function flowChartKind(value) {
      if (value === "bar" || value === "histogram" || value === "spectrum") return value;
      if (value === "wave" || value === "line") return "line";
      return "line";
    }

    function flowChartConfig(source) {
      const src = source !== null && typeof source === "object" ? source : {};
      const barBuckets = Number(src.barBuckets);
      const bins = Number(src.bins);
      const fftSize = Number(src.fftSize);
      const yMinRaw = Number(src.yMin);
      const yMaxRaw = Number(src.yMax);
      return {
        chartType: flowChartKind(src.chartType),
        barBuckets: Number.isFinite(barBuckets) ? Math.min(240, Math.max(2, Math.round(barBuckets))) : 32,
        barAggregate: src.barAggregate === "max" ? "max" : src.barAggregate === "min" ? "min" : "mean",
        bins: Number.isFinite(bins) ? Math.min(256, Math.max(2, Math.round(bins))) : 24,
        fftSize: Number.isFinite(fftSize) ? Math.min(4096, Math.max(256, Math.round(fftSize))) : 1024,
        fftWindow: src.fftWindow === "rect" || src.fftWindow === "hamming" || src.fftWindow === "blackman" ? src.fftWindow : "hann",
        spectrumDb: src.spectrumDb === true,
        yMin: src.yMin !== null && src.yMin !== undefined && src.yMin !== "" && Number.isFinite(yMinRaw) ? yMinRaw : null,
        yMax: src.yMax !== null && src.yMax !== undefined && src.yMax !== "" && Number.isFinite(yMaxRaw) ? yMaxRaw : null,
        fill: src.fill === true,
      };
    }

    function flowChartViewProps(config) {
      const src = config !== null && typeof config === "object" ? config : {};
      const chartType = flowChartKind(src.chartType);
      return {
        chartType: chartType,
        barBuckets: src.barBuckets,
        barAggregate: src.barAggregate,
        bins: src.bins,
        fftSize: src.fftSize,
        fftWindow: src.fftWindow,
        spectrumDb: src.spectrumDb === true,
        fill: src.fill === true,
        yMin: src.yMin,
        yMax: src.yMax,
        kindLabel: FLOW_GRAPH_TYPES[chartType] ?? "波形",
      };
    }

    function flowDefaultConfig(type, extra) {
      const source = extra !== null && typeof extra === "object" ? extra : {};
      if (type === "probe") {
        const speed = Number(source.adapterSpeed);
        const port = Number(source.accessPort);
        return {
          backend: source.backend === "probe-rs-cli" ? "probe-rs-cli" : "openocd-tcl",
          configFile: typeof source.configFile === "string" ? source.configFile.trim() : "",
          adapterSpeed: Number.isFinite(speed) && speed > 0 ? Math.round(speed) : 0,
          accessPort: Number.isInteger(port) && port >= 0 && port <= 255 ? port : 0,
          targetName: typeof source.targetName === "string" ? source.targetName.trim() : "",
        };
      }
      if (type === "elf") {
        return {
          elfPath: typeof source.elfPath === "string" ? source.elfPath.trim() : "",
          provider: source.provider === "json-symbols" ? "json-symbols" : "elf-dwarf",
        };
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
      if (FLOW_CHANNEL_TYPES.indexOf(type) >= 0) {
        const protocol = WAVE_PROTOCOLS.some((item) => item.key === source.protocol) ? source.protocol : "text";
        const wifiPort = Number(source.wifiPort);
        const wifiKind = source.wifiKind === "udp" ? "udp" : "tcp";
        const dataBits = source.dataBits === "7" ? "7" : "8";
        const parity = ["none", "even", "odd"].indexOf(source.parity) >= 0 ? source.parity : "none";
        const stopBits = source.stopBits === "2" ? "2" : "1";
        const flow = ["none", "rtscts", "xonxoff"].indexOf(source.flow) >= 0 ? source.flow : "none";
        const baud = String(source.baudRate ?? "").trim() === "" ? "115200" : String(source.baudRate).trim();
        const host = typeof source.wifiHost === "string" && source.wifiHost.trim() !== "" ? source.wifiHost.trim() : WAVE_DEFAULTS.wifiHost;
        const channels = Number.isInteger(Number(source.channels)) && Number(source.channels) > 0 ? Math.min(64, Number(source.channels)) : 0;
        return {
          source: type,
          protocol: protocol,
          port: typeof source.port === "string" ? source.port : (source.port === undefined || source.port === null ? "" : String(source.port)),
          baudRate: baud,
          dataBits: dataBits,
          parity: parity,
          stopBits: stopBits,
          flow: flow,
          dtr: source.dtr === true,
          rts: source.rts === true,
          wifiHost: host,
          wifiPort: Number.isInteger(wifiPort) && wifiPort > 0 && wifiPort <= 65535 ? wifiPort : WAVE_DEFAULTS.wifiPort,
          wifiKind: wifiKind,
          bleAddress: typeof source.bleAddress === "string" ? source.bleAddress.trim() : "",
          btMode: source.btMode === "ble" ? "ble" : "spp",
          rttBackend: source.rttBackend === "probe-rs" ? "probe-rs" : "openocd",
          rttChip: typeof source.rttChip === "string" ? source.rttChip.trim() : "",
          rttAddress: typeof source.rttAddress === "string" && source.rttAddress.trim() !== "" ? source.rttAddress.trim() : WAVE_DEFAULTS.rttAddress,
          channels: channels,
          dt: 50,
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
      if (type === "formula") {
        return { expression: typeof source.expression === "string" && source.expression.trim() !== "" ? source.expression : "a + b" };
      }
      if (type === "stats") {
        const windowSize = Math.round(Number(source.window));
        return {
          op: FLOW_STATS_OPS[source.op] !== undefined ? source.op : "avg",
          window: Number.isFinite(windowSize) ? Math.min(600, Math.max(1, windowSize)) : 32,
        };
      }
      if (type === "graph") {
        const windowSamples = Math.round(Number(source.windowSamples));
        const legacyWindow = source.windowSamplesVersion !== 2 && windowSamples === 120;
        return Object.assign(flowChartConfig(source), {
          windowSamples: Number.isFinite(windowSamples)
            ? Math.min(FLOW_GRAPH_WINDOW_MAX, Math.max(10, legacyWindow ? FLOW_GRAPH_WINDOW_DEFAULT : windowSamples))
            : FLOW_GRAPH_WINDOW_DEFAULT,
          windowSamplesVersion: 2,
        });
      }
      if (type === "curves") return flowChartConfig(source);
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
      const takenSources = new Set();
      const inputCounts = new Map();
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
        if (!flowNodeOutputs(fromNode).some((port) => port.id === String(from.port))) continue;
        const inputPort = flowResolveInputPort(toNode.type, String(to.port));
        if (inputPort === null) continue;
        const inputKey = toNode.id + ":" + inputPort.id;
        if (inputPort.multiple === true) {
          const sourceKey = inputKey + ":" + fromNode.id + ":" + String(from.port);
          if (takenSources.has(sourceKey)) continue;
          const count = inputCounts.get(inputKey) ?? 0;
          if (Number.isFinite(inputPort.maxConnections) && count >= inputPort.maxConnections) continue;
          takenSources.add(sourceKey);
          inputCounts.set(inputKey, count + 1);
        } else {
          if (takenInputs.has(inputKey)) continue;
          takenInputs.add(inputKey);
        }
        takenEdges.add(item.id);
        edges.push({
          id: item.id,
          from: { nodeId: fromNode.id, port: String(from.port) },
          to: { nodeId: toNode.id, port: inputPort.id },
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
      const list = side === "input" ? catalog.inputs : flowNodeOutputs(node);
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
      const channelNodes = flow.nodes.filter((node) => FLOW_CHANNEL_TYPES.indexOf(node.type) >= 0);
      if (variableNodes.length === 0 && channelNodes.length === 0) return "流程中至少需要一个「变量读取」节点，或一个串口/蓝牙/WiFi/RTT 数据源节点";
      const channelBuckets = new Map();
      for (const node of channelNodes) {
        const problem = flowValidateChannelNode(node);
        if (problem !== "") return problem;
        const bucket = waveStreamSource(flowSourceWaveConfig(node));
        const connectionKey = flowChannelConnectionKey(node);
        const previous = channelBuckets.get(bucket);
        if (previous === undefined) {
          channelBuckets.set(bucket, { node: node, connectionKey: connectionKey });
        } else if (previous.connectionKey !== connectionKey) {
          return "数据源配置冲突：「" + flowNodeTitle(previous.node) + "」与「" + flowNodeTitle(node) + "」共用 "
            + flowChannelBucketLabel(bucket) + " 数据源接口，但端口/协议配置不一致；同一接口只能使用一套配置";
        }
      }
      if (variableNodes.length > 0 && (image === null || image === undefined || !Array.isArray(image.symbols))) return "变量表尚未加载，先点「刷新变量」";
      const byId = new Map((Array.isArray(image?.symbols) ? image.symbols : []).map((symbol) => [symbol.id, symbol]));
      const groupNode = flow.nodes.find((node) => node.type === "group");
      const groupVars = groupNode === undefined ? [] : flowGroupVariables(flow);
      if (groupNode !== undefined && variableNodes.length > 0) {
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
          const wired = flow.edges.some((edge) => edge.to.nodeId === node.id
            && (flowResolveInputPort(node.type, edge.to.port)?.id ?? null) === port.id);
          if (!wired && port.optional !== true) return "节点「" + flowNodeTitle(node) + "」的输入 " + port.label + " 未连接";
        }
        if (node.type === "radar") {
          const wiredPorts = catalog.inputs.filter((port) => flow.edges.some((edge) => edge.to.nodeId === node.id && edge.to.port === port.id)).length;
          if (wiredPorts < 3) return "雷达图「" + flowNodeTitle(node) + "」至少需要连接 3 个输入（当前 " + String(wiredPorts) + " 个）";
        }
        if (node.type === "curves") {
          const wiredInputs = flow.edges.filter((edge) => edge.to.nodeId === node.id
            && (flowResolveInputPort(node.type, edge.to.port)?.id ?? null) === "in").length;
          if (wiredInputs < 1) return "多曲线「" + flowNodeTitle(node) + "」至少需要连接 1 个输入";
          if (wiredInputs > FLOW_CURVES_MAX_INPUTS) return "多曲线「" + flowNodeTitle(node) + "」最多连接 " + String(FLOW_CURVES_MAX_INPUTS) + " 个输入";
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
        } else if (node.type === "formula") {
          const checked = flowSafeFormula(node.config?.expression, { a: 1, b: 2, c: 3 });
          if (checked.ok !== true) return "公式「" + flowNodeTitle(node) + "」无效：" + checked.error;
        } else if (node.type === "stats") {
          const windowSize = Number(node.config?.window);
          if (!Number.isInteger(windowSize) || windowSize < 1 || windowSize > 600) {
            return "统计「" + flowNodeTitle(node) + "」的窗口必须是 1–600 的整数";
          }
        } else if (node.type === "graph") {
      const windowSamples = Number(node.config?.windowSamples ?? FLOW_GRAPH_WINDOW_DEFAULT);
      if (!Number.isInteger(windowSamples) || windowSamples < 10 || windowSamples > FLOW_GRAPH_WINDOW_MAX) {
        return "实时曲线「" + flowNodeTitle(node) + "」的窗口样本数必须是 10–" + FLOW_GRAPH_WINDOW_MAX + " 的整数";
          }
          const yMin = node.config?.yMin;
          const yMax = node.config?.yMax;
          if (yMin !== null && yMin !== undefined && yMin !== "" && !Number.isFinite(Number(yMin))) return "实时曲线「" + flowNodeTitle(node) + "」的 Y 轴下限必须是数字或留空";
          if (yMax !== null && yMax !== undefined && yMax !== "" && !Number.isFinite(Number(yMax))) return "实时曲线「" + flowNodeTitle(node) + "」的 Y 轴上限必须是数字或留空";
          if (yMin !== null && yMin !== undefined && yMin !== "" && yMax !== null && yMax !== undefined && yMax !== "" && Number(yMin) >= Number(yMax)) {
            return "实时曲线「" + flowNodeTitle(node) + "」的 Y 轴下限必须小于上限";
          }
        }
      }
      return "";
    }

    function flowBuildVariables(flow) {
      if (!(flow?.nodes ?? []).some((node) => node.type === "variable")) return [];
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
        provider: elf?.config?.provider === "json-symbols" ? "json-symbols" : "elf-dwarf",
        backend: probe?.config?.backend === "probe-rs-cli" ? "probe-rs-cli" : "openocd-tcl",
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
      const historiesTimes = {};
      for (const node of nodes) {
        if (node.type === "graph") {
          histories[node.id] = [];
          historiesTimes[node.id] = [];
        }
      }
      const nodeHistories = {};
      const logs = {};
      for (const node of nodes) if (node.type === "log") logs[node.id] = [];
      const filterState = {};
      const triggerState = {};
      const statsState = {};
      const radarState = {};
      const activityState = {};
      const curvesState = {};
      const curvesTimesState = {};
      const curvesInputs = new Map();
      for (const node of nodes) {
        if (node.type !== "curves") continue;
        const list = [];
        const seenSources = new Set();
        for (const edge of edges) {
          if (edge.to.nodeId !== node.id) continue;
          const inputPort = flowResolveInputPort("curves", edge.to.port);
          if (inputPort === null || inputPort.id !== "in") continue;
          const sourceKey = edge.from.nodeId + ":" + edge.from.port;
          if (seenSources.has(sourceKey)) continue;
          seenSources.add(sourceKey);
          list.push({ edge: edge, sourceKey: sourceKey });
          if (list.length >= FLOW_CURVES_MAX_INPUTS) break;
        }
        curvesInputs.set(node.id, list);
      }
      const list = Array.isArray(samples) ? samples : [];
      let latest = {};
      const readEdge = (values, edge) => {
        const source = values[edge.from.nodeId];
        if (source === undefined) return { ok: false, error: "上游节点未运行" };
        if (source.ok !== true) return source;
        if (source.outputs !== null && typeof source.outputs === "object") {
          const portValue = source.outputs[edge.from.port];
          if (portValue === undefined) return { ok: false, error: "输出端口无数据" };
          return portValue;
        }
        return { ok: true, value: source.value, type: source.type };
      };
      const getInput = (values, node, portId) => {
        const edge = incoming.get(node.id + ":" + portId);
        if (edge === undefined) return { ok: false, error: "输入未连接" };
        return readEdge(values, edge);
      };
      for (let sampleIndex = 0; sampleIndex < list.length; sampleIndex += 1) {
        const sample = list[sampleIndex];
        const isLastSample = sampleIndex === list.length - 1;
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
          } else if (FLOW_CHANNEL_TYPES.indexOf(node.type) >= 0) {
            const raw = sample.channels !== null && typeof sample.channels === "object" && Array.isArray(sample.channels[node.id])
              ? sample.channels[node.id]
              : null;
            if (raw === null) {
              output = { ok: false, error: "等待通道数据" };
            } else {
              const outputs = {};
              const valuesList = [];
              for (let index = 0; index < raw.length; index += 1) {
                const value = Number(raw[index]);
                valuesList.push(value);
                outputs["ch" + String(index + 1)] = Number.isFinite(value)
                  ? { ok: true, value: value, type: "number" }
                  : { ok: false, error: "通道值不是有效数值" };
              }
              output = { ok: true, type: "channels", value: valuesList, outputs: outputs };
            }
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
          } else if (node.type === "formula") {
            const inputs = {};
            let problem = "";
            for (const portId of ["a", "b", "c"]) {
              const edge = incoming.get(node.id + ":" + portId);
              if (edge === undefined) {
                inputs[portId] = undefined;
                continue;
              }
              const source = getInput(values, node, portId);
              if (source.ok !== true) {
                problem = source.error || "输入未连接";
                break;
              }
              const number = flowAsNumber(source);
              if (number === null) {
                problem = "输入 " + portId + " 不是有效数值";
                break;
              }
              inputs[portId] = number;
            }
            if (problem !== "") output = { ok: false, error: problem };
            else {
              const checked = flowSafeFormula(node.config?.expression, inputs);
              output = checked.ok === true
                ? { ok: true, value: checked.value, type: "number" }
                : { ok: false, error: checked.error };
            }
          } else if (node.type === "stats") {
            const input = getInput(values, node, "in");
            const number = flowAsNumber(input);
            if (input.ok !== true) output = input;
            else if (number === null) output = { ok: false, error: "输入不是有效数值" };
            else {
              const windowRaw = Math.round(Number(node.config?.window));
              const limit = Number.isFinite(windowRaw) ? Math.min(600, Math.max(1, windowRaw)) : 32;
              const history = statsState[node.id] ?? [];
              history.push(number);
              if (history.length > limit) history.shift();
              statsState[node.id] = history;
              const op = FLOW_STATS_OPS[node.config?.op] !== undefined ? node.config.op : "avg";
              let result = number;
              if (op === "min") result = Math.min(...history);
              else if (op === "max") result = Math.max(...history);
              else if (op === "rms") result = Math.sqrt(history.reduce((sum, value) => sum + value * value, 0) / history.length);
              else if (op === "p2p") result = Math.max(...history) - Math.min(...history);
              else if (op === "last") result = history[history.length - 1];
              else result = history.reduce((sum, value) => sum + value, 0) / history.length;
              output = Number.isFinite(result) ? { ok: true, value: result, type: "number" } : { ok: false, error: "统计结果不是有限数值" };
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
          } else if (node.type === "radar") {
            const catalog = FLOW_CATALOG.radar;
            const state = radarState[node.id] ?? {};
            const axes = [];
            for (const port of catalog.inputs) {
              const edge = incoming.get(node.id + ":" + port.id);
              if (edge === undefined) continue;
              const input = getInput(values, node, port.id);
              const number = flowAsNumber(input);
              if (number === null) continue;
              const history = state[port.id] ?? [];
              history.push(number);
              while (history.length > 120) history.shift();
              state[port.id] = history;
              const low = Math.min(...history);
              const high = Math.max(...history);
              const ratio = high > low ? (number - low) / (high - low) : Math.max(0, Math.min(1, number));
              const source = nodeById.get(edge.from.nodeId);
              const sourceSymbol = source !== undefined && source.type === "variable" ? symbolById.get(source.config?.symbolId) : undefined;
              axes.push({
                port: port.id,
                label: sourceSymbol !== undefined ? sourceSymbol.name : port.label,
                ratio: Math.max(0, Math.min(1, ratio)),
                text: flowFormatValue(number, "number"),
                value: number,
              });
            }
            radarState[node.id] = state;
            output = axes.length < 3
              ? { ok: false, error: "至少连接 3 个有效输入（当前 " + String(axes.length) + " 个）" }
              : { ok: true, type: "radar", value: { axes: axes } };
          } else if (node.type === "attitude") {
            const axis = (portId) => {
              const edge = incoming.get(node.id + ":" + portId);
              if (edge === undefined) return { ok: true, value: 0 };
              const input = getInput(values, node, portId);
              const number = flowAsNumber(input);
              return input.ok === true && number !== null
                ? { ok: true, value: number }
                : { ok: false, error: "输入 " + (portId === "roll" ? "Roll" : portId === "pitch" ? "Pitch" : "Yaw") + " 不是有效数值" };
            };
            const roll = axis("roll");
            const pitch = axis("pitch");
            const yaw = axis("yaw");
            const failed = !roll.ok ? roll : !pitch.ok ? pitch : !yaw.ok ? yaw : null;
            output = failed !== null
              ? { ok: false, error: failed.error }
              : { ok: true, type: "attitude", value: { roll: roll.value, pitch: pitch.value, yaw: yaw.value } };
          } else if (node.type === "activity") {
            const input = getInput(values, node, "in");
            const number = flowAsNumber(input);
            if (input.ok !== true) output = input;
            else if (number === null) output = { ok: false, error: "输入不是有效数值" };
            else {
              const history = activityState[node.id] ?? [];
              history.push(number);
              while (history.length > 40) history.shift();
              activityState[node.id] = history;
              let changes = 0;
              for (let index = 1; index < history.length; index += 1) {
                if (history[index] !== history[index - 1]) changes += 1;
              }
              output = { ok: true, type: "activity", value: { values: history.slice(), changes: changes, latest: number } };
            }
          } else if (node.type === "curves") {
            const state = curvesState[node.id] ?? {};
            const timeState = curvesTimesState[node.id] ?? {};
            const sampleTime = Number(sample.at ?? sample.t);
            const curveEdges = curvesInputs.get(node.id) ?? [];
            for (const item of curveEdges) {
              const input = readEdge(values, item.edge);
              const number = flowAsNumber(input);
              if (number === null) continue;
              const history = state[item.sourceKey] ?? [];
              history.push(number);
              state[item.sourceKey] = history;
              const times = timeState[item.sourceKey] ?? [];
              const lastTime = times.length > 0 ? times[times.length - 1] : 0;
              times.push(Number.isFinite(sampleTime) ? sampleTime : lastTime + 1000);
              timeState[item.sourceKey] = times;
            }
            curvesState[node.id] = state;
            curvesTimesState[node.id] = timeState;
            if (isLastSample) {
              const series = [];
              for (const item of curveEdges) {
                const history = state[item.sourceKey] ?? [];
                if (history.length === 0) continue;
                const source = nodeById.get(item.edge.from.nodeId);
                const sourceSymbol = source !== undefined && source.type === "variable" ? symbolById.get(source.config?.symbolId) : undefined;
                series.push({
                  port: item.sourceKey,
                  label: sourceSymbol !== undefined ? sourceSymbol.name : "曲线 " + String(series.length + 1),
                  values: history.slice(-FLOW_HISTORY_LIMIT),
                  times: (timeState[item.sourceKey] ?? []).slice(-FLOW_HISTORY_LIMIT),
                });
              }
              output = series.length === 0
                ? { ok: false, error: "至少连接 1 个有效输入" }
                : { ok: true, type: "curves", value: { series: series } };
            } else {
              output = { ok: true, type: "curves", value: { series: [] } };
            }
          } else if (node.type === "table") {
            output = { ok: true, type: "table", value: {} };
          } else {
            output = { ok: false, error: "未知节点类型" };
          }
          values[node.id] = output;
          const history = nodeHistories[node.id] ?? [];
          if (output.ok === true) {
            const numeric = typeof output.value === "number"
              ? output.value
              : typeof output.value === "boolean" ? (output.value ? 1 : 0) : null;
            if (numeric !== null && Number.isFinite(numeric)) {
              history.push(numeric);
            }
          }
          nodeHistories[node.id] = history;
        }
        for (const node of nodes) {
          if (node.type !== "graph") continue;
          const state = values[node.id];
          if (state !== undefined && state.ok === true) {
            const number = flowAsNumber(state);
            if (number !== null) {
              const history = histories[node.id];
              history.push(number);
              const times = historiesTimes[node.id];
              const sampleTime = Number(sample.at ?? sample.t);
              const lastTime = times.length > 0 ? times[times.length - 1] : 0;
              times.push(Number.isFinite(sampleTime) ? sampleTime : lastTime + 1000);
            }
          }
        }
        latest = values;
      }
      for (const node of nodes) {
        if (node.type !== "graph") continue;
        const history = histories[node.id];
        const times = historiesTimes[node.id];
        if (!Array.isArray(history) || !Array.isArray(times)) continue;
        const windowRaw = Math.round(Number(node.config?.windowSamples));
        const limit = Number.isFinite(windowRaw) ? Math.min(FLOW_GRAPH_WINDOW_MAX, Math.max(10, windowRaw)) : FLOW_GRAPH_WINDOW_DEFAULT;
        if (history.length > limit) {
          histories[node.id] = history.slice(-limit);
          historiesTimes[node.id] = times.slice(-limit);
        } else if (times.length > history.length) {
          historiesTimes[node.id] = times.slice(-history.length);
        }
      }
      for (const nodeId of Object.keys(nodeHistories)) {
        if (nodeHistories[nodeId].length > FLOW_HISTORY_LIMIT) {
          nodeHistories[nodeId] = nodeHistories[nodeId].slice(-FLOW_HISTORY_LIMIT);
        }
      }
      return {
        values: latest,
        histories: histories,
        historyTimes: historiesTimes,
        nodeHistories: nodeHistories,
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
      const provider = flowOptions?.provider === "json-symbols" ? "json-symbols" : "elf-dwarf";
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
        callApi("GET", "monitor/symbols?projectDir=" + encodeURIComponent(projectDir) + "&provider=" + encodeURIComponent(provider) + (elfPath === "" ? "" : "&elfPath=" + encodeURIComponent(elfPath)))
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
      }, [projectDir, symbolsTick, elfPath, provider]);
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
                return merged.length > MONITOR_SAMPLE_LIMIT ? merged.slice(-MONITOR_SAMPLE_LIMIT) : merged;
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
        const useProvider = options.provider === "json-symbols" ? "json-symbols" : provider;
        const useBackend = options.backend === "probe-rs-cli" ? "probe-rs-cli" : "openocd-tcl";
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
          provider: useProvider,
          backend: useBackend,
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
        const useBackend = opt.backend === "probe-rs-cli" ? "probe-rs-cli" : "openocd-tcl";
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
          backend: useBackend,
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

    const DSH_MONITOR_TAB_ID = "tab-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
    const DSH_MONITOR_SYNC_CHANNEL = "dsh-stm32-monitor-sync";

    function createMonitorSyncChannel(onMessage) {
      if (typeof BroadcastChannel === "undefined") return null;
      try {
        const channel = new BroadcastChannel(DSH_MONITOR_SYNC_CHANNEL);
        channel.onmessage = (event) => {
          const data = event.data;
          if (data !== null && typeof data === "object") onMessage(data);
        };
        return channel;
      } catch {
        return null;
      }
    }

    function MonitorConflictBanner(props) {
      const flow = props.flow;
      const message = flow !== null && flow !== undefined && typeof flow.conflict === "string" ? flow.conflict : "";
      if (message === "") return null;
      return e(
        "div",
        { className: "d32-monitor-conflict", role: "status" },
        e("div", { style: { marginBottom: "5px" } }, message),
        e(
          "div",
          { style: { display: "flex", gap: "6px", flexWrap: "wrap" } },
          e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, onClick: () => { if (typeof flow.reloadConflict === "function") void flow.reloadConflict(); } }, "重新加载"),
          e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, onClick: () => { if (typeof flow.keepConflict === "function") void flow.keepConflict(); } }, "继续编辑并覆盖"),
        ),
      );
    }

    function useFlow(projectDir) {
      const [flow, setFlowState] = useState(flowEmpty);
      const [flowProject, setFlowProject] = useState("");
      const [selected, setSelected] = useState(null);
      const [dirty, setDirty] = useState(false);
      const [saving, setSaving] = useState(false);
      const [flowError, setFlowError] = useState("");
      const [conflict, setConflict] = useState("");
      const [historyTick, setHistoryTick] = useState(0);
      const flowRef = React.useRef(flow);
      flowRef.current = flow;
      const dirtyRef = React.useRef(dirty);
      dirtyRef.current = dirty;
      const conflictRef = React.useRef("");
      conflictRef.current = conflict;
      const savedAtRef = React.useRef("");
      const syncChannelRef = React.useRef(null);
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
        setConflict("");
        conflictRef.current = "";
        savedAtRef.current = "";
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
          savedAtRef.current = typeof value.savedAt === "string" ? value.savedAt : "";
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
        const channel = createMonitorSyncChannel((message) => {
          if (message.projectDir !== projectDir) return;
          if (message.type === "flow-saved" && message.tab !== DSH_MONITOR_TAB_ID) {
            setConflict("另一个标签页已更新工程流程" + (typeof message.savedAt === "string" && message.savedAt !== "" ? "（" + message.savedAt + "）" : "") + "。当前页自动保存已暂停。");
          }
        });
        syncChannelRef.current = channel;
        return () => {
          if (channel !== null) channel.close();
          if (syncChannelRef.current === channel) syncChannelRef.current = null;
        };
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
        if (conflictRef.current !== "") return { ok: false, error: "另一个标签页已更新工程流程，请先选择重新加载或继续编辑并覆盖" };
        const snapshot = flowRef.current;
        writeFlow(flowProject, snapshot);
        setSaving(true);
        const result = await callApi("POST", "monitor/flow", { projectDir: flowProject, flow: snapshot });
        if (result.ok === true) {
          savedAtRef.current = typeof result.value?.document?.savedAt === "string" ? result.value.document.savedAt : savedAtRef.current;
          if (syncChannelRef.current !== null) {
            try {
              syncChannelRef.current.postMessage({ type: "flow-saved", projectDir: flowProject, tab: DSH_MONITOR_TAB_ID, savedAt: savedAtRef.current });
            } catch { /* 广播失败不影响保存 */ }
          }
          if (flowRef.current === snapshot) setDirty(false);
          setFlowError("");
          setSaving(false);
          return { ok: true };
        }
        const message = result.error || (result.value !== null && typeof result.value === "object" && typeof result.value.error === "string" ? result.value.error : "") || "保存流程失败";
        setFlowError(message);
        setSaving(false);
        return { ok: false, error: message };
      }, [flowProject]);
      useEffect(() => {
        if (flowProject !== projectDir || dirty !== true) return undefined;
        const timer = setTimeout(() => {
          void save();
        }, 300);
        return () => clearTimeout(timer);
      }, [flow, dirty, flowProject, projectDir, save]);
      const guardUnsaved = useCallback((message) => {
        if (dirtyRef.current !== true) return true;
        return window.confirm(message || "当前流程有未保存修改，继续将丢弃这些修改。是否继续？");
      }, []);
      const addNode = useCallback((type, extra, position) => {
        if (FLOW_CATALOG[type] === undefined) return "";
        const current = flowRef.current;
        let spot = flowFindSpot(current);
        const source = extra !== null && typeof extra === "object" ? extra : {};
        const drop = position !== null && typeof position === "object"
          && Number.isFinite(Number(position.x)) && Number.isFinite(Number(position.y))
          ? position
          : null;
        if (drop !== null) {
          const probe = flowCreateNode(type, 0, 0, source, "probe");
          const width = flowNodeWidth(probe);
          const height = flowNodeHeight(probe);
          spot = {
            x: Math.min(FLOW_WORLD.width - width - 8, Math.max(8, Math.round(Number(drop.x) - width / 2))),
            y: Math.min(FLOW_WORLD.height - height - 8, Math.max(8, Math.round(Number(drop.y) - height / 2))),
          };
        }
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
        const target = current.nodes.find((node) => node.id === id);
        let edges = current.edges;
        if (target !== undefined && FLOW_CHANNEL_TYPES.indexOf(target.type) >= 0 && patch && typeof patch === "object" && Object.prototype.hasOwnProperty.call(patch, "channels")) {
          const candidate = Object.assign({}, target, { config: Object.assign({}, target.config, patch) });
          const allowed = new Set(flowNodeOutputs(candidate).map((port) => port.id));
          edges = current.edges.filter((edge) => edge.from.nodeId !== id || allowed.has(edge.from.port));
        }
        const next = {
          nodes: current.nodes.map((node) => node.id === id
            ? Object.assign({}, node, { config: Object.assign({}, node.config, patch) })
            : node),
          edges: edges,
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
        if (!flowNodeOutputs(fromNode).some((port) => port.id === fromPortId)) return "输出端口不存在";
        const inputPort = flowResolveInputPort(toNode.type, toPortId);
        if (inputPort === null) return "输入端口不存在";
        const canonicalPort = inputPort.id;
        const incoming = current.edges.filter((edge) => edge.to.nodeId === toNodeId && edge.to.port === canonicalPort);
        if (incoming.some((edge) => edge.from.nodeId === fromNodeId && edge.from.port === fromPortId)) return "";
        if (inputPort.multiple === true && Number.isFinite(inputPort.maxConnections) && incoming.length >= inputPort.maxConnections) {
          return flowNodeTitle(toNode) + " 最多连接 " + String(inputPort.maxConnections) + " 个输入";
        }
        const edges = inputPort.multiple === true
          ? current.edges.slice()
          : current.edges.filter((edge) => edge.to.nodeId !== toNodeId || edge.to.port !== canonicalPort);
        edges.push({
          id: flowUniqueId("edge", new Set(current.edges.map((edge) => edge.id))),
          from: { nodeId: fromNodeId, port: fromPortId },
          to: { nodeId: toNodeId, port: canonicalPort },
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
      const reloadConflict = useCallback(async () => {
        if (flowProject === "") return;
        setSaving(true);
        const result = await callApi("GET", "monitor/flow?projectDir=" + encodeURIComponent(flowProject));
        if (result.ok !== true) {
          setFlowError("重新加载工程流程失败：" + (result.error || "未知错误"));
          setSaving(false);
          return;
        }
        const value = result.value !== null && typeof result.value === "object" ? result.value : {};
        const next = value.exists === true && value.flow !== null && value.flow !== undefined ? flowSanitize(value.flow) : flowEmpty();
        flowRef.current = next;
        setFlowState(next);
        setSelected(null);
        flowHistoryRef.current = [];
        flowFutureRef.current = [];
        lastFlowHistoryRef.current = { key: "", at: 0 };
        savedAtRef.current = typeof value.savedAt === "string" ? value.savedAt : "";
        setDirty(false);
        setFlowError("");
        conflictRef.current = "";
        setConflict("");
        writeFlow(flowProject, next);
        syncHistory();
        setSaving(false);
      }, [flowProject]);
      const keepConflict = useCallback(async () => {
        conflictRef.current = "";
        setConflict("");
        return save();
      }, [save]);
      return {
        flow: flow,
        selected: selected,
        dirty: dirty,
        saving: saving,
        flowError: flowError,
        conflict: conflict,
        reloadConflict: reloadConflict,
        keepConflict: keepConflict,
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

    /**
     * 图表节点画布：测量可用区域，节点尺寸变化时重新渲染内部图形。
     */
    function FlowPlotArea(props) {
      const hostRef = React.useRef(null);
      const [size, setSize] = React.useState({ width: 0, height: 0 });
      React.useEffect(() => {
        const element = hostRef.current;
        if (element === null) return undefined;
        const measure = () => {
          const rect = element.getBoundingClientRect();
          const next = { width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) };
          setSize((previous) => (previous.width === next.width && previous.height === next.height ? previous : next));
        };
        measure();
        if (typeof ResizeObserver === "undefined") {
          window.addEventListener("resize", measure);
          return () => window.removeEventListener("resize", measure);
        }
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
      }, []);
      return e(
        "div",
        {
          ref: hostRef,
          className: "d32-flow-plot" + (typeof props.className === "string" ? " " + props.className : ""),
          style: Object.assign({ width: "100%" }, props.style ?? {}),
        },
        size.width > 0 && size.height > 0 ? props.children(size.width, size.height) : null,
      );
    }

    const FLOW_CHART_COLORS = ["#4f8cff", "#f5c542", "#7ddc9b", "#f28b82", "#c58af9", "#5fd7d1", "#ffb86c", "#8be9fd"];

    function flowChartClamp01(value) {
      return Math.min(1, Math.max(0, value));
    }

    function flowChartClampFrac(frac) {
      const width = Math.min(1, Math.max(0.002, Number(frac.b) - Number(frac.a)));
      const a = Math.min(1 - width, Math.max(0, Number(frac.a)));
      return { a: a, b: a + width };
    }

    function flowChartTimeText(value, origin) {
      if (!Number.isFinite(value) || !Number.isFinite(origin)) return "—";
      const rel = value - origin;
      if (Math.abs(rel) >= 1000) return (rel / 1000).toFixed(Math.abs(rel) >= 10000 ? 1 : 2) + "s";
      return Math.round(rel) + "ms";
    }

    function flowChartTickText(value) {
      if (!Number.isFinite(value)) return "";
      const abs = Math.abs(value);
      if (abs >= 100000 || (abs > 0 && abs < 0.001)) return value.toExponential(1);
      return String(Math.round(value * 1000) / 1000);
    }

    function flowChartRangePoints(points, t0, t1) {
      if (!Array.isArray(points) || points.length === 0) return [];
      let low = 0;
      let high = points.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (points[mid][0] < t0) low = mid + 1;
        else high = mid;
      }
      const start = low;
      low = start;
      high = points.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (points[mid][0] <= t1) low = mid + 1;
        else high = mid;
      }
      return points.slice(start, low);
    }

    function flowChartDownsamplePoints(points, maxPoints) {
      const limit = Math.max(4, Math.floor(Number(maxPoints)));
      if (!Array.isArray(points) || points.length <= limit) return points;
      const bucketCount = Math.max(1, Math.floor(limit / 2));
      const out = [points[0]];
      const step = points.length / bucketCount;
      for (let bucket = 0; bucket < bucketCount; bucket += 1) {
        const start = Math.floor(bucket * step);
        const end = Math.min(points.length, Math.floor((bucket + 1) * step));
        if (end <= start) continue;
        let minIndex = start;
        let maxIndex = start;
        for (let index = start + 1; index < end; index += 1) {
          if (points[index][1] < points[minIndex][1]) minIndex = index;
          if (points[index][1] > points[maxIndex][1]) maxIndex = index;
        }
        if (minIndex === maxIndex) out.push(points[minIndex]);
        else if (minIndex < maxIndex) {
          out.push(points[minIndex]);
          out.push(points[maxIndex]);
        } else {
          out.push(points[maxIndex]);
          out.push(points[minIndex]);
        }
      }
      const last = points[points.length - 1];
      if (out[out.length - 1] !== last) out.push(last);
      return out;
    }

    function FlowCurveChart(props) {
      const rootRef = React.useRef(null);
      const plotRef = React.useRef(null);
      const [size, setSize] = React.useState({ width: 0, height: 0 });
      const [winFrac, setWinFrac] = React.useState(null);
      const [yWin, setYWin] = React.useState(null);
      const [autoY, setAutoY] = React.useState(true);
      const [quoteFrac, setQuoteFrac] = React.useState(null);
      const [quoteRange, setQuoteRange] = React.useState(null);
      const [quoteMode, setQuoteMode] = React.useState(false);
      const quoteFracRef = React.useRef(null);
      const quoteRef = React.useRef(null);
      const panRef = React.useRef(null);
      const brushRef = React.useRef(null);
      const ybarRef = React.useRef(null);
      const geomRef = React.useRef(null);
      const clipIdRef = React.useRef("d32-flow-chart-clip-" + Math.random().toString(36).slice(2));
      const measureSize = () => {
        const element = rootRef.current;
        if (element === null || element === undefined) return;
        const width = Math.max(1, Math.round(element.clientWidth));
        const height = Math.max(1, Math.round(element.clientHeight));
        setSize((previous) => (previous.width === width && previous.height === height ? previous : { width: width, height: height }));
      };
      React.useEffect(() => {
        const element = rootRef.current;
        if (element === null || element === undefined) return undefined;
        measureSize();
        if (typeof ResizeObserver === "undefined") {
          window.addEventListener("resize", measureSize);
          return () => window.removeEventListener("resize", measureSize);
        }
        const observer = new ResizeObserver(measureSize);
        observer.observe(element);
        window.addEventListener("resize", measureSize);
        return () => {
          observer.disconnect();
          window.removeEventListener("resize", measureSize);
        };
      }, []);
      React.useEffect(() => { measureSize(); });

      const rawSeries = Array.isArray(props.series) ? props.series : [];
      const fallbackTimes = Array.isArray(props.times) ? props.times : [];
      const normalized = [];
      let minTime = Infinity;
      let maxTime = -Infinity;
      let dataMin = Infinity;
      let dataMax = -Infinity;
      for (let seriesIndex = 0; seriesIndex < rawSeries.length; seriesIndex += 1) {
        const item = rawSeries[seriesIndex] ?? {};
        const rawValues = Array.isArray(item.values) ? item.values : [];
        const rawTimes = Array.isArray(item.times) && item.times.length === rawValues.length
          ? item.times
          : (fallbackTimes.length === rawValues.length ? fallbackTimes : null);
        const points = [];
        for (let index = 0; index < rawValues.length; index += 1) {
          const value = Number(rawValues[index]);
          const time = rawTimes !== null && Number.isFinite(Number(rawTimes[index])) ? Number(rawTimes[index]) : index * 1000;
          if (!Number.isFinite(value) || !Number.isFinite(time)) continue;
          points.push([time, value]);
          if (time < minTime) minTime = time;
          if (time > maxTime) maxTime = time;
          if (value < dataMin) dataMin = value;
          if (value > dataMax) dataMax = value;
        }
        if (points.length === 0) continue;
        normalized.push({
          id: item.id ?? ("series-" + String(seriesIndex)),
          label: item.label ?? ("CH" + String(seriesIndex + 1)),
          color: item.color ?? (props.colors ?? FLOW_CHART_COLORS)[seriesIndex % (props.colors ?? FLOW_CHART_COLORS).length],
          points: points,
        });
      }
      const extent = Number.isFinite(minTime) && Number.isFinite(maxTime)
        ? (maxTime > minTime ? { t0: minTime, t1: maxTime } : { t0: minTime - 500, t1: maxTime + 500 })
        : null;
      const chartKind = flowChartKind(props.chartType);
      const timeSelectable = chartKind === "line" || chartKind === "bar";
      const boundValue = (value) => (value === undefined || value === null || value === "" || !Number.isFinite(Number(value)) ? null : Number(value));
      const lowBound = boundValue(props.yMin);
      const highBound = boundValue(props.yMax);
      const frac = extent === null ? { a: 0, b: 1 } : flowChartClampFrac(winFrac === null ? { a: 0, b: 1 } : winFrac);
      const win = extent === null ? null : {
        t0: extent.t0 + frac.a * (extent.t1 - extent.t0),
        t1: extent.t0 + frac.b * (extent.t1 - extent.t0),
      };
      const visibleSeries = extent === null ? [] : normalized.map((series) => Object.assign({}, series, {
        visiblePoints: flowChartRangePoints(series.points, win.t0, win.t1),
      }));
      let chartX = win;
      let kindData = null;
      let kindRange = null;
      if (extent !== null) {
        if (chartKind === "bar") {
          const rowsByTime = new Map();
          visibleSeries.forEach((series, index) => {
            for (const point of series.visiblePoints) {
              let row = rowsByTime.get(point[0]);
              if (row === undefined) {
                row = new Array(visibleSeries.length + 1).fill(null);
                row[0] = point[0];
                rowsByTime.set(point[0], row);
              }
              row[index + 1] = point[1];
            }
          });
          const rows = Array.from(rowsByTime.values()).sort((left, right) => left[0] - right[0]);
          const bucketCount = Math.min(240, Math.max(2, Math.round(Number(props.barBuckets) || 32)));
          const aggregate = props.barAggregate === "max" ? "max" : props.barAggregate === "min" ? "min" : "mean";
          const bar = waveBarSeries(rows, visibleSeries.map((_, index) => index), bucketCount, aggregate);
          kindData = { bar: bar, bucketCount: bar.buckets, aggregate: bar.aggregate };
          chartX = { t0: bar.t0, t1: Math.max(bar.t0 + 1, bar.t1) };
          let barMin = 0;
          let barMax = 0;
          for (const bucketValues of bar.series) {
            for (const value of bucketValues) {
              if (value === null || !Number.isFinite(value)) continue;
              if (value < barMin) barMin = value;
              if (value > barMax) barMax = value;
            }
          }
          if (barMax - barMin < 1e-9) barMax = barMin + 1;
          const barPad = (barMax - barMin) * 0.12;
          kindRange = { y0: barMin - barPad, y1: barMax + barPad };
        } else if (chartKind === "histogram") {
          const binCount = Math.min(256, Math.max(2, Math.round(Number(props.bins) || 24)));
          const columns = visibleSeries.map((series) => series.visiblePoints.map((point) => point[1]));
          const histogram = waveHistogram(columns, binCount);
          kindData = { histogram: histogram, bins: histogram.bins };
          chartX = { t0: histogram.min, t1: histogram.max > histogram.min ? histogram.max : histogram.min + 1 };
          let maxCount = 0;
          for (const counts of histogram.counts) {
            for (const count of counts) if (count > maxCount) maxCount = count;
          }
          kindRange = { y0: 0, y1: Math.max(1, maxCount * 1.12) };
        } else if (chartKind === "spectrum") {
          const fftSize = Math.min(4096, Math.max(256, Math.round(Number(props.fftSize) || 1024)));
          const fftWindow = ["hann", "hamming", "blackman", "rect"].indexOf(props.fftWindow) >= 0 ? props.fftWindow : "hann";
          const useDb = props.spectrumDb === true;
          const spectrumRows = [];
          let peak = -Infinity;
          let lowest = Infinity;
          let maxFreq = 0;
          visibleSeries.forEach((series) => {
            const points = series.visiblePoints;
            let sampleRate = 20;
            if (points.length >= 2) {
              const dtMs = (points[points.length - 1][0] - points[0][0]) / (points.length - 1);
              if (dtMs > 0) sampleRate = 1000 / dtMs;
            }
            const spectrum = waveFft(points.map((point) => point[1]), sampleRate, { maxSize: fftSize, window: fftWindow });
            const values = spectrum.magnitudes.map((magnitude) => (useDb ? 20 * Math.log10(Math.max(magnitude, 1e-12)) : magnitude));
            spectrumRows.push(Object.assign({}, series, { spectrum: spectrum, values: values, sampleRate: sampleRate }));
            if (values.length > 0) {
              for (const value of values) {
                if (value > peak) peak = value;
                if (value < lowest) lowest = value;
              }
              maxFreq = Math.max(maxFreq, spectrum.frequencies[spectrum.frequencies.length - 1]);
            }
          });
          kindData = { spectrumRows: spectrumRows, fftSize: fftSize, fftWindow: fftWindow, useDb: useDb };
          chartX = { t0: 0, t1: Math.max(0.0001, maxFreq) };
          if (Number.isFinite(peak) && maxFreq > 0) {
            kindRange = useDb
              ? { y0: Number.isFinite(lowest) ? Math.max(peak - 120, Math.min(peak - 80, lowest - 2)) : peak - 80, y1: peak + 4 }
              : { y0: 0, y1: Math.max(0.0001, peak * 1.12) };
          } else {
            kindRange = useDb ? { y0: -80, y1: 0 } : { y0: 0, y1: 1 };
          }
        }
      }
      const makeAutoRange = () => {
        if (normalized.length === 0) return { y0: 0, y1: 1 };
        if (chartKind !== "line") {
          const base = kindRange ?? { y0: 0, y1: 1 };
          let y0 = lowBound !== null ? lowBound : base.y0;
          let y1 = highBound !== null ? highBound : base.y1;
          if (!(Number.isFinite(y0) && Number.isFinite(y1))) return { y0: 0, y1: 1 };
          if (!(y1 > y0)) {
            if (lowBound !== null && highBound === null) y1 = y0 + 1;
            else if (lowBound === null && highBound !== null) y0 = y1 - 1;
            else { y0 -= 0.5; y1 += 0.5; }
          }
          return { y0: y0, y1: y1 };
        }
        let y0 = lowBound !== null ? lowBound : dataMin;
        let y1 = highBound !== null ? highBound : dataMax;
        if (!(Number.isFinite(y0) && Number.isFinite(y1))) return { y0: 0, y1: 1 };
        if (lowBound === null && highBound === null) {
          const pad = (y1 - y0) * 0.08 || 0.5;
          y0 -= pad;
          y1 += pad;
        }
        if (!(y1 > y0)) {
          if (lowBound !== null && highBound === null) y1 = y0 + 1;
          else if (lowBound === null && highBound !== null) y0 = y1 - 1;
          else { y0 -= 0.5; y1 += 0.5; }
        }
        return { y0: y0, y1: y1 };
      };
      const autoRange = makeAutoRange();
      const currentY = autoY === true || yWin === null || !(Number(yWin.y1) > Number(yWin.y0))
        ? autoRange
        : yWin;
      const chartHeight = Math.max(1, size.height - 25);
      const small = size.width < 190;
      const margin = { left: small ? 31 : 42, right: small ? 10 : 16, top: 5, bottom: small ? 14 : 16 };
      const plotWidth = Math.max(1, size.width - margin.left - margin.right);
      const plotHeight = Math.max(1, chartHeight - margin.top - margin.bottom);
      const geometry = extent === null ? null : {
        width: size.width,
        height: chartHeight,
        margin: margin,
        plotWidth: plotWidth,
        plotHeight: plotHeight,
        extent: extent,
        frac: frac,
        win: win,
        chartKind: chartKind,
        chartX: chartX,
        kindData: kindData,
        fullY: autoRange,
        currentY: currentY,
      };
      geomRef.current = geometry;

      const eventPoint = (event, host, geom) => {
        const rect = host.getBoundingClientRect();
        const scaleX = geom.width / Math.max(1, rect.width);
        const scaleY = geom.height / Math.max(1, rect.height);
        return { x: (event.clientX - rect.left) * scaleX, y: (event.clientY - rect.top) * scaleY };
      };
      const insidePlot = (point, geom) => point.x >= geom.margin.left && point.x <= geom.margin.left + geom.plotWidth
        && point.y >= geom.margin.top && point.y <= geom.margin.top + geom.plotHeight;
      const clampYWin = (next) => {
        const span = Math.max(1e-9, Number(next.y1) - Number(next.y0));
        const y0 = Number(next.y0);
        return { y0: y0, y1: y0 + span };
      };
      const zoomXBy = (geom, anchorFrac, scale) => {
        const current = geom.frac;
        const span = current.b - current.a;
        const anchor = current.a + anchorFrac * span;
        const a = anchor - (anchor - current.a) * scale;
        const b = anchor + (current.b - anchor) * scale;
        if ((b - a) * (geom.extent.t1 - geom.extent.t0) <= 1) return;
        setWinFrac(flowChartClampFrac({ a: a, b: b }));
      };
      const startPan = (event) => {
        const geom = geomRef.current;
        const host = plotRef.current;
        if (geom === null || host === null || event.button !== 0) return;
        const target = event.target;
        if (target !== null && target !== undefined && typeof target.closest === "function"
          && target.closest("button, input, select, textarea, .d32-flow-chart-brush, .d32-flow-chart-ybar") !== null) return;
        const point = eventPoint(event, host, geom);
        if (!insidePlot(point, geom)) return;
        event.preventDefault();
        event.stopPropagation();
        if (typeof props.onActivate === "function") props.onActivate();
        try { host.setPointerCapture(event.pointerId); } catch (error) { /* 合成事件 */ }
        if (timeSelectable && (event.shiftKey === true || quoteMode === true)) {
          setQuoteFrac(null);
          quoteFracRef.current = null;
          setQuoteRange(null);
          quoteRef.current = {
            geom: geom,
            host: host,
            win: geom.win,
            startFrac: flowChartClamp01((point.x - geom.margin.left) / geom.plotWidth),
          };
          return;
        }
        panRef.current = {
          geom: geom,
          host: host,
          px: point.x,
          py: point.y,
          win: geom.win,
          frac: geom.frac,
          fullY: geom.fullY,
          startY: geom.currentY,
        };
      };
      const movePan = (event) => {
        const host = plotRef.current;
        if (host === null) return;
        if (quoteRef.current !== null) {
          const active = quoteRef.current;
          const point = eventPoint(event, active.host, active.geom);
          const nextFrac = flowChartClamp01((point.x - active.geom.margin.left) / active.geom.plotWidth);
          const next = {
            a: Math.min(active.startFrac, nextFrac),
            b: Math.max(active.startFrac, nextFrac),
          };
          quoteFracRef.current = next;
          setQuoteFrac(next);
          return;
        }
        const start = panRef.current;
        if (start === null) return;
        const point = eventPoint(event, start.host, start.geom);
        const dt = -((start.px - point.x) / start.geom.plotWidth) * (start.frac.b - start.frac.a);
        setWinFrac(flowChartClampFrac({ a: start.frac.a + dt, b: start.frac.b + dt }));
        if (Math.abs(point.y - start.py) > 3) {
          const ySpan = start.startY.y1 - start.startY.y0;
          const dv = ((point.y - start.py) / start.geom.plotHeight) * ySpan;
          setAutoY(false);
          setYWin(clampYWin({ y0: start.startY.y0 + dv, y1: start.startY.y1 + dv }));
        }
      };
      const endPan = () => {
        panRef.current = null;
        if (quoteRef.current !== null) {
          const active = quoteRef.current;
          quoteRef.current = null;
          const selected = quoteFracRef.current;
          if (selected !== null && selected.b - selected.a >= 0.005) {
            const span = Math.max(1e-6, active.win.t1 - active.win.t0);
            setQuoteRange({ from: active.win.t0 + span * selected.a, to: active.win.t0 + span * selected.b });
          } else {
            quoteFracRef.current = null;
            setQuoteFrac(null);
            setQuoteRange(null);
          }
          setQuoteMode(false);
        }
      };
      const startBrush = (event, mode) => {
        const geom = geomRef.current;
        if (geom === null) return;
        event.preventDefault();
        event.stopPropagation();
        const node = event.currentTarget.closest(".d32-flow-chart-brush") ?? event.currentTarget;
        const track = node.getBoundingClientRect();
        if (track.width < 2) return;
        const pointer = flowChartClamp01((event.clientX - track.left) / track.width);
        const fracNow = geom.frac;
        const picked = mode === "l" || mode === "r" ? mode : (Math.abs(pointer - fracNow.a) <= Math.abs(pointer - fracNow.b) ? "l" : "r");
        brushRef.current = { mode: picked, pointer: pointer, startFrac: fracNow, trackLeft: track.left, trackWidth: track.width };
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch (error) { /* 合成事件 */ }
      };
      const moveBrush = (event) => {
        const start = brushRef.current;
        if (start === null) return;
        const pointer = flowChartClamp01((event.clientX - start.trackLeft) / start.trackWidth);
        if (start.mode === "move") {
          const delta = pointer - start.pointer;
          setWinFrac(flowChartClampFrac({ a: start.startFrac.a + delta, b: start.startFrac.b + delta }));
        } else if (start.mode === "l") {
          setWinFrac(flowChartClampFrac({ a: Math.min(start.startFrac.b - 0.002, pointer), b: start.startFrac.b }));
        } else {
          setWinFrac(flowChartClampFrac({ a: start.startFrac.a, b: Math.max(start.startFrac.a + 0.002, pointer) }));
        }
      };
      const endBrush = () => { brushRef.current = null; };
      const startYbar = (event, mode) => {
        const geom = geomRef.current;
        if (geom === null) return;
        event.preventDefault();
        event.stopPropagation();
        const node = event.currentTarget.closest(".d32-flow-chart-ybar") ?? event.currentTarget;
        const track = node.getBoundingClientRect();
        if (track.height < 2) return;
        const barMin = Math.min(geom.fullY.y0, geom.currentY.y0);
        const barMax = Math.max(geom.fullY.y1, geom.currentY.y1);
        ybarRef.current = {
          mode: mode,
          y: event.clientY,
          yw: geom.currentY,
          barMin: barMin,
          barMax: barMax,
          trackTop: track.top,
          trackHeight: track.height,
        };
        try { event.currentTarget.setPointerCapture(event.pointerId); } catch (error) { /* 合成事件 */ }
      };
      const moveYbar = (event) => {
        const start = ybarRef.current;
        if (start === null) return;
        const geom = geomRef.current;
        if (geom === null) return;
        const barSpan = Math.max(1e-9, start.barMax - start.barMin);
        if (start.mode === "top" || start.mode === "bottom") {
          const pointer = flowChartClamp01((event.clientY - start.trackTop) / start.trackHeight);
          const minSpan = Math.max(1e-9, barSpan * 0.01);
          const value = start.barMax - pointer * barSpan;
          if (start.mode === "top") {
            setAutoY(false);
            setYWin({ y0: start.yw.y0, y1: Math.max(start.yw.y0 + minSpan, value) });
          } else {
            setAutoY(false);
            setYWin({ y0: Math.min(start.yw.y1 - minSpan, value), y1: start.yw.y1 });
          }
          return;
        }
        const dv = -((event.clientY - start.y) / Math.max(2, start.trackHeight)) * barSpan;
        setAutoY(false);
        setYWin({ y0: start.yw.y0 + dv, y1: start.yw.y1 + dv });
      };
      const endYbar = () => { ybarRef.current = null; };

      React.useEffect(() => {
        const host = plotRef.current;
        if (host === null || host === undefined) return undefined;
        const onWheel = (event) => {
          const geom = geomRef.current;
          if (geom === null) return;
          const point = eventPoint(event, host, geom);
          if (!insidePlot(point, geom)) return;
          event.preventDefault();
          event.stopPropagation();
          const ratioX = flowChartClamp01((point.x - geom.margin.left) / geom.plotWidth);
          const ratioY = flowChartClamp01((point.y - geom.margin.top) / geom.plotHeight);
          if (event.ctrlKey === true || event.metaKey === true) {
            const base = geom.currentY;
            const span = base.y1 - base.y0;
            const anchorV = base.y1 - ratioY * span;
            const scale = event.deltaY < 0 ? 0.82 : 1.22;
            setAutoY(false);
            setYWin(clampYWin({
              y0: anchorV - (anchorV - base.y0) * scale,
              y1: anchorV + (base.y1 - anchorV) * scale,
            }));
            return;
          }
          if (event.shiftKey === true) {
            zoomXBy(geom, ratioX, event.deltaY < 0 ? 0.82 : 1.22);
            return;
          }
          const step = (event.deltaY < 0 ? -1 : 1) * (geom.frac.b - geom.frac.a) * 0.2;
          setWinFrac(flowChartClampFrac({ a: geom.frac.a + step, b: geom.frac.b + step }));
        };
        host.addEventListener("wheel", onWheel, { passive: false });
        return () => host.removeEventListener("wheel", onWheel);
      });

      const quoteSelection = () => {
        const geom = geomRef.current;
        if (geom === null || geom.extent === null) return;
        const selected = timeSelectable
          ? (quoteRange !== null
              ? quoteRange
              : (quoteFrac !== null ? {
                  from: geom.win.t0 + (geom.win.t1 - geom.win.t0) * quoteFrac.a,
                  to: geom.win.t0 + (geom.win.t1 - geom.win.t0) * quoteFrac.b,
                } : null))
          : { from: geom.win.t0, to: geom.win.t1 };
        if (selected === null) {
          if (timeSelectable) setQuoteMode(true);
          return;
        }
        const from = Math.round(selected.from);
        const to = Math.round(selected.to);
        const origin = Math.min(geom.extent.t0, from);
        const title = String(props.title ?? "曲线节点");
        const kindLabel = String(props.kindLabel ?? FLOW_GRAPH_TYPES[chartKind] ?? "波形");
        const rows = [
          "图形：" + kindLabel + (title !== "" && title !== kindLabel ? "（" + title + "）" : ""),
          "区间 " + flowChartTimeText(from, origin) + "–" + flowChartTimeText(to, origin)
            + "（" + String(Math.max(0, to - from)) + " ms）",
        ];
        if (chartKind === "bar") {
          rows.push("分桶数 " + String(kindData?.bucketCount ?? 32) + " · 聚合 " + (FLOW_CHART_BAR_AGGREGATES[kindData?.aggregate] ?? "平均"));
        } else if (chartKind === "histogram") {
          rows.push("分箱数 " + String(kindData?.bins ?? 24));
        } else if (chartKind === "spectrum") {
          rows.push("FFT " + String(kindData?.fftSize ?? 1024) + " 点 · 窗函数 " + (FLOW_CHART_FFT_WINDOWS[kindData?.fftWindow] ?? "Hann") + " · 幅度 " + (kindData?.useDb ? "dB" : "线性"));
        }
        rows.push(
          "",
          "| 曲线 | 点数 | min | max | mean | rms |",
          "| --- | --- | --- | --- | --- | --- |",
        );
        let totalPoints = 0;
        let seriesRows = 0;
        for (const series of normalized) {
          const values = flowChartRangePoints(series.points, from, to).map((point) => point[1]);
          if (values.length === 0) continue;
          seriesRows += 1;
          totalPoints = Math.max(totalPoints, values.length);
          let low = Infinity;
          let high = -Infinity;
          let sum = 0;
          let square = 0;
          for (const value of values) {
            low = Math.min(low, value);
            high = Math.max(high, value);
            sum += value;
            square += value * value;
          }
          const mean = sum / values.length;
          const rms = Math.sqrt(square / values.length);
          rows.push("| " + series.label + " | " + String(values.length) + " | " + flowChartTickText(low) + " | "
            + flowChartTickText(high) + " | " + flowChartTickText(mean) + " | " + flowChartTickText(rms) + " |");
        }
        if (seriesRows === 0) rows.push("| — | 0 | — | — | — | — |");
        if (totalPoints > 0) rows[1] += " · " + String(totalPoints) + " 点";
        window.dispatchEvent(new CustomEvent("dsh-wave-quote", {
          detail: {
            from: from,
            to: to,
            origin: origin,
            kind: props.kind ?? "flow-graph",
            summary: rows.join("\n"),
          },
        }));
        setQuoteFrac(null);
        quoteFracRef.current = null;
        setQuoteRange(null);
        setQuoteMode(false);
      };
      const resetView = () => {
        setWinFrac({ a: 0, b: 1 });
        setYWin(null);
        setAutoY(true);
      };
      if (extent === null) {
        return e("div", { ref: rootRef, className: "d32-flow-chart", style: Object.assign({ width: "100%", minHeight: "112px" }, props.style ?? {}) },
          e("div", { ref: plotRef, className: "d32-flow-chart-plot" }),
          e("div", { className: "d32-flow-chart-readout" }, "等待采样…"));
      }
      const xOf = (value) => margin.left + ((value - chartX.t0) / Math.max(1e-9, chartX.t1 - chartX.t0)) * plotWidth;
      const yOf = (value) => margin.top + (1 - (value - currentY.y0) / Math.max(1e-9, currentY.y1 - currentY.y0)) * plotHeight;
      const xTicks = [];
      const xTickCount = Math.max(2, Math.min(6, Math.floor(plotWidth / 54)));
      for (let index = 0; index < xTickCount; index += 1) xTicks.push(chartX.t0 + ((chartX.t1 - chartX.t0) * index) / Math.max(1, xTickCount - 1));
      const xTickText = (tick) => (chartKind === "spectrum"
        ? flowChartTickText(tick) + " Hz"
        : chartKind === "histogram"
          ? flowChartTickText(tick)
          : flowChartTimeText(tick, extent.t0));
      const yTicks = [];
      const yTickCount = Math.max(2, Math.min(5, Math.floor(plotHeight / 28)));
      for (let index = 0; index < yTickCount; index += 1) yTicks.push(currentY.y1 - ((currentY.y1 - currentY.y0) * index) / Math.max(1, yTickCount - 1));
      const axisColor = "var(--d32-line)";
      const textColor = "var(--d32-text-3)";
      const fontFamily = "var(--d32-font-code, monospace)";
      const fontSize = small ? 8 : 9;
      const clipId = clipIdRef.current;
      const selection = !timeSelectable ? null : (quoteRange !== null
        ? quoteRange
        : (quoteFrac !== null ? {
            from: win.t0 + (win.t1 - win.t0) * quoteFrac.a,
            to: win.t0 + (win.t1 - win.t0) * quoteFrac.b,
          } : null));
      let selectionLeft = null;
      let selectionRight = null;
      if (selection !== null) {
        const left = Math.max(margin.left, Math.min(margin.left + plotWidth, xOf(selection.from)));
        const right = Math.max(margin.left, Math.min(margin.left + plotWidth, xOf(selection.to)));
        if (right > left) {
          selectionLeft = left;
          selectionRight = right;
        }
      }
      const selectionButtonLeft = selectionLeft === null ? null : Math.max(margin.left, Math.min(size.width - 64, selectionRight - 62));
      const ybarMin = Math.min(autoRange.y0, currentY.y0);
      const ybarMax = Math.max(autoRange.y1, currentY.y1);
      const ybarSpan = Math.max(1e-9, ybarMax - ybarMin);
      const ybarTop = flowChartClamp01(1 - (currentY.y1 - ybarMin) / ybarSpan);
      const ybarHeight = flowChartClamp01((currentY.y1 - currentY.y0) / ybarSpan);
      const timeRangeText = "X " + flowChartTimeText(win.t0, extent.t0) + "–" + flowChartTimeText(win.t1, extent.t0)
        + " · Y " + flowChartTickText(currentY.y0) + "–" + flowChartTickText(currentY.y1)
        + (selection !== null ? " · 已选 " + flowChartTimeText(selection.from, Math.min(extent.t0, selection.from))
          + "–" + flowChartTimeText(selection.to, Math.min(extent.t0, selection.from)) : "");
      const kindRangeText = chartKind === "spectrum"
        ? "X 0–" + flowChartTickText(chartX.t1) + " Hz · Y " + flowChartTickText(currentY.y0) + "–" + flowChartTickText(currentY.y1)
        : "X " + flowChartTickText(chartX.t0) + "–" + flowChartTickText(chartX.t1)
          + " · Y " + flowChartTickText(currentY.y0) + "–" + flowChartTickText(currentY.y1);
      const rangeText = timeSelectable ? timeRangeText : kindRangeText;
      const svgChildren = [];
      svgChildren.push(e("defs", { key: "plot-clip-defs" }, e(
        "clipPath",
        { id: clipId },
        e("rect", { x: margin.left, y: margin.top, width: plotWidth, height: plotHeight }),
      )));
      for (const tick of yTicks) {
        const y = margin.top + (1 - (tick - currentY.y0) / Math.max(1e-9, currentY.y1 - currentY.y0)) * plotHeight;
        svgChildren.push(e("line", {
          key: "ygrid-" + String(tick),
          x1: margin.left,
          x2: margin.left + plotWidth,
          y1: y,
          y2: y,
          stroke: "var(--d32-line)",
          strokeWidth: 0.6,
          opacity: 0.55,
        }));
        svgChildren.push(e("text", {
          key: "ytick-" + String(tick),
          x: margin.left - 4,
          y: y + 3,
          textAnchor: "end",
          fill: textColor,
          fontSize: fontSize,
          fontFamily: fontFamily,
        }, flowChartTickText(tick)));
      }
      for (const tick of xTicks) {
        const x = xOf(tick);
        svgChildren.push(e("line", {
          key: "xgrid-" + String(tick),
          x1: x,
          x2: x,
          y1: margin.top,
          y2: margin.top + plotHeight,
          stroke: "var(--d32-line)",
          strokeWidth: 0.6,
          opacity: 0.45,
        }));
        svgChildren.push(e("text", {
          key: "xtick-" + String(tick),
          x: x,
          y: margin.top + plotHeight + (small ? 10 : 12),
          textAnchor: "middle",
          fill: textColor,
          fontSize: fontSize,
          fontFamily: fontFamily,
        }, xTickText(tick)));
      }
      svgChildren.push(e("line", { key: "xaxis", x1: margin.left, x2: margin.left + plotWidth, y1: margin.top + plotHeight, y2: margin.top + plotHeight, stroke: axisColor, strokeWidth: 1 }));
      svgChildren.push(e("line", { key: "yaxis", x1: margin.left, x2: margin.left, y1: margin.top, y2: margin.top + plotHeight, stroke: axisColor, strokeWidth: 1 }));
      const renderPointLimit = Math.max(400, Math.min(4000, Math.round(plotWidth * 2)));
      const dataChildren = [];
      if (chartKind === "line") {
        for (const series of visibleSeries) {
          const visible = series.visiblePoints;
          if (visible.length === 0) continue;
          const drawn = flowChartDownsamplePoints(visible, renderPointLimit);
          const path = drawn.map((point, index) => (index === 0 ? "M" : "L") + xOf(point[0]).toFixed(1) + " " + yOf(point[1]).toFixed(1)).join(" ");
          if (props.fill === true) {
            const bottom = (margin.top + plotHeight).toFixed(1);
            const area = path + " L" + xOf(drawn[drawn.length - 1][0]).toFixed(1) + " " + bottom
              + " L" + xOf(drawn[0][0]).toFixed(1) + " " + bottom + " Z";
            dataChildren.push(e("path", { key: "area-" + series.id, d: area, fill: series.color, opacity: 0.16 }));
          }
          if (drawn.length === 1) {
            dataChildren.push(e("circle", { key: "point-" + series.id, cx: xOf(drawn[0][0]).toFixed(1), cy: yOf(drawn[0][1]).toFixed(1), r: 2, fill: series.color }));
          } else {
            dataChildren.push(e("path", { key: "line-" + series.id, d: path, fill: "none", stroke: series.color, strokeWidth: 1.5, vectorEffect: "non-scaling-stroke" }));
          }
        }
      } else if (chartKind === "bar" && kindData !== null) {
        const bar = kindData.bar;
        const zeroY = yOf(Math.min(Math.max(0, currentY.y0), currentY.y1));
        const groupWidth = plotWidth / Math.max(1, bar.buckets);
        const inner = Math.max(1, groupWidth - 2);
        const channelCountVisible = Math.max(1, bar.series.length);
        const barWidth = Math.max(1, inner / channelCountVisible - 1);
        for (let bucket = 0; bucket < bar.buckets; bucket += 1) {
          for (let c = 0; c < bar.series.length; c += 1) {
            const value = bar.series[c][bucket];
            if (value === null || !Number.isFinite(value)) continue;
            const x = margin.left + bucket * groupWidth + 1 + c * (barWidth + 1);
            const y = yOf(value);
            dataChildren.push(e("rect", {
              key: "bar-" + String(bucket) + "-" + String(c),
              x: x.toFixed(1),
              y: Math.min(y, zeroY).toFixed(1),
              width: Math.max(1, barWidth).toFixed(1),
              height: Math.max(0.8, Math.abs(y - zeroY)).toFixed(1),
              fill: visibleSeries[c]?.color ?? FLOW_CHART_COLORS[c % FLOW_CHART_COLORS.length],
              opacity: 0.8,
            }));
          }
        }
      } else if (chartKind === "histogram" && kindData !== null) {
        const histogram = kindData.histogram;
        const groupWidth = plotWidth / Math.max(1, histogram.bins);
        const inner = Math.max(1, groupWidth - 2);
        const channelCountVisible = Math.max(1, histogram.counts.length);
        const barWidth = Math.max(1, inner / channelCountVisible - 1);
        const bottom = margin.top + plotHeight;
        for (let bin = 0; bin < histogram.bins; bin += 1) {
          for (let c = 0; c < histogram.counts.length; c += 1) {
            const count = histogram.counts[c][bin];
            if (!(count > 0)) continue;
            const x = margin.left + bin * groupWidth + 1 + c * (barWidth + 1);
            const y = yOf(count);
            dataChildren.push(e("rect", {
              key: "hist-" + String(bin) + "-" + String(c),
              x: x.toFixed(1),
              y: y.toFixed(1),
              width: Math.max(1, barWidth).toFixed(1),
              height: Math.max(0.8, bottom - y).toFixed(1),
              fill: visibleSeries[c]?.color ?? FLOW_CHART_COLORS[c % FLOW_CHART_COLORS.length],
              opacity: 0.8,
            }));
          }
        }
      } else if (chartKind === "spectrum" && kindData !== null) {
        const spectrumRows = kindData.spectrumRows;
        let drawnAny = false;
        for (const row of spectrumRows) {
          if (row.values.length < 2 || row.spectrum.frequencies.length < 2) continue;
          const points = [];
          for (let index = 0; index < row.values.length; index += 1) {
            points.push([row.spectrum.frequencies[index], row.values[index]]);
          }
          const drawn = flowChartDownsamplePoints(points, renderPointLimit);
          if (drawn.length === 0) continue;
          drawnAny = true;
          const path = drawn.map((point, index) => (index === 0 ? "M" : "L") + xOf(point[0]).toFixed(1) + " " + yOf(point[1]).toFixed(1)).join(" ");
          if (props.fill === true) {
            const bottom = (margin.top + plotHeight).toFixed(1);
            const area = path + " L" + xOf(drawn[drawn.length - 1][0]).toFixed(1) + " " + bottom
              + " L" + xOf(drawn[0][0]).toFixed(1) + " " + bottom + " Z";
            dataChildren.push(e("path", { key: "area-" + row.id, d: area, fill: row.color, opacity: 0.16 }));
          }
          if (drawn.length === 1) {
            dataChildren.push(e("circle", { key: "point-" + row.id, cx: xOf(drawn[0][0]).toFixed(1), cy: yOf(drawn[0][1]).toFixed(1), r: 2, fill: row.color }));
          } else {
            dataChildren.push(e("path", { key: "line-" + row.id, d: path, fill: "none", stroke: row.color, strokeWidth: 1.5, vectorEffect: "non-scaling-stroke" }));
          }
        }
        if (!drawnAny) {
          svgChildren.push(e("text", {
            key: "spectrum-empty",
            x: margin.left + plotWidth / 2,
            y: margin.top + plotHeight / 2,
            textAnchor: "middle",
            fill: textColor,
            fontSize: fontSize,
            fontFamily: fontFamily,
          }, "频域需要至少 4 个采样点"));
        }
      }
      if (dataChildren.length > 0) {
        svgChildren.push(e("g", { key: "plot-data", clipPath: "url(#" + clipId + ")" }, ...dataChildren));
      }
      const triggerTime = Number(props.triggerTime);
      if (timeSelectable && Number.isFinite(triggerTime) && triggerTime >= win.t0 && triggerTime <= win.t1) {
        const x = xOf(triggerTime);
        svgChildren.push(e("line", {
          key: "trigger-marker",
          x1: x,
          x2: x,
          y1: margin.top,
          y2: margin.top + plotHeight,
          stroke: "var(--d32-accent)",
          strokeWidth: 1,
          strokeDasharray: "3 3",
          opacity: 0.75,
        }));
      }
      if (selectionLeft !== null && selectionRight !== null) {
        svgChildren.push(e("rect", {
          key: "quote-selection",
          className: "d32-flow-chart-selection",
          x: selectionLeft.toFixed(1),
          y: margin.top,
          width: Math.max(1, selectionRight - selectionLeft).toFixed(1),
          height: plotHeight,
          fill: "rgba(78,148,255,0.14)",
          stroke: "var(--d32-accent)",
          strokeWidth: 1,
          strokeDasharray: "3 3",
        }));
      }
      return e(
        "div",
        {
          ref: rootRef,
          className: "d32-flow-chart",
          "data-flow-chart": props.kind ?? "flow-graph",
          style: Object.assign({ width: "100%", minHeight: "112px" }, props.style ?? {}),
          title: timeSelectable
            ? "Shift+滚轮缩放 X · Ctrl+滚轮缩放 Y · 普通滚轮平移 · 拖拽平移 · Shift+拖拽框选引用"
            : "Shift+滚轮缩放样本窗 · Ctrl+滚轮缩放 Y · 普通滚轮平移 · 拖拽平移/上下拖拽 · 双击恢复范围 · 引用当前" + String(props.kindLabel ?? "波形") + "（可见时间窗内的数据）",
        },
        e(
          "div",
          {
            ref: plotRef,
            className: "d32-flow-chart-plot",
            style: { height: chartHeight + "px" },
            onPointerDown: startPan,
            onPointerMove: movePan,
            onPointerUp: endPan,
            onPointerCancel: endPan,
            onDoubleClick: resetView,
          },
          e("svg", {
            width: size.width,
            height: chartHeight,
            viewBox: "0 0 " + String(size.width) + " " + String(chartHeight),
            style: { display: "block", width: "100%", height: "100%" },
            "aria-label": props.kindLabel ?? "曲线",
          }, ...svgChildren),
          e("button", {
            type: "button",
            className: "d32-flow-chart-quote",
            "data-flow-chart-quote": "1",
            "data-on": timeSelectable && quoteMode === true ? "1" : "0",
            "aria-label": "引用到对话",
            "aria-pressed": timeSelectable && quoteMode === true ? "true" : "false",
            title: !timeSelectable
              ? "把当前" + String(props.kindLabel ?? "波形") + "（可见窗口的数据 + 统计）引用到对话"
              : (quoteRange !== null || quoteFrac !== null
                  ? "把框选的这段引用到对话"
                  : (quoteMode === true ? "在图上拖拽框选一段" : "点击后在图上拖拽框选一段引用到对话")),
            onPointerDown: (event) => event.stopPropagation(),
            onClick: quoteSelection,
          }, "引用"),
          selectionLeft !== null
            ? e("button", {
                type: "button",
                className: "d32-flow-chart-quote d32-flow-chart-quote-selection",
                "data-flow-chart-quote": "1",
                title: "引用选中的区间到对话",
                onPointerDown: (event) => event.stopPropagation(),
                onClick: quoteSelection,
                style: { left: selectionButtonLeft + "px", top: (margin.top + 2) + "px", right: "auto" },
              }, "引用到对话")
            : null,
          e(
            "div",
            {
              className: "d32-flow-chart-ybar",
              style: { top: margin.top + "px", height: plotHeight + "px" },
              title: "拖动滑块平移 Y 范围，拖动上下端点缩放 Y 范围，双击恢复自动范围",
              onPointerDown: (event) => startYbar(event, "move"),
              onPointerMove: moveYbar,
              onPointerUp: endYbar,
              onPointerCancel: endYbar,
              onDoubleClick: (event) => { event.stopPropagation(); setYWin(null); setAutoY(true); },
            },
            e("div", {
              className: "d32-flow-chart-ybar-window",
              style: { top: (ybarTop * 100).toFixed(1) + "%", height: (Math.max(0.04, ybarHeight) * 100).toFixed(1) + "%" },
              onPointerDown: (event) => startYbar(event, "move"),
            },
              e("div", {
                className: "d32-flow-chart-ybar-handle d32-flow-chart-ybar-handle-top",
                onPointerDown: (event) => startYbar(event, "top"),
              }),
              e("div", {
                className: "d32-flow-chart-ybar-handle d32-flow-chart-ybar-handle-bottom",
                onPointerDown: (event) => startYbar(event, "bottom"),
              }),
            ),
          ),
        ),
        e(
          "div",
          {
            className: "d32-flow-chart-brush",
            style: { marginLeft: margin.left + "px", marginRight: margin.right + "px" },
            title: timeSelectable
              ? "拖动滑块平移 X 范围，拖动两端缩放 X 范围，双击恢复全程"
              : "拖动滑块选择参与统计的样本窗口，拖动两端缩放，双击恢复全程",
            onPointerDown: (event) => startBrush(event, "auto"),
            onPointerMove: moveBrush,
            onPointerUp: endBrush,
            onPointerCancel: endBrush,
            onDoubleClick: (event) => { event.stopPropagation(); setWinFrac({ a: 0, b: 1 }); },
          },
          e("div", { className: "d32-flow-chart-brush-track" }),
          e("div", {
            className: "d32-flow-chart-brush-window",
            style: { left: (frac.a * 100).toFixed(2) + "%", width: ((frac.b - frac.a) * 100).toFixed(2) + "%" },
            onPointerDown: (event) => startBrush(event, "auto"),
          },
            e("div", { className: "d32-flow-chart-brush-handle d32-flow-chart-brush-handle-left", onPointerDown: (event) => startBrush(event, "l") }),
            e("div", { className: "d32-flow-chart-brush-handle d32-flow-chart-brush-handle-right", onPointerDown: (event) => startBrush(event, "r") }),
          ),
        ),
        e("div", { className: "d32-flow-chart-readout", title: rangeText + " · " + String(props.kindLabel ?? "曲线") }, rangeText),
      );
    }

    function FlowNodeCard(props) {
      const node = props.node;
      const catalog = FLOW_CATALOG[node.type];
      const state = props.state ?? null;
      const width = flowNodeWidth(node);
      const height = flowNodeHeight(node);
      const isConfig = catalog?.config === true;
      const sizeInfo = flowNodeSizeInfo(width, height);
      const statusInfo = flowNodeStatusInfo(node, state, props.channelStatus);
      const symbol = node.type === "variable" && typeof node.config?.symbolId === "string"
        ? props.symbolById.get(node.config.symbolId)
        : undefined;
      const inputs = catalog === undefined ? [] : catalog.inputs;
      const outputs = flowNodeOutputs(node);
      const rows = [];
      const connectedInputs = props.connectedInputs;
      const connectedOutputs = props.connectedOutputs;
      inputs.forEach((port, index) => {
        const key = "input-" + port.id;
        const connected = connectedInputs.has(node.id + ":" + port.id);
        const multiple = port.multiple === true;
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
            title: multiple ? "输入端口（可接多路）" : "输入端口",
            "aria-label": "输入端口 " + port.label + (multiple ? "（可接多路）" : ""),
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
        const backendLabel = node.config?.backend === "probe-rs-cli" ? "probe-rs CLI" : "OpenOCD Tcl";
        const detail = configFile === "" ? "自动配置" : configFile.split(/[\\/]/u).pop();
        preview = e(
          "div",
          { className: "d32-flow-node-preview", title: configFile === "" ? "自动使用工程 OpenOCD 配置" : configFile },
          backendLabel + " · " + detail
            + (!sizeInfo.compact && Number.isFinite(speed) && speed > 0 ? " · " + String(Math.round(speed)) + " kHz" : "")
            + (!sizeInfo.compact && targetName !== "" ? " · " + targetName : (!sizeInfo.compact && Number.isInteger(accessPort) && accessPort > 0 ? " · AP" + String(accessPort) : "")),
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
          symbol === undefined ? "未选择变量" : symbol.name + (sizeInfo.spacious ? " · " + symbol.typeName : ""),
        );
      } else if (FLOW_CHANNEL_TYPES.indexOf(node.type) >= 0) {
        const count = flowChannelCount(node);
        const protocol = flowSourceProtocol(node);
        const protocolLabel = WAVE_PROTOCOLS.find((item) => item.key === protocol)?.label ?? protocol;
        const values = state !== null && state.ok === true && Array.isArray(state.value) ? state.value : null;
        const channelStatus = props.channelStatus !== null && typeof props.channelStatus === "object" ? props.channelStatus : null;
        const channelError = channelStatus !== null && typeof channelStatus.error === "string" ? channelStatus.error : "";
        preview = e(
          "div",
          { className: "d32-flow-node-preview", title: channelError !== "" ? channelError : count + " 个通道 · " + protocolLabel, style: channelError !== "" ? { color: "var(--d32-danger)" } : undefined },
          channelError !== ""
            ? channelError
            : count > 0
              ? String(count) + " 通道 · " + protocolLabel + (values === null || sizeInfo.compact ? "" : " · " + values.slice(0, 3).map((value) => waveNumber(value, 2)).join(", "))
              : "等待数据源检测通道 · " + protocolLabel,
        );
      } else if (node.type === "constant") {
        preview = null;
      } else if (node.type === "math") {
        preview = e("div", { className: "d32-flow-node-preview" }, FLOW_MATH_OPS[node.config?.op] ?? FLOW_MATH_OPS.add);
      } else if (node.type === "formula") {
        const expression = typeof node.config?.expression === "string" ? node.config.expression.trim() : "";
        preview = e("div", { className: "d32-flow-node-preview", title: expression }, "f = " + (expression === "" ? "a + b" : expression));
      } else if (node.type === "stats") {
        preview = e("div", { className: "d32-flow-node-preview" }, (FLOW_STATS_OPS[node.config?.op] ?? FLOW_STATS_OPS.avg) + " · 窗口 " + String(Math.round(Number(node.config?.window) || 32)));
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
        preview = null;
      } else if (node.type === "radar") {
        const axisCount = state !== null && state.ok === true && state.value !== null && typeof state.value === "object" && Array.isArray(state.value.axes)
          ? state.value.axes.length
          : 0;
        preview = e("div", { className: "d32-flow-node-preview" }, (axisCount > 0 ? String(axisCount) + " 轴" : "3–8 轴") + " · 120 样本归一化");
      } else if (node.type === "attitude") {
        preview = null;
      } else if (node.type === "activity") {
        preview = null;
      } else if (node.type === "table") {
        const tableSymbols = Array.isArray(props.symbols) ? props.symbols : [];
        preview = e("div", { className: "d32-flow-node-preview" }, String(tableSymbols.length) + " 个变量 · 实时统计");
      } else if (node.type === "curves") {
        preview = null;
      }
      let valueText = "—";
      if (state !== null && state.ok === true) valueText = flowFormatValue(state.value, state.type);
      else if (node.type === "constant") valueText = flowFormatValue(node.config?.value, "number");
      const valueTitle = typeof valueText === "string" ? valueText : String(valueText ?? "");
      let outputView = null;
      if (node.type === "display") {
        const displayFont = height === null
          ? 22
          : Math.max(14, Math.min(64, Math.round(Math.min(height * 0.42, width * 0.22))));
        outputView = e("div", {
          className: "d32-flow-node-value",
          style: { fontSize: displayFont + "px", display: "flex", alignItems: "center", justifyContent: "center", flex: "1 1 auto", minHeight: 0, textAlign: "center" },
        }, valueText);
      } else if (node.type === "log") {
        const lines = Array.isArray(props.logs) ? props.logs : [];
        const logLimit = height === null ? 5 : Math.max(5, Math.min(40, Math.round((height - 60) / 14)));
        outputView = e(
          "pre",
          {
            className: "d32-flow-node-log",
            style: {
              flex: "1 1 auto", margin: "4px 0 0", padding: "4px 6px", minHeight: "44px", maxHeight: height === null ? "96px" : "none", overflow: "auto",
              background: "var(--d32-bg)", border: "1px solid var(--d32-line)", borderRadius: "3px",
              fontFamily: "var(--d32-font-code)", fontSize: "10px", lineHeight: "1.45", color: "var(--d32-text-2)", whiteSpace: "pre-wrap",
            },
          },
          lines.length === 0 ? "等待数据…" : lines.slice(-logLimit).join("\n"),
        );
      } else if (node.type === "graph") {
        const history = Array.isArray(props.history) ? props.history : [];
        const windowRaw = Math.round(Number(node.config?.windowSamples));
        const windowSamples = Number.isFinite(windowRaw) ? Math.min(FLOW_GRAPH_WINDOW_MAX, Math.max(10, windowRaw)) : FLOW_GRAPH_WINDOW_DEFAULT;
        const visible = history.slice(-windowSamples);
        const historyTimes = Array.isArray(props.historyTimes) ? props.historyTimes : [];
        const sampleTimes = Array.isArray(props.samples)
          ? props.samples.slice(-visible.length).map((sample) => Number(sample.at ?? sample.t))
          : [];
        const visibleTimes = historyTimes.length === history.length
          ? historyTimes.slice(-visible.length)
          : sampleTimes;
        const chartType = flowChartKind(node.config?.chartType);
        const trigger = props.trigger ?? null;
        outputView = e(
          "div",
          { className: "d32-flow-node-chart" },
          e(FlowCurveChart, Object.assign({
            series: [{ id: node.id, label: flowNodeTitle(node), values: visible, times: visibleTimes }],
            kind: "flow-graph",
            title: flowNodeTitle(node),
            triggerTime: trigger !== null && trigger.triggeredAt > 0 ? trigger.triggeredAt : null,
            style: { flex: "1 1 auto", minHeight: "118px" },
          }, flowChartViewProps(node.config))),
          e("div", {
            className: "d32-flow-node-preview",
            style: { padding: "2px 0 0" },
            title: visible.length === 0 ? "等待采样" : "最新 " + valueText + " · 窗口 " + String(windowSamples) + " 点 · " + (FLOW_GRAPH_TYPES[chartType] ?? FLOW_GRAPH_TYPES.line),
          }, (() => {
            if (visible.length === 0) return "等待采样";
            const numbers = visible.map((item) => Number(item)).filter((item) => Number.isFinite(item));
            const range = numbers.length > 0
              ? flowFormatValue(Math.min(...numbers), "number") + "–" + flowFormatValue(Math.max(...numbers), "number")
              : "—";
            if (sizeInfo.compact) return valueText + " · " + String(visible.length) + " 点";
            return "最新 " + valueText + (sizeInfo.spacious ? " · 范围 " + range : "") + " · " + String(visible.length) + " 点 · " + (FLOW_GRAPH_TYPES[chartType] ?? FLOW_GRAPH_TYPES.line);
          })()),
        );
      } else if (node.type === "radar") {
        const axes = state !== null && state.ok === true && state.value !== null && typeof state.value === "object" && Array.isArray(state.value.axes)
          ? state.value.axes
          : [];
        if (state !== null && state.ok !== true) {
          outputView = e("div", { className: "d32-flow-node-value" }, state.error ?? "等待数据…");
        } else if (axes.length < 3) {
          outputView = e("div", { className: "d32-flow-node-value" }, "至少连接 3 个输入");
        } else {
          outputView = e(
            "div",
            { className: "d32-flow-node-chart" },
            e(FlowPlotArea, { style: { minHeight: "148px" } }, (plotWidth, plotHeight) => {
              const centerX = plotWidth / 2;
              const centerY = plotHeight / 2;
              const outer = Math.max(12, Math.min(plotWidth, plotHeight) * 0.42);
              const inner = outer * 0.2;
              const path = axes.map((item, index) => {
                const angle = -Math.PI / 2 + (index / axes.length) * Math.PI * 2;
                const radius = inner + (outer - inner) * item.ratio;
                return (index === 0 ? "M" : "L") + (centerX + radius * Math.cos(angle)).toFixed(1) + " " + (centerY + radius * Math.sin(angle)).toFixed(1);
              }).join(" ") + " Z";
              return e(
                "svg",
                { width: plotWidth, height: plotHeight, viewBox: "0 0 " + plotWidth + " " + plotHeight, style: { display: "block", width: "100%", height: "100%" }, "aria-label": "雷达图" },
                [0.25, 0.5, 0.75, 1].map((ratio) => e("circle", {
                  key: "radar-ring-" + String(ratio),
                  cx: centerX,
                  cy: centerY,
                  r: inner + (outer - inner) * ratio,
                  fill: "none",
                  stroke: "var(--d32-line)",
                  strokeWidth: 1,
                })),
                axes.map((item, index) => {
                  const angle = -Math.PI / 2 + (index / axes.length) * Math.PI * 2;
                  return e("line", {
                    key: "radar-axis-" + item.port,
                    x1: centerX,
                    y1: centerY,
                    x2: centerX + outer * Math.cos(angle),
                    y2: centerY + outer * Math.sin(angle),
                    stroke: "var(--d32-line)",
                    strokeWidth: 1,
                  });
                }),
                e("path", { d: path, fill: "rgba(79,140,255,0.22)", stroke: "var(--d32-accent)", strokeWidth: 1.8 }),
                axes.map((item, index) => {
                  const angle = -Math.PI / 2 + (index / axes.length) * Math.PI * 2;
                  return e("text", {
                    key: "radar-label-" + item.port,
                    x: centerX + (outer + 10) * Math.cos(angle),
                    y: centerY + (outer + 10) * Math.sin(angle) + 3,
                    textAnchor: "middle",
                    fill: "var(--d32-text-3)",
                    fontSize: 9,
                  }, item.label);
                }),
              );
            }),
            e("div", { className: "d32-flow-node-preview d32-flow-node-legend", style: { padding: "2px 0 0" } }, (() => {
              const limit = sizeInfo.compact ? 2 : (sizeInfo.spacious ? 8 : 4);
              const shown = axes.slice(0, limit).map((item) => item.label + "=" + item.text);
              if (axes.length > limit) shown.push("+" + String(axes.length - limit));
              return shown.join(" · ");
            })()),
          );
        }
      } else if (node.type === "attitude") {
        if (state !== null && state.ok !== true) {
          outputView = e("div", { className: "d32-flow-node-value" }, state.error ?? "等待数据…");
        } else {
          const pose = state !== null && state.ok === true && state.value !== null && typeof state.value === "object"
            ? state.value
            : { roll: 0, pitch: 0, yaw: 0 };
          outputView = e(
            "div",
            { className: "d32-flow-node-chart" },
            e(FlowPlotArea, { style: { minHeight: "160px" } }, (plotWidth, plotHeight) => {
              const scale = Math.max(10, Math.min(plotWidth, plotHeight) * 0.26);
              const centerX = plotWidth / 2;
              const centerY = plotHeight / 2;
              const posePoint = (x, y, z) => {
                const rx = (Number(pose.roll) || 0) * Math.PI / 180;
                const ry = (Number(pose.pitch) || 0) * Math.PI / 180;
                const rz = (Number(pose.yaw) || 0) * Math.PI / 180;
                const py = y * Math.cos(rx) - z * Math.sin(rx);
                const pz = y * Math.sin(rx) + z * Math.cos(rx);
                const p2z = -x * Math.sin(ry) + pz * Math.cos(ry);
                const p2x = x * Math.cos(ry) + pz * Math.sin(ry);
                const p3x = p2x * Math.cos(rz) - py * Math.sin(rz);
                const p3y = p2x * Math.sin(rz) + py * Math.cos(rz);
                return [centerX + (p3x + p2z * 0.32) * scale, centerY - (p3y - p2z * 0.27) * scale];
              };
              const segments = [];
              const cube = [[-1,-1,-1],[1,-1,-1],[1,1,-1],[-1,1,-1],[-1,-1,1],[1,-1,1],[1,1,1],[-1,1,1]];
              const cubeEdges = [[0,1],[1,2],[2,3],[3,0],[4,5],[5,6],[6,7],[7,4],[0,4],[1,5],[2,6],[3,7]];
              for (const pair of cubeEdges) {
                const p1 = posePoint(cube[pair[0]][0], cube[pair[0]][1], cube[pair[0]][2]);
                const p2 = posePoint(cube[pair[1]][0], cube[pair[1]][1], cube[pair[1]][2]);
                segments.push(e("line", { key: "pose-cube-" + pair[0] + "-" + pair[1], x1: p1[0], y1: p1[1], x2: p2[0], y2: p2[1], stroke: "var(--d32-text-3)", strokeWidth: 1 }));
              }
              for (const axis of [[1,0,0,"#f28b82","X"], [0,1,0,"#7ddc9b","Y"], [0,0,1,"#4f8cff","Z"]]) {
                const p = posePoint(axis[0] * 1.4, axis[1] * 1.4, axis[2] * 1.4);
                segments.push(e("line", { key: "pose-axis-" + axis[4], x1: centerX, y1: centerY, x2: p[0], y2: p[1], stroke: axis[3], strokeWidth: 2 }));
              }
              return e(
                "svg",
                { width: plotWidth, height: plotHeight, viewBox: "0 0 " + plotWidth + " " + plotHeight, style: { display: "block", width: "100%", height: "100%" }, "aria-label": "3D 姿态" },
                ...segments,
              );
            }),
            e("div", { className: "d32-flow-node-preview d32-flow-node-legend", style: { padding: "2px 0 0" } },
              (sizeInfo.compact ? "R " : "Roll ") + flowFormatValue(pose.roll, "number") + "° · "
                + (sizeInfo.compact ? "P " : "Pitch ") + flowFormatValue(pose.pitch, "number") + "° · "
                + (sizeInfo.compact ? "Y " : "Yaw ") + flowFormatValue(pose.yaw, "number") + "°"),
          );
        }
      } else if (node.type === "activity") {
        if (state !== null && state.ok !== true) {
          outputView = e("div", { className: "d32-flow-node-value" }, state.error ?? "等待数据…");
        } else {
          const values = state !== null && state.ok === true && state.value !== null && typeof state.value === "object" && Array.isArray(state.value.values)
            ? state.value.values
            : [];
          outputView = e(
            "div",
            { className: "d32-flow-node-chart" },
            e(FlowPlotArea, { style: { minHeight: "16px" } }, (plotWidth, plotHeight) => e(
              "div",
              { style: { display: "flex", gap: "1px", height: "100%", width: "100%" } },
              values.length === 0
                ? e("span", { className: "d32-flow-node-preview" }, "等待采样")
                : values.map((value, index) => e("span", {
                    key: "activity-cell-" + String(index),
                    title: String(value),
                    style: {
                      flex: "1 1 0",
                      minWidth: "1px",
                      height: "100%",
                      background: index > 0 && value !== values[index - 1] ? "var(--d32-accent)" : "var(--d32-border)",
                    },
                  })),
            )),
            e("div", { className: "d32-flow-node-preview d32-flow-node-legend", style: { padding: "2px 0 0" } },
              "跳变 " + String(state !== null && state.ok === true && state.value !== null && typeof state.value === "object" ? state.value.changes ?? 0 : 0) + " · " + (sizeInfo.compact ? "" : "当前 ") + (values.length > 0 ? flowFormatValue(values[values.length - 1], "number") : "—")),
          );
        }
      } else if (node.type === "table") {
        outputView = e(
          "div",
          { className: "d32-flow-node-chart", style: { flex: "1 1 auto", minHeight: "120px", maxHeight: height === null ? "280px" : "none", overflow: "auto" } },
          e(MonitorTableView, { symbols: Array.isArray(props.symbols) ? props.symbols : [], samples: Array.isArray(props.samples) ? props.samples : [] }),
        );
      } else if (node.type === "curves") {
        if (state !== null && state.ok !== true) {
          outputView = e("div", { className: "d32-flow-node-value" }, state.error ?? "等待数据…");
        } else {
          const series = state !== null && state.ok === true && state.value !== null && typeof state.value === "object" && Array.isArray(state.value.series)
            ? state.value.series
            : [];
          if (series.length > 0) {
            const sampleTimes = Array.isArray(props.samples)
              ? props.samples.map((sample) => Number(sample.at ?? sample.t))
              : [];
            const chartSeries = series.map((item, index) => {
              const values = Array.isArray(item.values) ? item.values : [];
              const times = Array.isArray(item.times) && item.times.length === values.length
                ? item.times
                : sampleTimes.slice(-values.length);
              return {
                id: item.port ?? String(index),
                label: item.label ?? ("CH" + String(index + 1)),
                values: values,
                times: times,
                color: FLOW_CHART_COLORS[index % FLOW_CHART_COLORS.length],
              };
            });
            outputView = e(
              "div",
              { className: "d32-flow-node-chart" },
              e(FlowCurveChart, Object.assign({
                series: chartSeries,
                kind: "flow-curves",
                title: flowNodeTitle(node),
                style: { flex: "1 1 auto", minHeight: "80px" },
              }, flowChartViewProps(node.config))),
              e("div", { className: "d32-flow-node-preview d32-flow-node-legend", style: { padding: "2px 0 0" }, title: series.map((item) => {
                const values = Array.isArray(item.values) ? item.values : [];
                const latest = values.length > 0 ? values[values.length - 1] : null;
                return item.label + "=" + (latest === null ? "—" : flowFormatValue(latest, "number"));
              }).join(" · ") }, (() => {
                const limit = sizeInfo.compact ? 3 : (sizeInfo.spacious ? 6 : 4);
                const shown = series.slice(0, limit).map((item, index) => {
                  const values = Array.isArray(item.values) ? item.values : [];
                  const latest = values.length > 0 ? values[values.length - 1] : null;
                  const color = MONITOR_CURVE_COLORS[index % MONITOR_CURVE_COLORS.length];
                  return e("span", { key: "curve-label-" + item.port, style: { color: color } },
                    item.label + "=" + (latest === null ? "—" : flowFormatValue(latest, "number")));
                });
                return shown.concat(series.length > limit
                  ? [e("span", { key: "curve-more", style: { color: "var(--d32-text-3)" } }, " +" + String(series.length - limit))]
                  : []);
              })()),
            );
          }
        }
      } else {
        const boolClass = state !== null && state.ok === true && state.type === "bool" ? " d32-flow-node-bool" : "";
        outputView = e("div", { className: "d32-flow-node-value" + boolClass, title: valueTitle }, valueText);
      }
      if (isConfig) outputView = null;
      const metaParts = [];
      if (!isConfig && node.type !== "log" && node.type !== "graph" && node.type !== "radar" && node.type !== "attitude" && node.type !== "activity" && node.type !== "table" && node.type !== "curves" && FLOW_CHANNEL_TYPES.indexOf(node.type) < 0) {
        if (node.type === "variable" && symbol !== undefined) {
          metaParts.push(symbol.typeName);
          if (sizeInfo.spacious) metaParts.push(symbol.addressHex);
        } else {
          if (state !== null && state.ok === true && typeof state.type === "string" && state.type !== "") metaParts.push(state.type);
          else if (node.type === "constant") metaParts.push("固定值");
        }
      }
      const metaView = metaParts.length > 0 ? e("div", { className: "d32-flow-node-meta", title: metaParts.join(" · ") }, metaParts.join(" · ")) : null;
      return e(
        "div",
        {
          className: "d32-flow-node",
          "data-flow-node": node.id,
          "data-selected": props.selected ? "1" : "0",
          "data-node-type": node.type,
          "data-size": sizeInfo.compact ? "compact" : (sizeInfo.spacious ? "wide" : "normal"),
          "data-status": statusInfo.key,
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
          e("span", {
            className: "d32-flow-node-state",
            "data-state": statusInfo.key,
            title: statusInfo.title,
            "aria-label": statusInfo.title,
          }, e("span", { className: "d32-flow-node-state-dot" }), sizeInfo.spacious ? e("span", { className: "d32-flow-node-state-label" }, statusInfo.label) : null),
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
          }, icon("close", { style: { fontSize: "12px", lineHeight: 1 } })),
        ),
        e("div", { className: "d32-flow-node-body" }, rows, preview, outputView, metaView),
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
          ? e("div", { className: "d32-flow-node-error", title: state.error }, state.error)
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
      const serialState = useSerialState(4000);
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
                title: !writeActive ? "先运行画布再写入" : "写入时短暂暂停目标并立即恢复",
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
      } else if (FLOW_CHANNEL_TYPES.indexOf(node.type) >= 0) {
        const channelCount = flowChannelCount(node);
        fields.push(e(
          "div",
          { key: "channel-info", className: "d32-flow-hint", title: "通道数由数据源解析结果决定" },
          channelCount > 0
            ? "已检测到 " + String(channelCount) + " 个通道，输出口 CH1–CH" + String(channelCount) + " 已生成"
            : "尚未检测到通道：在下方选择数据源并打开，收到数据后自动生成输出口",
        ));
        fields.push(e(
          "div",
          { key: "channel-config", style: { height: "420px", minHeight: "260px", border: "1px solid var(--d32-line)", borderRadius: "3px", overflow: "hidden" } },
          e(WaveConfig, {
            cfg: flowSourceWaveConfig(node),
            setCfg: (patch) => updateConfig(patch),
            serial: serialState.serial,
            onSerialChanged: serialState.reload,
            projectDir: String(props.monitor.projectDir ?? ""),
            fixedSource: node.type,
          }),
        ));
      } else if (node.type === "probe") {
        const speed = Number(config.adapterSpeed);
        const accessPort = Number(config.accessPort);
        const useProbeRsCli = config.backend === "probe-rs-cli";
        fields.push(e(
          "label",
          { key: "probe-backend", className: "d32-flow-field" },
          e("span", null, "内存后端"),
          e("select", {
            value: useProbeRsCli ? "probe-rs-cli" : "openocd-tcl",
            onChange: (event) => updateConfig({ backend: event.target.value === "probe-rs-cli" ? "probe-rs-cli" : "openocd-tcl" }),
          },
            e("option", { value: "openocd-tcl" }, "OpenOCD Tcl（默认）"),
            e("option", { value: "probe-rs-cli" }, "probe-rs CLI（无需 OpenOCD）"),
          ),
        ));
        if (!useProbeRsCli) {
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
        }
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
        if (!useProbeRsCli) fields.push(e(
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
        if (!useProbeRsCli) fields.push(e(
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
        fields.push(e("div", { key: "probe-note", className: "d32-flow-hint" }, useProbeRsCli
          ? "当前后端：probe-rs CLI。复用 probe-rs 预检选的芯片，每次采样会重新 attach 目标，间隔建议 ≥ 500 ms；不支持无侵入读取、快照、写变量与多核目标。"
          : "当前后端：OpenOCD Tcl；配置路径相对程序目录解析，留空自动查找工程 openocd.cfg 与探针。多核目标优先按目标核名称选择，其次按访问端口匹配 target 的 AP 编号。"));
        fields.push(e(
          "div",
          { key: "probe-test", className: "d32-flow-inspector-actions" },
          e("button", {
            type: "button",
            className: "d32-btn",
            style: MONITOR_BUTTON,
            disabled: probeBusy || active,
          title: active ? "先停止画布再测试探针连接" : "启动临时 OpenOCD 会话测试探针连接",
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
          title: active ? "先停止画布再列出目标核" : "启动临时 OpenOCD 会话列出可用目标核",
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
        fields.push(e(
          "label",
          { key: "elfProvider", className: "d32-flow-field" },
          e("span", null, "符号提供器"),
          e(
            "select",
            { value: config.provider === "json-symbols" ? "json-symbols" : "elf-dwarf", onChange: (event) => updateConfig({ provider: event.target.value === "json-symbols" ? "json-symbols" : "elf-dwarf" }) },
            e("option", { value: "elf-dwarf" }, "ELF / DWARF"),
            e("option", { value: "json-symbols" }, "JSON / map 符号表"),
          ),
        ));
        if (config.provider === "json-symbols") {
          fields.push(e("div", { key: "elf-provider-note", className: "d32-flow-hint" }, "读取工程 .dsh-stm32/monitor-symbols.json 或 monitor-symbols.map；也可在上面的 ELF 文件里填符号表文件绝对路径。"));
        }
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
        } else if (node.type === "formula") {
          fields.push(e(
            "label",
            { key: "formulaExpression", className: "d32-flow-field" },
            e("span", null, "表达式"),
            e("input", {
              type: "text",
              value: typeof config.expression === "string" ? config.expression : "a + b",
              placeholder: "a * 2 + sin(b)",
              onChange: (event) => updateConfig({ expression: event.target.value }),
            }),
          ));
          const checked = flowSafeFormula(config.expression, { a: 1, b: 2, c: 3 });
          fields.push(e(
            "div",
            { key: "formula-note", className: "d32-flow-hint", style: checked.ok === true ? undefined : { color: "var(--d32-err)" } },
            checked.ok === true
              ? "可用 a、b、c 三个输入，以及 + - * / % ^、sin、cos、tan、abs、sqrt、exp、log、log10、min、max、pow、PI、E。三个输入都需要连线；表达式未使用的输入也要接常量占位。"
              : "表达式无效：" + checked.error,
          ));
        } else if (node.type === "stats") {
          fields.push(e(
            "label",
            { key: "statsOp", className: "d32-flow-field" },
            e("span", null, "统计量"),
            e(
              "select",
              { value: config.op ?? "avg", onChange: (event) => updateConfig({ op: event.target.value }) },
              Object.keys(FLOW_STATS_OPS).map((key) => e("option", { key: key, value: key }, FLOW_STATS_OPS[key])),
            ),
          ));
          fields.push(e(
            "label",
            { key: "statsWindow", className: "d32-flow-field" },
            e("span", null, "窗口样本数 (1–600)"),
            e("input", {
              type: "number",
              min: "1",
              max: "600",
              step: "1",
              value: String(Math.round(Number(config.window) || 32)),
              onChange: (event) => {
                const value = Math.round(Number(event.target.value));
                updateConfig({ window: Number.isFinite(value) ? Math.min(600, Math.max(1, value)) : 32 });
              },
            }),
          ));
        } else if (node.type === "graph" || node.type === "curves") {
          const chartType = flowChartKind(config.chartType);
          fields.push(e(
            "label",
            { key: "graphType", className: "d32-flow-field" },
            e("span", null, "图形类型"),
            e(
              "select",
              { value: chartType, onChange: (event) => updateConfig({ chartType: flowChartKind(event.target.value) }) },
              Object.keys(FLOW_GRAPH_TYPES).map((key) => e("option", { key: key, value: key }, FLOW_GRAPH_TYPES[key])),
            ),
          ));
          if (chartType === "bar") {
            fields.push(e(
              "label",
              { key: "graphBarBuckets", className: "d32-flow-field" },
              e("span", null, "分桶数"),
              e(
                "select",
                { value: String(Math.round(Number(config.barBuckets) || 32)), onChange: (event) => updateConfig({ barBuckets: Number(event.target.value) }) },
                FLOW_CHART_BUCKET_OPTIONS.map((value) => e("option", { key: String(value), value: String(value) }, String(value))),
              ),
            ));
            fields.push(e(
              "label",
              { key: "graphBarAggregate", className: "d32-flow-field" },
              e("span", null, "聚合"),
              e(
                "select",
                { value: config.barAggregate === "max" ? "max" : config.barAggregate === "min" ? "min" : "mean", onChange: (event) => updateConfig({ barAggregate: event.target.value }) },
                Object.keys(FLOW_CHART_BAR_AGGREGATES).map((key) => e("option", { key: key, value: key }, FLOW_CHART_BAR_AGGREGATES[key])),
              ),
            ));
          } else if (chartType === "histogram") {
            fields.push(e(
              "label",
              { key: "graphHistogramBins", className: "d32-flow-field" },
              e("span", null, "分箱数"),
              e(
                "select",
                { value: String(Math.round(Number(config.bins) || 24)), onChange: (event) => updateConfig({ bins: Number(event.target.value) }) },
                FLOW_CHART_BUCKET_OPTIONS.map((value) => e("option", { key: String(value), value: String(value) }, String(value))),
              ),
            ));
          } else if (chartType === "spectrum") {
            fields.push(e(
              "label",
              { key: "graphFftSize", className: "d32-flow-field" },
              e("span", null, "FFT 点数"),
              e(
                "select",
                { value: String(Math.round(Number(config.fftSize) || 1024)), onChange: (event) => updateConfig({ fftSize: Number(event.target.value) }) },
                FLOW_CHART_FFT_SIZE_OPTIONS.map((value) => e("option", { key: String(value), value: String(value) }, String(value))),
              ),
            ));
            fields.push(e(
              "label",
              { key: "graphFftWindow", className: "d32-flow-field" },
              e("span", null, "窗函数"),
              e(
                "select",
                { value: ["hann", "hamming", "blackman", "rect"].indexOf(config.fftWindow) >= 0 ? config.fftWindow : "hann", onChange: (event) => updateConfig({ fftWindow: event.target.value }) },
                Object.keys(FLOW_CHART_FFT_WINDOWS).map((key) => e("option", { key: key, value: key }, FLOW_CHART_FFT_WINDOWS[key])),
              ),
            ));
            fields.push(e(
              "label",
              { key: "graphSpectrumDb", className: "d32-flow-field" },
              e("span", null, "幅度单位"),
              e(
                "select",
                { value: config.spectrumDb === true ? "db" : "linear", onChange: (event) => updateConfig({ spectrumDb: event.target.value === "db" }) },
                [e("option", { key: "linear", value: "linear" }, "线性"), e("option", { key: "db", value: "db" }, "dB")],
              ),
            ));
          }
          if (node.type === "graph") {
            fields.push(e(
              "label",
              { key: "graphWindow", className: "d32-flow-field" },
              e("span", null, "窗口样本数 (10–" + FLOW_GRAPH_WINDOW_MAX + ")"),
              e("input", {
                type: "number",
                min: "10",
                max: String(FLOW_GRAPH_WINDOW_MAX),
                step: "100",
                value: String(Math.round(Number(config.windowSamples) || FLOW_GRAPH_WINDOW_DEFAULT)),
                onChange: (event) => {
                  const value = Math.round(Number(event.target.value));
                  updateConfig({ windowSamples: Number.isFinite(value) ? Math.min(FLOW_GRAPH_WINDOW_MAX, Math.max(10, value)) : FLOW_GRAPH_WINDOW_DEFAULT });
                },
              }),
            ));
          }
          fields.push(e(
            "label",
            { key: "graphYMin", className: "d32-flow-field" },
            e("span", null, "Y 轴下限（留空自动）"),
            e("input", {
              type: "number",
              step: "any",
              value: config.yMin === null || config.yMin === undefined ? "" : String(config.yMin),
              onChange: (event) => {
                const raw = event.target.value;
                const value = Number(raw);
                updateConfig({ yMin: raw === "" || !Number.isFinite(value) ? null : value });
              },
            }),
          ));
          fields.push(e(
            "label",
            { key: "graphYMax", className: "d32-flow-field" },
            e("span", null, "Y 轴上限（留空自动）"),
            e("input", {
              type: "number",
              step: "any",
              value: config.yMax === null || config.yMax === undefined ? "" : String(config.yMax),
              onChange: (event) => {
                const raw = event.target.value;
                const value = Number(raw);
                updateConfig({ yMax: raw === "" || !Number.isFinite(value) ? null : value });
              },
            }),
          ));
          if (chartType === "line" || chartType === "spectrum") {
            fields.push(e(
              "label",
              { key: "graphFill", className: "d32-flow-field", style: { flexDirection: "row", alignItems: "center", gap: "8px" } },
              e("input", { type: "checkbox", checked: config.fill === true, onChange: (event) => updateConfig({ fill: event.target.checked }) }),
              e("span", null, "图形填充"),
            ));
          }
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
      const channelRuntime = props.channelRuntime ?? null;
      const status = monitor.status ?? null;
      const image = monitor.image ?? null;
      const symbols = image !== null && Array.isArray(image.symbols) ? image.symbols : [];
      const [filter, setFilter] = useState("");
      const [notice, setNotice] = useState("");
      const [busy, setBusy] = useState(false);
      const [importNotice, setImportNotice] = useState("");
      const importFileRef = React.useRef(null);
      const state = status !== null && typeof status.state === "string" ? status.state : "idle";
      const monitorActive = state !== "idle";
      const channelActive = channelRuntime !== null && channelRuntime.running === true;
      const channelPaused = channelActive && channelRuntime.paused === true;
      const active = monitorActive || channelActive;
      const running = state === "running" || (channelActive && !channelPaused);
      const paused = state === "paused" || (channelActive && channelPaused);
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
        const variables = flowBuildVariables(flow.flow);
        const hasSources = flow.flow.nodes.some((node) => FLOW_CHANNEL_TYPES.indexOf(node.type) >= 0);
        if (variables.length > 0) {
          await monitor.startWith(variables, flowMonitorConfig(flow.flow));
        }
        if (channelRuntime !== null && hasSources) {
          channelRuntime.start();
          if (variables.length === 0) setNotice("通道数据源已启动，采样来自数据源节点。");
        }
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
      const importVariableList = (event) => {
        const file = event.target.files !== null && event.target.files !== undefined ? event.target.files[0] : undefined;
        event.target.value = "";
        if (file === undefined) return;
        const reader = new FileReader();
        reader.onload = () => {
          const text = String(reader.result ?? "");
          let entries = [];
          try {
            const trimmed = text.trim();
            if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
              const parsed = JSON.parse(trimmed);
              const source = Array.isArray(parsed) ? parsed : (Array.isArray(parsed?.variables) ? parsed.variables : (Array.isArray(parsed?.symbols) ? parsed.symbols : []));
              entries = source.map((item) => typeof item === "string" ? item : String(item?.name ?? item?.id ?? item?.variable ?? ""));
            } else {
              entries = text.split(/\r?\n/u).flatMap((line) => line.split(/[,;\t]/u));
            }
          } catch {
            setImportNotice("导入失败：不是有效的 JSON/CSV 变量清单");
            return;
          }
          const names = entries.map((item) => String(item).trim().replace(/^"|"$/gu, "")).filter((item) => item !== "" && !["name", "变量", "variable"].includes(item.toLowerCase()));
          const matched = [];
          for (const name of names) {
            const symbol = symbols.find((item) => item.name === name || item.id === name || (item.name + "." + (item.bitSize ?? "")).trim() === name);
            if (symbol !== undefined && symbol.selectable === true && matched.indexOf(symbol.id) < 0) matched.push(symbol.id);
          }
          if (matched.length === 0) {
            setImportNotice("导入完成，但没有匹配到当前 ELF 的可采样变量");
            return;
          }
          const groupNode = flowGroupNode(flow.flow);
          const groupId = groupNode !== undefined ? groupNode.id : flow.addNode("group");
          flow.updateConfig(groupId, { variables: matched });
          setImportNotice("已导入 " + String(matched.length) + " 个变量到变量组" + (names.length > matched.length ? "（" + String(names.length - matched.length) + " 项未匹配）" : ""));
        };
        reader.readAsText(file, "utf-8");
      };
      return e(
        "div",
        { className: "d32-flow-side" },
        e(MonitorConflictBanner, { flow: flow }),
        e(
          "div",
          { className: "d32-monitor-side-row" },
          e("span", { className: "d32-monitor-side-label" }, "视图"),
          e("select", {
            className: "d32-wave-select",
            title: "画布视图",
            value: typeof props.viewMode === "string" ? props.viewMode : "flow",
            onChange: (event) => {
              if (typeof props.setViewMode === "function") props.setViewMode(event.target.value);
            },
        }, [["flow", "流程"], ["dashboard", "仪表盘"]].map((item) => (
            e("option", { key: item[0], value: item[0] }, item[1])
          ))),
        ),
        e(
          "div",
          { className: "d32-monitor-side-row" },
          e("span", { className: "d32-monitor-status" },
            e("span", { className: "d32-monitor-dot", "data-on": running ? "1" : "0", "data-paused": paused ? "1" : "0" }),
            running ? (reconnecting ? "重连中" : armed ? "等待触发" : (channelActive && !monitorActive ? "运行中（通道）" : "运行中")) : paused ? "已暂停" : timedOut ? "触发超时" : "未开始",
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
                disabled: monitor.readOnly === true && monitorActive,
                title: monitor.readOnly === true ? "另一个会话正在控制探针，当前为只读查看" : "",
                onClick: () => {
                  if (state === "running" || state === "paused") {
                    void (state === "running" ? monitor.pause() : monitor.resume());
                  } else if (channelRuntime !== null) {
                    if (channelRuntime.paused === true) channelRuntime.resume();
                    else channelRuntime.pause();
                  }
                },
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
            onClick: () => {
              if (monitorActive) void monitor.stop();
              if (channelRuntime !== null && channelRuntime.running === true) channelRuntime.stop();
            },
          }, "停止"),
          e("button", {
            type: "button",
            className: "d32-btn",
            style: MONITOR_BUTTON,
            disabled: (monitor.samples.length === 0 && !channelActive) || monitor.readOnly === true,
            onClick: () => {
              if (monitorActive) void monitor.clear();
              if (channelRuntime !== null) channelRuntime.clear();
            },
          }, "清空采样"),
        ),
        monitor.error === "" && notice === ""
          ? null
          : e("div", { className: monitor.error !== "" ? "d32-monitor-error" : "d32-monitor-notice" }, monitor.error !== "" ? monitor.error : notice),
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
                ? e("div", { className: "d32-monitor-note" }, "暂无记录。运行画布后点「开始记录」。")
                : e(
                    "div",
                    { className: "d32-monitor-list", style: { maxHeight: "120px" }, role: "list", "aria-label": "画布历史记录" },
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
                      }, icon("play", { style: { fontSize: "12px", lineHeight: 1 } })),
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
                draggable: true,
                onDragStart: (event) => {
                  try {
                    event.dataTransfer.setData("application/x-dsh-flow-type", type);
                    event.dataTransfer.setData("text/plain", type);
                    event.dataTransfer.effectAllowed = "copy";
                  } catch { /* 忽略 */ }
                },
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
                draggable: true,
                onDragStart: (event) => {
                  try {
                    event.dataTransfer.setData("application/x-dsh-flow-type", type);
                    event.dataTransfer.setData("text/plain", type);
                    event.dataTransfer.effectAllowed = "copy";
                  } catch { /* 忽略 */ }
                },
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
        e("div", { className: "d32-flow-section-title", style: { display: "flex", alignItems: "center", gap: "6px" } },
          "变量",
          e("button", { type: "button", className: "d32-btn", style: Object.assign({}, MONITOR_BUTTON, { padding: "1px 5px", fontSize: "10px" }), title: "导入 exe-config / JSON / CSV 变量名清单并写入变量组", onClick: () => { if (importFileRef.current !== null) importFileRef.current.click(); } }, "导入清单"),
          e("input", { type: "file", accept: ".json,.csv,.txt,.exe-config,application/json,text/csv", style: { display: "none" }, ref: importFileRef, onChange: importVariableList }),
        ),
        importNotice === "" ? null : e("div", { className: "d32-flow-hint" }, importNotice),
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
                      }, icon("add", { style: { fontSize: "15px", lineHeight: 1 } })),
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
