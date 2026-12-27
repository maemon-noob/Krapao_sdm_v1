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

/* --------------------------------------------------------------------------
 * Multiple-choice parsing
 * ------------------------------------------------------------------------ */

export interface ParsedChoice {
  choice: string;
  index: number;
  confidence: number | null;
  source: "content" | "reasoning";
}

function normChoice(value: string): string {
  return value.replace(/\s+/g, " ").trim().toLowerCase();
}

function cleanChoiceText(text: string): string {
  const t = clean(text)
    .replace(/^\s*[-*•]\s+/, "")
    .replace(/\*\*|__|`/g, "")
    .trim();
  return t.replace(/^["'“”‘’]+|["'“”‘’]+$/g, "").replace(/[.]\s*$/, "").trim();
}

function matchChoiceText(candidate: string, choices: string[]): number | null {
  const c = normChoice(cleanChoiceText(candidate));
  if (!c) return null;
  for (let i = 0; i < choices.length; i++) {
    if (normChoice(choices[i]!) === c) return i;
  }
  return null;
}

/** Accepts "3", "3.", "3) text", "Option 3", "Choice 3: text", "#3 text" (1-based). */
function matchChoiceLabel(candidate: string, choices: string[]): number | "ambiguous" | null {
  const cleaned = cleanChoiceText(candidate);
  if (!cleaned) return null;
  const direct = matchChoiceText(cleaned, choices);
  if (direct !== null) return direct;

  const m = cleaned.match(/^(?:(?:choice|option|answer|pick)\s*)?[#:]?\s*(\d{1,2})\s*(?:[.):\-]\s*|\s+|$)(.*)$/i);
  if (!m) return null;
  const number = Number(m[1]);
  if (!Number.isInteger(number) || number < 1 || number > choices.length) return null;
  const rest = (m[2] ?? "").trim();
  if (!rest) return number - 1;
  const restIndex = matchChoiceText(rest, choices);
  if (restIndex === null) return null;
  if (restIndex !== number - 1) return "ambiguous";
  return number - 1;
}

function resolveChoicePlain(text: string, choices: string[]): number | "ambiguous" | null {
  const cleaned = cleanChoiceText(text);
  if (!cleaned) return null;

  const label = matchChoiceLabel(cleaned, choices);
  if (label !== null) return label;

  const prose = cleaned.match(/\b(?:answer|choice|option|pick|selection)\s*(?:is\s*|:\s*|-\s*)?(.+)$/i);
  if (prose?.[1]) {
    const rest = prose[1].trim();
    const viaLabel = matchChoiceLabel(rest, choices);
    if (viaLabel !== null) return viaLabel;
    const viaText = matchChoiceText(rest, choices);
    if (viaText !== null) return viaText;
  }

  // Exactly one choice text appearing inside a short prose response.
  const normText = normChoice(cleaned);
  const hits = new Set<number>();
  for (let i = 0; i < choices.length; i++) {
    const nc = normChoice(choices[i]!);
    if (nc.length >= 4 && normText.includes(nc)) hits.add(i);
  }
  if (hits.size === 1) return [...hits][0]!;
  if (hits.size > 1) return "ambiguous";
  return null;
}

function choiceJsonObject(text: string): Record<string, unknown> | null {
  const cleaned = clean(text);
  const start = cleaned.indexOf("{");
  const end = cleaned.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try {
    const obj = JSON.parse(cleaned.slice(start, end + 1)) as unknown;
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
    return obj as Record<string, unknown>;
  } catch {
    return null;
  }
}

function resolveFromJsonObject(obj: Record<string, unknown>, choices: string[]): number | "ambiguous" | null {
  const candidates: number[] = [];
  let ambiguous = false;
  const add = (value: number | "ambiguous" | null) => {
    if (value === "ambiguous") ambiguous = true;
    else if (value !== null) candidates.push(value);
  };

  for (const key of ["choice", "answer", "selection", "option", "result", "pick"]) {
    if (!(key in obj)) continue;
    const value = obj[key];
    if (typeof value === "string") {
      add(matchChoiceLabel(value, choices) ?? matchChoiceText(value, choices));
    } else if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= choices.length) {
      add(value - 1);
    }
  }
  for (const key of ["index", "choice_index", "option_index", "selected_index"]) {
    if (!(key in obj)) continue;
    const raw = obj[key];
    const value = typeof raw === "string" ? Number(raw) : raw;
    if (typeof value === "number" && Number.isInteger(value) && value >= 0 && value < choices.length) add(value);
  }
  for (const key of ["number", "choice_number", "option_number", "label"]) {
    if (!(key in obj)) continue;
    const raw = obj[key];
    const value = typeof raw === "string" ? Number(raw) : raw;
    if (typeof value === "number" && Number.isInteger(value) && value >= 1 && value <= choices.length) add(value - 1);
  }

  if (ambiguous) return "ambiguous";
  const unique = [...new Set(candidates)];
  if (unique.length === 1) return unique[0]!;
  if (unique.length > 1) return "ambiguous";
  return null;
}

function tryChoiceJson(text: string, choices: string[]): { index: number; confidence: number | null } | "ambiguous" | null {
  const obj = choiceJsonObject(text);
  if (!obj) return null;
  const resolved = resolveFromJsonObject(obj, choices);
  if (resolved === null || resolved === "ambiguous") return resolved;
  let confidence: number | null = null;
  for (const key of CONFIDENCE_KEYS) {
    if (key in obj) {
      confidence = normalizeConfidence(obj[key]);
      if (confidence !== null) break;
    }
  }
  return { index: resolved, confidence };
}

/**
 * Strict parser for one multiple-choice pick.
 *
 * Order:
 *   1. JSON object carrying a choice (text or 1-based label) and optional index.
 *   2. Plain text: exact choice text, "3" / "3. text" / "Option 3" / "Choice: text".
 *   3. Only if content has no usable pick, the reasoning trace (JSON or last
 *      mentioned choice text) — recorded as source "reasoning".
 *
 * Anything that doesn't resolve to exactly one supplied choice throws.
 */
export function parseChoice(content: string, reasoning: string | undefined, choices: string[]): ParsedChoice {
  if (!choices.length) throw new UnparseableDecisionError("no choices provided", "format");
  const contentText = content ?? "";

  if (clean(contentText)) {
    const parsedJson = tryChoiceJson(contentText, choices);
    if (parsedJson === "ambiguous") {
      throw new UnparseableDecisionError("content is ambiguous between choices", "ambiguous");
    }
    if (parsedJson) {
      return {
        choice: choices[parsedJson.index]!,
        index: parsedJson.index,
        confidence: parsedJson.confidence,
        source: "content",
      };
    }
    const plain = resolveChoicePlain(contentText, choices);
    if (plain === "ambiguous") {
      throw new UnparseableDecisionError("content matches more than one choice", "ambiguous");
    }
    if (plain !== null) {
      return { choice: choices[plain]!, index: plain, confidence: null, source: "content" };
    }
  }

  if (reasoning && clean(reasoning)) {
    const parsedJson = tryChoiceJson(reasoning, choices);
    if (parsedJson && parsedJson !== "ambiguous") {
      return {
        choice: choices[parsedJson.index]!,
        index: parsedJson.index,
        confidence: parsedJson.confidence,
        source: "reasoning",
      };
    }
    const normReason = normChoice(reasoning);
    let bestIndex = -1;
    let bestPos = -1;
    for (let i = 0; i < choices.length; i++) {
      const nc = normChoice(choices[i]!);
      if (nc.length < 3) continue;
      const pos = normReason.lastIndexOf(nc);
      if (pos > bestPos) {
        bestPos = pos;
        bestIndex = i;
      }
    }
    if (bestIndex >= 0) {
      return { choice: choices[bestIndex]!, index: bestIndex, confidence: null, source: "reasoning" };
    }
  }

  throw new UnparseableDecisionError(
    clean(contentText) ? "content does not select one of the choices" : "content is empty and no choice found in reasoning",
    clean(contentText) ? "format" : "empty",
  );
}
