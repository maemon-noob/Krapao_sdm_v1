import { appendFileSync } from "node:fs";
import type { DecisionTrace, DecisionTraceSummary } from "./types.js";

export class TraceStore {
  private readonly entries: DecisionTrace[] = [];
  private readonly byId = new Map<string, DecisionTrace>();

  constructor(
    private readonly limit: number,
    private readonly file?: string,
  ) {}

  add(trace: DecisionTrace): void {
    this.entries.push(trace);
    this.byId.set(trace.id, trace);
    while (this.entries.length > this.limit) {
      const evicted = this.entries.shift();
      if (evicted) this.byId.delete(evicted.id);
    }
    if (this.file) {
      try {
        appendFileSync(this.file, JSON.stringify(trace) + "\n", { mode: 0o600 });
      } catch {
        /* trace persistence must never fail a decision */
      }
    }
  }

  get(id: string): DecisionTrace | undefined {
    return this.byId.get(id);
  }

  list(limit = 50): DecisionTraceSummary[] {
    return this.entries
      .slice(-Math.max(1, Math.min(limit, this.entries.length)))
      .reverse()
      .map((t) => ({
        id: t.id,
        ts: t.ts,
        mode: t.mode,
        question: t.input.question,
        answer: t.answer,
        choice: t.choice?.text ?? null,
        confidence: t.confidence,
        model: t.route.model,
        provider: t.route.provider,
        latencyMs: t.latencyMs,
        answerSource: t.answerSource,
      }));
  }

  size(): number {
    return this.entries.length;
  }
}
