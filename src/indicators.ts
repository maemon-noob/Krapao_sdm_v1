/** Technical indicators over close/high/low/volume series. Pure functions. */

export function sma(values: number[], period: number): number | null {
  if (period <= 0 || values.length < period) return null;
  let sum = 0;
  for (let i = values.length - period; i < values.length; i++) sum += values[i]!;
  return sum / period;
}

export function stdev(values: number[]): number {
  if (values.length < 2) return 0;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

/** EMA sequence; length = values.length - period + 1 (seeded with SMA). */
export function emaSeq(values: number[], period: number): number[] {
  if (period <= 0 || values.length < period) return [];
  const k = 2 / (period + 1);
  let seed = 0;
  for (let i = 0; i < period; i++) seed += values[i]!;
  let prev = seed / period;
  const out = [prev];
  for (let i = period; i < values.length; i++) {
    prev = values[i]! * k + prev * (1 - k);
    out.push(prev);
  }
  return out;
}

export function ema(values: number[], period: number): number | null {
  const seq = emaSeq(values, period);
  return seq.length ? seq[seq.length - 1]! : null;
}

/** Wilder RSI. */
export function rsi(values: number[], period = 14): number | null {
  if (period <= 0 || values.length <= period) return null;
  let gain = 0;
  let loss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = values[i]! - values[i - 1]!;
    if (diff >= 0) gain += diff;
    else loss -= diff;
  }
  let avgGain = gain / period;
  let avgLoss = loss / period;
  for (let i = period + 1; i < values.length; i++) {
    const diff = values[i]! - values[i - 1]!;
    avgGain = (avgGain * (period - 1) + Math.max(diff, 0)) / period;
    avgLoss = (avgLoss * (period - 1) + Math.max(-diff, 0)) / period;
  }
  if (avgLoss === 0) return 100;
  const rs = avgGain / avgLoss;
  return 100 - 100 / (1 + rs);
}

export interface MacdResult {
  line: number;
  signal: number;
  histogram: number;
}

export function macd(values: number[], fast = 12, slow = 26, signalPeriod = 9): MacdResult | null {
  const fastSeq = emaSeq(values, fast);
  const slowSeq = emaSeq(values, slow);
  if (!fastSeq.length || !slowSeq.length) return null;
  const offset = fastSeq.length - slowSeq.length;
  const lineSeq: number[] = [];
  for (let i = 0; i < slowSeq.length; i++) lineSeq.push(fastSeq[i + offset]! - slowSeq[i]!);
  const signalSeq = emaSeq(lineSeq, signalPeriod);
  if (!signalSeq.length) return null;
  const line = lineSeq[lineSeq.length - 1]!;
  const signal = signalSeq[signalSeq.length - 1]!;
  return { line, signal, histogram: line - signal };
}

export interface BollingerResult {
  middle: number;
  upper: number;
  lower: number;
  percentB: number | null;
  bandwidth: number | null;
}

export function bollinger(values: number[], period = 20, mult = 2): BollingerResult | null {
  if (values.length < period) return null;
  const slice = values.slice(-period);
  const middle = sma(slice, period);
  if (middle === null) return null;
  const sd = stdev(slice);
  const upper = middle + mult * sd;
  const lower = middle - mult * sd;
  const last = values[values.length - 1]!;
  const width = upper - lower;
  return {
    middle,
    upper,
    lower,
    percentB: width > 0 ? (last - lower) / width : null,
    bandwidth: middle !== 0 ? (width / middle) * 100 : null,
  };
}

/** Wilder ATR. */
export function atr(highs: number[], lows: number[], closes: number[], period = 14): number | null {
  const n = closes.length;
  if (period <= 0 || n < period + 1 || highs.length !== n || lows.length !== n) return null;
  const tr: number[] = [];
  for (let i = 1; i < n; i++) {
    tr.push(
      Math.max(
        highs[i]! - lows[i]!,
        Math.abs(highs[i]! - closes[i - 1]!),
        Math.abs(lows[i]! - closes[i - 1]!),
      ),
    );
  }
  let value = tr.slice(0, period).reduce((a, b) => a + b, 0) / period;
  for (let i = period; i < tr.length; i++) value = (value * (period - 1) + tr[i]!) / period;
  return value;
}

/** Annualized realized volatility (%) from log returns over the last `window` bars. */
export function realizedVolatility(closes: number[], window = 30): number | null {
  if (closes.length < 3) return null;
  const w = Math.min(window, closes.length - 1);
  if (w < 2) return null;
  const returns: number[] = [];
  for (let i = closes.length - w; i < closes.length; i++) {
    const prev = closes[i - 1]!;
    if (prev > 0) returns.push(Math.log(closes[i]! / prev));
  }
  if (returns.length < 2) return null;
  return stdev(returns) * Math.sqrt(365) * 100;
}

/** Percent change from `bars` bars ago to the latest value. */
export function pctChange(values: number[], bars: number): number | null {
  if (bars <= 0 || values.length <= bars) return null;
  const from = values[values.length - 1 - bars]!;
  const to = values[values.length - 1]!;
  if (from === 0) return null;
  return ((to - from) / from) * 100;
}

export function highest(values: number[], lookback?: number): number | null {
  if (!values.length) return null;
  const slice = lookback ? values.slice(-lookback) : values;
  return slice.length ? Math.max(...slice) : null;
}

export function lowest(values: number[], lookback?: number): number | null {
  if (!values.length) return null;
  const slice = lookback ? values.slice(-lookback) : values;
  return slice.length ? Math.min(...slice) : null;
}

/** Percent below the running peak of the series. */
export function drawdownFromPeak(values: number[]): number | null {
  if (!values.length) return null;
  const peak = Math.max(...values);
  const last = values[values.length - 1]!;
  if (peak <= 0) return null;
  return ((last - peak) / peak) * 100;
}
