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
  it('groups strongest band first, relevance inside group, hides bearish by default', () => {
    const items = buildItems(rows, DEFAULT_FILTERS, []);
    expect(items.map((i) => (i.type === 'header' ? `#${i.band}` : i.row.sym))).toEqual(['#STRONG_BULLISH', 'HIGH', 'LOW', 'POOR', '#BULLISH_WATCHLIST', 'WATCH']);
  });
  it('filters: liquidity, confirmed, search, watchlist, bearish when asked', () => {
    const syms = (f: Partial<typeof DEFAULT_FILTERS>, w: string[] = []) => buildItems(rows, { ...DEFAULT_FILTERS, ...f }, w).filter((i) => i.type === 'row').map((i) => (i as { row: SnapshotRow }).row.sym);
    expect(syms({ liq: ['GOOD', 'OKAY'] })).not.toContain('POOR');
    expect(syms({ search: 'hig' })).toEqual(['HIGH']);
    expect(syms({ watchlistOnly: true }, ['NSE_EQ|BEAR'])).toEqual(['BEAR']);
    expect(syms({ bands: ['STRONG_BEARISH'] })).toEqual(['BEAR']);
    expect(syms({ volSurge: true })).toEqual([]);
    expect(syms({ fresh: true, nearKijun: true })).toEqual(['HIGH', 'LOW', 'POOR', 'WATCH']);
  });
});
