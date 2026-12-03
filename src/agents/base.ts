import { createAgent } from "langchain";
import {
  AIMessageChunk,
  HumanMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import type { LuminousConfig } from "../config/index.js";
import { resolveModelConfig } from "../config/index.js";
import type { McpRegistry } from "../mcp/registry.js";
import { createChatModel } from "../providers/index.js";
import { renderPromptBlock } from "../mcp/render.js";
import type { ApprovalService } from "../session/approvals.js";
import type { SessionBus } from "../session/events.js";
import type { LuminousTool, ToolContext } from "../tools/base.js";
import type { TaskReport } from "../types.js";
import { toolErrorMiddleware } from "./middleware.js";

export interface AgentDeps {
  cwd: string;
  config: LuminousConfig;
  bus: SessionBus;
  approvals: ApprovalService;
  mcp: McpRegistry;
}

export interface RunOptions {
  signal?: AbortSignal;
}

function textOf(message: BaseMessage): string {
  const content = message.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((block: any) => (block?.type === "text" ? block.text : ""))
      .filter(Boolean)
      .join("");
  }
  return "";
}

/**
 * Abstract base for Luminous agents. Wraps LangChain's createAgent:
 * each subclass declares its system prompt and tool whitelist, and run()
 * streams the agent loop while emitting events to the session bus.
 */
export abstract class BaseAgent {
  protected abstract systemPrompt(): string;
  protected abstract buildTools(ctx: ToolContext): LuminousTool[];

  readonly id = "agent";
  protected history: BaseMessage[] = [];

  constructor(protected deps: AgentDeps) {}

  getHistory(): BaseMessage[] {
    return [...this.history];
  }

  loadHistory(messages: BaseMessage[]): void {
    this.history = [...messages];
  }

  clearHistory(): void {
    this.history = [];
  }

  async run(task: string, options: RunOptions = {}): Promise<TaskReport> {
    const { bus, config, cwd } = this.deps;
    const modelCfg = resolveModelConfig(config);

    const tracker = { toolCallCount: 0 };
    const ctx: ToolContext = {
      cwd,
      agentId: this.id,
      bus,
      approvals: this.deps.approvals,
      signal: options.signal,
      tracker,
    };

    const agent = createAgent({
      model: createChatModel(modelCfg),
      tools: this.buildTools(ctx),
      systemPrompt: [this.systemPrompt(), renderPromptBlock(this.deps.mcp.list())]
        .filter(Boolean)
        .join("\n\n"),
      middleware: [toolErrorMiddleware],
    });

    bus.emit({ type: "agent:start", agentId: this.id, model: modelCfg.model, task });

    const inputMessages = [...this.history, new HumanMessage(task)];
    let tokensIn = 0;
    let tokensOut = 0;
    let finalMessages: BaseMessage[] = [];
    let status: TaskReport["status"] = "success";
    let errorText: string | undefined;

    try {
      const stream = await agent.stream(
        { messages: inputMessages },
        {
          streamMode: ["messages", "values"],
          recursionLimit: modelCfg.maxSteps,
          signal: options.signal,
        }
      );

      for await (const [mode, payload] of stream as AsyncIterable<[string, any]>) {
        if (mode === "messages") {
          const [message] = payload as [BaseMessage, Record<string, unknown>];
          if (message instanceof AIMessageChunk || message.getType?.() === "ai") {
            const text = textOf(message);
            if (text) bus.emit({ type: "agent:token", agentId: this.id, text });
            const usage = (message as AIMessageChunk).usage_metadata;
            if (usage) {
              tokensIn += usage.input_tokens ?? 0;
              tokensOut += usage.output_tokens ?? 0;
              bus.emit({
                type: "agent:usage",
                agentId: this.id,
                input: usage.input_tokens ?? 0,
                output: usage.output_tokens ?? 0,
              });
            }
          }
        } else if (mode === "values") {
          const state = payload as { messages?: BaseMessage[] };
          if (state.messages) {
            finalMessages = state.messages;
          }
        }
      }
    } catch (err) {
      const e = err as Error;
      if (options.signal?.aborted) {
        status = "cancelled";
        errorText = "Run stopped before the task completed.";
      } else if (e.name === "GraphRecursionError") {
        status = "step_cap";
        errorText = `Step cap of ${modelCfg.maxSteps} reached before the task completed.`;
      } else {
        status = "error";
        errorText = e.message;
      }
      if (status !== "cancelled") bus.emit({ type: "agent:error", agentId: this.id, error: errorText });
    }

    // LangGraph can also exit the loop cleanly on abort, so check the signal here too.
    if (options.signal?.aborted) status = "cancelled";

    if (finalMessages.length > 0) {
      this.history = finalMessages;
    } else {
      this.history = inputMessages;
    }

    const lastAi = [...finalMessages].reverse().find((m) => m.getType() === "ai");
    const summary = lastAi ? textOf(lastAi) : "";

    const report: TaskReport = {
      status,
      summary: summary || (errorText ?? ""),
      toolCallCount: tracker.toolCallCount,
      tokens: { input: tokensIn, output: tokensOut },
    };

    bus.emit({ type: "agent:done", agentId: this.id, report });
    return report;
  }
}
