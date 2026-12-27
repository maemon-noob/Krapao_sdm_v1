import { describe, expect, it } from "vitest";
import { createApp, splitContextAndQuestion } from "../src/server.js";
import { createRuntime } from "../src/runtime.js";
import { MockProvider } from "../src/providers/mock.js";
import type { TwitterFeed } from "../src/feed.js";
import type { BtcMarketData } from "../src/market.js";

function appWith(env: NodeJS.ProcessEnv = {}) {
  const runtime = createRuntime({ SDM_FORCE_MOCK: "1", ...env });
  return { app: createApp(runtime.router), runtime };
}

describe("HTTP API", () => {
  it("POST /v1/decide returns yes/no and keeps a trace", async () => {
    const { app } = appWith();
    const res = await app.request("/v1/decide", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        context: "The warehouse closes at 18:00. The shipment arrived at 16:40.",
        question: "Did the shipment arrive before close?",
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { answer: string; id: string; confidence: number };
    expect(body.answer).toBe("yes");
    expect(typeof body.confidence).toBe("number");
    expect(body.id).toMatch(/^sdm-/);

    const traceRes = await app.request(`/v1/traces/${body.id}`);
    expect(traceRes.status).toBe(200);
    const trace = (await traceRes.json()) as { prompt: { system: string }; raw: { reasoning: string } };
    expect(trace.prompt.system).toContain("binary decision model");
    expect(trace.raw.reasoning.length).toBeGreaterThan(0);
  });

  it("POST /v1/decide returns no for a negative case", async () => {
    const { app } = appWith();
    const res = await app.request("/v1/decide", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ context: "MOCK-NO", question: "Is it true?" }),
    });
    expect(((await res.json()) as { answer: string }).answer).toBe("no");
  });

  it("rejects invalid /v1/decide input", async () => {
    const { app } = appWith();
    const res = await app.request("/v1/decide", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ context: "x", question: "   " }),
    });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("invalid_input");
  });

  it("POST /v1/choose picks exactly one supplied choice and traces the list", async () => {
    const { app } = appWith();
    const res = await app.request("/v1/choose", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        context: "MOCK-NO",
        question: "Which stance fits best?",
        choices: ["Red", "Green", "Blue"],
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      id: string;
      mode: string;
      answer: string;
      choice: string;
      index: number;
      confidence: number;
    };
    expect(body.mode).toBe("choice");
    expect(body.choice).toBe("Red");
    expect(body.answer).toBe("Red");
    expect(body.index).toBe(0);
    expect(typeof body.confidence).toBe("number");

    const trace = (await (await app.request(`/v1/traces/${body.id}`)).json()) as {
      mode: string;
      input: { choices: string[] };
      prompt: { system: string; user: string };
      choice: { text: string; index: number };
    };
    expect(trace.mode).toBe("choice");
    expect(trace.input.choices).toEqual(["Red", "Green", "Blue"]);
    expect(trace.prompt.system).toContain("multiple-choice decision model");
    expect(trace.prompt.user).toContain("3. Blue");
    expect(trace.choice).toEqual({ text: "Red", index: 0 });
  });

  it("/v1/decide supports explicit choice mode and infers it from choices", async () => {
    const { app } = appWith();
    const post = (payload: Record<string, unknown>) =>
      app.request("/v1/decide", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    const explicit = await post({ mode: "choice", context: "c", question: "Pick?", choices: ["Alpha", "Beta"] });
    expect(explicit.status).toBe(200);
    expect(((await explicit.json()) as { choice: string }).choice).toBe("Alpha");

    const inferred = await post({ context: "c", question: "Pick?", choices: ["Alpha", "Beta"] });
    expect(inferred.status).toBe(200);
    const inferredBody = (await inferred.json()) as { mode: string; choice: string; index: number };
    expect(inferredBody.mode).toBe("choice");
    expect(inferredBody.choice).toBe("Alpha");
    expect(inferredBody.index).toBe(0);

    const binary = await post({ context: "c", question: "Yes?" });
    expect(((await binary.json()) as { mode: string }).mode).toBe("binary");
  });

  it("rejects invalid choice requests over HTTP", async () => {
    const { app } = appWith();
    const post = (path: string, payload: Record<string, unknown>) =>
      app.request(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    const code = async (res: Response) => ((await res.json()) as { error: { code: string } }).error.code;

    const fiftyOne = Array.from({ length: 51 }, (_, i) => `Choice ${i + 1}`);
    expect(await code(await post("/v1/choose", { context: "c", question: "q?", choices: fiftyOne }))).toBe("invalid_choices");
    expect((await post("/v1/choose", { context: "c", question: "q?", choices: ["only"] })).status).toBe(400);
    expect(await code(await post("/v1/choose", { context: "c", question: "q?", choices: ["a", "a"] }))).toBe("invalid_choices");
    expect(await code(await post("/v1/choose", { context: "c", question: "q?" }))).toBe("invalid_choices");
    expect(await code(await post("/v1/choose", { context: "c", question: "q?", choices: ["a", "b", "c"].slice(0, 2).concat("") }))).toBe("invalid_choices");
    expect(await code(await post("/v1/decide", { mode: "binary", context: "c", question: "q?", choices: ["a", "b"] }))).toBe("invalid_input");
    expect(await code(await post("/v1/decide", { mode: "ranked", context: "c", question: "q?", choices: ["a", "b"] }))).toBe("invalid_input");

    const fifty = Array.from({ length: 50 }, (_, i) => `Choice ${i + 1}`);
    expect((await post("/v1/choose", { context: "c", question: "q?", choices: fifty })).status).toBe(200);
  });

  it("POST /v1/route previews without inference", async () => {
    const { app, runtime } = appWith();
    const res = await app.request("/v1/route", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ context: "ctx", question: "Is ctx ctx?" }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { model: string; provider: string };
    expect(body.model).toBe("mistral-5-nano");
    expect(runtime.router.traces.size()).toBe(0);
  });

  it("OpenAI-compatible chat completions returns one word", async () => {
    const { app } = appWith();
    const res = await app.request("/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "krapao_sdm_v1",
        messages: [
          { role: "system", content: "Clinic is open Monday-Friday." },
          { role: "user", content: "Is the clinic open on Wednesday?" },
        ],
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      object: string;
      choices: { message: { content: string } }[];
      usage: { total_tokens: number };
      model: string;
    };
    expect(body.object).toBe("chat.completion");
    expect(body.choices[0]!.message.content).toBe("yes");
    expect(body.model).toBe("mistral-5-nano");
    expect(body.usage.total_tokens).toBeGreaterThan(0);
  });

  it("chat completions accepts explicit context+question fields", async () => {
    const { app } = appWith();
    const res = await app.request("/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "krapao_sdm_v1",
        context: "MOCK-NO",
        question: "Is it true?",
        messages: [{ role: "user", content: "ignored when fields present" }],
      }),
    });
    const body = (await res.json()) as { choices: { message: { content: string } }[] };
    expect(body.choices[0]!.message.content).toBe("no");
  });

  it("chat completions accepts choices and returns the picked choice", async () => {
    const { app } = appWith();
    const call = (payload: Record<string, unknown>) =>
      app.request("/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    const res = await call({
      model: "krapao_sdm_v1",
      context: "c",
      question: "Pick one?",
      choices: ["Red", "Green", "Blue"],
      messages: [{ role: "user", content: "ignored when fields present" }],
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { choices: { message: { content: string } }[] };
    expect(body.choices[0]!.message.content).toBe("Red");

    const tooMany = await call({
      model: "krapao_sdm_v1",
      context: "c",
      question: "Pick one?",
      choices: Array.from({ length: 51 }, (_, i) => `C${i}`),
      messages: [{ role: "user", content: "x" }],
    });
    expect(tooMany.status).toBe(400);
    expect(((await tooMany.json()) as { error: { code: string } }).error.code).toBe("invalid_choices");

    const mismatch = await call({
      model: "krapao_sdm_v1",
      mode: "binary",
      context: "c",
      question: "q?",
      choices: ["a", "b"],
      messages: [{ role: "user", content: "x" }],
    });
    expect(mismatch.status).toBe(400);
    expect(((await mismatch.json()) as { error: { code: string } }).error.code).toBe("invalid_request");
  });

  it("rejects multi-completion, streaming and unknown models", async () => {
    const { app } = appWith();
    const call = (payload: Record<string, unknown>) =>
      app.request("/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
      });
    expect((await call({ model: "krapao_sdm_v1", n: 2, messages: [{ role: "user", content: "x" }] })).status).toBe(400);
    expect(
      (await call({ model: "krapao_sdm_v1", stream: true, messages: [{ role: "user", content: "x" }] })).status,
    ).toBe(400);
    expect((await call({ model: "other-model", messages: [{ role: "user", content: "x" }] })).status).toBe(404);
    expect((await call({ model: "krapao_sdm_v1", messages: [{ role: "assistant", content: "x" }] })).status).toBe(400);
  });

  it("enforces optional bearer auth but leaves /healthz open", async () => {
    const { app } = appWith({ SDM_API_KEYS: "secret-key" });
    expect((await app.request("/healthz")).status).toBe(200);
    expect((await app.request("/v1/models")).status).toBe(401);
    const ok = await app.request("/v1/decide", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer secret-key" },
      body: JSON.stringify({ context: "c", question: "q?" }),
    });
    expect(ok.status).toBe(200);
  });

  it("serves the trace UI and model list", async () => {
    const { app } = appWith();
    const ui = await app.request("/ui");
    expect(ui.status).toBe(200);
    expect(await ui.text()).toContain("Krapao");
    const models = (await (await app.request("/v1/models")).json()) as {
      data: { id: string }[];
    };
    expect(models.data.map((m) => m.id)).toContain("krapao_sdm_v1");
    expect(models.data.map((m) => m.id)).toContain("mistral-5-nano");
  });

  it("serves the two-input demo page at /demo.html and /demo", async () => {
    const { app } = appWith();
    const res = await app.request("/demo.html");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain('id="context"');
    expect(html).toContain('id="question"');
    expect(html).toContain("/v1/decide");
    expect(html).toContain("/v1/choose");
    expect(html).toContain("Multiple choice");
    expect(html).toContain('id="choices"');
    const redirect = await app.request("/demo");
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get("location")).toBe("/demo.html");
  });

  it("serves the trading demo page with the long-bitcoin question", async () => {
    const { app } = appWith();
    const res = await app.request("/trading_demo.html");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("should I long bitcoin");
    expect(html).toContain("/v1/feed/bitcoin");
    expect(html).toContain("POLL_MS = 30000");
    expect(html).toContain('id="tweets"');
    const redirect = await app.request("/trading-demo");
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get("location")).toBe("/trading_demo.html");
  });

  it("keeps the demo page public when API keys are configured", async () => {
    const { app } = appWith({ SDM_API_KEYS: "secret-key" });
    expect((await app.request("/demo.html")).status).toBe(200);
    expect((await app.request("/ui")).status).toBe(401);
  });

  it("serves the bitcoin twitter feed endpoint", async () => {
    const { app: _unused, runtime } = appWith();
    const payload = {
      source: "x-guest-timeline" as const,
      query: "$bitcoin",
      accounts: ["BitcoinMagazine"],
      fetchedAt: "2026-12-27T15:00:00.000Z",
      count: 1,
      cached: false,
      tweets: [
        {
          id: "1",
          text: "Bitcoin ETF inflows hit a record",
          createdAt: "2026-12-27T14:00:00.000Z",
          author: { handle: "BitcoinMagazine", name: "Bitcoin Magazine" },
          metrics: { likes: 10, replies: 1, retweets: 3, quotes: 0, views: 500 },
          url: "https://x.com/BitcoinMagazine/status/1",
        },
      ],
    };
    const fakeFeed = { get: async () => payload } as unknown as TwitterFeed;
    const app = createApp(runtime.router, { feed: fakeFeed });
    const res = await app.request("/v1/feed/bitcoin");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { count: number; tweets: { text: string }[]; query: string };
    expect(body.query).toBe("$bitcoin");
    expect(body.count).toBe(1);
    expect(body.tweets[0]!.text).toContain("Bitcoin");
  });

  it("returns 503 for the feed endpoint when no feed is configured", async () => {
    const { app } = appWith();
    const res = await app.request("/v1/feed/bitcoin");
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("feed_unavailable");
  });

  it("serves the btc market-data feed endpoint", async () => {
    const { runtime } = appWith();
    const payload = {
      fetchedAt: "2026-12-27T16:00:00.000Z",
      source: "public-btc-market-data" as const,
      cached: false,
      context: "BTC TRADING DATA SNAPSHOT\n\n## Spot\n- Binance last $50,000",
      contextChars: 64,
      estTokens: 16,
      sections: [{ id: "spot", title: "Spot market", source: "test", kind: "facts" as const, items: ["Binance last $50,000"] }],
      sectionCount: 1,
      itemCount: 1,
    };
    const fakeMarket = { get: async () => payload } as unknown as BtcMarketData;
    const app = createApp(runtime.router, { market: fakeMarket });
    const res = await app.request("/v1/feed/btc-data");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { source: string; context: string; sectionCount: number };
    expect(body.source).toBe("public-btc-market-data");
    expect(body.context).toContain("BTC TRADING DATA SNAPSHOT");
    expect(body.sectionCount).toBe(1);
  });

  it("returns 503 for the btc market-data feed when not configured", async () => {
    const { app } = appWith();
    const res = await app.request("/v1/feed/btc-data");
    expect(res.status).toBe(503);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("market_unavailable");
  });

  it("serves trading_demo2.html with editable multiple-choice controls", async () => {
    const { app } = appWith();
    const res = await app.request("/trading_demo2.html");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    const html = await res.text();
    expect(html).toContain("/v1/choose");
    expect(html).toContain('id="question"');
    expect(html).toContain('id="choices"');
    expect(html).toContain("Long bitcoin now");
    expect(html).toContain("Wait for confirmation");
    expect(html).toContain("Short bitcoin");
    expect(html).toContain("Stay flat");
    expect(html).toContain("/v1/feed/btc-data");
    expect(html).toContain("POLL_MS = 60000");
    expect(html).toContain('id="sections"');
    expect(html).toContain("MAX_CHOICES = 50");
    expect(html).not.toContain("should I short bitcoin");
    expect(html).not.toContain("should I long bitcoin");
    const redirect = await app.request("/trading-demo2");
    expect(redirect.status).toBe(302);
    expect(redirect.headers.get("location")).toBe("/trading_demo2.html");
  });

  it("validates reasoning_effort on /v1/decide", async () => {
    const { app } = appWith();
    const call = (effort: unknown) =>
      app.request("/v1/decide", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ context: "c", question: "q?", reasoning_effort: effort }),
      });
    expect((await call("low")).status).toBe(200);
    expect((await call("ultra")).status).toBe(400);
  });

  it("exposes a mock indicator on /healthz", async () => {
    const { app } = appWith();
    const health = (await (await app.request("/healthz")).json()) as { mock: boolean; model: string };
    expect(health.mock).toBe(true);
    expect(health.model).toBe("mistral-5-nano");
  });
});

describe("splitContextAndQuestion", () => {
  it("splits prior messages as context and the last user message as question", () => {
    const split = splitContextAndQuestion([
      { role: "system", content: "Policy text" },
      { role: "user", content: "Is the claim valid?" },
    ]);
    expect(split).toEqual({ ok: true, context: "Policy text", question: "Is the claim valid?" });
  });

  it("extracts fenced CONTEXT/QUESTION labels", () => {
    const split = splitContextAndQuestion([
      {
        role: "user",
        content: "CONTEXT:\n<<<\nA is 1.\n>>>\n\nQUESTION:\nIs A 1?\n\nReturn only the JSON decision object.",
      },
    ]);
    expect(split).toEqual({ ok: true, context: "A is 1.", question: "Is A 1?" });
  });

  it("fails when there is no user message", () => {
    const split = splitContextAndQuestion([{ role: "system", content: "x" }]);
    expect(split.ok).toBe(false);
  });

  it("mock provider is selectable through runtime override", () => {
    const runtime = createRuntime({}, new MockProvider());
    expect(runtime.router.provider.name).toBe("mock");
  });
});
