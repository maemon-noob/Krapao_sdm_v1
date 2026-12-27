import { describe, expect, it } from "vitest";
import { BtcMarketData, MarketError } from "../src/market.js";

const NOW = Date.UTC(2026, 11, 27, 12, 0, 0, 0);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function makeKlines(intervalMs = 3_600_000, count = 60) {
  const rows: unknown[][] = [];
  for (let i = 0; i < count; i++) {
    const t = NOW - (count - i) * intervalMs;
    const o = 100 + i;
    rows.push([t, String(o), String(o + 2), String(o - 2), String(o + 1), "10", t + intervalMs - 1, "1000", 100, "5", "500", "0"]);
  }
  // in-progress candle: closeTime in the future, must be dropped
  const t = NOW;
  rows.push([t, "160", "162", "158", "161", "10", t + intervalMs, "1000", 100, "5", "500", "0"]);
  return rows;
}

function fixtureFetch(opts: { failUrls?: string[]; allFail?: () => boolean } = {}) {
  const calls: string[] = [];
  const fetchImpl = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    if (opts.allFail?.()) return jsonResponse({ error: "down" }, 500);
    if (opts.failUrls?.some((s) => url.includes(s))) return jsonResponse({ error: "down" }, 500);
    if (url.includes("/klines")) return jsonResponse(makeKlines());
    if (url.includes("fapi.binance.com/fapi/v1/premiumIndex")) {
      return jsonResponse({ markPrice: "50000", indexPrice: "49950", lastFundingRate: "0.0001", nextFundingTime: NOW + 3_600_000 });
    }
    if (url.includes("fapi.binance.com/fapi/v1/ticker/24hr")) {
      return jsonResponse({ lastPrice: "50000", priceChangePercent: "1.5", highPrice: "50500", lowPrice: "49000", volume: "1000", quoteVolume: "50000000", count: 1000 });
    }
    if (url.includes("fapi.binance.com/fapi/v1/openInterest")) {
      return jsonResponse({ openInterest: "1000", time: NOW - 1000 });
    }
    if (url.includes("openInterestHist")) {
      return jsonResponse([
        { sumOpenInterest: "1000", sumOpenInterestValue: "50000000", timestamp: NOW - 86_400_000 },
        { sumOpenInterest: "1100", sumOpenInterestValue: "55000000", timestamp: NOW - 1000 },
      ]);
    }
    if (url.includes("fapi.binance.com/fapi/v1/fundingRate")) {
      return jsonResponse([
        { fundingTime: NOW - 28_800_000, fundingRate: "0.0001" },
        { fundingTime: NOW - 1000, fundingRate: "-0.00005" },
      ]);
    }
    if (url.includes("globalLongShortAccountRatio")) {
      return jsonResponse([
        { longShortRatio: "1.05", longAccount: "0.51", shortAccount: "0.49", timestamp: NOW - 3_600_000 },
        { longShortRatio: "1.1", longAccount: "0.52", shortAccount: "0.48", timestamp: NOW - 1000 },
      ]);
    }
    if (url.includes("topLongShortAccountRatio")) {
      return jsonResponse([{ longShortRatio: "1.2", timestamp: NOW - 1000 }]);
    }
    if (url.includes("takerlongshortRatio")) {
      return jsonResponse([{ buySellRatio: "1.05", buyVol: "100", sellVol: "95", timestamp: NOW - 1000 }]);
    }
    if (url.includes("api.binance.com/api/v3/ticker/24hr")) {
      return jsonResponse({ lastPrice: "50000", priceChangePercent: "1.5", highPrice: "50500", lowPrice: "49000", openPrice: "49500", volume: "1000", quoteVolume: "50000000", weightedAvgPrice: "49900", count: 1000 });
    }
    if (url.includes("api.binance.com/api/v3/depth")) {
      return jsonResponse({ bids: [["49999", "2"], ["49900", "3"]], asks: [["50001", "2"], ["50100", "3"]] });
    }
    if (url.includes("api.binance.com/api/v3/trades")) {
      return jsonResponse([
        { price: "50000", qty: "0.5", time: NOW - 2000, isBuyerMaker: false },
        { price: "49999", qty: "0.3", time: NOW - 1000, isBuyerMaker: true },
      ]);
    }
    if (url.includes("coinbase.com/products/BTC-USD/stats")) {
      return jsonResponse({ last: "50000", open: "49500", high: "50500", low: "49000", volume: "1000", volume_30day: "30000" });
    }
    if (url.includes("kraken.com/0/public/Ticker")) {
      return jsonResponse({ error: [], result: { XXBTZUSD: { a: ["50001", "1", "1"], b: ["49999", "1", "1"], c: ["50000", "1"], v: ["100", "1000"], p: ["100", "50000"], t: ["10", "1000"], l: ["1", "49000"], h: ["1", "50500"], o: "49500" } } });
    }
    if (url.includes("kraken.com/0/public/Depth")) {
      return jsonResponse({ error: [], result: { XXBTZUSD: { bids: [["49999", "2", 1], ["49900", "3", 1]], asks: [["50001", "2", 1], ["50100", "3", 1]] } } });
    }
    if (url.includes("bitstamp.net/api/v2/ticker")) {
      return jsonResponse({ last: "50000", bid: "49999", ask: "50001", open: "49500", high: "50500", low: "49000", vwap: "49900", volume: "1000" });
    }
    if (url.includes("gemini.com/v1/pubticker")) {
      return jsonResponse({ last: "50000", bid: "49999", ask: "50001", volume: { BTC: "100", USD: "5000000" } });
    }
    if (url.includes("okx.com/api/v5/market/ticker")) {
      if (url.includes("SWAP")) {
        return jsonResponse({ data: [{ last: "50000", high24h: "50500", low24h: "49000", vol24h: "1000", volCcy24h: "50000000" }] });
      }
      return jsonResponse({ data: [{ last: "50000", bidPx: "49999", askPx: "50001", open24h: "49500", high24h: "50500", low24h: "49000", vol24h: "1000", volCcy24h: "50000000" }] });
    }
    if (url.includes("okx.com/api/v5/public/funding-rate")) {
      return jsonResponse({ data: [{ fundingRate: "0.0001", fundingTime: String(NOW + 3_600_000), premium: "0.0001" }] });
    }
    if (url.includes("okx.com/api/v5/public/open-interest")) {
      return jsonResponse({ data: [{ oiCcy: "1000", oiUsd: "50000000", ts: String(NOW - 1000) }] });
    }
    if (url.includes("kucoin.com/api/v1/market/orderbook/level1")) {
      return jsonResponse({ data: { price: "50000", bestBid: "49999", bestBidSize: "1", bestAsk: "50001", bestAskSize: "1" } });
    }
    if (url.includes("bybit.com/v5/market/tickers")) {
      return jsonResponse({ result: { list: [{ lastPrice: "50000", markPrice: "50001", indexPrice: "49999", price24hPcnt: "0.015", highPrice24h: "50500", lowPrice24h: "49000", turnover24h: "50000000", volume24h: "1000", openInterest: "500", openInterestValue: "25000000", fundingRate: "0.0001", fundingIntervalHour: "8", basisRate: "0.0002" }] } });
    }
    if (url.includes("bybit.com/v5/market/open-interest")) {
      return jsonResponse({ result: { list: [{ openInterest: "500", timestamp: NOW - 1000 }, { openInterest: "480", timestamp: NOW - 3_600_000 }] } });
    }
    if (url.includes("bybit.com/v5/market/funding/history")) {
      return jsonResponse({ result: { list: [{ fundingRate: "0.0001", fundingRateTimestamp: NOW - 1000 }] } });
    }
    if (url.includes("deribit.com/api/v2/public/get_index_price")) {
      return jsonResponse({ result: { index_price: 50000 } });
    }
    if (url.includes("deribit.com/api/v2/public/get_volatility_index_data")) {
      return jsonResponse({ result: { data: [[NOW - 86_400_000, 70, 71, 69, 70], [NOW - 3_600_000, 68, 69, 67, 68.5]] } });
    }
    if (url.includes("deribit.com/api/v2/public/get_book_summary_by_currency")) {
      return jsonResponse({ result: [
        { instrument_name: "BTC-29JAN27-50000-C", mark_iv: 55, open_interest: 100, volume: 10, underlying_price: 50000 },
        { instrument_name: "BTC-29JAN27-50000-P", mark_iv: 57, open_interest: 120, volume: 12, underlying_price: 50000 },
        { instrument_name: "BTC-29JAN27-55000-C", mark_iv: 52, open_interest: 50, volume: 5, underlying_price: 50000 },
      ] });
    }
    if (url.includes("mempool.space/api/blocks/tip/height")) return new Response("900000", { status: 200 });
    if (url.includes("mempool.space/api/v1/fees/recommended")) {
      return jsonResponse({ fastestFee: 2, halfHourFee: 2, hourFee: 1, economyFee: 1, minimumFee: 1 });
    }
    if (url.includes("mempool.space/api/mempool")) {
      return jsonResponse({ count: 1000, vsize: 1_000_000, total_fee: 1_000_000, fee_histogram: [[1, 500_000], [2, 500_000]] });
    }
    if (url.includes("mempool.space/api/v1/difficulty-adjustment")) {
      return jsonResponse({ progressPercent: 10, difficultyChange: 0.5, remainingBlocks: 200, estimatedRetargetDate: NOW + 86_400_000, previousRetarget: -1, timeAvg: 600_000 });
    }
    if (url.includes("mempool.space/api/v1/mining/hashrate")) {
      return jsonResponse({ currentHashrate: 8e20, currentDifficulty: 1e14, hashrates: [{ timestamp: NOW / 1000 - 86_400, avgHashrate: 8e20 }] });
    }
    if (url.includes("mempool.space/api/v1/blocks")) {
      return jsonResponse([
        { height: 900002, timestamp: NOW / 1000 - 50, tx_count: 1000, extras: { medianFee: 1.2, avgFeeRate: 2, totalFees: 1_000_000, pool: { name: "AntPool" } } },
        { height: 900001, timestamp: NOW / 1000 - 650, tx_count: 1200, extras: { medianFee: 1.5, avgFeeRate: 2, totalFees: 1_100_000, pool: { name: "AntPool" } } },
        { height: 900000, timestamp: NOW / 1000 - 1250, tx_count: 900, extras: { medianFee: 1.1, avgFeeRate: 2, totalFees: 900_000, pool: { name: "Foundry USA" } } },
      ]);
    }
    if (url.includes("alternative.me/fng")) {
      return jsonResponse({ data: [
        { value: "20", value_classification: "Extreme Fear", timestamp: String(NOW / 1000) },
        { value: "25", value_classification: "Extreme Fear", timestamp: String(NOW / 1000 - 86_400) },
      ] });
    }
    if (url.includes("coingecko.com/api/v3/coins/bitcoin?")) {
      return jsonResponse({
        market_cap_rank: 1,
        sentiment_votes_up_percentage: 70,
        sentiment_votes_down_percentage: 30,
        watchlist_portfolio_users: 100000,
        market_data: {
          current_price: { usd: 50000 }, market_cap: { usd: 1e12 }, fully_diluted_valuation: { usd: 1.05e12 },
          total_volume: { usd: 3e10 }, ath: { usd: 126000 }, ath_date: { usd: "2025-10-06T00:00:00Z" },
          ath_change_percentage: { usd: -60 }, atl: { usd: 67 }, atl_change_percentage: { usd: 70000 },
          price_change_percentage_1h_in_currency: { usd: 0.1 }, price_change_percentage_24h_in_currency: { usd: 1.2 },
          price_change_percentage_7d_in_currency: { usd: 7 }, price_change_percentage_14d: -1,
          price_change_percentage_30d: -16, price_change_percentage_60d: -38, price_change_percentage_200d: -20,
          price_change_percentage_1y: -43, circulating_supply: 20_000_000, total_supply: 20_000_000, max_supply: 21_000_000,
        },
      });
    }
    if (url.includes("coingecko.com/api/v3/global")) {
      return jsonResponse({ data: { total_market_cap: { usd: 1.8e12 }, total_volume: { usd: 3e10 }, market_cap_percentage: { btc: 55.5, eth: 10.8 }, market_cap_change_percentage_24h_usd: -1.2 } });
    }
    if (url.includes("coinpaprika.com/v1/tickers")) {
      return jsonResponse({ rank: 1, quotes: { USD: { price: 50000, volume_24h: 3e10, volume_24h_change_24h: -20, market_cap: 1e12, percent_change_15m: 0.1, percent_change_30m: 0.2, percent_change_1h: 0.3, percent_change_6h: 0.4, percent_change_12h: 1.5, percent_change_24h: 1.2, percent_change_7d: 7, percent_change_30d: -16, percent_change_1y: -43, ath_price: 126000, ath_date: "2025-10-06T00:00:00Z", percent_from_price_ath: -60 } } });
    }
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

describe("BtcMarketData", () => {
  it("collects all sections, builds a large context and caches it", async () => {
    const { fetchImpl } = fixtureFetch();
    const market = new BtcMarketData({ fetchImpl, now: () => NOW, ttlMs: 60_000, maxContextChars: 300_000 });
    const payload = await market.get();
    const ids = payload.sections.map((s) => s.id);
    for (const id of ["spot", "tech_1d", "candles_1d", "candles_perp_1h", "derivatives_binance", "derivatives_other", "deribit_options", "orderbook", "onchain", "sentiment"]) {
      expect(ids).toContain(id);
    }
    expect(payload.context).toContain("BTC TRADING DATA SNAPSHOT");
    expect(payload.context).toContain("RSI14");
    expect(payload.context).toContain("Fear & Greed Index");
    expect(payload.context).toContain("Deribit BTC options");
    expect(payload.context).toContain("max-pain");
    expect(payload.context).toContain("OHLCV candles");
    expect(payload.contextChars).toBe(payload.context.length);
    expect(payload.estTokens).toBe(Math.ceil(payload.context.length / 4));
    expect(payload.warnings ?? []).toEqual([]);
    expect(payload.sections.find((s) => s.id === "candles_1d")!.items.length).toBe(60);

    const cached = await market.get();
    expect(cached.cached).toBe(true);
    expect(cached.contextChars).toBe(payload.contextChars);
  });

  it("trims candle series to fit maxContextChars", async () => {
    const { fetchImpl } = fixtureFetch();
    const market = new BtcMarketData({ fetchImpl, now: () => NOW, maxContextChars: 12_000 });
    const payload = await market.get();
    expect(payload.contextChars).toBeLessThanOrEqual(12_000);
    const series = payload.sections.filter((s) => s.kind === "series");
    expect(series.length).toBe(6);
    const rows = series.reduce((a, s) => a + s.items.length, 0);
    expect(rows).toBeLessThan(6 * 60);
  });

  it("keeps other sections and reports warnings when some sources fail", async () => {
    const { fetchImpl } = fixtureFetch({ failUrls: ["coingecko.com", "alternative.me"] });
    const market = new BtcMarketData({ fetchImpl, now: () => NOW });
    const payload = await market.get();
    expect(payload.warnings?.some((w) => w.includes("sentiment"))).toBe(true);
    expect(payload.sections.some((s) => s.id === "sentiment")).toBe(true);
    expect(payload.context).toContain("Coinpaprika BTC momentum");
  });

  it("throws market_unavailable when every source fails and nothing is cached", async () => {
    const { fetchImpl } = fixtureFetch({ allFail: () => true });
    const market = new BtcMarketData({ fetchImpl, now: () => NOW });
    await expect(market.get()).rejects.toBeInstanceOf(MarketError);
    await expect(market.get()).rejects.toMatchObject({ code: "market_unavailable" });
  });

  it("serves stale cached data when a later refresh fails", async () => {
    let failing = false;
    const { fetchImpl } = fixtureFetch({ allFail: () => failing });
    let now = NOW;
    const market = new BtcMarketData({ fetchImpl, now: () => now, ttlMs: 1000 });
    const first = await market.get();
    expect(first.cached).toBe(false);
    failing = true;
    now += 5000;
    const stale = await market.get();
    expect(stale.cached).toBe(true);
    expect(stale.stale).toBe(true);
    expect(stale.contextChars).toBe(first.contextChars);
  });
});
