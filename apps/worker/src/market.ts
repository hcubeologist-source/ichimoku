import { Hono } from 'hono';
import type { Context } from 'hono';
import { HttpError, Priority, RateLimitedError, RequestQueue, TimeoutError, isPartialDaily, istDate, mergeTick, type Quote } from '@ichimoku/core';
import { TokenInvalidError, UpstoxClient } from '@ichimoku/upstox';
import { resolveToken } from './auth';
import type { AppEnv } from './env';

/**
 * Every route here has a hard upper bound on latency: 7 s per upstream call, one retry, and a bounded queue wait.
 * The UI therefore always gets either data or an explicit error code (never an endless spinner).
 * One queue per isolate; heavy/batch work (backfill) runs in the GitHub Actions pipeline, not here.
 */
const queue = new RequestQueue({ timeoutMs: 7000, maxRetries: 1, baseBackoffMs: 300 });
const MAX_WAIT_MS = 4000;

const KEY_RE = /^(NSE|BSE)_(EQ|INDEX)\|[A-Za-z0-9 &_.-]{1,40}$/;

type Ctx = Context<AppEnv>;

/**
 * Market data never needs the daily login: the 1-year Analytics Token covers quotes, candles, news and the feed.
 * So it goes first; a visitor's OAuth cookie is only a fallback. If Upstox rejects one token (an OAuth token can be
 * revoked before 03:30 IST, e.g. by a newer login), the next one is tried, so a stale cookie can never black out
 * live prices while a valid token exists.
 */
async function tokens(c: Ctx): Promise<{ token: string; source: string }[]> {
  const out: { token: string; source: string }[] = [];
  const analytics = c.env.UPSTOX_ANALYTICS_TOKEN?.trim();
  if (analytics) out.push({ token: analytics, source: 'analytics' });
  const t = await resolveToken(c);
  if (t.token && t.source === 'oauth' && t.token !== analytics) out.push({ token: t.token, source: 'oauth' });
  return out;
}

type Api = UpstoxClient;
/** Runs `fn` with each available token until one is accepted. Returns null when there are no credentials at all. */
async function withApi<T>(c: Ctx, fn: (api: Api, source: string) => Promise<T>): Promise<{ value: T } | null> {
  const list = await tokens(c);
  if (!list.length) return null;
  let last: unknown;
  for (const t of list) {
    try {
      return { value: await fn(new UpstoxClient({ token: t.token, queue }), t.source) };
    } catch (e) {
      last = e;
      if (!(e instanceof TokenInvalidError)) throw e;
    }
  }
  throw last;
}

export function errorResponse(c: Ctx, e: unknown) {
  if (e instanceof TokenInvalidError) return c.json({ error: 'token_invalid', message: 'Reconnect Upstox' }, 401);
  if (e instanceof RateLimitedError) return c.json({ error: 'rate_limited', retryAfterSec: Math.ceil(e.waitMs / 1000) }, 429);
  if (e instanceof TimeoutError) return c.json({ error: 'upstream_timeout' }, 504);
  if (e instanceof HttpError) return c.json({ error: 'upstream_error', status: e.status }, 502);
  return c.json({ error: 'internal' }, 500);
}

const noCreds = (c: Ctx) => c.json({ error: 'no_credentials', demo: true }, 503);

