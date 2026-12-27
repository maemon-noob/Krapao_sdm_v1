import { describe, expect, it } from "vitest";
import { parseDecision, UnparseableDecisionError } from "../src/parse.js";

describe("parseDecision — content", () => {
  it("parses the typed JSON contract", () => {
    expect(parseDecision('{"answer":"YES","confidence":0.92}')).toEqual({
      answer: "yes",
      confidence: 0.92,
      source: "content",
    });
  });

  it("parses fenced JSON with lowercase answer", () => {
    const parsed = parseDecision('```json\n{"answer":"no","confidence":0.4}\n```');
    expect(parsed.answer).toBe("no");
    expect(parsed.confidence).toBe(0.4);
  });

  it("accepts alternate keys", () => {
    const parsed = parseDecision('{"decision":true,"probability":0.8}');
    expect(parsed.answer).toBe("yes");
    expect(parsed.confidence).toBe(0.8);
  });

  it("clamps confidence to 0..1 and drops invalid values", () => {
    expect(parseDecision('{"answer":"yes","confidence":1.4}').confidence).toBeNull();
    expect(parseDecision('{"answer":"yes","confidence":"0.25"}').confidence).toBe(0.25);
  });

  it("parses plain YES/NO", () => {
    expect(parseDecision("YES")).toEqual({ answer: "yes", confidence: null, source: "content" });
    expect(parseDecision("no.").answer).toBe("no");
    expect(parseDecision("**NO**").answer).toBe("no");
  });

  it("parses a labelled answer line", () => {
    expect(parseDecision("Answer: YES").answer).toBe("yes");
    expect(parseDecision("Verdict - NO").answer).toBe("no");
  });

  it("rejects ambiguous content containing both YES and NO", () => {
    expect(() => parseDecision("YES or NO")).toThrowError(UnparseableDecisionError);
    try {
      parseDecision("YES or NO");
    } catch (error) {
      expect((error as UnparseableDecisionError).reason).toBe("ambiguous");
    }
  });

  it("rejects prose without a decision", () => {
    expect(() => parseDecision("I am not sure.")).toThrowError(UnparseableDecisionError);
  });
});

describe("parseDecision — reasoning fallback", () => {
  it("uses the last YES/NO token in reasoning when content is empty", () => {
    const parsed = parseDecision("", "First I thought NO, but 16:40 is before 18:00, so YES.");
    expect(parsed).toEqual({ answer: "yes", confidence: null, source: "reasoning" });
  });

  it("prefers content over reasoning", () => {
    const parsed = parseDecision("NO", "maybe YES");
    expect(parsed.answer).toBe("no");
    expect(parsed.source).toBe("content");
  });

  it("throws empty when neither has a decision", () => {
    try {
      parseDecision("", "unchanged");
      throw new Error("should have thrown");
    } catch (error) {
      expect((error as UnparseableDecisionError).reason).toBe("empty");
    }
  });
});
