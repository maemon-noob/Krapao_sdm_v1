# Changelog

## 2.0.0 — 2026-12-27

- **Breaking:** removed the yes/no binary mode. Multiple choice is now the only decision mode.
- Removed binary prompt, binary parser (`parseDecision`), `router.decide()`, `--one-word` CLI `decide` command, the binary `answer` fields in results and traces, and the demo mode switch.
- `POST /v1/choose` is the decision endpoint; `POST /v1/decide` remains only as a choice-only alias (requires `choices`, rejects any `mode` other than `"choice"` with `400 invalid_input`). `POST /v1/chat/completions` now requires `choices`, and `/v1/route` previews with choices.
- `demo.html` is choice-only (no Yes/No switch); `trading_demo.html` now sends the 50-post `$bitcoin` feed to `/v1/choose` with a 4-choice question; `trading_demo2.html` unchanged (already choice-only).
- Choice results no longer include the redundant `answer` field — use `choice` + `index`. Responses without `choices` return `400 invalid_choices`; a non-choice `mode` returns `400 invalid_input`.
- Eval now runs the same 48 labeled cases as 2-choice (`Yes`/`No`) decisions through `router.choose()`: 96/96 correct over 2 runs, 0 flips.
- Tests updated for choice-only behavior (65 tests).

## 1.4.0 — 2026-12-27

- Rebuilt `trading_demo2.html` around the multiple-choice mode: instead of two fixed yes/no signals, the page sends the full public BTC snapshot to `POST /v1/choose` with an editable question and an editable list of choices (defaults: Long bitcoin now / Wait for confirmation / Short bitcoin / Stay flat; 2–50 enforced client- and server-side).
- The decision card shows the picked choice, its `#index of N`, confidence, latency, reasoning and the exact question asked; edits apply on the next 60s refresh or via **Ask now**. The data panel, context preview and 60s polling are unchanged.
- Updated the demo server test and docs; 81 tests pass.

## 1.3.0 — 2026-12-27

- Added a **multiple-choice mode** alongside yes/no: users supply their own 2–50 choices (max 500 chars each, no duplicates), Krapao SDM picks exactly one and returns it with its 0-based index, confidence and a single decider call.
- Added `POST /v1/choose` and `mode: "choice"` on `POST /v1/decide` (choice mode is inferred when `choices` is sent and no mode is given). `POST /v1/chat/completions` accepts `choices` too and returns the chosen text as assistant content.
- Added a strict choice parser (JSON choice/1-based label/index, exact text, numbered label, prose, last-choice-in-reasoning fallback) that rejects invented, ambiguous or conflicting picks with `502 unparseable_choice`; validation errors use `400 invalid_choices`.
- Traces now record `mode`, the submitted `choices`, and the picked `{text,index}`; `/ui` renders choice traces; `demo.html` has a Yes/No ↔ Multiple choice switch and a choices textarea; CLI gained `choose`.
- Added 18 tests (81 total).

## 1.2.0 — 2026-12-27

- Added `trading_demo2.html`: every 60s fetches a large public BTC trading-data snapshot, shows every data line used, and asks `should I short bitcoin` and `should I long bitcoin` on the same context (reasoning effort low).
- Added `GET /v1/feed/btc-data` backed by `src/market.ts` + `src/indicators.ts`: multi-venue spot, 6 OHLCV timeframes with technical indicators and raw candles (context budget 120k chars), Binance futures funding/OI/positioning, Bybit/OKX/Deribit derivatives, Deribit options (DVOL, term structure, max pain), order books/trades, mempool.space on-chain stats, Fear & Greed, CoinGecko/Coinpaprika metrics. Failed sources become warnings; stale cache fallback; 60s TTL.
- `/v1/decide` and `/v1/chat/completions` accept optional `reasoning_effort`; default behaviour unchanged.
- Added 16 tests (63 total).
- Bumped version to 1.2.0.

## 1.1.0 — 2026-12-27

- Added `trading_demo.html`: polls every 30s, fetches the latest 50 `$bitcoin` posts, renders everything fetched, and asks Krapao SDM `should I long bitcoin` — showing the strict yes/no answer with confidence, latency and reasoning.
- Added `GET /v1/feed/bitcoin`: a cached `$bitcoin` feed built from active X accounts through X's public guest GraphQL timelines (`src/feed.ts`, `src/xfeatures.ts`). Retweets and non-bitcoin posts are filtered, duplicates removed, newest 50 returned, 120s server cache with stale fallback; partial account failures surface as warnings.
- Added 11 feed/demo tests (47 total).
- Bumped version to 1.1.0.

## 1.0.0 — 2026-12-27

- Initial release of **Krapao_sdm_v1**, a Jev-style boolean decision router.
- `POST /v1/decide` turns `{context, question}` into a strict `yes`/`no` answer with optional confidence; `POST /v1/chat/completions` exposes the same decision through an OpenAI-compatible alias.
- Single decider slot, exactly one upstream call per decision, no retries, no fallbacks. `/v1/route` previews the route with zero inference calls.
- Strict parser: typed JSON contract or plain YES/NO; ambiguous output is rejected; empty content falls back to the last decision in model reasoning and is marked in the trace.
- Closed-world rule: `NO` unless the context clearly establishes the claim.
- Traces with prompt, raw content, reasoning, usage, latency and cost; `/v1/traces`, `/v1/traces/:id` and `/ui` viewer; optional JSONL trace file.
- Live evaluation with `mistral-5-nano` via the `custom` provider on 48 balanced hand-built decisions × 2 runs: 96/96 correct, 0 flips, mean 908 ms, $0.
- 36 tests covering parser, router, single-dispatch transport and HTTP API.
- Demo page `demo.html` served at `/demo.html` (alias `/demo`): two inputs (context, question), submit, yes/no answer card with confidence, latency and an optional model-reasoning panel.
- Deployed locally as systemd unit `krapao-sdm.service` on `0.0.0.0:8099`; demo at `http://<host>:8099/demo.html`.
