// The budget cap. The workflow does not expose token counts, so there are two meters: model/agent calls (exact, the hard cap) and
// an estimate of spend read from the coding engine's own cost lines when it prints them (a lower bound, and often absent).
import { metricsFor } from "../../server/run-metrics";
import type { Run } from "../../server/types";

export type Usage = { agentCalls: number; modelCalls: number; reviewCalls: number; estimatedUsd: number | null };
export const noUsage = (): Usage => ({ agentCalls: 0, modelCalls: 0, reviewCalls: 0, estimatedUsd: null });

/** Aider prints "Tokens: ... Cost: $0.01 message, $0.05 session" after each message. Only the per-message amounts are summed. */
export function costFromText(text: string): number | null {
  let total = 0, seen = false;
  for (const match of text.matchAll(/Cost:\s*\$([0-9]+(?:\.[0-9]+)?)\s*message/gi)) { total += Number(match[1]); seen = true; }
  return seen ? total : null;
}

export function usageOf(run: Run, reviewCalls: number): Usage {
  const metrics = metricsFor(run);
  return { agentCalls: metrics.counters.editExecutions, modelCalls: metrics.operations.model?.calls ?? 0, reviewCalls, estimatedUsd: costFromText(run.events.map(event => event.message).join("\n")) };
}

export class BudgetTracker {
  agentCalls = 0; modelCalls = 0; reviewCalls = 0; usd = 0; usdKnownRuns = 0; runs = 0;
  constructor(readonly caps: { usd?: number; calls?: number } = {}) {}
  add(usage: Usage) {
    this.runs++; this.agentCalls += usage.agentCalls; this.modelCalls += usage.modelCalls; this.reviewCalls += usage.reviewCalls;
    if (usage.estimatedUsd !== null) { this.usd += usage.estimatedUsd; this.usdKnownRuns++; }
  }
  get calls() { return this.agentCalls + this.modelCalls + this.reviewCalls; }
  /** The reason to stop before the next run, or undefined. */
  reached(): string | undefined {
    if (this.caps.calls !== undefined && this.calls >= this.caps.calls) return `the call cap of ${this.caps.calls} was reached (${this.calls} agent, model and review calls)`;
    if (this.caps.usd !== undefined && this.usdKnownRuns > 0 && this.usd >= this.caps.usd) return `the estimated spend cap of $${this.caps.usd} was reached (estimated $${this.usd.toFixed(2)})`;
    return undefined;
  }
  snapshot() { return { runs: this.runs, agentCalls: this.agentCalls, modelCalls: this.modelCalls, reviewCalls: this.reviewCalls, calls: this.calls, estimatedUsd: this.usdKnownRuns ? this.usd : null, runsWithKnownCost: this.usdKnownRuns, caps: this.caps }; }
}
