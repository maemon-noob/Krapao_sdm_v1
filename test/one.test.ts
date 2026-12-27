import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { OpenAICompatibleAdapter, ProviderError } from "../src/providers/openai-compatible.js";

interface Recorder {
  requests: number;
  lastBody: Record<string, unknown> | null;
  url: string;
  close: () => Promise<void>;
}

async function startServer(
  handler: (req: IncomingMessage, res: ServerResponse, body: string) => void,
): Promise<Recorder> {
  const state: Recorder = {
    requests: 0,
    lastBody: null,
    url: "",
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  let server!: Server;
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      state.requests++;
      try {
        state.lastBody = JSON.parse(body) as Record<string, unknown>;
      } catch {
        state.lastBody = null;
      }
      handler(req, res, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("no port");
  state.url = `http://127.0.0.1:${address.port}/v1`;
  return state;
}

const messages = [
  { role: "system" as const, content: "choose" },
  { role: "user" as const, content: "context+question+choices" },
];

let active: Recorder | null = null;
afterEach(async () => {
  await active?.close();
  active = null;
});

describe("one dispatch transport", () => {
  it("makes exactly one POST and preserves reasoning_content", async () => {
    active = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          model: "mistral-5-nano",
          choices: [
            {
              message: { content: '{"choice":"A","confidence":0.9}', reasoning_content: "thinking" },
              finish_reason: "stop",
            },
          ],
          usage: { prompt_tokens: 120, completion_tokens: 30 },
        }),
      );
    });
    const adapter = new OpenAICompatibleAdapter("custom", {
      baseUrl: active.url,
      apiKey: "k",
      timeoutMs: 2000,
    });
    const result = await adapter.chat({
      model: "mistral-5-nano",
      messages,
      temperature: 0,
      maxTokens: 256,
      reasoningEffort: "low",
    });
    expect(active.requests).toBe(1);
    expect(result.text).toContain('"choice":"A"');
    expect(result.reasoning).toBe("thinking");
    expect(result.usage).toEqual({ in: 120, out: 30 });
    expect(active.lastBody).toMatchObject({
      model: "mistral-5-nano",
      temperature: 0,
      max_tokens: 256,
      reasoning_effort: "low",
      stream: false,
    });
  });

  it("does not retry on 429 or 500", async () => {
    for (const status of [429, 500, 502, 503]) {
      active = await startServer((_req, res) => {
        res.writeHead(status, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "nope" }));
      });
      const adapter = new OpenAICompatibleAdapter("custom", { baseUrl: active.url, timeoutMs: 2000 });
      await expect(
        adapter.chat({ model: "mistral-5-nano", messages }),
      ).rejects.toBeInstanceOf(ProviderError);
      expect(active.requests).toBe(1);
      await active.close();
      active = null;
    }
  });

  it("refuses redirects without following them", async () => {
    active = await startServer((_req, res) => {
      res.writeHead(307, { location: "http://127.0.0.1:1/elsewhere" });
      res.end();
    });
    const adapter = new OpenAICompatibleAdapter("custom", { baseUrl: active.url, timeoutMs: 2000 });
    await expect(adapter.chat({ model: "mistral-5-nano", messages })).rejects.toBeInstanceOf(ProviderError);
    expect(active.requests).toBe(1);
  });

  it("rejects malformed JSON bodies", async () => {
    active = await startServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end("not json");
    });
    const adapter = new OpenAICompatibleAdapter("custom", { baseUrl: active.url, timeoutMs: 2000 });
    await expect(adapter.chat({ model: "mistral-5-nano", messages })).rejects.toMatchObject({
      code: "provider_invalid",
    });
    expect(active.requests).toBe(1);
  });

  it("times out once with no retry", async () => {
    active = await startServer((_req, _res) => {
      /* never respond */
    });
    const adapter = new OpenAICompatibleAdapter("custom", { baseUrl: active.url, timeoutMs: 60 });
    await expect(adapter.chat({ model: "mistral-5-nano", messages })).rejects.toMatchObject({
      code: "provider_timeout",
    });
    expect(active.requests).toBe(1);
  });
});
