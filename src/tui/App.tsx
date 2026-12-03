import React, { useCallback, useEffect, useRef, useState } from "react";
import path from "node:path";
import { Box, Text, useApp, useInput, useStdout } from "ink";
import TextInput from "ink-text-input";
import type { CodingAgent } from "../agents/agent.js";
import type { LuminousConfig } from "../config/index.js";
import { resolveModelConfig } from "../config/index.js";
import type { ApprovalService } from "../session/approvals.js";
import type { ApprovalRequest, SessionBus } from "../session/events.js";
import { SessionStore, RESUME_LIST_LIMIT } from "../session/store.js";
import { deserializeMessages } from "../session/messages.js";
import type { UsageTracker } from "../session/usage.js";
import type { McpRegistry } from "../mcp/registry.js";
import { renderStatus } from "../mcp/render.js";
import { formatTokens } from "../session/usage.js";
import { Chat, countChatLines, type ChatItem } from "./Chat.js";
import { approvalPanel, Panel, panelLines, panelRows, type PanelContent } from "./Panel.js";
import type { MarkdownSegment } from "./markdown.js";
import type { MouseInput } from "./mouse.js";

export interface AppServices {
  bus: SessionBus;
  config: LuminousConfig;
  cwd: string;
  agent: CodingAgent;
  approvals: ApprovalService;
  usage: UsageTracker;
  store: SessionStore;
  mcp: McpRegistry;
  mouse?: MouseInput;
}

const ARROW_SCROLL_LINES = 1;
const WHEEL_SCROLL_LINES = 3;

/** The slash command panel is a small overlay, so cap how tall it can get. */
const PANEL_MAX_ROWS = 12;
/** Command results close themselves; the approval gate waits for a decision. */
const PANEL_AUTO_CLOSE_MS = 5000;

let chatSeq = 0;

