import { useQuery } from '@tanstack/react-query';
import { ApiError, api } from './api';
import type { Candle, Evidence, Quote, RegimeResult, SnapshotRow, TradePlan } from '@ichimoku/core';

export interface SnapshotPayload {
  asof: number;
  rows: SnapshotRow[];
  complete: boolean;
  progress: { done: number; total: number };
  regime?: RegimeResult | null;
  evidence?: { pooled: Evidence } | null;
  plans?: TradePlan[];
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
    refetchInterval: 30_000,
    retry: false,
  });
  const code = q.error instanceof ApiError ? q.error.code : null;
  return { open: !!q.data?.open, tokenValid: code !== 'token_invalid', known: !!q.data };
}

/** One REST call for up to 100 visible symbols every 10 s; the snapshot itself is never recomputed. */
export function useLiveQuotes(keys: string[], enabled: boolean) {
  const sorted = [...keys].sort().slice(0, 100);
  return useQuery({
    queryKey: ['quotes', sorted.join(',')],
    queryFn: () => api<{ quotes: Quote[]; asof: number }>(`/api/market/quotes?keys=${sorted.map(encodeURIComponent).join(',')}`),
    enabled: enabled && sorted.length > 0,
    refetchInterval: 10_000,
    refetchIntervalInBackground: false,
    retry: false,
    staleTime: 5_000,
    placeholderData: (p) => p,
  });
}

export interface CandlesPayload {
  key: string;
  candles: Candle[];
  partialLast: boolean;
  asof: number;
}
export const useCandles = (key: string) =>
  useQuery({ queryKey: ['candles', key], queryFn: () => api<CandlesPayload>(`/api/market/candles/${encodeURIComponent(key)}`, { timeoutMs: 10_000 }), staleTime: 5 * 60_000, retry: false });
