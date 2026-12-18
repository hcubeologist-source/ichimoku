import { useQuery } from '@tanstack/react-query';
import { ApiError, api } from './api';
import { useEffect, useMemo, useState } from 'react';
import { istDate, snapshotStaleness, withPrevClose, type Candle, type Evidence, type ExpectationAccuracy, type NewsItem, type Quote, type RegimeResult, type SnapshotRow, type TradePlan } from '@ichimoku/core';
import { isKeepAlive, useFeedKeys, useLive } from './live';

export type FeedNews = NewsItem & { key: string; sym: string };

export interface SnapshotPayload {
  asof: number;
  rows: SnapshotRow[];
  complete: boolean;
  progress: { done: number; total: number };
  regime?: RegimeResult | null;
  evidence?: { pooled: Evidence; accuracy?: ExpectationAccuracy | null } | null;
  plans?: TradePlan[];
  news?: FeedNews[];
}

/** The scanner is a single precomputed read. 8 s hard deadline, then an explicit error with Retry. */
export const useSnapshot = () =>
  useQuery({
    queryKey: ['snapshot'],
    queryFn: async () => {
      const s = await api<SnapshotPayload>('/api/scanner/snapshot');
      // A malformed or partial payload (no rows) must read as a failed load, not crash every screen that reads the rows.
      if (!s || !Array.isArray(s.rows)) throw new Error('Snapshot payload has no rows');
      return s;
    },
    staleTime: 60_000,
    refetchInterval: (q) => (q.state.data && !q.state.data.complete ? 60_000 : 5 * 60_000),
    retry: (n, e) => n < 1 && !(e instanceof ApiError && e.status === 503),
  });

export interface MarketState {
  open: boolean;
  tokenValid: boolean;
  known: boolean;
}
export function useMarket(): MarketState {
  const q = useQuery({
    queryKey: ['market-status'],
    queryFn: () => api<{ open: boolean }>('/api/market/status'),
    // Open/closed changes a few times a day: one shared check a minute is plenty (and spares Upstox's rate limit).
    refetchInterval: 60_000,
    staleTime: 50_000,
    retry: false,
  });
  const code = q.error instanceof ApiError ? q.error.code : null;
  return { open: !!q.data?.open, tokenValid: code !== 'token_invalid', known: !!q.data };
}

/** Compact all-quotes payload from /api/market/quotes/all: [ltp, prevClose, open, high, low, volume] per key. */
interface AllQuotesWire {
  asof: number;
  /** IST date of the trading session the prices belong to. */
  d?: string;
  keys: string[];
  q: (number | null)[][];
  stale?: boolean;
}

/**
 * Live prices for every stock in the scan and the main indices, in ONE shared request (the worker refreshes it at most
 * every 10 s per edge location for everyone). Every page reads from it, so prices agree everywhere, whole lists can be
 * sorted on live numbers, and Upstox sees a few calls a minute instead of one per page and scroll position.
 */
const QUOTES_CACHE = 'ichimoku-quotes-all';
/** The last good all-quotes payload survives a reload, so a refused or slow request never flips every price and score back to an older session. */
function cachedQuotes(): AllQuotesWire | undefined {
  try {
    const v = JSON.parse(localStorage.getItem(QUOTES_CACHE) ?? 'null') as AllQuotesWire | null;
    // Never a previous session's prices once today's session has started: they would look current (and give a wrong day change).
    return v && Array.isArray(v.keys) && Array.isArray(v.q) && Date.now() - v.asof < 4 * 86_400_000 && (v.d ?? istDate(v.asof)) > istDate(Date.now() - 555 * 60_000 - 86_400_000) ? v : undefined;
  } catch {
    return undefined;
  }
}

