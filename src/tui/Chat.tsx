import React from "react";
import { Box, Text } from "ink";

export interface ChatItem {
  id: number;
  kind: "user" | "assistant" | "tool" | "info" | "error";
  /** Tool name for tool rows. */
  label?: string;
  text: string;
  /** Truncated tool input snippet. */
  input?: string;
  /** Truncated tool output snippet. */
  output?: string;
  ok?: boolean;
  /** UI-only: expand tool I/O (not persisted). */
  expanded?: boolean;
}

const STREAMING_ID = -1;

const MIN_SNIPPET_WIDTH = 20;
const EXPANDED_MAX_LINES = 24;

type InkColor = "black" | "red" | "green" | "yellow" | "blue" | "magenta" | "cyan" | "white";

interface DisplayLine {
  text: string;
  color?: InkColor;
  bold?: boolean;
  dimColor?: boolean;
}

/** Greedy word wrap (mirrors Ink's wrap-ansi behaviour closely enough to budget lines). */
function wrapLine(line: string, width: number): string[] {
  if (width <= 0 || line.length <= width) return [line];
  const out: string[] = [];
  let current = "";
  for (const word of line.split(" ")) {
    const sep = current.length > 0 ? 1 : 0;
    if (current.length + sep + word.length <= width) {
      current += (sep ? " " : "") + word;
      continue;
    }
    if (current.length > 0) out.push(current);
    let rest = word;
    while (rest.length > width) {
      out.push(rest.slice(0, width));
      rest = rest.slice(width);
    }
    current = rest;
  }
  out.push(current);
  return out;
}

function wrapText(text: string, width: number): string[] {
  return text.split("\n").flatMap((line) => (line.length === 0 ? [""] : wrapLine(line, width)));
}

/** Ink collapses zero-width Text nodes; preserve intentional blank rows. */
function renderLineText(text: string): string {
  return text.length === 0 ? " " : text;
}

function pushWrapped(lines: DisplayLine[], text: string, width: number, style: Omit<DisplayLine, "text">) {
  for (const line of wrapText(text, width)) {
    lines.push({ text: line, ...style });
  }
}

function oneLineSnippet(text: string | undefined, max: number): string {
  if (!text) return "";
  const flat = text.replace(/\s+/g, " ").trim();
  if (flat.length <= max) return flat;
  return `${flat.slice(0, Math.max(1, max) - 1)}…`;
}

function lineCountHint(text: string | undefined): string {
  if (!text) return "0 lines";
  const n = text.split("\n").length;
  return `${n} line${n === 1 ? "" : "s"}`;
}

function pushCappedBlock(
  lines: DisplayLine[],
  label: string,
  body: string,
  width: number
): void {
  lines.push({ text: `    ${label}`, dimColor: true });
  const wrapped = wrapText(body, Math.max(10, width - 4));
  const capped = wrapped.slice(0, EXPANDED_MAX_LINES);
  for (const line of capped) {
    lines.push({ text: `    ${line}`, dimColor: true });
  }
  if (wrapped.length > EXPANDED_MAX_LINES) {
    lines.push({
      text: `    … (${wrapped.length - EXPANDED_MAX_LINES} more lines · Ctrl+O)`,
      dimColor: true,
    });
  }
}

function itemToLines(item: ChatItem, width: number): DisplayLine[] {
  const lines: DisplayLine[] = [];
  switch (item.kind) {
    case "user":
      lines.push({ text: " " });
      lines.push({ text: "\u276F you", color: "cyan", bold: true });
      pushWrapped(lines, item.text, width, {});
      break;
    case "assistant":
      lines.push({ text: " " });
      lines.push({ text: "\u2726 luminous", color: "magenta", bold: true });
      pushWrapped(lines, item.text, width, {});
      break;
    case "tool": {
      const mark = item.ok === false ? "\u2717" : "\u2192";
      const name = item.label ?? "tool";
      if (item.expanded) {
        pushWrapped(lines, `  ${mark} ${name} ${item.text}`, width, { dimColor: true });
        if (item.input) pushCappedBlock(lines, "in:", item.input, width);
        if (item.output) pushCappedBlock(lines, "out:", item.output, width);
        if (!item.input && !item.output) {
          lines.push({ text: "    (no I/O captured)", dimColor: true });
        }
      } else {
        const prefix = `  ${mark} ${name} `;
        const hint = item.output || item.input ? ` · ${lineCountHint(item.output || item.input)}` : "";
        const snippet = oneLineSnippet(
          item.output || item.input || item.text,
          Math.max(MIN_SNIPPET_WIDTH, width - prefix.length - hint.length)
        );
        const row = snippet ? `${prefix}${snippet}${hint}` : `${prefix}${item.text}`;
        pushWrapped(lines, row, width, { dimColor: true });
      }
      break;
    }
    case "error":
      pushWrapped(lines, item.text, width, { color: "red" });
      break;
    default:
      pushWrapped(lines, item.text, width, { dimColor: true });
      break;
  }
  return lines;
}

