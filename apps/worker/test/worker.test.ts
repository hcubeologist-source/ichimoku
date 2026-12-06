import { describe, expect, it, vi, afterEach } from 'vitest';
import { app } from '../src';
import { seal, unseal } from '../src/crypto';
import { isPartialDaily } from '@ichimoku/core';

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(7)));
const env = {
  UPSTOX_API_KEY: 'k',
  UPSTOX_API_SECRET: 's',
  TOKEN_ENCRYPTION_KEY: KEY,
  ASSETS: { fetch: async () => new Response('spa') },
} as never;
const req = (path: string, init?: RequestInit, e: object = env) => app.request(`https://x.test${path}`, init, e);
const cookieOf = (r: Response, name: string) => {
  const h = r.headers.getSetCookie().find((c) => c.startsWith(name + '='));
  return h?.split(';')[0]?.slice(name.length + 1);
};

afterEach(() => vi.unstubAllGlobals());

describe('crypto', () => {
  it('round-trips and rejects tampering / wrong key', async () => {
    const s = await seal(KEY, { t: 'secret' });
    expect(s).not.toContain('secret');
    expect(await unseal(KEY, s)).toEqual({ t: 'secret' });
    expect(await unseal(KEY, s.slice(0, -2) + 'AA')).toBeNull();
    expect(await unseal(btoa(String.fromCharCode(...new Uint8Array(32).fill(9))), s)).toBeNull();
  });
});

describe('oauth', () => {
  it('login redirects to Upstox with a random state cookie', async () => {
    const r = await req('/api/auth/login');
    expect(r.status).toBe(302);
    const loc = new URL(r.headers.get('location')!);
    expect(loc.host).toBe('api.upstox.com');
    expect(loc.searchParams.get('client_id')).toBe('k');
    expect(loc.searchParams.get('state')).toBe(cookieOf(r, 'ich_state'));
  });
  it('callback rejects a wrong or missing state', async () => {
    const r = await req('/api/auth/callback?code=c&state=evil', { headers: { cookie: 'ich_state=good' } });
    expect(r.status).toBe(400);
    expect((await req('/api/auth/callback?code=c&state=x')).status).toBe(400);
  });
  it('callback exchanges code, stores sealed HttpOnly cookie, and the token is then used for data calls', async () => {
    const calls: string[] = [];
    vi.stubGlobal('fetch', async (u: string, init?: RequestInit) => {
      calls.push(u);
      if (u.includes('/login/authorization/token')) return Response.json({ access_token: 'TOK123' });
      expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer TOK123');
      return Response.json({ status: 'success', data: { status: 'NORMAL_OPEN', last_updated: 1 } });
    });
    const cb = await req('/api/auth/callback?code=c&state=abc', { headers: { cookie: 'ich_state=abc' } });
    expect(cb.status).toBe(302);
    const setCookie = cb.headers.getSetCookie().find((c) => c.startsWith('ich_s='))!;
    expect(setCookie).toMatch(/HttpOnly/i);
    expect(setCookie).toMatch(/Secure/i);
    expect(setCookie).toMatch(/SameSite=Lax/i);
    expect(setCookie).not.toContain('TOK123');
    const session = cookieOf(cb, 'ich_s')!;

    const st = await (await req('/api/auth/status', { headers: { cookie: `ich_s=${session}` } })).json();
    expect(st).toMatchObject({ connected: true, source: 'oauth' });
    expect(JSON.stringify(st)).not.toContain('TOK123');

    const ms = await req('/api/market/status', { headers: { cookie: `ich_s=${session}` } });
    expect(await ms.json()).toMatchObject({ status: 'NORMAL_OPEN', open: true });
  });
  it('logout requires same-origin + custom header', async () => {
    expect((await req('/api/auth/logout', { method: 'POST' })).status).toBe(403);
    const ok = await req('/api/auth/logout', { method: 'POST', headers: { origin: 'https://x.test', 'x-requested-with': 'ichimoku' } });
    expect(ok.status).toBe(200);
  });
});

