/**
 * Thin Upstox REST client. Endpoints and shapes verified against the live docs (Dec 2026):
 *  - Historical Candle V3:  GET /v3/historical-candle/:key/days/1/:to/:from  (days: up to 10y per call)
 *  - OHLC Quotes V3:        GET /v3/market-quote/ohlc?instrument_key=a,b&interval=1d  (500 keys per call)
 *  - Market status:         GET /v2/market/status/:exchange
 *  - Holidays:              GET /v2/market/holidays
 *  - Feed authorize V3:     GET /v3/feed/market-data-feed/authorize  (URL is single-use)
 *  - Corporate actions:     GET /v2/fundamentals/:isin/corporate-actions
 *  - News (Apr 2026):       GET /v2/news?category=instrument_keys&instrument_keys=a,b  (max 30 keys, last 7 days, page_size<=100)
 * Limits: 50/s, 500/min, 2000/30min — enforced by the shared RequestQueue, not here.
 * The 1-year Analytics Token is read-only and works for all of the above without a static IP.
 */
import { HttpError, Priority, RequestQueue, parseUpstoxNews, type Candle, type NewsItem, type PriorityLevel, type RawInstrument, type ChainRow, type ChainSide, type OptionChain } from '@ichimoku/core';

export const BASE = 'https://api.upstox.com';
export const INSTRUMENT_URLS = {
  NSE: 'https://assets.upstox.com/market-quote/instruments/exchange/NSE.json.gz',
  BSE: 'https://assets.upstox.com/market-quote/instruments/exchange/BSE.json.gz',
};

export class TokenInvalidError extends HttpError {
  constructor(message = 'Upstox token invalid or expired') {
    super(401, message);
  }
}

export interface ClientOptions {
  token: string;
  queue?: RequestQueue;
  fetchImpl?: typeof fetch;
  base?: string;
}

export interface CallOptions {
  priority?: PriorityLevel;
  /** Fail fast with RateLimitedError instead of waiting longer than this. */
  maxWaitMs?: number;
}

export interface OhlcQuote {
  key: string;
  ltp: number;
  prevClose: number | null;
  live: { open: number; high: number; low: number; close: number; volume: number; ts: number } | null;
}

interface RawOhlc {
  last_price?: number;
  instrument_token?: string;
  prev_ohlc?: { close?: number };
  live_ohlc?: { open: number; high: number; low: number; close: number; volume?: number; ts: number };
}

const num = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);

/** Upstox candle rows: [iso-ts, o, h, l, c, v, oi], newest first. Returns ascending completed-or-partial bars. */
export function parseCandles(rows: unknown): Candle[] {
  if (!Array.isArray(rows)) return [];
  const out: Candle[] = [];
  for (const r of rows) {
    if (!Array.isArray(r) || typeof r[0] !== 'string') continue;
    const [o, h, l, c, v] = [num(r[1]), num(r[2]), num(r[3]), num(r[4]), num(r[5])];
    if (o === null || h === null || l === null || c === null || c <= 0) continue;
    out.push({ date: r[0].slice(0, 10), open: o, high: h, low: l, close: c, volume: v ?? 0 });
  }
  out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  return out;
}

/** OHLC V3 response is keyed "SEGMENT:SYMBOL", not by instrument_key; use instrument_token inside each entry. */
export function parseOhlc(data: unknown): OhlcQuote[] {
  if (!data || typeof data !== 'object') return [];
  const out: OhlcQuote[] = [];
  for (const [k, v] of Object.entries(data as Record<string, RawOhlc>)) {
    const ltp = num(v?.last_price);
    if (ltp === null || ltp <= 0) continue;
    const live = v?.live_ohlc;
    out.push({
      key: typeof v?.instrument_token === 'string' ? v.instrument_token : k,
      ltp,
      prevClose: num(v?.prev_ohlc?.close),
      live: live ? { open: live.open, high: live.high, low: live.low, close: live.close, volume: live.volume ?? 0, ts: live.ts } : null,
    });
  }
  return out;
}

type RawSide = { instrument_key?: string; market_data?: Record<string, unknown>; option_greeks?: Record<string, unknown> } | null | undefined;
const side = (x: RawSide): ChainSide | null => {
  if (!x?.instrument_key) return null;
  const m = x.market_data ?? {};
  const g = x.option_greeks ?? {};
  return { key: x.instrument_key, ltp: num(m.ltp), bid: num(m.bid_price), ask: num(m.ask_price), oi: num(m.oi), volume: num(m.volume), iv: num(g.iv), delta: num(g.delta), theta: num(g.theta), pop: num(g.pop) };
};

/** Upstox /v2/option/chain: one entry per strike with call_options / put_options (market_data, option_greeks). */
export function parseOptionChain(data: unknown, key: string, expiry: string, now: number): OptionChain {
  const rows: ChainRow[] = [];
  let spot: number | null = null;
  let pcr: number | null = null;
  for (const r of Array.isArray(data) ? (data as Record<string, unknown>[]) : []) {
    const strike = num(r.strike_price);
    if (strike === null) continue;
    spot ??= num(r.underlying_spot_price);
    rows.push({ strike, ce: side(r.call_options as RawSide), pe: side(r.put_options as RawSide) });
  }
  rows.sort((a, b) => a.strike - b.strike);
  if (spot != null) {
    const near = rows.filter((x) => Math.abs(x.strike / spot! - 1) <= 0.15);
    const oi = (s: 'ce' | 'pe') => near.reduce((t, x) => t + (x[s]?.oi ?? 0), 0);
    pcr = oi('ce') > 0 ? Math.round((oi('pe') / oi('ce')) * 100) / 100 : null;
  }
  return { key, expiry, spot, pcr, rows, asof: now };
}

