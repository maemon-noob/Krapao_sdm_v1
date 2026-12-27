# Krapao_sdm_v1

**A Jev-style multiple-choice decision router: context + question + 2–50 choices in, one strict pick out.**

TypeSafe Jev returns typed decisions (boolean / choice / score) with probabilities and no prose. Krapao SDM v1 gives a general OpenAI-compatible LLM that shape: one context, one question, one list of user-supplied choices (2–50) and exactly one pick from that list, returned with a confidence and its 0-based index. Multiple choice is the **only** mode — the earlier yes/no mode was removed in 2.0.0.

It wraps the model with a fixed instruction, deterministic decoding, a strict parser and a single-dispatch transport, and it records every decision as a trace with the model's full reasoning.

Tested live with **`mistral-5-nano`** through the **`custom`** provider.

## What it does

```
POST /v1/choose
{"context": "Bitcoin is down 60% from its high; funding is slightly negative and momentum is weak.",
 "question": "Which stance fits this data best?",
 "choices": ["Long bitcoin now", "Wait for confirmation", "Short bitcoin", "Stay flat"]}

-> {"id":"sdm-…","mode":"choice","choice":"Wait for confirmation","index":1,
    "confidence":0.72,"model":"mistral-5-nano","provider":"custom","latencyMs":908,
    "usage":{"in":339,"out":175},"costUsd":0}
```

- **Typed choice contract.** The model is instructed to reply with only `{"choice":"<exact text of a listed choice>","confidence":0..1}`. The router normalizes the result to the exact supplied choice text plus its 0-based `index`.
- **Choice limits.** `choices` must be an array of **2 to 50** non-empty strings, at most 500 characters each, with no duplicates (case/whitespace-insensitive). Violations return `400 invalid_choices` before any model call.
- **One pick, never invented.** The pick can never be invented, merged or reworded — anything not resolving to exactly one supplied choice fails with `502 unparseable_choice`.
- **Strict parser, never guesses.** Accepts the JSON contract (`choice` text, 1-based label or `index`), exact choice text, numbered labels (`2`, `Option 4`, `4. Stay flat`) or `Answer: text`. Ambiguous or conflicting content is rejected. If the content is empty but the model's reasoning ends in a choice, that choice is used and marked `answerSource: "reasoning"` in the trace.
- **Choice-only API.** Use `POST /v1/choose`; `POST /v1/decide` is kept as a choice-only alias that requires `choices` and rejects any `mode` other than `"choice"` with `400 invalid_input`. `POST /v1/chat/completions` also requires `choices`.
- **One dispatch.** Exactly one upstream POST per decision. No retries, no fallbacks, no second opinion, no hidden review call. Redirects, 4xx/5xx, malformed JSON and timeouts are terminal errors.
- **Auditable.** Each decision stores the prompt, submitted choices, picked `{text,index}`, raw content, reasoning, finish reason, token usage, latency, cost and route in `/v1/traces`, `/v1/traces/:id` and the `/ui` viewer. Set `SDM_TRACE_FILE` for one JSON line per decision.
- **Deterministic routing.** A single `decider` slot; `/v1/route` previews the route and estimated prompt tokens (choices required) with zero inference calls.

## Measured result

Live run through the actual `DecisionRouter.choose()` on a hand-built labeled set of **48 balanced cases** (24 labeled `yes` / 24 `no`, 22 categories: dates, policy, negation, arithmetic, multi-condition rules, missing information, etc.). Each case is posed as a 2-choice decision with `choices: ["Yes", "No"]`, **2 repeats**, `mistral-5-nano` via `custom`, temperature 0, default effort, `max_tokens: 8192`, `$0` marginal cost:

