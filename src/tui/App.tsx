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
import { Approval } from "./Approval.js";
import { Chat, countChatLines, type ChatItem } from "./Chat.js";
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
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [scrollBack, setScrollBack] = useState(0);
  const [, setTick] = useState(0);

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
          setApprovalQueue((prev) => [...prev, event.request]);
          break;
        }
        default:
          break;
      }
    });
  }, [bus, addChat, flushStream, syncChatToStore]);

  const pendingApproval = approvalQueue[0];

  useInput((inputChar, key) => {
    if (pendingApproval) {
      const c = inputChar.toLowerCase();
      if (c === "y" || c === "n") {
        bus.resolveApproval(pendingApproval.id, c === "y" ? "allow" : "deny");
        setApprovalQueue((prev) => prev.slice(1));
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
        addChat({
          kind: "info",
          text: [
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
          ].join("\n"),
        });
        return true;
      }
      if (cmd === "/dontcare") {
        const enabled = approvals.toggleDontCare();
        addChat({
          kind: "info",
          text: enabled
            ? "dontcare on — shell runs without approval prompts"
            : "dontcare off — shell requires y/n approval",
        });
        return true;
      }
      if (cmd === "/model") {
        const m = resolveModelConfig(config);
        addChat({
          kind: "info",
          text: `${m.model} @ ${m.baseURL} (temp ${m.temperature}, maxSteps ${m.maxSteps})`,
        });
        return true;
      }
      if (cmd === "/mcp") {
        const rowId = addChat({ kind: "info", text: "mcp: connecting..." });
        mcp
          .ensureAll()
          .then((servers) => {
            const styledLines = renderStatus(servers);
            setChatItems((prev) => {
              const next = prev.map((item) =>
                item.id === rowId ? { ...item, text: "", styledLines } : item
              );
              syncChatToStore(next);
              return next;
            });
          })
          .catch((err) => {
            addChat({ kind: "error", text: `mcp: ${(err as Error).message}` });
          });
        return true;
      }
      if (cmd === "/usage") {
        addChat({
          kind: "info",
          text: [
            `tokens: ${formatTokens(usage.input)} in + ${formatTokens(usage.output)} out = ${formatTokens(usage.total)} total`,
            `context: ${usage.context > 0 ? formatTokens(usage.context) : "\u2014"}`,
            `approvals: ${approvals.isDontCare() ? "dontcare (no prompts)" : "interactive (y/n)"}`,
          ].join("\n"),
        });
        return true;
      }
      if (cmd === "/clear") {
        agent.clearHistory();
        store.clear();
        setChatItems([]);
        setScrollBack(0);
        clearStream();
        toolRows.current.clear();
        addChat({ kind: "info", text: "(chat and agent memory cleared)" });
        return true;
      }
      if (cmd === "/resume" || cmd.startsWith("/resume ")) {
        if (busy) {
          addChat({ kind: "info", text: "(cannot resume while a run is in progress)" });
          return true;
        }
        const arg = trimmed.slice("/resume".length).trim();
        if (arg === "last") {
          const doc = store.loadLatestSession();
          if (!doc) {
            addChat({ kind: "info", text: "(no saved session in this directory)" });
            return true;
          }
          applySession(doc);
          addChat({ kind: "info", text: `resumed ${doc.id} (${path.basename(store.sessionFile())})` });
          return true;
        }

        if (!arg || arg === "list") {
          const sessions = store.listSessions();
          if (sessions.length === 0) {
            addChat({ kind: "info", text: "(no saved sessions)" });
            return true;
          }
          const lines = sessions.map(
            (s, i) =>
              `${i + 1}. ${s.id}  ${new Date(s.updatedAt).toLocaleString()}  ${s.messageCount} msgs  ${formatTokens(s.usageTotal)} tok${s.id === store.sessionId() ? "  (current)" : ""}`
          );
          addChat({
            kind: "info",
            text: [`last ${sessions.length} saved sessions (newest first):`, ...lines, "", "/resume last to load the most recent"].join("\n"),
          });
          return true;
        }
        const filePath = store.resolveSessionFile(arg);
        if (!filePath) {
          addChat({ kind: "info", text: `session not found: ${arg}` });
          return true;
        }
        const doc = store.loadSession(filePath);
        if (!doc) {
          addChat({ kind: "info", text: `failed to load session: ${arg}` });
          return true;
        }
        applySession(doc);
        addChat({ kind: "info", text: `resumed ${path.basename(filePath)}` });
        return true;
      }
      if (cmd === "/exit" || cmd === "/quit") {
        exit();
        return true;
      }
      if (cmd.startsWith("/")) {
        addChat({ kind: "info", text: `Unknown command: ${cmd} (try /help)` });
        return true;
      }
      return false;
    },
    [addChat, agent, applySession, approvals, busy, clearStream, config, exit, mcp, store, usage]
  );

  const handleSubmit = useCallback(
    (value: string) => {
      const text = value.trim();
      setInput("");
      if (!text) return;
      if (handleCommand(text)) return;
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
    [addChat, agent, busy, flushStream, handleCommand]
  );

  const rows = stdout?.rows ?? 35;
  const columns = stdout?.columns ?? 100;
  // header (1) + input box (3) + approval prompt (5) are not the chat's rows;
  // whatever is left is the chat's line budget.
  const chatHeight = rows - 1 - 3 - (pendingApproval ? 5 : 0);
  const chatWidth = columns - 2;

  scrollMetricsRef.current = {
    totalLines: countChatLines(chatItems, streamingText, chatWidth),
    viewportLines: Math.max(1, chatHeight),
  };

  // Placeholder must fit the input row: border (2) + padding (2) + prompt (2).
  // The dontcare state is part of the placeholder whether idle or busy.
  const dontcare = approvals.isDontCare() ? "on" : "off";
  const inputRowWidth = columns - 6;
  const candidates = busy
    ? [
        `working... (esc to cancel) \u00B7 dontcare ${dontcare}`,
        `working... \u00B7 dontcare ${dontcare}`,
        `busy \u00B7 dontcare ${dontcare}`,
        `dontcare ${dontcare}`,
      ]
    : [`describe a task \u00B7 /help \u00B7 dontcare ${dontcare}`, `task \u00B7 /help \u00B7 dontcare ${dontcare}`, `dontcare ${dontcare}`];
  const placeholder = candidates.find((p) => p.length <= inputRowWidth) ?? dontcare;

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

      <Box flexGrow={1}>
        <Chat
          items={chatItems}
          streamingText={streamingText}
          height={chatHeight}
          width={chatWidth}
          scrollBack={scrollBack}
        />
      </Box>

      {pendingApproval && <Approval request={pendingApproval} />}

      <Box paddingX={1} borderStyle="round" borderDimColor>
        <Text color="cyan">{"\u276F "}</Text>
        <TextInput
          value={input}
          onChange={setInput}
          onSubmit={handleSubmit}
          placeholder={placeholder}
          focus={pendingApproval === undefined}
        />
      </Box>
    </Box>
  );
}
