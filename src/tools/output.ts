/**
 * Multimodal content block. `source_type` is required: without it the block is
 * not recognised as a data block and reaches the API unconverted. `detail` is
 * the only metadata key the OpenAI converter reads.
 */
export interface ImageContentBlock {
  type: "image";
  source_type: "base64";
  mime_type: string;
  data: string;
  metadata?: { detail?: "low" | "high" | "auto" };
}

export interface TextContentBlock {
  type: "text";
  text: string;
}

/** Tool output: plain text, or content blocks when the model can see images. */
export type ToolOutput = string | Array<ImageContentBlock | TextContentBlock>

/**
 * How a tool result looks in the TUI and the chat log. Image blocks render as a
 * placeholder line here; the persisted agent history keeps the full block.
 */
export function renderOutput(output: ToolOutput): string {
  if (typeof output === "string") return output;
  const parts: string[] = [];
  for (const block of output) {
    if (block.type === "text") parts.push(block.text);
    else if (block.type === "image") parts.push(`[image: ${block.mime_type}, ${block.data.length} bytes]`);
    else parts.push(JSON.stringify(block));
  }
  return parts.join("\n") || "(no output)";
}
