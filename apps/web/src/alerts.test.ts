import { describe, expect, it } from 'vitest';
import type { Quote, SnapshotRow } from '@ichimoku/core';
import { dayLevels, priceAlerts, setupAlerts } from './alerts';
import { sessionFraction, toBoardRow } from './board';
import { DEFAULT_ALERTS } from './store';

const NOW = Date.UTC(2026, 11, 9, 6, 0); // 11:30 IST
const row = (sym: string, o: Partial<SnapshotRow> = {}): SnapshotRow => ({
  key: `NSE_EQ|${sym}`, sym, name: `${sym} Ltd`, ex: 'NSE', close: 100, date: '2026-12-08', prevClose: 99, score: 6, band: 'STRONG_BULLISH', conf: 1,
  cloud: 'ABOVE', kijunPct: 1, atrPct: 2, rvol: 1.3, turnoverCr: 10, liq: 'GOOD', age: 4, moveSince: 25, pos52: 80, rank: 70, ...o,
});
const quote = (key: string, ltp: number, prevClose: number, o: Partial<Quote> = {}): Quote => ({
  key, ltp, prevClose, change: ltp - prevClose, changePct: ((ltp - prevClose) / prevClose) * 100, open: null, high: null, low: null, volume: null, ts: NOW, receivedAt: NOW, ...o,
});

describe('board row', () => {
  it('derives the setup start price and the live gain since the signal', () => {
    const b = toBoardRow(row('A', { close: 125, moveSince: 25 }), quote('NSE_EQ|A', 130, 125), undefined);
    expect(b.signalPrice).toBeCloseTo(100);
    expect(b.sinceSignal).toBeCloseTo(30);
    expect(b.dayPct).toBeCloseTo(4);
    expect(b.live).toBe(true);
  });
  it('has no since-signal without an active setup, and falls back to the last session move without a live quote', () => {
    const b = toBoardRow(row('B', { age: 0, close: 110, prevClose: 100 }), undefined, undefined);
    expect(b.sinceSignal).toBeNull();
    expect(b.dayPct).toBeCloseTo(10);
    expect(b.live).toBe(false);
  });
  it('measures gain since starred', () => {
    const b = toBoardRow(row('C'), quote('NSE_EQ|C', 120, 118), { at: 1, price: 100 });
    expect(b.sinceAdded).toBeCloseTo(20);
  });
  it('front-loads the session volume curve and clamps it', () => {
    expect(sessionFraction(Date.UTC(2026, 11, 9, 3, 30))).toBe(0.1); // 09:00 IST, pre-open
    expect(sessionFraction(Date.UTC(2026, 11, 9, 10, 30))).toBe(1); // 16:00 IST
    const mid = sessionFraction(Date.UTC(2026, 11, 9, 6, 52)); // half the session
    expect(mid).toBeGreaterThan(0.5);
    expect(mid).toBeLessThan(0.7);
  });
});

describe('price alerts', () => {
  it('fires the highest day-move level crossed, once per session and direction', () => {
    expect(dayLevels(3)).toEqual([3, 5, 8]);
    const w = [toBoardRow(row('W'), quote('NSE_EQ|W', 105.5, 100), undefined)];
    const a = priceAlerts(w, [], { ...DEFAULT_ALERTS, momentumOn: false }, NOW);
    expect(a.map((x) => x.id)).toEqual(['day:NSE_EQ|W:2026-12-09:+5']);
    expect(a[0]!.tone).toBe('bull');
  });
  it('fires since-starred milestones up and down', () => {
    const up = priceAlerts([toBoardRow(row('U'), quote('NSE_EQ|U', 111, 110.5), { at: 7, price: 100 })], [], { ...DEFAULT_ALERTS, momentumOn: false }, NOW);
    expect(up.map((x) => x.id)).toEqual(['since:NSE_EQ|U:7:10']);
    const down = priceAlerts([toBoardRow(row('D'), quote('NSE_EQ|D', 94, 94.2), { at: 7, price: 100 })], [], { ...DEFAULT_ALERTS, momentumOn: false }, NOW);
    expect(down.map((x) => x.id)).toEqual(['since:NSE_EQ|D:7:-5']);
  });
  it('flags momentum as it starts (cloud breakout on volume), not quiet moves, falls or old quotes', () => {
    const avgVol = 1e6;
    // Closed inside the cloud yesterday; today's live read clears the cloud top (102) with Tenkan over Kijun.
    const base: Partial<SnapshotRow> = { score: 2, band: 'BUILDING_BULLISH', conf: 0, cloud: 'INSIDE', kijunPct: 0.5, age: 0, moveSince: 0,
      lv: { ca: 100, cb: 102, h8: 103, l8: 98, h25: 103, l25: 96, h51: 103, l51: 90, v20: avgVol } };
    const mk = (sym: string, ltp: number, volume: number, ts = NOW) => toBoardRow(row(sym, base), quote(`NSE_EQ|${sym}`, ltp, 100, { volume, high: Math.max(ltp, 100), low: Math.min(ltp, 100), ts }), undefined);
    const loud = mk('M', 104, avgVol * 1.5);
    const quiet = mk('Q', 104, avgVol * 0.2);
    const spent = mk('S', 109, avgVol * 3); // already +9% today: too late
    const old = mk('O', 104, avgVol * 3, NOW - 20 * 3_600_000);
    const a = priceAlerts([], [loud, quiet, spent, old], DEFAULT_ALERTS, NOW);
    expect(a.map((x) => x.id)).toEqual(['mom:NSE_EQ|M:2026-12-09']);
    expect(a[0]!.title).toMatch(/Momentum starting/);
  });
});

describe('setup alerts', () => {
  const plans = [
    { key: 'K1', sym: 'ONE', gates: [] },
    { key: 'K2', sym: 'TWO', gates: [{ id: 'news', status: 'FAIL', reason: 'SEBI order' }] },
  ];
  it('stays quiet on the first snapshot, then reports changes', () => {
    expect(setupAlerts(plans, { K1: 'BUY_SETUP' }, null, [], 'd')).toEqual([]);
    const a = setupAlerts(plans, { K1: 'BUY_SETUP', K2: 'WATCH' }, { K1: 'WATCH', K2: 'BUY_SETUP' }, ['K2'], 'd');
    expect(a.map((x) => x.id)).toEqual(['setup:K1:d:in', 'setup:K2:d:out', 'news:K2:d']);
  });
});
