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
  it('feed-url: a throttled authorise does not block quotes, and a reconnect loop is cut off per visitor', async () => {
    vi.stubGlobal('fetch', async (u: string) =>
      u.includes('/feed/') ? new Response('{}', { status: 429, headers: { 'retry-after': '60' } })
        : Response.json({ status: 'success', data: { 'NSE_INDEX:Nifty 500': { last_price: 25000, instrument_token: 'NSE_INDEX|Nifty 500', prev_ohlc: { close: 24900 } } } }));
    const ip = { headers: { 'cf-connecting-ip': '203.0.113.9' } };
    expect((await req('/api/market/feed-url', ip, live)).status).toBe(429);
    expect((await req('/api/market/quotes?keys=NSE_INDEX%7CNifty%20500', undefined, live)).status).toBe(200);
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) codes.push((await req('/api/market/feed-url', ip, live)).status);
    expect(codes.at(-1)).toBe(429);
    expect(await (await req('/api/market/feed-url', ip, live)).json()).toMatchObject({ error: 'rate_limited', retryAfterSec: 30 });
  });
  it('quotes: a throttled upstream returns remembered prices marked stale, not 429', async () => {
    const key = 'NSE_EQ%7CINE002A01018';
    vi.stubGlobal('fetch', async () => Response.json({ status: 'success', data: { 'NSE_EQ:RELIANCE': { last_price: 1500, instrument_token: 'NSE_EQ|INE002A01018', prev_ohlc: { close: 1490 } } } }));
    expect((await req(`/api/market/quotes?keys=${key}`, undefined, live)).status).toBe(200);
    // A different key set misses the memory fast path, so this goes upstream and gets throttled.
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 429 }));
    const r = await req(`/api/market/quotes?keys=${key},NSE_EQ%7CINE467B01029`, undefined, live);
    expect(r.status).toBe(200);
    const j = (await r.json()) as { quotes: { key: string; ltp: number }[]; stale?: boolean };
    expect(j.stale).toBe(true);
    expect(j.quotes).toEqual([expect.objectContaining({ key: 'NSE_EQ|INE002A01018', ltp: 1500 })]);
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

describe('sync', () => {
  const rows = new Map<string, { value: string; updated_at: number }>();
  const DB = {
    prepare: (sql: string) => ({
      bind: (...a: unknown[]) => ({
        first: async () => (sql.startsWith('SELECT') ? rows.get(a[0] as string) ?? null : null),
        run: async () => {
          if (sql.startsWith('INSERT')) rows.set(a[0] as string, { value: a[1] as string, updated_at: a[2] as number });
          return {};
        },
      }),
      run: async () => ({}),
    }),
  };
  const e = { ...(env as object), DB } as never;
  const ID = 'abcdefghijklmnopqrstuvwx';
  const put = (body: unknown, headers: Record<string, string> = { origin: 'https://x.test', 'x-requested-with': 'ichimoku' }) =>
    req(`/api/sync/${ID}`, { method: 'PUT', headers, body: JSON.stringify(body) }, e);

  it('round-trips state under a hash of the code, never the code itself', async () => {
    expect(await (await req(`/api/sync/${ID}`, undefined, e)).json()).toEqual({ state: null });
    const r = await put({ updatedAt: 5, watchlist: ['NSE_EQ|A'] });
    expect(r.status).toBe(200);
    expect([...rows.keys()].some((k) => k.includes(ID))).toBe(false);
    const g = (await (await req(`/api/sync/${ID}`, undefined, e)).json()) as { state: { watchlist: string[] } };
    expect(g.state.watchlist).toEqual(['NSE_EQ|A']);
  });
  it('rejects short codes, cross-site writes and bad payloads', async () => {
    expect((await req('/api/sync/short', undefined, e)).status).toBe(400);
    expect((await put({ updatedAt: 1, watchlist: [] }, { origin: 'https://evil.test', 'x-requested-with': 'ichimoku' })).status).toBe(403);
    expect((await put({ updatedAt: 1, watchlist: 'x' })).status).toBe(400);
  });
});

