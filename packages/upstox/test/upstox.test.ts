import { describe, expect, it } from 'vitest';
import { RateLimitedError, RequestQueue } from '@ichimoku/core';
import { TokenInvalidError, UpstoxClient, nextTokenExpiry, parseCandles, parseOhlc } from '../src';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('parsers', () => {
  it('candles: ascending, date from IST timestamp, bad rows dropped', () => {
    const c = parseCandles([
      ['2025-02-03T00:00:00+05:30', 2, 3, 1, 2.5, 100, 0],
      ['2025-02-01T00:00:00+05:30', 1, 2, 1, 1.5, 50, 0],
      ['bad'],
      ['2025-02-02T00:00:00+05:30', 1, 2, 1, 0, 50, 0],
    ]);
    expect(c.map((x) => x.date)).toEqual(['2025-02-01', '2025-02-03']);
  });
  it('ohlc: keys by instrument_token not by response key', () => {
    const q = parseOhlc({
      'NSE_EQ:INFY': { last_price: 1500, instrument_token: 'NSE_EQ|INE009A01021', prev_ohlc: { close: 1490 }, live_ohlc: { open: 1, high: 2, low: 1, close: 1500, volume: 9, ts: 1 } },
      'NSE_EQ:DEAD': { last_price: 0, instrument_token: 'NSE_EQ|X' },
    });
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ key: 'NSE_EQ|INE009A01021', ltp: 1500, prevClose: 1490 });
  });
});

describe('client', () => {
  it('builds the V3 candle URL with to before from and sends the bearer token', async () => {
    let url = '';
    let auth = '';
    const f = (async (u: string, init: RequestInit) => {
      url = u;
      auth = (init.headers as Record<string, string>).Authorization!;
      return json({ status: 'success', data: { candles: [['2025-01-02T00:00:00+05:30', 1, 2, 1, 2, 10, 0]] } });
    }) as unknown as typeof fetch;
    const c = new UpstoxClient({ token: 'T', fetchImpl: f });
    const r = await c.dailyCandles('NSE_EQ|INE848E01016', '2024-01-01', '2025-01-02');
    expect(url).toBe('https://api.upstox.com/v3/historical-candle/NSE_EQ%7CINE848E01016/days/1/2025-01-02/2024-01-01');
    expect(auth).toBe('Bearer T');
    expect(r).toHaveLength(1);
  });
  it('401 becomes TokenInvalidError and is not retried', async () => {
    let n = 0;
    const f = (async () => (n++, json({ status: 'error' }, 401))) as unknown as typeof fetch;
    const c = new UpstoxClient({ token: 'T', fetchImpl: f });
    await expect(c.marketStatus()).rejects.toBeInstanceOf(TokenInvalidError);
    expect(n).toBe(1);
  });
  it('rejects more than 500 keys; fails fast when rate-limited', async () => {
    const q = new RequestQueue({ limits: [{ max: 1, perMs: 60_000 }] });
    const f = (async () => json({ status: 'success', data: {} })) as unknown as typeof fetch;
    const c = new UpstoxClient({ token: 'T', fetchImpl: f, queue: q });
    await expect(c.ohlc(Array(501).fill('k'))).rejects.toBeInstanceOf(RangeError);
    await c.ohlc(['a']);
    await expect(c.ohlc(['b'], { maxWaitMs: 100 })).rejects.toBeInstanceOf(RateLimitedError);
  });
});

describe('token expiry', () => {
  it('matches the documented 03:30 IST rule', () => {
    const ist = (iso: string) => Date.parse(iso + '+05:30');
    expect(nextTokenExpiry(ist('2026-12-01T20:00:00'))).toBe(ist('2026-12-02T03:30:00'));
    expect(nextTokenExpiry(ist('2026-12-02T02:30:00'))).toBe(ist('2026-12-02T03:30:00'));
    expect(nextTokenExpiry(ist('2026-12-02T03:30:00'))).toBe(ist('2026-12-03T03:30:00'));
  });
});
