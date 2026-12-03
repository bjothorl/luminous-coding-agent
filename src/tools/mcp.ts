import * as z from "zod";
import { LuminousTool, truncate, type ToolContext } from "./base.js";
import type { McpRegistry } from "../mcp/registry.js";
import { renderCallResult, renderCatalog, renderServerTools, toolNames } from "../mcp/render.js";

const schema = z.object({
  serverName: z
    .string()
    .optional()
    .describe("MCP server to call. Omit to list every configured server and its tools."),
  input: z
    .union([
      z.object({
        toolName: z
          .string()
          .optional()
          .describe("Tool to execute on the server. Omit to list that server's tools and their parameter schemas."),
        inputParameters: z
          .union([z.record(z.string(), z.unknown()), z.string()])
          .optional()
          .describe("Arguments for the tool as a JSON object, or a JSON string"),
      }),
      z.string(),
    ])
    .optional()
    .describe("What to run: { toolName, inputParameters }"),
});

type McpInput = z.infer<typeof schema>;

interface McpCall {
  toolName?: string;
  inputParameters?: unknown;
}

const MAX_OUTPUT = 30_000;

/**
 * The single MCP tool. Three modes: no serverName lists every server, a
 * serverName lists that server's tools with schemas, and toolName executes.
 * Discovery is never approval-gated; execution is, unless the tool is
 * read-only or the server entry sets auto_approve.
 */
export class McpTool extends LuminousTool<typeof schema> {
  name = "Mcp";
  description =
    "Calls a tool on an MCP server configured in .luminous/config.json (mcpServers). " +
    "Call with no serverName to list every configured server and its tools; call with " +
    "serverName only to list that server's tools with their parameter schemas; call with " +
    "serverName and input.toolName to execute, passing input.inputParameters as the tool's " +
    "arguments. Discover before you call - do not guess tool names or arguments.";
  schema = schema;

  constructor(ctx: ToolContext, private registry: McpRegistry) {
    super(ctx);
  }

  protected describeCall(input: McpInput): string {
    if (!input.serverName) return "(list servers)";
    const call = asObject(input.input) as McpCall;
    if (!call.toolName) return input.serverName;
    return `${input.serverName}/${call.toolName} ${compact(asObject(call.inputParameters))}`;
  }

  protected async execute(input: McpInput): Promise<string> {
    if (!input.serverName) {
      return truncate(renderCatalog(await this.registry.ensureAll(this.ctx.signal)), MAX_OUTPUT);
    }

    const server = await this.registry.ensure(input.serverName, this.ctx.signal);
    if (!server) {
      const known = this.registry.list().map((s) => s.name).join(", ") || "(none)";
      return `Error: unknown MCP server "${input.serverName}". Configured servers: ${known}`;
    }

    const call = asObject(input.input) as McpCall;
    if (!call.toolName) {
      return truncate(renderServerTools(server), MAX_OUTPUT);
    }

    if (server.status !== "connected") {
      return `Error: server "${server.name}" is ${server.status}${server.error ? `: ${server.error}` : ""}`;
    }

    const def = server.tools.find((t) => t.name === call.toolName);
    if (!def) {
      return `Error: server "${server.name}" has no tool "${call.toolName}". Tools: ${toolNames(server)}`;
    }

    const args = asObject(call.inputParameters);
    const validator = this.registry.validator(server, def);
    const parsed = validator.safeParse(args);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((i) => `  ${i.path.join(".") || "(root)"}: ${i.message}`).join("\n");
      return `Error: input does not match the tool schema:\n${issues}\nExpected: ${JSON.stringify(def.inputSchema)}`;
    }

    const detail = `${server.name}/${def.name} ${compact(args)}`;
    const readOnly = def.annotations?.readOnlyHint === true;
    if (!server.config.auto_approve && !readOnly) {
      const ok = await this.ctx.approvals.require("mcp", detail, this.ctx.agentId);
      if (!ok) return "Error: user denied permission to call this MCP tool.";
    }

    // The connection can drop while the approval prompt is open, so re-read it.
    const client = server.client;
    if (!client) {
      return `Error: server "${server.name}" is ${server.status}${server.error ? `: ${server.error}` : ""}`;
    }

    const result = await client.callTool(
      { name: def.name, arguments: parsed.data as Record<string, unknown> },
      undefined,
      { signal: this.ctx.signal, timeout: server.config.timeout_ms }
    );

    return truncate(renderCallResult(result), MAX_OUTPUT);
  }
}

/** Accepts an object or a JSON string, so a caller that stringifies still works. */
function asObject(value: unknown): Record<string, unknown> {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" ? (value as Record<string, unknown>) : {};
}

function compact(value: unknown): string {
  if (value === undefined) return "";
  const flat = JSON.stringify(value);
  return flat.length > 120 ? `${flat.slice(0, 120)}...` : flat;
} 
