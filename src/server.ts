import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import type { Context } from "hono";
import { modelSpec } from "./config.js";
import { DecisionError, DecisionRouter, InputError } from "./router.js";
import { UnparseableDecisionError } from "./parse.js";
import { ProviderError } from "./providers/openai-compatible.js";
import { VERSION } from "./version.js";
import type { ChatMessage, ChoiceInput, DecisionInput } from "./types.js";
import { FeedError, type TwitterFeed } from "./feed.js";
import { MarketError, type BtcMarketData } from "./market.js";

export const ALIASES = [
  "krapao_sdm_v1",
  "krapao_sdm_v1:latest",
  "krapao-sdm-v1",
  "krapao_sdm",
  "sdm_v1",
];

const DEMO_FILE = fileURLToPath(new URL("../demo.html", import.meta.url));
const TRADING_DEMO_FILE = fileURLToPath(new URL("../trading_demo.html", import.meta.url));
const TRADING_DEMO2_FILE = fileURLToPath(new URL("../trading_demo2.html", import.meta.url));
const PUBLIC_PATHS = new Set([
  "/healthz",
  "/demo",
  "/demo.html",
  "/trading_demo.html",
  "/trading-demo",
  "/trading_demo2.html",
  "/trading-demo2",
]);

interface ChatCompletionBody {
  model?: string;
  messages?: { role?: string; content?: unknown }[];
  n?: number;
  best_of?: number;
  stream?: boolean;
  models?: unknown;
  route?: unknown;
  fallbacks?: unknown;
  context?: unknown;
  question?: unknown;
  reasoning_effort?: unknown;
  mode?: unknown;
  choices?: unknown;
}

const EFFORTS = new Set(["minimal", "low", "medium", "high", "max"]);

function effortFrom(value: unknown): string | undefined | null {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !EFFORTS.has(value)) return null;
  return value;
}

function constantTimeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

function errorBody(code: string, message: string) {
  return { error: { code, message } };
}

function chatError(c: Context, status: number, code: string, message: string) {
  return c.json(
    {
      error: {
        message,
        type: "invalid_request_error",
        code,
      },
    },
    status as 400,
  );
}

export function splitContextAndQuestion(messages: { role?: string; content?: unknown }[]):
  | { ok: true; context: string; question: string }
  | { ok: false; message: string } {
  const usable = messages
    .filter((m): m is { role: string; content: string } => typeof m.content === "string")
    .map((m) => ({ role: m.role, content: m.content }));

  let lastUser = -1;
  for (let i = usable.length - 1; i >= 0; i--) {
    if (usable[i]!.role === "user") {
      lastUser = i;
      break;
    }
  }
  if (lastUser === -1) return { ok: false, message: "a user message is required" };

  const raw = usable[lastUser]!.content;
  const fenced = raw.match(/CONTEXT:\s*<<<([\s\S]*?)>>>\s*QUESTION:\s*([\s\S]*)/i);
  if (fenced) {
    return {
      ok: true,
      context: (fenced[1] ?? "").trim(),
      question: stripTrailingInstruction(fenced[2] ?? ""),
    };
  }
  const labelled = raw.match(/CONTEXT:\s*([\s\S]*?)\s*QUESTION:\s*([\s\S]*)/i);
  if (labelled) {
    return {
      ok: true,
      context: (labelled[1] ?? "").trim(),
      question: stripTrailingInstruction(labelled[2] ?? ""),
    };
  }

  const context = usable
    .slice(0, lastUser)
    .map((m) => m.content)
    .filter((s) => s.trim().length > 0)
    .join("\n\n");
  return { ok: true, context, question: raw.trim() };
}

function stripTrailingInstruction(question: string): string {
  return question
    .replace(/\s*Return only the JSON decision object\.?\s*$/i, "")
    .replace(/\s*Answer with one word:?\s*YES or NO\.?\s*$/i, "")
    .trim();
}