/** Flatten chat items into terminal rows at the given text width. */
function buildChatLines(items: ChatItem[], width: number): DisplayLine[] {
  const w = Math.max(20, width);
  return items.flatMap((item) => itemToLines(item, w));
}

function withStreaming(items: ChatItem[], streamingText: string): ChatItem[] {
  if (streamingText.length === 0) return items;
  return [...items, { id: STREAMING_ID, kind: "assistant", text: streamingText }];
}

export function countChatLines(items: ChatItem[], streamingText: string, width: number): number {
  return buildChatLines(withStreaming(items, streamingText), width).length;
}

interface SliceResult {
  visible: DisplayLine[];
  hiddenAbove: number;
  hiddenBelow: number;
  showTopBar: boolean;
  showBottomBar: boolean;
}

/** View a window of `height` lines, scrolled `scrollBack` lines up from the bottom. */
function sliceLines(lines: DisplayLine[], height: number, scrollBack: number): SliceResult {
  const viewport = Math.max(1, height);
  const total = lines.length;
  const maxScrollBack = Math.max(0, total - viewport);
  const back = Math.max(0, Math.min(scrollBack, maxScrollBack));
  const end = total - back;
  const showBottomBar = back > 0;

  let chrome = showBottomBar ? 1 : 0;
  let contentHeight = viewport - chrome;
  let start = Math.max(0, end - contentHeight);
  // When pinned to the latest, use the full viewport for content (no top chrome).
  const showTopBar = back > 0 && start > 0;
  if (showTopBar) {
    contentHeight -= 1;
    start = Math.max(0, end - contentHeight);
  }

  return {
    visible: lines.slice(start, end),
    hiddenAbove: start,
    hiddenBelow: back,
    showTopBar,
    showBottomBar,
  };
}

interface ChatProps {
  items: ChatItem[];
  streamingText: string;
  height: number;
  width: number;
  /** Lines scrolled up from the bottom (0 = pinned to latest). */
  scrollBack: number;
}

export function Chat({ items, streamingText, height, width, scrollBack }: ChatProps) {
  const lines = buildChatLines(withStreaming(items, streamingText), width);
  const { visible, hiddenAbove, hiddenBelow, showTopBar, showBottomBar } = sliceLines(
    lines,
    height,
    scrollBack
  );
  const pinBottom = scrollBack === 0;

  return (
    <Box flexDirection="column" height={height} flexGrow={1} paddingX={1} overflow="hidden">
      {showTopBar && (
        <Text dimColor>
          {"\u2191"} {hiddenAbove} more {hiddenAbove === 1 ? "line" : "lines"} above
        </Text>
      )}
      <Box
        flexDirection="column"
        flexGrow={1}
        justifyContent={pinBottom ? "flex-end" : "flex-start"}
        overflow="hidden"
      >
        {visible.map((line, i) => (
          <Text key={i} color={line.color} bold={line.bold} dimColor={line.dimColor}>
            {renderLineText(line.text)}
          </Text>
        ))}
      </Box>
      {showBottomBar && (
        <Text dimColor>
          {"\u2193"} {hiddenBelow} more {hiddenBelow === 1 ? "line" : "lines"} below {"\u00B7"} End for latest
        </Text>
      )}
    </Box>
  );
}
