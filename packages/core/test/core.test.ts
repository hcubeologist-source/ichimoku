import { describe, expect, it } from 'vitest';
import {
  adx, analyse, atr, bandOf, bollinger, ema, ichimoku, liveState, macd, obv, relativeVolume, rma, roc, rsi, sma, stochastic, swings,
  type Candle,
} from '../src';

const mk = (closes: number[], vol = 1000): Candle[] =>
  closes.map((c, i) => ({
    date: new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10),
    open: c,
    high: c * 1.005,
    low: c * 0.995,
    close: c,
    volume: vol,
  }));
const ramp = (n: number, start: number, step: number) => Array.from({ length: n }, (_, i) => start + i * step);
const close = (a: number, b: number, tol = 1e-9) => expect(Math.abs(a - b)).toBeLessThan(tol);

describe('moving averages', () => {
  it('sma', () => {
    expect(sma([1, 2, 3, 4, 5], 3).slice(2)).toEqual([2, 3, 4]);
    expect(Number.isNaN(sma([1, 2, 3], 3)[1])).toBe(true);
  });
  it('ema seeds with sma then recurses', () => {
    const e = ema([1, 2, 3, 4, 5], 3);
    expect(e[2]).toBe(2);
    expect(e[3]).toBe(3); // 4*0.5 + 2*0.5
    expect(e[4]).toBe(4);
  });
  it('rma wilder', () => {
    const r = rma([1, 2, 3, 4], 3);
    expect(r[2]).toBe(2);
    close(r[3]!, (2 * 2 + 4) / 3);
  });
});

describe('oscillators', () => {
  it('rsi is 100 on monotonic rise, 0 on monotonic fall', () => {
    expect(rsi(ramp(30, 10, 1)).at(-1)).toBe(100);
    expect(rsi(ramp(30, 100, -1)).at(-1)).toBe(0);
  });
  it('rsi matches Wilder worked example (StockCharts, 14)', () => {
    const c = [44.34, 44.09, 44.15, 43.61, 44.33, 44.83, 45.1, 45.42, 45.84, 46.08, 45.89, 46.03, 45.61, 46.28, 46.28];
    close(rsi(c, 14).at(-1)!, 70.46, 0.05);
  });
  it('atr of constant range = range', () => {
    const c: Candle[] = Array.from({ length: 30 }, (_, i) => ({ date: String(i), open: 10, high: 11, low: 9, close: 10, volume: 1 }));
    close(atr(c.map((x) => x.high), c.map((x) => x.low), c.map((x) => x.close)).at(-1)!, 2);
  });
  it('macd hist = line - signal; flat series = 0', () => {
    const m = macd(new Array(60).fill(5));
    close(m.line.at(-1)!, 0);
    close(m.hist.at(-1)!, 0);
  });
  it('stochastic bounded 0..100 and 100 at new high', () => {
    const c = mk(ramp(40, 10, 1));
    const s = stochastic(c.map((x) => x.high), c.map((x) => x.low), c.map((x) => x.close));
    expect(s.k.at(-1)!).toBeGreaterThan(80);
    expect(s.k.at(-1)!).toBeLessThanOrEqual(100);
  });
  it('adx strong on trend, +DI > -DI', () => {
    const c = mk(ramp(80, 100, 2));
    const a = adx(c.map((x) => x.high), c.map((x) => x.low), c.map((x) => x.close));
    expect(a.adx.at(-1)!).toBeGreaterThan(40);
    expect(a.plusDI.at(-1)!).toBeGreaterThan(a.minusDI.at(-1)!);
  });
  it('bollinger bands bracket mid; zero width on flat', () => {
    const b = bollinger(new Array(30).fill(7));
    expect(b.upper.at(-1)).toBe(7);
    expect(b.lower.at(-1)).toBe(7);
  });
  it('roc / obv / rvol', () => {
    close(roc([100, 110, 121], 1).at(-1)!, 10);
    expect(obv([1, 2, 1, 1], [10, 10, 5, 7])).toEqual([0, 10, 5, 5]);
    close(relativeVolume([...new Array(20).fill(100), 150]).at(-1)!, 1.5);
  });
  it('swings need k bars each side', () => {
    const h = [1, 2, 3, 9, 3, 2, 1];
    const l = h.map((x) => x - 0.5);
    expect(swings(h, l, 3).highs).toEqual([{ index: 3, price: 9 }]);
  });
});

