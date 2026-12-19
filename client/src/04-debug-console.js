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
              e("button", {
                type: "button",
                style: Object.assign({}, debugStyles.button, {
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  flex: "0 0 auto",
                  width: "22px",
                  height: "22px",
                  padding: 0,
                }),
                title: "关掉提示",
                onClick: () => setFailToast(null),
              }, icon("close", { style: { fontSize: "12px", lineHeight: 1 } })),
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
                label: () => "DSH Firmware 设置",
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
