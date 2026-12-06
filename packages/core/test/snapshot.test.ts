import { describe, expect, it } from 'vitest';
import { avgTurnover, buildSnapshotRow, dropPartial, liquidityOf, relevance, suspiciousGaps, parseUpstoxDate, type Candle, type Instrument } from '../src';

const inst: Instrument = { key: 'NSE_EQ|X', symbol: 'X', name: 'X Ltd', exchange: 'NSE', series: 'EQ', isin: 'INE1', tick: 0.05, lot: 1 };
const up = (n: number, vol = 1e6): Candle[] =>
  Array.from({ length: n }, (_, i) => {
    const c = 100 + i * 0.8;
    return { date: new Date(Date.UTC(2025, 0, 1 + i)).toISOString().slice(0, 10), open: c, high: c * 1.005, low: c * 0.995, close: c, volume: vol };
  });

describe('snapshot', () => {
  it('liquidity bands in rupees crore', () => {
    expect(liquidityOf(25e7)).toBe('GOOD');
    expect(liquidityOf(20e7)).toBe('GOOD');
    expect(liquidityOf(10e7)).toBe('OKAY');
    expect(liquidityOf(4.9e7)).toBe('POOR');
  });
  it('turnover is close x volume averaged over 20 sessions', () => {
    expect(avgTurnover([{ date: 'a', open: 1, high: 1, low: 1, close: 10, volume: 100 }])).toBe(1000);
  });
  it('builds a row for a steady uptrend; refuses short history', () => {
    const r = buildSnapshotRow(inst, up(150))!;
    expect(r).toMatchObject({ sym: 'X', band: 'STRONG_BULLISH', conf: 1, cloud: 'ABOVE' });
    expect(r.rank).toBeGreaterThan(50);
    expect(buildSnapshotRow(inst, up(60))).toBeNull();
  });
  it('relevance: same score, closer-to-Kijun + liquid + confirmed ranks higher; poor liquidity is punished; bearish is zero', () => {
    const base = { score: 6, conf: 1 as const, kijunPct: 1, liq: 'GOOD' as const, rvol: 1.3, age: 4, band: 'STRONG_BULLISH' as const };
    expect(relevance(base).total).toBeGreaterThan(relevance({ ...base, kijunPct: 5.5, conf: 0 }).total);
    expect(relevance({ ...base, liq: 'POOR' }).total).toBeLessThan(relevance(base).total - 30);
    expect(relevance({ ...base, score: -4 }).total).toBe(0);
    expect(relevance(base).parts.every((p) => p.why.length > 0)).toBe(true);
  });
  it("drops today's in-progress bar before 15:45 IST only", () => {
    const c = up(5);
    const today = c.at(-1)!.date;
    expect(dropPartial(c, Date.parse(today + 'T11:00:00+05:30'))).toHaveLength(4);
    expect(dropPartial(c, Date.parse(today + 'T17:00:00+05:30'))).toHaveLength(5);
  });
  it('suspicious gaps and Upstox dates', () => {
    const c = up(5);
    for (const i of [3, 4]) c[i] = { ...c[i]!, close: c[i]!.close * 0.5 };
    expect(suspiciousGaps(c)).toEqual([c[3]!.date]);
    expect(parseUpstoxDate('14 Aug 2025')).toBe('2025-08-14');
    expect(parseUpstoxDate('garbage')).toBeNull();
  });
});
