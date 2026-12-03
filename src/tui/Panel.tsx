import React from "react";
import { Box, Text } from "ink";
import type { ApprovalKind, ApprovalRequest } from "../session/events.js";
import {
  displayWidth,
  truncateWidth,
  wrapSegments,
  type MarkdownLine,
  type MarkdownSegment,
  type MarkdownStyle,
} from "./markdown.js";

/** A panel: a title plus display rows of styled segments. */
export interface PanelContent {
  title: string;
  lines: MarkdownSegment[][];
  /** Overrides the title colour (e.g. the approval gate). */
  titleStyle?: MarkdownStyle;
  /** Held open until its result arrives, so it does not auto-close. */
  holdOpen?: boolean;
}

/** Plain text as panel rows. */
export function panelLines(text: string): MarkdownSegment[][] {
  return text.split("\n").map((line) => [{ text: line }]);
}

function kindLabel(kind: ApprovalKind): string {
  if (kind === "shell") return "run";
  if (kind === "mcp") return "mcp call";
  return "write";
}

/**
 * The approval gate as panel content: the request itself, so the command keeps
 * the whole width. The y/n decision lives in the input placeholder.
 */
export function approvalPanel(request: ApprovalRequest): PanelContent {
  return {
    title: `approval \u00B7 ${request.agentId}`,
    titleStyle: { color: "yellow", bold: true },
    lines: [[{ text: `${kindLabel(request.kind)}: ${request.detail}` }]],
    holdOpen: true,
  };
}

const DIM: MarkdownStyle = { dimColor: true };
const TITLE_STYLE: MarkdownStyle = { color: "magenta", bold: true };

const TOP_LEFT = "\u256D";
const TOP_RIGHT = "\u256E";
const BOTTOM_LEFT = "\u2570";
const BOTTOM_RIGHT = "\u256F";
const HORIZONTAL = "\u2500";
const VERTICAL = "\u2502";

/**
 * The panel as terminal rows: title row, content rows, bottom rule.
 *
 * Every row is exactly `width` display columns, so the overlay cleanly covers
 * the chat rows it sits on instead of bleeding through them. Rows beyond
 * `maxRows` are dropped and reported as a count.
 */
export function panelRows(content: PanelContent, width: number, maxRows: number): MarkdownLine[] {
  const w = Math.max(4, width);
  const contentWidth = Math.max(1, w - 4); // border plus one space on each side
  // Title row, content rows, bottom rule: content gets what is left of maxRows.
  const maxContent = Math.max(0, maxRows - 2);

  const wrapped = content.lines.flatMap((line) => wrapSegments(line, contentWidth));
  const truncated = wrapped.length > maxContent;
  const shown = truncated ? wrapped.slice(0, Math.max(0, maxContent - 1)) : wrapped;
  const title = truncateWidth(content.title, Math.max(1, w - 6));
  const titleWidth = displayWidth(title);

  const titleStyle = content.titleStyle ?? TITLE_STYLE;

  const titleRow: MarkdownLine = {
    segments: [
      { text: `${TOP_LEFT}${HORIZONTAL} `, style: DIM },
      { text: title, style: titleStyle },
      { text: `${HORIZONTAL.repeat(Math.max(1, w - titleWidth - 4))}${TOP_RIGHT}`, style: DIM },
    ],
  };

  const row = (segments: MarkdownSegment[], used: number): MarkdownLine => ({
    segments: [
      { text: `${VERTICAL} `, style: DIM },
      ...segments,
      ...(used < contentWidth ? [{ text: " ".repeat(contentWidth - used), style: DIM }] : []),
      { text: ` ${VERTICAL}`, style: DIM },
    ],
  });

  const rows: MarkdownLine[] = [titleRow];

  for (const line of shown) {
    const used = line.segments.reduce((sum, segment) => sum + displayWidth(segment.text), 0);
    rows.push(row(line.segments, used));
  }

  // The bottom rule wins over the "more lines" note when space runs out.
  if (truncated && rows.length + 1 < maxRows) {
    const hidden = wrapped.length - shown.length;
    const note = truncateWidth(`\u2026 ${hidden} more ${hidden === 1 ? "line" : "lines"}`, contentWidth);
    rows.push(row([{ text: note, style: DIM }], displayWidth(note)));
  }

  if (maxRows >= 2) {
    rows.push({
      segments: [{ text: `${BOTTOM_LEFT}${HORIZONTAL.repeat(w - 2)}${BOTTOM_RIGHT}`, style: DIM }],
    });
  }

  return rows;
}

/**
 * The panel as an overlay. Ink writes nodes in tree order, so an absolutely
 * positioned box drawn after the chat paints over the rows it covers.
 */
export function Panel({
  rows,
  width,
  bottom = true,
  left = 0,
}: {
  rows: MarkdownLine[];
  width: number;
  bottom?: boolean;
  left?: number;
}) {
  return (
    <Box position="absolute" bottom={bottom ? 0 : "auto"} left={left} width={width} flexDirection="column">
      {rows.map((line, i) => (
        <Text key={i} wrap="truncate">
          {line.segments.map((segment, j) => (
            <Text
              key={j}
              color={segment.style?.color}
              bold={segment.style?.bold}
              dimColor={segment.style?.dimColor}
            >
              {segment.text}
            </Text>
          ))}
        </Text>
      ))}
    </Box>
  );
}