export function useAllQuotes(enabled = true) {
  const market = useMarket();
  return useQuery({
    queryKey: ['quotes-all'],
    queryFn: async () => {
      const w = await api<AllQuotesWire>('/api/market/quotes/all', { timeoutMs: 15_000 });
      if (!w.stale && w.keys.length) {
        try {
          localStorage.setItem(QUOTES_CACHE, JSON.stringify(w));
        } catch {
          /* storage full: fine, just no offline copy */
        }
      }
      return w;
    },
    initialData: cachedQuotes,
    initialDataUpdatedAt: () => cachedQuotes()?.asof ?? 0,
    enabled,
    refetchInterval: (query) => {
      const err = query.state.error;
      if (err instanceof ApiError && err.code === 'rate_limited') return Math.max(20_000, (Number(err.detail?.retryAfterSec) || 0) * 1000 + 2_000);
      if (typeof document !== 'undefined' && document.hidden && !isKeepAlive()) return 120_000;
      return market.open ? 20_000 : 5 * 60_000;
    },
    // Alerts keep evaluating in a background tab, every 2 minutes.
    refetchIntervalInBackground: true,
    retry: (n, e) => n < 1 && !(e instanceof ApiError && ['token_invalid', 'no_credentials', 'rate_limited'].includes(e.code)),
    retryDelay: 2000,
    staleTime: 16_000,
    placeholderData: (p) => p,
    select: (a) => {
      const m = new Map<string, Quote>();
      a.keys.forEach((key, i) => {
        const [ltp, pc, o, h, l, v] = a.q[i]!;
        if (!(ltp! > 0)) return;
        m.set(key, { key, ltp: ltp!, prevClose: pc ?? null, change: pc ? ltp! - pc : null, changePct: pc ? ((ltp! - pc) / pc) * 100 : null, open: o ?? null, high: h ?? null, low: l ?? null, volume: v ?? null, ts: a.asof, receivedAt: a.asof, session: a.d });
      });
      return { map: m, asof: a.asof, stale: !!a.stale, session: a.d };
    },
  });
}

/**
 * Live prices for a set of keys: the shared all-quotes feed, the websocket ticks for these keys (newest wins), and a
 * small REST call only for keys outside the scan (a starred stock the pipeline skipped, say).
 */
export function useLiveQuotes(keys: string[], enabled: boolean, opts: { max?: number; background?: boolean } = {}) {
  const wanted = [...new Set(keys)].sort().slice(0, opts.max ?? 2000).join(',');
  // Debounced so a scrolling list does not churn the websocket subscription.
  const [settled, setSettled] = useState(wanted);
  useEffect(() => {
    if (wanted === settled) return;
    const t = setTimeout(() => setSettled(wanted), settled ? 500 : 0);
    return () => clearTimeout(t);
  }, [wanted, settled]);
  const sorted = useMemo(() => (settled ? settled.split(',') : []), [settled]);
  useFeedKeys(sorted.slice(0, 100), enabled);
  const all = useAllQuotes(enabled);
  const snap = useSnapshot();
  const rowOf = useMemo(() => new Map((snap.data?.rows ?? []).map((r) => [r.key, r])), [snap.data]);
  const ws = useLive((s) => s.quotes);
  // Keys outside the shared feed; if the shared feed itself fails, these keys are fetched directly (fallback).
  const missing = useMemo(() => (all.data ? sorted.filter((k) => !all.data!.map.has(k)) : all.isError ? sorted : []).slice(0, 100), [all.data, all.isError, sorted]);
  const extra = useQuery({
    queryKey: ['quotes', missing.join(',')],
    queryFn: () => api<{ quotes: Quote[]; asof: number }>(`/api/market/quotes?keys=${missing.map(encodeURIComponent).join(',')}`),
    enabled: enabled && missing.length > 0,
    refetchInterval: 60_000,
    refetchIntervalInBackground: !!opts.background,
    retry: false,
    staleTime: 30_000,
    placeholderData: (p) => p,
  });
  const data = useMemo(() => {
    if (!enabled) return undefined;
    const m = new Map<string, Quote>();
    for (const k of sorted) {
      const r = all.data?.map.get(k) ?? extra.data?.quotes.find((x) => x.key === k);
      const w = ws[k];
      if (w && (!r || w.receivedAt >= r.receivedAt)) m.set(k, { ...w, open: w.open ?? r?.open ?? null, high: w.high ?? r?.high ?? null, low: w.low ?? r?.low ?? null, volume: Math.max(w.volume ?? 0, r?.volume ?? 0) || null, prevClose: w.prevClose ?? r?.prevClose ?? null });
      else if (r) m.set(k, w?.prevClose && r.prevClose !== w.prevClose ? { ...r, prevClose: w.prevClose, change: r.ltp - w.prevClose, changePct: ((r.ltp - w.prevClose) / w.prevClose) * 100 } : r);
    }
    // An index "moving" more than 40% in a day means a wrong previous close: never show it as a move.
    for (const [k, v] of m) if (v.changePct != null && Math.abs(v.changePct) > 40 && k.includes('_INDEX|')) m.set(k, { ...v, prevClose: null, change: null, changePct: null });
    if (!m.size && !all.data) return undefined;
    for (const [k, v] of m) m.set(k, withPrevClose(v, rowOf.get(k)));
    return { quotes: [...m.values()], asof: Math.max(all.data?.asof ?? 0, ...[...m.values()].map((x) => x.receivedAt)), stale: !!all.data?.stale };
  }, [all.data, extra.data, ws, sorted, enabled, rowOf]);
  const error = all.error ?? extra.error;
  return { data, error, isError: !!error && !data?.quotes.length, isLoading: all.isLoading };
}

