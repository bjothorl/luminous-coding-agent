import path from "node:path";
import process from "node:process";
import React from "react";
import { render } from "ink";
import { CodingAgent } from "./agents/agent.js";
import type { AgentDeps } from "./agents/base.js";
import { loadConfig, ConfigError } from "./config/index.js";
import { McpRegistry } from "./mcp/registry.js";
import { ApprovalService } from "./session/approvals.js";
import { SessionBus } from "./session/events.js";
import { deserializeMessages } from "./session/messages.js";
import { SessionStore } from "./session/store.js";
import { UsageTracker, formatTokens } from "./session/usage.js";
import { App } from "./tui/App.js";
import { createMouseInput, type MouseInput } from "./tui/mouse.js";

interface CliArgs {
  print?: string;
  cwd: string;
  resume: boolean;
  help: boolean;
}

function parseArgs(argv: string[]): CliArgs {
  const args: CliArgs = { cwd: process.cwd(), resume: false, help: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "-p" || arg === "--print") {
      args.print = argv[++i];
    } else if (arg === "--cwd") {
      args.cwd = path.resolve(argv[++i] ?? process.cwd());
    } else if (arg === "--resume" || arg === "-r") {
      args.resume = true;
    } else if (arg === "-h" || arg === "--help") {
      args.help = true;
    }
  }
  return args;
}

const HELP = `luminous - simple terminal coding agent

Usage:
  luminous                 start the interactive TUI in the current directory
  luminous -p "<task>"     run one task headless and print the result
  luminous --resume        resume the latest saved session
  luminous --cwd <dir>     use <dir> as the project root

Tools: Shell (human-gated; /dontcare toggles), Grep, Read, StrReplace,
       ViewImage (only when vision.enabled), Mcp (calls servers from the mcpServers config block)

Configuration (~/.luminous/config.json, overridden by <project>/.luminous/config.json):
  {
    "baseURL": "http://localhost:8080/v1",
    "model": "qwen3-32b",
    "temperature": 0.2,
    "maxSteps": 80,
    "vision": { "enabled": true },
    "mcpServers": {
      "github": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"] }
    }
  }
`;

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log(HELP);
    return;
  }

  const cwd = args.cwd;
  const config = loadConfig(cwd);
  const bus = new SessionBus();
  const headless = args.print !== undefined;
  const approvals = new ApprovalService(bus, headless ? "auto" : "interactive");
  const mcp = new McpRegistry(config.mcpServers);

  const deps: AgentDeps = {
    cwd,
    config,
    bus,
    approvals,
    mcp,
  };
  const agent = new CodingAgent(deps);

  if (headless) {
    const usage = new UsageTracker(bus);
    try {
      await runHeadless(args.print!, agent, bus, usage);
    } finally {
      await mcp.close();
    }
    return;
  }

  const store = new SessionStore(cwd, bus, { resume: args.resume });
  store.attachAgent(agent);

  const snapshot = store.snapshot();
  const usage = new UsageTracker(bus, snapshot.usage);

  if (args.resume) {
    agent.loadHistory(deserializeMessages(snapshot.messages));
  }

  let mouse: MouseInput | undefined;
  if (process.stdin.isTTY && process.stdout.isTTY) {
    mouse = createMouseInput(process.stdout);
    process.on("exit", () => mouse?.dispose());
  }

  const instance = render(
    <App
      services={{
        bus,
        config,
        cwd,
        agent,
        approvals,
        usage,
        store,
        mcp,
        mouse,
      }}
    />,
    {
      exitOnCtrlC: true,
      alternateScreen: true,
      stdin: mouse?.stdin ?? process.stdin,
    },
  );

  try {
    await instance.waitUntilExit();
  } finally {
    mouse?.dispose();
    await mcp.close();
  }
}

/** Headless mode: stream a single run as plain log lines (auto-approves). */
async function runHeadless(
  task: string,
  agent: CodingAgent,
  bus: SessionBus,
  usage: UsageTracker,
): Promise<void> {
  bus.on((event) => {
    switch (event.type) {
      case "agent:start":
        console.log(
          `[${event.agentId}] start (${event.model}): ${event.task.slice(0, 120)}`,
        );
        break;
      case "agent:tool:start":
        console.log(
          `[${event.agentId}] ${event.tool} ${event.detail.slice(0, 120)}`,
        );
        break;
      case "agent:done":
        console.log(
          `[${event.agentId}] ${event.report.status} (${event.report.toolCallCount} tools, ` +
            `${formatTokens(event.report.tokens.input + event.report.tokens.output)} tok)`,
        );
        break;
      case "agent:error":
        console.error(`[${event.agentId}] ERROR: ${event.error}`);
        break;
      default:
        break;
    }
  });

  const report = await agent.run(task);
  console.log(`\n=== result (${report.status}) ===\n`);
  console.log(report.summary);
  console.log(`\ntokens used: ${formatTokens(usage.total)}`);
  if (report.status !== "success") process.exitCode = 1;
}

main().catch((err) => {
  if (err instanceof ConfigError) {
    console.error(`\nluminous: configuration error\n\n${err.message}\n`);
  } else {
    console.error(`luminous failed to start: ${(err as Error).message}`);
  }
  process.exitCode = 1;
});
