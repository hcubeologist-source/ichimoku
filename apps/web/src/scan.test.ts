import { describe, expect, it } from 'vitest';
import type { SnapshotRow } from '@ichimoku/core';
import { buildItems } from './scan';
import { DEFAULT_FILTERS } from './store';

const row = (sym: string, o: Partial<SnapshotRow> = {}): SnapshotRow => ({
  key: `NSE_EQ|${sym}`, sym, name: `${sym} Ltd`, ex: 'NSE', close: 100, date: '2026-12-04', prevClose: 99, score: 6, band: 'STRONG_BULLISH', conf: 1,
  cloud: 'ABOVE', kijunPct: 1, atrPct: 2, rvol: 1.3, turnoverCr: 30, liq: 'GOOD', age: 4, moveSince: 3, pos52: 80, rank: 70, ...o,
});

describe('scanner items', () => {
  const rows = [
    row('LOW', { rank: 40 }), row('HIGH', { rank: 90 }),
    row('WATCH', { band: 'BULLISH_WATCHLIST', score: 4, rank: 50 }),
    row('BEAR', { band: 'STRONG_BEARISH', score: -6, conf: -1, rank: 0 }),
    row('POOR', { liq: 'POOR', rank: 5 }),
  ];
  it('groups strongest band first, hides bearish by default; best setups only keeps confirmed liquid 6+', () => {
    const order = (f: Partial<typeof DEFAULT_FILTERS>) => buildItems(rows, { ...DEFAULT_FILTERS, ...f }, []).map((i) => (i.type === 'header' ? `#${i.band}` : i.row.sym));
    expect(order({ best: false, sort: 'score' })).toEqual(['#STRONG_BULLISH', 'HIGH', 'LOW', 'POOR', '#BULLISH_WATCHLIST', 'WATCH']);
    expect(order({})).toEqual(['#STRONG_BULLISH', 'HIGH', 'LOW']);
  });
  it('filters: search finds anything bullish, watchlist, bearish when asked', () => {
    const syms = (f: Partial<typeof DEFAULT_FILTERS>, w: string[] = []) => buildItems(rows, { ...DEFAULT_FILTERS, ...f }, w).filter((i) => i.type === 'row').map((i) => (i as { row: SnapshotRow }).row.sym);
    expect(syms({ search: 'wat' })).toEqual(['WATCH']);
    expect(syms({ watchlistOnly: true }, ['NSE_EQ|BEAR'])).toEqual(['BEAR']);
    expect(syms({ bands: ['STRONG_BEARISH'], best: false })).toEqual(['BEAR']);
    expect(syms({ best: false, fresh: true, nearKijun: true, sort: 'score' })).toEqual(['HIGH', 'LOW', 'POOR', 'WATCH']);
  });
  it('best-setups order: whole score points first, then reward:risk', () => {
    const r = [row('A', { score: 6.5, kijunPct: 5, exp: { g: 6, d: 4, p: 0.4, n: 10 } }), row('B', { score: 6, kijunPct: 1, exp: { g: 6, d: 4, p: 0.4, n: 10 } }), row('C', { score: 7, kijunPct: 1, exp: { g: 3, d: 4, p: 0.3, n: 10 } })];
    expect(buildItems(r, DEFAULT_FILTERS, []).filter((i) => i.type === 'row').map((i) => (i as { row: SnapshotRow }).row.sym)).toEqual(['C', 'B', 'A']);
  });
});