| Metric | Value |
|---|---:|
| Decisions | 96 (48 × 2 runs) |
| Correct | **96 / 96 (100%)** |
| Run 1 / Run 2 | 48/48 · 48/48 |
| Picks that flipped across runs | **0** |
| Parse failures / errors | 0 |
| Pick source | 96 content, 0 reasoning fallback |
| Latency | mean 821 ms · p95 2,007 ms |
| Tokens | 28,950 in · 13,815 out (mean 144 out/decision) |
| Cost | $0.000000 |
| Confidence | present 96/96 · mean 0.976 |

Read this honestly: 48 cases is a smoke-test set for the protocol, not a capability benchmark, and it only exercises 2-choice lists. The model got everything right, so confidence was **not calibrated** by this run — treat it as advisory, not a probability.

Reproduce:

```sh
npm ci --ignore-scripts
npm run verify          # typecheck + 65 tests + build
npm run eval            # 48 cases x RUNS (default 1; use RUNS=2 for repeats)
```

The eval reads provider credentials from `/root/workspace/krapao_v1/env.registry` when `SDM_BASE_URL` / `SDM_API_KEY` are not set in the environment. Results land in `eval/results/mistral-nano-v1/` (`answers.jsonl`, `results.csv`, `summary.json`).

## Run locally

Requires Node 22.13+ (Node 26 tested).

```sh
npm ci --ignore-scripts
npm run verify
SDM_BASE_URL="https://…/v1" SDM_API_KEY="…" \
  SDM_MODEL=mistral-5-nano SDM_PROVIDER=custom \
  npm run serve          # http://127.0.0.1:8099  · demos: /demo.html, /trading_demo.html, /trading_demo2.html
```

`NANO_BASE_URL` / `NANO_API_KEY` and `CUSTOM_BASE_URL` / `CUSTOM_API_KEY` are accepted as credential fallbacks. With no base URL (or `SDM_FORCE_MOCK=1`) the router runs an explicit offline mock provider; `/healthz` reports `"mock": true`, and the `choose` CLI refuses to run on mock unless `--allow-mock` is passed.

### API

| Endpoint | Purpose |
|---|---|
| `POST /v1/choose` | `{"context","question","choices":[...2..50],"reasoning_effort"?}` → `{"id","mode":"choice","choice","index","confidence","model","provider","latencyMs","usage","costUsd"}` |
| `POST /v1/decide` | Choice-only alias of `/v1/choose` (same body/response; `choices` required; `mode` other than `"choice"` → `400 invalid_input`) |
| `POST /v1/route` | Route preview (requires `choices`), **zero** inference calls |
| `POST /v1/chat/completions` | OpenAI-compatible alias (`model: krapao_sdm_v1`); `choices` required, returns the picked choice as the assistant content. Accepts `context`+`question` top-level fields, `CONTEXT:`/`QUESTION:` labels, or prior messages as context and the last user message as question |
| `GET /v1/models` | Virtual alias + configured decider model |
| `GET /v1/traces`, `/v1/traces/:id` | Recent traces / full trace with prompt, choices and reasoning |
| `GET /ui` | Live trace viewer |
| `GET /demo.html` (alias `/demo`) | Context + question + your own choices (2–50) → one pick, with reasoning toggle |
| `GET /trading_demo.html` (alias `/trading-demo`) | 30s polling demo: latest 50 `$bitcoin` posts → 4-choice bitcoin stance pick |
| `GET /trading_demo2.html` (alias `/trading-demo2`) | 60s polling demo: full public BTC snapshot → editable multiple-choice pick |
| `GET /v1/feed/bitcoin` | Latest 50 `$bitcoin` posts (guest X timeline, 2-minute cache) |
| `GET /v1/feed/btc-data` | Large public BTC trading-data snapshot + assembled context (60s cache) |
| `GET /healthz` | Liveness, version, model, provider, mock flag, trace count |

OpenAI-compatible example:

```sh
curl -s localhost:8099/v1/chat/completions -H 'content-type: application/json' -d '{
  "model": "krapao_sdm_v1",
  "context": "The clinic is open Monday through Friday.",
  "question": "Can I visit on Saturday?",
  "choices": ["Yes, it is open", "No, it is closed"],
  "messages": [{"role": "user", "content": "ignored when fields are present"}]
}'
# -> choices[0].message.content == "No, it is closed"
```

Choice example:

```sh
curl -s localhost:8099/v1/choose -H 'content-type: application/json' -d '{
  "context": "The shipment arrived at 16:40; the warehouse closes at 18:00 on weekdays.",
  "question": "What should happen to the shipment today?",
  "choices": ["Send it out for delivery", "Hold until tomorrow morning", "Return to sender"]
}'
# -> {"mode":"choice","choice":"Send it out for delivery","index":0,"confidence":0.9,...}
```

Requests with `n > 1`, `best_of > 1`, `stream: true`, `models`, `route` or `fallbacks` are rejected with HTTP 400. Unknown models return 404. Missing or out-of-range `choices` return `400 invalid_choices`. If `SDM_API_KEYS` is set, `/v1/*` and `/ui` require `Authorization: Bearer <key>`; `/healthz` stays open.

### Configuration

| Variable | Default | Meaning |
|---|---|---|
| `SDM_PROVIDER` | `custom` | Provider name recorded in traces |
| `SDM_MODEL` | `mistral-5-nano` | Decider model ID |
| `SDM_BASE_URL` | — | OpenAI-compatible API root (not `/chat/completions`) |
| `SDM_API_KEY` | — | Bearer token for the endpoint |
| `SDM_REASONING_EFFORT` | model default | Optional effort value forwarded as `reasoning_effort` |
| `SDM_TEMPERATURE` | `0` | Decoding temperature |
| `SDM_MAX_TOKENS` | `8192` | Output ceiling (includes reasoning tokens on reasoning models) |
| `SDM_PRICE_IN` / `SDM_PRICE_OUT` | `0` / `0` | USD per 1M tokens; local endpoints are $0 |
| `SDM_CONTEXT_WINDOW` | `500000` | Informational model context window |
| `SDM_MAX_CONTEXT_CHARS` / `SDM_MAX_QUESTION_CHARS` | `300000` / `4000` | Input limits → HTTP 413 |
| `SDM_PORT` / `SDM_HOST` | `8099` / `127.0.0.1` | Server bind |
| `SDM_REQUEST_TIMEOUT_MS` | `120000` | Per-decision upstream timeout |
| `SDM_TRACE_FILE` | — | Append one JSON trace per decision |
| `SDM_TRACE_LIMIT` | `500` | In-memory trace ring size |
| `SDM_TRACE_REASONING` | `1` | Store model reasoning in traces |
| `SDM_API_KEYS` | — | Optional comma-separated client keys |
| `SDM_FEED_ACCOUNTS` | `BitcoinMagazine,BitcoinNewsCom,BitcoinArchive,Strategy,BitcoinCom` | X accounts merged into the `$bitcoin` feed |
| `SDM_FEED_TTL_MS` | `120000` | Server-side feed cache TTL |
| `SDM_FEED_LIMIT` | `50` | Feed posts returned |
| `SDM_FEED_TIMEOUT_MS` | `20000` | Per-request timeout for X feed calls |
| `SDM_MARKET_TTL_MS` | `60000` | Server-side BTC market-data cache TTL |
| `SDM_MARKET_MAX_CONTEXT_CHARS` | `120000` | Context character budget; candle series are trimmed to fit |
| `SDM_MARKET_TIMEOUT_MS` | `15000` | Per-request timeout for market-data sources |
| `SDM_FORCE_MOCK` | `0` | Force the explicit offline mock |

### CLI

```sh
npm run choose -- --context "The meeting is at 14:00 UTC. Priya is UTC+7." \
                  --question "When should Priya join?" \
                  --choices "At 14:00 UTC|At 21:00 local|The next morning" --picked
# At 21:00 local
npm run route -- --context "..." --question "..." --choices "a|b|c"   # preview, zero inference
npm run models
```

