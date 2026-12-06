import { describe, expect, it } from 'vitest';
import {
  HttpError, Priority, RateLimitedError, RequestQueue, TimeoutError, adjustIfNeeded, buildUniverse, candidateFactors, chunk, freshness,
  mergeTick, type Candle, type Quote,
} from '../src';

const fakeClock = () => {
  let t = 1_000_000;
  return { now: () => t, sleep: async (ms: number) => void (t += ms) };
};

describe('quote normaliser', () => {
  const base = mergeTick(undefined, { key: 'K', ltp: 110, prevClose: 100, ts: 1000, volume: 500 }, 2000)!;
  it('recomputes change from ltp and prev close', () => {
    expect(base.change).toBe(10);
    expect(base.changePct).toBeCloseTo(10);
  });
  it('incomplete tick never erases previous close or ltp', () => {
    const q = mergeTick(base, { key: 'K', ts: 1500 }, 2500)!;
    expect(q.ltp).toBe(110);
    expect(q.prevClose).toBe(100);
    const z = mergeTick(base, { key: 'K', ltp: 0, prevClose: 0, ts: 1600 }, 2600)!;
    expect(z.ltp).toBe(110);
    expect(z.prevClose).toBe(100);
  });
  it('stale tick does not replace newer ltp', () => {
    const q = mergeTick(base, { key: 'K', ltp: 90, ts: 500 }, 3000)!;
    expect(q.ltp).toBe(110);
    expect(q.ts).toBe(1000);
  });
  it('newer tick updates and change follows', () => {
    const q = mergeTick(base, { key: 'K', ltp: 99, ts: 2000 }, 3000)!;
    expect(q.change).toBe(-1);
    expect(q.changePct).toBeCloseTo(-1);
  });
  it('no ltp ever gives undefined', () => {
    expect(mergeTick(undefined, { key: 'K', prevClose: 100 }, 1)).toBeUndefined();
  });
  it('volume never goes backwards', () => {
    expect(mergeTick(base, { key: 'K', ltp: 111, ts: 2000, volume: 100 }, 3000)!.volume).toBe(500);
  });
});

describe('freshness', () => {
  const q = { ts: 100_000 } as Pick<Quote, 'ts'>;
  const o = { marketOpen: true, tokenValid: true };
  it('buckets', () => {
    expect(freshness(q, 103_000, o).status).toBe('LIVE');
    expect(freshness(q, 130_000, o)).toMatchObject({ status: 'DELAYED', label: 'DELAYED 30s' });
    expect(freshness(q, 400_000, o).status).toBe('STALE');
    expect(freshness(q, 103_000, { ...o, marketOpen: false }).status).toBe('MARKET_CLOSED');
    expect(freshness(undefined, 1, o).status).toBe('NO_DATA');
  });
  it('invalid token is never live even with a fresh quote', () => {
    expect(freshness(q, 100_500, { ...o, tokenValid: false }).status).toBe('TOKEN_INVALID');
  });
});

describe('request queue', () => {
  it('respects the per-window cap by waiting (virtual clock)', async () => {
    const c = fakeClock();
    const q = new RequestQueue({ limits: [{ max: 2, perMs: 1000 }], now: c.now, sleep: c.sleep });
    const starts: number[] = [];
    await Promise.all([1, 2, 3, 4, 5].map(() => q.enqueue(async () => void starts.push(c.now()), { priority: Priority.LIVE })));
    expect(starts.length).toBe(5);
    for (let i = 2; i < 5; i++) expect(starts[i]! - starts[i - 2]!).toBeGreaterThanOrEqual(1000);
  });
  it('serves higher priority first', async () => {
    const c = fakeClock();
    const q = new RequestQueue({ limits: [{ max: 1, perMs: 1000 }], now: c.now, sleep: c.sleep, backfillShare: 1 });
    const order: string[] = [];
    const first = q.enqueue(async () => void order.push('first'), { priority: Priority.BACKFILL });
    const bf = q.enqueue(async () => void order.push('backfill'), { priority: Priority.BACKFILL });
    const live = q.enqueue(async () => void order.push('live'), { priority: Priority.LIVE });
    await Promise.all([first, bf, live]);
    expect(order).toEqual(['first', 'live', 'backfill']);
  });
  it('backfill leaves headroom for live traffic', async () => {
    const c = fakeClock();
    const q = new RequestQueue({ limits: [{ max: 10, perMs: 1000 }], now: c.now, sleep: c.sleep, backfillShare: 0.5 });
    const starts: number[] = [];
    await Promise.all(Array.from({ length: 10 }, () => q.enqueue(async () => void starts.push(c.now()), { priority: Priority.BACKFILL })));
    expect(starts.filter((s) => s < starts[0]! + 1000).length).toBeLessThanOrEqual(5);
  });
  it('retries 429 with backoff then succeeds; does not retry 401', async () => {
    const c = fakeClock();
    const q = new RequestQueue({ now: c.now, sleep: c.sleep, random: () => 0.5, baseBackoffMs: 10 });
    let n = 0;
    expect(await q.enqueue(async () => (++n < 3 ? Promise.reject(new HttpError(429, 'slow')) : 'ok'))).toBe('ok');
    expect(n).toBe(3);
    let m = 0;
    await expect(
      q.enqueue(async () => {
        m++;
        throw new HttpError(401, 'bad token');
      }),
    ).rejects.toThrow('bad token');
    expect(m).toBe(1);
  });
  it('times out hung requests instead of spinning forever', async () => {
    const q = new RequestQueue({ timeoutMs: 20, maxRetries: 0 });
    await expect(q.enqueue(() => new Promise(() => {}))).rejects.toBeInstanceOf(TimeoutError);
  });
  it('maxWaitMs yields an explicit rate-limited error', async () => {
    const c = fakeClock();
    const q = new RequestQueue({ limits: [{ max: 1, perMs: 60_000 }], now: c.now, sleep: c.sleep });
    await q.enqueue(async () => 1);
    await expect(q.enqueue(async () => 2, { maxWaitMs: 1000 })).rejects.toBeInstanceOf(RateLimitedError);
  });
});

