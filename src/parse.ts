import type { Answer } from "./types.js";

export class UnparseableDecisionError extends Error {
  constructor(
    message: string,
    readonly reason: "empty" | "ambiguous" | "format",
  ) {
    super(message);
    this.name = "UnparseableDecisionError";
  }
}

export interface ParsedDecision {
  answer: Answer;
  confidence: number | null;
  source: "content" | "reasoning";
}

function clean(text: string): string {
  return text
    .replace(/```(?:json)?/gi, "")
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .trim();
}

function normalizeConfidence(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1) {
    return Math.round(value * 1000) / 1000;
  }
  if (typeof value === "string") {
    const n = Number(value);
    if (Number.isFinite(n) && n >= 0 && n <= 1) return Math.round(n * 1000) / 1000;
  }
  return null;
}

function normalizeAnswer(value: unknown): Answer | null {
  if (typeof value === "boolean") return value ? "yes" : "no";
  if (typeof value !== "string") return null;
  const v = value.trim().toUpperCase();
  if (v === "YES" || v === "TRUE") return "yes";
  if (v === "NO" || v === "FALSE") return "no";
  return null;
}

interface ParsedText {
  answer: Answer;
  confidence: number | null;
}

const ANSWER_KEYS = ["answer", "decision", "verdict", "boolean", "result"] as const;
const CONFIDENCE_KEYS = ["confidence", "probability", "prob", "p", "score"] as const;

/** Parse a JSON decision object if the text carries one. */
function tryJson(text: string): ParsedText | null {
  const cleaned = clean(text);
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const record = obj as Record<string, unknown>;
  let answer: Answer | null = null;
  for (const key of ANSWER_KEYS) {
    if (key in record) {
      answer = normalizeAnswer(record[key]);
      if (answer) break;
    }
  }
  if (!answer) return null;
  let confidence: number | null = null;
  for (const key of CONFIDENCE_KEYS) {
    if (key in record) {
      confidence = normalizeConfidence(record[key]);
      if (confidence !== null) break;
    }
  }
  return { answer, confidence };
}

/** Parse a plain YES/NO reply (optionally wrapped in markdown or a label). */
function tryPlain(text: string): ParsedText | "ambiguous" | null {
  const cleaned = clean(text);
  if (!cleaned) return null;

  const labelled = cleaned.match(/(?:^|\n)\s*(?:answer|decision|verdict)\s*[:\-]\s*(YES|NO)\b/i);
  if (labelled?.[1]) {
    return { answer: labelled[1].toLowerCase() as Answer, confidence: null };
  }

  const tokens = [...cleaned.matchAll(/\b(YES|NO)\b/gi)].map((m) => m[1]!.toLowerCase());
  const unique = new Set(tokens);
  if (unique.size === 1) {
    return { answer: tokens[0] as Answer, confidence: null };
  }
  if (unique.size > 1) return "ambiguous";
  return null;
}

function parseText(text: string): ParsedText | "ambiguous" | null {
  return tryJson(text) ?? tryPlain(text);
}

/**
 * Strict parser for one decision.
 *
 * Order:
 *   1. JSON object with an answer key (typed path).
 *   2. Plain YES/NO token (must be unambiguous).
 *   3. Only if content is empty/unparseable, the last YES/NO in the model's
 *      reasoning trace — recorded as answerSource "reasoning".
 *
 * Anything else throws; the router never guesses.
 */
export function parseDecision(content: string, reasoning?: string): ParsedDecision {
  const contentText = content ?? "";
  if (clean(contentText)) {
    const parsed = parseText(contentText);
    if (parsed === "ambiguous") {
      throw new UnparseableDecisionError("content contains both YES and NO", "ambiguous");
    }
    if (parsed) {
      return { answer: parsed.answer, confidence: parsed.confidence, source: "content" };
    }
  }

  if (reasoning && clean(reasoning)) {
    const json = tryJson(reasoning);
    if (json) return { answer: json.answer, confidence: json.confidence, source: "reasoning" };
    const tokens = [...reasoning.matchAll(/\b(YES|NO)\b/gi)].map((m) => m[1]!.toLowerCase());
    const last = tokens.at(-1);
    if (last === "yes" || last === "no") {
      return { answer: last, confidence: null, source: "reasoning" };
    }
  }

  throw new UnparseableDecisionError(
    clean(contentText) ? "content has no YES/NO decision" : "content is empty and no decision in reasoning",
    clean(contentText) ? "format" : "empty",
  );
}
