import type { ApprovalKind, SessionBus } from "./events.js";

export type ApprovalMode = "interactive" | "auto";

/**
 * Gates dangerous operations (shell commands, writes outside the project
 * root) behind TUI approval - each prompt is a one-shot y/n decision.
 *
 * A denial stops the run through the registered abort handler (same path as
 * pressing esc), so the user can explain why and steer the next run.
 * Session "/dontcare" flips mode to auto; toggle off restores interactive gating.
 */
export class ApprovalService {
  private mode: ApprovalMode;
  private readonly initialMode: ApprovalMode;
  private abortRun?: () => void;

  constructor(private bus: SessionBus, mode: ApprovalMode) {
    this.mode = mode;
    this.initialMode = mode;
  }

  /** Registers the handler called on a denial so the run stops like esc. */
  setAbortHandler(handler: () => void): void {
    this.abortRun = handler;
  }

  /** True when shell/write approvals are currently skipped. */
  isDontCare(): boolean {
    return this.mode === "auto";
  }

  /** Toggle session auto-approve (dontcare). Returns the new enabled state. */
  toggleDontCare(): boolean {
    if (this.initialMode === "auto") return true; // headless stays auto
    this.mode = this.mode === "auto" ? "interactive" : "auto";
    return this.mode === "auto";
  }

  /** Resolves true when the operation may proceed; a denial stops the run. */
  async require(kind: ApprovalKind, detail: string, agentId: string): Promise<boolean> {
    if (this.mode === "auto") return true;
    const decision = await this.bus.requestApproval({ kind, detail, agentId });
    if (decision === "allow") return true;
    this.abortRun?.();
    return false;
  }
}
