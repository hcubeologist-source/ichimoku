import { describe, expect, it } from 'vitest';
import type { Candle, RawInstrument } from '@ichimoku/core';
import { runPipeline, type Payload, type StoredSeries } from '../src/pipeline';

const NOW = Date.parse('2026-12-07T18:00:00+05:30'); // after close, Monday
const day = (i: number) => new Date(Date.parse('2026-12-04') + (i - 649) * 86_400_000).toISOString().slice(0, 10);
const series = (n: number, start: number, step: number, volume = 1_000_000, gapAt?: number): Candle[] =>
  Array.from({ length: n }, (_, i) => {
    const c = (start + i * step) * (gapAt !== undefined && i >= gapAt ? 0.5 : 1);
    return { date: day(i), open: c, high: c * 1.01, low: c * 0.99, close: c, volume };
  });

const raw = (sym: string, isin: string): RawInstrument => ({ segment: 'NSE_EQ', instrument_type: 'EQ', instrument_key: `NSE_EQ|${isin}`, isin, trading_symbol: sym, tick_size: 5, name: sym });

function harness(over: Partial<Record<string, Candle[]>> = {}) {
  const calls: string[] = [];
  const payloads: Payload[] = [];
  const store = new Map<string, StoredSeries>();
  const data: Record<string, Candle[]> = {
    'NSE_EQ|INE1': series(650, 100, 1),
    'NSE_EQ|INE2': series(650, 300, -0.2, 10),
    ...over,
  };
  const client = {
    ohlc: async (keys: string[]) => (calls.push(`ohlc:${keys.length}`), keys.filter((k) => k !== 'NSE_EQ|DEAD').map((key) => ({ key, ltp: data[key]?.at(-1)?.close ?? 1, prevClose: 1, live: { open: 1, high: 1, low: 1, close: 1, volume: key === 'NSE_EQ|INE1' ? 9e6 : 5, ts: NOW } }))),
    dailyCandles: async (key: string) => (calls.push(`candles:${key}`), data[key] ?? []),
    corporateActions: async () => (calls.push('corp'), [{ name: 'Bonus', expiry_date: day(400).replace(/(\d+)-(\d+)-(\d+)/, (_, y, m, d) => `${Number(d)} ${['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][Number(m) - 1]} ${y}`), ratio: '1:1', amount: null }]),
  };
  const deps = (opts = {}) => ({
    client, store: { get: (k: string) => store.get(k), set: (k: string, v: StoredSeries) => void store.set(k, v) },
    loadMaster: async () => [raw('LIQ', 'INE1'), raw('ILLIQ', 'INE2'), raw('DEAD', 'DEAD')],
    publish: async (p: Payload) => void payloads.push(p), now: () => NOW, log: () => {}, opts: { concurrency: 2, minTurnoverCr: 0, ...opts },
  });
  return { calls, payloads, store, deps };
}