describe('corporate action adjustment', () => {
  const mk = (closes: number[]): Candle[] =>
    closes.map((c, i) => ({ date: `2024-03-${String(1 + i).padStart(2, '0')}`, open: c, high: c, low: c, close: c, volume: 100 }));
  it('candidate factors for ratio strings', () => {
    expect(candidateFactors('BONUS', '1:1')).toEqual([0.5, 0.5]);
    expect(candidateFactors('SPLIT', '5:1')).toEqual([0.2, 5]);
    expect(candidateFactors('SPLIT', 'junk')).toEqual([]);
  });
  it('adjusts a raw 1:1 bonus gap', () => {
    const r = adjustIfNeeded(mk([100, 100, 50, 50]), [{ exDate: '2024-03-03', kind: 'BONUS', ratio: '1:1' }]);
    expect(r.applied.length).toBe(1);
    expect(r.candles.map((c) => c.close)).toEqual([50, 50, 50, 50]);
    expect(r.candles[0]!.volume).toBe(200);
  });
  it('leaves already-adjusted series alone', () => {
    const r = adjustIfNeeded(mk([50, 50, 50, 51]), [{ exDate: '2024-03-03', kind: 'BONUS', ratio: '1:1' }]);
    expect(r.applied.length).toBe(0);
    expect(r.skipped[0]!.reason).toBe('already adjusted');
  });
  it('does not guess when the gap matches nothing', () => {
    const r = adjustIfNeeded(mk([100, 100, 70, 70]), [{ exDate: '2024-03-03', kind: 'SPLIT', ratio: '10:2' }]);
    expect(r.applied.length).toBe(0);
  });
});

describe('universe', () => {
  const raw = [
    { segment: 'NSE_EQ', instrument_type: 'EQ', instrument_key: 'NSE_EQ|A', isin: 'INE1', trading_symbol: 'AAA', tick_size: 5 },
    { segment: 'NSE_EQ', instrument_type: 'SG', instrument_key: 'NSE_EQ|G', isin: 'IN0G', trading_symbol: 'GOVT' },
    { segment: 'BSE_EQ', instrument_type: 'A', instrument_key: 'BSE_EQ|A', isin: 'INE1', trading_symbol: 'AAA' },
    { segment: 'BSE_EQ', instrument_type: 'A', instrument_key: 'BSE_EQ|B', isin: 'INE2', trading_symbol: 'BBB' },
    { segment: 'NSE_FO', instrument_type: 'CE', instrument_key: 'NSE_FO|1', isin: 'x', trading_symbol: 'OPT' },
  ];
  it('NSE equity only by default, rupee tick', () => {
    const u = buildUniverse(raw);
    expect(u.map((x) => x.symbol)).toEqual(['AAA']);
    expect(u[0]!.tick).toBe(0.05);
  });
  it('BSE adds only ISINs not on NSE', () => {
    expect(buildUniverse(raw, { includeBse: true }).map((x) => `${x.exchange}:${x.symbol}`)).toEqual(['NSE:AAA', 'BSE:BBB']);
  });
  it('chunks', () => expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]));
});
