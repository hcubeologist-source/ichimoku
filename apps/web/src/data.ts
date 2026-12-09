import { useQuery } from '@tanstack/react-query';
import { ApiError, api } from './api';
import { useEffect, useMemo, useState } from 'react';
import { withPrevClose, type Candle, type Evidence, type ExpectationAccuracy, type NewsItem, type Quote, type RegimeResult, type SnapshotRow, type TradePlan } from '@ichimoku/core';
import { useFeedKeys, useLive } from './live';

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
    queryFn: () => api<SnapshotPayload>('/api/scanner/snapshot'),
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

/**
 * Live prices: the shared websocket streams ticks for these keys; one REST call (up to 100 symbols) refreshes OHLC and
 * volume and is the fallback when the socket is down (every 10 s, or every 30 s while the socket is streaming).
 * The newer of the two wins for each key, and both pass through the same normaliser.
 */
export function useLiveQuotes(keys: string[], enabled: boolean, opts: { max?: number; background?: boolean } = {}) {
  // The key set follows a virtualised list: debounce it so scrolling does not fire one REST call per row shift
  // (that burst is what tripped Upstox's rate limit). Settles 500 ms after the last change.
  const wanted = [...new Set(keys)].sort().slice(0, opts.max ?? 100).join(',');
  const [settled, setSettled] = useState(wanted);
  useEffect(() => {
    if (wanted === settled) return;
    const t = setTimeout(() => setSettled(wanted), settled ? 500 : 0);
    return () => clearTimeout(t);
  }, [wanted, settled]);
  const sorted = settled ? settled.split(',') : [];
  useFeedKeys(sorted, enabled);
  // Streaming = the socket is open AND ticks arrived recently; an open but silent socket must not slow REST down.
  const wsOpen = useLive((s) => s.status === 'open' && s.lastTick != null && Date.now() - s.lastTick < 15_000);
  const snap = useSnapshot();
  const rowOf = useMemo(() => new Map((snap.data?.rows ?? []).map((r) => [r.key, r])), [snap.data]);
  const ws = useLive((s) => s.quotes);
  const q = useQuery({
    queryKey: ['quotes', sorted.join(',')],
    queryFn: () => api<{ quotes: Quote[]; asof: number }>(`/api/market/quotes?keys=${sorted.map(encodeURIComponent).join(',')}`),
    enabled: enabled && sorted.length > 0,
    refetchInterval: (query) => {
      const err = query.state.error;
      if (err instanceof ApiError && err.code === 'rate_limited') return Math.max(15_000, (Number(err.detail?.retryAfterSec) || 0) * 1000 + 2_000);
      if (typeof document !== 'undefined' && document.hidden) return 60_000;
      // With the websocket streaming, REST only refreshes volume/OHLC. Without it, REST is the live source: the
      // worker edge-caches each key set for 5 s, so every open page shares one Upstox call per 5 s.
      return wsOpen ? 60_000 : 6_000;
    },
    // Alerts keep polling (slowly) in a background tab; the websocket closes there after 60 s.
    refetchIntervalInBackground: !!opts.background,
    // One quick retry for a transient blip; never hammer on rate limits or auth errors.
    retry: (n, e) => n < 1 && !(e instanceof ApiError && ['token_invalid', 'no_credentials', 'rate_limited'].includes(e.code)),
    retryDelay: 1500,
    staleTime: 5_000,
    placeholderData: (p) => p,
  });
  const data = useMemo(() => {
    if (!enabled) return undefined;
    const m = new Map((q.data?.quotes ?? []).map((x) => [x.key, x]));
    for (const k of sorted) {
      const w = ws[k];
      const r = m.get(k);
      if (w && (!r || w.receivedAt >= r.receivedAt)) m.set(k, { ...w, open: w.open ?? r?.open ?? null, high: w.high ?? r?.high ?? null, low: w.low ?? r?.low ?? null, volume: w.volume ?? r?.volume ?? null, prevClose: w.prevClose ?? r?.prevClose ?? null });
      else if (w?.prevClose && r && r.prevClose !== w.prevClose) {
        // The exchange feed's previous close beats a REST fill (REST omits it for indices and the worker estimates it).
        m.set(k, { ...r, prevClose: w.prevClose, change: r.ltp - w.prevClose, changePct: ((r.ltp - w.prevClose) / w.prevClose) * 100 });
      }
    }
    // Guard: an index or stock "moving" more than 40% in a day means a wrong previous close, never show it as a move.
    for (const [k, v] of m) if (v.changePct != null && Math.abs(v.changePct) > 40 && k.includes('_INDEX|')) m.set(k, { ...v, prevClose: null, change: null, changePct: null });
    if (!m.size && !q.data) return undefined;
    for (const [k, v] of m) m.set(k, withPrevClose(v, rowOf.get(k)));
    return { quotes: [...m.values()], asof: Math.max(q.data?.asof ?? 0, ...[...m.values()].map((x) => x.receivedAt)) };
  }, [q.data, ws, sorted.join(','), enabled, rowOf]);
  return { ...q, data, isError: q.isError && !data?.quotes.length };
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
  retry: false as const,
});
export const useCandles = (key: string, days = 400) => useQuery(candlesQuery(key, days));
