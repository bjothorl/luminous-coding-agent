export type AgentRole = "agent";

export type TaskStatus = "success" | "error" | "step_cap";

/** Outcome of a single agent run (used by the run loop and session bus). */
export interface TaskReport {
  agentId: string;
  role: AgentRole;
  task: string;
  status: TaskStatus;
  summary: string;
  filesTouched: string[];
  toolCallCount: number;
  tokens: { input: number; output: number };
  durationMs: number;
  error?: string;
}
