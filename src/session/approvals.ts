import fs from "node:fs";
import path from "node:path";
import type { ApprovalKind, SessionBus } from "./events.js";

export type ApprovalMode = "interactive" | "auto";

/**
 * Gates dangerous operations (shell commands, writes outside the project
 * root) behind TUI approval. "Always allow" decisions are persisted per
 * project in .luminous/approvals.json.
 *
 * Session `/dontcare` flips mode to auto without persisting; toggle off
 * restores interactive gating.
 */
export class ApprovalService {
  private allowlist: Set<string>;
  private mode: ApprovalMode;
  private readonly initialMode: ApprovalMode;

  constructor(
    private bus: SessionBus,
    private cwd: string,
    mode: ApprovalMode
  ) {
    this.mode = mode;
    this.initialMode = mode;
    this.allowlist = new Set(this.loadAllowlist());
  }

  getMode(): ApprovalMode {
    return this.mode;
  }

  /** True when shell/write approvals are currently skipped. */
  isDontCare(): boolean {
    return this.mode === "auto";
  }

  /** Toggle session auto-approve (dontcare). Returns the new enabled state. */
  toggleDontCare(): boolean {
    if (this.initialMode === "auto") {
      // Headless starts in auto and stays there.
      this.mode = "auto";
      return true;
    }
    this.mode = this.mode === "auto" ? "interactive" : "auto";
    return this.mode === "auto";
  }

  setDontCare(enabled: boolean): void {
    if (this.initialMode === "auto") {
      this.mode = "auto";
      return;
    }
    this.mode = enabled ? "auto" : "interactive";
  }

  private get allowlistPath(): string {
    return path.join(this.cwd, ".luminous", "approvals.json");
  }

  private loadAllowlist(): string[] {
    try {
      if (fs.existsSync(this.allowlistPath)) {
        const parsed = JSON.parse(fs.readFileSync(this.allowlistPath, "utf8"));
        if (Array.isArray(parsed)) return parsed.filter((x) => typeof x === "string");
      }
    } catch {
      // Corrupt allowlist is not fatal; start fresh.
    }
    return [];
  }

  private persistAllowlist(): void {
    try {
      fs.mkdirSync(path.dirname(this.allowlistPath), { recursive: true });
      fs.writeFileSync(this.allowlistPath, JSON.stringify([...this.allowlist], null, 2));
    } catch {
      // Persistence failure should not block the session.
    }
  }

  /** Resolves true when the operation may proceed. */
  async require(kind: ApprovalKind, detail: string, allowKey: string, agentId: string): Promise<boolean> {
    if (this.mode === "auto") return true;
    if (this.allowlist.has(allowKey)) return true;

    const decision = await this.bus.requestApproval({ kind, detail, allowKey, agentId });
    if (decision === "always") {
      this.allowlist.add(allowKey);
      this.persistAllowlist();
      return true;
    }
    return decision === "allow";
  }
}
