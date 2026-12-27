/**
 * Public BTC trading-data snapshot for trading_demo2.html.
 *
 * Fans out to key-free public endpoints (spot exchanges, Binance spot/futures
 * klines and positioning, Bybit/OKX/Deribit derivatives, Deribit option chain
 * and DVOL, order books, mempool.space on-chain stats, CoinGecko/Coinpaprika
 * market stats, Fear & Greed) and assembles one large text context for
 * Krapao SDM. Failed sources become warnings; the rest still go through.
 */
import {
  atr,
  bollinger,
  drawdownFromPeak,
  ema,
  highest,
  lowest,
  macd,
  pctChange,
  realizedVolatility,
  rsi,
  sma,
} from "./indicators.js";

export class MarketError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: 503 = 503,
  ) {
    super(message);
    this.name = "MarketError";
  }
}

export interface MarketSection {
  id: string;
  title: string;
  source: string;
  kind: "facts" | "series";
  items: string[];
}

export interface MarketPayload {
  fetchedAt: string;
  source: "public-btc-market-data";
  cached: boolean;
  stale?: boolean;
  warnings?: string[];
  context: string;
  contextChars: number;
  estTokens: number;
  sections: MarketSection[];
  sectionCount: number;
  itemCount: number;
}

export interface MarketOptions {
  ttlMs?: number;
  maxContextChars?: number;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
  now?: () => number;
}

interface Candle {
  t: number;
  o: number;
  h: number;
  l: number;
  c: number;
  v: number;
  qv: number;
  trades: number;
  takerBuyBase: number;
}

type Warn = (message: string) => void;

function rec(value: unknown): Record<string, any> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, any>)
    : {};
}

