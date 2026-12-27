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
    const after = joined.includes("CHOICES:")
      ? joined.slice(joined.indexOf("CHOICES:") + "CHOICES:".length)
      : "";
    const choices = [...after.matchAll(/^\s*\d+\.\s+(.+)$/gm)].map((m) => m[1]!.trim());
    const preferred = joined.includes("MOCK-PICK-LAST")
      ? choices[choices.length - 1]
      : (choices.find((c) => c.toLowerCase().includes("mock-pick")) ?? choices[0] ?? "choice");
    const text = JSON.stringify({ choice: preferred, confidence: 0.9 });
    return {
      text,
      reasoning: "mock decider",
      usage: { in: Math.max(1, Math.ceil(joined.length / 4)), out: Math.max(1, Math.ceil(text.length / 4)) },
      finishReason: "stop",
      raw: { model: params.model, choices: [{ message: { content: text }, finish_reason: "stop" }] },
    };
  }
}