/**
 * Every row of the snapshot with its live quote: the one map lists sort on. Websocket ticks are not merged here (the
 * whole list would re-sort on every tick); the 10 s shared feed is the list's clock.
 */
export function useQuoteMap(enabled = true) {
  const all = useAllQuotes(enabled);
  const snap = useSnapshot();
  return useMemo(() => {
    const rows = snap.data?.rows ?? [];
    const m = new Map<string, Quote>();
    if (all.data) for (const r of rows) {
      const q = all.data.map.get(r.key);
      if (q) m.set(r.key, withPrevClose(q, r));
    }
    return { map: m, asof: all.data?.asof ?? null, stale: !!all.data?.stale, error: all.error, loading: all.isLoading };
  }, [all.data, all.error, all.isLoading, snap.data]);
}

/** Upstox News API through the worker: up to 30 stocks, 10-minute edge cache. */
export function useNews(keys: string[], enabled = true) {
  const sorted = [...new Set(keys)].sort().slice(0, 30);
  return useQuery({
    queryKey: ['news', sorted.join(',')],
    queryFn: () => api<{ news: Record<string, NewsItem[]>; asof: number }>(`/api/market/news?keys=${sorted.map(encodeURIComponent).join(',')}`, { timeoutMs: 10_000 }),
    enabled: enabled && sorted.length > 0,
    staleTime: 5 * 60_000,
    refetchInterval: 10 * 60_000,
    retry: false,
  });
}

export interface CandlesPayload {
  key: string;
  candles: Candle[];
  partialLast: boolean;
  asof: number;
}
export const candlesQuery = (key: string, days = 400) => ({
  queryKey: ['candles', key, days],
  queryFn: () => api<CandlesPayload>(`/api/market/candles/${encodeURIComponent(key)}?days=${days}`, { timeoutMs: 12_000 }),
  staleTime: 5 * 60_000,
  // A rate-limit refusal is temporary: wait out what the server asked for and try again by itself (up to 4 times).
  retry: (n: number, e: unknown) => n < 4 && e instanceof ApiError && e.code === 'rate_limited',
  retryDelay: (n: number, e: unknown) => Math.min(30_000, Math.max(4_000, (Number(e instanceof ApiError ? e.detail?.retryAfterSec : 0) || 0) * 1000) + n * 2_000),
});
export const useCandles = (key: string, days = 400) => useQuery(candlesQuery(key, days));

/**
 * Is the daily scores snapshot out of date? Compared with the session it should hold by now (see core
 * `snapshotStaleness`); the provider's own latest session caps it so a holiday never raises a false warning.
 */
export function useDataStatus() {
  const snap = useSnapshot();
  const all = useAllQuotes(!!snap.data);
  return useMemo(() => {
    if (!snap.data) return { known: false as const, stale: false, snapshotDate: null as string | null, expected: '' };
    const date = snap.data.rows.reduce<string | null>((m, r) => (r.date && (!m || r.date > m) ? r.date : m), null);
    const s = snapshotStaleness(date, Date.now(), { quoteSession: all.data?.session });
    return { known: true as const, ...s };
  }, [snap.data, all.data?.session, Math.floor(Date.now() / 60_000)]);
}
