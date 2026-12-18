import { Hono } from 'hono';
import type { Context } from 'hono';
import { HttpError, Priority, RateLimitedError, RequestQueue, TimeoutError, eventKindOf, isPartialDaily, istDate, mergeTick, parseUpstoxDate, type EventCheck, type Quote, type StockEvent } from '@ichimoku/core';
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
/**
 * Feed authorisation gets its own queue: a reconnect storm that Upstox throttles must not put quotes and status
 * into the 429 penalty box. Its own budget is deliberately small (a healthy page needs one URL per connect).
 */
const feedQueue = new RequestQueue({ timeoutMs: 7000, maxRetries: 0, limits: [{ max: 2, perMs: 1000 }, { max: 30, perMs: 60_000 }] });
const feedHits = new Map<string, number[]>();
/** Per visitor: 6 feed URLs a minute is plenty; more means a reconnect loop. */
function feedLimited(ip: string, now: number) {
  const arr = (feedHits.get(ip) ?? []).filter((t) => t > now - 60_000);
  arr.push(now);
  feedHits.set(ip, arr);
  if (feedHits.size > 5000) feedHits.clear();
  return arr.length > 6;
}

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
async function withApi<T>(c: Ctx, fn: (api: Api, source: string) => Promise<T>, q: RequestQueue = queue): Promise<{ value: T } | null> {
  const list = await tokens(c);
  if (!list.length) return null;
  let last: unknown;
  for (const t of list) {
    try {
      return { value: await fn(new UpstoxClient({ token: t.token, queue: q }), t.source) };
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
  if (e instanceof HttpError && e.status === 429) return c.json({ error: 'rate_limited', retryAfterSec: Math.max(15, Math.ceil((e.retryAfterMs ?? 0) / 1000)) }, 429);
  if (e instanceof TimeoutError) return c.json({ error: 'upstream_timeout' }, 504);
  if (e instanceof HttpError) return c.json({ error: 'upstream_error', status: e.status }, 502);
  console.error('market internal error', e instanceof Error ? `${e.name}: ${e.message}` : String(e)); // visible in the Pages function logs
  // The error's name and message (never a secret: these are our own code paths) so a failing route can be read from the browser.
  return c.json({ error: 'internal', detail: e instanceof Error ? `${e.name}: ${e.message}`.slice(0, 200) : String(e).slice(0, 200) }, 500);
}

const noCreds = (c: Ctx) => c.json({ error: 'no_credentials', demo: true }, 503);

/**
 * Edge cache (Cache API: free, no binding needed). Skipped silently where unavailable (tests).
 * Every fresh value is also kept as a "last good" copy for `staleSec`. When Upstox rate-limits, times out or fails,
 * that copy is served instead of an error, marked `stale: true` with its own `asof`, so the UI keeps showing the
 * latest real prices (labelled by age) rather than going blank.
 */
async function cached(c: Ctx, ttlSec: number, produce: () => Promise<unknown>, key?: string, staleSec = 0) {
  const store = (globalThis as { caches?: { default?: Cache } }).caches?.default;
  // Default key is the request URL. Sub-lookups inside one request (e.g. one per index) MUST pass their own key,
  // or every lookup reads the first one's cached value.
  const url = new URL(c.req.url);
  const id = key ? `${url.origin}/__cache/${encodeURIComponent(key)}` : url.toString();
  const req = new Request(id);
  const staleReq = new Request(`${url.origin}/__stale/${encodeURIComponent(id)}`);
  const hit = store ? await store.match(req) : undefined;
  if (hit) return (await hit.json()) as unknown;
  let body: unknown;
  try {
    body = await produce();
  } catch (e) {
    const fallback = staleSec && store && !(e instanceof TokenInvalidError) ? await store.match(staleReq) : undefined;
    if (fallback) return { ...((await fallback.json()) as object), stale: true };
    throw e;
  }
  if (store) {
    const text = JSON.stringify(body);
    const put = (r: Request, ttl: number) => store.put(r, new Response(text, { headers: { 'content-type': 'application/json', 'cache-control': `max-age=${ttl}` } }));
    c.executionCtx?.waitUntil?.(Promise.all([put(req, ttlSec), staleSec ? put(staleReq, staleSec) : null]));
  }
  return body;
}

export const market = new Hono<AppEnv>();

market.get('/status', async (c) => {
  try {
    const r = await withApi(c, (api) => cached(c, 60, async () => {
      const s = await api.marketStatus('NSE', { priority: Priority.LIVE, maxWaitMs: MAX_WAIT_MS });
      return { exchange: 'NSE', status: s.status, open: s.status === 'NORMAL_OPEN', lastUpdated: s.lastUpdated, asof: Date.now() };
    }, undefined, 6 * 3600));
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
    // Every page asks for its own key set; if this isolate fetched all of them in the last 4 s, answer from memory.
    // Only when the site's own Analytics Token serves quotes: a visitor's OAuth token must still be checked upstream.
    const shared = !!c.env.UPSTOX_ANALYTICS_TOKEN;
    const fresh = shared ? fromMemory(keys, now - 12_000) : [];
    if (shared && fresh.length === keys.length) return c.json({ quotes: fresh, asof: Math.min(...fresh.map((q) => q.ts)) });
    const r = await withApi(c, (api) => cached(c, 5, () => quotesFor(c, api, keys), undefined, 15 * 60));
    if (!r) return noCreds(c);
    remember((r.value as { quotes?: Quote[] }).quotes ?? [], now);
    return c.json(r.value);
  } catch (e) {
    // Throttled or upstream blip: last-known prices (marked stale) beat a 429 for any key this isolate has seen.
    const old = e instanceof TokenInvalidError || !c.env.UPSTOX_ANALYTICS_TOKEN ? [] : fromMemory(keys, Date.now() - 30 * 60_000);
    if (old.length) return c.json({ quotes: old, asof: Math.min(...old.map((q) => q.ts)), stale: true });
    return errorResponse(c, e);
  }
});

/** Index keys included in the shared all-quotes feed (Desk strip, regime). */
export const INDEX_KEYS = ['NSE_INDEX|Nifty 50', 'NSE_INDEX|Nifty Bank', 'NSE_INDEX|Nifty 500', 'NSE_INDEX|India VIX', 'NSE_INDEX|Nifty Midcap 100', 'NSE_INDEX|Nifty Smallcap 100'];

/** Scan universe keys: the small `keys` blob written at ingest, else read once from the snapshot (cached per isolate). */
let universe: { at: number; keys: string[] } | null = null;
async function universeKeys(c: Ctx): Promise<string[]> {
  const db = c.env.DB;
  if (!db) return [];
  if (universe && Date.now() - universe.at < 10 * 60_000) return universe.keys;
  let keys: string[] = [];
  try {
    const k = await db.prepare('SELECT value FROM blobs WHERE key = ?').bind('keys').first<{ value: string }>();
    if (k) keys = JSON.parse(k.value) as string[];
    else {
      const s = await db.prepare('SELECT value FROM blobs WHERE key = ?').bind('snapshot').first<{ value: string }>();
      if (s) keys = [...s.value.matchAll(/"key":"((?:NSE|BSE)_EQ\|[A-Za-z0-9]+)"/g)].map((m) => m[1]!);
    }
  } catch {
    keys = universe?.keys ?? [];
  }
  keys = [...new Set(keys)].filter((k) => KEY_RE.test(k));
  universe = { at: Date.now(), keys };
  return keys;
}

/** Compact wire format: one array per key [ltp, prevClose, open, high, low, volume]. */
export interface AllQuotes {
  asof: number;
  /** IST date of the trading session the prices belong to (see quotesFor). */
  d?: string;
  keys: string[];
  q: (number | null)[][];
  stale?: boolean;
}

let allInflight: Promise<AllQuotes> | null = null;
let allMemory: AllQuotes | null = null;

/**
 * Every stock in the scan plus the main indices in one shared response (about 3 Upstox calls of 500 keys), refreshed
 * at most every 10 s per edge location no matter how many people, tabs or agents read it. This replaced one call per
 * page and per scroll position, which is what kept hitting Upstox's rate limit. On a refusal the last good copy is
 * served with `stale: true`.
 */
export async function allQuotes(c: Ctx): Promise<AllQuotes | null> {
  const now = Date.now();
  if (allMemory && now - allMemory.asof < 18_000) return allMemory;
  if (allInflight) return allInflight;
  const keys = [...INDEX_KEYS, ...(await universeKeys(c))];
  const run = async () => {
    const r = await withApi(c, (api) => cached(c, 20, async (): Promise<AllQuotes> => {
      const out: Quote[] = [];
      for (let i = 0; i < keys.length; i += 500) out.push(...(await quotesFor(c, api, keys.slice(i, i + 500))).quotes);
      const votes = new Map<string, number>();
      for (const q of out) if (q.session && !q.key.includes('_INDEX|')) votes.set(q.session, (votes.get(q.session) ?? 0) + 1);
      const d = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
      return { asof: Date.now(), d, keys: out.map((q) => q.key), q: out.map((q) => [q.ltp, q.prevClose, q.open, q.high, q.low, q.volume]) };
    }, `allquotes:${keys.length}`, 30 * 60));
    if (!r) return null;
    const v = r.value as AllQuotes;
    if (!v.stale) allMemory = v;
    return v;
  };
  allInflight = run().finally(() => (allInflight = null)) as Promise<AllQuotes>;
  return allInflight;
}

/** Expand the compact format back to quotes (also used by the MCP data source). */
export function expandAll(a: AllQuotes): Quote[] {
  return a.keys.map((key, i) => {
    const [ltp, pc, o, h, l, v] = a.q[i]!;
    return { key, ltp: ltp!, prevClose: pc ?? null, change: pc ? ltp! - pc : null, changePct: pc ? ((ltp! - pc) / pc) * 100 : null, open: o ?? null, high: h ?? null, low: l ?? null, volume: v ?? null, ts: a.asof, receivedAt: a.asof, session: a.d };
  });
}

market.get('/quotes/all', async (c) => {
  try {
    const a = await allQuotes(c);
    if (!a) return noCreds(c);
    for (const q of expandAll(a)) memory.set(q.key, { q, at: a.asof });
    return c.json(a);
  } catch (e) {
    if (allMemory) return c.json({ ...allMemory, stale: true });
    return errorResponse(c, e);
  }
});

/**
 * Option chain near the money for one stock and expiry (strikes within 15% of spot), edge-cached 30 s and served
 * stale on a refusal. Used when a row is opened on the F&O page and by the MCP.
 */
market.get('/chain/:key', async (c) => {
  const key = decodeURIComponent(c.req.param('key'));
  const expiry = c.req.query('expiry') ?? '';
  if (!KEY_RE.test(key) || !/^\d{4}-\d{2}-\d{2}$/.test(expiry)) return c.json({ error: 'bad_key' }, 400);
  try {
    const r = await withApi(c, (api) => cached(c, 30, async () => {
      const ch = await api.optionChain(key, expiry, { priority: Priority.SELECTED, maxWaitMs: MAX_WAIT_MS });
      const spot = ch.spot;
      return { ...ch, rows: spot ? ch.rows.filter((x) => Math.abs(x.strike / spot - 1) <= 0.15) : ch.rows };
    }, undefined, 15 * 60));
    if (!r) return noCreds(c);
    return c.json(r.value);
  } catch (e) {
    return errorResponse(c, e);
  }
});

/** Per-isolate memory of the last quote per key (free: no KV, no cache calls). */
const memory = new Map<string, { q: Quote; at: number }>();
function remember(qs: readonly Quote[], at: number) {
  for (const q of qs) memory.set(q.key, { q, at });
  if (memory.size > 6000) for (const k of [...memory.keys()].slice(0, 2000)) memory.delete(k);
}
function fromMemory(keys: readonly string[], since: number): Quote[] {
  const out: Quote[] = [];
  for (const k of keys) {
    const m = memory.get(k);
    if (m && m.at >= since) out.push(m.q);
  }
  return out;
}

async function quotesFor(c: Ctx, api: Api, keys: string[]) {
  const now = Date.now();
  const raw = await api.ohlc(keys, { priority: Priority.LIVE, maxWaitMs: MAX_WAIT_MS });
  // Upstox's OHLC endpoint omits the previous close for indices, which left the Desk tiles with no day change.
  // Fill it from the last completed daily candle (edge-cached per index and day, a handful of keys at most).
  const missing = raw.filter((q) => q.prevClose == null && q.key.includes('_INDEX|')).slice(0, 6);
  if (missing.length) {
    const fills = await Promise.all(
      missing.map(async (q) => {
        try {
          const v = (await cached(c, 6 * 3600, async () => {
            const candles = await api.dailyCandles(q.key, istDate(now - 12 * 86_400_000), istDate(now), { priority: Priority.SELECTED, maxWaitMs: MAX_WAIT_MS });
            const last = candles.at(-1);
            const done = last && isPartialDaily(last.date, now) ? candles.at(-2) : last;
            return { close: done?.close ?? null };
          }, `prevclose:${q.key}:${istDate(now)}`)) as { close: number | null };
          return [q.key, v.close] as const;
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
  // Which trading session these prices are from: the IST date of Upstox's live bar (the most common one across stocks;
  // indices are excluded, they can carry a different stamp). A price fetched after midnight still belongs to the
  // session that just closed, so the fetch time is NOT used. Ignored when it is in the future or over a week old.
  const votes = new Map<string, number>();
  for (const q of raw) {
    const t = q.live?.ts;
    // Only a plausible epoch-ms stamp (within the last 10 days, at most a day ahead) is trusted: a value in another
    // unit would make istDate throw and take the whole quote response down with it.
    if (!q.key.includes('_INDEX|') && typeof t === 'number' && Number.isFinite(t) && t > now - 10 * 86_400_000 && t < now + 86_400_000) {
      const d = istDate(t);
      votes.set(d, (votes.get(d) ?? 0) + 1);
    }
  }
  const top = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const session = top && top <= istDate(now) && top >= istDate(now - 7 * 86_400_000) ? top : undefined;
  return { quotes: session ? quotes.map((q) => ({ ...q, session })) : quotes, asof: now, requested: keys.length, returned: quotes.length, session };
}

market.get('/candles/:key', async (c) => {
  const key = decodeURIComponent(c.req.param('key'));
  if (!KEY_RE.test(key)) return c.json({ error: 'bad_key' }, 400);
  const now = Date.now();
  const days = Math.min(Math.max(Number(c.req.query('days') ?? 400) || 400, 60), 1500);
  try {
    const r = await withApi(c, (api) => cached(c, 600, async () => {
      const candles = await api.dailyCandles(key, istDate(now - days * 86_400_000), istDate(now), { priority: Priority.SELECTED, maxWaitMs: MAX_WAIT_MS });
      const last = candles.at(-1);
      // partialLast is judged when the candles are FETCHED and cached with them: a copy fetched mid-session keeps
      // saying its last bar is unfinished even when it is read after the close. Readers drop it with completedBars.
      return { key, candles, partialLast: !!last && isPartialDaily(last.date, now), asof: now };
    }, undefined, 24 * 3600));
    if (!r) return noCreds(c);
    return c.json(r.value);
  } catch (e) {
    return errorResponse(c, e);
  }
});

/**
 * Corporate actions (dividend / split / bonus ex-dates) for one equity, from Upstox fundamentals. Edge-cached 6 h.
 * Same parsing as the pipeline. Upstox lists no results / board-meeting dates, so `coversResults` stays false.
 */
market.get('/events/:key', async (c) => {
  const key = decodeURIComponent(c.req.param('key'));
  const isin = key.split('|')[1] ?? '';
  if (!KEY_RE.test(key) || !/^IN[A-Z0-9]{10}$/.test(isin)) return c.json({ error: 'bad_key' }, 400);
  const now = Date.now();
  try {
    const r = await withApi(c, (api) => cached(c, 6 * 3600, async (): Promise<EventCheck> => {
      const acts = (await api.corporateActions(isin, { priority: Priority.SELECTED, maxWaitMs: MAX_WAIT_MS })) ?? [];
      const events: StockEvent[] = [];
      for (const a of acts) {
        const raw = a.expiry_date ?? '';
        const date = parseUpstoxDate(raw) ?? (/^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : null);
        if (date) events.push({ kind: eventKindOf(a.name), date, text: `${a.name}${a.ratio ? ` ${a.ratio}` : ''}${a.amount ? ` Rs ${a.amount}` : ''}` });
      }
      return { ok: true, checkedAt: now, events, coversResults: false };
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
    }, undefined, 6 * 3600));
    if (!r) return noCreds(c);
    return c.json(r.value);
  } catch (e) {
    return errorResponse(c, e);
  }
});

/** The wss URL is single-use: issue a fresh one for every connect and never cache it. */
market.get('/feed-url', async (c) => {
  try {
    if (feedLimited(c.req.header('cf-connecting-ip') ?? 'local', Date.now())) return c.json({ error: 'rate_limited', retryAfterSec: 30 }, 429);
    const r = await withApi(c, async (api, source) => ({ url: await api.feedUrl({ maxWaitMs: MAX_WAIT_MS }), source }), feedQueue);
    if (!r) return noCreds(c);
    return c.json(r.value);
  } catch (e) {
    return errorResponse(c, e);
  }
});