describe('push subscriptions', () => {
  const rows = new Map<string, { value: string; updated_at: number }>();
  const DB = {
    prepare: (sql: string) => {
      const exec = (...a: unknown[]) => ({
        first: async () => {
          if (sql.includes('COUNT(*)')) return { n: [...rows.keys()].filter((k) => k.startsWith('p:')).length };
          return sql.startsWith('SELECT') ? rows.get(a[0] as string) ?? null : null;
        },
        all: async () => ({ results: [...rows.entries()].filter(([k]) => k.startsWith('p:')).map(([key, v]) => ({ key, value: v.value })) }),
        run: async () => {
          if (sql.startsWith('INSERT')) rows.set(a[0] as string, { value: a[1] as string, updated_at: a[2] as number });
          if (sql.startsWith('DELETE')) rows.delete(a[0] as string);
          return {};
        },
      });
      return { bind: exec, ...exec() };
    },
  };
  const e = { ...(env as object), DB, INGEST_SECRET: 'sek', VAPID_PUBLIC_KEY: 'PUB' } as never;
  const ID = 'abcdefghijklmnopqrstuvwxyz0123';
  const same = { origin: 'https://x.test', 'x-requested-with': 'ichimoku', 'content-type': 'application/json' };
  const subscription = { endpoint: 'https://fcm.googleapis.com/fcm/send/1', keys: { p256dh: 'BP', auth: 'au' } };
  const bearer = { authorization: 'Bearer sek', 'content-type': 'application/json' };

  it('serves the public key and stores a subscription next to the synced state', async () => {
    expect(await (await req('/api/push/key', undefined, e)).json()).toEqual({ publicKey: 'PUB' });
    expect((await req(`/api/push/${ID}`, { method: 'PUT', headers: same, body: JSON.stringify({ subscription }) }, e)).status).toBe(200);
    expect(await (await req(`/api/push/${ID}`, undefined, e)).json()).toEqual({ subscribed: true, endpoint: subscription.endpoint });
    const pkey = [...rows.keys()].find((k) => k.startsWith('p:'))!;
    rows.set('u:' + pkey.slice(2), { value: JSON.stringify({ watchlist: ['NSE_EQ|A'], updatedAt: 1 }), updated_at: 1 });
    const list = (await (await req('/api/internal/push/subscribers', { headers: bearer }, e)).json()) as { subscribers: { id: string; state: { watchlist: string[] } }[] };
    expect(list.subscribers).toHaveLength(1);
    expect(list.subscribers[0]!.state.watchlist).toEqual(['NSE_EQ|A']);
  });

  it('records what the job sent and drops dead subscriptions', async () => {
    const id = [...rows.keys()].find((k) => k.startsWith('p:'))!.slice(2);
    const rep = await req('/api/internal/push/report', { method: 'POST', headers: bearer, body: JSON.stringify({ updates: [{ id, fired: { x: 1 }, verdicts: { K: 'WATCH' }, verdictDate: 'd' }] }) }, e);
    expect(await rep.json()).toMatchObject({ updated: 1 });
    expect(JSON.parse(rows.get('p:' + id)!.value)).toMatchObject({ fired: { x: 1 }, verdicts: { K: 'WATCH' }, verdictDate: 'd' });
    await req('/api/internal/push/report', { method: 'POST', headers: bearer, body: JSON.stringify({ remove: [id] }) }, e);
    expect(rows.has('p:' + id)).toBe(false);
  });

  it('rejects bad subscriptions, cross-site writes and calls without the secret', async () => {
    expect((await req(`/api/push/${ID}`, { method: 'PUT', headers: same, body: JSON.stringify({ subscription: { endpoint: 'http://x', keys: {} } }) }, e)).status).toBe(400);
    expect((await req(`/api/push/${ID}`, { method: 'PUT', headers: { ...same, origin: 'https://evil.test' }, body: JSON.stringify({ subscription }) }, e)).status).toBe(403);
    expect((await req('/api/internal/push/subscribers', { headers: { authorization: 'Bearer nope' } }, e)).status).toBe(401);
  });
});

describe('mcp endpoint', () => {
  const rpc = (body: unknown) => req('/api/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify(body) });
  it('initializes, lists tools, answers notifications with 202 and reports missing data as a tool error', async () => {
    const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    expect(init.status).toBe(200);
    expect(init.headers.get('access-control-allow-origin')).toBe('*');
    expect(((await init.json()) as { result: { serverInfo: { name: string } } }).result.serverInfo.name).toBe('ichimoku-scanner');
    expect((await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' })).status).toBe(202);
    const list = (await (await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' })).json()) as { result: { tools: unknown[] } };
    expect(list.result.tools.length).toBeGreaterThan(4);
    const call = (await (await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'market_overview', arguments: {} } })).json()) as { result: { isError: boolean } };
    expect(call.result.isError).toBe(true); // no D1 bound in tests
    // GET: SSE stream requests get 405 (the server never pushes); browsers and connector UIs get the name and icons.
    expect((await req('/api/mcp', { headers: { accept: 'text/event-stream' } })).status).toBe(405);
    const json = await req('/api/mcp', { headers: { accept: 'application/json' } });
    expect(json.status).toBe(200);
    expect(json.headers.get('link')).toContain('<https://x.test/icon-192.png>; rel="icon"');
    const info = (await json.json()) as { name: string; icons: { src: string }[] };
    expect(info.name).toBe('ichimoku-scanner');
    expect(info.icons.map((i) => i.src)).toContain('https://x.test/icon-512.png');
    const html = await req('/api/mcp', { headers: { accept: 'text/html,application/xhtml+xml' } });
    expect(html.status).toBe(200);
    expect(html.headers.get('content-type')).toMatch(/text\/html/);
    expect(await html.text()).toContain('<link rel="icon" href="https://x.test/icon-192.png" type="image/png" sizes="192x192">');  });
});