export function App({ services }: { services: AppServices }) {
  const { bus, config, cwd, agent, approvals, usage, store, mcp } = services;
  const { exit } = useApp();
  const { stdout } = useStdout();

  const [chatItems, setChatItems] = useState<ChatItem[]>(() =>
    store.chat().map((entry) => ({
      id: ++chatSeq,
      ...entry,
    }))
  );
  const [streamingText, setStreamingText] = useState("");
  const [approvalQueue, setApprovalQueue] = useState<ApprovalRequest[]>([]);
  /** Same queue as a ref, so the event handler can read the head without re-subscribing. */
  const approvalQueueRef = useRef<ApprovalRequest[]>([]);
  const [input, setInput] = useState("");
  const inputRef = useRef("");
  /** Draft parked while an approval gate is up, so its placeholder can show. */
  const draftRef = useRef("");
  const [busy, setBusy] = useState(false);
  const [scrollBack, setScrollBack] = useState(0);
  const [panel, setPanel] = useState<PanelContent | undefined>(undefined);
  const panelRef = useRef<PanelContent | undefined>(undefined);
  const panelTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [, setTick] = useState(0);
  
  const clearPanelTimer = useCallback(() => {
    if (panelTimer.current) {
      clearTimeout(panelTimer.current);
      panelTimer.current = undefined;
    }
  }, []);

  const setInputValue = useCallback((value: string) => {
    inputRef.current = value;
    setInput(value);
  }, []);

  const abortRef = useRef<AbortController | undefined>(undefined);
  const streamingRef = useRef("");
  const toolRows = useRef(new Map<string, number>());
  const scrollMetricsRef = useRef({ totalLines: 0, viewportLines: 20 });

  const scrollByLines = useCallback((delta: number) => {
    setScrollBack((prev) => {
      const { totalLines, viewportLines } = scrollMetricsRef.current;
      const max = Math.max(0, totalLines - viewportLines);
      return Math.max(0, Math.min(max, prev + delta));
    });
  }, []);

  const syncChatToStore = useCallback(
    (items: ChatItem[]) => {
      store.setChat(items.map(({ id, ...rest }) => rest));
    },
    [store]
  );

  /**
   * Opens the panel overlay. Returns the content it opened so late async results
   * can check they still own it. A panel closes after `PANEL_AUTO_CLOSE_MS`
   * unless it is held open for something still pending (a decision, a result).
   */
  const openPanel = useCallback(
    (content: PanelContent) => {
      panelRef.current = content;
      setPanel(content);
      clearPanelTimer();
      if (content.holdOpen) return content;

      panelTimer.current = setTimeout(() => {
        if (panelRef.current !== content) return;
        panelTimer.current = undefined;
        panelRef.current = undefined;
        setPanel(undefined);
      }, PANEL_AUTO_CLOSE_MS);
      return content;
    },
    [clearPanelTimer]
  );

  /**
   * Command results land in the panel and close themselves. `holdOpen` keeps it
   * up until a late result arrives instead.
   */
  const showPanel = useCallback(
    (title: string, lines: MarkdownSegment[][], holdOpen = false) =>
      openPanel({ title, lines, holdOpen }),
    [openPanel]
  );

  /** Fills a panel only if it is still the open one (a late result may arrive after it closed). */
  const fillPanel = useCallback(
    (content: PanelContent, next: PanelContent) => {
      if (panelRef.current !== content) return;
      openPanel(next);
    },
    [openPanel]
  );

  const closePanel = useCallback(() => {
    clearPanelTimer();
    panelRef.current = undefined;
    setPanel(undefined);
  }, [clearPanelTimer]);

  /** The gate stays open until answered, so it is always the panel while pending. */
  const showApprovalPanel = useCallback(
    (request: ApprovalRequest) => openPanel(approvalPanel(request)),
    [openPanel]
  );

  const addChat = useCallback(
    (item: Omit<ChatItem, "id">) => {
      const id = ++chatSeq;
      setChatItems((prev) => {
        const next = [...prev, { ...item, id }];
        syncChatToStore(next);
        return next;
      });
      return id;
    },
    [syncChatToStore]
  );

  const clearStream = useCallback(() => {
    streamingRef.current = "";
    setStreamingText("");
  }, []);

  const flushStream = useCallback(() => {
    const text = streamingRef.current.trim();
    clearStream();
    if (text) addChat({ kind: "assistant", text });
    return text;
  }, [addChat, clearStream]);

  const cancelRun = useCallback((note: string) => {
    abortRef.current?.abort();
    addChat({ kind: "info", text: `(${note})` });
  }, [addChat]);

  useEffect(() => {
    approvals.setAbortHandler(() => cancelRun("denied - send a message to explain and steer"));
  }, [approvals, cancelRun]);

  useEffect(() => clearPanelTimer, [clearPanelTimer]);

  useEffect(() => {
    if (!stdout) return;
    const onResize = () => setTick((t) => t + 1);
    stdout.on("resize", onResize);
    return () => {
      stdout.off("resize", onResize);
    };
  }, [stdout]);

  useEffect(() => {
    const mouse = services.mouse;
    if (!mouse) return;
    return mouse.onWheel((delta) => scrollByLines(delta * WHEEL_SCROLL_LINES));
  }, [services.mouse, scrollByLines]);

  useEffect(() => {
    return bus.on((event) => {
      switch (event.type) {
        case "agent:token": {
          streamingRef.current += event.text;
          setStreamingText(streamingRef.current);
          break;
        }
        case "agent:tool:start": {
          flushStream();
          const rowId = addChat({
            kind: "tool",
            label: event.tool,
            text: event.detail,
            input: event.input,
          });
          toolRows.current.set(event.callId, rowId);
          break;
        }
        case "agent:tool:end": {
          const rowId = toolRows.current.get(event.callId);
          if (rowId !== undefined) {
            toolRows.current.delete(event.callId);
            setChatItems((prev) => {
              const next = prev.map((item) =>
                item.id === rowId
                  ? {
                      ...item,
                      ok: event.ok,
                      text: event.detail,
                      input: event.input ?? item.input,
                      output: event.output,
                    }
                  : item
              );
              syncChatToStore(next);
              return next;
            });
          }
          break;
        }
        case "agent:error": {
          addChat({ kind: "error", text: event.error });
          break;
        }
        case "approval:request": {
          // Park any draft so the input can show the y/n instruction.
          draftRef.current = inputRef.current;
          setInputValue("");
          const next = [...approvalQueueRef.current, event.request];
          approvalQueueRef.current = next;
          setApprovalQueue(next);
          // y/n answers the head of the queue, so the panel must show the head.
          if (next.length === 1) showApprovalPanel(event.request);
          break;
        }
        default:
          break;
      }
    });
  }, [bus, addChat, flushStream, setInputValue, showApprovalPanel, syncChatToStore]);

  const pendingApproval = approvalQueue[0];

  useInput((inputChar, key) => {
    if (pendingApproval) {
      const c = inputChar.toLowerCase();
      if (c === "y" || c === "n") {
        bus.resolveApproval(pendingApproval.id, c === "y" ? "allow" : "deny");
        const rest = approvalQueueRef.current.slice(1);
        approvalQueueRef.current = rest;
        setApprovalQueue(rest);
        // The gate is only over once the last request is answered.
        if (rest.length > 0) showApprovalPanel(rest[0]);
        else closePanel();
        // Give back the draft the gate parked.
        setInputValue(draftRef.current);
        draftRef.current = "";
      }
      return;
    }
    if (key.upArrow) {
      scrollByLines(ARROW_SCROLL_LINES);
      return;
    }
    if (key.downArrow) {
      scrollByLines(-ARROW_SCROLL_LINES);
      return;
    }
    if (key.pageUp) {
      scrollByLines(scrollMetricsRef.current.viewportLines);
      return;
    }
    if (key.pageDown) {
      scrollByLines(-scrollMetricsRef.current.viewportLines);
      return;
    }
    if (key.end) {
      setScrollBack(0);
      return;
    }
    if (key.home) {
      const { totalLines, viewportLines } = scrollMetricsRef.current;
      setScrollBack(Math.max(0, totalLines - viewportLines));
      return;
    }
    if (key.escape && busy) {
      cancelRun("cancelling...");
    }
  });

  const applySession = useCallback(
    (doc: ReturnType<SessionStore["snapshot"]>) => {
      agent.loadHistory(deserializeMessages(doc.messages));
      usage.reset(doc.usage);
      setChatItems(doc.chat.map((entry) => ({ id: ++chatSeq, ...entry })));
      setScrollBack(0);
      clearStream();
      toolRows.current.clear();
    },
    [agent, clearStream, usage]
  );

  const handleCommand = useCallback(
    (command: string): boolean => {
      const trimmed = command.trim();
      const cmd = trimmed.toLowerCase();
      if (cmd === "/help") {
        showPanel(
          "help",
          panelLines(
            [
              "/dontcare  toggle shell auto-approve for this session",
              "/model     show resolved model endpoint",
              "/mcp       show configured MCP servers (connects, then shows status)",
              "/usage     show token usage (in / out / context)",
              "/resume list   last " + RESUME_LIST_LIMIT + " sessions, newest update first",
              "/resume last   load the last session with content",
              "/resume <id>   load one session by id or filename",
              "/clear     clear chat and agent memory",
              "/exit      quit",
              "",
              "esc cancels a run; a denied approval stops it the same way, so you can explain and steer",
            ].join("\n")
          )
        );
        return true;
      }
      if (cmd === "/dontcare") {
        const enabled = approvals.toggleDontCare();
        showPanel(
          "dontcare",
          panelLines(
            enabled
              ? "on — shell runs without approval prompts"
              : "off — shell requires y/n approval"
          )
        );
        return true;
      }
      if (cmd === "/model") {
        const m = resolveModelConfig(config);
        showPanel(
          "model",
          panelLines(`${m.model} @ ${m.baseURL} (temp ${m.temperature}, maxSteps ${m.maxSteps})`)
        );
        return true;
      }
      if (cmd === "/mcp") {
        // Held open: connecting can outlast the auto-close, so the result still lands.
        const content = showPanel("mcp", panelLines("connecting..."), true);
        mcp
          .ensureAll()
          .then((servers) => fillPanel(content, { title: "mcp", lines: renderStatus(servers) }))
          .catch((err) =>
            fillPanel(content, { title: "mcp", lines: panelLines(`error: ${(err as Error).message}`) })
          );
        return true;
      }
      if (cmd === "/usage") {
        showPanel(
          "usage",
          panelLines(
            [
              `tokens: ${formatTokens(usage.input)} in + ${formatTokens(usage.output)} out = ${formatTokens(usage.total)} total`,
              `context: ${usage.context > 0 ? formatTokens(usage.context) : "\u2014"}`,
              `approvals: ${approvals.isDontCare() ? "dontcare (no prompts)" : "interactive (y/n)"}`,
            ].join("\n")
          )
        );
        return true;
      }
      if (cmd === "/clear") {
        agent.clearHistory();
        store.clear();
        setChatItems([]);
        setScrollBack(0);
        clearStream();
        toolRows.current.clear();
        showPanel("clear", panelLines("chat and agent memory cleared"));
        return true;
      }
      if (cmd === "/resume" || cmd.startsWith("/resume ")) {
        if (busy) {
          showPanel("resume", panelLines("cannot resume while a run is in progress"));
          return true;
        }
        const arg = trimmed.slice("/resume".length).trim();
        if (arg === "last") {
          const doc = store.loadLatestSession();
          if (!doc) {
            showPanel("resume", panelLines("no saved session in this directory"));
            return true;
          }
          applySession(doc);
          showPanel("resume", panelLines(`resumed ${doc.id} (${path.basename(store.sessionFile())})`));
          return true;
        }

        if (!arg || arg === "list") {
          const sessions = store.listSessions();
          if (sessions.length === 0) {
            showPanel("resume", panelLines("no saved sessions"));
            return true;
          }
          const lines = sessions.map(
            (s, i) =>
              `${i + 1}. ${s.id}  ${new Date(s.updatedAt).toLocaleString()}  ${s.messageCount} msgs  ${formatTokens(s.usageTotal)} tok${s.id === store.sessionId() ? "  (current)" : ""}`
          );
          showPanel(
            "resume",
            panelLines(
              [
                `last ${sessions.length} saved sessions (newest first):`,
                ...lines,
                "",
                "/resume last to load the most recent",
              ].join("\n")
            )
          );
          return true;
        }
        const filePath = store.resolveSessionFile(arg);
        if (!filePath) {
          showPanel("resume", panelLines(`session not found: ${arg}`));
          return true;
        }
        const doc = store.loadSession(filePath);
        if (!doc) {
          showPanel("resume", panelLines(`failed to load session: ${arg}`));
          return true;
        }
        applySession(doc);
        showPanel("resume", panelLines(`resumed ${path.basename(filePath)}`));
        return true;
      }
      if (cmd === "/exit" || cmd === "/quit") {
        exit();
        return true;
      }
      if (cmd.startsWith("/")) {
        showPanel("command", panelLines(`unknown command: ${cmd} (try /help)`));
        return true;
      }
      return false;
    },
    [
      agent,
      applySession,
      approvals,
      busy,
      clearStream,
      config,
      exit,
      fillPanel,
      mcp,
      showPanel,
      store,
      usage,
    ]
  );

  const handleSubmit = useCallback(
    (value: string) => {
      const text = value.trim();
      setInputValue("");
      if (!text) return;
      if (handleCommand(text)) return;
      // A human message closes the slash command panel.
      closePanel();
      if (busy) {
        addChat({ kind: "info", text: "(a run is already in progress -- esc to cancel)" });
        return;
      }

      addChat({ kind: "user", text });
      setScrollBack(0);
      setBusy(true);
      const controller = new AbortController();
      abortRef.current = controller;

      agent
        .run(text, { signal: controller.signal })
        .then((report) => {
          const remainder = flushStream();
          if (report.status === "cancelled") {
            addChat({ kind: "info", text: "(cancelled)" });
            return;
          }
          const finalText = report.summary.trim();
          if (finalText && finalText !== remainder) {
            if (!remainder) addChat({ kind: "assistant", text: finalText });
          }
        })
        .catch((err) => {
          addChat({ kind: "error", text: `agent failed: ${(err as Error).message}` });
        })
        .finally(() => {
          setBusy(false);
          abortRef.current = undefined;
        });
    },
    [addChat, agent, busy, closePanel, flushStream, handleCommand]
  );

  const rows = stdout?.rows ?? 35;
  const columns = stdout?.columns ?? 100;
  // header (1) + input box (3) are not the chat's rows; whatever is left is the
  // chat's line budget.
  const chatHeight = rows - 1 - 3;
  const chatWidth = columns - 2;

  // The panel overlays the chat area above the input, so the chat's viewport
  // shrinks by the panel's rows and nothing gets hidden under it.
  // Keep at least one chat row visible under the panel.
  const panelContent = panel
    ? panelRows(panel, chatWidth, Math.min(PANEL_MAX_ROWS, chatHeight - 1))
    : [];
  const chatViewport = Math.max(1, chatHeight - panelContent.length);

  scrollMetricsRef.current = {
    totalLines: countChatLines(chatItems, streamingText, chatWidth),
    viewportLines: chatViewport,
  };

  // Placeholder must fit the input row: border (2) + padding (2) + prompt (2).
  // The dontcare state is part of the placeholder whether idle or busy.
  const dontcare = approvals.isDontCare() ? "on" : "off";
  const inputRowWidth = columns - 6;
  const candidates = pendingApproval
    ? [
        `[y] allow once \u00B7 [n] deny (stops the run)`,
        "[y] allow \u00B7 [n] deny",
        "y allow \u00B7 n deny",
        "y / n",
      ]
    : busy
      ? [
          `working... (esc to cancel) \u00B7 dontcare ${dontcare}`,
          `working... \u00B7 dontcare ${dontcare}`,
          `busy \u00B7 dontcare ${dontcare}`,
          `dontcare ${dontcare}`,
        ]
      : [
          `describe a task \u00B7 /help \u00B7 dontcare ${dontcare}`,
          `task \u00B7 /help \u00B7 dontcare ${dontcare}`,
          `dontcare ${dontcare}`,
        ];
  const placeholder = candidates.find((p) => p.length <= inputRowWidth) ?? candidates[candidates.length - 1];

  return (
    <Box flexDirection="column" height={rows}>
      <Box paddingX={1} justifyContent="space-between">
        <Box flexShrink={0} marginRight={1}>
          <Text>
            <Text color="magenta" bold>
              {"\u2726"} luminous
            </Text>
            <Text dimColor>
              {" \u00B7 "}
              {store.sessionId()}
            </Text>
            {approvals.isDontCare() && (
              <Text>
                {" \u00B7 "}
                <Text color="yellow">dontcare</Text>
              </Text>
            )}
          </Text>
        </Box>
        <Text dimColor wrap="truncate-end">
          {cwd}
        </Text>
      </Box>

      <Box flexGrow={1} position="relative" flexDirection="column">
        <Box height={chatViewport} flexGrow={0}>
          <Chat
            items={chatItems}
            streamingText={streamingText}
            height={chatViewport}
            width={chatWidth}
            scrollBack={scrollBack}
          />
        </Box>
        {panel && <Panel rows={panelContent} width={chatWidth} left={1} />}
      </Box>

      <Box paddingX={1} borderStyle="round" borderDimColor>
        <Text color="cyan">{"\u276F "}</Text>
        <TextInput
          value={input}
          onChange={(value) => {
            inputRef.current = value;
            setInput(value);
          }}
          onSubmit={handleSubmit}
          placeholder={placeholder}
          focus={pendingApproval === undefined}
        />
      </Box>
    </Box>
  );
}
