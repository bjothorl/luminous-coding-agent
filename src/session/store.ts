import fs from "node:fs";
import path from "node:path";
import type { StoredMessage } from "@langchain/core/messages";
import type { ChatItem } from "../tui/Chat.js";
import type { BaseAgent } from "../agents/base.js";
import type { SessionBus } from "./events.js";
import { serializeMessages } from "./messages.js";

export interface SessionDocument {
  version: 1;
  /** Session id - the stem of the session file name. */
  id: string;
  createdAt: number;
  updatedAt: number;
  messages: StoredMessage[];
  usage: { input: number; output: number; context: number };
  chat: Omit<ChatItem, "id">[];
}

export interface SessionSummary {
  id: string;
  filename: string;
  path: string;
  updatedAt: number;
  messageCount: number;
  usageTotal: number;
}

/** How many sessions `/resume list` shows. */
export const RESUME_LIST_LIMIT = 5;

function shortId(now: number): string {
  return now.toString(36);
}

/** A session is only worth resuming once the agent has actually been used. */
function hasContent(doc: SessionDocument): boolean {
  return doc.messages.length > 0;
}

function emptyDocument(now = Date.now(), id = shortId(now)): SessionDocument {
  return {
    version: 1,
    id,
    createdAt: now,
    updatedAt: now,
    messages: [],
    usage: { input: 0, output: 0, context: 0 },
    chat: [],
  };
}

function parseDocument(raw: unknown, fallbackId: string): SessionDocument | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const doc = raw as Partial<SessionDocument>;
  if (doc.version !== 1) return undefined;
  const createdAt = doc.createdAt ?? Date.now();
  return {
    version: 1,
    id: doc.id || fallbackId,
    createdAt,
    updatedAt: doc.updatedAt ?? createdAt,
    messages: Array.isArray(doc.messages) ? doc.messages : [],
    usage: {
      input: doc.usage?.input ?? 0,
      output: doc.usage?.output ?? 0,
      context: doc.usage?.context ?? 0,
    },
    chat: Array.isArray(doc.chat) ? doc.chat : [],
  };
}

/** Persists agent history, chat, and usage for session resume. */
export class SessionStore {
  private doc: SessionDocument;
  private file: string;
  /** False until the session has content and has actually been written. */
  private persisted = false;
  private agent?: BaseAgent;

  constructor(
    private cwd: string,
    private bus: SessionBus,
    options: { resume?: boolean } = {}
  ) {
    const dir = this.sessionsDir();
    fs.mkdirSync(dir, { recursive: true });

    if (options.resume) {
      const latest = this.findLatestPath(dir);
      if (latest) {
        const doc = this.readFile(latest);
        if (doc) {
          this.file = latest;
          this.doc = doc;
          this.persisted = true;
          this.wireBus();
          return;
        }
      }
    }

    // A session is only written once the first message reaches the agent, so
    // opening luminous and quitting never makes it "the latest" session.
    const now = Date.now();
    this.doc = emptyDocument(now);
    this.file = path.join(dir, `session-${this.doc.id}.json`);
    this.wireBus();
  }

  private sessionsDir(): string {
    return path.join(this.cwd, ".luminous", "sessions");
  }

  /** Id of the session the TUI is currently writing to. */
  sessionId(): string {
    return this.doc.id;
  }

  sessionFile(): string {
    return this.file;
  }

  attachAgent(agent: BaseAgent): void {
    this.agent = agent;
  }

  private wireBus(): void {
    this.bus.on((event) => {
      switch (event.type) {
        case "agent:start": {
          // The session file only appears once the agent has been used.
          if (this.agent && event.agentId === this.agent.id) {
            this.persisted = true;
            this.flush();
          }
          break;
        }
        case "agent:usage": {
          this.doc.usage.input += event.input;
          this.doc.usage.output += event.output;
          if (event.input > 0) this.doc.usage.context = event.input;
          this.flush();
          break;
        }
        case "agent:done": {
          if (this.agent && event.agentId === this.agent.id) {
            this.doc.messages = serializeMessages(this.agent.getHistory());
            this.flush();
          }
          break;
        }
        default:
          break;
      }
    });
  }