export class UpstoxClient {
  readonly queue: RequestQueue;
  private f: typeof fetch;
  private base: string;
  constructor(private o: ClientOptions) {
    this.queue = o.queue ?? new RequestQueue();
    this.f = o.fetchImpl ?? ((...a) => fetch(...a));
    this.base = o.base ?? BASE;
  }

  private get<T>(path: string, label: string, c: CallOptions = {}): Promise<T> {
    return this.queue.enqueue(
      async (signal) => {
        const res = await this.f(this.base + path, {
          signal,
          headers: { Accept: 'application/json', Authorization: `Bearer ${this.o.token}` },
        });
        if (res.status === 401 || res.status === 403) throw new TokenInvalidError();
        if (!res.ok) {
          const ra = Number(res.headers.get('retry-after'));
          throw new HttpError(res.status, `${label} ${res.status}`, Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined);
        }
        const j = (await res.json()) as { status?: string; data?: T };
        if (j.status && j.status !== 'success') throw new HttpError(502, `${label}: ${j.status}`);
        return j.data as T;
      },
      { priority: c.priority ?? Priority.SELECTED, label, maxWaitMs: c.maxWaitMs },
    );
  }

  async dailyCandles(key: string, from: string, to: string, c?: CallOptions): Promise<Candle[]> {
    const d = await this.get<{ candles: unknown }>(
      `/v3/historical-candle/${encodeURIComponent(key)}/days/1/${to}/${from}`,
      `candles ${key}`,
      c,
    );
    return parseCandles(d?.candles);
  }

  /** Up to 500 keys per call; one queue slot regardless of size. */
  async ohlc(keys: string[], c?: CallOptions): Promise<OhlcQuote[]> {
    if (keys.length === 0) return [];
    if (keys.length > 500) throw new RangeError('max 500 instrument keys per call');
    const d = await this.get<unknown>(
      `/v3/market-quote/ohlc?instrument_key=${keys.map(encodeURIComponent).join(',')}&interval=1d`,
      'ohlc',
      { priority: Priority.LIVE, ...c },
    );
    return parseOhlc(d);
  }

  async marketStatus(exchange: 'NSE' | 'BSE' = 'NSE', c?: CallOptions) {
    const d = await this.get<{ status: string; last_updated: number }>(`/v2/market/status/${exchange}`, 'market-status', { priority: Priority.LIVE, ...c });
    return { status: d.status, lastUpdated: d.last_updated };
  }

  holidays(c?: CallOptions) {
    return this.get<{ date: string; description: string; holiday_type: string; closed_exchanges: string[]; open_exchanges: { exchange: string; start_time: number; end_time: number }[] }[]>(
      '/v2/market/holidays',
      'holidays',
      c,
    );
  }

  /** Single-use wss URL: issue a fresh one for every (re)connect. */
  async feedUrl(c?: CallOptions): Promise<string> {
    const d = await this.get<{ authorized_redirect_uri: string }>('/v3/feed/market-data-feed/authorize', 'feed-authorize', { priority: Priority.LIVE, ...c });
    return d.authorized_redirect_uri;
  }

  /** Up to 30 instrument keys per call (UDAPI1193 above that). Returns news per key; keys with no news map to []. */
  async news(keys: string[], now: number, c?: CallOptions): Promise<Map<string, NewsItem[]>> {
    if (keys.length === 0) return new Map();
    if (keys.length > 30) throw new RangeError('max 30 instrument keys per news call');
    const d = await this.get<unknown>(
      `/v2/news?category=instrument_keys&instrument_keys=${keys.map(encodeURIComponent).join(',')}&page_number=1&page_size=100`,
      'news',
      { priority: Priority.SELECTED, ...c },
    );
    const m = parseUpstoxNews(d, now);
    for (const k of keys) if (!m.has(k)) m.set(k, []);
    return m;
  }

  /** Option chain for one underlying and expiry (YYYY-MM-DD): every strike with both sides' price, OI and greeks. */
  async optionChain(key: string, expiry: string, c?: CallOptions): Promise<OptionChain> {
    const d = await this.get<unknown>(`/v2/option/chain?instrument_key=${encodeURIComponent(key)}&expiry_date=${expiry}`, `chain ${key}`, { priority: Priority.SELECTED, ...c });
    return parseOptionChain(d, key, expiry, Date.now());
  }

  corporateActions(isin: string, c?: CallOptions) {
    return this.get<{ name: string; expiry_date: string; ratio: string | null; amount: number | null }[]>(
      `/v2/fundamentals/${encodeURIComponent(isin)}/corporate-actions`,
      `corp-actions ${isin}`,
      { priority: Priority.BACKFILL, ...c },
    );
  }
}

/** Download + gunzip an instrument master. Node/pipeline only: parsing ~25 MB JSON is far beyond a free Worker's CPU budget. */
export async function fetchInstrumentMaster(exchange: 'NSE' | 'BSE', fetchImpl: typeof fetch = fetch): Promise<RawInstrument[]> {
  const res = await fetchImpl(INSTRUMENT_URLS[exchange]);
  if (!res.ok || !res.body) throw new HttpError(res.status, `instrument master ${exchange}`);
  const text = await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).text();
  return JSON.parse(text) as RawInstrument[];
}

/** 03:30 IST next occurrence, in epoch ms: the documented expiry of every daily OAuth access token. */
export function nextTokenExpiry(now: number): number {
  const d = new Date(now);
  const c = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), 22, 0, 0); // 22:00 UTC == 03:30 IST next day
  return c > now ? c : c + 86_400_000;
}
