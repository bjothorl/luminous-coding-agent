import React from "react";
import { Box, Text } from "ink";
import {
  displayWidth,
  formatMarkdown,
  truncateWidth,
  wrapSegments,
  type MarkdownLine,
  type MarkdownSegment,
  type MarkdownStyle,
} from "./markdown.js";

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
  /**
   * Pre-styled rows for info output that needs its own colours (e.g. /mcp
   * status dots). Falls back to `text` when absent.
   */
  styledLines?: MarkdownSegment[][];
}

const STREAMING_ID = -1;

const USER_MARK = "\u276F you";
const AGENT_MARK = "\u2726 luminous";

function styledSegments(line: MarkdownLine): MarkdownSegment[] {
  return line.segments.length > 0 ? line.segments : [{ text: " " }];
}

function blankLine(): MarkdownLine {
  return { segments: [{ text: " " }] };
}

function headerLine(mark: string, style: MarkdownStyle): MarkdownLine {
  return { segments: [{ text: mark, style }] };
}

function oneLineSnippet(text: string | undefined, max: number): string {
  if (!text) return "";
  const flat = text.replace(/\s+/g, " ").trim();
  return truncateWidth(flat, Math.max(1, max));
}

function lineCountHint(text: string | undefined): string {
  if (!text) return "0 lines";
  const n = text.split("\n").length;
  return `${n} line${n === 1 ? "" : "s"}`;
}

function toolRow(item: ChatItem, width: number): MarkdownLine[] {
  const mark = item.ok === false ? "\u2717" : "\u2192";
  const name = item.label ?? "tool";
  const prefix = `  ${mark} ${name} `;
  const hint = item.output || item.input ? ` \u00B7 ${lineCountHint(item.output || item.input)}` : "";
  const snippet = oneLineSnippet(
    item.output || item.input || item.text,
    Math.max(1, width - displayWidth(prefix) - displayWidth(hint))
  );
  const row = snippet ? `${prefix}${snippet}${hint}` : `${prefix}${item.text}`;
  return wrapSegments([{ text: row, style: { dimColor: true } }], width);
}

function itemToLines(item: ChatItem, width: number): MarkdownLine[] {
  switch (item.kind) {
    case "user":
      // Show what was typed as-is; only agent replies get markdown formatting.
      return [blankLine(), headerLine(USER_MARK, { color: "cyan", bold: true }), ...wrapSegments([{ text: item.text }], width)];
    case "assistant":
      return [blankLine(), headerLine(AGENT_MARK, { color: "magenta", bold: true }), ...formatMarkdown(item.text, width)];
    case "tool":
      return toolRow(item, width);
    case "error":
      return wrapSegments([{ text: item.text, style: { color: "red" } }], width);
    default:
      if (item.styledLines) {
        return item.styledLines.flatMap((segments) => wrapSegments(segments, width));
      }
      return wrapSegments([{ text: item.text, style: { dimColor: true } }], width);
  }
}

/**
 * Flatten chat items into terminal rows at the given text width.
 *
 * A tool chain is attributed to Luminous even when it said nothing before it,
 * so the rows do not read as if the `> you` message ran the tools.
 */
function buildChatLines(items: ChatItem[], width: number): MarkdownLine[] {
  const w = Math.max(1, width);
  const lines: MarkdownLine[] = [];
  let chainHasHeader = false;

  for (const item of items) {
    if (item.kind === "user") {
      chainHasHeader = false;
    } else if (item.kind === "assistant") {
      chainHasHeader = true;
    } else if (item.kind === "tool" && !chainHasHeader) {
      // Attribute the chain to Luminous so it does not read as the user's work.
      chainHasHeader = true;
      lines.push(blankLine(), headerLine(AGENT_MARK, { color: "magenta", bold: true }));
    }
    lines.push(...itemToLines(item, w));
  }

  return lines;
}

function withStreaming(items: ChatItem[], streamingText: string): ChatItem[] {
  if (streamingText.length === 0) return items;
  return [...items, { id: STREAMING_ID, kind: "assistant", text: streamingText }];
}

export function countChatLines(items: ChatItem[], streamingText: string, width: number): number {
  return buildChatLines(withStreaming(items, streamingText), width).length;
}

interface SliceResult {
  visible: MarkdownLine[];
  hiddenAbove: number;
  hiddenBelow: number;
  showTopBar: boolean;
  showBottomBar: boolean;
}

/** View a window of `height` lines, scrolled `scrollBack` lines up from the bottom. */
function sliceLines(lines: MarkdownLine[], height: number, scrollBack: number): SliceResult {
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
          <Text key={i}>
            {styledSegments(line).map((segment, j) => (
              <Text
                key={j}
                color={segment.style?.color}
                bold={segment.style?.bold}
                italic={segment.style?.italic}
                underline={segment.style?.underline}
                dimColor={segment.style?.dimColor}
              >
                {segment.text}
              </Text>
            ))}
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
