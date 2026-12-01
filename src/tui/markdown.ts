/**
 * Lightweight CommonMark-compatible markdown renderer that produces a tree
 * of styled segments compatible with Ink's <Text> components.
 *
 * Handles: bold, italic, strikethrough, inline code, code blocks, headers,
 * lists (ordered/unordered), blockquotes, horizontal rules.
 */

/** A single styled text segment. */
export interface MarkdownSegment {
  /** The literal text content. */
  text: string;
  /** Markdown styling flags. */
  bold?: boolean;
  strikethrough?: boolean;
}

/** A rendered block — either a paragraph or a code block. */
export type MarkdownBlock =
  | { type: "paragraph"; segments: MarkdownSegment[] }
  | { type: "code_block"; lang?: string | undefined; code: string }
  | { type: "heading"; level: 1 | 2 | 3; segments: MarkdownSegment[] }
  | { type: "list_item"; indent: number; ordered: boolean; index: number; segments: MarkdownSegment[] }
  | { type: "blockquote"; segments: MarkdownSegment[] }
  | { type: "hr" };

/**
 * Parse markdown text into a list of display blocks.
 * This is a lightweight parser — handles the most common patterns the
 * orchestrator produces without pulling in a full CommonMark library.
 */
export function parseMarkdown(text: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const lines = text.split("\n");
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Blank line
    if (line.trim() === "") {
      i++;
      continue;
    }

    // Code block (fenced with ```)
    if (line.trimStart().startsWith("```")) {
      const lang = line.trimStart().slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trimStart().startsWith("```")) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) {
        blocks.push({ type: "code_block", lang: lang || undefined, code: codeLines.join("\n") });
        i++; // skip closing ```
      } else {
        blocks.push({ type: "code_block", lang: lang || undefined, code: codeLines.join("\n") });
      }
      i++;
      continue;
    }

    // Heading
    const headingMatch = line.match(/^(#{1,3})\s+(.*)$/);
    if (headingMatch) {
      const level = Math.min(headingMatch[1].length, 3) as 1 | 2 | 3;
      blocks.push({ type: "heading", level, segments: parseInline(headingMatch[2]) });
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|_{3,}|\*{3,})$/.test(line.trim())) {
      blocks.push({ type: "hr" });
      i++;
      continue;
    }

    // Blockquote
    if (line.trimStart().startsWith(">")) {
      const quoteText = line.trimStart().replace(/^>\s?/, "");
      blocks.push({ type: "blockquote", segments: parseInline(quoteText) });
      i++;
      continue;
    }

    // List item (ordered or unordered)
    const orderedMatch = line.match(/^(\d+)\.\s+(.*)$/);
    const unorderedMatch = line.match(/^[\s]*[-*+]\s+(.*)$/);
    if (orderedMatch) {
      blocks.push({
        type: "list_item",
        indent: 0,
        ordered: true,
        index: parseInt(orderedMatch[1]),
        segments: parseInline(orderedMatch[2]),
      });
      i++;
      continue;
    }
    if (unorderedMatch) {
      const indentCount = line.length - line.trimStart().length;
      const indent = Math.min(Math.floor(indentCount / 2), 3);
      blocks.push({
        type: "list_item",
        indent,
        ordered: false,
        index: 0,
        segments: parseInline(unorderedMatch[1]),
      });
      i++;
      continue;
    }

    // Paragraph — collect consecutive non-blank, non-special lines
    const paraLines: string[] = [line];
    i++;
    while (
      i < lines.length &&
      lines[i].trim() !== "" &&
      !lines[i].trimStart().startsWith("```") &&
      !lines[i].match(/^#{1,6}\s/) &&
      !/^(-{3,}|_{3,}|\*{3,})$/.test(lines[i].trim()) &&
      !lines[i].trimStart().startsWith(">") &&
      !lines[i].match(/^(\d+)\.\s+/) &&
      !lines[i].match(/^[\s]*[-*+]\s+/)
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push({ type: "paragraph", segments: parseInline(paraLines.join(" ")) });
  }

  return blocks;
}

/**
 * Parse inline markdown syntax into a list of styled segments.
 * Supports: **bold**, *italic*, ~~strikethrough~~, `inline code`.
 */
export function parseInline(text: string): MarkdownSegment[] {
  const segments: MarkdownSegment[] = [];
  let current: MarkdownSegment = { text: "" };

  let i = 0;
  while (i < text.length) {
    // Inline code: `...`
    if (text[i] === "`" && i + 1 < text.length && text[i + 1] !== "`") {
      flush(current, segments);
      const end = text.indexOf("`", i + 1);
      if (end !== -1) {
        const codeText = text.slice(i + 1, end);
        segments.push({ text: codeText });
        current = { text: "" };
        i = end + 1;
        continue;
      }
    }

    // Strikethrough: ~~...~~
    if (text[i] === "~" && i + 1 < text.length && text[i + 1] === "~") {
      const end = text.indexOf("~~", i + 2);
      if (end !== -1) {
        flush(current, segments);
        const inner = parseInline(text.slice(i + 2, end));
        for (const s of inner) {
          segments.push({ ...s, strikethrough: true });
        }
        current = { text: "" };
        i = end + 2;
        continue;
      }
    }

    // Bold: **...** or __...__
    if (
      (text[i] === "*" && i + 1 < text.length && text[i + 1] === "*") ||
      (text[i] === "_" && i + 1 < text.length && text[i + 1] === "_")
    ) {
      const delim = text[i];
      const end = text.indexOf(delim + delim, i + 2);
      if (end !== -1) {
        flush(current, segments);
        const inner = parseInline(text.slice(i + 2, end));
        for (const s of inner) {
          segments.push({ ...s, bold: true });
        }
        current = { text: "" };
        i = end + 2;
        continue;
      }
    }

    // Italic: *...* or _..._ (single, not already part of bold)
    if (
      (text[i] === "*" && (i + 1 >= text.length || text[i + 1] !== "*")) ||
      (text[i] === "_" && (i + 1 >= text.length || text[i + 1] === "_"))
    ) {
      const delim = text[i];
      const end = text.indexOf(delim, i + 1);
      if (
        end !== -1 &&
        !((delim === "_" && end + 1 < text.length && text[end + 1] === "_") ||
          (delim === "*" && end + 1 < text.length && text[end + 1] === "*"))
      ) {
        flush(current, segments);
        const inner = parseInline(text.slice(i + 1, end));
        for (const s of inner) {
          segments.push({ ...s }); // italic dropped — Ink has no native italic
        }
        current = { text: "" };
        i = end + 1;
        continue;
      }
    }

    current.text += text[i];
    i++;
  }

  flush(current, segments);
  return segments;
}

function flush(current: MarkdownSegment, segments: MarkdownSegment[]) {
  if (current.text) segments.push({ ...current });
}

/**
 * Display-style flags compatible with Ink's <Text> component.
 */
export interface DisplayStyle {
  color?: "black" | "red" | "green" | "yellow" | "blue" | "magenta" | "cyan" | "white";
  bold?: boolean;
  dimColor?: boolean;
}

/**
 * Convert a flat list of inline segments into {style, text} pairs,
 * preserving styling across word-wrapped lines.
 */
function segmentToLines(segments: MarkdownSegment[], width: number): Array<{ style: DisplayStyle; text: string }> {
  if (segments.length === 0) return [{ style: {}, text: "" }];

  // Concatenate segments by grouping consecutive same-style segments
  const runs: Array<{ style: DisplayStyle; text: string }> = [];
  let currentRun: { style: DisplayStyle; text: string } | null = null;

  for (const seg of segments) {
    const style: DisplayStyle = {
      bold: seg.bold,
      color: undefined,
    };

    if (currentRun && stylesMatch(currentRun.style, style)) {
      currentRun.text += seg.text;
    } else {
      if (currentRun) runs.push(currentRun);
      currentRun = { style: { ...style }, text: seg.text };
    }
  }
  if (currentRun) runs.push(currentRun);

  // Word-wrap each run
  const result: Array<{ style: DisplayStyle; text: string }> = [];
  for (const run of runs) {
    const words = run.text.split(" ");
    let accumulated = "";
    let accStyle: DisplayStyle = { ...run.style };

    for (const word of words) {
      const sep = accumulated.length > 0 ? " " : "";
      const candidate = accumulated + sep + word;

      if (candidate.length <= width) {
        accumulated = candidate;
        accStyle = { ...run.style };
        continue;
      }

      // Push current accumulation
      if (accumulated) {
        result.push({ style: { ...accStyle }, text: accumulated });
      }

      // Split long word across lines
      if (word.length > width) {
        let rest = word;
        while (rest.length > width) {
          result.push({ style: { ...accStyle }, text: rest.slice(0, width) });
          rest = rest.slice(width);
        }
        accumulated = rest;
        accStyle = { ...run.style };
      } else {
        accumulated = word;
        accStyle = { ...run.style };
      }
    }
    if (accumulated) {
      result.push({ style: { ...accStyle }, text: accumulated });
    }
  }

  return result;
}

/** Convert a styled segment into a DisplayLine with the block's base style applied. */
function applyStyle(base: DisplayStyle, segments: Array<{ style: DisplayStyle; text: string }>): Array<{ style: DisplayStyle; text: string }> {
  return segments.map((s) => ({
    style: { ...base, ...s.style },
    text: s.text,
  }));
}

export function blockToLines(block: MarkdownBlock, width: number): Array<{ style: DisplayStyle; text: string }> {
  switch (block.type) {
    case "paragraph":
      return applyStyle(styleForBlock(block), segmentToLines(block.segments, width));

    case "heading": {
      const headingStyle: DisplayStyle = { bold: true };
      const segments = segmentToLines(block.segments, width);
      if (block.level === 1) {
        const firstText = segments.length > 0 ? segments[0].text : "";
        return [{ style: { ...headingStyle, bold: true }, text: "▸ " + firstText }];
      }
      return segments.map((s) => ({ style: { ...headingStyle, bold: true }, text: s.text }));
    }

    case "code_block": {
      const codeLines = block.code.split("\n");
      const lines: Array<{ style: DisplayStyle; text: string }> = [];
      if (block.lang) {
        lines.push({ style: { dimColor: true, bold: true }, text: block.lang });
        lines.push({ style: { dimColor: true }, text: "" });
      }
      for (const line of codeLines) {
        lines.push({ style: { dimColor: true }, text: line });
      }
      return lines;
    }

    case "list_item": {
      const marker = block.ordered ? ` ${block.index}.` : " •";
      const indentStr = " ".repeat(block.indent * 2);
      const segments = segmentToLines(block.segments, width);
      return segments.map((s) => ({
        style: { dimColor: true, ...s.style },
        text: indentStr + marker + " " + s.text,
      }));
    }

    case "blockquote": {
      const segments = segmentToLines(block.segments, width);
      return segments.map((s) => ({
        style: { dimColor: true, ...s.style },
        text: "▸ " + s.text,
      }));
    }

    case "hr":
      return [{ style: { dimColor: true }, text: "─".repeat(Math.min(40, width)) }];
  }
}

function styleForBlock(block: MarkdownBlock): DisplayStyle {
  return {};
}

function stylesMatch(a: DisplayStyle, b: DisplayStyle): boolean {
  return a.bold === b.bold && a.dimColor === b.dimColor && a.color === b.color;
}

/**
 * High-level helper: parse markdown text into DisplayLine[] for the Chat component.
 * This is the main entry point — takes a string of markdown and returns
 * styled lines suitable for rendering.
 */
export function markdownToDisplayLines(markdown: string, width: number): Array<{
  text: string;
  color?: "black" | "red" | "green" | "yellow" | "blue" | "magenta" | "cyan" | "white";
  bold?: boolean;
  dimColor?: boolean;
}> {
  const blocks = parseMarkdown(markdown);
  const result: Array<{ style: DisplayStyle; text: string }> = [];

  for (const block of blocks) {
    const lines = blockToLines(block, width);
    result.push(...lines);

    // Blank line between blocks
    if (block.type !== "hr") {
      result.push({ style: {}, text: "" });
    }
  }

  // Convert to DisplayLine-compatible shape
  return result.map((r) => ({
    text: r.text,
    color: r.style.color,
    bold: r.style.bold,
    dimColor: r.style.dimColor,
  }));
}
