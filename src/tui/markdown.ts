/**
 * Terminal-width-aware markdown formatter.
 *
 * Assistant text arrives as markdown; this turns it into display lines that fit
 * the window: word wrap, hanging indents for lists, tables whose columns shrink
 * to the terminal, fenced code kept verbatim, and inline styles.
 */

export type MarkdownColor =
  | "black"
  | "red"
  | "green"
  | "yellow"
  | "blue"
  | "magenta"
  | "cyan"
  | "white";

export interface MarkdownStyle {
  color?: MarkdownColor;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  dimColor?: boolean;
}

export interface MarkdownSegment {
  text: string;
  style?: MarkdownStyle;
}

/** One terminal row: styled segments rendered left to right. */
export interface MarkdownLine {
  segments: MarkdownSegment[];
}

const BULLET = "\u2022";
const RULE = "\u2500";
const QUOTE_MARK = "\u2502";
const TABLE_MARK = "\u2502";

/** Columns a string occupies in the terminal (wide chars count as 2). */
export function displayWidth(text: string): number {
  let width = 0;
  for (const char of text) {
    const cp = char.codePointAt(0)!;
    if (cp < 0x20 || cp === 0x7f) continue; // control chars print nothing
    if (cp >= 0x0300 && cp <= 0x036f) continue; // combining marks
    width += isWide(cp) ? 2 : 1;
  }
  return width;
}

function isWide(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0x303e) ||
    (cp >= 0x3041 && cp <= 0x33ff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf000 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3fffd)
  );
}

const INLINE_RE =
  /(\*\*[^*]+\*\*|__[^_]+__|`[^`]+`|\*[^*\n]+\*|_[^_\n]+_|\[[^\]]+\]\([^)]+\))/;

/** Splits one logical line into styled inline segments (bold / italic / code / links). */
function parseInline(text: string, base: MarkdownStyle): MarkdownSegment[] {
  const segments: MarkdownSegment[] = [];
  let rest = text;

  while (rest.length > 0) {
    const match = INLINE_RE.exec(rest);
    if (!match) {
      segments.push({ text: rest, style: base });
      break;
    }

    const index = match.index ?? 0;
    if (index > 0) segments.push({ text: rest.slice(0, index), style: base });

    const token = match[0];
    if (token.startsWith("`")) {
      segments.push({ text: token.slice(1, -1), style: { ...base, color: "yellow" } });
    } else if (token.startsWith("**") || token.startsWith("__")) {
      segments.push({ text: token.slice(2, -2), style: { ...base, bold: true } });
    } else if (token.startsWith("[")) {
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      const label = link?.[1] ?? token;
      const url = link?.[2];
      segments.push({ text: label, style: { ...base, underline: true } });
      if (url && url !== label) segments.push({ text: ` (${url})`, style: { ...base, dimColor: true } });
    } else {
      segments.push({ text: token.slice(1, -1), style: { ...base, italic: true } });
    }

    rest = rest.slice(index + token.length);
  }

  return segments;
}

/** Whitespace / word tokens, so wrapping keeps styles attached to the right run. */
function tokenize(text: string): string[] {
  return text.match(/\s+|\S+/g) ?? [];
}

/** Truncates to `max` display columns. */
export function truncateWidth(text: string, max: number): string {
  if (displayWidth(text) <= max) return text;
  let out = "";
  let used = 0;
  for (const char of text) {
    const charWidth = Math.max(1, displayWidth(char));
    if (used + charWidth > max - 1) break;
    out += char;
    used += charWidth;
  }
  return `${out}…`;
}

/**
 * Greedy word wrap of already-styled segments to `width` columns.
 *
 * A newline is a hard break, not a wrappable gap: every returned row is exactly
 * one terminal row, so wrapping happens at the chat width instead of wherever
 * the terminal happens to break a multi-line blob.
 */
