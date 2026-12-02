export type TaskStatus = "success" | "error" | "step_cap" | "cancelled";

/** Outcome of a single agent run (used by the run loop and session bus). */
export interface TaskReport {
  status: TaskStatus;
  summary: string;
  toolCallCount: number;
  tokens: { input: number; output: number };
}
