import { describe, expect, it } from 'vitest';
import type { Quote, SnapshotRow } from '@ichimoku/core';
import { baseFilter, buildScan, sortScan, stageMatch } from './scan';
import { DEFAULT_FILTERS } from './store';

const row = (sym: string, o: Partial<SnapshotRow> = {}): SnapshotRow => ({
  key: `NSE_EQ|${sym}`, sym, name: `${sym} Ltd`, ex: 'NSE', close: 100, date: '2026-12-04', prevClose: 99, score: 6, band: 'STRONG_BULLISH', conf: 1,
  cloud: 'ABOVE', kijunPct: 1, atrPct: 2, rvol: 1.3, turnoverCr: 30, liq: 'GOOD', age: 8, moveSince: 3, pos52: 80, rank: 70, ...o,
});
const NONE = new Map<string, Quote>();
const syms = (xs: { r: SnapshotRow }[]) => xs.map((x) => x.r.sym);

describe('scanner v2', () => {
  it('score sort is a flat, strict order on the score shown (no band groups), high to low then low to high', () => {
    const rows = [row('S4', { score: 4, band: 'BULLISH_WATCHLIST' }), row('S7', { score: 7 }), row('S2', { score: 2, band: 'BUILDING_BULLISH', conf: 0 }), row('S6', { score: 6 }), row('S65', { score: 6.5 })];
    const all = buildScan(rows, NONE);
    expect(syms(sortScan(all, 'score', 'desc', 'bull'))).toEqual(['S7', 'S65', 'S6', 'S4', 'S2']);
    expect(syms(sortScan(all, 'score', 'asc', 'bull'))).toEqual(['S2', 'S4', 'S6', 'S65', 'S7']);
  });

  it('sorts on the live score when a live quote exists (the number the row shows)', () => {
    // Close score 2, but today's quote breaks above every level: the live score is higher than the 6s.
    const lv = { ca: 90, cb: 95, h8: 101, l8: 96, h25: 101, l25: 92, h51: 101, l51: 85, v20: 1000 };
    const riser = row('RISE', { score: 2, band: 'BUILDING_BULLISH', conf: 0, cloud: 'INSIDE', lv, date: '2026-12-04' });
    const flat = row('FLAT', { score: 5, band: 'BULLISH_WATCHLIST' });
    const ts = Date.parse('2026-12-07T12:00:00+05:30');
    const q: Quote = { key: riser.key, ltp: 106, prevClose: 100, change: 6, changePct: 6, open: 100, high: 106, low: 99, volume: 3000, ts, receivedAt: ts };
    const all = buildScan([flat, riser], new Map([[riser.key, q]]));
    const live = all.find((x) => x.r.sym === 'RISE')!;
    expect(live.live).toBe(true);
    expect(live.score).toBeGreaterThan(5);
    expect(syms(sortScan(all, 'score', 'desc', 'bull'))[0]).toBe('RISE');
  });

  it('rows without a value sort last in both directions', () => {
    const all = buildScan([row('A', { exp: { g: 6, d: 4, p: 0.4, n: 10 } }), row('NOEXP'), row('B', { exp: { g: 3, d: 4, p: 0.3, n: 10 } })], NONE);
    expect(syms(sortScan(all, 'upside', 'desc', 'bull'))).toEqual(['A', 'B', 'NOEXP']);
    expect(syms(sortScan(all, 'upside', 'asc', 'bull'))).toEqual(['B', 'A', 'NOEXP']);
  });

  it('large caps rank above thin stocks with the same setup', () => {
    const big = row('RELIANCE', { turnoverCr: 2000 });
    const small = row('SMALL', { turnoverCr: 8, liq: 'OKAY' });
    const all = buildScan([small, big], NONE);
    expect(syms(sortScan(all, 'rank', 'desc', 'bull'))).toEqual(['RELIANCE', 'SMALL']);
    expect(all.find((x) => x.r.sym === 'RELIANCE')!.size).toBe('LARGE');
  });

  it('stages: starting (first close / rising score), fresh, pullback, extended', () => {
    const all = buildScan([
      row('FIRST', { conf: 0, age: 1, score: 5 }),
      row('RISING', { conf: 0, age: 0, score: 4, hist: [0, 1, 2, 3, 3] }),
      row('FRESH', { age: 3 }),
      row('PULL', { age: 20, kijunPct: 1.5 }),
      row('LATE', { age: 20, kijunPct: 9 }),
    ], NONE);
    const st = Object.fromEntries(all.map((x) => [x.r.sym, x.stage]));
    expect(st).toEqual({ FIRST: 'STARTING', RISING: 'STARTING', FRESH: 'FRESH', PULL: 'PULLBACK', LATE: 'EXTENDED' });
    expect(syms(sortScan(all, 'stage', 'desc', 'bull')).slice(0, 2).sort()).toEqual(['FIRST', 'RISING']);
  });

  it('filters: trend, liquidity, search covers everything, watchlist', () => {
    const all = buildScan([row('UP'), row('DOWN', { score: -6, band: 'STRONG_BEARISH', conf: -1 }), row('THIN', { liq: 'POOR' }), row('GOLDBEES', { name: 'GOLD ETF' })], NONE);
    const f = (o: Partial<typeof DEFAULT_FILTERS>, w: string[] = []) => syms(all.filter((x) => baseFilter(x, { ...DEFAULT_FILTERS, ...o }, new Set(w)) && stageMatch(x, o.stage ?? 'all')));
    expect(f({})).toEqual(['UP']);
    expect(f({ trend: 'bear' })).toEqual(['DOWN']);
    expect(f({ liquidOnly: false })).toEqual(['UP', 'THIN', 'GOLDBEES']);
    expect(f({ search: 'thin' })).toEqual(['THIN']);
    expect(f({ watchlistOnly: true }, ['NSE_EQ|DOWN'])).toEqual(['DOWN']);
  });
});
