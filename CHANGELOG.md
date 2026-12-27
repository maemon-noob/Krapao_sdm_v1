# Changelog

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