describe('market routes', () => {
  const live = { ...(env as object), UPSTOX_ANALYTICS_TOKEN: 'AN' };
  it('no credentials: explicit demo error, not a hang', async () => {
    const r = await req('/api/market/status');
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ error: 'no_credentials', demo: true });
    expect(r.headers.get('cache-control')).toBe('no-store');
  });
  it('quotes: validates keys, normalises, recomputes change', async () => {
    expect((await req('/api/market/quotes?keys=bad', undefined, live)).status).toBe(400);
    vi.stubGlobal('fetch', async () =>
      Response.json({
        status: 'success',
        data: { 'NSE_EQ:INFY': { last_price: 110, instrument_token: 'NSE_EQ|INE009A01021', prev_ohlc: { close: 100 }, live_ohlc: { open: 101, high: 111, low: 100, close: 110, volume: 5, ts: 1 } } },
      }),
    );
    const j = (await (await req('/api/market/quotes?keys=NSE_EQ%7CINE009A01021', undefined, live)).json()) as { quotes: { changePct: number; key: string }[] };
    expect(j.quotes[0]).toMatchObject({ key: 'NSE_EQ|INE009A01021' });
    expect(j.quotes[0]!.changePct).toBeCloseTo(10);
  });
  it('news: validates up to 30 keys and returns per-key headlines', async () => {
    expect((await req('/api/market/news?keys=' + Array.from({ length: 31 }, (_, i) => `NSE_EQ%7CK${i}`).join(','), undefined, live)).status).toBe(400);
    let url = '';
    vi.stubGlobal('fetch', async (u: string) => {
      url = u;
      return Response.json({ status: 'success', data: { 'NSE_EQ|INE009A01021': [{ heading: 'Infosys wins deal', article_link: 'https://upstox.com/news/a', published_time: Date.now() - 1000 }] } });
    });
    const r = await req('/api/market/news?keys=NSE_EQ%7CINE009A01021,NSE_EQ%7CINE002A01018', undefined, live);
    expect(url).toContain('/v2/news?category=instrument_keys');
    const j = (await r.json()) as { news: Record<string, { title: string }[]> };
    expect(j.news['NSE_EQ|INE009A01021']![0]!.title).toBe('Infosys wins deal');
    expect(j.news['NSE_EQ|INE002A01018']).toEqual([]);
  });
  it('market data prefers the Analytics Token and survives a revoked OAuth cookie', async () => {
    const session = await seal(KEY, { t: 'REVOKED', exp: Date.now() + 3600_000 });
    const seen: string[] = [];
    vi.stubGlobal('fetch', async (_u: string, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string>).Authorization;
      seen.push(auth);
      if (auth === 'Bearer REVOKED') return new Response('{}', { status: 401 });
      return Response.json({ status: 'success', data: { 'NSE_INDEX:Nifty 50': { last_price: 25000, instrument_token: 'NSE_INDEX|Nifty 50', prev_ohlc: { close: 24900 } } } });
    });
    const r = await req('/api/market/quotes?keys=NSE_INDEX%7CNifty%2050', { headers: { cookie: `ich_s=${session}` } }, live);
    expect(r.status).toBe(200);
    expect(seen[0]).toBe('Bearer AN');
    // Without an Analytics Token the OAuth token is used; if Upstox rejects it, the answer is token_invalid.
    const r2 = await req('/api/market/quotes?keys=NSE_INDEX%7CNifty%2050', { headers: { cookie: `ich_s=${session}` } });
    expect(r2.status).toBe(401);
  });
  it('maps an expired token to 401 token_invalid', async () => {
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 401 }));
    const r = await req('/api/market/status', undefined, live);
    expect(r.status).toBe(401);
    expect(await r.json()).toMatchObject({ error: 'token_invalid' });
  });
  it('flags a partial daily bar before 15:45 IST', () => {
    const t = Date.parse('2026-12-07T11:00:00+05:30');
    expect(isPartialDaily('2026-12-07', t)).toBe(true);
    expect(isPartialDaily('2026-12-04', t)).toBe(false);
    expect(isPartialDaily('2026-12-07', Date.parse('2026-12-07T16:30:00+05:30'))).toBe(false);
  });
});
