import type { CompatibilityCallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { McpServerHandle } from "./registry.js";

/** All servers with their tools - the Mcp tool's discovery mode. */
export function renderCatalog(servers: McpServerHandle[]): string {
  if (servers.length === 0) {
    return "No MCP servers configured. Add an \"mcpServers\" block to .luminous/config.json.";
  }

  const lines: string[] = ["MCP servers:"];
  for (const server of servers) {
    lines.push(`  ${server.name} [${server.transport}] ${server.target} - ${server.status}`);
    if (server.error) lines.push(`    error: ${server.error}`);
    if (server.tools.length === 0) {
      lines.push("    (no tools)");
      continue;
    }
    for (const tool of server.tools) {
      lines.push(`    ${tool.name}${tool.description ? ` - ${oneLine(tool.description)}` : ""}`);
    }
  }
  return lines.join("\n");
}

/** One server's tools with their parameter schemas. */
export function renderServerTools(server: McpServerHandle): string {
  if (server.status !== "connected") {
    return `Server "${server.name}" is ${server.status}${server.error ? `: ${server.error}` : ""}`;
  }
  if (server.tools.length === 0) return `Server "${server.name}" has no tools.`;

  const lines: string[] = [`Server "${server.name}" (${server.transport}): ${server.tools.length} tools`];
  for (const tool of server.tools) {
    lines.push(`  ${tool.name}${tool.title ? ` (${tool.title})` : ""}`);
    if (tool.description) lines.push(`    ${oneLine(tool.description)}`);
    lines.push(`    input: ${JSON.stringify(tool.inputSchema)}`);
    if (tool.outputSchema) lines.push(`    output: ${JSON.stringify(tool.outputSchema)}`);
  }
  return lines.join("\n");
}

/** Flattens a CallToolResult into text for the model (the chat model is text-only). */
export function renderCallResult(result: CompatibilityCallToolResult): string {
  const parts: string[] = [];

  // Legacy (protocol 2024-10-07) shape: { toolResult: unknown }.
  if (!Array.isArray(result.content)) {
    const legacy = (result as { toolResult?: unknown }).toolResult;
    if (legacy === undefined) return "(no output)";
    return typeof legacy === "string" ? legacy : JSON.stringify(legacy, null, 2);
  }

  for (const block of result.content) {
    if (block.type === "text") {
      parts.push(block.text);
    } else if (block.type === "image" || block.type === "audio") {
      const size = block.data ? `, ${block.data.length} bytes` : "";
      parts.push(`[${block.type}: ${block.mimeType ?? "unknown"}${size}]`);
    } else if (block.type === "resource") {
      const resource = block.resource as { uri?: string; text?: string } | undefined;
      parts.push(`[resource: ${resource?.uri ?? "unknown"}${resource?.text ? ` ${resource.text}` : ""}]`);
    } else if (block.type === "resource_link") {
      parts.push(`[resource link: ${block.uri}]`);
    } else {
      parts.push(JSON.stringify(block));
    }
  }

  if (result.structuredContent) parts.push(JSON.stringify(result.structuredContent, null, 2));

  const body = parts.filter(Boolean).join("\n").trim();
  if (!body) return "(no output)";
  return result.isError ? `Error: ${body}` : body;
}

/** /mcp in the TUI: status snapshot, never connects. */
export function renderStatus(servers: McpServerHandle[]): string {
  if (servers.length === 0) return "No MCP servers configured.";
  const lines = servers.map((s) => {
    const head = `${s.name}  ${s.transport}  ${s.status}  ${s.target}`;
    return s.error ? `${head}\n  ${s.error}` : `${head}  ${s.tools.length} tools`;
  });
  return lines.join("\n");
}

/**
 * The system prompt block: name plus the configured description. Reads the
 * config only - it never connects, so the prompt costs nothing to build.
 */
export function renderPromptBlock(servers: McpServerHandle[]): string {
  const usable = servers.filter((s) => !s.config.disabled);
  if (usable.length === 0) return "";

  const lines = usable.map((s) =>
    s.config.description ? `- ${s.name}: ${oneLine(s.config.description)}` : `- ${s.name}`
  );
  return ["MCP servers (use the Mcp tool):", ...lines].join("\n");
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function toolNames(server: McpServerHandle): string {
  return server.tools.map((t) => t.name).join(", ") || "(none)";
} 
