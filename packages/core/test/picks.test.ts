import { describe, expect, it } from 'vitest';
import { toBoardRow } from '../src/alerts';
import { todaysPicks, buyPicks } from '../src/picks';
import type { SnapshotRow } from '../src/snapshot';

const row = (o: Partial<SnapshotRow>): SnapshotRow => ({
  key: 'NSE_EQ|X', sym: 'X', name: 'X Ltd', ex: 'NSE', close: 100, date: '2026-12-09', prevClose: 99, score: 7, conf: 1, age: 12, kijunPct: 3,
  band: 'STRONG_BULLISH', cloud: 'ABOVE', liq: 'OK', turnoverCr: 50, rvol: 1.2, moveSince: 10, hist: [6, 6, 7, 7, 7],
  exp: { g: 9, d: 8, p: 0.45, n: 40 }, ...o,
} as unknown as SnapshotRow);

describe('todaysPicks: one classification for every page', () => {
  it('puts a confirmed, unextended, liquid 7 with history in BUY', () => {
    const p = todaysPicks([toBoardRow(row({}), undefined, undefined)]);
    expect(p).toHaveLength(1);
    expect(p[0]!.tier).toBe('BUY');
    expect(p[0]!.blocker).toBeNull();
  });
  it('names the one failing rule for an extended stock (ALMOST), and never lists poor liquidity', () => {
    const ext = todaysPicks([toBoardRow(row({ key: 'NSE_EQ|E', sym: 'E', kijunPct: 12 }), undefined, undefined)]);
    expect(ext[0]!.tier).toBe('ALMOST');
    expect(ext[0]!.blocker).toMatch(/extended/);
    expect(todaysPicks([toBoardRow(row({ liq: 'POOR' }), undefined, undefined)])).toHaveLength(0);
  });
  it('a stock appears once, with the same numbers whichever filter asks', () => {
    const u = [toBoardRow(row({}), undefined, undefined), toBoardRow(row({ key: 'NSE_EQ|Y', sym: 'Y', kijunPct: 12 }), undefined, undefined)];
    const all = todaysPicks(u);
    expect(new Set(all.map((p) => p.b.row.key)).size).toBe(all.length);
    expect(buyPicks(u).map((p) => p.b.row.sym)).toEqual(['X']);
  });
});