export function createApp(
  router: DecisionRouter,
  options: { feed?: TwitterFeed; market?: BtcMarketData } = {},
): Hono {
  const app = new Hono();
  const config = router.config;
  const feed = options.feed;
  const market = options.market;

  app.use("*", async (c, next) => {
    const path = c.req.path;
    if (config.apiKeys.length === 0 || PUBLIC_PATHS.has(path)) return next();
    const auth = c.req.header("authorization") ?? "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    if (!token || !config.apiKeys.some((key) => constantTimeEqual(key, token))) {
      return c.json(errorBody("unauthorized", "missing or invalid API key"), 401);
    }
    return next();
  });

  app.get("/healthz", (c) =>
    c.json({
      ok: true,
      service: "krapao_sdm_v1",
      version: VERSION,
      provider: config.providerName,
      model: config.model,
      mock: router.provider.name === "mock",
      traces: router.traces.size(),
    }),
  );

  app.get("/v1/models", (c) => {
    const spec = modelSpec(config);
    const created = Math.floor(Date.parse("2026-12-27T00:00:00Z") / 1000);
    return c.json({
      object: "list",
      data: [
        { id: "krapao_sdm_v1", object: "model", created, owned_by: "krapao", root: "krapao_sdm_v1" },
        {
          id: spec.id,
          object: "model",
          created,
          owned_by: spec.provider,
          root: spec.id,
          context_window: spec.contextWindow,
          price: spec.price,
        },
      ],
    });
  });

  app.post("/v1/route", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json(errorBody("invalid_json", "request body must be JSON"), 400);
    }
    const input = body as Partial<DecisionInput>;
    try {
      return c.json(router.preview({ context: input?.context as string, question: input?.question as string }));
    } catch (error) {
      return mapError(c, error);
    }
  });

  app.post("/v1/choose", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json(errorBody("invalid_json", "request body must be JSON"), 400);
    }
    const input = body as Partial<ChoiceInput> & { reasoning_effort?: unknown };
    const effort = effortFrom(input?.reasoning_effort);
    if (effort === null) {
      return c.json(errorBody("invalid_input", "reasoning_effort must be one of minimal, low, medium, high, max"), 400);
    }
    try {
      const { result } = await router.choose(
        {
          context: input?.context as string,
          question: input?.question as string,
          choices: input?.choices as string[],
        },
        { reasoningEffort: effort },
      );
      return c.json(result);
    } catch (error) {
      return mapError(c, error);
    }
  });

  app.post("/v1/decide", async (c) => {
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json(errorBody("invalid_json", "request body must be JSON"), 400);
    }
    const input = body as Partial<DecisionInput> & {
      reasoning_effort?: unknown;
      mode?: unknown;
      choices?: unknown;
    };
    const effort = effortFrom(input?.reasoning_effort);
    if (effort === null) {
      return c.json(errorBody("invalid_input", "reasoning_effort must be one of minimal, low, medium, high, max"), 400);
    }
    if (input?.mode !== undefined && input.mode !== "binary" && input.mode !== "choice") {
      return c.json(errorBody("invalid_input", "mode must be binary or choice"), 400);
    }
    const hasChoices = input?.choices !== undefined;
    const mode = input?.mode === "choice" || (input?.mode === undefined && hasChoices) ? "choice" : "binary";
    if (mode === "binary" && hasChoices) {
      return c.json(errorBody("invalid_input", "choices are only valid in choice mode"), 400);
    }
    try {
      if (mode === "choice") {
        const { result } = await router.choose(
          {
            context: input?.context as string,
            question: input?.question as string,
            choices: input?.choices as string[],
          },
          { reasoningEffort: effort },
        );
        return c.json(result);
      }
      const { result } = await router.decide(
        {
          context: input?.context as string,
          question: input?.question as string,
        },
        { reasoningEffort: effort },
      );
      return c.json(result);
    } catch (error) {
      return mapError(c, error);
    }
  });

  app.post("/v1/chat/completions", async (c) => {
    let body: ChatCompletionBody;
    try {
      body = (await c.req.json()) as ChatCompletionBody;
    } catch {
      return chatError(c, 400, "invalid_json", "request body must be JSON");
    }
    if (!body || typeof body !== "object") {
      return chatError(c, 400, "invalid_request", "request body must be an object");
    }
    if (body.n !== undefined && body.n > 1) {
      return chatError(c, 400, "unsupported_parameter", "n > 1 is not supported; one decision per call");
    }
    if (body.best_of !== undefined && body.best_of > 1) {
      return chatError(c, 400, "unsupported_parameter", "best_of > 1 is not supported");
    }
    if (body.stream === true) {
      return chatError(c, 400, "unsupported_parameter", "streaming is not supported for boolean decisions");
    }
    if (body.models !== undefined || body.route !== undefined || body.fallbacks !== undefined) {
      return chatError(c, 400, "unsupported_parameter", "multi-model routing fields are not supported");
    }

    const requested = typeof body.model === "string" ? body.model : "";
    const allowed = [...ALIASES, config.model].map((m) => m.toLowerCase());
    if (!requested || !allowed.includes(requested.toLowerCase())) {
      return chatError(c, 404, "model_not_found", `unknown model ${JSON.stringify(requested)}; use krapao_sdm_v1`);
    }

    let input: { context: string; question: string };
    if (typeof body.context === "string" && typeof body.question === "string") {
      input = { context: body.context, question: body.question };
    } else if (Array.isArray(body.messages)) {
      const split = splitContextAndQuestion(body.messages as ChatMessage[]);
      if (!split.ok) return chatError(c, 400, "invalid_request", split.message);
      input = { context: split.context, question: split.question };
    } else {
      return chatError(c, 400, "invalid_request", "messages or context+question are required");
    }

    try {
      const effort = effortFrom(body.reasoning_effort);
      if (effort === null) {
        return chatError(c, 400, "invalid_request", "reasoning_effort must be one of minimal, low, medium, high, max");
      }
      if (body.mode !== undefined && body.mode !== "binary" && body.mode !== "choice") {
        return chatError(c, 400, "invalid_request", "mode must be binary or choice");
      }
      const hasChoices = body.choices !== undefined;
      const mode = body.mode === "choice" || (body.mode === undefined && hasChoices) ? "choice" : "binary";
      if (mode === "binary" && hasChoices) {
        return chatError(c, 400, "invalid_request", "choices are only valid in choice mode");
      }

      let content: string;
      let id: string;
      let usage: { in: number; out: number };
      if (mode === "choice") {
        const { result } = await router.choose(
          { ...input, choices: body.choices as string[] },
          { reasoningEffort: effort },
        );
        content = result.choice;
        id = result.id;
        usage = result.usage;
      } else {
        const { result } = await router.decide(input, { reasoningEffort: effort });
        content = result.answer;
        id = result.id;
        usage = result.usage;
      }
      return c.json({
        id: `chatcmpl-${id.replace(/^sdm-/, "")}`,
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model: config.model,
        choices: [
          {
            index: 0,
            message: { role: "assistant", content },
            finish_reason: "stop",
          },
        ],
        usage: {
          prompt_tokens: usage.in,
          completion_tokens: usage.out,
          total_tokens: usage.in + usage.out,
        },
        system_fingerprint: `krapao_sdm_v1@${VERSION}`,
      });
    } catch (error) {
      if (error instanceof DecisionError) {
        return chatError(c, error.status, error.code, error.message);
      }
      if (error instanceof InputError) {
        return chatError(c, error.status, error.code, error.message);
      }
      return chatError(c, 500, "internal_error", "internal error");
    }
  });

  app.get("/v1/feed/bitcoin", async (c) => {
    if (!feed) return c.json(errorBody("feed_unavailable", "twitter feed is not configured"), 503);
    try {
      return c.json(await feed.get());
    } catch (error) {
      if (error instanceof FeedError) {
        return c.json(errorBody(error.code, error.message), error.status as 503);
      }
      throw error;
    }
  });

  app.get("/v1/feed/btc-data", async (c) => {
    if (!market) return c.json(errorBody("market_unavailable", "market data collector is not configured"), 503);
    try {
      return c.json(await market.get());
    } catch (error) {
      if (error instanceof MarketError) {
        return c.json(errorBody(error.code, error.message), error.status as 503);
      }
      throw error;
    }
  });

  app.get("/v1/traces", (c) => {
    const limit = Number(c.req.query("limit") ?? 50);
    return c.json({
      object: "list",
      data: router.traces.list(Number.isFinite(limit) ? limit : 50),
    });
  });

  app.get("/v1/traces/:id", (c) => {
    const trace = router.traces.get(c.req.param("id"));
    if (!trace) return c.json(errorBody("not_found", "trace not found"), 404);
    return c.json(trace);
  });

  app.get("/ui", (c) => c.html(uiHtml()));

  app.get("/demo.html", (c) => {
    try {
      return c.html(readFileSync(DEMO_FILE, "utf8"));
    } catch {
      return c.json(errorBody("not_found", "demo.html is missing"), 404);
    }
  });

  app.get("/demo", (c) => c.redirect("/demo.html"));

  app.get("/trading_demo.html", (c) => {
    try {
      return c.html(readFileSync(TRADING_DEMO_FILE, "utf8"));
    } catch {
      return c.json(errorBody("not_found", "trading_demo.html is missing"), 404);
    }
  });

  app.get("/trading-demo", (c) => c.redirect("/trading_demo.html"));

  app.get("/trading_demo2.html", (c) => {
    try {
      return c.html(readFileSync(TRADING_DEMO2_FILE, "utf8"));
    } catch {
      return c.json(errorBody("not_found", "trading_demo2.html is missing"), 404);
    }
  });

  app.get("/trading-demo2", (c) => c.redirect("/trading_demo2.html"));

  app.notFound((c) => c.json(errorBody("not_found", "route not found"), 404));

  app.onError((_error, c) => c.json(errorBody("internal_error", "internal error"), 500));

  return app;
}

