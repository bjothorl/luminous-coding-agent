import type { LuminousTool, ToolContext } from "../tools/base.js";
import { GrepTool } from "../tools/grep.js";
import { ReadTool } from "../tools/read.js";
import { ViewImageTool } from "../tools/viewImage.js";
import { ShellTool } from "../tools/shell.js";
import { StrReplaceTool } from "../tools/strReplace.js";
import { McpTool } from "../tools/mcp.js";
import { BaseAgent, type AgentDeps } from "./base.js";

/**
 * Solo coding agent: explores, edits, and verifies via Shell / Grep / Read / StrReplace.
 */
export class CodingAgent extends BaseAgent {
  constructor(deps: AgentDeps) {
    super(deps);
  }

  protected systemPrompt(): string {
    const tools = [
      "- Read: open files (optionally by line range).",
    ];
    if (this.deps.config.vision.enabled) {
      tools.push("- ViewImage: read an image file - handed to the model as an image content block.");
    }
    return [
      "You are Luminous, a terminal coding agent. You solve coding tasks yourself using these tools:",
      ...tools,
      "- Grep: search the codebase; matches include a few surrounding lines of context.",
      "- StrReplace: exact string edits in existing files. To create a new file, use Shell (e.g. cat/heredoc).",
      "- Shell: run commands (builds, tests, git, etc.). Shell is human-gated unless the user enabled /dontcare.",
      "",
      "Method:",
      "1. Explore with Grep and Read before editing.",
      "2. Make focused StrReplace edits; re-read when unsure of exact text.",
      "3. Verify with Shell (tests, builds, git status/diff) when appropriate.",
      "4. When done, give a concise summary of what changed and anything left open.",
      "",
      "Stay lean: do not dump large file contents into your replies.",
    ].join("\n");
  }

  protected buildTools(ctx: ToolContext): LuminousTool[] {
    const tools: LuminousTool[] = [
      new ReadTool(ctx),
      ...(this.deps.config.vision.enabled ? [new ViewImageTool(ctx)] : []),
      new GrepTool(ctx),
      new StrReplaceTool(ctx),
      new ShellTool(ctx),
    ];
    if (this.deps.mcp.list().length > 0) tools.push(new McpTool(ctx, this.deps.mcp));
    return tools;
  }
}
