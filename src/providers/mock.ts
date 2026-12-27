import type { ProviderAdapter } from "../types.js";

export class MockProvider implements ProviderAdapter {
  readonly name = "mock";

  isConfigured(): boolean {
    return true;
  }

  async chat(params: {
    model: string;
    messages: { role: string; content: string }[];
  }): Promise<{
    text: string;
    reasoning?: string;
    usage: { in: number; out: number };
    finishReason?: string;
    raw: unknown;
  }> {
    const joined = params.messages.map((m) => m.content).join("\n");
    const answer = joined.includes("MOCK-NO") ? "NO" : "YES";
    const text = JSON.stringify({ answer, confidence: answer === "YES" ? 0.9 : 0.85 });
    return {
      text,
      reasoning: "mock decider",
      usage: { in: Math.max(1, Math.ceil(joined.length / 4)), out: Math.max(1, Math.ceil(text.length / 4)) },
      finishReason: "stop",
      raw: { model: params.model, choices: [{ message: { content: text }, finish_reason: "stop" }] },
    };
  }
}
