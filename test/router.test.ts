import { describe, expect, it } from "vitest";
import { DecisionRouter, InputError, DecisionError } from "../src/router.js";
import { TraceStore } from "../src/trace.js";
import { loadConfig } from "../src/config.js";
import type { ProviderAdapter } from "../src/types.js";

function fakeProvider(text: string, reasoning = "", calls?: { n: number }): ProviderAdapter {
  return {
    name: "custom",
    isConfigured: () => true,
    chat: async () => {
      if (calls) calls.n++;
      return {
        text,
        reasoning,
        usage: { in: 100, out: 20 },
        finishReason: "stop",
        raw: {},
      };
    },
  };
}

function makeRouter(text: string, env: NodeJS.ProcessEnv = {}, calls?: { n: number }) {
  const config = loadConfig({ SDM_FORCE_MOCK: "0", SDM_MAX_TOKENS: "512", ...env });
  const traces = new TraceStore(10);
  return new DecisionRouter(config, fakeProvider(text, "", calls), traces);
}

describe("DecisionRouter", () => {
  it("returns a strict boolean decision with one provider call", async () => {
    const calls = { n: 0 };
    const router = makeRouter('{"answer":"YES","confidence":0.91}', {}, calls);
    const { result, trace } = await router.decide({
      context: "The warehouse closes at 18:00. The shipment arrived at 16:40.",
      question: "Did the shipment arrive before the warehouse closed?",
    });
    expect(result.answer).toBe("yes");
    expect(result.confidence).toBe(0.91);
    expect(result.model).toBe("mistral-5-nano");
    expect(result.provider).toBe("custom");
    expect(result.costUsd).toBe(0);
    expect(calls.n).toBe(1);
    expect(trace.answerSource).toBe("content");
    expect(trace.prompt.system).toContain("binary decision model");
    expect(trace.prompt.user).toContain("The warehouse closes at 18:00");
    expect(router.traces.get(result.id)?.answer).toBe("yes");
  });

  it("preview makes zero inference calls", () => {
    const calls = { n: 0 };
    const router = makeRouter("YES", {}, calls);
    const preview = router.preview({ context: "abc", question: "Is abc abc?" });
    expect(preview.slot).toBe("decider");
    expect(preview.model).toBe("mistral-5-nano");
    expect(preview.provider).toBe("custom");
    expect(preview.estPromptTokens).toBeGreaterThan(0);
    expect(calls.n).toBe(0);
  });

  it("rejects empty questions and oversized inputs", () => {
    const router = makeRouter("YES", { SDM_MAX_CONTEXT_CHARS: "10", SDM_MAX_QUESTION_CHARS: "20" });
    expect(() => router.preview({ context: "", question: "  " })).toThrowError(InputError);
    expect(() => router.preview({ context: "x".repeat(11), question: "ok?" })).toThrowError(InputError);
    expect(() => router.preview({ context: "ok", question: "x".repeat(21) })).toThrowError(InputError);
  });

  it("surfaces unparseable decisions and stores an error trace", async () => {
    const router = makeRouter("I cannot decide");
    await expect(
      router.decide({ context: "ctx", question: "Is it true?" }),
    ).rejects.toMatchObject({ code: "unparseable_decision", status: 502 });
    const traces = router.traces.list(10);
    expect(traces).toHaveLength(1);
    expect(traces[0]!.answer).toBeNull();
  });

  it("normalizes input whitespace and records sizes", async () => {
    const router = makeRouter("NO");
    const { trace } = await router.decide({ context: " c ", question: " Is it? " });
    expect(trace.input.question).toBe("Is it?");
    expect(trace.input.context).toBe(" c ");
    expect(trace.input.contextChars).toBe(3);
  });

  it("passes a per-request reasoning effort override to the provider", async () => {
    let seen: string | undefined;
    const provider: ProviderAdapter = {
      name: "custom",
      isConfigured: () => true,
      chat: async (params) => {
        seen = params.reasoningEffort;
        return { text: "YES", usage: { in: 10, out: 2 }, finishReason: "stop", raw: {} };
      },
    };
    const router = new DecisionRouter(
      loadConfig({ SDM_FORCE_MOCK: "0", SDM_REASONING_EFFORT: "max" }),
      provider,
      new TraceStore(10),
    );
    await router.decide({ context: "ctx", question: "Is it true?" }, { reasoningEffort: "low" });
    expect(seen).toBe("low");
    await router.decide({ context: "ctx", question: "Is it true?" });
    expect(seen).toBe("max");
  });

  it("decision errors carry status 502", async () => {
    const router = makeRouter("maybe");
    try {
      await router.decide({ context: "", question: "?" });
      throw new Error("should throw");
    } catch (error) {
      expect(error).toBeInstanceOf(DecisionError);
      expect((error as DecisionError).status).toBe(502);
    }
  });
});

