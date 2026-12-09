import { describe, expect, it } from 'vitest';
import type { SnapshotRow } from '@ichimoku/core';
import type { PushMessage } from '@ichimoku/core/webpush';
import { MAX_PER_RUN, runAlerts, type AlertDeps, type RawQuote, type Subscriber } from '../src/alerts';

const NOW = Date.UTC(2026, 11, 9, 6, 0); // 11:30 IST
const row = (sym: string, o: Partial<SnapshotRow> = {}): SnapshotRow => ({
  key: `NSE_EQ|${sym}`, sym, name: sym, ex: 'NSE', close: 100, date: '2026-12-08', prevClose: 99, score: 6, band: 'STRONG_BULLISH', conf: 1,
  cloud: 'ABOVE', kijunPct: 1, atrPct: 2, rvol: 1.3, turnoverCr: 10, liq: 'GOOD', age: 4, moveSince: 10, pos52: 80, rank: 70, ...o,
});
const sub = (o: Partial<Subscriber> = {}): Subscriber => ({
  id: 'a'.repeat(64), subscription: { endpoint: 'https://push.example/1', keys: { p256dh: 'p', auth: 'a' } },
  fired: {}, verdicts: {}, verdictDate: '2026-12-08', state: { watchlist: ['NSE_EQ|W'], watchMeta: {} }, ...o,
});

function deps(o: Partial<AlertDeps> & { quotes?: RawQuote[]; rows?: SnapshotRow[]; plans?: { key: string; sym: string; verdict: string; gates: [] }[] } = {}) {
  const sent: PushMessage[] = [];
  const reports: Parameters<AlertDeps['report']>[0][] = [];
  let ohlcCalls = 0;
  const d: AlertDeps = {
    subscribers: async () => [sub()],
    snapshot: async () => ({ rows: o.rows ?? [row('W')], plans: o.plans }),
    marketOpen: async () => true,
    ohlc: async (keys) => (ohlcCalls++, (o.quotes ?? []).filter((q) => keys.includes(q.key))),
    send: async (_s, m) => (sent.push(m), { ok: true }),
    report: async (r) => void reports.push(r),
    now: () => NOW,
    log: () => {},
    ...o,
  };
  return { d, sent, reports, ohlcCalls: () => ohlcCalls };
}

describe('push alert job', () => {
  it('pushes a watchlist move with the alert id as the tag and records it as fired', async () => {
    const t = deps({ quotes: [{ key: 'NSE_EQ|W', ltp: 104, prevClose: 100, live: null }] });
    const r = await runAlerts(t.d);
    expect(r.sent).toBe(1);
    expect(t.sent[0]).toMatchObject({ title: 'W +4.0% today', tag: 'day:NSE_EQ|W:2026-12-09:+3', url: '/stock/NSE_EQ%7CW' });
    expect(Object.keys(t.reports[0]!.updates[0]!.fired)).toEqual(['day:NSE_EQ|W:2026-12-09:+3']);
  });

  it('does not repeat an alert already fired', async () => {
    const t = deps({ quotes: [{ key: 'NSE_EQ|W', ltp: 104, prevClose: 100, live: null }], subscribers: async () => [sub({ fired: { 'day:NSE_EQ|W:2026-12-09:+3': NOW - 1000 } })] });
    expect((await runAlerts(t.d)).sent).toBe(0);
    expect(t.reports).toEqual([]);
  });

  it('reads no prices when the market is closed (no replay of the last session on holidays)', async () => {
    const t = deps({ marketOpen: async () => false, quotes: [{ key: 'NSE_EQ|W', ltp: 110, prevClose: 100, live: null }] });
    expect((await runAlerts(t.d)).sent).toBe(0);
    expect(t.ohlcCalls()).toBe(0);
  });

  it('caps notifications per run and folds the rest into one summary', async () => {
    const syms = Array.from({ length: 8 }, (_, i) => `S${i}`);
    const rows = syms.map((s) => row(s));
    const quotes = syms.map((s) => ({ key: `NSE_EQ|${s}`, ltp: 106, prevClose: 100, live: null }));
    const t = deps({ rows, quotes, subscribers: async () => [sub({ state: { watchlist: rows.map((r) => r.key) } })] });
    await runAlerts(t.d);
    expect(t.sent).toHaveLength(MAX_PER_RUN + 1);
    expect(t.sent.at(-1)!.title).toBe('3 more alerts');
  });

  it('removes subscriptions the push service reports as gone', async () => {
    const t = deps({ quotes: [{ key: 'NSE_EQ|W', ltp: 104, prevClose: 100, live: null }], send: async () => ({ ok: false, gone: true, status: 410 }) });
    await runAlerts(t.d);
    expect(t.reports[0]).toEqual({ updates: [], remove: ['a'.repeat(64)] });
  });

  it('reports buy-setup changes once per snapshot date', async () => {
    const plans = [{ key: 'NSE_EQ|W', sym: 'W', verdict: 'BUY_SETUP', gates: [] as [] }];
    const t = deps({ setupsOnly: true, plans, rows: [row('W', { date: '2026-12-09' })], subscribers: async () => [sub({ verdicts: { 'NSE_EQ|W': 'WATCH' }, verdictDate: '2026-12-08' })] });
    await runAlerts(t.d);
    expect(t.sent.map((m) => m.tag)).toEqual(['setup:NSE_EQ|W:2026-12-09:in']);
    expect(t.reports[0]!.updates[0]).toMatchObject({ verdicts: { 'NSE_EQ|W': 'BUY_SETUP' }, verdictDate: '2026-12-09' });
    const again = deps({ setupsOnly: true, plans, rows: [row('W', { date: '2026-12-09' })], subscribers: async () => [sub({ verdicts: { 'NSE_EQ|W': 'BUY_SETUP' }, verdictDate: '2026-12-09' })] });
    await runAlerts(again.d);
    expect(again.sent).toEqual([]);
  });

  it('does nothing without subscribers', async () => {
    const t = deps({ subscribers: async () => [] });
    expect(await runAlerts(t.d)).toEqual({ sent: 0, subscribers: 0, removed: 0 });
  });
});
