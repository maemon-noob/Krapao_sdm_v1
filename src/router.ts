import { randomUUID } from "node:crypto";
import type { SdmConfig } from "./config.js";
import { modelSpec } from "./config.js";
import { buildMessages } from "./prompt.js";
import { parseDecision, UnparseableDecisionError } from "./parse.js";
import { ProviderError } from "./providers/openai-compatible.js";
import { TraceStore } from "./trace.js";
import type {
  DecisionInput,
  DecisionResult,
  DecisionTrace,
  ProviderAdapter,
  RoutePreview,
} from "./types.js";

export class InputError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 413,
    readonly code: "invalid_input" | "context_too_large" | "question_too_large",
  ) {
    super(message);
    this.name = "InputError";
  }
}

export class DecisionError extends Error {
  constructor(
    message: string,
    readonly status: 502 | 504,
    readonly code: string,
  ) {
    super(message);
    this.name = "DecisionError";
  }
}

function estimateTokens(text: string): number {
  return Math.max(1, Math.ceil(text.length / 4));
}

/**
 * Single-slot decision router: context + question -> exactly one decider call
 * -> one strict yes/no answer. No retries, no fallbacks, no second opinion.
 */
export class DecisionRouter {
  constructor(
    readonly config: SdmConfig,
    readonly provider: ProviderAdapter,
    readonly traces: TraceStore,
  ) {}

  private validate(input: DecisionInput): { context: string; question: string } {
    if (!input || typeof input.context !== "string" || typeof input.question !== "string") {
      throw new InputError("context and question must both be strings", 400, "invalid_input");
    }
    const context = input.context;
    const question = input.question.trim();
    if (!question) {
      throw new InputError("question must not be empty", 400, "invalid_input");
    }
    if (context.length > this.config.maxContextChars) {
      throw new InputError(
        `context exceeds ${this.config.maxContextChars} characters`,
        413,
        "context_too_large",
      );
    }
    if (question.length > this.config.maxQuestionChars) {
      throw new InputError(
        `question exceeds ${this.config.maxQuestionChars} characters`,
        413,
        "question_too_large",
      );
    }
    return { context, question };
  }

  /** Deterministic, zero-inference preview of what will be called. */
  preview(input: DecisionInput): RoutePreview {
    const { context, question } = this.validate(input);
    const messages = buildMessages(context, question);
    const estPromptTokens = messages.reduce((sum, m) => sum + estimateTokens(m.content), 0);
    return {
      slot: "decider",
      model: this.config.model,
      provider: this.config.providerName,
      reason:
        "single decider slot: one context+question pair, one boolean answer, one upstream call, no retries",
      estPromptTokens,
      contextChars: context.length,
      questionChars: question.length,
    };
  }

  async decide(
    input: DecisionInput,
    options: { reasoningEffort?: string } = {},
  ): Promise<{ result: DecisionResult; trace: DecisionTrace }> {
    const preview = this.preview(input);
    const { context, question } = this.validate(input);
    const messages = buildMessages(context, question);
    const id = `sdm-${randomUUID()}`;
    const started = performance.now();

    const baseTrace = (): DecisionTrace => ({
      id,
      ts: new Date().toISOString(),
      input: {
        context,
        question,
        contextChars: context.length,
        questionChars: question.length,
      },
      route: {
        slot: preview.slot,
        model: preview.model,
        provider: preview.provider,
        reason: preview.reason,
      },
      prompt: { system: messages[0]!.content, user: messages[1]!.content },
      raw: {
        content: "",
        reasoning: "",
        finishReason: null,
        usage: { in: 0, out: 0 },
      },
      answer: null,
      answerSource: null,
      confidence: null,
      latencyMs: 0,
      costUsd: 0,
    });

    let response;
    try {
      response = await this.provider.chat({
        model: this.config.model,
        messages,
        temperature: this.config.temperature,
        maxTokens: this.config.maxTokens,
        reasoningEffort: options.reasoningEffort ?? this.config.reasoningEffort,
      });
    } catch (error) {
      const latencyMs = Math.round(performance.now() - started);
      const trace = baseTrace();
      trace.latencyMs = latencyMs;
      trace.error = error instanceof Error ? error.message : "provider error";
      this.traces.add(trace);
      if (error instanceof ProviderError) {
        throw new DecisionError(error.message, error.code === "provider_timeout" ? 504 : 502, error.code);
      }
      throw new DecisionError("provider error", 502, "provider_upstream");
    }

    const latencyMs = Math.round(performance.now() - started);
    const costUsd =
      (response.usage.in * this.config.priceIn + response.usage.out * this.config.priceOut) / 1_000_000;

    let parsed;
    try {
      parsed = parseDecision(response.text, response.reasoning);
    } catch (error) {
      const trace = baseTrace();
      trace.raw = {
        content: response.text,
        reasoning: this.config.includeReasoning ? (response.reasoning ?? "") : "",
        finishReason: response.finishReason ?? null,
        usage: response.usage,
      };
      trace.latencyMs = latencyMs;
      trace.costUsd = costUsd;
      trace.error = error instanceof Error ? error.message : "unparseable decision";
      this.traces.add(trace);
      const reason = error instanceof UnparseableDecisionError ? error.reason : "format";
      throw new DecisionError(
        `unparseable decision (${reason}): ${trace.error}`,
        502,
        "unparseable_decision",
      );
    }

    const trace = baseTrace();
    trace.raw = {
      content: response.text,
      reasoning: this.config.includeReasoning ? (response.reasoning ?? "") : "",
      finishReason: response.finishReason ?? null,
      usage: response.usage,
    };
    trace.answer = parsed.answer;
    trace.answerSource = parsed.source;
    trace.confidence = parsed.confidence;
    trace.latencyMs = latencyMs;
    trace.costUsd = costUsd;
    this.traces.add(trace);

    return {
      result: {
        id,
        answer: parsed.answer,
        confidence: parsed.confidence,
        model: this.config.model,
        provider: this.config.providerName,
        latencyMs,
        usage: response.usage,
        costUsd,
      },
      trace,
    };
  }
}

export function specFor(config: SdmConfig) {
  return modelSpec(config);
}