export function wrapSegments(segments: MarkdownSegment[], width: number): MarkdownLine[] {
  const w = Math.max(1, width);
  const lines: MarkdownLine[] = [];
  let current: MarkdownSegment[] = [];
  let used = 0;

  const flush = () => {
    if (current.length > 0) {
      lines.push({ segments: current });
      current = [];
      used = 0;
    }
  };

  for (const segment of segments) {
    const parts = segment.text.split("\n");

    for (let i = 0; i < parts.length; i++) {
      if (i > 0) {
        // End the row here; an empty row is a real blank line.
        lines.push({ segments: current.length > 0 ? current : [{ text: " ", style: segment.style }] });
        current = [];
        used = 0;
      }

      for (const token of tokenize(parts[i])) {
        const space = /^\s+$/.test(token);
        const tokenWidth = displayWidth(token);

        if (space) {
          if (used === 0 || used + tokenWidth > w) continue; // never start or overflow with a gap
          current.push({ text: token, style: segment.style });
          used += tokenWidth;
          continue;
        }

        if (used + tokenWidth > w) {
          flush();
          if (tokenWidth > w) {
            // Hard-break an over-long word (long paths, URLs) by display width.
            let currentWord = "";
            let wordUsed = 0;
            for (const char of token) {
              const charWidth = Math.max(1, displayWidth(char));
              if (wordUsed + charWidth > w) {
                lines.push({ segments: [{ text: currentWord, style: segment.style }] });
                currentWord = "";
                wordUsed = 0;
              }
              currentWord += char;
              wordUsed += charWidth;
            }
            current.push({ text: currentWord, style: segment.style });
            used = wordUsed;
            continue;
          }
        }

        current.push({ text: token, style: segment.style });
        used += tokenWidth;
      }
    }
  }

  flush();
  return lines.length > 0 ? lines : [{ segments: [{ text: " " }] }];
}

/** Prefixes the first row and hanging-indents the wrapped continuation rows. */
function lineWith(prefix: string, content: string, width: number, style: MarkdownStyle): MarkdownLine[] {
  const indent = displayWidth(prefix);
  const wrapped = wrapSegments(parseInline(content, style), Math.max(1, width - indent));
  return wrapped.map((line, i) => ({
    segments: [{ text: i === 0 ? prefix : " ".repeat(indent), style }, ...line.segments],
  }));
}

type Align = "left" | "center" | "right";

type TableBlock = { type: "table"; rows: string[][]; aligns: Align[]; header: boolean };

type Block =
  | { type: "code"; info: string; lines: string[] }
  | TableBlock
  | { type: "heading"; level: number; text: string }
  | { type: "rule" }
  | { type: "quote"; lines: string[] }
  | { type: "list"; items: { marker: string; content: string }[] }
  | { type: "paragraph"; lines: string[] };