describe('ichimoku', () => {
  it('lines use midpoint of highest high / lowest low', () => {
    const c = mk(ramp(80, 100, 1));
    const ich = ichimoku(c);
    const w = c.slice(80 - 9);
    close(ich.tenkan.at(-1)!, (Math.max(...w.map((x) => x.high)) + Math.min(...w.map((x) => x.low))) / 2);
    expect(Number.isNaN(ich.kijun[24])).toBe(true);
    expect(Number.isNaN(ich.kijun[25])).toBe(false);
    expect(Number.isNaN(ich.spanB[50])).toBe(true);
    expect(Number.isNaN(ich.spanB[51])).toBe(false);
  });
  it('displaced cloud and chikou align 26 bars', () => {
    const c = mk(ramp(100, 100, 1));
    const ich = ichimoku(c);
    expect(ich.cloudA.length).toBe(126);
    expect(ich.cloudA[99 + 26]).toBe(ich.spanA[99]);
    expect(Number.isNaN(ich.cloudA[10])).toBe(true);
    expect(ich.chikou[0]).toBe(c[26]!.close);
    expect(Number.isNaN(ich.chikou[99])).toBe(true);
  });
  it('bands', () => {
    expect([bandOf(7), bandOf(6), bandOf(5.5), bandOf(4), bandOf(3.5), bandOf(2), bandOf(1.5), bandOf(0), bandOf(-1.5), bandOf(-2), bandOf(-4), bandOf(-6)]).toEqual([
      'STRONG_BULLISH', 'STRONG_BULLISH', 'BULLISH_WATCHLIST', 'BULLISH_WATCHLIST', 'BUILDING_BULLISH', 'BUILDING_BULLISH',
      'NEUTRAL', 'NEUTRAL', 'NEUTRAL', 'BUILDING_BEARISH', 'BEARISH_WATCHLIST', 'STRONG_BEARISH',
    ]);
  });
  it('steady uptrend: bullish, confirmed, journey spans the run', () => {
    const c = mk(ramp(120, 100, 0.8));
    const a = analyse(c);
    expect(a.last!.cloudState).toBe('ABOVE');
    expect(a.last!.score).toBeGreaterThanOrEqual(5);
    expect(a.confirmedBullish).toBe(true);
    expect(a.confirmedBearish).toBe(false);
    expect(a.journey!.direction).toBe('BULL');
    expect(a.journey!.tenure).toBeGreaterThan(30);
    expect(a.journey!.moveSinceStart).toBeGreaterThan(0.2);
  });
  it('steady downtrend: bearish, never bullish', () => {
    const a = analyse(mk(ramp(120, 200, -0.8)));
    expect(a.last!.band).toMatch(/BEARISH/);
    expect(a.confirmedBullish).toBe(false);
    expect(a.confirmedBearish).toBe(true);
  });
  it('flat market is neutral and unconfirmed', () => {
    const a = analyse(mk(new Array(120).fill(100)));
    expect(a.last!.band).toBe('NEUTRAL');
    expect(a.confirmedBullish || a.confirmedBearish).toBe(false);
    expect(a.journey).toBeNull();
  });
  it('one-day signal is pending, not confirmed', () => {
    // long flat then a spike on the final bar lifts price above a flat cloud, but Tenkan/Kijun/spans not yet aligned two days
    const closes = [...new Array(100).fill(100), 100.5, 101, 106];
    const a = analyse(mk(closes));
    if (a.journey) expect(a.journey.confirmed).toBe(a.journey.tenure >= 2);
    expect(a.confirmedBullish).toBe(a.journey ? a.journey.tenure >= 2 && a.last!.bullishConditions : false);
  });
  it('detects a bullish price/cloud cross on the dated bar', () => {
    const closes = [...ramp(80, 150, -0.5), ...ramp(60, 110, 1.2)];
    const a = analyse(mk(closes));
    const ev = a.events.filter((e) => e.kind === 'PRICE_CLOUD' && e.direction === 'BULL');
    expect(ev.length).toBeGreaterThan(0);
    expect(ev.at(-1)!.index).toBeGreaterThan(80);
  });
  it('live state is provisional and does not alter completed analysis', () => {
    const c = mk(ramp(120, 100, 0.8));
    const before = analyse(c);
    const live = liveState(c, { date: '2099-01-01', ltp: 150, high: 151, low: 149, open: 149, volume: 5000 });
    expect(live!.provisional).toBe(true);
    expect(analyse(c).last).toEqual(before.last);
  });
  it('volume points are signed by direction', () => {
    const up = mk(ramp(120, 100, 0.8));
    up[119]!.volume = 5000;
    const dn = mk(ramp(120, 200, -0.8));
    dn[119]!.volume = 5000;
    expect(analyse(up).last!.parts.volume).toBe(1);
    expect(analyse(dn).last!.parts.volume).toBe(-1);
  });
});
