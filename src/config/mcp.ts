import * as z from "zod";

/**
 * One MCP server entry. This is the standard `mcpServers` JSON shape
 * (`command`/`args`/`env` for stdio, `url`/`headers` for http), plus a few
 * Luminous extras (`description`, `disabled`, `timeout_ms`, `auto_approve`).
 * `transport` is canonical; `type` is accepted as an alias.
 */
export const McpServerSchema = z
  .object({
    /** Defaults to stdio when `command` is set, otherwise http. */
    transport: z.enum(["stdio", "http", "sse"]).optional(),
    /** Alias for `transport` (the key Claude Code / VS Code / Cursor use). */
    type: z.enum(["stdio", "http", "sse"]).optional(),
    /** Shown to the agent in the system prompt; what this server is for. */
    description: z.string().optional(),
    command: z.string().optional(),
    args: z.array(z.string()).default([]),
    env: z.record(z.string(), z.string()).default({}),
    url: z.string().optional(),
    headers: z.record(z.string(), z.string()).default({}),
    /** Keep the entry but do not connect to it. */
    disabled: z.boolean().default(false),
    /** Per-request timeout in ms. */
    timeout_ms: z.number().int().positive().max(600_000).default(30_000),
    /** Skip the y/n approval gate for this server's tools. */
    auto_approve: z.boolean().default(false),
  })
  .superRefine((server, ctx) => {
    const transport = mcpTransport(server);
    if (transport === "stdio") {
      if (!server.command) {
        ctx.addIssue({ code: "custom", message: "stdio servers need a command", path: ["command"] });
      }
    } else if (!server.url) {
      ctx.addIssue({ code: "custom", message: `${transport} servers need a url`, path: ["url"] });
    }
  });

export type McpServerConfig = z.infer<typeof McpServerSchema>;

/** Resolved transport for an entry (the standard shape implies it). */
export function mcpTransport(server: McpServerConfig): "stdio" | "http" | "sse" {
  return server.transport ?? server.type ?? (server.url && !server.command ? "http" : "stdio");
}

/** Human-readable target for the TUI / status line. */
export function mcpTarget(server: McpServerConfig): string {
  if (mcpTransport(server) === "stdio") {
    return [server.command, ...server.args].filter(Boolean).join(" ");
  }
  return server.url ?? "";
} 