/** Edge cache (Cache API: free, no binding needed). Skipped silently where unavailable (tests). */
async function cached(c: Ctx, ttlSec: number, produce: () => Promise<unknown>) {
  const store = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  const req = new Request(new URL(c.req.url).toString());
  const hit = store ? await store.match(req) : undefined;
  if (hit) return (await hit.json()) as unknown;
  const body = await produce();
  if (store) {
    c.executionCtx?.waitUntil?.(
      store.put(req, new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json', 'cache-control': `max-age=${ttlSec}` } })),
    );
  }
  return body;
}

export const market = new Hono<AppEnv>();

market.get('/status', async (c) => {
  try {
    const r = await withApi(c, (api) => cached(c, 20, async () => {
      const s = await api.marketStatus('NSE', { priority: Priority.LIVE, maxWaitMs: MAX_WAIT_MS });
      return { exchange: 'NSE', status: s.status, open: s.status === 'NORMAL_OPEN', lastUpdated: s.lastUpdated, asof: Date.now() };
    }));
    if (!r) return noCreds(c);
    return c.json(r.value);
  } catch (e) {
    return errorResponse(c, e);
  }
});

market.get('/quotes', async (c) => {
  const keys = (c.req.query('keys') ?? '').split(',').map((k) => k.trim()).filter(Boolean);
  if (keys.length === 0 || keys.length > 500 || !keys.every((k) => KEY_RE.test(k))) return c.json({ error: 'bad_keys' }, 400);
  try {
    const now = Date.now();
    const r = await withApi(c, (api) => api.ohlc(keys, { priority: Priority.LIVE, maxWaitMs: MAX_WAIT_MS }));
    if (!r) return noCreds(c);
    const raw = r.value;
    // Upstox's OHLC endpoint omits the previous close for indices, which left the Desk tiles with no day change.
    // Fill it from the last completed daily candle (edge-cached 10 min per index, a handful of keys at most).
    const missing = raw.filter((q) => q.prevClose == null && q.key.includes('_INDEX|')).slice(0, 6);
    if (missing.length) {
      const fills = await Promise.all(
        missing.map(async (q) => {
          try {
            const cr = await withApi(c, (api) => cached(c, 600, async () => {
              const candles = await api.dailyCandles(q.key, istDate(now - 12 * 86_400_000), istDate(now), { priority: Priority.SELECTED, maxWaitMs: MAX_WAIT_MS });
              const last = candles.at(-1);
              const done = last && isPartialDaily(last.date, now) ? candles.at(-2) : last;
              return { close: done?.close ?? null };
            }));
            return [q.key, (cr?.value as { close: number | null } | undefined)?.close ?? null] as const;
          } catch {
            return [q.key, null] as const;
          }
        }),
      );
      const pc = new Map(fills);
      for (const q of raw) if (q.prevClose == null && pc.get(q.key)) q.prevClose = pc.get(q.key)!;
    }
    const quotes = raw
      .map((q): Quote | undefined =>
        mergeTick(
          undefined,
          { key: q.key, ltp: q.ltp, prevClose: q.prevClose ?? undefined, open: q.live?.open, high: q.live?.high, low: q.live?.low, volume: q.live?.volume, ts: now },
          now,
        ),
      )
      .filter((q): q is Quote => !!q);
    return c.json({ quotes, asof: now, requested: keys.length, returned: quotes.length });
  } catch (e) {
    return errorResponse(c, e);
  }
});

market.get('/candles/:key', async (c) => {
  const key = decodeURIComponent(c.req.param('key'));
  if (!KEY_RE.test(key)) return c.json({ error: 'bad_key' }, 400);
  const now = Date.now();
  const days = Math.min(Math.max(Number(c.req.query('days') ?? 400) || 400, 60), 1500);
  try {
    const r = await withApi(c, (api) => cached(c, 600, async () => {
      const candles = await api.dailyCandles(key, istDate(now - days * 86_400_000), istDate(now), { priority: Priority.SELECTED, maxWaitMs: MAX_WAIT_MS });
      const last = candles.at(-1);
      return { key, candles, partialLast: !!last && isPartialDaily(last.date, now), asof: now };
    }));
    if (!r) return noCreds(c);
    return c.json(r.value);
  } catch (e) {
    return errorResponse(c, e);
  }
});

/**
 * Upstox News API: up to 30 instruments, last 7 days. Edge-cached 10 minutes per key set, so many open tabs cost one
 * upstream call. A failure is an explicit error (the UI then says "not verified"), never an empty "no news".
 */
market.get('/news', async (c) => {
  const keys = [...new Set((c.req.query('keys') ?? '').split(',').map((k) => k.trim()).filter(Boolean))].sort();
  if (keys.length === 0 || keys.length > 30 || !keys.every((k) => KEY_RE.test(k))) return c.json({ error: 'bad_keys' }, 400);
  try {
    const r = await withApi(c, (api) => cached(c, 600, async () => {
      const now = Date.now();
      const m = await api.news(keys, now, { priority: Priority.SELECTED, maxWaitMs: MAX_WAIT_MS });
      return { news: Object.fromEntries(m), asof: now, source: 'upstox' };
    }));
    if (!r) return noCreds(c);
    return c.json(r.value);
  } catch (e) {
    return errorResponse(c, e);
  }
});

/** The wss URL is single-use: issue a fresh one for every connect and never cache it. */
market.get('/feed-url', async (c) => {
  try {
    const r = await withApi(c, async (api, source) => ({ url: await api.feedUrl({ maxWaitMs: MAX_WAIT_MS }), source }));
    if (!r) return noCreds(c);
    return c.json(r.value);
  } catch (e) {
    return errorResponse(c, e);
  }
});