const FENCE_RE = /^\s*```(.*)$/;
const HEADING_RE = /^(#{1,6})\s+(.*)$/;
const RULE_RE = /^\s*(-{3,}|\*{3,}|_{3,})\s*$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;
const LIST_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TABLE_SEP_RE = /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)+\|?\s*$/;

function splitRow(line: string): string[] {
  return line
    .replace(/^\s*\|/, "")
    .replace(/\|\s*$/, "")
    .split("|")
    .map((cell) => cell.trim());
}

function parseBlocks(source: string[]): Block[] {
  const blocks: Block[] = [];
  let i = 0;

  while (i < source.length) {
    const line = source[i];

    if (line.trim() === "") {
      i++;
      continue;
    }

    const fence = FENCE_RE.exec(line);
    if (fence) {
      const info = fence[1].trim();
      const body: string[] = [];
      i++;
      while (i < source.length && !FENCE_RE.test(source[i])) {
        body.push(source[i]);
        i++;
      }
      i++; // consume closing fence
      blocks.push({ type: "code", info, lines: body });
      continue;
    }

    if (line.includes("|") && i + 1 < source.length && TABLE_SEP_RE.test(source[i + 1])) {
      const aligns = splitRow(source[i + 1]).map((cell) =>
        cell.startsWith(":") && cell.endsWith(":")
          ? "center"
          : cell.endsWith(":")
            ? "right"
            : "left"
      );
      const pad = (row: string[]) =>
        row.length === aligns.length ? row : row.concat(Array(Math.max(0, aligns.length - row.length)).fill(""));
      const rows = [pad(splitRow(line))];
      i += 2;
      while (i < source.length && source[i].includes("|") && source[i].trim() !== "") {
        rows.push(pad(splitRow(source[i])));
        i++;
      }
      blocks.push({ type: "table", rows, aligns, header: true });
      continue;
    }

    const heading = HEADING_RE.exec(line);
    if (heading) {
      blocks.push({ type: "heading", level: heading[1].length, text: heading[2] });
      i++;
      continue;
    }

    if (RULE_RE.test(line)) {
      blocks.push({ type: "rule" });
      i++;
      continue;
    }

    if (QUOTE_RE.test(line)) {
      const body: string[] = [];
      while (i < source.length && QUOTE_RE.test(source[i])) {
        body.push(QUOTE_RE.exec(source[i])![1]);
        i++;
      }
      blocks.push({ type: "quote", lines: body });
      continue;
    }

    if (LIST_RE.test(line)) {
      const items: { marker: string; content: string }[] = [];
      while (i < source.length && LIST_RE.test(source[i])) {
        const m = LIST_RE.exec(source[i])!;
        items.push({ marker: `${m[1]}${m[2]}`, content: m[3] });
        i++;
        // Continuation lines belonging to the current item.
        while (i < source.length && source[i].startsWith("  ") && source[i].trim() !== "" && !LIST_RE.test(source[i])) {
          items[items.length - 1].content += " " + source[i].trim();
          i++;
        }
      }
      blocks.push({ type: "list", items });
      continue;
    }

    const paragraph: string[] = [];
    while (
      i < source.length &&
      source[i].trim() !== "" &&
      !HEADING_RE.test(source[i]) &&
      !RULE_RE.test(source[i]) &&
      !QUOTE_RE.test(source[i]) &&
      !LIST_RE.test(source[i]) &&
      !FENCE_RE.test(source[i])
    ) {
      paragraph.push(source[i]);
      i++;
    }
    blocks.push({ type: "paragraph", lines: paragraph });
  }

  return blocks;
}

const CODE_STYLE: MarkdownStyle = { color: "yellow" };
const HEADING_STYLE: MarkdownStyle = { color: "magenta", bold: true };
const TABLE_STYLE: MarkdownStyle = { dimColor: true };

function blankLine(): MarkdownLine {
  return { segments: [{ text: " " }] };
}

function plainLine(text: string, style: MarkdownStyle): MarkdownLine {
  return { segments: [{ text, style }] };
}

/** Hard-breaks a verbatim line (code blocks keep their exact content). */
function hardBreak(text: string, width: number, style: MarkdownStyle): MarkdownLine[] {
  if (displayWidth(text) <= width) return [plainLine(text, style)];
  const lines: MarkdownLine[] = [];
  let current = "";
  let used = 0;

  for (const char of text) {
    const charWidth = Math.max(1, displayWidth(char));
    if (used + charWidth > width) {
      lines.push(plainLine(current, style));
      current = "";
      used = 0;
    }
    current += char;
    used += charWidth;
  }

  if (current.length > 0) lines.push(plainLine(current, style));
  return lines;
}

function renderBlock(block: Block, width: number): MarkdownLine[] {
  switch (block.type) {
    case "code": {
      const lines = block.info ? [plainLine(block.info, { dimColor: true })] : [];
      for (const line of block.lines) lines.push(...hardBreak(line, width, CODE_STYLE));
      return lines;
    }

    case "heading": {
      const lines = wrapSegments(parseInline(block.text, HEADING_STYLE), width);
      if (block.level <= 2) lines.push(plainLine(RULE.repeat(width), { dimColor: true }));
      return lines;
    }

    case "rule":
      return [plainLine(RULE.repeat(width), { dimColor: true })];

    case "quote": {
      const lines: MarkdownLine[] = [];
      for (const line of block.lines) {
        lines.push(...lineWith(`${QUOTE_MARK} `, line, width, { dimColor: true }));
      }
      return lines;
    }

    case "list": {
      const lines: MarkdownLine[] = [];
      for (const item of block.items) {
        const marker = block.items.length > 1 && item.marker === "-" ? BULLET : item.marker;
        lines.push(...lineWith(`${marker} `, item.content, width, {}));
      }
      return lines;
    }

    case "table":
      return renderTable(block, width);

    default: {
      const lines: MarkdownLine[] = [];
      for (const line of block.lines) lines.push(...wrapSegments(parseInline(line, {}), width));
      return lines;
    }
  }
}

/** Column widths sized to content, then shrunk so the table fits the terminal. */
function renderTable(block: TableBlock, width: number): MarkdownLine[] {
  const columns = block.aligns.length;
  if (columns === 0 || block.rows.length === 0) return [];

  const cells = block.rows.map((row, r) =>
    row.map((cell) => parseInline(cell, block.header && r === 0 ? { bold: true } : {}))
  );
  const natural: number[] = [];
  for (let c = 0; c < columns; c++) {
    let widest = 0;
    for (const row of cells) {
      const cellWidth = row[c].reduce((sum, segment) => sum + displayWidth(segment.text), 0);
      widest = Math.max(widest, cellWidth);
    }
    natural.push(widest);
  }

  // Too narrow for a grid at all: fall back to plain wrapped rows.
  if (columns * 1 + (columns - 1) * 1 > width) {
    const lines: MarkdownLine[] = [];
    for (const row of cells) {
      const joined: MarkdownSegment[] = [];
      for (let c = 0; c < columns; c++) {
        if (c > 0) joined.push({ text: " | ", style: TABLE_STYLE });
        joined.push(...row[c]);
      }
      lines.push(...wrapSegments(joined, width));
    }
    return lines;
  }

  // Prefer roomy separators, then narrow them, then shrink columns.
  let gap = ` ${TABLE_MARK} `;
  const fits = (candidate: number[], separator: string) =>
    candidate.reduce((sum, w) => sum + w, 0) + (columns - 1) * displayWidth(separator) <= width;

  if (!fits(natural, gap)) {
    if (!fits(natural.map(() => 1), gap)) gap = TABLE_MARK;
    const widths = natural.slice();
    while (!fits(widths, gap)) {
      const widestIndex = widths.indexOf(Math.max(...widths));
      if (widths[widestIndex] <= 1) break;
      widths[widestIndex] -= 1;
    }
    return renderGrid(cells, widths, gap, block);
  }

  return renderGrid(cells, natural, gap, block);
}

function renderGrid(
  cells: MarkdownSegment[][][],
  widths: number[],
  gap: string,
  block: TableBlock
): MarkdownLine[] {
  const columns = widths.length;

  const pad = (text: string, w: number, align: Align): string => {
    const missing = w - displayWidth(text);
    if (missing <= 0) return text;
    if (align === "right") return " ".repeat(missing) + text;
    if (align === "center") {
      const left = Math.floor(missing / 2);
      return " ".repeat(left) + text + " ".repeat(missing - left);
    }
    return text + " ".repeat(missing);
  };

  const lines: MarkdownLine[] = [];
  for (let r = 0; r < cells.length; r++) {
    const wrapped = cells[r].map((cell, c) => wrapSegments(cell, widths[c]));
    const height = Math.max(1, ...wrapped.map((cell) => cell.length));
    for (let row = 0; row < height; row++) {
      const segments: MarkdownSegment[] = [];
      for (let c = 0; c < columns; c++) {
        const cell = wrapped[c][row] ?? { segments: [{ text: " ".repeat(widths[c]) }] };
        const text = cell.segments.map((s) => s.text).join("");
        segments.push({ text: pad(text, widths[c], block.aligns[c]) });
        if (c < columns - 1) segments.push({ text: gap, style: TABLE_STYLE });
      }
      lines.push({ segments });
    }
    if (block.header && r === 0) {
      lines.push(plainLine(widths.map((w) => RULE.repeat(w)).join(gap), TABLE_STYLE));
    }
  }

  return lines;
}

/** Formats markdown into terminal rows that fit `width` columns. */
export function formatMarkdown(text: string, width: number): MarkdownLine[] {
  // Never wrap wider than the caller asked for, or rows get clipped.
  const w = Math.max(1, width);
  const blocks = parseBlocks(text.replace(/\r\n/g, "\n").split("\n"));
  const lines: MarkdownLine[] = [];

  for (const block of blocks) {
    if (lines.length > 0) lines.push(blankLine());
    lines.push(...renderBlock(block, w));
  }

  return lines;
}
