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

    function monitorDashboardLayoutKey(projectDir) {
      return "dsh-stm32:monitor-dashboard-layout:" + String(projectDir || "");
    }

    const MONITOR_DASHBOARD_DEFAULT_GRID = { cols: 12, rows: 8 };
    const MONITOR_DASHBOARD_CELL_WIDTH = 64;
    const MONITOR_DASHBOARD_CELL_HEIGHT = 56;

    function monitorDashboardGridKey(projectDir) {
      return "dsh-stm32:monitor-dashboard-grid:" + String(projectDir || "");
    }

    function clampMonitorDashboardGridSize(cols, rows) {
      return {
        cols: Math.min(32, Math.max(4, Math.round(Number(cols) || MONITOR_DASHBOARD_DEFAULT_GRID.cols))),
        rows: Math.min(32, Math.max(4, Math.round(Number(rows) || MONITOR_DASHBOARD_DEFAULT_GRID.rows))),
      };
    }

    function readMonitorDashboardGrid(projectDir) {
      try {
        const raw = window.localStorage.getItem(monitorDashboardGridKey(projectDir));
        const parsed = raw === null ? {} : JSON.parse(raw);
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return Object.assign({}, MONITOR_DASHBOARD_DEFAULT_GRID);
        return clampMonitorDashboardGridSize(parsed.cols, parsed.rows);
      } catch {
        return Object.assign({}, MONITOR_DASHBOARD_DEFAULT_GRID);
      }
    }

    function writeMonitorDashboardGrid(projectDir, grid) {
      try {
        window.localStorage.setItem(monitorDashboardGridKey(projectDir), JSON.stringify(clampMonitorDashboardGridSize(grid?.cols, grid?.rows)));
      } catch {
        /* 只保留本次会话布局 */
      }
    }

    function clampMonitorDashboardPlacement(rect, cols, rows) {
      const grid = clampMonitorDashboardGridSize(cols, rows);
      const colSpan = Math.min(grid.cols, Math.max(1, Math.round(Number(rect?.colSpan) || 1)));
      const rowSpan = Math.min(grid.rows, Math.max(1, Math.round(Number(rect?.rowSpan) || 1)));
      return {
        col: Math.min(grid.cols - colSpan, Math.max(0, Math.round(Number(rect?.col) || 0))),
        row: Math.min(grid.rows - rowSpan, Math.max(0, Math.round(Number(rect?.row) || 0))),
        colSpan,
        rowSpan,
      };
    }

    function readMonitorDashboardLayout(projectDir) {
      try {
        const raw = window.localStorage.getItem(monitorDashboardLayoutKey(projectDir));
        const parsed = raw === null ? {} : JSON.parse(raw);
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
        const grid = readMonitorDashboardGrid(projectDir);
        const result = {};
        for (const id of Object.keys(parsed)) {
          const item = parsed[id];
          if (item === null || typeof item !== "object") continue;
          const col = Number(item.col);
          const row = Number(item.row);
          const colSpan = Number(item.colSpan);
          const rowSpan = Number(item.rowSpan);
          if (Number.isFinite(col) && Number.isFinite(row) && Number.isFinite(colSpan) && Number.isFinite(rowSpan)) {
            result[id] = clampMonitorDashboardPlacement({ col, row, colSpan, rowSpan }, grid.cols, grid.rows);
            continue;
          }
          const x = Number(item.x);
          const y = Number(item.y);
          const w = Number(item.w);
          const h = Number(item.h);
          if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) continue;
          result[id] = clampMonitorDashboardPlacement({
            col: Math.floor(x / 72),
            row: Math.floor(y / 56),
            colSpan: Math.max(1, Math.round(w / MONITOR_DASHBOARD_CELL_WIDTH)),
            rowSpan: Math.max(1, Math.round(h / MONITOR_DASHBOARD_CELL_HEIGHT)),
          }, grid.cols, grid.rows);
        }
        return result;
      } catch {
        return {};
      }
    }

    function writeMonitorDashboardLayout(projectDir, layout) {
      try {
        window.localStorage.setItem(monitorDashboardLayoutKey(projectDir), JSON.stringify(layout));
      } catch {
        /* 只保留本次会话布局 */
      }
    }

    function monitorDashboardDocumentKey(projectDir) {
      return "dsh-stm32:monitor-dashboard-v2:" + String(projectDir || "");
    }

    function normalizeMonitorDashboardWidgets(rawWidgets) {
      if (!Array.isArray(rawWidgets)) return [];
      const widgets = [];
      const ids = new Set();
      for (const item of rawWidgets) {
        if (item === null || typeof item !== "object") continue;
        const nodeId = typeof item.nodeId === "string" ? item.nodeId.trim() : "";
        if (nodeId === "") continue;
        let id = typeof item.id === "string" && item.id.trim() !== "" ? item.id.trim() : "";
        if (id === "" || ids.has(id)) id = "w-" + String(widgets.length + 1) + "-" + String(Date.now());
        ids.add(id);
        const layout = item.layout !== null && typeof item.layout === "object" ? item.layout : null;
        widgets.push({
          id,
          nodeId,
          port: typeof item.port === "string" ? item.port : "",
          layout: layout === null ? null : {
            col: Math.max(0, Math.round(Number(layout.col) || 0)),
            row: Math.max(0, Math.round(Number(layout.row) || 0)),
            colSpan: Math.max(1, Math.round(Number(layout.colSpan) || 1)),
            rowSpan: Math.max(1, Math.round(Number(layout.rowSpan) || 1)),
          },
          config: item.config !== null && typeof item.config === "object" && !Array.isArray(item.config)
            ? Object.assign({}, item.config)
            : {},
          locked: item.locked === true,
        });
      }
      return widgets;
    }

    function readMonitorDashboardDocument(projectDir) {
      try {
        const raw = window.localStorage.getItem(monitorDashboardDocumentKey(projectDir));
        if (raw === null) return null;
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
        return {
          version: 2,
          grid: clampMonitorDashboardGridSize(parsed.grid?.cols, parsed.grid?.rows),
          widgets: normalizeMonitorDashboardWidgets(parsed.widgets),
        };
      } catch {
        return null;
      }
    }

    function writeMonitorDashboardDocument(projectDir, document) {
      try {
        window.localStorage.setItem(monitorDashboardDocumentKey(projectDir), JSON.stringify({
          version: 2,
          grid: clampMonitorDashboardGridSize(document?.grid?.cols, document?.grid?.rows),
          widgets: normalizeMonitorDashboardWidgets(document?.widgets),
        }));
      } catch {
        /* 只保留本次会话布局 */
      }
    }

    function migrateLegacyMonitorDashboard(projectDir, flow) {
      const order = readMonitorDashboardOrder(projectDir);
      const layout = readMonitorDashboardLayout(projectDir);
      const config = readMonitorDashConfig(projectDir);
      const grid = readMonitorDashboardGrid(projectDir);
      const ids = [];
      for (const id of order.concat(Object.keys(layout), Object.keys(config))) {
        if (typeof id === "string" && id !== "" && ids.indexOf(id) < 0) ids.push(id);
      }
      const nodes = Array.isArray(flow?.nodes) ? flow.nodes : [];
      const widgets = [];
      for (const symbolId of ids) {
        const node = nodes.find((item) => item.type === "variable" && String(item.config?.symbolId ?? "") === symbolId);
        if (node === undefined) continue;
        const saved = layout[symbolId];
        widgets.push({
          id: symbolId,
          nodeId: node.id,
          port: "value",
          layout: saved !== null && saved !== undefined ? saved : { col: 0, row: 0, colSpan: 4, rowSpan: 4 },
          config: config[symbolId] ?? {},
          locked: false,
        });
      }
      if (widgets.length === 0) return null;
      return {
        version: 2,
        grid,
        widgets: widgets.map((widget) => Object.assign({}, widget, { layout: clampMonitorDashboardPlacement(widget.layout, grid.cols, grid.rows) })),
      };
    }

    function monitorSampleNumber(value) {
      if (value === null || value === undefined) return null;
      if (typeof value.value === "number" && Number.isFinite(value.value)) return value.value;
      const parsed = Number(String(value.text ?? "").trim());
      return Number.isFinite(parsed) ? parsed : null;
    }

    function monitorSampleStats(values) {
      const numbers = Array.isArray(values) ? values.filter((value) => typeof value === "number" && Number.isFinite(value)) : [];
      if (numbers.length === 0) return { min: null, max: null, mean: null, rms: null };
      let min = Infinity;
      let max = -Infinity;
      let sum = 0;
      let square = 0;
      for (const value of numbers) {
        if (value < min) min = value;
        if (value > max) max = value;
        sum += value;
        square += value * value;
      }
      const round = (value) => Math.round(value * 1e6) / 1e6;
      return { min: round(min), max: round(max), mean: round(sum / numbers.length), rms: round(Math.sqrt(square / numbers.length)) };
    }

    function monitorStatText(value) {
      return value === null || value === undefined || !Number.isFinite(value) ? "—" : String(Math.round(value * 1000) / 1000);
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
      const headerLabels = ["变量", "当前值", "变化", "最小", "最大", "平均", "RMS", "地址", "类型", "原始字节"];
      const columns = ["name", "value", "delta", "min", "max", "mean", "rms", "addr", "type", "raw"].map((key, index) => [key, headerLabels[index]]);
      return e(
        "div",
        { className: "d32-monitor-table-wrap", style: { flex: "1 1 auto", overflow: "auto", padding: "16px" } },
        e(
          "table",
          { className: "d32-monitor-table", style: { width: "100%", borderCollapse: "collapse", fontSize: "12px" } },
          e("thead", null, e("tr", null,
            columns.map(([key, text]) => e("th", {
              key: key,
              className: "d32-monitor-col-" + key,
              style: head,
              title: ["最小", "最大", "平均", "RMS"].includes(text) ? "基于当前缓冲区内的样本" : undefined,
            }, text)),
          )),
          e("tbody", null, symbols.map((symbol) => {
            const current = latest?.values?.[symbol.id];
            const prior = previous?.values?.[symbol.id];
            const currentNumber = monitorSampleNumber(current);
            const priorNumber = monitorSampleNumber(prior);
            const delta = currentNumber !== null && priorNumber !== null ? currentNumber - priorNumber : null;
            const changeText = delta === null ? "—" : (delta > 0 ? "+" : "") + String(delta);
            const stats = monitorSampleStats(samples.map((sample) => monitorSampleNumber(sample.values?.[symbol.id])));
            return e(
              "tr",
              { key: symbol.id, className: "d32-monitor-table-row" },
              e("td", { className: "d32-monitor-col-name", style: cell, title: symbol.name }, symbol.name),
              e("td", { className: "d32-monitor-col-value", style: { ...cell, fontWeight: "600" }, title: current?.raw ?? "" }, current?.ok === true ? current.text : (current?.error ?? "—")),
              e("td", { className: "d32-monitor-col-delta", style: { ...cell, color: delta === 0 || delta === null ? "var(--d32-text-3)" : (delta > 0 ? "var(--d32-ok, #7ddc9b)" : "var(--d32-warn, #e6c07b)") } }, changeText),
              e("td", { className: "d32-monitor-col-min", style: { ...cell, color: "var(--d32-text-3)" } }, monitorStatText(stats.min)),
              e("td", { className: "d32-monitor-col-max", style: { ...cell, color: "var(--d32-text-3)" } }, monitorStatText(stats.max)),
              e("td", { className: "d32-monitor-col-mean", style: { ...cell, color: "var(--d32-text-3)" } }, monitorStatText(stats.mean)),
              e("td", { className: "d32-monitor-col-rms", style: { ...cell, color: "var(--d32-text-3)" } }, monitorStatText(stats.rms)),
              e("td", { className: "d32-monitor-col-addr", style: { ...cell, color: "var(--d32-text-3)" }, title: symbol.addressHex }, symbol.addressHex),
              e("td", { className: "d32-monitor-col-type", style: cell }, symbol.typeName),
              e("td", { className: "d32-monitor-col-raw", style: { ...cell, color: "var(--d32-text-3)", fontFamily: "monospace" } }, current?.raw ?? "—"),
            );
          })),
        ),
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

    const MONITOR_CURVE_COLORS = ["#4f8cff", "#f5c542", "#7ddc9b", "#f28b82", "#c58af9", "#5fd7d1", "#ffb86c", "#8be9fd"];
    const MONITOR_DASH_WIDGETS = {
      value: "数值", gauge: "仪表盘", switch: "开关", progress: "进度条",
      slider: "滑块", input: "输入框", button: "按钮", dropdown: "下拉", template: "模板",
    };

    function monitorDashConfigKey(projectDir) {
      return "dsh-stm32:monitor-dash-config:" + String(projectDir ?? "");
    }

    function readMonitorDashConfig(projectDir) {
      try {
        const raw = window.localStorage.getItem(monitorDashConfigKey(projectDir));
        const parsed = raw === null ? {} : JSON.parse(raw);
        return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
      } catch {
        return {};
      }
    }

    function monitorArcPath(cx, cy, radius, startDegree, endDegree) {
      const point = (degree) => {
        const rad = (degree * Math.PI) / 180;
        return [cx + radius * Math.cos(rad), cy - radius * Math.sin(rad)];
      };
      const start = point(startDegree);
      const end = point(endDegree);
      const large = Math.abs(endDegree - startDegree) > 180 ? 1 : 0;
      return "M" + start[0].toFixed(1) + " " + start[1].toFixed(1) + " A" + radius + " " + radius + " 0 " + large + " 1 " + end[0].toFixed(1) + " " + end[1].toFixed(1);
    }

    const MONITOR_DASH_EMBED_TYPES = {
      display: true, log: true, graph: true, radar: true, attitude: true, activity: true, table: true, curves: true,
    };

    const MONITOR_DASH_DEFAULT_SPANS = {
      table: { colSpan: 8, rowSpan: 5 },
      graph: { colSpan: 6, rowSpan: 5 },
      curves: { colSpan: 6, rowSpan: 5 },
      radar: { colSpan: 5, rowSpan: 5 },
      attitude: { colSpan: 5, rowSpan: 5 },
      activity: { colSpan: 5, rowSpan: 3 },
      log: { colSpan: 5, rowSpan: 4 },
      display: { colSpan: 4, rowSpan: 3 },
    };

    function monitorFlowNodeTitle(node) {
      const label = typeof node?.label === "string" ? node.label.trim() : "";
      if (label !== "") return label;
      return FLOW_CATALOG[node?.type]?.label ?? "节点";
    }

    function monitorDashboardPortConfig(node) {
      if (node === null || node === undefined || FLOW_CATALOG[node.type]?.config === true) return null;
      if (MONITOR_DASH_EMBED_TYPES[node.type] === true) return { nodeId: node.id, port: "" };
      const ports = flowNodeOutputs(node);
      if (ports.length === 0) return null;
      return { nodeId: node.id, port: ports[0].id };
    }

    function MonitorEmbeddedNodeView(props) {
      const node = props.node;
      const state = props.state;
      const result = props.result;
      const type = node?.type;
      const muted = { color: "var(--d32-text-3)", fontSize: "11px" };
      if (node === null || node === undefined) return e("div", { style: muted }, "节点不存在");
      if (type === "table") {
        return e(MonitorTableView, { symbols: props.symbols ?? [], samples: props.samples ?? [] });
      }
      if (state === null || state === undefined) return e("div", { style: muted }, "等待采样…");
      if (state.ok !== true) return e("div", { className: "d32-flow-hint", style: { padding: "4px", color: "var(--d32-warn, #e6c07b)" } }, state.error ?? "节点未产生输出");
      if (type === "display") {
        return e("div", { className: "d32-dash-embedded-display", style: { display: "flex", flexDirection: "column", gap: "4px", height: "100%", minHeight: 0 } },
          e(FlowPlotArea, { style: { minHeight: "48px" } }, (plotWidth, plotHeight) => {
            const size = Math.max(16, Math.min(96, Math.round(Math.min(plotHeight * 0.62, plotWidth / 5))));
            return e("div", { style: { width: "100%", height: "100%", display: "flex", alignItems: "center", justifyContent: "center", fontSize: size + "px", fontWeight: "700", color: "var(--d32-text)", whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" } }, flowFormatValue(state.value, state.type));
          }),
          e("div", { style: muted }, state.type ?? "number"),
        );
      }
      if (type === "log") {
        const lines = result?.logs?.[node.id] ?? [];
        return e("div", { className: "d32-dash-embedded-log-wrap", style: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0 } },
          e(FlowPlotArea, { style: { minHeight: "60px" } }, (plotWidth, plotHeight) => {
            const maxLines = Math.max(3, Math.min(200, Math.floor(plotHeight / 15)));
            const shown = lines.slice(-maxLines);
            return e("pre", { className: "d32-dash-embedded-log", style: { margin: "0", width: "100%", height: "100%", overflow: "auto", fontFamily: "monospace", fontSize: "10px", lineHeight: 1.5, whiteSpace: "pre-wrap", color: "var(--d32-text-2)" } },
              shown.length === 0 ? "等待日志…" : shown.join("\n"));
          }),
        );
      }
      if (type === "graph") {
        const values = result?.histories?.[node.id] ?? result?.nodeHistories?.[node.id] ?? [];
        return e("div", { className: "d32-dash-embedded-graph", style: { display: "flex", flexDirection: "column", gap: "4px", height: "100%", minHeight: 0 } },
          e(FlowPlotArea, { style: { minHeight: "48px" } }, (plotWidth, plotHeight) => e("svg", { width: plotWidth, height: plotHeight, viewBox: "0 0 " + plotWidth + " " + plotHeight, style: { display: "block", width: "100%", height: "100%" } },
            e("path", { d: flowPolylinePath(values, plotWidth, plotHeight), fill: "none", stroke: "var(--d32-accent)", strokeWidth: 1.5, vectorEffect: "non-scaling-stroke" }),
          )),
          e("div", { style: Object.assign({}, muted, { display: "flex", justifyContent: "space-between" }) },
            e("span", null, values.length > 0 ? flowFormatValue(values[values.length - 1], "number") : "—"),
            e("span", null, values.length + " 样本"),
          ),
        );
      }
      if (type === "curves") {
        const series = state.value?.series ?? [];
        const colors = ["#3b82f6", "#f59e0b", "#22c55e", "#ec4899", "#a855f7", "#14b8a6", "#ef4444", "#eab308"];
        const finite = [];
        for (const item of series) for (const value of item.values ?? []) if (Number.isFinite(Number(value))) finite.push(Number(value));
        const min = finite.length > 0 ? Math.min(...finite) : 0;
        const max = finite.length > 0 ? Math.max(...finite) : 1;
        const span = max === min ? 1 : max - min;
        return e("div", { className: "d32-dash-embedded-curves", style: { display: "flex", flexDirection: "column", gap: "4px", height: "100%", minHeight: 0 } },
          e(FlowPlotArea, { style: { minHeight: "48px" } }, (plotWidth, plotHeight) => e("svg", { width: plotWidth, height: plotHeight, viewBox: "0 0 " + plotWidth + " " + plotHeight, style: { display: "block", width: "100%", height: "100%" } },
            series.map((item, index) => {
              const values = (item.values ?? []).map(Number);
              const path = values.map((value, position) => {
                const x = values.length > 1 ? (position / (values.length - 1)) * plotWidth : plotWidth / 2;
                const y = plotHeight - 2 - ((value - min) / span) * Math.max(1, plotHeight - 4);
                return (position === 0 ? "M" : "L") + x.toFixed(1) + " " + y.toFixed(1);
              }).join(" ");
              return e("path", { key: item.port ?? index, d: path, fill: "none", stroke: colors[index % colors.length], strokeWidth: 1.2, vectorEffect: "non-scaling-stroke" });
            }),
          )),
          e("div", { style: { display: "flex", flexWrap: "wrap", gap: "8px", fontSize: "10px", color: "var(--d32-text-3)" } },
            series.slice(0, 6).map((item, index) => e("span", { key: item.port ?? index, style: { color: colors[index % colors.length] } },
              item.label + "=" + (item.values?.length ? item.values[item.values.length - 1] : "—"))),
            series.length > 6 ? e("span", { key: "more" }, "+" + String(series.length - 6)) : null,
          ),
        );
      }
      if (type === "radar") {
        const axes = state.value?.axes ?? [];
        return e("div", { className: "d32-dash-embedded-radar", style: { display: "flex", flexDirection: "column", alignItems: "center", gap: "4px", height: "100%", minHeight: 0 } },
          e(FlowPlotArea, { style: { minHeight: "110px" } }, (plotWidth, plotHeight) => {
            const cx = plotWidth / 2;
            const cy = plotHeight / 2;
            const radius = Math.max(10, Math.min(plotWidth, plotHeight) * 0.36);
            const point = (index, ratio) => {
              const angle = -Math.PI / 2 + (index * Math.PI * 2) / Math.max(1, axes.length);
              return [cx + Math.cos(angle) * radius * ratio, cy + Math.sin(angle) * radius * ratio];
            };
            const polygon = axes.map((axis, index) => point(index, Math.max(0.02, Number(axis.ratio) || 0)).map((value) => value.toFixed(1)).join(",")).join(" ");
            return e("svg", { width: plotWidth, height: plotHeight, viewBox: "0 0 " + plotWidth + " " + plotHeight, style: { display: "block", width: "100%", height: "100%" } },
              [0.25, 0.5, 0.75, 1].map((ratio) => e("polygon", { key: "ring" + ratio, points: axes.map((_, index) => point(index, ratio).map((value) => value.toFixed(1)).join(",")).join(" "), fill: "none", stroke: "var(--d32-border)", strokeWidth: 0.8 })),
              axes.map((_, index) => {
                const end = point(index, 1);
                return e("line", { key: "axis" + index, x1: cx, y1: cy, x2: end[0], y2: end[1], stroke: "var(--d32-border)", strokeWidth: 0.8 });
              }),
              e("polygon", { points: polygon, fill: "rgba(59,130,246,0.25)", stroke: "var(--d32-accent)", strokeWidth: 1.5 }),
              axes.map((axis, index) => {
                const end = point(index, 1.16);
                return e("text", { key: "label" + index, x: end[0], y: end[1], textAnchor: "middle", fill: "var(--d32-text-3)", fontSize: "9" }, String(axis.label ?? axis.port ?? ("轴" + (index + 1))));
              }),
            );
          }),
          e("div", { style: Object.assign({}, muted, { textAlign: "center", overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", maxWidth: "100%" }), title: axes.map((axis) => axis.label + "=" + axis.text).join(" · ") }, axes.map((axis) => axis.label + "=" + axis.text).join(" · ")),
        );
      }
      if (type === "attitude") {
        const pitch = ((Number(state.value?.pitch) || 0) * Math.PI) / 180;
        const yaw = ((Number(state.value?.yaw) || 0) * Math.PI) / 180;
        const roll = ((Number(state.value?.roll) || 0) * Math.PI) / 180;
        const vertices = [[-1, -1, -1], [1, -1, -1], [1, 1, -1], [-1, 1, -1], [-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]];
        const edges = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
        return e("div", { className: "d32-dash-embedded-attitude", style: { display: "flex", flexDirection: "column", alignItems: "center", gap: "4px", height: "100%", minHeight: 0 } },
          e(FlowPlotArea, { style: { minHeight: "110px" } }, (plotWidth, plotHeight) => {
            const cx = plotWidth / 2;
            const cy = plotHeight / 2;
            const axis = Math.min(plotWidth, plotHeight) * 0.22;
            const unit = Math.min(plotWidth, plotHeight) * 0.2267;
            const project = (point) => {
              let [x, y, z] = point;
              const nextX = x * Math.cos(yaw) + z * Math.sin(yaw);
              let nextZ = -x * Math.sin(yaw) + z * Math.cos(yaw);
              const nextY = y * Math.cos(pitch) - nextZ * Math.sin(pitch);
              nextZ = y * Math.sin(pitch) + nextZ * Math.cos(pitch);
              const rotatedX = nextX * Math.cos(roll) - nextY * Math.sin(roll);
              const rotatedY = nextX * Math.sin(roll) + nextY * Math.cos(roll);
              const scale = 2.2 / (4.5 - nextZ);
              return [cx + rotatedX * unit * scale, cy - rotatedY * unit * scale];
            };
            const projected = vertices.map(project);
            return e("svg", { width: plotWidth, height: plotHeight, viewBox: "0 0 " + plotWidth + " " + plotHeight, style: { display: "block", width: "100%", height: "100%" } },
              edges.map((edge, index) => e("line", { key: "edge" + index, x1: projected[edge[0]][0], y1: projected[edge[0]][1], x2: projected[edge[1]][0], y2: projected[edge[1]][1], stroke: "var(--d32-border-strong, #7a7a7a)", strokeWidth: 1 })),
              e("line", { x1: cx, y1: cy, x2: cx + axis, y2: cy, stroke: "#ef4444", strokeWidth: 1.5 }),
              e("line", { x1: cx, y1: cy, x2: cx, y2: cy - axis, stroke: "#22c55e", strokeWidth: 1.5 }),
              e("line", { x1: cx, y1: cy, x2: cx + axis * 0.52, y2: cy + axis * 0.48, stroke: "#3b82f6", strokeWidth: 1.5 }),
            );
          }),
          e("div", { style: muted }, "Roll " + (Number(state.value?.roll) || 0).toFixed(1) + "° · Pitch " + (Number(state.value?.pitch) || 0).toFixed(1) + "° · Yaw " + (Number(state.value?.yaw) || 0).toFixed(1) + "°"),
        );
      }
      if (type === "activity") {
        const values = Array.isArray(state.value?.values) ? state.value.values : [];
        const recent = values.slice(-40);
        return e("div", { className: "d32-dash-embedded-activity", style: { display: "flex", flexDirection: "column", gap: "4px", height: "100%", minHeight: 0 } },
          e(FlowPlotArea, { style: { minHeight: "36px" } }, () => e("div", { style: { display: "flex", alignItems: "flex-end", gap: "2px", width: "100%", height: "100%" } },
            recent.map((value, index) => {
              const changed = index > 0 && value !== recent[index - 1];
              return e("div", { key: index, title: String(value), style: { flex: "1 1 0", minWidth: "1px", height: changed ? "100%" : "18%", background: changed ? "var(--d32-accent)" : "var(--d32-panel-2, #2a2a2a)" } });
            }),
          )),
          e("div", { style: muted }, "跳变 " + String(state.value?.changes ?? 0) + " · 最新 " + String(state.value?.latest ?? "—")),
        );
      }
      return e("div", { style: muted }, "暂不支持在仪表盘嵌入该节点");
    }

    function MonitorDashCard(props) {
      const symbol = props.symbol;
      const latest = props.latest;
      const config = props.config !== null && typeof props.config === "object" ? props.config : {};
      const embedded = props.embedded !== undefined && props.embedded !== null;
      const locked = props.locked === true;
      const readOnly = props.readOnly === true;
      const current = latest?.values?.[symbol.id];
      const number = monitorSampleNumber(current);
      const numbers = props.numbers;
      const low = numbers.length > 0 ? Math.min(...numbers) : 0;
      const high = numbers.length > 0 ? Math.max(...numbers) : 0;
      const inferredSwitch = symbol.scalarKind === "bool"
        || ((symbol.scalarKind === "u8" || symbol.scalarKind === "i8") && number !== null && (number === 0 || number === 1));
      const widget = MONITOR_DASH_WIDGETS[config.widget] !== undefined ? config.widget : (inferredSwitch ? "switch" : "value");
      const [draft, setDraft] = React.useState(number === null ? "" : String(number));
      const [notice, setNotice] = React.useState("");
      React.useEffect(() => {
        if (number !== null) setDraft(String(number));
      }, [current?.text]);
      const update = (patch) => props.onConfig(Object.assign({}, config, patch));
      const write = async (value) => {
        if (readOnly) {
          setNotice("该节点只读，不支持写入");
          return;
        }
        if (props.monitor === null || props.monitor === undefined || typeof props.monitor.writeVariable !== "function") {
          setNotice("监视尚未连接");
          return;
        }
        if (symbol.selectable !== true) {
          setNotice("该变量不支持写入");
          return;
        }
        setNotice("正在写入…");
        const result = await props.monitor.writeVariable(symbol.id, value);
        setNotice(result?.ok === true ? (result.message || "写入成功") : ("写入失败：" + (result?.message || "未知错误")));
      };
      let percent = 0;
      if (numbers.length > 0 && number !== null) {
        if (high > low) percent = ((number - low) / (high - low)) * 100;
        else percent = Math.max(0, Math.min(100, number));
      }
      percent = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
      const sliderMin = Number.isFinite(Number(config.min)) ? Number(config.min) : low;
      const sliderMax = Number.isFinite(Number(config.max)) ? Number(config.max) : (high > low ? high : 100);
      const options = String(config.options ?? "0,1,2,3").split(/[,\n]/u).map((item) => item.trim()).filter((item) => item !== "");
      const template = String(config.text ?? "{{name}} = {{value}}").replace(/\{\{\s*name\s*\}\}/gu, symbol.name).replace(/\{\{\s*value\s*\}\}/gu, current?.text ?? "—");
      const layout = props.layout !== null && typeof props.layout === "object"
        ? props.layout
        : { col: 0, row: 0, colSpan: 4, rowSpan: 4 };
      const grid = props.grid !== null && typeof props.grid === "object"
        ? props.grid
        : { cols: 12, rows: 8 };
      const cellWidth = MONITOR_DASHBOARD_CELL_WIDTH;
      const cellHeight = MONITOR_DASHBOARD_CELL_HEIGHT;
      const startMove = (event) => {
        if (event.button !== 0) return;
        if (locked) return;
        if (event.target !== null && event.target !== undefined && event.target.closest !== undefined
          && event.target.closest("button, input, select, textarea") !== null) return;
        event.preventDefault();
        event.stopPropagation();
        if (typeof props.onLayoutStart === "function") props.onLayoutStart();
        const startX = event.clientX;
        const startY = event.clientY;
        const base = {
          col: Math.max(0, Math.round(Number(layout.col) || 0)),
          row: Math.max(0, Math.round(Number(layout.row) || 0)),
          colSpan: Math.min(grid.cols, Math.max(1, Math.round(Number(layout.colSpan) || 1))),
          rowSpan: Math.min(grid.rows, Math.max(1, Math.round(Number(layout.rowSpan) || 1))),
        };
        const onMove = (moveEvent) => {
          const deltaCol = Math.round((moveEvent.clientX - startX) / cellWidth);
          const deltaRow = Math.round((moveEvent.clientY - startY) / cellHeight);
          props.onLayout({
            col: Math.min(grid.cols - base.colSpan, Math.max(0, base.col + deltaCol)),
            row: Math.min(grid.rows - base.rowSpan, Math.max(0, base.row + deltaRow)),
            colSpan: base.colSpan,
            rowSpan: base.rowSpan,
          });
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
          document.body.style.userSelect = "";
        };
        document.body.style.userSelect = "none";
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      };
      const startResize = (event) => {
        if (event.button !== 0) return;
        if (locked) return;
        event.preventDefault();
        event.stopPropagation();
        if (typeof props.onLayoutStart === "function") props.onLayoutStart();
        const startX = event.clientX;
        const startY = event.clientY;
        const base = {
          col: Math.max(0, Math.round(Number(layout.col) || 0)),
          row: Math.max(0, Math.round(Number(layout.row) || 0)),
          colSpan: Math.min(grid.cols, Math.max(1, Math.round(Number(layout.colSpan) || 1))),
          rowSpan: Math.min(grid.rows, Math.max(1, Math.round(Number(layout.rowSpan) || 1))),
        };
        const onMove = (moveEvent) => {
          const deltaCol = Math.round((moveEvent.clientX - startX) / cellWidth);
          const deltaRow = Math.round((moveEvent.clientY - startY) / cellHeight);
          props.onLayout({
            col: base.col,
            row: base.row,
            colSpan: Math.min(grid.cols - base.col, Math.max(1, base.colSpan + deltaCol)),
            rowSpan: Math.min(grid.rows - base.row, Math.max(1, base.rowSpan + deltaRow)),
          });
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
          document.body.style.userSelect = "";
        };
        document.body.style.userSelect = "none";
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      };
      let body = null;
      if (widget === "value") {
        body = e("span", { className: "d32-dash-value", style: { fontSize: "20px", fontWeight: "700" } }, current?.ok === true ? current.text : (current?.error ?? "—"));
      } else if (widget === "switch") {
        const on = number !== null && number !== 0;
        body = e(
          "div",
          { style: { display: "flex", alignItems: "center", gap: "10px" } },
          e("button", {
            type: "button",
            className: "d32-dash-switch",
            "data-on": on ? "1" : "0",
            "aria-label": symbol.name + " 开关",
            title: "点击写入 0/1（等价开关）",
            onClick: () => write(on ? 0 : 1),
            disabled: readOnly,
            style: {
              width: "42px", height: "22px", borderRadius: "11px", border: "1px solid var(--d32-border)",
              background: on ? "var(--d32-accent, #3b82f6)" : "var(--d32-panel-2, #2a2a2a)",
              padding: "2px", cursor: "pointer", display: "flex", justifyContent: on ? "flex-end" : "flex-start",
            },
          }, e("span", { className: "d32-dash-switch-knob", style: { width: "16px", height: "16px", borderRadius: "50%", background: "#fff", display: "block" } })),
          e("span", { style: { fontSize: "12px", color: "var(--d32-text-2)" } }, current?.ok === true ? current.text : "—"),
        );
      } else if (widget === "progress") {
        body = e(
          "div",
          null,
          e("div", { className: "d32-dash-progress", style: { height: "8px", background: "var(--d32-panel-2, #2a2a2a)", borderRadius: "3px", overflow: "hidden", marginBottom: "6px" } },
            e("div", { className: "d32-dash-progress-bar", style: { width: percent + "%", height: "100%", background: "var(--d32-accent, #3b82f6)" } }),
          ),
          e("span", { className: "d32-dash-value", style: { fontSize: "18px", fontWeight: "700" } }, current?.ok === true ? current.text : (current?.error ?? "—")),
        );
      } else if (widget === "gauge") {
        const gaugePercent = config.range === "auto" ? percent : Math.max(0, Math.min(100, number !== null && sliderMax > sliderMin ? ((number - sliderMin) / (sliderMax - sliderMin)) * 100 : 0));
        const angle = 180 - (gaugePercent / 100) * 180;
        const rad = (angle * Math.PI) / 180;
        body = e(
          "div",
          { className: "d32-dash-gauge", style: { display: "flex", flexDirection: "column", alignItems: "center", gap: "2px" } },
          e("svg", { width: 170, height: 96, viewBox: "0 0 170 96", "aria-label": symbol.name + " 仪表盘" },
            e("path", { d: monitorArcPath(85, 82, 62, 180, 0), fill: "none", stroke: "var(--d32-panel-2, #2a2a2a)", strokeWidth: 10, strokeLinecap: "round" }),
            e("path", { d: monitorArcPath(85, 82, 62, 180, Math.max(0.1, angle)), fill: "none", stroke: "var(--d32-accent)", strokeWidth: 10, strokeLinecap: "round" }),
            e("line", { x1: 85, y1: 82, x2: 85 + 46 * Math.cos(rad), y2: 82 - 46 * Math.sin(rad), stroke: "var(--d32-text)", strokeWidth: 2 }),
            e("circle", { cx: 85, cy: 82, r: 4, fill: "var(--d32-text)" }),
            e("text", { x: 85, y: 76, textAnchor: "middle", fill: "var(--d32-text)", fontSize: "15", fontWeight: "700" }, current?.ok === true ? current.text : "—"),
          ),
          e("span", { className: "d32-dash-value", style: { fontSize: "11px", color: "var(--d32-text-3)" } }, sliderMin + " … " + sliderMax),
        );
      } else if (widget === "slider") {
        body = e(
          "div",
          { style: { display: "flex", alignItems: "center", gap: "8px" } },
          e("input", {
            type: "range",
            className: "d32-dash-slider",
            min: String(sliderMin), max: String(sliderMax), step: String(config.step || "any"),
            value: draft === "" ? String(number ?? sliderMin) : draft,
            style: { flex: "1 1 auto" },
            disabled: readOnly,
            onChange: (event) => setDraft(event.target.value),
            onMouseUp: () => { const value = Number(draft); if (Number.isFinite(value)) write(value); },
            onTouchEnd: () => { const value = Number(draft); if (Number.isFinite(value)) write(value); },
          }),
          e("span", { style: { fontSize: "16px", fontWeight: "700" } }, current?.ok === true ? current.text : "—"),
        );
      } else if (widget === "input") {
        body = e(
          "div",
          { style: { display: "flex", alignItems: "center", gap: "6px" } },
          e("input", {
            type: "text",
            className: "d32-dash-input",
            value: draft,
            placeholder: current?.ok === true ? current.text : "写入值",
            style: { flex: "1 1 auto", minWidth: "0" },
            disabled: readOnly,
            onChange: (event) => setDraft(event.target.value),
          }),
          e("button", { type: "button", className: "d32-btn d32-dash-write", style: MONITOR_BUTTON, disabled: readOnly, onClick: () => { const value = Number(draft); if (Number.isFinite(value)) write(value); else setNotice("请输入数字"); } }, "写入"),
        );
      } else if (widget === "button") {
        const buttonValue = Number.isFinite(Number(config.buttonValue)) ? Number(config.buttonValue) : 1;
        body = e(
          "div",
          { style: { display: "flex", alignItems: "center", gap: "8px" } },
          e("button", { type: "button", className: "d32-btn d32-dash-button", style: MONITOR_BUTTON, disabled: readOnly, onClick: () => write(buttonValue) }, String(config.buttonText || ("写入 " + buttonValue))),
          e("span", { style: { fontSize: "16px", fontWeight: "700" } }, current?.ok === true ? current.text : "—"),
        );
      } else if (widget === "dropdown") {
        body = e(
          "div",
          { style: { display: "flex", alignItems: "center", gap: "8px" } },
          e("select", {
            className: "d32-dash-select",
            value: current?.ok === true ? String(current.text) : "",
            onChange: (event) => { const value = Number(event.target.value); write(Number.isFinite(value) ? value : event.target.value); },
            style: { flex: "1 1 auto", minWidth: "0" },
            disabled: readOnly,
          },
            e("option", { value: "" }, "选择…"),
            options.map((item) => e("option", { key: item, value: item }, item)),
          ),
          e("span", { style: { fontSize: "14px", fontWeight: "700" } }, current?.ok === true ? current.text : "—"),
        );
      } else if (widget === "template") {
        body = e(
          "div",
          null,
          e("div", { className: "d32-dash-template", style: { fontSize: "14px", fontWeight: "600", marginBottom: "6px" } }, template),
          e("input", {
            type: "text",
            className: "d32-dash-template-input",
            value: config.text ?? "{{name}} = {{value}}",
            placeholder: "{{name}} = {{value}}",
            style: { width: "100%", boxSizing: "border-box" },
            onChange: (event) => update({ text: event.target.value }),
          }),
        );
      }
      const configFields = [];
      if (widget === "gauge" || widget === "slider") {
        configFields.push(
          e("input", { key: "min", type: "number", step: "any", placeholder: "最小", value: config.min ?? "", title: "量程最小值", style: { width: "64px" }, onChange: (event) => update({ min: event.target.value === "" ? null : Number(event.target.value) }) }),
          e("input", { key: "max", type: "number", step: "any", placeholder: "最大", value: config.max ?? "", title: "量程最大值", style: { width: "64px" }, onChange: (event) => update({ max: event.target.value === "" ? null : Number(event.target.value) }) }),
        );
      }
      if (widget === "button") {
        configFields.push(
          e("input", { key: "btext", type: "text", placeholder: "按钮文字", value: config.buttonText ?? "", style: { width: "80px" }, onChange: (event) => update({ buttonText: event.target.value }) }),
          e("input", { key: "bval", type: "number", step: "any", placeholder: "写入值", value: config.buttonValue ?? 1, style: { width: "64px" }, onChange: (event) => update({ buttonValue: Number(event.target.value) }) }),
        );
      }
      if (widget === "dropdown") {
        configFields.push(e("input", { key: "opts", type: "text", placeholder: "选项：0,1,2,3", value: config.options ?? "0,1,2,3", style: { width: "120px" }, onChange: (event) => update({ options: event.target.value }) }));
      }
      return e(
        "div",
        {
          className: "d32-dash-card",
          "data-widget": embedded ? "node" : widget,
          title: locked ? "卡片已锁定；右键菜单可解锁" : "拖动标题移动格子；拖动右下角调整占用格数；右键更多操作",
          onContextMenu: props.onContextMenu,
          style: {
            gridColumn: String((Number(layout.col) || 0) + 1) + " / span " + String(Math.max(1, Number(layout.colSpan) || 1)),
            gridRow: String((Number(layout.row) || 0) + 1) + " / span " + String(Math.max(1, Number(layout.rowSpan) || 1)),
            minWidth: "0",
            minHeight: "0",
            width: "100%",
            height: "100%",
            position: "relative",
            boxSizing: "border-box",
            border: "1px solid var(--d32-border)",
            borderRadius: "3px",
            background: "var(--d32-panel)",
            display: "flex",
            flexDirection: "column",
            overflow: "hidden",
            outline: locked ? "1px solid var(--d32-border-strong, rgba(255,255,255,0.28))" : "none",
          },
        },
        e("div", {
          className: "d32-dash-card-head",
          title: "拖动标题移动卡片",
          onPointerDown: startMove,
          style: { display: "flex", alignItems: "center", gap: "6px", padding: "8px 10px", borderBottom: "1px solid var(--d32-border)", color: "var(--d32-text-3)", fontSize: "11px", cursor: "grab", flex: "0 0 auto", userSelect: "none" },
        },
          e("span", { style: { fontWeight: "600", color: "var(--d32-text)" } }, locked ? "🔒 " : "", props.title || symbol.name),
          e("span", { style: { flex: "1 1 auto" } }),
          embedded ? (symbol?.typeName ? e("span", { title: symbol.typeName, style: { fontSize: "10px" } }, symbol.typeName) : null) : e("select", {
            className: "d32-dash-type",
            value: widget,
            title: "控件类型",
            style: { fontSize: "10px", maxWidth: "78px" },
            onChange: (event) => update({ widget: event.target.value }),
          }, Object.keys(MONITOR_DASH_WIDGETS).map((key) => e("option", { key: key, value: key }, MONITOR_DASH_WIDGETS[key]))),
          embedded ? null : e("span", { title: symbol.addressHex }, symbol.addressHex),
        ),
        embedded
          ? e("div", { className: "d32-dash-card-body d32-dash-embedded-body", style: { flex: "1 1 auto", minHeight: "0", overflow: "auto", padding: "8px" } }, props.embedded)
          : e(
              "div",
              { className: "d32-dash-card-body", style: { flex: "1 1 auto", minHeight: "0", overflow: "auto", padding: "10px" } },
              e("div", { style: { display: "flex", alignItems: "center", gap: "12px", marginBottom: "8px" } }, body),
              configFields.length === 0 ? null : e("div", { style: { display: "flex", flexWrap: "wrap", gap: "4px", marginBottom: "6px" } }, configFields),
              e("div", { style: { display: "flex", justifyContent: "space-between", fontSize: "10px", color: "var(--d32-text-3)" } },
                e("span", null, readOnly ? symbol.typeName + " · 只读" : symbol.typeName),
                e("span", null, numbers.length > 0 ? low + " … " + high : "—"),
              ),
              notice === "" ? null : e("div", { className: "d32-flow-hint", style: { marginTop: "4px" } }, notice),
            ),
        e("div", {
          className: "d32-dash-resize",
          title: "拖动调整占用格数",
          onPointerDown: startResize,
          style: {
            position: "absolute",
            right: "0",
            bottom: "0",
            width: "14px",
            height: "14px",
            cursor: "nwse-resize",
            background: "linear-gradient(135deg, transparent 0 46%, var(--d32-text-3) 46% 52%, transparent 52% 62%, var(--d32-text-3) 62% 68%, transparent 68%)",
          },
        }),
      );
    }

    function MonitorDashboardViewLegacy(props) {
      const symbols = props.symbols;
      const samples = props.samples;
      const order = Array.isArray(props.order) ? props.order : [];
      const projectDir = typeof props.projectDir === "string" ? props.projectDir : "";
      const pendingSymbol = typeof props.pendingSymbol === "string" ? props.pendingSymbol : "";
      const [config, setConfig] = useState(() => readMonitorDashConfig(projectDir));
      const [layout, setLayout] = useState(() => readMonitorDashboardLayout(projectDir));
      const [grid, setGrid] = useState(() => readMonitorDashboardGrid(projectDir));
      const [placing, setPlacing] = useState(null);
      const surfaceRef = React.useRef(null);
      useEffect(() => {
        setConfig(readMonitorDashConfig(projectDir));
        setLayout(readMonitorDashboardLayout(projectDir));
        setGrid(readMonitorDashboardGrid(projectDir));
      }, [projectDir]);
      useEffect(() => {
        if (pendingSymbol === "") {
          setPlacing(null);
          return undefined;
        }
        const onKey = (event) => {
          if (event.key !== "Escape") return;
          setPlacing(null);
          if (typeof props.onCancelPlacement === "function") props.onCancelPlacement();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
      }, [pendingSymbol]);
      const latest = samples.length > 0 ? samples[samples.length - 1] : null;
      const ordered = (() => {
        const result = [];
        for (const id of order) {
          if (result.some((symbol) => symbol.id === id)) continue;
          const symbol = symbols.find((item) => item.id === id);
          if (symbol !== undefined) result.push(symbol);
        }
        return result;
      })();
      const visibleOrdered = ordered.filter((symbol) => !(pendingSymbol === symbol.id && (layout[symbol.id] === undefined || layout[symbol.id] === null)));
      const findSpot = (occupied, cols, rows, width, height) => {
        for (let row = 0; row <= rows - height; row += 1) {
          for (let col = 0; col <= cols - width; col += 1) {
            let clash = false;
            for (const item of occupied) {
              if (col < item.col + item.colSpan && col + width > item.col
                && row < item.row + item.rowSpan && row + height > item.row) {
                clash = true;
                break;
              }
            }
            if (!clash) return { col: col, row: row, colSpan: width, rowSpan: height };
          }
        }
        return { col: 0, row: 0, colSpan: Math.min(width, cols), rowSpan: Math.min(height, rows) };
      };
      const resolvedLayout = (() => {
        const result = {};
        const occupied = [];
        const width = Math.min(4, grid.cols);
        const height = Math.min(4, grid.rows);
        for (const symbol of visibleOrdered) {
          const saved = layout[symbol.id];
          const rect = saved !== null && saved !== undefined
            ? clampMonitorDashboardPlacement(saved, grid.cols, grid.rows)
            : findSpot(occupied, grid.cols, grid.rows, width, height);
          result[symbol.id] = rect;
          occupied.push(rect);
        }
        return result;
      })();
      const updateLayout = (symbolId, rect) => {
        const nextRect = clampMonitorDashboardPlacement(rect, grid.cols, grid.rows);
        setLayout((previous) => {
          const next = Object.assign({}, previous, { [symbolId]: nextRect });
          writeMonitorDashboardLayout(projectDir, next);
          return next;
        });
      };
      const changeGrid = (nextCols, nextRows) => {
        const nextGrid = clampMonitorDashboardGridSize(nextCols, nextRows);
        setGrid(nextGrid);
        writeMonitorDashboardGrid(projectDir, nextGrid);
        setLayout((previous) => {
          const next = {};
          for (const id of Object.keys(previous)) {
            next[id] = clampMonitorDashboardPlacement(previous[id], nextGrid.cols, nextGrid.rows);
          }
          writeMonitorDashboardLayout(projectDir, next);
          return next;
        });
      };
      const updateCard = (symbolId, next) => {
        setConfig((previous) => {
          const merged = Object.assign({}, previous, { [symbolId]: next });
          try { window.localStorage.setItem(monitorDashConfigKey(projectDir), JSON.stringify(merged)); } catch { /* 只保留内存配置 */ }
          return merged;
        });
      };
      const cellAt = (event) => {
        const node = surfaceRef.current;
        if (node === null || node === undefined) return { col: 0, row: 0 };
        const rect = node.getBoundingClientRect();
        const col = Math.floor((event.clientX - rect.left) / MONITOR_DASHBOARD_CELL_WIDTH);
        const row = Math.floor((event.clientY - rect.top) / MONITOR_DASHBOARD_CELL_HEIGHT);
        return {
          col: Math.min(grid.cols - 1, Math.max(0, col)),
          row: Math.min(grid.rows - 1, Math.max(0, row)),
        };
      };
      const startPlacement = (event) => {
        if (pendingSymbol === "" || event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        const start = cellAt(event);
        let current = { col: start.col, row: start.row, colSpan: 1, rowSpan: 1 };
        setPlacing(current);
        const onMove = (moveEvent) => {
          const cell = cellAt(moveEvent);
          current = {
            col: Math.min(start.col, cell.col),
            row: Math.min(start.row, cell.row),
            colSpan: Math.abs(cell.col - start.col) + 1,
            rowSpan: Math.abs(cell.row - start.row) + 1,
          };
          setPlacing(current);
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
          document.body.style.userSelect = "";
          setPlacing(null);
          updateLayout(pendingSymbol, current);
          if (typeof props.onPlaced === "function") props.onPlaced();
        };
        document.body.style.userSelect = "none";
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      };
      const width = grid.cols * MONITOR_DASHBOARD_CELL_WIDTH;
      const height = grid.rows * MONITOR_DASHBOARD_CELL_HEIGHT;
      return e(
        "div",
        {
          className: "d32-monitor-dashboard",
          style: { flex: "1 1 auto", overflow: "hidden", padding: "0", display: "flex", flexDirection: "column", minHeight: "0" },
        },
        e(
          "div",
          { className: "d32-dash-toolbar", style: { flex: "0 0 auto", display: "flex", alignItems: "center", flexWrap: "wrap", gap: "8px", padding: "8px 16px", borderBottom: "1px solid var(--d32-border)", color: "var(--d32-text-3)", fontSize: "11px" } },
          pendingSymbol !== ""
            ? e("span", { style: { color: "var(--d32-accent)", fontWeight: "600" } }, "在网格上拖动框选放置区域，Esc 取消")
            : e("span", null, "右键变量节点 → 插入到仪表盘；拖动标题移动，右下角调整格子大小"),
          e("span", { style: { flex: "1 1 auto" } }),
          e("label", { title: "仪表盘列数", style: { display: "flex", alignItems: "center", gap: "4px" } },
            "列",
            e("input", {
              type: "number", min: 4, max: 32, value: grid.cols, style: { width: "48px" },
              onChange: (event) => changeGrid(event.target.value, grid.rows),
            }),
          ),
          e("label", { title: "仪表盘行数", style: { display: "flex", alignItems: "center", gap: "4px" } },
            "行",
            e("input", {
              type: "number", min: 4, max: 32, value: grid.rows, style: { width: "48px" },
              onChange: (event) => changeGrid(grid.cols, event.target.value),
            }),
          ),
          e("button", {
            type: "button",
            className: "d32-btn",
            style: Object.assign({}, MONITOR_BUTTON, { whiteSpace: "nowrap", flex: "0 0 auto" }),
            onClick: () => {
              setLayout({});
              try { window.localStorage.removeItem(monitorDashboardLayoutKey(projectDir)); } catch { /* 忽略 */ }
            },
          }, "重置布局"),
        ),
        e(
          "div",
          { className: "d32-dash-scroll", style: { flex: "1 1 auto", minHeight: "0", overflow: "auto", padding: "16px" } },
          e(
            "div",
            {
              className: "d32-dash-grid",
              ref: surfaceRef,
              style: {
                position: "relative",
                width: width + "px",
                height: height + "px",
                display: "grid",
                gridTemplateColumns: "repeat(" + grid.cols + ", " + MONITOR_DASHBOARD_CELL_WIDTH + "px)",
                gridTemplateRows: "repeat(" + grid.rows + ", " + MONITOR_DASHBOARD_CELL_HEIGHT + "px)",
                boxSizing: "content-box",
                border: "1px solid var(--d32-border)",
                backgroundImage: "linear-gradient(to right, rgba(255,255,255,0.07) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.07) 1px, transparent 1px)",
                backgroundSize: MONITOR_DASHBOARD_CELL_WIDTH + "px " + MONITOR_DASHBOARD_CELL_HEIGHT + "px",
              },
            },
            visibleOrdered.map((symbol) => {
              const numbers = samples.map((sample) => monitorSampleNumber(sample.values?.[symbol.id])).filter((value) => value !== null);
              const rect = resolvedLayout[symbol.id];
              return e(MonitorDashCard, {
                key: symbol.id,
                symbol: symbol,
                latest: latest,
                numbers: numbers,
                config: config[symbol.id] ?? {},
                monitor: props.monitor ?? null,
                layout: rect,
                grid: grid,
                onLayout: (next) => updateLayout(symbol.id, next),
                onConfig: (next) => updateCard(symbol.id, next),
              });
            }),
            ordered.length === 0
              ? e("div", { className: "d32-monitor-dashboard-empty", style: { position: "absolute", inset: "0", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--d32-text-3)", pointerEvents: "none", fontSize: "12px" } },
                  "仪表盘为空：在流程中右键变量节点，选择「插入到仪表盘」。")
              : null,
            pendingSymbol === ""
              ? null
              : e(
                  "div",
                  {
                    className: "d32-dash-place-layer",
                    style: { position: "absolute", inset: "0", zIndex: 6, cursor: "crosshair", background: "rgba(79, 140, 255, 0.04)" },
                    onPointerDown: startPlacement,
                  },
                  placing === null
                    ? null
                    : e("div", {
                        className: "d32-dash-place-box",
                        style: {
                          position: "absolute",
                          left: placing.col * MONITOR_DASHBOARD_CELL_WIDTH + "px",
                          top: placing.row * MONITOR_DASHBOARD_CELL_HEIGHT + "px",
                          width: placing.colSpan * MONITOR_DASHBOARD_CELL_WIDTH + "px",
                          height: placing.rowSpan * MONITOR_DASHBOARD_CELL_HEIGHT + "px",
                          border: "2px solid var(--d32-accent)",
                          background: "rgba(79, 140, 255, 0.18)",
                          boxSizing: "border-box",
                          pointerEvents: "none",
                        },
                      }),
                ),
          ),
        ),
      );
    }

    function MonitorDashboardView(props) {
      const projectDir = typeof props.projectDir === "string" ? props.projectDir : "";
      const flow = props.flow !== null && typeof props.flow === "object" ? props.flow : { nodes: [], edges: [] };
      const flowNodes = Array.isArray(flow.nodes) ? flow.nodes : [];
      const nodeById = new Map(flowNodes.map((node) => [node.id, node]));
      const result = props.result !== null && typeof props.result === "object" ? props.result : {};
      const symbols = Array.isArray(props.symbols) ? props.symbols : [];
      const samples = Array.isArray(props.samples) ? props.samples : [];
      const imageSymbols = Array.isArray(props.image?.symbols) ? props.image.symbols : symbols;
      const pending = props.pending !== null && typeof props.pending === "object" && typeof props.pending.nodeId === "string" && props.pending.nodeId !== ""
        ? props.pending
        : null;
      const initialDocument = () => {
        const local = readMonitorDashboardDocument(projectDir);
        if (local !== null) return local;
        const migrated = migrateLegacyMonitorDashboard(projectDir, flow);
        return migrated !== null ? migrated : { version: 2, grid: { cols: 12, rows: 8 }, widgets: [] };
      };
      const [doc, setDocState] = useState(initialDocument);
      const docRef = React.useRef(doc);
      docRef.current = doc;
      const [historyVersion, setHistoryVersion] = useState(0);
      const undoRef = React.useRef([]);
      const redoRef = React.useRef([]);
      const [placing, setPlacing] = useState(null);
      const [cardMenu, setCardMenu] = useState(null);
      const [propWidgetId, setPropWidgetId] = useState("");
      const [notice, setNotice] = useState("");
      const [placementNotice, setPlacementNotice] = useState("");
      const [conflict, setConflict] = useState("");
      const conflictRef = React.useRef("");
      conflictRef.current = conflict;
      const syncChannelRef = React.useRef(null);
      const surfaceRef = React.useRef(null);
      const miniRef = React.useRef(null);
      const syncTimerRef = React.useRef(null);
      const importInputRef = React.useRef(null);
      const cloneDocument = (value) => JSON.parse(JSON.stringify(value));
      const scheduleBackendSave = (next) => {
        if (conflictRef.current !== "") return;
        if (typeof callApi !== "function") return;
        if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = window.setTimeout(() => {
          syncTimerRef.current = null;
          try {
            Promise.resolve(callApi("POST", "monitor/dashboard", {
              projectDir: projectDir,
              dashboard: { grid: next.grid, widgets: next.widgets },
            })).then((response) => {
              if (response?.ok === true && syncChannelRef.current !== null) {
                try {
                  syncChannelRef.current.postMessage({
                    type: "dashboard-saved",
                    projectDir: projectDir,
                    tab: DSH_MONITOR_TAB_ID,
                    savedAt: typeof response.value?.document?.savedAt === "string" ? response.value.document.savedAt : "",
                  });
                } catch { /* 广播失败不影响保存 */ }
              }
            }).catch(() => {});
          } catch {
            /* 工程文件写入失败时仍保留本机布局 */
          }
        }, 500);
      };
      const applyDocument = (next, options) => {
        const opts = options !== null && typeof options === "object" ? options : {};
        if (opts.history === true) {
          undoRef.current.push(cloneDocument(docRef.current));
          if (undoRef.current.length > 50) undoRef.current.shift();
          redoRef.current = [];
          setHistoryVersion((value) => value + 1);
        }
        const normalized = {
          version: 2,
          grid: clampMonitorDashboardGridSize(next?.grid?.cols, next?.grid?.rows),
          widgets: normalizeMonitorDashboardWidgets(next?.widgets),
        };
        docRef.current = normalized;
        setDocState(normalized);
        writeMonitorDashboardDocument(projectDir, normalized);
        if (opts.save !== false) scheduleBackendSave(normalized);
      };
      const pushUndo = () => {
        undoRef.current.push(cloneDocument(docRef.current));
        if (undoRef.current.length > 50) undoRef.current.shift();
        redoRef.current = [];
        setHistoryVersion((value) => value + 1);
      };
      const undo = () => {
        const previous = undoRef.current.pop();
        if (previous === undefined) return;
        redoRef.current.push(cloneDocument(docRef.current));
        applyDocument(previous, { save: true });
        setHistoryVersion((value) => value + 1);
        setNotice("已撤销仪表盘操作");
      };
      const redo = () => {
        const next = redoRef.current.pop();
        if (next === undefined) return;
        undoRef.current.push(cloneDocument(docRef.current));
        applyDocument(next, { save: true });
        setHistoryVersion((value) => value + 1);
        setNotice("已重做仪表盘操作");
      };
      useEffect(() => {
        setConflict("");
        conflictRef.current = "";
        setDocState(initialDocument());
        docRef.current = initialDocument();
        undoRef.current = [];
        redoRef.current = [];
        setHistoryVersion((value) => value + 1);
        let cancelled = false;
        if (typeof callApi === "function") {
          try {
            Promise.resolve(callApi("GET", "monitor/dashboard?projectDir=" + encodeURIComponent(projectDir))).then((response) => {
              if (cancelled || response === null || response === undefined || response.ok !== true) return;
              const value = response.value ?? {};
              if (value.exists !== true || value.document === null || value.document === undefined) return;
              const dashboard = value.document.dashboard ?? value.document;
              const remote = {
                version: 2,
                grid: clampMonitorDashboardGridSize(dashboard?.grid?.cols, dashboard?.grid?.rows),
                widgets: normalizeMonitorDashboardWidgets(dashboard?.widgets ?? []),
              };
              docRef.current = remote;
              setDocState(remote);
              writeMonitorDashboardDocument(projectDir, remote);
            }).catch(() => {});
          } catch {
            /* 后端不可用时使用本机保存 */
          }
        }
        return () => {
          cancelled = true;
          if (syncTimerRef.current !== null) window.clearTimeout(syncTimerRef.current);
        };
      }, [projectDir]);
      useEffect(() => {
        const channel = createMonitorSyncChannel((message) => {
          if (message.projectDir !== projectDir) return;
          if (message.type === "dashboard-saved" && message.tab !== DSH_MONITOR_TAB_ID) {
            setConflict("另一个标签页已更新仪表盘" + (typeof message.savedAt === "string" && message.savedAt !== "" ? "（" + message.savedAt + "）" : "") + "。当前页自动保存已暂停。");
          }
        });
        syncChannelRef.current = channel;
        return () => {
          if (channel !== null) channel.close();
          if (syncChannelRef.current === channel) syncChannelRef.current = null;
        };
      }, [projectDir]);
      const reloadDashboardConflict = async () => {
        if (typeof callApi !== "function") return;
        const response = await callApi("GET", "monitor/dashboard?projectDir=" + encodeURIComponent(projectDir));
        if (response === null || response === undefined || response.ok !== true) {
          setNotice("重新加载仪表盘失败：" + (response?.error || "未知错误"));
          return;
        }
        const value = response.value ?? {};
        if (value.exists === true && value.document !== null && value.document !== undefined) {
          const dashboard = value.document.dashboard ?? value.document;
          const remote = {
            version: 2,
            grid: clampMonitorDashboardGridSize(dashboard?.grid?.cols, dashboard?.grid?.rows),
            widgets: normalizeMonitorDashboardWidgets(dashboard?.widgets ?? []),
          };
          docRef.current = remote;
          setDocState(remote);
          writeMonitorDashboardDocument(projectDir, remote);
          undoRef.current = [];
          redoRef.current = [];
          setHistoryVersion((count) => count + 1);
        }
        conflictRef.current = "";
        setConflict("");
        setNotice("已重新加载工程仪表盘");
      };
      const keepDashboardConflict = () => {
        conflictRef.current = "";
        setConflict("");
        scheduleBackendSave(docRef.current);
        setNotice("已保留当前仪表盘，将覆盖其他标签页的修改");
      };
      useEffect(() => {
        if (pending === null) return undefined;
        setPlacing(null);
        setPlacementNotice("");
        const onKey = (event) => {
          if (event.key !== "Escape") return;
          setPlacing(null);
          setPlacementNotice("");
          if (typeof props.onCancelPlacement === "function") props.onCancelPlacement();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
      }, [pending]);
      useEffect(() => {
        const onKey = (event) => {
          if (event.ctrlKey !== true && event.metaKey !== true) return;
          const tag = event.target?.tagName;
          if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
          const key = String(event.key).toLowerCase();
          if (key === "z") {
            event.preventDefault();
            if (event.shiftKey === true) redo();
            else undo();
          } else if (key === "y") {
            event.preventDefault();
            redo();
          }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
      }, [projectDir]);
      const flowNodeSignature = flowNodes.map((node) => node.id).join("|");
      useEffect(() => {
        if (flowNodes.length === 0) return;
        const current = docRef.current;
        const nextWidgets = current.widgets.filter((widget) => nodeById.has(widget.nodeId));
        if (nextWidgets.length !== current.widgets.length) {
          applyDocument({ ...current, widgets: nextWidgets }, { history: false, save: true });
          setNotice("已清理 " + String(current.widgets.length - nextWidgets.length) + " 张失效卡片");
        }
      }, [flowNodeSignature, projectDir]);
      const findSpot = (occupied, cols, rows, width, height) => {
        for (let row = 0; row <= rows - height; row += 1) {
          for (let col = 0; col <= cols - width; col += 1) {
            let clash = false;
            for (const item of occupied) {
              if (col < item.col + item.colSpan && col + width > item.col
                && row < item.row + item.rowSpan && row + height > item.row) {
                clash = true;
                break;
              }
            }
            if (!clash) return { col: col, row: row, colSpan: width, rowSpan: height };
          }
        }
        return { col: 0, row: 0, colSpan: Math.min(width, cols), rowSpan: Math.min(height, rows) };
      };
      const rectClash = (left, right) => (
        left.col < right.col + right.colSpan && left.col + left.colSpan > right.col
        && left.row < right.row + right.rowSpan && left.row + left.rowSpan > right.row
      );
      const resolveLayouts = (widgets, grid) => {
        const map = {};
        const occupied = [];
        for (const widget of widgets) {
          if (!nodeById.has(widget.nodeId)) continue;
          const node = nodeById.get(widget.nodeId);
          const defaults = MONITOR_DASH_DEFAULT_SPANS[node.type] ?? { colSpan: 4, rowSpan: 4 };
          let rect;
          if (widget.layout !== null && widget.layout !== undefined) {
            rect = clampMonitorDashboardPlacement(widget.layout, grid.cols, grid.rows);
            if (occupied.some((item) => rectClash(item, rect))) {
              rect = findSpot(occupied, grid.cols, grid.rows, rect.colSpan, rect.rowSpan);
            }
          } else {
            rect = findSpot(occupied, grid.cols, grid.rows, Math.min(grid.cols, defaults.colSpan), Math.min(grid.rows, defaults.rowSpan));
          }
          map[widget.id] = rect;
          occupied.push(rect);
        }
        return map;
      };
      const grid = doc.grid;
      const visibleWidgets = doc.widgets.filter((widget) => nodeById.has(widget.nodeId));
      const resolvedLayouts = resolveLayouts(visibleWidgets, grid);
      const latest = samples.length > 0 ? samples[samples.length - 1] : null;
      const updateWidgetLayout = (widgetId, rect) => {
        const current = docRef.current;
        const nextRect = clampMonitorDashboardPlacement(rect, grid.cols, grid.rows);
        const otherLayouts = resolveLayouts(current.widgets.filter((widget) => widget.id !== widgetId), grid);
        if (Object.values(otherLayouts).some((item) => rectClash(item, nextRect))) return;
        const next = {
          ...current,
          widgets: current.widgets.map((widget) => widget.id === widgetId ? { ...widget, layout: nextRect } : widget),
        };
        applyDocument(next, { history: false, save: true });
      };
      const updateWidgetConfig = (widgetId, config) => {
        const current = docRef.current;
        const next = {
          ...current,
          widgets: current.widgets.map((widget) => widget.id === widgetId ? { ...widget, config: config } : widget),
        };
        applyDocument(next, { history: false, save: true });
      };
      const updateWidgetPatch = (widgetId, patch) => {
        const current = docRef.current;
        const next = {
          ...current,
          widgets: current.widgets.map((widget) => widget.id === widgetId ? { ...widget, ...patch } : widget),
        };
        applyDocument(next, { history: true, save: true });
      };
      const removeWidget = (widgetId) => {
        const current = docRef.current;
        applyDocument({ ...current, widgets: current.widgets.filter((widget) => widget.id !== widgetId) }, { history: true, save: true });
        setPropWidgetId("");
        setCardMenu(null);
        setNotice("已从仪表盘移除卡片");
      };
      const duplicateWidget = (widgetId) => {
        const current = docRef.current;
        const source = current.widgets.find((widget) => widget.id === widgetId);
        if (source === undefined) return;
        const node = nodeById.get(source.nodeId);
        const defaults = MONITOR_DASH_DEFAULT_SPANS[node?.type] ?? { colSpan: 4, rowSpan: 4 };
        const occupied = Object.values(resolveLayouts(current.widgets, grid));
        const span = source.layout ?? defaults;
        const spot = findSpot(occupied, grid.cols, grid.rows, Math.min(grid.cols, span.colSpan ?? defaults.colSpan), Math.min(grid.rows, span.rowSpan ?? defaults.rowSpan));
        if (occupied.some((item) => rectClash(item, spot))) {
          setCardMenu(null);
          setNotice("网格空间不足，请先增大行列或移除部分卡片");
          return;
        }
        const nextWidget = {
          ...cloneDocument(source),
          id: "w-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6),
          layout: spot,
          locked: false,
        };
        applyDocument({ ...current, widgets: current.widgets.concat([nextWidget]) }, { history: true, save: true });
        setCardMenu(null);
        setNotice("已复制卡片");
      };
      const changeGrid = (nextCols, nextRows) => {
        const nextGrid = clampMonitorDashboardGridSize(nextCols, nextRows);
        const current = docRef.current;
        const resolved = resolveLayouts(current.widgets, nextGrid);
        const widgets = current.widgets.map((widget) => resolved[widget.id] !== undefined ? { ...widget, layout: resolved[widget.id] } : widget);
        applyDocument({ ...current, grid: nextGrid, widgets: widgets }, { history: true, save: true });
      };
      const resetLayout = () => {
        const current = docRef.current;
        applyDocument({
          ...current,
          widgets: current.widgets.map((widget) => ({ ...widget, layout: null })),
        }, { history: true, save: true });
        setNotice("已重置布局，卡片自动排列");
      };
      const exportDashboard = () => {
        const payload = { version: 2, grid: docRef.current.grid, widgets: docRef.current.widgets };
        const text = JSON.stringify(payload, null, 2);
        try {
          const blob = new Blob([text], { type: "application/json" });
          const url = URL.createObjectURL(blob);
          const anchor = document.createElement("a");
          anchor.href = url;
          anchor.download = "dashboard-" + new Date().toISOString().slice(0, 10) + ".json";
          document.body.appendChild(anchor);
          anchor.click();
          anchor.remove();
          window.setTimeout(() => URL.revokeObjectURL(url), 1000);
          setNotice("已导出仪表盘 JSON");
        } catch {
          setNotice("导出失败：浏览器不支持下载");
        }
      };
      const importDashboard = (event) => {
        const file = event.target?.files?.[0];
        if (file === undefined) return;
        const reader = new FileReader();
        reader.onload = () => {
          try {
            const parsed = JSON.parse(String(reader.result ?? ""));
            const dashboard = parsed && typeof parsed === "object" ? (parsed.dashboard ?? parsed) : null;
            if (dashboard === null || !Array.isArray(dashboard.widgets)) throw new Error("missing widgets");
            const next = {
              version: 2,
              grid: clampMonitorDashboardGridSize(dashboard.grid?.cols, dashboard.grid?.rows),
              widgets: normalizeMonitorDashboardWidgets(dashboard.widgets),
            };
            applyDocument(next, { history: true, save: true });
            setNotice("已导入仪表盘：" + String(next.widgets.length) + " 个卡片");
          } catch {
            setNotice("导入失败：不是有效的仪表盘 JSON 文件");
          }
        };
        reader.readAsText(file, "utf-8");
        event.target.value = "";
      };
      const miniCellW = Math.max(10, Math.min(26, Math.floor(560 / Math.max(1, grid.cols))));
      const miniCellH = Math.max(9, Math.min(22, Math.floor(360 / Math.max(1, grid.rows))));
      const miniCellAt = (event) => {
        const node = miniRef.current;
        if (node === null || node === undefined) return { col: 0, row: 0 };
        const rect = node.getBoundingClientRect();
        const col = Math.floor((event.clientX - rect.left) / miniCellW);
        const row = Math.floor((event.clientY - rect.top) / miniCellH);
        return {
          col: Math.min(grid.cols - 1, Math.max(0, col)),
          row: Math.min(grid.rows - 1, Math.max(0, row)),
        };
      };
      const placingClash = placing !== null && Object.values(resolvedLayouts).some((item) => rectClash(item, placing));
      const startPlacement = (event) => {
        if (pending === null || event.button !== 0) return;
        if (!nodeById.has(pending.nodeId)) return;
        event.preventDefault();
        event.stopPropagation();
        const occupied = Object.values(resolvedLayouts);
        const start = miniCellAt(event);
        const startRect = { col: start.col, row: start.row, colSpan: 1, rowSpan: 1 };
        if (occupied.some((item) => rectClash(item, startRect))) {
          setPlacementNotice("该格子已被占用，不能放置");
          return;
        }
        setPlacementNotice("");
        let current = { col: start.col, row: start.row, colSpan: 1, rowSpan: 1 };
        setPlacing(current);
        const onMove = (moveEvent) => {
          const cell = miniCellAt(moveEvent);
          current = {
            col: Math.min(start.col, cell.col),
            row: Math.min(start.row, cell.row),
            colSpan: Math.abs(cell.col - start.col) + 1,
            rowSpan: Math.abs(cell.row - start.row) + 1,
          };
          setPlacing(current);
        };
        const onUp = () => {
          window.removeEventListener("pointermove", onMove);
          window.removeEventListener("pointerup", onUp);
          window.removeEventListener("pointercancel", onUp);
          document.body.style.userSelect = "";
          const nowOccupied = Object.values(resolveLayouts(docRef.current.widgets, grid));
          if (nowOccupied.some((item) => rectClash(item, current))) {
            setPlacing(null);
            setPlacementNotice("选区包含已占用位置，请重新框选");
            return;
          }
          setPlacing(current);
          setPlacementNotice("");
        };
        document.body.style.userSelect = "none";
        window.addEventListener("pointermove", onMove);
        window.addEventListener("pointerup", onUp);
        window.addEventListener("pointercancel", onUp);
      };
      const confirmPlacement = () => {
        if (pending === null || placing === null || placingClash) return;
        const occupied = Object.values(resolveLayouts(docRef.current.widgets, grid));
        if (occupied.some((item) => rectClash(item, placing))) {
          setPlacementNotice("选区包含已占用位置，请重新框选");
          setPlacing(null);
          return;
        }
          const nextWidget = {
            id: "w-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6),
            nodeId: pending.nodeId,
            port: typeof pending.port === "string" ? pending.port : "",
            layout: placing,
            config: {},
            locked: false,
          };
          applyDocument({ ...docRef.current, widgets: docRef.current.widgets.concat([nextWidget]) }, { history: true, save: true });
          setNotice("已插入节点：" + monitorFlowNodeTitle(nodeById.get(pending.nodeId)));
          setPlacementNotice("");
          if (typeof props.onPlaced === "function") props.onPlaced();
      };
      const dropPaletteNode = (event) => {
        event.preventDefault();
        event.stopPropagation();
        let type = "";
        try {
          type = String(event.dataTransfer?.getData("application/x-dsh-flow-type") ?? "");
        } catch {
          type = "";
        }
        if (type === "" || FLOW_CATALOG[type] === undefined || FLOW_CATALOG[type].config === true) return;
        if (typeof props.onAddPaletteNode !== "function") return;
        const nodeId = props.onAddPaletteNode(type);
        if (typeof nodeId !== "string" || nodeId === "") return;
        const defaults = MONITOR_DASH_DEFAULT_SPANS[type] ?? { colSpan: 4, rowSpan: 4 };
        const width = Math.min(grid.cols, defaults.colSpan);
        const height = Math.min(grid.rows, defaults.rowSpan);
        const cell = cellAt(event);
        let rect = clampMonitorDashboardPlacement({ col: cell.col, row: cell.row, colSpan: width, rowSpan: height }, grid.cols, grid.rows);
        const occupied = Object.values(resolveLayouts(docRef.current.widgets, grid));
        if (occupied.some((item) => rectClash(item, rect))) {
          rect = findSpot(occupied, grid.cols, grid.rows, width, height);
        }
        if (occupied.some((item) => rectClash(item, rect))) {
          setNotice("网格空间不足，请先增大行列或移除部分卡片");
          return;
        }
        const createdNode = flow.flow.nodes.find((item) => item.id === nodeId);
        const port = MONITOR_DASH_EMBED_TYPES[type] === true ? "" : (createdNode === undefined ? "" : (flowNodeOutputs(createdNode)[0]?.id ?? ""));
        const widget = {
          id: "w-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6),
          nodeId: nodeId,
          port: port,
          layout: rect,
          config: {},
          locked: false,
        };
        applyDocument({ ...docRef.current, widgets: docRef.current.widgets.concat([widget]) }, { history: true, save: true });
        setNotice("已从节点库拖入：" + (FLOW_CATALOG[type]?.label ?? type));
      };
      const width = grid.cols * MONITOR_DASHBOARD_CELL_WIDTH;
      const height = grid.rows * MONITOR_DASHBOARD_CELL_HEIGHT;
      const renderWidgetCard = (widget) => {
        const node = nodeById.get(widget.nodeId);
        if (node === undefined) return null;
        const rect = resolvedLayouts[widget.id];
        const state = result.values?.[node.id];
        const history = Array.isArray(result.nodeHistories?.[node.id]) ? result.nodeHistories[node.id] : [];
        const embedded = MONITOR_DASH_EMBED_TYPES[node.type] === true;
        const variableSymbol = node.type === "variable"
          ? imageSymbols.find((item) => item.id === String(node.config?.symbolId ?? ""))
          : undefined;
        const symbol = embedded
          ? { id: node.id, name: monitorFlowNodeTitle(node), scalarKind: "u32", addressHex: FLOW_CATALOG[node.type]?.label ?? node.type, typeName: state?.type ?? node.type, selectable: false }
          : (variableSymbol ?? { id: "node:" + node.id, name: monitorFlowNodeTitle(node), scalarKind: state?.type === "bool" ? "bool" : "u32", addressHex: "节点", typeName: state?.type ?? "number", selectable: false });
        const latestForCard = { values: { [symbol.id]: state } };
        const numbers = history.slice();
        const readOnly = !embedded && (variableSymbol === undefined || variableSymbol.selectable !== true);
        const embeddedNode = embedded
          ? e(MonitorEmbeddedNodeView, { node: node, state: state, result: result, symbols: symbols, samples: samples })
          : null;
        return e(MonitorDashCard, {
          key: widget.id,
          symbol: symbol,
          latest: latestForCard,
          numbers: numbers,
          config: widget.config ?? {},
          monitor: props.monitor ?? null,
          layout: rect,
          grid: grid,
          title: monitorFlowNodeTitle(node),
          embedded: embeddedNode,
          readOnly: readOnly,
          locked: widget.locked === true,
          onLayoutStart: pushUndo,
          onLayout: (next) => updateWidgetLayout(widget.id, next),
          onConfig: (next) => updateWidgetConfig(widget.id, next),
          onContextMenu: (event) => {
            event.preventDefault();
            event.stopPropagation();
            setCardMenu({ x: event.clientX, y: event.clientY, widgetId: widget.id });
          },
        });
      };
      const propWidget = propWidgetId === "" ? null : doc.widgets.find((widget) => widget.id === propWidgetId) ?? null;
      const propNode = propWidget === null ? null : nodeById.get(propWidget.nodeId) ?? null;
      const cardMenuItem = (label, disabled, run) => e("button", {
        type: "button",
        className: "d32-dash-menu-item",
        disabled: disabled === true,
        onClick: () => { if (disabled !== true) run(); },
        style: { display: "block", width: "100%", textAlign: "left", padding: "6px 10px", background: "transparent", border: "none", color: disabled === true ? "var(--d32-text-3)" : "var(--d32-text)", cursor: disabled === true ? "default" : "pointer", fontSize: "12px" },
      }, label);
      return e(
        "div",
        { className: "d32-monitor-dashboard", style: { flex: "1 1 auto", overflow: "hidden", padding: "0", display: "flex", flexDirection: "column", minHeight: "0" } },
        e(
          "div",
          { className: "d32-dash-toolbar", style: { flex: "0 0 auto", display: "flex", alignItems: "center", flexWrap: "wrap", gap: "6px", padding: "8px 12px", borderBottom: "1px solid var(--d32-border)", color: "var(--d32-text-3)", fontSize: "11px" } },
          pending !== null
            ? e("span", { style: { color: "var(--d32-accent)", fontWeight: "600" } }, "在缩略网格中框选放置位置，Esc 取消")
            : e("span", null, notice !== "" ? notice : "右键流程节点 → 插入到仪表盘；拖动卡片标题/右下角调整；右键卡片更多操作"),
          e("span", { style: { flex: "1 1 auto" } }),
          e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, title: "撤销仪表盘操作 (Ctrl+Z)", disabled: undoRef.current.length === 0, onClick: undo }, "撤销"),
          e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, title: "重做仪表盘操作 (Ctrl+Y)", disabled: redoRef.current.length === 0, onClick: redo }, "重做"),
          e("label", { title: "仪表盘列数", style: { display: "flex", alignItems: "center", gap: "4px" } },
            "列",
            e("input", { type: "number", min: 4, max: 32, value: grid.cols, style: { width: "48px" }, onChange: (event) => changeGrid(event.target.value, grid.rows) }),
          ),
          e("label", { title: "仪表盘行数", style: { display: "flex", alignItems: "center", gap: "4px" } },
            "行",
            e("input", { type: "number", min: 4, max: 32, value: grid.rows, style: { width: "48px" }, onChange: (event) => changeGrid(grid.cols, event.target.value) }),
          ),
          e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, onClick: resetLayout }, "重置布局"),
          e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, onClick: () => { if (importInputRef.current !== null) importInputRef.current.click(); } }, "导入"),
          e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, onClick: exportDashboard }, "导出"),
          e("input", { type: "file", accept: ".json,application/json", style: { display: "none" }, ref: importInputRef, onChange: importDashboard }),
        ),
        conflict !== ""
          ? e("div", { style: { flex: "0 0 auto", padding: "8px 12px 0" } }, e(MonitorConflictBanner, {
              flow: { conflict: conflict, reloadConflict: reloadDashboardConflict, keepConflict: keepDashboardConflict },
            }))
          : null,
        e(
          "div",
          { className: "d32-dash-scroll", style: { flex: "1 1 auto", minHeight: "0", overflow: "auto", padding: "16px" }, onClick: () => { if (cardMenu !== null) setCardMenu(null); } },
          e(
            "div",
            {
              className: "d32-dash-grid",
              ref: surfaceRef,
              onDragOver: (event) => {
                try {
                  if (Array.from(event.dataTransfer?.types ?? []).includes("application/x-dsh-flow-type")) {
                    event.preventDefault();
                    event.dataTransfer.dropEffect = "copy";
                  }
                } catch { /* 忽略 */ }
              },
              onDrop: dropPaletteNode,
              style: {
                position: "relative",
                width: width + "px",
                height: height + "px",
                display: "grid",
                gridTemplateColumns: "repeat(" + grid.cols + ", " + MONITOR_DASHBOARD_CELL_WIDTH + "px)",
                gridTemplateRows: "repeat(" + grid.rows + ", " + MONITOR_DASHBOARD_CELL_HEIGHT + "px)",
                boxSizing: "content-box",
                border: "1px solid var(--d32-border)",
                backgroundImage: "linear-gradient(to right, rgba(255,255,255,0.07) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.07) 1px, transparent 1px)",
                backgroundSize: MONITOR_DASHBOARD_CELL_WIDTH + "px " + MONITOR_DASHBOARD_CELL_HEIGHT + "px",
              },
            },
            visibleWidgets.map(renderWidgetCard),
            visibleWidgets.length === 0
              ? e("div", { className: "d32-monitor-dashboard-empty", style: { position: "absolute", inset: "0", display: "flex", alignItems: "center", justifyContent: "center", color: "var(--d32-text-3)", pointerEvents: "none", fontSize: "12px", textAlign: "center", padding: "16px" } },
                  "仪表盘为空：在流程中右键任意数据/显示节点，选择「插入到仪表盘」并框选放置区域。")
              : null,
          ),
        ),
        pending === null ? null : e(
          "div",
          {
            className: "d32-dash-place-modal",
            style: { position: "fixed", inset: "0", zIndex: 6000, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.55)" },
            onPointerDown: (event) => {
              if (event.target !== event.currentTarget) return;
              setPlacing(null);
              setPlacementNotice("");
              if (typeof props.onCancelPlacement === "function") props.onCancelPlacement();
            },
          },
          e(
            "div",
            {
              className: "d32-dash-place-dialog",
              style: { padding: "14px", background: "var(--d32-panel)", border: "1px solid var(--d32-border)", borderRadius: "4px", boxShadow: "0 12px 32px rgba(0,0,0,0.5)", color: "var(--d32-text)", fontSize: "12px", maxWidth: "calc(100vw - 40px)", maxHeight: "calc(100vh - 40px)", overflow: "auto" },
            },
            e(
              "div",
              { style: { display: "flex", alignItems: "center", gap: "8px", marginBottom: "10px" } },
              e("strong", { style: { flex: "1 1 auto" } }, "插入到仪表盘 · " + monitorFlowNodeTitle(nodeById.get(pending.nodeId))),
            ),
            e("div", { style: { marginBottom: "8px", color: "var(--d32-text-3)", fontSize: "11px" } }, "拖动框选空闲格子；灰色区域已被占用，确认后插入"),
            e(
              "div",
              {
                className: "d32-dash-mini-grid",
                ref: miniRef,
                onPointerDown: startPlacement,
                style: {
                  position: "relative",
                  width: grid.cols * miniCellW + "px",
                  height: grid.rows * miniCellH + "px",
                  boxSizing: "content-box",
                  border: "1px solid var(--d32-border)",
                  cursor: "crosshair",
                  userSelect: "none",
                  backgroundImage: "linear-gradient(to right, rgba(255,255,255,0.08) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.08) 1px, transparent 1px)",
                  backgroundSize: miniCellW + "px " + miniCellH + "px",
                },
              },
              visibleWidgets.map((widget) => {
                const rect = resolvedLayouts[widget.id];
                const node = nodeById.get(widget.nodeId);
                if (rect === undefined || node === undefined) return null;
                const title = monitorFlowNodeTitle(node);
                return e(
                  "div",
                  {
                    key: "mini-occ-" + widget.id,
                    className: "d32-dash-mini-occupied",
                    title: title,
                    style: {
                      position: "absolute",
                      left: rect.col * miniCellW + "px",
                      top: rect.row * miniCellH + "px",
                      width: rect.colSpan * miniCellW + "px",
                      height: rect.rowSpan * miniCellH + "px",
                      boxSizing: "border-box",
                      background: "rgba(130,130,140,0.45)",
                      border: "1px solid rgba(255,255,255,0.35)",
                      overflow: "hidden",
                      padding: "1px 3px",
                      color: "var(--d32-text-2)",
                      fontSize: "9px",
                      lineHeight: "12px",
                      whiteSpace: "nowrap",
                      textOverflow: "ellipsis",
                      pointerEvents: "none",
                    },
                  },
                  title,
                );
              }),
              placing === null ? null : e("div", {
                className: "d32-dash-place-box",
                style: {
                  position: "absolute",
                  left: placing.col * miniCellW + "px",
                  top: placing.row * miniCellH + "px",
                  width: placing.colSpan * miniCellW + "px",
                  height: placing.rowSpan * miniCellH + "px",
                  border: "2px solid " + (placingClash ? "var(--d32-danger, #e06c75)" : "var(--d32-accent)"),
                  background: placingClash ? "rgba(224, 108, 117, 0.25)" : "rgba(79, 140, 255, 0.25)",
                  boxSizing: "border-box",
                  pointerEvents: "none",
                  zIndex: 2,
                },
              }),
            ),
            e(
              "div",
              { style: { marginTop: "8px", minHeight: "16px", color: placementNotice !== "" || placingClash ? "var(--d32-danger, #e06c75)" : "var(--d32-text-3)", fontSize: "11px" } },
              placementNotice !== ""
                ? placementNotice
                : placingClash
                  ? "选区包含已占用位置"
                  : placing === null
                    ? "在缩略网格中拖动框选位置"
                    : "列 " + String(placing.col + 1) + "–" + String(placing.col + placing.colSpan) + " · 行 " + String(placing.row + 1) + "–" + String(placing.row + placing.rowSpan) + " · " + String(placing.colSpan) + "×" + String(placing.rowSpan),
            ),
            e(
              "div",
              { style: { display: "flex", justifyContent: "flex-end", gap: "6px", marginTop: "10px" } },
              e("button", {
                type: "button",
                className: "d32-btn d32-dash-place-confirm",
                style: Object.assign({}, MONITOR_BUTTON, { borderColor: "var(--d32-accent)", color: "var(--d32-text)", fontWeight: 600 }),
                disabled: placing === null || placingClash,
                onClick: confirmPlacement,
              }, "确定"),
              e("button", {
                type: "button",
                className: "d32-btn",
                style: MONITOR_BUTTON,
                onClick: () => {
                  setPlacing(null);
                  setPlacementNotice("");
                  if (typeof props.onCancelPlacement === "function") props.onCancelPlacement();
                },
              }, "取消"),
            ),
          ),
        ),
        cardMenu === null ? null : e(
          "div",
          { className: "d32-dash-card-menu", style: { position: "fixed", left: Math.min(cardMenu.x, Math.max(0, window.innerWidth - 170)) + "px", top: Math.min(cardMenu.y, Math.max(0, window.innerHeight - 180)) + "px", zIndex: 85, minWidth: "150px", padding: "4px", background: "var(--d32-panel)", border: "1px solid var(--d32-border)", borderRadius: "3px", boxShadow: "0 6px 18px rgba(0,0,0,0.35)" } },
          cardMenuItem("编辑属性", false, () => { setPropWidgetId(cardMenu.widgetId); setCardMenu(null); }),
          cardMenuItem("复制卡片", false, () => duplicateWidget(cardMenu.widgetId)),
          cardMenuItem(doc.widgets.find((widget) => widget.id === cardMenu.widgetId)?.locked === true ? "解锁卡片" : "锁定卡片", false, () => {
            const target = docRef.current.widgets.find((widget) => widget.id === cardMenu.widgetId);
            if (target !== undefined) updateWidgetPatch(target.id, { locked: target.locked !== true });
            setCardMenu(null);
          }),
          cardMenuItem("从仪表盘移除", false, () => removeWidget(cardMenu.widgetId)),
        ),
        propWidget === null ? null : e(
          "div",
          { className: "d32-dash-prop-panel", style: { position: "fixed", right: "12px", top: "110px", width: "210px", zIndex: 84, padding: "10px", background: "var(--d32-panel)", border: "1px solid var(--d32-border)", borderRadius: "3px", boxShadow: "0 8px 24px rgba(0,0,0,0.4)", fontSize: "11px", color: "var(--d32-text-2)" } },
          e("div", { style: { display: "flex", alignItems: "center", marginBottom: "8px" } },
            e("strong", { style: { flex: "1 1 auto", color: "var(--d32-text)" } }, "卡片属性"),
            e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, onClick: () => setPropWidgetId("") }, "关闭"),
          ),
          e("div", { style: { marginBottom: "6px" } }, "节点：" + monitorFlowNodeTitle(propNode)),
          e("div", { style: { marginBottom: "6px" } }, "类型：" + (MONITOR_DASH_EMBED_TYPES[propNode?.type] === true ? FLOW_CATALOG[propNode.type]?.label : (propWidget.config?.widget ?? "value"))),
          e("div", { style: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: "4px", marginBottom: "6px" } },
            e("label", null, "列", e("input", { type: "number", min: 1, max: grid.cols, value: resolvedLayouts[propWidget.id]?.col + 1 ?? 1, style: { width: "56px" }, onChange: (event) => { const rect = resolvedLayouts[propWidget.id]; if (rect) updateWidgetLayout(propWidget.id, { ...rect, col: Number(event.target.value) - 1 }); } })),
            e("label", null, "行", e("input", { type: "number", min: 1, max: grid.rows, value: resolvedLayouts[propWidget.id]?.row + 1 ?? 1, style: { width: "56px" }, onChange: (event) => { const rect = resolvedLayouts[propWidget.id]; if (rect) updateWidgetLayout(propWidget.id, { ...rect, row: Number(event.target.value) - 1 }); } })),
            e("label", null, "宽", e("input", { type: "number", min: 1, max: grid.cols, value: resolvedLayouts[propWidget.id]?.colSpan ?? 1, style: { width: "56px" }, onChange: (event) => { const rect = resolvedLayouts[propWidget.id]; if (rect) updateWidgetLayout(propWidget.id, { ...rect, colSpan: Number(event.target.value) }); } })),
            e("label", null, "高", e("input", { type: "number", min: 1, max: grid.rows, value: resolvedLayouts[propWidget.id]?.rowSpan ?? 1, style: { width: "56px" }, onChange: (event) => { const rect = resolvedLayouts[propWidget.id]; if (rect) updateWidgetLayout(propWidget.id, { ...rect, rowSpan: Number(event.target.value) }); } })),
          ),
          e("div", { style: { display: "flex", gap: "6px" } },
            e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, onClick: () => updateWidgetPatch(propWidget.id, { locked: propWidget.locked !== true }) }, propWidget.locked === true ? "解锁" : "锁定"),
            e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, onClick: () => duplicateWidget(propWidget.id) }, "复制"),
            e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, onClick: () => removeWidget(propWidget.id) }, "移除"),
          ),
        ),
      );
    }

