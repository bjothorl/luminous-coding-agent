import React, { useCallback, useEffect, useRef, useState } from "react";
import path from "node:path";
import { Box, Text, useApp, useInput, useStdout } from "ink";
import TextInput from "ink-text-input";
import type { CodingAgent } from "../agents/agent.js";
import type { LuminousConfig } from "../config/index.js";
import { resolveModelConfig } from "../config/index.js";
import type { ApprovalService } from "../session/approvals.js";
import type { ApprovalRequest, SessionBus } from "../session/events.js";
import type { SessionStore } from "../session/store.js";
import { deserializeMessages } from "../session/messages.js";
import type { UsageTracker } from "../session/usage.js";
import { formatTokens } from "../session/usage.js";
import { Approval } from "./Approval.js";
import { Chat, countChatLines, type ChatItem } from "./Chat.js";
import type { MouseInput } from "./mouse.js";
import { StatusBar } from "./StatusBar.js";

export interface AppServices {
  bus: SessionBus;
  config: LuminousConfig;
  cwd: string;
  agent: CodingAgent;
  approvals: ApprovalService;
  usage: UsageTracker;
  store: SessionStore;
  connected: boolean | undefined;
  mouse?: MouseInput;
}

const ARROW_SCROLL_LINES = 1;
const WHEEL_SCROLL_LINES = 3;

let chatSeq = 0;

export function App({ services }: { services: AppServices }) {
  const { bus, config, cwd, agent, approvals, usage, store } = services;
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
  const [dontCare, setDontCare] = useState(() => approvals.isDontCare());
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

  const toggleLastToolExpand = useCallback(() => {
    setChatItems((prev) => {
      let lastToolIndex = -1;
      for (let i = prev.length - 1; i >= 0; i--) {
        if (prev[i].kind === "tool") {
          lastToolIndex = i;
          break;
        }
      }
      if (lastToolIndex < 0) return prev;
      const next = prev.map((item, i) =>
        i === lastToolIndex ? { ...item, expanded: !item.expanded } : item
      );
      syncChatToStore(next);
      return next;
    });
  }, [syncChatToStore]);

  // Re-render every second while busy so status feels alive.
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => setTick((t) => t + 1), 1000);
    return () => clearInterval(timer);
  }, [busy]);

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
            expanded: false,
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
      if (c === "y" || c === "a" || c === "n") {
        bus.resolveApproval(pendingApproval.id, c === "y" ? "allow" : c === "a" ? "always" : "deny");
        setApprovalQueue((prev) => prev.slice(1));
      }
      return;
    }
    if (key.ctrl && inputChar.toLowerCase() === "o") {
      toggleLastToolExpand();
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
      abortRef.current?.abort();
      addChat({ kind: "info", text: "(cancelling...)" });
    }
  });

  const applySession = useCallback(
    (doc: ReturnType<SessionStore["snapshot"]>) => {
      agent.loadHistory(deserializeMessages(doc.messages));
      agent.setInputTokens(doc.lastInputTokens);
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
            "/cost      show token usage",
            "/resume    list saved sessions, or /resume <filename> to load one",
            "/clear     clear chat and agent memory",
            "/exit      quit",
            "",
            "Ctrl+O expands/collapses the latest tool input/output",
          ].join("\n"),
        });
        return true;
      }
      if (cmd === "/dontcare") {
        const enabled = approvals.toggleDontCare();
        setDontCare(enabled);
        addChat({
          kind: "info",
          text: enabled
            ? "dontcare on — shell runs without approval prompts"
            : "dontcare off — shell requires y/a/n approval",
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
      if (cmd === "/cost") {
        addChat({
          kind: "info",
          text: `tokens: ${formatTokens(usage.input)} in + ${formatTokens(usage.output)} out = ${formatTokens(usage.total)} total`,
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
        if (!arg) {
          const sessions = store.listSessions();
          if (sessions.length === 0) {
            addChat({ kind: "info", text: "(no saved sessions)" });
            return true;
          }
          const lines = sessions.map(
            (s) =>
              `${s.filename}  ${new Date(s.updatedAt).toLocaleString()}  ${s.messageCount} msgs  ${formatTokens(s.usageTotal)} tok`
          );
          addChat({ kind: "info", text: ["saved sessions:", ...lines].join("\n") });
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
    [addChat, agent, applySession, approvals, busy, clearStream, config, exit, store, usage]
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

  const model = resolveModelConfig(config).model;
  const rows = stdout?.rows ?? 35;
  const columns = stdout?.columns ?? 100;
  const chatHeight = rows - 1 - 1 - 3 - 1 - (pendingApproval ? 5 : 0);
  const chatWidth = columns - 2;

  scrollMetricsRef.current = {
    totalLines: countChatLines(chatItems, streamingText, chatWidth),
    viewportLines: Math.max(1, chatHeight),
  };

  return (
    <Box flexDirection="column" height={rows - 1}>
      <Box paddingX={1} justifyContent="space-between">
        <Text>
          <Text color="magenta" bold>
            {"\u2726"} luminous
          </Text>
        </Text>
        <Text dimColor>{cwd}</Text>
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
          placeholder={busy ? "working... (esc to cancel)" : "describe a coding task or /help"}
          focus={pendingApproval === undefined}
        />
      </Box>

      <StatusBar
        status={{
          busy,
          tokens: usage.total,
          baseURL: config.baseURL,
          connected: services.connected,
          dontCare,
          model,
        }}
      />
    </Box>
  );
}
