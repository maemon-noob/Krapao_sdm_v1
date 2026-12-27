import { describe, expect, it } from "vitest";
import { parseChoice, UnparseableDecisionError } from "../src/parse.js";

const CHOICES = ["Long bitcoin now", "Wait for confirmation", "Short bitcoin", "Stay flat"];

describe("parseChoice — content", () => {
  it("parses the typed JSON choice contract", () => {
    expect(parseChoice('{"choice":"Short bitcoin","confidence":0.8}', undefined, CHOICES)).toEqual({
      choice: "Short bitcoin",
      index: 2,
      confidence: 0.8,
      source: "content",
    });
  });

  it("parses fenced JSON and normalizes whitespace/case to the original choice", () => {
    const parsed = parseChoice('```json\n{"choice":"  long   BITCOIN now ","confidence":0.7}\n```', undefined, CHOICES);
    expect(parsed.choice).toBe("Long bitcoin now");
    expect(parsed.index).toBe(0);
    expect(parsed.confidence).toBe(0.7);
  });

  it("accepts 1-based labels and index fields in JSON", () => {
    expect(parseChoice('{"choice":"3"}', undefined, CHOICES).index).toBe(2);
    expect(parseChoice('{"index":2,"confidence":0.6}', undefined, CHOICES).index).toBe(2);
    expect(parseChoice('{"number":4}', undefined, CHOICES).index).toBe(3);
    expect(parseChoice('{"answer":"Option 2"}', undefined, CHOICES).index).toBe(1);
  });

  it("parses plain exact text, numbered labels, Option N and Answer: text", () => {
    expect(parseChoice("Short bitcoin", undefined, CHOICES).index).toBe(2);
    expect(parseChoice("2", undefined, CHOICES).index).toBe(1);
    expect(parseChoice("Option 4", undefined, CHOICES).index).toBe(3);
    expect(parseChoice("4. Stay flat", undefined, CHOICES).index).toBe(3);
    expect(parseChoice("Answer: Wait for confirmation", undefined, CHOICES).index).toBe(1);
  });

  it("supports single-letter and short choices", () => {
    expect(parseChoice("B", undefined, ["A", "B", "C"]).index).toBe(1);
    expect(parseChoice("Yes", undefined, ["Yes", "No"]).index).toBe(0);
  });

  it("rejects ambiguous, invented and empty content", () => {
    expect(() => parseChoice("Long bitcoin now or Short bitcoin", undefined, CHOICES)).toThrowError(UnparseableDecisionError);
    expect(() => parseChoice("Buy ethereum", undefined, CHOICES)).toThrowError(UnparseableDecisionError);
    expect(() => parseChoice('{"choice":"Buy ethereum"}', undefined, CHOICES)).toThrowError(UnparseableDecisionError);
    expect(() => parseChoice("", undefined, CHOICES)).toThrowError(UnparseableDecisionError);
  });

  it("rejects a JSON conflict between choice text and index", () => {
    expect(() => parseChoice('{"choice":"Short bitcoin","index":0}', undefined, CHOICES)).toThrowError(UnparseableDecisionError);
  });
});

describe("parseChoice — reasoning fallback", () => {
  it("uses the last mentioned choice in reasoning when content is empty", () => {
    const parsed = parseChoice(
      "",
      "First Long bitcoin now looked possible... but the data favors Stay flat. Final: Stay flat.",
      CHOICES,
    );
    expect(parsed).toEqual({ choice: "Stay flat", index: 3, confidence: null, source: "reasoning" });
  });

  it("uses a JSON pick inside reasoning when present", () => {
    const parsed = parseChoice("", 'so the answer is {"choice":"Short bitcoin","confidence":0.65}', CHOICES);
    expect(parsed.choice).toBe("Short bitcoin");
    expect(parsed.source).toBe("reasoning");
    expect(parsed.confidence).toBe(0.65);
  });

  it("prefers content over reasoning", () => {
    expect(parseChoice("Short bitcoin", "Stay flat", CHOICES).source).toBe("content");
  });
});