function num(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function fx(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "n/a";
  const fixed = Math.abs(value).toFixed(digits);
  const [whole, frac] = fixed.split(".");
  const grouped = (whole ?? "0").replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${value < 0 ? "-" : ""}${grouped}${frac ? "." + frac : ""}`;
}

function usd(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "n/a";
  return `${value < 0 ? "-" : ""}$${fx(Math.abs(value), digits)}`;
}

function compactUsd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "n/a";
  const abs = Math.abs(value);
  if (abs >= 1e12) return `${value < 0 ? "-" : ""}$${fx(abs / 1e12, 2)}T`;
  if (abs >= 1e9) return `${value < 0 ? "-" : ""}$${fx(abs / 1e9, 2)}B`;
  if (abs >= 1e6) return `${value < 0 ? "-" : ""}$${fx(abs / 1e6, 2)}M`;
  if (abs >= 1e3) return `${value < 0 ? "-" : ""}$${fx(abs / 1e3, 2)}K`;
  return usd(value, 2);
}

function pct(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "n/a";
  return `${value > 0 ? "+" : ""}${value.toFixed(digits)}%`;
}

function msIso(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "n/a";
  return new Date(ms).toISOString();
}

function secIso(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return "n/a";
  return new Date(sec * 1000).toISOString();
}

function dayOfSec(sec: number | null | undefined): string {
  if (sec === null || sec === undefined || !Number.isFinite(sec)) return "n/a";
  return new Date(sec * 1000).toISOString().slice(0, 10);
}

function candleTime(t: number): string {
  return new Date(t).toISOString().slice(0, 16).replace("T", " ");
}

function parseKlines(rows: unknown, now: number): Candle[] {
  if (!Array.isArray(rows)) return [];
  const out: Candle[] = [];
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const t = Number(row[0]);
    const closeTime = Number(row[6]);
    if (!Number.isFinite(t)) continue;
    if (Number.isFinite(closeTime) && closeTime > now) continue; // drop in-progress candle
    const candle: Candle = {
      t,
      o: Number(row[1]),
      h: Number(row[2]),
      l: Number(row[3]),
      c: Number(row[4]),
      v: Number(row[5]),
      qv: Number(row[7]),
      trades: Number(row[8]) || 0,
      takerBuyBase: Number(row[9]) || 0,
    };
    if ([candle.o, candle.h, candle.l, candle.c].every(Number.isFinite)) out.push(candle);
  }
  return out.sort((a, b) => a.t - b.t);
}

function raw0(value: number): string {
  return value.toFixed(0);
}

function candleRow(c: Candle): string {
  const d = new Date(c.t);
  const p = (n: number) => String(n).padStart(2, "0");
  const ts = `${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}`;
  return `${ts} O=${raw0(c.o)} H=${raw0(c.h)} L=${raw0(c.l)} C=${raw0(c.c)} V=${fx(c.v, 1)}`;
}

const MONTHS: Record<string, number> = {
  JAN: 0, FEB: 1, MAR: 2, APR: 3, MAY: 4, JUN: 5,
  JUL: 6, AUG: 7, SEP: 8, OCT: 9, NOV: 10, DEC: 11,
};

function parseOptionExpiry(label: string): number | null {
  const m = label.match(/^(\d{1,2})([A-Z]{3})(\d{2})$/);
  if (!m) return null;
  const day = Number(m[1]);
  const month = MONTHS[m[2]!];
  const year = 2000 + Number(m[3]);
  if (month === undefined || !Number.isFinite(day)) return null;
  return Date.UTC(year, month, day, 8, 0, 0);
}

interface OptionRow {
  strike: number;
  type: "C" | "P";
  expiry: number;
  expiryLabel: string;
  oi: number;
  volume: number;
  iv: number | null;
}

interface ExpiryGroup {
  expiry: number;
  label: string;
  callOi: number;
  putOi: number;
  volume: number;
  ivWeighted: number;
  ivWeight: number;
  strikes: Map<number, { call: number; put: number }>;
}

function maxPainFor(strikes: Map<number, { call: number; put: number }>): { strike: number; pain: number } | null {
  const keys = [...strikes.keys()].sort((a, b) => a - b);
  if (!keys.length) return null;
  let best: { strike: number; pain: number } | null = null;
  for (const s of keys) {
    let pain = 0;
    for (const [k, v] of strikes) {
      if (s > k) pain += v.call * (s - k);
      if (s < k) pain += v.put * (k - s);
    }
    if (!best || pain < best.pain) best = { strike: s, pain };
  }
  return best;
}

interface TimeframeSpec {
  key: string;
  label: string;
  interval: string;
  market: "spot" | "perp";
  /** Max raw candle rows included in the context (indicators still use all bars). */
  rows: number;
  lookbacks: Array<[string, number]>;
  ranges: number[];
}

const TIMEFRAMES: TimeframeSpec[] = [
  {
    key: "1d", label: "Daily (1d, Binance spot)", interval: "1d", market: "spot", rows: 500,
    lookbacks: [["1d", 1], ["7d", 7], ["30d", 30], ["90d", 90], ["180d", 180], ["365d", 365]],
    ranges: [7, 30, 90, 180, 365],
  },
  {
    key: "4h", label: "4-hour (4h, Binance spot)", interval: "4h", market: "spot", rows: 400,
    lookbacks: [["4h", 1], ["1d", 6], ["7d", 42], ["30d", 180], ["500 bars", 499]],
    ranges: [42, 180, 365, 499],
  },
  {
    key: "1h", label: "Hourly (1h, Binance spot)", interval: "1h", market: "spot", rows: 350,
    lookbacks: [["1h", 1], ["24h", 24], ["7d", 168], ["500 bars", 499]],
    ranges: [24, 168, 365, 499],
  },
  {
    key: "15m", label: "15-minute (15m, Binance spot)", interval: "15m", market: "spot", rows: 200,
    lookbacks: [["15m", 1], ["4h", 16], ["24h", 96], ["500 bars", 499]],
    ranges: [96, 288, 480],
  },
  {
    key: "5m", label: "5-minute (5m, Binance spot)", interval: "5m", market: "spot", rows: 96,
    lookbacks: [["5m", 1], ["1h", 12], ["6h", 72], ["24h", 288], ["500 bars", 499]],
    ranges: [12, 144, 288],
  },
  {
    key: "perp_1h", label: "Perpetual (1h, Binance BTCUSDT futures)", interval: "1h", market: "perp", rows: 250,
    lookbacks: [["1h", 1], ["24h", 24], ["7d", 168], ["500 bars", 499]],
    ranges: [24, 168, 365, 499],
  },
];

export class BtcMarketData {
  private readonly ttlMs: number;
  private readonly maxContextChars: number;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => number;
  private cache: { at: number; payload: MarketPayload } | null = null;
  private inflight: Promise<MarketPayload> | null = null;

  constructor(opts: MarketOptions = {}) {
    this.ttlMs = opts.ttlMs ?? 60_000;
    this.maxContextChars = opts.maxContextChars ?? 120_000;
    this.timeoutMs = opts.timeoutMs ?? 15_000;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.now = opts.now ?? Date.now;
  }

  async get(): Promise<MarketPayload> {
    const now = this.now();
    if (this.cache && now - this.cache.at < this.ttlMs) {
      return { ...this.cache.payload, cached: true };
    }
    if (this.inflight) return this.inflight;
    this.inflight = this.refresh(now).finally(() => {
      this.inflight = null;
    });
    return this.inflight;
  }

  private async requestOnce(url: string): Promise<Response> {
    try {
      return await this.fetchImpl(url, {
        headers: { "user-agent": "Mozilla/5.0 (compatible; krapao-sdm/1.2)", accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      throw new Error(`${new URL(url).host} ${timedOut ? "timed out" : "transport error"}`);
    }
  }

  private async json(url: string): Promise<any> {
    let res = await this.requestOnce(url);
    if ([404, 429, 500, 502, 503, 504].includes(res.status)) {
      await res.body?.cancel().catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 300));
      res = await this.requestOnce(url);
    }
    if (!res.ok) {
      await res.body?.cancel().catch(() => {});
      throw new Error(`${new URL(url).host} HTTP ${res.status}`);
    }
    try {
      return (await res.json()) as unknown;
    } catch {
      throw new Error(`${new URL(url).host} invalid JSON`);
    }
  }

  private async klines(spec: TimeframeSpec, limit = 500): Promise<Candle[]> {
    const base =
      spec.market === "perp"
        ? "https://fapi.binance.com/fapi/v1/klines"
        : "https://api.binance.com/api/v3/klines";
    const data = await this.json(
      `${base}?symbol=BTCUSDT&interval=${spec.interval}&limit=${limit}`,
    );
    return parseKlines(data, this.now());
  }

  private describeTimeframe(spec: TimeframeSpec, candles: Candle[]): string[] {
    const closes = candles.map((c) => c.c);
    const highs = candles.map((c) => c.h);
    const lows = candles.map((c) => c.l);
    const vols = candles.map((c) => c.v);
    const last = candles[candles.length - 1]!;
    const items: string[] = [];

    items.push(
      `${spec.label}: ${candles.length} closed candles loaded (earliest ${candleTime(candles[0]!.t)}Z, latest ${candleTime(last.t)}Z); last close ${usd(last.c)}; bar change ${pct(pctChange(closes, 1))}; ` +
        `1-bar range ${usd(last.l)}–${usd(last.h)}`,
    );

    const maParts: string[] = [];
    for (const period of [20, 50, 100, 200] as const) {
      const value = sma(closes, period);
      if (value !== null) maParts.push(`SMA${period} ${usd(value)} (price ${pct(((last.c - value) / value) * 100)})`);
    }
    for (const period of [12, 26, 50] as const) {
      const value = ema(closes, period);
      if (value !== null) maParts.push(`EMA${period} ${usd(value)} (price ${pct(((last.c - value) / value) * 100)})`);
    }
    if (maParts.length) items.push(`${spec.label} moving averages: ${maParts.join("; ")}`);

    const momentum: string[] = [];
    const r = rsi(closes, 14);
    if (r !== null) momentum.push(`RSI14 ${fx(r, 1)}`);
    const m = macd(closes);
    if (m) momentum.push(`MACD(12,26,9) line ${fx(m.line, 2)} signal ${fx(m.signal, 2)} histogram ${fx(m.histogram, 2)}`);
    const b = bollinger(closes, 20, 2);
    if (b) {
      momentum.push(
        `Bollinger(20,2) upper ${usd(b.upper)} middle ${usd(b.middle)} lower ${usd(b.lower)} %B ${b.percentB === null ? "n/a" : fx(b.percentB, 3)} bandwidth ${b.bandwidth === null ? "n/a" : fx(b.bandwidth, 2) + "%"}`,
      );
    }
    const a = atr(highs, lows, closes, 14);
    if (a !== null) momentum.push(`ATR14 ${usd(a)} (${fx((a / last.c) * 100, 2)}% of price)`);
    const rv = realizedVolatility(closes, Math.min(30, Math.max(2, candles.length - 1)));
    if (rv !== null) momentum.push(`realized volatility 30-bar annualized ${fx(rv, 1)}%`);
    if (momentum.length) items.push(`${spec.label} momentum/volatility: ${momentum.join("; ")}`);

    const returns = spec.lookbacks
      .map(([name, bars]) => `${name} ${pct(pctChange(closes, bars))}`)
      .join("; ");
    items.push(`${spec.label} returns: ${returns}`);

    const ranges = spec.ranges
      .map((bars) => {
        const hi = highest(highs, bars);
        const lo = lowest(lows, bars);
        if (hi === null || lo === null) return null;
        return `${bars} bars high ${usd(hi)} / low ${usd(lo)}`;
      })
      .filter((x): x is string => Boolean(x));
    if (ranges.length) {
      items.push(
        `${spec.label} ranges: ${ranges.join("; ")}; drawdown from loaded-series peak ${pct(drawdownFromPeak(closes))}`,
      );
    }

    const vol20 = sma(vols, 20);
    const vol50 = sma(vols, 50);
    const volParts = [
      `last ${fx(last.v, 2)} BTC (${compactUsd(last.qv)} quote, ${last.trades} trades)`,
      vol20 !== null ? `avg20 ${fx(vol20, 2)} BTC` : null,
      vol50 !== null ? `avg50 ${fx(vol50, 2)} BTC` : null,
      vol20 !== null && vol20 > 0 ? `last/avg20 ${fx(last.v / vol20, 2)}x` : null,
      last.v > 0 ? `last taker-buy share ${fx((last.takerBuyBase / last.v) * 100, 1)}%` : null,
    ].filter((x): x is string => Boolean(x));
    items.push(`${spec.label} volume: ${volParts.join("; ")}`);

    return items;
  }

  private async technicalSections(warn: Warn): Promise<MarketSection[]> {
    const sections: MarketSection[] = [];
    const settled = await Promise.allSettled(TIMEFRAMES.map((spec) => this.klines(spec)));
    for (let i = 0; i < TIMEFRAMES.length; i++) {
      const spec = TIMEFRAMES[i]!;
      const result = settled[i]!;
      if (result.status === "rejected") {
        warn(`klines ${spec.key}: ${result.reason instanceof Error ? result.reason.message : "failed"}`);
        continue;
      }
      const candles = result.value;
      if (candles.length < 20) {
        warn(`klines ${spec.key}: only ${candles.length} closed candles`);
        continue;
      }
      sections.push({
        id: `tech_${spec.key}`,
        title: `Technical indicators — ${spec.label}`,
        source: spec.market === "perp" ? "fapi.binance.com" : "api.binance.com",
        kind: "facts",
        items: this.describeTimeframe(spec, candles),
      });
      sections.push({
        id: `candles_${spec.key}`,
        title: `OHLCV candles — ${spec.label}`,
        source: spec.market === "perp" ? "fapi.binance.com" : "api.binance.com",
        kind: "series",
        items: candles.slice(-spec.rows).map(candleRow),
      });
    }
    return sections;
  }

  private async spotSections(warn: Warn): Promise<MarketSection[]> {
    const urls = {
      binance: "https://api.binance.com/api/v3/ticker/24hr?symbol=BTCUSDT",
      coinbase: "https://api.exchange.coinbase.com/products/BTC-USD/stats",
      kraken: "https://api.kraken.com/0/public/Ticker?pair=XBTUSD",
      bitstamp: "https://www.bitstamp.net/api/v2/ticker/btcusd/",
      gemini: "https://api.gemini.com/v1/pubticker/btcusd",
      okx: "https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT",
      kucoin: "https://api.kucoin.com/api/v1/market/orderbook/level1?symbol=BTC-USDT",
      coinpaprika: "https://api.coinpaprika.com/v1/tickers/btc-bitcoin",
    };
    const keys = Object.keys(urls) as Array<keyof typeof urls>;
    const settled = await Promise.allSettled(keys.map((k) => this.json(urls[k])));
    const data: Partial<Record<keyof typeof urls, any>> = {};
    for (let i = 0; i < keys.length; i++) {
      const r = settled[i]!;
      if (r.status === "fulfilled") data[keys[i]!] = r.value;
      else warn(`spot ${keys[i]}: ${r.reason instanceof Error ? r.reason.message : "failed"}`);
    }

    const items: string[] = [];
    const lasts: Array<{ venue: string; price: number }> = [];

    if (data.binance) {
      const d = rec(data.binance);
      const last = num(d.lastPrice);
      if (last !== null) lasts.push({ venue: "Binance", price: last });
      items.push(
        `Binance BTCUSDT spot: last ${usd(last)}, 24h change ${pct(num(d.priceChangePercent))}, high ${usd(num(d.highPrice))}, low ${usd(num(d.lowPrice))}, open ${usd(num(d.openPrice))}, volume ${fx(num(d.volume), 2)} BTC, quote volume ${compactUsd(num(d.quoteVolume))}, weighted avg ${usd(num(d.weightedAvgPrice))}, trades ${fx(num(d.count), 0)}`,
      );
    }
    if (data.coinbase) {
      const d = rec(data.coinbase);
      const last = num(d.last);
      if (last !== null) lasts.push({ venue: "Coinbase", price: last });
      items.push(
        `Coinbase BTC-USD: last ${usd(last)}, open ${usd(num(d.open))}, high ${usd(num(d.high))}, low ${usd(num(d.low))}, 24h volume ${fx(num(d.volume), 2)} BTC, 30d volume ${fx(num(d.volume_30day), 2)} BTC`,
      );
    }
    if (data.kraken) {
      const result = rec(rec(data.kraken).result);
      const pair = Object.keys(result).find((k) => k !== "last");
      const t = rec(pair ? result[pair] : {});
      const last = num(rec(t.c)[0]);
      if (last !== null) lasts.push({ venue: "Kraken", price: last });
      items.push(
        `Kraken XBTUSD: last ${usd(last)}, bid ${usd(num(rec(t.b)[0]))}, ask ${usd(num(rec(t.a)[0]))}, open ${usd(num(t.o))}, high ${usd(num(rec(t.h)[1]))}, low ${usd(num(rec(t.l)[1]))}, vwap ${usd(num(rec(t.p)[1]))}, volume ${fx(num(rec(t.v)[1]), 2)} BTC, trades ${fx(num(rec(t.t)[1]), 0)}`,
      );
    }
    if (data.bitstamp) {
      const d = rec(data.bitstamp);
      const last = num(d.last);
      if (last !== null) lasts.push({ venue: "Bitstamp", price: last });
      items.push(
        `Bitstamp BTCUSD: last ${usd(last)}, bid ${usd(num(d.bid))}, ask ${usd(num(d.ask))}, open ${usd(num(d.open))}, high ${usd(num(d.high))}, low ${usd(num(d.low))}, vwap ${usd(num(d.vwap))}, volume ${fx(num(d.volume), 2)} BTC`,
      );
    }
    if (data.gemini) {
      const d = rec(data.gemini);
      const last = num(d.last);
      if (last !== null) lasts.push({ venue: "Gemini", price: last });
      const v = rec(d.volume);
      items.push(
        `Gemini BTCUSD: last ${usd(last)}, bid ${usd(num(d.bid))}, ask ${usd(num(d.ask))}, 24h volume ${fx(num(v.BTC), 2)} BTC (${compactUsd(num(v.USD))})`,
      );
    }
    if (data.okx) {
      const d = rec((Array.isArray(rec(data.okx).data) ? rec(data.okx).data[0] : null));
      const last = num(d.last);
      if (last !== null) lasts.push({ venue: "OKX", price: last });
      items.push(
        `OKX BTC-USDT spot: last ${usd(last)}, bid ${usd(num(d.bidPx))}, ask ${usd(num(d.askPx))}, open24h ${usd(num(d.open24h))}, high24h ${usd(num(d.high24h))}, low24h ${usd(num(d.low24h))}, volume ${fx(num(d.vol24h), 2)} BTC, quote volume ${compactUsd(num(d.volCcy24h))}`,
      );
    }
    if (data.kucoin) {
      const d = rec(rec(data.kucoin).data);
      const last = num(d.price);
      if (last !== null) lasts.push({ venue: "KuCoin", price: last });
      items.push(
        `KuCoin BTC-USDT: last ${usd(last)}, best bid ${usd(num(d.bestBid))} (${fx(num(d.bestBidSize), 4)} BTC), best ask ${usd(num(d.bestAsk))} (${fx(num(d.bestAskSize), 4)} BTC)`,
      );
    }
    if (data.coinpaprika) {
      const d = rec(data.coinpaprika);
      const q = rec(rec(d.quotes).USD);
      const price = num(q.price);
      if (price !== null) lasts.push({ venue: "Coinpaprika", price });
      items.push(
        `Coinpaprika BTC (rank ${d.rank ?? "n/a"}): price ${usd(price)}, changes 15m ${pct(num(q.percent_change_15m))}, 30m ${pct(num(q.percent_change_30m))}, 1h ${pct(num(q.percent_change_1h))}, 6h ${pct(num(q.percent_change_6h))}, 12h ${pct(num(q.percent_change_12h))}, 24h ${pct(num(q.percent_change_24h))}, 7d ${pct(num(q.percent_change_7d))}, 30d ${pct(num(q.percent_change_30d))}, 1y ${pct(num(q.percent_change_1y))}; 24h volume ${compactUsd(num(q.volume_24h))} (${pct(num(q.volume_24h_change_24h))}); market cap ${compactUsd(num(q.market_cap))}; ATH ${usd(num(q.ath_price))} (${pct(num(q.percent_from_price_ath))} from ATH, ${q.ath_date ?? "n/a"})`,
      );
    }

    if (lasts.length >= 2) {
      const sorted = [...lasts].sort((a, b) => a.price - b.price);
      const lo = sorted[0]!;
      const hi = sorted[sorted.length - 1]!;
      items.push(
        `Cross-venue last price range: low ${usd(lo.price)} (${lo.venue}) / high ${usd(hi.price)} (${hi.venue}); spread ${usd(hi.price - lo.price)} (${fx(((hi.price - lo.price) / lo.price) * 100, 3)}%); median ${usd(sorted[Math.floor(sorted.length / 2)]!.price)}`,
      );
    }

    return [
      {
        id: "spot",
        title: "Spot market — multi-venue prices, volumes and changes",
        source: "Binance, Coinbase, Kraken, Bitstamp, Gemini, OKX, KuCoin, Coinpaprika",
        kind: "facts",
        items,
      },
    ];
  }

  private async binanceFuturesSections(warn: Warn): Promise<MarketSection[]> {
    const urls = {
      premium: "https://fapi.binance.com/fapi/v1/premiumIndex?symbol=BTCUSDT",
      ticker: "https://fapi.binance.com/fapi/v1/ticker/24hr?symbol=BTCUSDT",
      oi: "https://fapi.binance.com/fapi/v1/openInterest?symbol=BTCUSDT",
      oiHist: "https://fapi.binance.com/futures/data/openInterestHist?symbol=BTCUSDT&period=15m&limit=96",
      funding: "https://fapi.binance.com/fapi/v1/fundingRate?symbol=BTCUSDT&limit=50",
      globalLs: "https://fapi.binance.com/futures/data/globalLongShortAccountRatio?symbol=BTCUSDT&period=1h&limit=24",
      topLs: "https://fapi.binance.com/futures/data/topLongShortAccountRatio?symbol=BTCUSDT&period=1h&limit=24",
      taker: "https://fapi.binance.com/futures/data/takerlongshortRatio?symbol=BTCUSDT&period=1h&limit=24",
    };
    const keys = Object.keys(urls) as Array<keyof typeof urls>;
    const settled = await Promise.allSettled(keys.map((k) => this.json(urls[k])));
    const data: Partial<Record<keyof typeof urls, any>> = {};
    for (let i = 0; i < keys.length; i++) {
      const r = settled[i]!;
      if (r.status === "fulfilled") data[keys[i]!] = r.value;
      else warn(`binance futures ${keys[i]}: ${r.reason instanceof Error ? r.reason.message : "failed"}`);
    }

    const items: string[] = [];
    const now = this.now();

    if (data.premium) {
      const d = rec(data.premium);
      const mark = num(d.markPrice);
      const index = num(d.indexPrice);
      const rate = num(d.lastFundingRate);
      items.push(
        `Binance BTCUSDT perpetual mark ${usd(mark)}, index ${usd(index)}, basis ${usd(mark !== null && index !== null ? mark - index : null)} (${pct(mark !== null && index ? ((mark - index) / index) * 100 : null, 3)}), last funding rate ${rate === null ? "n/a" : fx(rate * 100, 4) + "% per 8h"} (annualized ${rate === null ? "n/a" : pct(rate * 3 * 365 * 100, 1)}), next funding ${msIso(num(d.nextFundingTime))}`,
      );
    }
    if (data.ticker) {
      const d = rec(data.ticker);
      items.push(
        `Binance BTCUSDT perpetual 24h: last ${usd(num(d.lastPrice))}, change ${pct(num(d.priceChangePercent))}, high ${usd(num(d.highPrice))}, low ${usd(num(d.lowPrice))}, volume ${fx(num(d.volume), 2)} BTC, quote volume ${compactUsd(num(d.quoteVolume))}, trades ${fx(num(d.count), 0)}`,
      );
    }
    if (data.oi) {
      const d = rec(data.oi);
      items.push(`Binance BTCUSDT perpetual open interest now: ${fx(num(d.openInterest), 2)} BTC (${msIso(num(d.time))})`);
    }
    if (Array.isArray(data.oiHist)) {
      const rows = data.oiHist
        .map((r: unknown) => rec(r))
        .filter((r) => num(r.timestamp) !== null && num(r.sumOpenInterest) !== null)
        .sort((a, b) => num(a.timestamp)! - num(b.timestamp)!);
      if (rows.length) {
        const latest = rows[rows.length - 1]!;
        const at = (barsAgo: number) => rows[Math.max(0, rows.length - 1 - barsAgo)];
        const oiNow = num(latest.sumOpenInterest)!;
        const chg = (barsAgo: number) => {
          const past = at(barsAgo);
          const v = past ? num(past.sumOpenInterest) : null;
          return v ? pct(((oiNow - v) / v) * 100) : "n/a";
        };
        items.push(
          `Binance open-interest history (15m, ${rows.length} bars): latest ${fx(oiNow, 2)} BTC (${compactUsd(num(latest.sumOpenInterestValue))}); change 1h ${chg(4)}, 4h ${chg(16)}, 6h ${chg(24)}, 24h ${chg(95)}; oldest in window ${msIso(num(rows[0]!.timestamp))}`,
        );
        const series = rows.slice(-32).map(
          (r) => `${msIso(num(r.timestamp))}: OI ${fx(num(r.sumOpenInterest), 2)} BTC (${compactUsd(num(r.sumOpenInterestValue))})`,
        );
        items.push(`Open-interest series (last ${series.length} x 15m): ${series.join(" | ")}`);
      }
    }
    if (Array.isArray(data.funding)) {
      const rows = data.funding
        .map((r: unknown) => rec(r))
        .filter((r) => num(r.fundingTime) !== null && num(r.fundingRate) !== null)
        .sort((a, b) => num(a.fundingTime)! - num(b.fundingTime)!);
      if (rows.length) {
        const rates = rows.map((r) => num(r.fundingRate)!);
        const last = rates[rates.length - 1]!;
        const week = rows.filter((r) => num(r.fundingTime)! >= now - 7 * 86400_000).map((r) => num(r.fundingRate)!);
        const neg = rates.filter((r) => r < 0).length;
        const min = Math.min(...rates);
        const max = Math.max(...rates);
        const avgWeek = week.length ? week.reduce((a, b) => a + b, 0) / week.length : null;
        items.push(
          `Binance funding history (${rows.length} x 8h prints): last ${fx(last * 100, 4)}%, 7d avg ${avgWeek === null ? "n/a" : fx(avgWeek * 100, 4) + "%"}, window min ${fx(min * 100, 4)}% max ${fx(max * 100, 4)}%, negative prints ${neg}/${rates.length}; last 16: ${rows.slice(-16).map((r) => `${msIso(num(r.fundingTime)).slice(5, 16)} ${fx(num(r.fundingRate)! * 100, 4)}%`).join(", ")}`,
        );
      }
    }
    const ratioSection = (label: string, raw: unknown, field: string, extra?: (r: Record<string, any>) => string) => {
      if (!Array.isArray(raw)) return;
      const rows = raw
        .map((r: unknown) => rec(r))
        .filter((r) => num(r.timestamp) !== null && num(r[field]) !== null)
        .sort((a, b) => num(a.timestamp)! - num(b.timestamp)!);
      if (!rows.length) return;
      const latest = rows[rows.length - 1]!;
      const first = rows[0]!;
      const vals = rows.map((r) => num(r[field])!);
      const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
      const parts = [
        `latest ${fx(num(latest[field])!, 4)} (${msIso(num(latest.timestamp))})`,
        `window first ${fx(num(first[field])!, 4)}`,
        `avg ${fx(avg, 4)}`,
        `min ${fx(Math.min(...vals), 4)}`,
        `max ${fx(Math.max(...vals), 4)}`,
      ];
      if (extra) parts.push(extra(latest));
      items.push(`${label} (${rows.length} hourly bars): ${parts.join("; ")}; last 8: ${rows.slice(-8).map((r) => `${msIso(num(r.timestamp)).slice(5, 16)} ${fx(num(r[field])!, 3)}`).join(", ")}`);
    };
    ratioSection(
      "Binance global long/short account ratio",
      data.globalLs,
      "longShortRatio",
      (r) => `long ${pct(num(r.longAccount) === null ? null : num(r.longAccount)! * 100, 1)} / short ${pct(num(r.shortAccount) === null ? null : num(r.shortAccount)! * 100, 1)}`,
    );
    ratioSection("Binance top-trader long/short account ratio", data.topLs, "longShortRatio");
    ratioSection(
      "Binance taker buy/sell volume ratio",
      data.taker,
      "buySellRatio",
      (r) => `buyVol ${fx(num(r.buyVol), 1)} BTC / sellVol ${fx(num(r.sellVol), 1)} BTC`,
    );

    return [
      {
        id: "derivatives_binance",
        title: "Binance USDT-M perpetual futures — funding, OI, basis, positioning",
        source: "fapi.binance.com",
        kind: "facts",
        items,
      },
    ];
  }

  private async otherDerivativesSections(warn: Warn): Promise<MarketSection[]> {
    const urls = {
      bybitTicker: "https://api.bybit.com/v5/market/tickers?category=linear&symbol=BTCUSDT",
      bybitOi: "https://api.bybit.com/v5/market/open-interest?category=linear&symbol=BTCUSDT&intervalTime=1h&limit=24",
      bybitFunding: "https://api.bybit.com/v5/market/funding/history?category=linear&symbol=BTCUSDT&limit=8",
      okxFunding: "https://www.okx.com/api/v5/public/funding-rate?instId=BTC-USDT-SWAP",
      okxOi: "https://www.okx.com/api/v5/public/open-interest?instType=SWAP&instId=BTC-USDT-SWAP",
      okxTicker: "https://www.okx.com/api/v5/market/ticker?instId=BTC-USDT-SWAP",
      deribitIndex: "https://www.deribit.com/api/v2/public/get_index_price?index_name=btc_usd",
    };
    const keys = Object.keys(urls) as Array<keyof typeof urls>;
    const settled = await Promise.allSettled(keys.map((k) => this.json(urls[k])));
    const data: Partial<Record<keyof typeof urls, any>> = {};
    for (let i = 0; i < keys.length; i++) {
      const r = settled[i]!;
      if (r.status === "fulfilled") data[keys[i]!] = r.value;
      else warn(`other derivatives ${keys[i]}: ${r.reason instanceof Error ? r.reason.message : "failed"}`);
    }

    const items: string[] = [];
    if (data.bybitTicker) {
      const d = rec(rec(rec(data.bybitTicker).result).list?.[0]);
      items.push(
        `Bybit BTCUSDT perpetual: last ${usd(num(d.lastPrice))}, mark ${usd(num(d.markPrice))}, index ${usd(num(d.indexPrice))}, 24h change ${pct(num(d.price24hPcnt) === null ? null : num(d.price24hPcnt)! * 100)}, high ${usd(num(d.highPrice24h))}, low ${usd(num(d.lowPrice24h))}, turnover ${compactUsd(num(d.turnover24h))}, volume ${fx(num(d.volume24h), 1)} BTC, open interest ${fx(num(d.openInterest), 2)} BTC (${compactUsd(num(d.openInterestValue))}), funding rate ${num(d.fundingRate) === null ? "n/a" : fx(num(d.fundingRate)! * 100, 4) + "%"} every ${d.fundingIntervalHour ?? "8"}h (annualized ${num(d.fundingRate) === null ? "n/a" : pct(num(d.fundingRate)! * (24 / (num(d.fundingIntervalHour) || 8)) * 365 * 100, 1)}), basis rate ${pct(num(d.basisRate) === null ? null : num(d.basisRate)! * 100, 3)}`,
      );
    }
    if (Array.isArray(data.bybitOi?.result?.list)) {
      const rows = (data.bybitOi.result.list as unknown[])
        .map((r) => rec(r))
        .filter((r) => num(r.timestamp) !== null && num(r.openInterest) !== null)
        .sort((a, b) => num(a.timestamp)! - num(b.timestamp)!);
      if (rows.length) {
        const latest = rows[rows.length - 1]!;
        const oldest = rows[0]!;
        const nowOi = num(latest.openInterest)!;
        const oldOi = num(oldest.openInterest)!;
        items.push(
          `Bybit open-interest history (1h, ${rows.length} bars): latest ${fx(nowOi, 2)} BTC at ${msIso(num(latest.timestamp))}, window change ${pct(oldOi ? ((nowOi - oldOi) / oldOi) * 100 : null)}; last 8: ${rows.slice(-8).map((r) => `${msIso(num(r.timestamp)).slice(5, 16)} ${fx(num(r.openInterest), 1)} BTC`).join(", ")}`,
        );
      }
    }
    if (Array.isArray(data.bybitFunding?.result?.list)) {
      const rows = (data.bybitFunding.result.list as unknown[]).map((r) => rec(r)).filter((r) => num(r.fundingRate) !== null);
      if (rows.length) {
        items.push(
          `Bybit funding history (last ${rows.length}): ${rows.map((r) => `${msIso(num(r.fundingRateTimestamp)).slice(5, 16)} ${fx(num(r.fundingRate)! * 100, 4)}%`).join(", ")}`,
        );
      }
    }
    if (data.okxFunding) {
      const d = rec(rec(data.okxFunding).data?.[0]);
      const rate = num(d.fundingRate);
      items.push(
        `OKX BTC-USDT-SWAP funding rate ${rate === null ? "n/a" : fx(rate * 100, 4) + "%"} (annualized ${rate === null ? "n/a" : pct(rate * 3 * 365 * 100, 1)}), next funding ${msIso(num(d.fundingTime))}, premium ${fx(num(d.premium), 5)}`,
      );
    }
    if (data.okxOi) {
      const d = rec(rec(data.okxOi).data?.[0]);
      items.push(
        `OKX BTC-USDT-SWAP open interest ${fx(num(d.oiCcy), 2)} BTC (${compactUsd(num(d.oiUsd))}) at ${msIso(num(d.ts))}`,
      );
    }
    if (data.okxTicker) {
      const d = rec(rec(data.okxTicker).data?.[0]);
      items.push(
        `OKX BTC-USDT-SWAP ticker: last ${usd(num(d.last))}, 24h high ${usd(num(d.high24h))}, low ${usd(num(d.low24h))}, volume ${fx(num(d.vol24h), 1)} contracts, quote volume ${compactUsd(num(d.volCcy24h))}`,
      );
    }
    if (data.deribitIndex) {
      const d = rec(rec(data.deribitIndex).result);
      items.push(`Deribit BTC index price: ${usd(num(d.index_price))}`);
    }
    return [
      {
        id: "derivatives_other",
        title: "Other derivative venues — Bybit, OKX, Deribit index",
        source: "bybit.com, okx.com, deribit.com",
        kind: "facts",
        items,
      },
    ];
  }

  private async deribitOptionsSections(warn: Warn): Promise<MarketSection[]> {
    const now = this.now();
    const start = now - 14 * 86_400_000;
    const urls = {
      dvol: `https://www.deribit.com/api/v2/public/get_volatility_index_data?currency=BTC&start_timestamp=${start}&end_timestamp=${now}&resolution=3600`,
      options: "https://www.deribit.com/api/v2/public/get_book_summary_by_currency?currency=BTC&kind=option",
      index: "https://www.deribit.com/api/v2/public/get_index_price?index_name=btc_usd",
    };
    const keys = Object.keys(urls) as Array<keyof typeof urls>;
    const settled = await Promise.allSettled(keys.map((k) => this.json(urls[k])));
    const data: Partial<Record<keyof typeof urls, any>> = {};
    for (let i = 0; i < keys.length; i++) {
      const r = settled[i]!;
      if (r.status === "fulfilled") data[keys[i]!] = r.value;
      else warn(`deribit ${keys[i]}: ${r.reason instanceof Error ? r.reason.message : "failed"}`);
    }

    const items: string[] = [];
    let underlying = data.index ? num(rec(data.index).result?.index_price) : null;

    if (data.dvol) {
      const rows = Array.isArray(data.dvol.result?.data) ? (data.dvol.result.data as unknown[]) : [];
      const parsed = rows
        .map((r) => (Array.isArray(r) ? { t: Number(r[0]), c: Number(r[4]) } : null))
        .filter((r): r is { t: number; c: number } => Boolean(r && Number.isFinite(r.t) && Number.isFinite(r.c)));
      if (parsed.length) {
        const latest = parsed[parsed.length - 1]!;
        const atBefore = (ms: number) => {
          for (let i = parsed.length - 1; i >= 0; i--) if (parsed[i]!.t <= ms) return parsed[i]!.c;
          return null;
        };
        const d1 = atBefore(latest.t - 86_400_000);
        const d7 = atBefore(latest.t - 7 * 86_400_000);
        const values = parsed.map((p) => p.c);
        const daily = new Map<string, number>();
        for (const p of parsed) daily.set(new Date(p.t).toISOString().slice(0, 10), p.c);
        items.push(
          `Deribit DVOL (BTC implied volatility index): latest ${fx(latest.c, 2)} at ${msIso(latest.t)}, 24h ${pct(d1 ? ((latest.c - d1) / d1) * 100 : null, 2)}, 7d ${pct(d7 ? ((latest.c - d7) / d7) * 100 : null, 2)}, 14d min ${fx(Math.min(...values), 2)} max ${fx(Math.max(...values), 2)}; daily closes: ${[...daily.entries()].slice(-14).map(([d, v]) => `${d} ${fx(v, 2)}`).join(", ")}`,
        );
      }
    }

    if (Array.isArray(data.options?.result)) {
      const rows: OptionRow[] = [];
      let volume = 0;
      for (const raw of data.options.result as unknown[]) {
        const r = rec(raw);
        const name = typeof r.instrument_name === "string" ? r.instrument_name : "";
        const parts = name.split("-");
        if (parts.length < 4) continue;
        const expiry = parseOptionExpiry(parts[1] ?? "");
        const strike = num(parts[2]);
        const type = parts[3] === "C" || parts[3] === "P" ? parts[3] : null;
        if (expiry === null || strike === null || !type) continue;
        if (underlying === null) underlying = num(r.underlying_price);
        const oi = num(r.open_interest) ?? 0;
        const vol = num(r.volume) ?? 0;
        volume += vol;
        rows.push({
          strike,
          type,
          expiry,
          expiryLabel: parts[1]!,
          oi,
          volume: vol,
          iv: num(r.mark_iv),
        });
      }

      if (rows.length) {
        const callOi = rows.filter((r) => r.type === "C").reduce((a, r) => a + r.oi, 0);
        const putOi = rows.filter((r) => r.type === "P").reduce((a, r) => a + r.oi, 0);
        const totalOi = callOi + putOi;
        const ivw = (list: OptionRow[]) => {
          let sum = 0;
          let weight = 0;
          for (const r of list) if (r.iv !== null && r.oi > 0) { sum += r.iv * r.oi; weight += r.oi; }
          return weight > 0 ? sum / weight : null;
        };
        items.push(
          `Deribit BTC options: ${rows.length} live instruments; total open interest ${fx(totalOi, 1)} contracts (calls ${fx(callOi, 1)} / puts ${fx(putOi, 1)}), put/call OI ratio ${callOi > 0 ? fx(putOi / callOi, 3) : "n/a"}; total volume ${fx(volume, 1)} contracts; OI-weighted mark IV ${fx(ivw(rows), 2)}% (calls ${fx(ivw(rows.filter((r) => r.type === "C")), 2)}% / puts ${fx(ivw(rows.filter((r) => r.type === "P")), 2)}%); underlying ${usd(underlying)}`,
        );

        const groups = new Map<number, ExpiryGroup>();
        for (const r of rows) {
          let g = groups.get(r.expiry);
          if (!g) {
            g = { expiry: r.expiry, label: r.expiryLabel, callOi: 0, putOi: 0, volume: 0, ivWeighted: 0, ivWeight: 0, strikes: new Map() };
            groups.set(r.expiry, g);
          }
          if (r.type === "C") g.callOi += r.oi;
          else g.putOi += r.oi;
          g.volume += r.volume;
          if (r.iv !== null && r.oi > 0) { g.ivWeighted += r.iv * r.oi; g.ivWeight += r.oi; }
          const s = g.strikes.get(r.strike) ?? { call: 0, put: 0 };
          if (r.type === "C") s.call += r.oi;
          else s.put += r.oi;
          g.strikes.set(r.strike, s);
        }
        const sorted = [...groups.values()].sort((a, b) => a.expiry - b.expiry);
        for (const g of sorted.slice(0, 8)) {
          const days = (g.expiry - now) / 86_400_000;
          items.push(
            `Option expiry ${g.label} (${fx(Math.max(0, days), 2)}d): total OI ${fx(g.callOi + g.putOi, 1)} (calls ${fx(g.callOi, 1)} / puts ${fx(g.putOi, 1)}), put/call ${g.callOi > 0 ? fx(g.putOi / g.callOi, 3) : "n/a"}, volume ${fx(g.volume, 1)}, OI-weighted IV ${g.ivWeight > 0 ? fx(g.ivWeighted / g.ivWeight, 2) + "%" : "n/a"}`,
          );
        }
        const painParts: string[] = [];
        for (const g of sorted.slice(0, 4)) {
          const mp = maxPainFor(g.strikes);
          if (mp) painParts.push(`${g.label}: max pain ${usd(mp.strike, 0)} (open interest ${fx(g.callOi + g.putOi, 0)} contracts)`);
        }
        if (painParts.length) {
          items.push(`Option max-pain strikes (nearest 4 expiries, smallest option-holder payout at expiry): ${painParts.join("; ")}`);
        }

        const byStrike = new Map<number, { call: number; put: number }>();
        for (const r of rows) {
          const s = byStrike.get(r.strike) ?? { call: 0, put: 0 };
          if (r.type === "C") s.call += r.oi;
          else s.put += r.oi;
          byStrike.set(r.strike, s);
        }
        const topStrikes = [...byStrike.entries()]
          .sort((a, b) => b[1].call + b[1].put - (a[1].call + a[1].put))
          .slice(0, 10);
        if (topStrikes.length) {
          items.push(
            `Top option strikes by total open interest (all expiries): ${topStrikes.map(([k, v]) => `$${fx(k, 0)} call ${fx(v.call, 0)} / put ${fx(v.put, 0)} (net ${v.call - v.put >= 0 ? "+" : ""}${fx(v.call - v.put, 0)})`).join("; ")}`,
          );
        }

        if (underlying !== null && sorted.length) {
          const nearest = sorted[0]!;
          let bestCall: OptionRow | null = null;
          let bestPut: OptionRow | null = null;
          for (const r of rows) {
            if (r.expiry !== nearest.expiry) continue;
            if (r.type === "C" && (!bestCall || Math.abs(r.strike - underlying) < Math.abs(bestCall.strike - underlying))) bestCall = r;
            if (r.type === "P" && (!bestPut || Math.abs(r.strike - underlying) < Math.abs(bestPut.strike - underlying))) bestPut = r;
          }
          if (bestCall || bestPut) {
            items.push(
              `Nearest-expiry ATM options (${nearest.label}): call strike ${usd(bestCall?.strike ?? null, 0)} IV ${fx(bestCall?.iv ?? null, 2)}%, put strike ${usd(bestPut?.strike ?? null, 0)} IV ${fx(bestPut?.iv ?? null, 2)}%, OI call ${fx(bestCall?.oi ?? 0, 0)} / put ${fx(bestPut?.oi ?? 0, 0)}`,
            );
          }
        }
      }
    }

    return [
      {
        id: "deribit_options",
        title: "Deribit BTC options — DVOL, term structure, OI, max pain",
        source: "deribit.com public API",
        kind: "facts",
        items,
      },
    ];
  }

  private async orderbookSections(warn: Warn): Promise<MarketSection[]> {
    const urls = {
      binanceDepth: "https://api.binance.com/api/v3/depth?symbol=BTCUSDT&limit=100",
      binanceTrades: "https://api.binance.com/api/v3/trades?symbol=BTCUSDT&limit=50",
      krakenDepth: "https://api.kraken.com/0/public/Depth?pair=XBTUSD&count=50",
    };
    const keys = Object.keys(urls) as Array<keyof typeof urls>;
    const settled = await Promise.allSettled(keys.map((k) => this.json(urls[k])));
    const data: Partial<Record<keyof typeof urls, any>> = {};
    for (let i = 0; i < keys.length; i++) {
      const r = settled[i]!;
      if (r.status === "fulfilled") data[keys[i]!] = r.value;
      else warn(`orderbook ${keys[i]}: ${r.reason instanceof Error ? r.reason.message : "failed"}`);
    }
    const items: string[] = [];

    const summarizeBook = (
      label: string,
      bids: Array<[number, number]>,
      asks: Array<[number, number]>,
    ) => {
      if (!bids.length || !asks.length) return;
      const bestBid = bids[0]!;
      const bestAsk = asks[0]!;
      const mid = (bestBid[0] + bestAsk[0]) / 2;
      items.push(
        `${label}: best bid ${usd(bestBid[0])} x ${fx(bestBid[1], 3)} BTC, best ask ${usd(bestAsk[0])} x ${fx(bestAsk[1], 3)} BTC, spread ${usd(bestAsk[0] - bestBid[0])} (${fx(((bestAsk[0] - bestBid[0]) / mid) * 10000, 2)} bps), mid ${usd(mid)}`,
      );
      for (const band of [0.005, 0.01, 0.02]) {
        let bidBase = 0, bidQuote = 0, askBase = 0, askQuote = 0;
        for (const [p, q] of bids) if (p >= mid * (1 - band)) { bidBase += q; bidQuote += p * q; }
        for (const [p, q] of asks) if (p <= mid * (1 + band)) { askBase += q; askQuote += p * q; }
        const imbalance = bidBase + askBase > 0 ? ((bidBase - askBase) / (bidBase + askBase)) * 100 : null;
        items.push(
          `${label} depth within ±${band * 100}%: bids ${fx(bidBase, 2)} BTC (${compactUsd(bidQuote)}), asks ${fx(askBase, 2)} BTC (${compactUsd(askQuote)}), base imbalance ${pct(imbalance, 1)}`,
        );
      }
      items.push(
        `${label} top 8 levels — bids: ${bids.slice(0, 8).map(([p, q]) => `${fx(p, 1)}x${fx(q, 2)}`).join(", ")}; asks: ${asks.slice(0, 8).map(([p, q]) => `${fx(p, 1)}x${fx(q, 2)}`).join(", ")}`,
      );
    };

    if (data.binanceDepth) {
      const d = rec(data.binanceDepth);
      const bids = (Array.isArray(d.bids) ? d.bids : []).map((x: unknown) => [num((x as unknown[])[0]), num((x as unknown[])[1])] as [number, number]).filter((x) => x[0] !== null && x[1] !== null) as Array<[number, number]>;
      const asks = (Array.isArray(d.asks) ? d.asks : []).map((x: unknown) => [num((x as unknown[])[0]), num((x as unknown[])[1])] as [number, number]).filter((x) => x[0] !== null && x[1] !== null) as Array<[number, number]>;
      summarizeBook("Binance spot order book (100 levels)", bids, asks);
    }
    if (data.krakenDepth) {
      const result = rec(rec(data.krakenDepth).result);
      const pair = Object.keys(result).find((k) => k !== "last");
      const d = rec(pair ? result[pair] : {});
      const parse = (v: unknown) =>
        (Array.isArray(v) ? v : [])
          .map((x: unknown) => [num((x as unknown[])[0]), num((x as unknown[])[1])] as [number, number])
          .filter((x) => x[0] !== null && x[1] !== null) as Array<[number, number]>;
      summarizeBook("Kraken XBTUSD order book (50 levels)", parse(d.bids), parse(d.asks));
    }
    if (Array.isArray(data.binanceTrades)) {
      let buy = 0, sell = 0, maxTrade = 0;
      const prints: string[] = [];
      for (const raw of data.binanceTrades as unknown[]) {
        const t = rec(raw);
        const qty = num(t.qty) ?? 0;
        const price = num(t.price);
        const isBuyerMaker = t.isBuyerMaker === true;
        if (isBuyerMaker) sell += qty;
        else buy += qty;
        maxTrade = Math.max(maxTrade, qty);
        if (prints.length < 10 && price !== null) {
          prints.push(`${new Date(num(t.time) ?? 0).toISOString().slice(11, 19)} ${usd(price, 1)}x${fx(qty, 3)} ${isBuyerMaker ? "SELL" : "BUY"}`);
        }
      }
      items.push(
        `Binance recent trades (last ${Array.isArray(data.binanceTrades) ? data.binanceTrades.length : 0}): taker buy ${fx(buy, 2)} BTC vs taker sell ${fx(sell, 2)} BTC (buy/sell ${sell > 0 ? fx(buy / sell, 2) : "n/a"}), largest print ${fx(maxTrade, 3)} BTC; latest prints: ${prints.join(" | ")}`,
      );
    }
    return [
      {
        id: "orderbook",
        title: "Order books and recent trades",
        source: "Binance spot, Kraken",
        kind: "facts",
        items,
      },
    ];
  }

  private async onchainSections(warn: Warn): Promise<MarketSection[]> {
    const urls = {
      height: "https://mempool.space/api/blocks/tip/height",
      fees: "https://mempool.space/api/v1/fees/recommended",
      mempool: "https://mempool.space/api/mempool",
      difficulty: "https://mempool.space/api/v1/difficulty-adjustment",
      hashrate: "https://mempool.space/api/v1/mining/hashrate/3d",
      blocks: "https://mempool.space/api/v1/blocks",
    };
    const keys = Object.keys(urls) as Array<keyof typeof urls>;
    const settled = await Promise.allSettled(keys.map((k) => this.json(urls[k])));
    const data: Partial<Record<keyof typeof urls, any>> = {};
    for (let i = 0; i < keys.length; i++) {
      const r = settled[i]!;
      if (r.status === "fulfilled") data[keys[i]!] = r.value;
      else warn(`onchain ${keys[i]}: ${r.reason instanceof Error ? r.reason.message : "failed"}`);
    }
    const items: string[] = [];
    const nowSec = Math.floor(this.now() / 1000);

    if (data.height !== undefined) items.push(`Bitcoin block height: ${fx(num(data.height), 0)}`);
    if (data.fees) {
      const d = rec(data.fees);
      items.push(
        `Recommended on-chain fees (sat/vB): fastest ${fx(num(d.fastestFee), 0)}, half-hour ${fx(num(d.halfHourFee), 0)}, hour ${fx(num(d.hourFee), 0)}, economy ${fx(num(d.economyFee), 0)}, minimum ${fx(num(d.minimumFee), 0)}`,
      );
    }
    if (data.mempool) {
      const d = rec(data.mempool);
      const hist = Array.isArray(d.fee_histogram) ? (d.fee_histogram as unknown[]).map((x) => rec(x)) : [];
      let feePart = "";
      if (hist.length) {
        const pairs = hist
          .map((x) => ({ rate: num(Array.isArray(x) ? (x as unknown[])[0] : x.rate), vsize: num(Array.isArray(x) ? (x as unknown[])[1] : x.vsize) }))
          .filter((x): x is { rate: number; vsize: number } => x.rate !== null && x.vsize !== null)
          .sort((a, b) => a.rate - b.rate);
        const totalV = pairs.reduce((a, b) => a + b.vsize, 0);
        let acc = 0;
        let median = 0;
        for (const p of pairs) {
          acc += p.vsize;
          if (acc >= totalV / 2) { median = p.rate; break; }
        }
        feePart = `; vsize-weighted median fee ${fx(median, 2)} sat/vB`;
      }
      items.push(
        `Mempool: ${fx(num(d.count), 0)} pending transactions, ${fx((num(d.vsize) ?? 0) / 1e6, 2)} MvB backlog, total fees ${fx((num(d.total_fee) ?? 0) / 1e8, 5)} BTC${feePart}`,
      );
    }
    if (data.hashrate) {
      const d = rec(data.hashrate);
      const hs = Array.isArray(d.hashrates) ? (d.hashrates as unknown[]).map((x) => rec(x)) : [];
      const eh = (v: number | null) => (v === null ? "n/a" : fx((v / 1e18), 2));
      const daily = hs.map((h) => `${dayOfSec(num(h.timestamp))} ${eh(num(h.avgHashrate))} EH/s`);
      items.push(
        `Hashrate: current ${eh(num(d.currentHashrate))} EH/s, difficulty ${fx((num(d.currentDifficulty) ?? 0) / 1e12, 2)} T; daily averages: ${daily.join(", ")}`,
      );
    }
    if (data.difficulty) {
      const d = rec(data.difficulty);
      const progress = num(d.progressPercent);
      const change = num(d.difficultyChange);
      const prev = num(d.previousRetarget);
      const timeAvg = num(d.timeAvg);
      items.push(
        `Difficulty adjustment: epoch progress ${fx(progress, 2)}%, estimated change ${pct(change, 2)}, remaining blocks ${fx(num(d.remainingBlocks), 0)}, estimated retarget ${msIso(num(d.estimatedRetargetDate))}, previous retarget ${pct(prev, 2)}, current epoch average block time ${timeAvg === null ? "n/a" : fx(timeAvg / 1000 / 60, 2) + " min"}`,
      );
    }
    if (Array.isArray(data.blocks)) {
      const blocks = (data.blocks as unknown[]).map((b) => rec(b)).filter((b) => num(b.timestamp) !== null);
      if (blocks.length >= 2) {
        const sorted = [...blocks].sort((a, b) => num(b.timestamp)! - num(a.timestamp)!);
        const intervals: number[] = [];
        for (let i = 1; i < sorted.length; i++) intervals.push((num(sorted[i - 1]!.timestamp)! - num(sorted[i]!.timestamp)!));
        const avgInterval = intervals.reduce((a, b) => a + b, 0) / intervals.length;
        const txCounts = sorted.map((b) => num(b.tx_count) ?? 0);
        const medianFees = sorted.map((b) => num(rec(b.extras).medianFee) ?? 0);
        const avgFees = sorted.map((b) => num(rec(b.extras).avgFeeRate) ?? 0);
        const totalFees = sorted.reduce((a, b) => a + (num(rec(b.extras).totalFees) ?? 0), 0);
        const pools = new Map<string, number>();
        for (const b of sorted) {
          const name = String(rec(rec(rec(b.extras).pool)).name ?? "unknown");
          pools.set(name, (pools.get(name) ?? 0) + 1);
        }
        const topPools = [...pools.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([n, c]) => `${n} ${c}`).join(", ");
        const avg = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);
        items.push(
          `Latest block ${num(sorted[0]!.height) ?? "n/a"} mined ${fx(Math.max(0, nowSec - num(sorted[0]!.timestamp)!), 0)}s ago; last ${sorted.length} blocks: avg interval ${fx(avgInterval / 60, 2)} min, avg tx/block ${fx(avg(txCounts), 0)}, avg median fee ${fx(avg(medianFees), 2)} sat/vB, avg fee rate ${fx(avg(avgFees), 2)} sat/vB, total fees ${fx(totalFees / 1e8, 4)} BTC; miner share: ${topPools}`,
        );
      }
    }
    return [
      {
        id: "onchain",
        title: "Bitcoin on-chain — fees, mempool, hashrate, difficulty, recent blocks",
        source: "mempool.space public API",
        kind: "facts",
        items,
      },
    ];
  }

  private async sentimentSections(warn: Warn): Promise<MarketSection[]> {
    const urls = {
      fng: "https://api.alternative.me/fng/?limit=30&format=json",
      cgCoin: "https://api.coingecko.com/api/v3/coins/bitcoin?localization=false&tickers=false&market_data=true&community_data=true&developer_data=false",
      cgGlobal: "https://api.coingecko.com/api/v3/global",
      coinpaprika: "https://api.coinpaprika.com/v1/tickers/btc-bitcoin",
    };
    const keys = Object.keys(urls) as Array<keyof typeof urls>;
    const settled = await Promise.allSettled(keys.map((k) => this.json(urls[k])));
    const data: Partial<Record<keyof typeof urls, any>> = {};
    for (let i = 0; i < keys.length; i++) {
      const r = settled[i]!;
      if (r.status === "fulfilled") data[keys[i]!] = r.value;
      else warn(`sentiment ${keys[i]}: ${r.reason instanceof Error ? r.reason.message : "failed"}`);
    }
    const items: string[] = [];

    if (Array.isArray(data.fng?.data)) {
      const rows = (data.fng.data as unknown[]).map((r) => rec(r));
      const values = rows.map((r) => num(r.value)).filter((v): v is number => v !== null);
      if (rows.length && values.length) {
        const latest = rows[0]!;
        const today = latest;
        items.push(
          `Fear & Greed Index: now ${latest.value ?? "n/a"} (${latest.value_classification ?? "n/a"}); 30-day avg ${fx(values.reduce((a, b) => a + b, 0) / values.length, 1)}, min ${Math.min(...values)}, max ${Math.max(...values)}; daily values (newest first): ${rows.map((r) => `${dayOfSec(num(r.timestamp))} ${r.value} ${String(r.value_classification ?? "").replaceAll(" ", "-")}`).join(", ")}`,
        );
        void today;
      }
    }
    if (data.cgCoin) {
      const g = rec(data.cgCoin);
      const md = rec(g.market_data);
      const cur = (k: string) => num(rec(md[k]).usd);
      const change = (k: string) => num(md[k]);
      const clamp = (v: number | null) => (v != null && v > 200) ? v / 100 : v; // CG *_in_currency values are already %
      void clamp;
      items.push(
        `CoinGecko BTC: price ${usd(cur("current_price"))}, rank ${g.market_cap_rank ?? md.market_cap_rank ?? "n/a"}, market cap ${compactUsd(cur("market_cap"))}, FDV ${compactUsd(cur("fully_diluted_valuation"))}, 24h volume ${compactUsd(cur("total_volume"))} (volume/mcap ${cur("market_cap") && cur("total_volume") ? fx((cur("total_volume")! / cur("market_cap")!) * 100, 2) + "%" : "n/a"}), ATH ${usd(cur("ath"))} on ${md.ath_date?.usd ?? "n/a"} (now ${pct(change("ath_change_percentage"))} from ATH), ATL ${usd(cur("atl"))} (${pct(change("atl_change_percentage"))} from ATL)`,
      );
      items.push(
        `CoinGecko BTC changes: 1h ${pct(num(md.price_change_percentage_1h_in_currency?.usd))}, 24h ${pct(num(md.price_change_percentage_24h_in_currency?.usd))}, 7d ${pct(num(md.price_change_percentage_7d_in_currency?.usd))}, 14d ${pct(change("price_change_percentage_14d"))}, 30d ${pct(change("price_change_percentage_30d"))}, 60d ${pct(change("price_change_percentage_60d"))}, 200d ${pct(change("price_change_percentage_200d"))}, 1y ${pct(change("price_change_percentage_1y"))}; supply circulating ${fx(cur("circulating_supply") !== null ? cur("circulating_supply") : num(md.circulating_supply), 0)} / total ${fx(num(md.total_supply), 0)} / max ${fx(num(md.max_supply), 0)} BTC; community votes up ${fx(num(g.sentiment_votes_up_percentage), 1)}% / down ${fx(num(g.sentiment_votes_down_percentage), 1)}%; watchlist users ${fx(num(g.watchlist_portfolio_users), 0)}`,
      );
    }
    if (data.cgGlobal) {
      const d = rec(rec(data.cgGlobal).data);
      const dom = rec(d.market_cap_percentage);
      items.push(
        `Crypto market global (CoinGecko): total market cap ${compactUsd(num(d.total_market_cap?.usd))} (24h ${pct(num(d.market_cap_change_percentage_24h_usd))}), 24h volume ${compactUsd(num(d.total_volume?.usd))}, BTC dominance ${fx(num(dom.btc), 2)}%, ETH dominance ${fx(num(dom.eth), 2)}%`,
      );
    }
    if (data.coinpaprika) {
      const q = rec(rec(data.coinpaprika).quotes?.USD);
      items.push(
        `Coinpaprika BTC momentum: 15m ${pct(num(q.percent_change_15m))}, 1h ${pct(num(q.percent_change_1h))}, 6h ${pct(num(q.percent_change_6h))}, 12h ${pct(num(q.percent_change_12h))}, 24h ${pct(num(q.percent_change_24h))}, 7d ${pct(num(q.percent_change_7d))}, 30d ${pct(num(q.percent_change_30d))}, 1y ${pct(num(q.percent_change_1y))}; 24h volume ${compactUsd(num(q.volume_24h))} (${pct(num(q.volume_24h_change_24h))}); market cap ${compactUsd(num(q.market_cap))}`,
      );
    }
    return [
      {
        id: "sentiment",
        title: "Sentiment, global market stats and momentum",
        source: "alternative.me, CoinGecko, Coinpaprika",
        kind: "facts",
        items,
      },
    ];
  }

  private renderContext(sections: MarketSection[], fetchedAt: string): string {
    const lines: string[] = [`BTC TRADING DATA SNAPSHOT — fetched ${fetchedAt}`];
    lines.push("All data below is public market/on-chain data. Percentages are as reported or computed from the series.");
    for (const section of sections) {
      lines.push(`\n## ${section.title}`);
      lines.push(`source: ${section.source}`);
      for (const item of section.items) lines.push(`- ${item}`);
    }
    return lines.join("\n");
  }

  private buildPayload(sections: MarketSection[], warnings: string[], fetchedAt: string): MarketPayload {
    let context = this.renderContext(sections, fetchedAt);
    let guard = 0;
    while (context.length > this.maxContextChars && guard++ < 300) {
      const series = sections.filter((s) => s.kind === "series" && s.items.length > 12);
      if (!series.length) break;
      series.sort((a, b) => b.items.length - a.items.length);
      const largest = series[0]!;
      const drop = Math.max(1, Math.floor(largest.items.length * 0.05));
      largest.items.splice(0, drop);
      context = this.renderContext(sections, fetchedAt);
    }
    if (context.length > this.maxContextChars) {
      context = context.slice(0, Math.max(0, this.maxContextChars - 40)) + "\n...[truncated to fit]";
    }
    const itemCount = sections.reduce((sum, s) => sum + s.items.length, 0);
    return {
      fetchedAt,
      source: "public-btc-market-data",
      cached: false,
      ...(warnings.length ? { warnings } : {}),
      context,
      contextChars: context.length,
      estTokens: Math.ceil(context.length / 4),
      sections,
      sectionCount: sections.length,
      itemCount,
    };
  }

  private async refresh(now: number): Promise<MarketPayload> {
    const warnings: string[] = [];
    const warn: Warn = (message) => {
      if (warnings.length < 40) warnings.push(message);
    };
    try {
      const collectors: Array<(warn: Warn) => Promise<MarketSection[]>> = [
        (w) => this.spotSections(w),
        (w) => this.technicalSections(w),
        (w) => this.binanceFuturesSections(w),
        (w) => this.otherDerivativesSections(w),
        (w) => this.deribitOptionsSections(w),
        (w) => this.orderbookSections(w),
        (w) => this.onchainSections(w),
        (w) => this.sentimentSections(w),
      ];
      const settled = await Promise.allSettled(collectors.map((fn) => fn(warn)));
      const sections: MarketSection[] = [];
      settled.forEach((r, i) => {
        if (r.status === "fulfilled") sections.push(...r.value);
        else warn(`collector ${i}: ${r.reason instanceof Error ? r.reason.message : "failed"}`);
      });
      const useful = sections.filter((s) => s.items.length > 0);
      if (!useful.length) {
        throw new MarketError("market_unavailable", warnings.join("; ") || "no market data sources responded");
      }
      const fetchedAt = new Date(now).toISOString();
      const payload = this.buildPayload(useful, warnings, fetchedAt);
      this.cache = { at: now, payload };
      return payload;
    } catch (error) {
      if (this.cache) {
        return {
          ...this.cache.payload,
          cached: true,
          stale: true,
          warnings: [
            ...(this.cache.payload.warnings ?? []),
            error instanceof Error ? error.message : "market refresh failed",
          ],
        };
      }
      if (error instanceof MarketError) throw error;
      throw new MarketError("market_unavailable", error instanceof Error ? error.message : "market data failed");
    }
  }
}
