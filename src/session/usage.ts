import type { SessionBus } from "./events.js";

/** Accumulates token usage across all agents in the session. */
export class UsageTracker {
  input = 0;
  output = 0;
  /** Prompt size sent on the most recent run - the live context. */
  context = 0;

  constructor(
    bus: SessionBus,
    initial?: { input: number; output: number; context: number }
  ) {
    if (initial) {
      this.input = initial.input;
      this.output = initial.output;
      this.context = initial.context;
    }
    bus.on((event) => {
      if (event.type === "agent:usage") {
        this.input += event.input;
        this.output += event.output;
        if (event.input > 0) this.context = event.input;
      }
    });
  }

  reset(usage: { input: number; output: number; context: number }): void {
    this.input = usage.input;
    this.output = usage.output;
    this.context = usage.context;
  }

  get total(): number {
    return this.input + this.output;
  }
}

export function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}