`choose` and `route` also accept a JSON body on stdin or `--json-file` with `context`, `question` and a `choices` array. `--choices "a|b|c"` splits on `|`; choices containing `|` should use the JSON form.

## What it is not

- It is still an LLM behind the router. The choice format is enforced, correctness is not. Validate on your own traffic before using picks to gate anything irreversible.
- Confidence is whatever the model states; it is not calibrated by this router.
- The pick is always one of your choices. If you need an abstain/unknown outcome, add it as an explicit choice (e.g. `"Not enough evidence"`).
- Prompt instructions tell the model to treat the context as data, but that is not a security boundary.
- Privacy: the full context and question are sent to the configured provider and stored in memory/trace. Use an approved endpoint and keep secrets out of context; disable reasoning persistence with `SDM_TRACE_REASONING=0` if needed.

## Bitcoin feed demo

`trading_demo.html` (served at `/trading_demo.html`) polls every **30 seconds**:

1. `GET /v1/feed/bitcoin` — latest 50 posts about `$bitcoin`.
2. Renders all 50 fetched posts (author, time, text, likes/retweets/replies, link) in a scrollable feed.
3. Sends the feed text as `context` to `POST /v1/choose` with the question **`What should I do about bitcoin?`** and choices **`Long bitcoin now` / `Wait for confirmation` / `Short bitcoin` / `Stay flat`**.
4. Shows the picked choice with `#index of 4`, confidence, latency, the exact context sent, and the model's reasoning.

The feed is built from active Bitcoin-focused X accounts (`BitcoinMagazine`, `BitcoinNewsCom`, `BitcoinArchive`, `Strategy`, `BitcoinCom`) through X's public web GraphQL endpoints with a guest token: retweets and non-bitcoin posts are filtered, duplicates removed and the newest 50 sorted by time. X's search endpoint requires a signed-in account, so this is an account-timeline feed, not a cashtag search. Results are cached server-side for **120 s** to stay within guest rate limits; the page still fetches every 30 s and labels cached/stale data.

## Bitcoin data demo

`trading_demo2.html` (served at `/trading_demo2.html`) refreshes every **60 seconds**:

1. `GET /v1/feed/btc-data` — one large key-free public BTC snapshot: **19 sections, ~1,822 data lines, ~119k characters (~30k est. tokens)**.
   - **Spot:** Binance, Coinbase, Kraken, Bitstamp, Gemini, OKX, KuCoin, Coinpaprika + cross-venue spread.
   - **Technicals + OHLCV:** Binance spot `1d`/`4h`/`1h`/`15m`/`5m` and USDT-M perp `1h` klines (500 bars fetched per timeframe, in-progress candle dropped), with SMA/EMA, RSI14, MACD, Bollinger, ATR, realized volatility, returns, ranges and volume stats; raw rows included up to the context budget (currently 430 daily, 400 4h, 350 1h, 200 15m, 96 5m, 250 perp 1h).
   - **Binance futures:** mark/index/basis, funding rate + 50-print history, open interest + 15m history, global/top long-short account ratios, taker buy/sell ratio, 24h stats.
   - **Other derivatives:** Bybit (ticker, OI history, funding), OKX (funding, OI, swap ticker), Deribit index.
   - **Deribit options:** DVOL 14-day history, OI by expiry, put/call ratios, OI-weighted IV, max-pain strikes, top strikes, nearest-expiry ATM IV.
   - **Order books & trades:** Binance 100-level and Kraken 50-level depth, ±0.5/1/2% depth and imbalance, last 50 Binance trades.
   - **On-chain (mempool.space):** fees, mempool backlog, hashrate, difficulty adjustment, last 15 blocks.
   - **Sentiment/stats:** Fear & Greed 30 days, CoinGecko market + global stats, Coinpaprika momentum.
