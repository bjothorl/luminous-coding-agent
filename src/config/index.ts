import os from "node:os";
import path from "node:path";
import * as z from "zod";
import { McpServerSchema } from "./mcp.js";
import { ConfigError, deepMerge, readJsonIfExists } from "./util.js";

export { ConfigError } from "./util.js";

const VisionSchema = z.object({
  /** The chat model can accept image content blocks (needs a vision-capable model). */
  enabled: z.boolean().default(false),
});

const ConfigSchema = z.object({
  /** Default OpenAI-compatible endpoint (your llama.cpp server). */
  baseURL: z.string().default("http://localhost:8080/v1"),
  /** llama.cpp ignores the key but the OpenAI client requires one. */
  apiKey: z.string().default("sk-local"),
  /** Default model name (as exposed by the server's /v1/models). */
  model: z.string().default("default"),
  temperature: z.number().default(0.2),
  maxSteps: z.number().int().positive().default(80),
  vision: VisionSchema.default({ enabled: false }),
  /** Standard MCP server map: { name: { command, args, env } } or { name: { url, headers } }. */
  mcpServers: z.record(z.string(), McpServerSchema).default({}),
});

export type LuminousConfig = z.infer<typeof ConfigSchema>;

export interface ResolvedModelConfig {
  baseURL: string;
  model: string;
  apiKey: string;
  temperature: number;
  maxSteps: number;
}

export function globalConfigPath(): string {
  return path.join(os.homedir(), ".luminous", "config.json");
}

export function projectConfigPath(cwd: string): string {
  return path.join(cwd, ".luminous", "config.json");
}

/**
 * Load ~/.luminous/config.json merged with <project>/.luminous/config.json.
 * When no apiKey is configured in either file, falls back to the
 * LUMINOUS_API_KEY or OPENAI_API_KEY environment variable.
 */
export function loadConfig(cwd: string): LuminousConfig {
  const globalCfg = readJsonIfExists(globalConfigPath()) ?? {};
  const projectCfg = readJsonIfExists(projectConfigPath(cwd)) ?? {};
  const merged = deepMerge(globalCfg, projectCfg);
  if (typeof merged.apiKey !== "string" || merged.apiKey.length === 0) {
    const envKey = process.env.LUMINOUS_API_KEY ?? process.env.OPENAI_API_KEY;
    if (envKey) merged.apiKey = envKey;
  }
  const result = ConfigSchema.safeParse(merged);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  ${i.path.join(".")}: ${i.message}`)
      .join("\n");
    throw new ConfigError(
      `Config validation failed:\n${issues}\n\nCheck ${globalConfigPath()} and ${projectConfigPath(cwd)}`
    );
  }
  return result.data;
}

export function resolveModelConfig(config: LuminousConfig): ResolvedModelConfig {
  return {
    baseURL: config.baseURL,
    model: config.model,
    apiKey: config.apiKey,
    temperature: config.temperature,
    maxSteps: config.maxSteps,
  };
}