function mapError(c: Context, error: unknown) {
  if (error instanceof InputError) {
    return c.json(errorBody(error.code, error.message), error.status as 400);
  }
  if (error instanceof DecisionError) {
    return c.json(errorBody(error.code, error.message), error.status as 502);
  }
  if (error instanceof UnparseableDecisionError) {
    return c.json(errorBody("unparseable_decision", error.message), 502);
  }
  if (error instanceof ProviderError) {
    return c.json(errorBody(error.code, error.message), 502);
  }
  return c.json(errorBody("internal_error", "internal error"), 500);
}

function uiHtml(): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Krapao SDM v1 — decision traces</title>
<style>
  :root { --bg:#0b0d0e; --panel:#14181a; --line:#263033; --ink:#e8f0ef; --dim:#8fa2a0; --mint:#35ffd5; --red:#ff6b6b; }
  * { box-sizing:border-box; }
  body { margin:0; background:var(--bg); color:var(--ink); font:14px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace; }
  header { display:flex; gap:16px; align-items:baseline; padding:18px 22px; border-bottom:1px solid var(--line); }
  h1 { margin:0; font-size:16px; letter-spacing:.06em; text-transform:uppercase; }
  h1 b { color:var(--mint); }
  header span { color:var(--dim); font-size:12px; }
  main { display:grid; grid-template-columns:360px 1fr; gap:0; min-height:calc(100vh - 57px); }
  #list { border-right:1px solid var(--line); overflow:auto; max-height:calc(100vh - 57px); }
  .row { padding:12px 14px; border-bottom:1px solid var(--line); cursor:pointer; }
  .row:hover, .row.sel { background:var(--panel); }
  .row .q { white-space:nowrap; overflow:hidden; text-overflow:ellipsis; margin-bottom:6px; }
  .badge { display:inline-block; padding:1px 8px; border-radius:999px; font-weight:700; font-size:12px; text-transform:uppercase; }
  .yes { background:rgba(53,255,213,.14); color:var(--mint); }
  .no { background:rgba(255,107,107,.14); color:var(--red); }
  .err { background:rgba(255,193,7,.14); color:#ffc107; }
  .meta { color:var(--dim); font-size:11px; }
  #detail { padding:20px 24px; overflow:auto; max-height:calc(100vh - 57px); }
  .answer { font-size:56px; font-weight:800; letter-spacing:-.02em; margin:4px 0 10px; }
  .badge.choice { background:rgba(53,255,213,.08); color:var(--mint); text-transform:none; max-width:230px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; vertical-align:bottom; }
  .answer.choice { font-size:28px; line-height:1.3; word-break:break-word; color:var(--mint); }
  .answer.yes { color:var(--mint); } .answer.no { color:var(--red); }
  h2 { font-size:11px; color:var(--dim); text-transform:uppercase; letter-spacing:.1em; margin:20px 0 6px; }
  pre { margin:0; padding:14px; background:var(--panel); border:1px solid var(--line); border-radius:8px; white-space:pre-wrap; word-break:break-word; }
  .kv { display:flex; flex-wrap:wrap; gap:8px 22px; color:var(--dim); font-size:12px; }
  .kv b { color:var(--ink); font-weight:600; }
</style>
</head>
<body>
<header>
  <h1>Krapao <b>SDM</b> v1</h1>
  <span id="stat">loading…</span>
</header>
<main>
  <div id="list"></div>
  <div id="detail"><p class="meta">Waiting for decisions… POST {"context":"…","question":"…"} to /v1/decide</p></div>
</main>
<script>
const listEl = document.getElementById('list');
const detailEl = document.getElementById('detail');
const statEl = document.getElementById('stat');
let selectedId = null;

function el(tag, cls, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) n.textContent = text;
  return n;
}

function badge(r) {
  if (r.answer === 'yes') return el('span', 'badge yes', 'yes');
  if (r.answer === 'no') return el('span', 'badge no', 'no');
  if (r.mode === 'choice' && r.choice) return el('span', 'badge choice', r.choice.length > 30 ? r.choice.slice(0, 29) + '…' : r.choice);
  return el('span', 'badge err', r.error ? 'error' : '—');
}

function renderList(rows) {
  listEl.replaceChildren();
  if (!rows.length) {
    listEl.append(el('p', 'meta', 'No traces yet.'));
    return;
  }
  for (const r of rows) {
    const row = el('div', 'row' + (r.id === selectedId ? ' sel' : ''));
    row.onclick = () => { selectedId = r.id; loadTrace(r.id); refresh(); };
    const q = el('div', 'q', r.question || '(no question)');
    const line = el('div');
    line.append(badge(r), document.createTextNode(' '));
    line.append(el('span', 'meta', r.latencyMs + ' ms' + (r.confidence != null ? ' · conf ' + r.confidence : '')));
    row.append(q, line);
    listEl.append(row);
  }
}

async function loadTrace(id) {
  const res = await fetch('/v1/traces/' + encodeURIComponent(id));
  if (!res.ok) return;
  const t = await res.json();
  detailEl.replaceChildren();
  detailEl.append(el('div', 'meta', t.ts + ' · ' + t.id));
  if (t.answer) detailEl.append(el('div', 'answer ' + t.answer, t.answer.toUpperCase()));
  else if (t.mode === 'choice' && t.choice) detailEl.append(el('div', 'answer choice', t.choice.text));
  else detailEl.append(el('div', 'answer err', t.error ? 'ERROR' : '—'));

  const kv = el('div', 'kv');
  for (const [k, v] of [
    ['mode', t.mode || 'binary'],
    ...(t.mode === 'choice' ? [['choice index', t.choice ? t.choice.index : 'n/a']] : []),
    ['model', (t.route && t.route.model) || t.model || 'n/a'],
    ['provider', (t.route && t.route.provider) || t.provider || 'n/a'],
    ['source', t.answerSource || 'n/a'], ['latency', t.latencyMs + ' ms'],
    ['tokens', t.raw.usage.in + ' in / ' + t.raw.usage.out + ' out'],
    ['cost', '$' + Number(t.costUsd).toFixed(6)],
  ]) {
    const item = el('span'); item.append(document.createTextNode(k + ' '), el('b', '', String(v)));
    kv.append(item);
  }
  detailEl.append(kv);
  if (t.error) { detailEl.append(el('h2', '', 'error'), el('pre', '', t.error)); }
  detailEl.append(el('h2', '', 'context'), el('pre', '', t.input.context || '(empty)'));
  detailEl.append(el('h2', '', 'question'), el('pre', '', t.input.question));
  detailEl.append(el('h2', '', 'model reasoning'), el('pre', '', t.raw.reasoning || '(none stored)'));
  detailEl.append(el('h2', '', 'raw content'), el('pre', '', t.raw.content || '(empty)'));
}

async function refresh() {
  const [listRes, health] = await Promise.all([
    fetch('/v1/traces?limit=40'),
    fetch('/healthz'),
  ]);
  if (listRes.ok) {
    const data = await listRes.json();
    renderList(data.data);
    if (!selectedId && data.data.length) {
      selectedId = data.data[0].id;
      loadTrace(selectedId);
    }
  }
  if (health.ok) {
    const h = await health.json();
    statEl.textContent = h.model + ' · ' + h.provider + (h.mock ? ' · mock' : '') + ' · ' + h.traces + ' traces';
  }
}

refresh();
setInterval(refresh, 2000);
</script>
</body>
</html>`;
}
