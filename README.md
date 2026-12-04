# Luminous

A simple terminal coding agent (in the spirit of Claude Code / opencode): **one agent, four tools,
full-width chat.** Talks to your own llama.cpp server (or any OpenAI-compatible endpoint) via
LangChain v1's `createAgent`. `ViewImage` joins when `vision.enabled`, and MCP servers add a
fifth tool (`Mcp`) when configured.

```text
┌─────────────────────────────────────┐
│  Ink TUI (full-width chat)          │
│  tool rows: collapsed snippet       │
│  esc cancels a run · y/n approvals  │
└─────────────────┬───────────────────┘
                  ▼
┌─────────────────────────────────────┐
│  CodingAgent (createAgent)          │
│  Shell · Grep · Read · StrReplace   │
│  ViewImage (when vision.enabled)    │
│  Mcp (when mcpServers is configured)│
└─────────────────────────────────────┘
```

## Requirements

- Node.js 20+
- A running [llama.cpp](https://github.com/ggml-org/llama.cpp) `llama-server` (or any OpenAI-compatible
  endpoint). For reliable tool calling run it with `--jinja` and a function-calling-capable model
  (Qwen, Llama 3.x, Mistral, ...).
- Optional but recommended: [ripgrep](https://github.com/BurntSushi/ripgrep) (`rg`) on PATH.
  The Grep tool falls back to a slower JS scan without it.

## Setup

```bash
npm install
npm run dev            # interactive TUI in the current directory
```

Useful flags:

```bash
npx tsx src/cli.tsx --cwd path/to/project   # work on another project
npx tsx src/cli.tsx -p "fix the build"      # headless one-shot run (auto-approves!)
npx tsx src/cli.tsx --resume                # resume the latest session transcript
```

## Standalone executable

`npm run build:exe` compiles a single self-contained binary to `dist-exe/luminous.exe`
(needs [bun](https://bun.io) on PATH) and copies it to `~/.local/bin`, which is on PATH,
so `luminous` runs the freshly built binary.

```bash
npm run build:exe
# -> dist-exe/luminous.exe  (~100 MB, no node_modules needed)
# -> ~/.local/bin/luminous.exe
```

The build copies a no-op stub for ink's optional `react-devtools-core` peer dep into
`node_modules` first - ink imports it statically, so bundling fails without it.
A plain `npm install` wipes the stub, so the build script re-creates it each time.

## Configuration

Global config lives in `~/.luminous/config.json`; per-project overrides in
`<project>/.luminous/config.json` (deep-merged on top). See `config.example.json`:

```json
{
  "baseURL": "http://localhost:8080/v1",
  "apiKey": "sk-local",
  "model": "qwen3-32b",
  "temperature": 0.2,
  "maxSteps": 80,
  "mcpServers": {
    "github": {
      "description": "Repos, issues and pull requests",
      "command": "npx",
      "args": ["-y", "@modelcontextprotocol/server-github"],
      "env": { "GITHUB_TOKEN": "..." }
    },
    "remote": {
      "transport": "http",
      "url": "https://example.com/mcp",
      "headers": { "authorization": "Bearer ..." }
    }
  }
}
```

### `mcpServers`

Standard MCP server map. `transport` (`stdio`, `http`, `sse`) is inferred: `stdio` when
`command` is present, `http` when only `url` is. `type` is accepted as an alias, since
Claude Code and VS Code use that key. Optional per-server extras: `description`,
`disabled`, `timeout_ms` (30000), `auto_approve` (skip the y/n gate for that server's
tools). Servers connect lazily on first use, and a server that fails to connect is
reported as an error without taking the session down.

### `vision`

`ViewImage` only exists when `vision.enabled` is true, because it hands the image to the model as
a multimodal content block — the model has to be able to see it. llama.cpp needs a vision
projector (`--mmproj`); the OpenAI API accepts `image_url` natively.

Base64 stays out of the TUI — tool rows show `[image: image/png, N bytes]`. The persisted
agent history keeps the full block, so a viewed image is re-sent on every later turn. SVG is
returned as its XML source.

Each configured server is listed in the system prompt by name, with its `description` if
set, so the agent knows what it has access to before it calls anything. This reads the
config only — it never connects, so the prompt costs nothing to build. Disabled servers
are left out.

## Tools

| Tool | Purpose |
|------|---------|
| **Read** | Open a file (optional offset/limit). |
| **ViewImage** | Read an image file and hand it to the model as an image content block. Only present when `vision.enabled`. Reports dimensions and embedded text (PNG tEXt/iTXt/zTXt, EXIF). |
| **Grep** | Search file contents; content mode includes surrounding context lines. |
| **StrReplace** | Exact string edits in existing files. Create new files via Shell. |
| **Shell** | Run commands. Human-gated by default (`y` allow / `n` deny). |
| **Mcp** | Call a tool on an MCP server. No `serverName` lists every server and its tools; `serverName` alone lists that server's tools with their parameter schemas; `serverName` + `input.toolName` runs it with `input.inputParameters`. |

### `/dontcare`

In the interactive TUI, `/dontcare` toggles session auto-approve for Shell (and out-of-project
writes). When on, no approval prompts appear; `/usage` reports the current mode. Toggle off
to restore `y`/`n` gating. Headless `-p` always auto-approves.

A denial stops the run immediately - the same path as pressing esc - so the agent stops and
you can explain why and steer it in the next message.

### Tool I/O in chat

Tool calls appear as one collapsed line (short snippet). A tool chain is always
prefixed by the `✦ luminous` header, even when the agent said nothing before it, so the
rows do not read as if the `❯ you` message ran the tools.

Assistant replies are formatted as markdown for the current terminal width: word wrap,
hanging list indents, tables that shrink their columns to fit, verbatim fenced code, and
inline bold/italic/code. User text is shown as typed.

## Slash commands

Command results show in a bordered panel with a title, drawn over the chat just
above the input. It is replaced by the next command and closes on the next human
message or after 5 seconds, so the chat itself stays free of command noise. A
command still waiting on something (like `/mcp` connecting) stays up until its
result arrives, then closes 5 seconds later.

- `/help` — list commands
- `/dontcare` — toggle shell auto-approve (state shows in the input placeholder)
- `/model` — show resolved model endpoint
- `/mcp` — show configured MCP servers: name, transport, status dot (green connected,
  red failed with the error shown), tool count. It connects on this call, so a server
  that has never been used shows its status after the first `/mcp`.
- `/usage` — token usage (in / out / context)
- `/resume list` — last 5 sessions, newest update first
- `/resume last` — load the last session with content (empty ones are skipped/removed)
- `/resume <id|file>` — load one session
- `/clear` — clear chat and agent memory
- `/exit` — quit

The header shows the current session id, and `/resume list` marks it.

## How it works

- **One agent.** `CodingAgent` extends `BaseAgent`, which wraps LangChain `createAgent` with streaming
  to a session event bus.
- **Approvals.** `ApprovalService` gates Shell (and writes outside the project root). Each
  prompt is a one-shot `y`/`n` decision (no persisted allowlist), and a denial stops
  the run the same way esc does, so you can explain why and steer. The request shows in
  the same panel, which stays up until it is answered (the panel always shows the request
  `y`/`n` is answering, so queued approvals stay visible one at a time), and the `y`/`n`
  instruction moves into the input placeholder so the command gets the full width.
- **Sessions.** Chat + message history land in `.luminous/sessions/` for `/resume`.