  private readFile(filePath: string): SessionDocument | undefined {
    const fallbackId = path.basename(filePath).replace(/^session-/, "").replace(/\.json$/, "");
    try {
      return parseDocument(JSON.parse(fs.readFileSync(filePath, "utf8")), fallbackId);
    } catch {
      return undefined;
    }
  }

  /** Most recently used session with content, by the stored updatedAt stamp. */
  private findLatestPath(dir: string): string | undefined {
    return this.listSessions(200)[0]?.path;
  }

  /** Loads the last session used in this cwd (latest updatedAt that has content). */
  loadLatestSession(): SessionDocument | undefined {
    const dir = this.sessionsDir();
    // An empty session is not worth keeping — drop the current one first.
    if (!hasContent(this.doc)) {
      fs.rmSync(this.file, { force: true });
      this.persisted = false;
    }
    const latest = this.findLatestPath(dir);
    return latest ? this.loadSession(latest) : undefined;
  }

  private flush(): void {
    this.doc.updatedAt = Date.now();
    // A brand-new session is only written once the agent has been used.
    if (!this.persisted) return;
    try {
      fs.writeFileSync(this.file, JSON.stringify(this.doc, null, 2));
    } catch {
      // Persistence failure should not break the session.
    }
  }

  snapshot(): SessionDocument {
    return {
      ...this.doc,
      messages: [...this.doc.messages],
      usage: { ...this.doc.usage },
      chat: [...this.doc.chat],
    };
  }

  chat(): Omit<ChatItem, "id">[] {
    return [...this.doc.chat];
  }

  setChat(chat: Omit<ChatItem, "id">[]): void {
    this.doc.chat = chat;
    this.flush();
  }

  /** Saved sessions in this cwd, newest update first. */
  listSessions(limit = RESUME_LIST_LIMIT): SessionSummary[] {
    const dir = this.sessionsDir();
    if (!fs.existsSync(dir)) return [];

    return fs
      .readdirSync(dir)
      .filter((f) => f.startsWith("session-") && f.endsWith(".json"))
      .map((filename) => {
        const filePath = path.join(dir, filename);
        const doc = this.readFile(filePath);
        if (!doc || !hasContent(doc)) return undefined;
        return {
          id: doc.id,
          filename,
          path: filePath,
          updatedAt: doc.updatedAt,
          messageCount: doc.messages.length,
          usageTotal: doc.usage.input + doc.usage.output,
        };
      })
      .filter((s): s is SessionSummary => s !== undefined)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, Math.max(1, limit));
  }

  resolveSessionFile(query: string): string | undefined {
    const dir = this.sessionsDir();
    const exact = path.join(dir, query);
    if (fs.existsSync(exact)) return exact;

    const suffix = query.endsWith(".json") ? query : `${query}.json`;
    const withSuffix = path.join(dir, suffix);
    if (fs.existsSync(withSuffix)) return withSuffix;

    const sessions = this.listSessions(200);
    const byId = sessions.find((s) => s.id === query || s.filename === query);
    if (byId) return byId.path;

    const partial = sessions.find((s) => s.filename.includes(query) || s.id.includes(query));
    return partial?.path;
  }

  loadSession(filePath: string): SessionDocument | undefined {
    const doc = this.readFile(filePath);
    if (!doc) return undefined;
    this.file = filePath;
    this.doc = doc;
    this.persisted = true;
    return this.snapshot();
  }

  clear(): void {
    const now = Date.now();
    this.doc = emptyDocument(now);
    this.file = path.join(this.sessionsDir(), `session-${this.doc.id}.json`);
    this.persisted = false;
    this.flush();
  }
}