2. Sends the **same context** to `POST /v1/choose` with the question (default **`Which stance fits this data best?`**) and the user-editable choices (defaults: `Long bitcoin now`, `Wait for confirmation`, `Short bitcoin`, `Stay flat`; **2–50** choices, one per line, max 500 chars each; `reasoning_effort: "low"`).
3. Shows the picked **choice**, `#index of N`, confidence, latency, the model's reasoning, every data line, and the exact context sent. Choice/question edits apply on the next 60s refresh or immediately via **Ask now**.

Live check on 2026-12-27: feed 119,181 chars / 1,822 lines / 19 sections, no source warnings; the choice decision on the full snapshot consumed ~66.5k input tokens and picked `Wait for confirmation` (#2 of 4, 68%, 15.6 s), and a 2-choice edit (`BTC price rises/falls over the next 7 days`) picked `BTC price falls over the next 7 days` (#2 of 2, 62%); `$0` cost. When a poll is in flight the countdown shows `…`.

## Deployed instance

This machine runs `krapao-sdm.service` (systemd, enabled at boot) from `/root/workspace/Krapao_sdm_v1`:

```sh
systemctl status krapao-sdm
# demo:          http://<host>:8099/demo.html
# trading demo:  http://<host>:8099/trading_demo.html
# trading demo2: http://<host>:8099/trading_demo2.html
# traces:        http://<host>:8099/ui
```

Credentials live in `/root/workspace/Krapao_sdm_v1/.env` (mode 0600, gitignored) with `SDM_HOST=0.0.0.0`, `SDM_PORT=8099`, `SDM_MODEL=mistral-5-nano`, `SDM_PROVIDER=custom`. Rebuild with `npm run build`, then `systemctl restart krapao-sdm`.

## Tests

```sh
npm test
```

**65 tests** across `test/parse.test.ts` (strict choice parser: JSON/labels/prose/conflicts/reasoning fallback), `test/router.test.ts` (single call, validation, traces, effort override, 2–50 choice limits), `test/one.test.ts` (one POST, no retry on 429/500/502/503, no redirects, malformed JSON, timeout), `test/feed.test.ts` (timeline parser, filter/dedupe/sort, cache TTL, stale fallback, errors), `test/indicators.test.ts` (SMA/EMA/RSI/MACD/Bollinger/ATR/volatility), `test/market.test.ts` (collection, cache, trimming, partial failures, stale cache) and `test/server.test.ts` (choose, choice-only `/v1/decide`, choice validation, route preview, chat compatibility, feeds, demos, auth, UI, model list).

## Layout

```
src/
  config.ts              environment → SdmConfig
  prompt.ts              fixed Jev-style multiple-choice instruction + prompt builder
  parse.ts               strict choice parser
  router.ts              one-dispatch DecisionRouter (preview + choose + trace)
  server.ts              Hono HTTP API, OpenAI compatibility, trace UI
  runtime.ts             config + provider + router wiring
  feed.ts                $bitcoin X feed: guest GraphQL client, filter, cache
  xfeatures.ts           X web GraphQL feature flags and query IDs
  indicators.ts          SMA/EMA/RSI/MACD/Bollinger/ATR/volatility helpers
  market.ts              public BTC trading-data collector + context builder
  providers/             OpenAI-compatible adapter, explicit mock
  trace.ts               in-memory ring + optional JSONL log
  cli.ts                 serve / choose / route / models
demo.html                context + question + choices demo (multiple choice only)
trading_demo.html        30s $bitcoin feed + 4-choice bitcoin stance demo
trading_demo2.html       60s full BTC market data + editable multiple-choice demo
eval/
  cases.json             48 labeled cases (24 yes / 24 no)
  run.mjs                live choice evaluation (choices Yes/No) → answers.jsonl, results.csv, summary.json
  results/mistral-nano-v1/  recorded live run
test/                    65 tests
```