describe("DecisionRouter choice mode", () => {
  const CHOICES = ["Long bitcoin now", "Wait for confirmation", "Short bitcoin", "Stay flat"];

  it("picks one of the supplied choices with one provider call", async () => {
    const calls = { n: 0 };
    const router = makeRouter('{"choice":"Short bitcoin","confidence":0.81}', {}, calls);
    const { result, trace } = await router.choose({
      context: "Bitcoin is down 60% from its high.",
      question: "Which stance fits best?",
      choices: CHOICES,
    });
    expect(result.mode).toBe("choice");
    expect(result.choice).toBe("Short bitcoin");
    expect(result.answer).toBe("Short bitcoin");
    expect(result.index).toBe(2);
    expect(result.confidence).toBe(0.81);
    expect(calls.n).toBe(1);
    expect(trace.mode).toBe("choice");
    expect(trace.choice).toEqual({ text: "Short bitcoin", index: 2 });
    expect(trace.input.choices).toEqual(CHOICES);
    expect(trace.prompt.user).toContain("3. Short bitcoin");
    expect(trace.prompt.user).toContain("4. Stay flat");
    expect(trace.answer).toBeNull();
  });

  it("accepts exactly 50 choices and rejects 51", async () => {
    const fifty = Array.from({ length: 50 }, (_, i) => `Option ${i + 1}`);
    const router = makeRouter('{"choice":"15"}');
    const { result } = await router.choose({ context: "c", question: "q?", choices: fifty });
    expect(result.choice).toBe("Option 15");
    expect(result.index).toBe(14);
    await expect(
      router.choose({ context: "c", question: "q?", choices: [...fifty, "Option 51"] }),
    ).rejects.toMatchObject({ code: "invalid_choices", status: 400 });
  });

  it("validates choice list bounds, blanks, duplicates, lengths and types", async () => {
    const router = makeRouter('{"choice":"a"}');
    await expect(router.choose({ context: "c", question: "q?", choices: ["only one"] })).rejects.toMatchObject({
      code: "invalid_choices",
    });
    await expect(router.choose({ context: "c", question: "q?", choices: ["a", ""] })).rejects.toMatchObject({
      code: "invalid_choices",
    });
    await expect(router.choose({ context: "c", question: "q?", choices: ["a", "A"] })).rejects.toMatchObject({
      code: "invalid_choices",
    });
    await expect(
      router.choose({ context: "c", question: "q?", choices: ["a", "x".repeat(501)] }),
    ).rejects.toMatchObject({ code: "invalid_choices" });
    await expect(
      router.choose({ context: "c", question: "q?", choices: ["a", 5 as unknown as string] }),
    ).rejects.toMatchObject({ code: "invalid_choices" });
  });

  it("stores an error trace and returns unparseable_choice for an invented pick", async () => {
    const router = makeRouter('{"choice":"Buy ethereum"}');
    await expect(
      router.choose({ context: "c", question: "q?", choices: ["a", "b"] }),
    ).rejects.toMatchObject({ code: "unparseable_choice", status: 502 });
    const traces = router.traces.list(10);
    expect(traces).toHaveLength(1);
    expect(traces[0]!.mode).toBe("choice");
    expect(traces[0]!.choice).toBeNull();
    expect(traces[0]!.answer).toBeNull();
  });
});
