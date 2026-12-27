import { describe, expect, it } from "vitest";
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
} from "../src/indicators.js";

describe("indicator primitives", () => {
  it("computes SMA and EMA on a known series", () => {
    expect(sma([1, 2, 3, 4, 5], 5)).toBe(3);
    expect(sma([1, 2], 5)).toBeNull();
    expect(ema([1, 2, 3, 4, 5], 3)).toBeCloseTo(4, 5);
  });

  it("computes Wilder RSI", () => {
    const up = Array.from({ length: 20 }, (_, i) => 100 + i);
    expect(rsi(up, 14)).toBe(100);
    const down = Array.from({ length: 20 }, (_, i) => 100 - i);
    expect(rsi(down, 14)).toBe(0);
    const mixed = [44, 44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28];
    const value = rsi(mixed, 14);
    expect(value).not.toBeNull();
    expect(value!).toBeGreaterThan(50);
    expect(value!).toBeLessThan(80);
  });

  it("computes MACD when enough bars exist", () => {
    const series = Array.from({ length: 120 }, (_, i) => 100 + i * 0.5);
    const result = macd(series);
    expect(result).not.toBeNull();
    expect(result!.line).toBeCloseTo(result!.signal, 1);
    expect(result!.histogram).toBeCloseTo(result!.line - result!.signal, 8);
    expect(macd([1, 2, 3])).toBeNull();
  });

  it("computes Bollinger bands and percent B", () => {
    const result = bollinger([1, 2, 3, 4, 5], 5, 2);
    expect(result).not.toBeNull();
    expect(result!.middle).toBe(3);
    expect(result!.upper).toBeGreaterThan(3);
    expect(result!.lower).toBeLessThan(3);
    expect(result!.percentB).toBeCloseTo(0.5 + 1 / (2 * Math.SQRT2), 5);
  });

  it("computes ATR and realized volatility", () => {
    const highs = [11, 12, 13, 14, 15];
    const lows = [9, 10, 11, 12, 13];
    const closes = [10, 11, 12, 13, 14];
    expect(atr(highs, lows, closes, 3)).toBeCloseTo(2, 5);
    expect(atr(highs, lows, closes, 10)).toBeNull();
    const flat = Array.from({ length: 10 }, () => 100);
    expect(realizedVolatility(flat, 5)).toBe(0);
    const moving = Array.from({ length: 10 }, (_, i) => 100 * 1.01 ** i);
    expect(realizedVolatility(moving, 5)).toBeCloseTo(0, 1);
  });

  it("computes changes, extremes and drawdown", () => {
    expect(pctChange([100, 110, 121], 2)).toBeCloseTo(21, 5);
    expect(pctChange([100], 1)).toBeNull();
    expect(highest([1, 5, 3, 4, 2], 4)).toBe(5);
    expect(highest([1, 5, 3, 4, 2], 3)).toBe(4);
    expect(lowest([1, 5, 3, 4, 2], 3)).toBe(2);
    expect(drawdownFromPeak([100, 120, 150, 90])).toBeCloseTo(-40, 5);
  });
});
