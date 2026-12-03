import * as z from "zod";
import { Client } from "@modelcontextprotocol/sdk/client";
import { StdioClientTransport, getDefaultEnvironment } from "@modelcontextprotocol/sdk/client/stdio.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { Tool as McpToolDefinition } from "@modelcontextprotocol/sdk/types.js";
import type { McpServerConfig } from "../config/mcp.js";
import { mcpTarget, mcpTransport } from "../config/mcp.js";

/** zod's fromJSONSchema wants the spec JSON Schema type; the SDK's is looser. */
type FromJsonSchemaInput = Parameters<typeof z.fromJSONSchema>[0];

export type McpStatus = "not connected" | "connected" | "error" | "disabled";

export interface McpServerHandle {
  name: string;
  config: McpServerConfig;
  transport: "stdio" | "http" | "sse";
  target: string;
  status: McpStatus;
  tools: McpToolDefinition[];
  error?: string;
  /** Tail of the server's stderr (stdio) - usually the real reason for a failure. */
  stderr?: string;
  client?: Client;
  /** True while we are closing on purpose, so onclose is not read as a failure. */
  closing?: boolean;
}

const CONNECT_TIMEOUT_MS = 15_000;
const MAX_TOOL_PAGES = 10;
const STDERR_TAIL = 400;

/**
 * Holds the configured MCP servers and connects them lazily: a server is only
 * dialled when the Mcp tool actually uses it. Connections, tool lists and
 * compiled input schemas are cached, and failures are recorded on the handle
 * instead of thrown, so one dead server cannot take the session down.
 */
export class McpRegistry {
  private entries = new Map<string, McpServerHandle>();
  private pending = new Map<string, Promise<McpServerHandle>>();
  private validators = new Map<string, z.ZodTypeAny>();

  constructor(servers: Record<string, McpServerConfig>) {
    for (const [name, config] of Object.entries(servers)) {
      this.entries.set(name, {
        name,
        config,
        transport: mcpTransport(config),
        target: mcpTarget(config),
        status: config.disabled ? "disabled" : "not connected",
        tools: [],
      });
    }
  }

  /** Snapshot without connecting - what /mcp shows. */
  list(): McpServerHandle[] {
    return [...this.entries.values()];
  }

  /** Connects on first use (and retries after a failure), caching the result. */
  async ensure(name: string, signal?: AbortSignal): Promise<McpServerHandle | undefined> {
    const entry = this.entries.get(name);
    return entry ? this.ensureEntry(entry, signal) : undefined;
  }

  /** Connects every enabled server (the Mcp tool's discovery mode). */
  async ensureAll(signal?: AbortSignal): Promise<McpServerHandle[]> {
    const out: McpServerHandle[] = [];
    for (const entry of this.entries.values()) out.push(await this.ensureEntry(entry, signal));
    return out;
  }

  private async ensureEntry(entry: McpServerHandle, signal?: AbortSignal): Promise<McpServerHandle> {
    if (entry.config.disabled) return entry;
    if (entry.status === "connected" && entry.client) return entry;

    const inFlight = this.pending.get(entry.name);
    if (inFlight) return inFlight;

    const connecting = this.connect(entry, signal);
    this.pending.set(entry.name, connecting);
    try {
      return await connecting;
    } finally {
      this.pending.delete(entry.name);
    }
  }

  /** Cached zod validator for a tool's JSON Schema, so bad input fails locally. */
  validator(entry: McpServerHandle, def: McpToolDefinition): z.ZodTypeAny {
    const key = `${entry.name}/${def.name}`;
    const cached = this.validators.get(key);
    if (cached) return cached;
    const schema = z.fromJSONSchema(def.inputSchema as FromJsonSchemaInput);
    this.validators.set(key, schema);
    return schema;
  }

  /** A re-connect can change the tool list, so drop this server's cached schemas. */
  private dropValidators(name: string): void {
    const prefix = `${name}/`;
    for (const key of this.validators.keys()) {
      if (key.startsWith(prefix)) this.validators.delete(key);
    }
  }

  async close(): Promise<void> {
    for (const entry of this.entries.values()) {
      if (!entry.client) continue;
      entry.closing = true;
      await entry.client.close().catch(() => undefined);
      entry.closing = false;
      entry.client = undefined;
      if (entry.status === "connected") entry.status = "not connected";
      entry.tools = [];
    }
    this.validators.clear();
  }

  private async connect(entry: McpServerHandle, signal?: AbortSignal): Promise<McpServerHandle> {
    const client = new Client({ name: "luminous", version: "0.1.0" });
    entry.stderr = undefined; // do not carry a previous attempt's stderr into this one

    try {
      const transport = buildTransport(entry);
      await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS, signal });
      entry.tools = await listAllTools(client);
      entry.client = client;
      entry.status = "connected";
      entry.error = undefined;
      this.dropValidators(entry.name);

      // A server can die after connecting (stdio child exits, http session ends).
      // Mark it so the next ensure() re-dials instead of reusing a dead client.
      client.onclose = () => {
        if (entry.closing) return;
        entry.client = undefined;
        entry.status = "error";
        entry.error = entry.stderr || "connection closed";
        entry.tools = [];
      };
    } catch (err) {
      entry.status = "error";
      // For stdio, stderr usually explains what the protocol error only reports.
      entry.error = entry.stderr || (err as Error).message;
      entry.tools = [];
      await client.close().catch(() => undefined);
    }

    return entry;
  }
}

async function listAllTools(client: Client): Promise<McpToolDefinition[]> {
  const all: McpToolDefinition[] = [];
  let cursor: string | undefined;
  for (let page = 0; page < MAX_TOOL_PAGES; page++) {
    const result = await client.listTools(cursor ? { cursor } : undefined);
    all.push(...result.tools);
    cursor = result.nextCursor;
    if (!cursor) break;
  }
  return all;
}

function buildTransport(entry: McpServerHandle): Transport {
  const server = entry.config;

  if (entry.transport === "stdio") {
    const stdio = new StdioClientTransport({
      command: server.command ?? "",
      args: server.args,
      env: { ...getDefaultEnvironment(), ...server.env },
      // Piped so child noise does not scribble over the TUI; kept as the error hint.
      stderr: "pipe",
    });
    const stream = stdio.stderr;
    if (stream) {
      let tail = "";
      stream.on("data", (chunk: Buffer) => {
        tail = (tail + chunk.toString("utf8")).slice(-STDERR_TAIL);
        entry.stderr = tail.trim();
      });
    }
    return stdio;
  }

  const url = new URL(server.url ?? "");
  const requestInit = Object.keys(server.headers).length > 0 ? { headers: server.headers } : undefined;
  if (entry.transport === "sse") return new SSEClientTransport(url, { requestInit });
  return new StreamableHTTPClientTransport(url, { requestInit });
} 