describe('pipeline', () => {
  it('quotes in batches, skips dead instruments, builds rows, publishes a final complete payload', async () => {
    const h = harness();
    const r = await runPipeline(h.deps());
    expect(h.calls.filter((c) => c.startsWith('ohlc'))).toEqual(['ohlc:3']);
    expect(r.rows.map((x) => x.sym).sort()).toEqual(['ILLIQ', 'LIQ']);
    expect(h.payloads.at(-1)).toMatchObject({ complete: true, progress: { done: 2, total: 2 } });
    const liq = r.rows.find((x) => x.sym === 'LIQ')!;
    expect(liq.band).toBe('STRONG_BULLISH');
    expect(liq.conf).toBe(1);
    expect(liq.liq).toBe('GOOD');
  });
  it('processes the most liquid names first (so a partial snapshot is useful)', async () => {
    const h = harness();
    await runPipeline(h.deps({ concurrency: 1 }));
    expect(h.calls.filter((c) => c.startsWith('candles:NSE_EQ'))).toEqual(['candles:NSE_EQ|INE1', 'candles:NSE_EQ|INE2']);
  });
  it('publishes partial snapshots while running', async () => {
    const h = harness();
    await runPipeline(h.deps({ concurrency: 1, publishEvery: 1 }));
    expect(h.payloads.length).toBeGreaterThan(1);
    expect(h.payloads[0]!.complete).toBe(false);
  });
  it('second run tops up from the quote batch without refetching history', async () => {
    const h = harness();
    await runPipeline(h.deps());
    h.calls.length = 0;
    const r = await runPipeline(h.deps());
    expect(h.calls.some((c) => c.startsWith('candles:NSE_EQ'))).toBe(false);
    expect(r.stats.refetched).toBe(0);
  });
  it('skips illiquid stocks (no history calls spent on them)', async () => {
    const h = harness();
    const r = await runPipeline(h.deps({ minTurnoverCr: 1 })); // INE2 trades 5 shares: far below Rs 1 crore
    expect(r.rows.map((x) => x.sym)).toEqual(['LIQ']);
    expect(r.stats.skippedIlliquid).toBe(1);
    expect(h.calls).not.toContain('candles:NSE_EQ|INE2');
  });
  it('final payload carries regime, pooled evidence and plans', async () => {
    const h = harness();
    await runPipeline(h.deps());
    const p = h.payloads.at(-1)!;
    expect(p.regime).toBeTruthy();
    expect(p.evidence?.pooled.all.n).toBeGreaterThanOrEqual(0);
    expect(Array.isArray(p.plans)).toBe(true);
    expect(p.plans!.every((x) => x.evidence === null)).toBe(true);
    expect(h.payloads.slice(0, -1).every((x) => x.plans === undefined)).toBe(true);
  });
  it('a limit caps work', async () => {
    const h = harness();
    const r = await runPipeline(h.deps({ limit: 1 }));
    expect(r.rows).toHaveLength(1);
  });
  it('fetches corporate actions only for stocks with a suspicious gap, and adjusts a matching bonus', async () => {
    const h = harness({ 'NSE_EQ|INE1': series(650, 100, 0.2, 1_000_000, 400) });
    // ex-date row 100 has a 0.5x gap in raw data; bonus 1:1 should be applied
    const r = await runPipeline(h.deps({ concurrency: 1 }));
    expect(h.calls.filter((c) => c === 'corp')).toHaveLength(1);
    expect(r.stats.adjusted).toBe(1);
    const stored = h.store.get('NSE_EQ|INE1')!;
    expect(stored.adjusted).toHaveLength(1);
    expect(Math.abs(stored.candles[399]!.close / stored.candles[400]!.close - 1)).toBeLessThan(0.1);
  });
  it('reads news in batches of 30 from Upstox and ships a market news feed', async () => {
    const h = harness();
    const batches: number[] = [];
    const intel = {
      news: async () => ({ ok: false, checkedAt: NOW, items: [] }),
      newsMany: async (keys: string[]) => (batches.push(keys.length), new Map(keys.map((k) => [k, { ok: true, checkedAt: NOW, items: [{ title: `${k} wins order`, source: 'Upstox', ts: NOW - 1000, url: 'u', severity: 'INFO' as const, why: null }] }]))),
      events: async () => ({ ok: true, checkedAt: NOW, events: [], coversResults: false }),
    };
    await runPipeline({ ...h.deps(), intel });
    expect(batches.length).toBeGreaterThan(0);
    expect(batches.every((n) => n <= 30)).toBe(true);
    const p = h.payloads.at(-1)!;
    expect(p.news!.length).toBeGreaterThan(0);
    expect(p.news![0]).toMatchObject({ sym: expect.any(String), key: expect.any(String) });
  });
  it('a failed Upstox news batch leaves the news gate UNKNOWN, never PASS', async () => {
    const h = harness();
    const intel = {
      news: async () => ({ ok: false, checkedAt: NOW, items: [] }),
      newsMany: async () => { throw new Error('boom'); },
      events: async () => ({ ok: false, checkedAt: NOW, events: [], coversResults: false }),
    };
    await runPipeline({ ...h.deps(), intel });
    for (const plan of h.payloads.at(-1)!.plans!) expect(plan.gates.find((g) => g.id === 'news')!.status).toBe('UNKNOWN');
  });
});