function MonitorDashboardPlaceModal(props) {
  const projectDir = typeof props.projectDir === "string" ? props.projectDir : "";
  const flow = props.flow !== null && typeof props.flow === "object" ? props.flow : { nodes: [], edges: [] };
  const flowNodes = Array.isArray(flow.nodes) ? flow.nodes : [];
  const nodeById = new Map(flowNodes.map((node) => [node.id, node]));
  const pending = props.pending !== null && typeof props.pending === "object" && typeof props.pending.nodeId === "string" ? props.pending : null;
  const initialDocument = () => {
    const local = readMonitorDashboardDocument(projectDir);
    if (local !== null) return local;
    const migrated = migrateLegacyMonitorDashboard(projectDir, flow);
    return migrated !== null ? migrated : { version: 2, grid: { cols: 12, rows: 8 }, widgets: [] };
  };
  const [doc, setDoc] = useState(initialDocument);
  const docRef = React.useRef(doc);
  docRef.current = doc;
  const [placing, setPlacing] = useState(null);
  const [placementNotice, setPlacementNotice] = useState("");
  const miniRef = React.useRef(null);
  const rectClash = (left, right) => (
    left.col < right.col + right.colSpan && left.col + left.colSpan > right.col
    && left.row < right.row + right.rowSpan && left.row + left.rowSpan > right.row
  );
  const findSpot = (occupied, cols, rows, width, height) => {
    for (let row = 0; row <= rows - height; row += 1) {
      for (let col = 0; col <= cols - width; col += 1) {
        let clash = false;
        for (const item of occupied) {
          if (rectClash(item, { col: col, row: row, colSpan: width, rowSpan: height })) {
            clash = true;
            break;
          }
        }
        if (!clash) return { col: col, row: row, colSpan: width, rowSpan: height };
      }
    }
    return { col: 0, row: 0, colSpan: Math.min(width, cols), rowSpan: Math.min(height, rows) };
  };
  const resolveLayouts = (widgets, grid) => {
    const map = {};
    const occupied = [];
    for (const widget of widgets) {
      if (!nodeById.has(widget.nodeId)) continue;
      const node = nodeById.get(widget.nodeId);
      const defaults = MONITOR_DASH_DEFAULT_SPANS[node.type] ?? { colSpan: 4, rowSpan: 4 };
      let rect;
      if (widget.layout !== null && widget.layout !== undefined) {
        rect = clampMonitorDashboardPlacement(widget.layout, grid.cols, grid.rows);
        if (occupied.some((item) => rectClash(item, rect))) {
          rect = findSpot(occupied, grid.cols, grid.rows, rect.colSpan, rect.rowSpan);
        }
      } else {
        rect = findSpot(occupied, grid.cols, grid.rows, Math.min(grid.cols, defaults.colSpan), Math.min(grid.rows, defaults.rowSpan));
      }
      map[widget.id] = rect;
      occupied.push(rect);
    }
    return map;
  };
  const grid = doc.grid;
  const visibleWidgets = doc.widgets.filter((widget) => nodeById.has(widget.nodeId));
  const resolvedLayouts = resolveLayouts(visibleWidgets, grid);
  const miniCellW = Math.max(10, Math.min(26, Math.floor(560 / Math.max(1, grid.cols))));
  const miniCellH = Math.max(9, Math.min(22, Math.floor(360 / Math.max(1, grid.rows))));
  const cancel = () => {
    setPlacing(null);
    setPlacementNotice("");
    if (typeof props.onCancel === "function") props.onCancel();
  };
  const miniCellAt = (event) => {
    const node = miniRef.current;
    if (node === null || node === undefined) return { col: 0, row: 0 };
    const rect = node.getBoundingClientRect();
    const col = Math.floor((event.clientX - rect.left) / miniCellW);
    const row = Math.floor((event.clientY - rect.top) / miniCellH);
    return {
      col: Math.min(grid.cols - 1, Math.max(0, col)),
      row: Math.min(grid.rows - 1, Math.max(0, row)),
    };
  };
  useEffect(() => {
    if (pending === null) return undefined;
    setPlacing(null);
    setPlacementNotice("");
    const onKey = (event) => {
      if (event.key === "Escape") cancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [pending?.nodeId, pending?.port, projectDir]);
  useEffect(() => {
    let cancelled = false;
    try {
      if (typeof callApi === "function") {
        Promise.resolve(callApi("GET", "monitor/dashboard?projectDir=" + encodeURIComponent(projectDir))).then((response) => {
          if (cancelled || response === null || response === undefined || response.ok !== true) return;
          const value = response.value ?? {};
          if (value.exists !== true || value.document === null || value.document === undefined) return;
          const dashboard = value.document.dashboard ?? value.document;
          const remote = {
            version: 2,
            grid: clampMonitorDashboardGridSize(dashboard?.grid?.cols, dashboard?.grid?.rows),
            widgets: normalizeMonitorDashboardWidgets(dashboard?.widgets ?? []),
          };
          docRef.current = remote;
          setDoc(remote);
          writeMonitorDashboardDocument(projectDir, remote);
        }).catch(() => {});
      }
    } catch { /* 后端不可用时使用本机文档 */ }
    return () => { cancelled = true; };
  }, [projectDir]);
  const placingClash = placing !== null && Object.values(resolvedLayouts).some((item) => rectClash(item, placing));
  const startPlacement = (event) => {
    if (pending === null || event.button !== 0) return;
    if (!nodeById.has(pending.nodeId)) return;
    event.preventDefault();
    event.stopPropagation();
    const occupied = Object.values(resolveLayouts(docRef.current.widgets, grid));
    const start = miniCellAt(event);
    const startRect = { col: start.col, row: start.row, colSpan: 1, rowSpan: 1 };
    if (occupied.some((item) => rectClash(item, startRect))) {
      setPlacementNotice("该格子已被占用，不能放置");
      return;
    }
    setPlacementNotice("");
    let current = { col: start.col, row: start.row, colSpan: 1, rowSpan: 1 };
    setPlacing(current);
    const onMove = (moveEvent) => {
      const cell = miniCellAt(moveEvent);
      current = {
        col: Math.min(start.col, cell.col),
        row: Math.min(start.row, cell.row),
        colSpan: Math.abs(cell.col - start.col) + 1,
        rowSpan: Math.abs(cell.row - start.row) + 1,
      };
      setPlacing(current);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.style.userSelect = "";
      const nowOccupied = Object.values(resolveLayouts(docRef.current.widgets, grid));
      if (nowOccupied.some((item) => rectClash(item, current))) {
        setPlacing(null);
        setPlacementNotice("选区包含已占用位置，请重新框选");
        return;
      }
      setPlacing(current);
      setPlacementNotice("");
    };
    document.body.style.userSelect = "none";
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };
  const confirmPlacement = () => {
    if (pending === null || placing === null || placingClash) return;
    const occupied = Object.values(resolveLayouts(docRef.current.widgets, grid));
    if (occupied.some((item) => rectClash(item, placing))) {
      setPlacementNotice("选区包含已占用位置，请重新框选");
      setPlacing(null);
      return;
    }
      const nextWidget = {
        id: "w-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 6),
        nodeId: pending.nodeId,
        port: typeof pending.port === "string" ? pending.port : "",
        layout: placing,
        config: {},
        locked: false,
      };
      const nextDoc = {
        version: 2,
        grid: grid,
        widgets: normalizeMonitorDashboardWidgets(docRef.current.widgets.concat([nextWidget])),
      };
      docRef.current = nextDoc;
      setDoc(nextDoc);
      writeMonitorDashboardDocument(projectDir, nextDoc);
      try {
        if (typeof callApi === "function") {
          Promise.resolve(callApi("POST", "monitor/dashboard", {
            projectDir: projectDir,
            dashboard: { grid: nextDoc.grid, widgets: nextDoc.widgets },
          })).catch(() => {});
        }
      } catch { /* 工程文件写入失败时仍保留本机布局 */ }
      setPlacementNotice("");
      if (typeof props.onInserted === "function") props.onInserted(monitorFlowNodeTitle(nodeById.get(pending.nodeId)));
      if (typeof props.onDone === "function") props.onDone();
  };
  if (pending === null) return null;
  return e(
    "div",
    {
      className: "d32-dash-place-modal",
      style: { position: "fixed", inset: "0", zIndex: 6000, display: "flex", alignItems: "center", justifyContent: "center", background: "rgba(0,0,0,0.55)" },
      onPointerDown: (event) => { if (event.target === event.currentTarget) cancel(); },
    },
    e(
      "div",
      {
        className: "d32-dash-place-dialog",
        style: { padding: "14px", background: "var(--d32-panel)", border: "1px solid var(--d32-border)", borderRadius: "4px", boxShadow: "0 12px 32px rgba(0,0,0,0.5)", color: "var(--d32-text)", fontSize: "12px", maxWidth: "calc(100vw - 40px)", maxHeight: "calc(100vh - 40px)", overflow: "auto" },
      },
      e(
        "div",
        { style: { display: "flex", alignItems: "center", gap: "8px", marginBottom: "10px" } },
        e("strong", { style: { flex: "1 1 auto" } }, "插入到仪表盘 · " + monitorFlowNodeTitle(nodeById.get(pending.nodeId))),
      ),
      e("div", { style: { marginBottom: "8px", color: "var(--d32-text-3)", fontSize: "11px" } }, "拖动框选空闲格子；灰色区域已被占用，确认后插入"),
      e(
        "div",
        {
          className: "d32-dash-mini-grid",
          ref: miniRef,
          onPointerDown: startPlacement,
          style: {
            position: "relative",
            width: grid.cols * miniCellW + "px",
            height: grid.rows * miniCellH + "px",
            boxSizing: "content-box",
            border: "1px solid var(--d32-border)",
            cursor: "crosshair",
            userSelect: "none",
            backgroundImage: "linear-gradient(to right, rgba(255,255,255,0.08) 1px, transparent 1px), linear-gradient(to bottom, rgba(255,255,255,0.08) 1px, transparent 1px)",
            backgroundSize: miniCellW + "px " + miniCellH + "px",
          },
        },
        visibleWidgets.map((widget) => {
          const rect = resolvedLayouts[widget.id];
          const node = nodeById.get(widget.nodeId);
          if (rect === undefined || node === undefined) return null;
          const title = monitorFlowNodeTitle(node);
          return e(
            "div",
            {
              key: "mini-occ-" + widget.id,
              className: "d32-dash-mini-occupied",
              title: title,
              style: {
                position: "absolute",
                left: rect.col * miniCellW + "px",
                top: rect.row * miniCellH + "px",
                width: rect.colSpan * miniCellW + "px",
                height: rect.rowSpan * miniCellH + "px",
                boxSizing: "border-box",
                background: "rgba(130,130,140,0.45)",
                border: "1px solid rgba(255,255,255,0.35)",
                overflow: "hidden",
                padding: "1px 3px",
                color: "var(--d32-text-2)",
                fontSize: "9px",
                lineHeight: "12px",
                whiteSpace: "nowrap",
                textOverflow: "ellipsis",
                pointerEvents: "none",
              },
            },
            title,
          );
        }),
        placing === null ? null : e("div", {
          className: "d32-dash-place-box",
          style: {
            position: "absolute",
            left: placing.col * miniCellW + "px",
            top: placing.row * miniCellH + "px",
            width: placing.colSpan * miniCellW + "px",
            height: placing.rowSpan * miniCellH + "px",
            border: "2px solid " + (placingClash ? "var(--d32-danger, #e06c75)" : "var(--d32-accent)"),
            background: placingClash ? "rgba(224, 108, 117, 0.25)" : "rgba(79, 140, 255, 0.25)",
            boxSizing: "border-box",
            pointerEvents: "none",
            zIndex: 2,
          },
        }),
      ),
      e(
        "div",
        { style: { marginTop: "8px", minHeight: "16px", color: placementNotice !== "" || placingClash ? "var(--d32-danger, #e06c75)" : "var(--d32-text-3)", fontSize: "11px" } },
        placementNotice !== ""
          ? placementNotice
          : placingClash
            ? "选区包含已占用位置"
            : placing === null
              ? "在缩略网格中拖动框选位置"
              : "列 " + String(placing.col + 1) + "–" + String(placing.col + placing.colSpan) + " · 行 " + String(placing.row + 1) + "–" + String(placing.row + placing.rowSpan) + " · " + String(placing.colSpan) + "×" + String(placing.rowSpan),
      ),
      e(
        "div",
        { style: { display: "flex", justifyContent: "flex-end", gap: "6px", marginTop: "10px" } },
        e("button", {
          type: "button",
          className: "d32-btn d32-dash-place-confirm",
          style: Object.assign({}, MONITOR_BUTTON, { borderColor: "var(--d32-accent)", color: "var(--d32-text)", fontWeight: 600 }),
          disabled: placing === null || placingClash,
          onClick: confirmPlacement,
        }, "确定"),
        e("button", { type: "button", className: "d32-btn", style: MONITOR_BUTTON, onClick: cancel }, "取消"),
      ),
    ),
  );
}

function MonitorPage(props) {
      const monitor = props.monitor;
      const flow = props.flow;
      const image = monitor.image ?? null;
      const recording = props.recording ?? null;
      const channelRuntime = props.channelRuntime ?? null;
      const replay = recording !== null ? recording.replay : null;
      const viewMode = typeof props.viewMode === "string" ? props.viewMode : "flow";
      const setViewMode = typeof props.setViewMode === "function" ? props.setViewMode : () => {};
      const dashboardProjectDir = typeof monitor.projectDir === "string" ? monitor.projectDir : "";
      const [dashboardPending, setDashboardPending] = useState(null);
      useEffect(() => {
        if (viewMode !== "dashboard") setDashboardPending(null);
      }, [viewMode]);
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
      const channelSourceNodes = flow.flow.nodes.filter((node) => FLOW_CHANNEL_TYPES.indexOf(node.type) >= 0);
      const channelActive = channelRuntime !== null && channelRuntime.running === true && channelRuntime.paused !== true;
      const channelDataVersion = channelRuntime !== null && channelRuntime.data !== null && typeof channelRuntime.data === "object"
        ? channelRuntime.data.version
        : 0;
      const evalSamples = React.useMemo(() => {
        const base = displaySamples.slice(-FLOW_HISTORY_LIMIT);
        if (replay !== null || !channelActive || channelRuntime === null || channelRuntime.data === null || typeof channelRuntime.data !== "object") return base;
        if (channelSourceNodes.length === 0) return base;
        const hasVariables = flow.flow.nodes.some((node) => node.type === "variable");
        return flowMergeChannelSamples(base, channelRuntime.data.rowsByNode, channelSourceNodes, hasVariables && base.length > 0);
      }, [displaySamples, replay, channelActive, channelDataVersion, flow.flow.nodes]);
      const result = React.useMemo(
        () => evaluateFlow(
          flow.flow,
          evalSamples,
          replay !== null && replayImage !== null ? replayImage : image,
        ),
        [flow.flow, evalSamples, image, replay, replayImage],
      );
      const [pending, setPending] = useState(null);
      const pendingRef = React.useRef(null);
      const worldRef = React.useRef(null);
      const canvasRef = React.useRef(null);
      const fileInputRef = React.useRef(null);
      const [notice, setNotice] = useState("");
      const [view, setView] = useState({ x: 0, y: 0, scale: 1 });
      const [panning, setPanning] = useState(false);
      const [flowDropActive, setFlowDropActive] = useState(false);
      const [multiSelected, setMultiSelected] = useState([]);
      const [marquee, setMarquee] = useState(null);
      const [canvasSize, setCanvasSize] = useState({ width: 900, height: 520 });
      const [flowMenu, setFlowMenu] = useState(null);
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
      const flowPaletteDragOver = (event) => {
        try {
          if (!Array.from(event.dataTransfer?.types ?? []).includes("application/x-dsh-flow-type")) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          setFlowDropActive(true);
        } catch { /* 忽略 */ }
      };
      const flowPaletteDrop = (event) => {
        event.preventDefault();
        event.stopPropagation();
        setFlowDropActive(false);
        let type = "";
        try {
          type = String(event.dataTransfer?.getData("application/x-dsh-flow-type") ?? "");
          if (type === "") type = String(event.dataTransfer?.getData("text/plain") ?? "");
        } catch {
          type = "";
        }
        if (type === "" || FLOW_CATALOG[type] === undefined) return;
        const world = toWorld(event.clientX, event.clientY);
        flow.addNode(type, undefined, world);
        setNotice("");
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
      useEffect(() => {
        if (flowMenu === null) return undefined;
        const close = () => setFlowMenu(null);
        const onKey = (event) => {
          if (event.key === "Escape") setFlowMenu(null);
        };
        window.addEventListener("pointerdown", close);
        window.addEventListener("keydown", onKey);
        return () => {
          window.removeEventListener("pointerdown", close);
          window.removeEventListener("keydown", onKey);
        };
      }, [flowMenu]);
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
          /* 节点与连线同样响应滚轮缩放；仅跳过面板控件，避免与输入控件滚动冲突。 */
          if (target !== null && target !== undefined && target.closest !== undefined
            && target.closest("button, input, select, textarea") !== null) return;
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
      const finalX = Math.round(latest.x / FLOW_SNAP_GRID) * FLOW_SNAP_GRID;
      const finalY = Math.round(latest.y / FLOW_SNAP_GRID) * FLOW_SNAP_GRID;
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
        : state === "paused" ? "已暂停"
        : channelRuntime !== null && channelRuntime.running === true
        ? (channelRuntime.paused === true ? "已暂停" : "运行中（通道）")
        : (triggerStatus !== null && triggerStatus.timedOut === true ? "触发超时" : "未开始");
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
      const contextNode = flowMenu !== null && typeof flowMenu.nodeId === "string" && flowMenu.nodeId !== ""
        ? nodeById.get(flowMenu.nodeId)
        : undefined;
      const contextSymbolId = contextNode !== undefined && contextNode.type === "variable"
        ? String(contextNode.config?.symbolId ?? "")
        : "";
      const contextPort = contextNode === undefined ? null : monitorDashboardPortConfig(contextNode);
      const contextVariableSampled = contextNode === undefined || contextNode.type !== "variable" || (contextSymbolId !== "" && sourceSymbols.some((symbol) => symbol.id === contextSymbolId));
      const contextInsertHint = contextNode === undefined || contextNode.type !== "variable"
        ? ""
        : (contextSymbolId === "" ? "先选择变量" : (contextVariableSampled ? "" : "变量未采样（先加入变量组）"));
      const contextInsertable = contextNode !== undefined && contextPort !== null && contextVariableSampled;
      const insertDashboardEntry = contextNode !== undefined && contextPort !== null
        ? {
            label: "插入到仪表盘",
            hint: contextInsertable ? "" : contextInsertHint,
            disabled: !contextInsertable,
            run: () => {
              if (!contextInsertable) return;
              setDashboardPending({ nodeId: contextNode.id, port: contextPort.port });
            },
          }
        : null;
      const flowMenuEntries = [
        ...(insertDashboardEntry === null ? [] : [insertDashboardEntry, null]),
        { label: "撤销", hint: "Ctrl+Z", disabled: flow.canUndo !== true, run: () => { if (flow.undo()) setNotice("已撤销"); } },
        { label: "重做", hint: "Ctrl+Y", disabled: flow.canRedo !== true, run: () => { if (flow.redo()) setNotice("已重做"); } },
        null,
        { label: "删除选中", hint: "Delete", disabled: flow.selected === null, run: deleteSelected },
        { label: "清空画布", hint: "", disabled: flow.flow.nodes.length === 0, run: clearCanvas },
        null,
        { label: "导入流程…", hint: "", disabled: false, run: () => { if (fileInputRef.current !== null) fileInputRef.current.click(); } },
        { label: "导出流程 JSON", hint: "", disabled: false, run: exportFlow },
        { label: "导出采样 CSV", hint: "", disabled: monitor.samples.length === 0 || sourceSymbols.length === 0, run: () => exportMonitorCsv(monitor.samples, sourceSymbols) },
      ];
      return e(
        "div",
        { className: "d32-monitor" },
        e(MonitorConflictBanner, { flow: flow }),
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
            " · ",
            flow.saving === true ? "自动保存中…" : flow.dirty === true ? "待自动保存" : "已自动保存",
          ),
        ),
        e("input", { type: "file", accept: ".json,application/json", style: { display: "none" }, ref: fileInputRef, onChange: importFlow }),
        viewMode !== "dashboard" && dashboardPending !== null
          ? e(MonitorDashboardPlaceModal, {
              projectDir: dashboardProjectDir,
              flow: flow.flow,
              pending: dashboardPending,
              onInserted: (title) => setNotice("已插入节点：" + title),
              onDone: () => setDashboardPending(null),
              onCancel: () => setDashboardPending(null),
            })
          : null,
        viewMode === "dashboard"
          ? e(MonitorDashboardView, {
              projectDir: dashboardProjectDir,
              flow: flow.flow,
              result: result,
              symbols: sourceSymbols,
              samples: displaySamples,
              image: replay !== null && replayImage !== null ? replayImage : image,
              monitor: monitor,
              pending: dashboardPending,
              onPlaced: () => setDashboardPending(null),
              onCancelPlacement: () => setDashboardPending(null),
              onAddPaletteNode: (type) => flow.addNode(type),
            })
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
                outline: flowDropActive ? "2px dashed var(--d32-accent)" : undefined,
                outlineOffset: flowDropActive ? "-2px" : undefined,
              },
              onPointerDown: beginPan,
              onDragOver: flowPaletteDragOver,
              onDragLeave: (event) => {
                if (event.currentTarget.contains(event.relatedTarget)) return;
                setFlowDropActive(false);
              },
              onDrop: flowPaletteDrop,
              onContextMenu: (event) => {
                event.preventDefault();
                event.stopPropagation();
                const nodeElement = event.target !== null && event.target !== undefined && event.target.closest !== undefined
                  ? event.target.closest("[data-flow-node]")
                  : null;
                setFlowMenu({
                  x: event.clientX,
                  y: event.clientY,
                  nodeId: nodeElement === null || nodeElement === undefined ? "" : String(nodeElement.getAttribute("data-flow-node") ?? ""),
                });
              },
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
                channelStatus: channelRuntime !== null && channelRuntime.data !== null && typeof channelRuntime.data === "object"
                  && channelRuntime.data.statusByNode !== null && typeof channelRuntime.data.statusByNode === "object"
                  ? channelRuntime.data.statusByNode[node.id] ?? null
                  : null,
                symbolById: symbolById,
                image: displayImage,
                symbols: sourceSymbols,
                samples: displaySamples,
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
        flowMenu === null
          ? null
          : e(
              "div",
              {
                className: "d32-flow-ctx-menu",
                style: {
                  position: "fixed",
                  left: Math.max(4, Math.min(flowMenu.x, (typeof window !== "undefined" ? window.innerWidth : 1024) - 196)) + "px",
                  top: Math.max(4, Math.min(flowMenu.y, (typeof window !== "undefined" ? window.innerHeight : 768) - 280)) + "px",
                  zIndex: 5000,
                  minWidth: "176px",
                  padding: "4px 0",
                  background: "var(--d32-panel, #252526)",
                  border: "1px solid var(--d32-line-2, #3c3c3c)",
                  borderRadius: "4px",
                  boxShadow: "0 6px 20px rgba(0, 0, 0, 0.45)",
                },
                onPointerDown: (event) => event.stopPropagation(),
              },
              flowMenuEntries.map((item, index) => item === null
                ? e("div", { key: "flow-ctx-sep-" + index, style: { height: "1px", margin: "4px 0", background: "var(--d32-line, #3c3c3c)" } })
                : e("button", {
                    key: "flow-ctx-" + item.label,
                    type: "button",
                    disabled: item.disabled === true,
                    title: item.hint === "" ? item.label : item.label + "（" + item.hint + "）",
                    style: {
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      width: "100%",
                      padding: "5px 12px",
                      border: "0",
                      background: "transparent",
                      color: item.disabled === true ? "var(--d32-text-3, #777)" : "var(--d32-text, #ddd)",
                      font: "inherit",
                      fontSize: "12px",
                      textAlign: "left",
                      cursor: item.disabled === true ? "default" : "pointer",
                    },
                    onMouseEnter: (event) => {
                      if (item.disabled !== true) event.currentTarget.style.background = "var(--d32-hover, rgba(255, 255, 255, 0.08))";
                    },
                    onMouseLeave: (event) => {
                      event.currentTarget.style.background = "transparent";
                    },
                    onClick: () => {
                      setFlowMenu(null);
                      item.run();
                    },
                  }, item.label, item.hint === "" ? null : e("span", { style: { marginLeft: "18px", color: "var(--d32-text-3, #888)", fontSize: "11px" } }, item.hint)),
              ),
            ),
      );
    }
