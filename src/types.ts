export type TaskStatus = "success" | "error" | "step_cap";

/** Outcome of a single agent run (used by the run loop and session bus). */
export interface TaskReport {
  agentId: string;
  task: string;
  status: TaskStatus;
  summary: string;
  toolCallCount: number;
  tokens: { input: number; output: number };
}
