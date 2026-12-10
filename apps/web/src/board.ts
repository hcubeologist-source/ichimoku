import { useMemo } from 'react';
import { isFund, stubRow, toBoardRow } from '@ichimoku/core';
import { useLiveQuotes, useMarket, useQuoteMap, useSnapshot } from './data';
import { useUI } from './store';

export { BULLISH_BANDS, candidates, sessionFraction, toBoardRow, type BoardRow } from '@ichimoku/core';

/**
 * The live board: every liquid stock in the scan (from the shared all-quotes feed) plus the watchlist (which may hold
 * stocks outside the scan). Used by the Desk and the alert engine, so both see the same numbers.
 */
export function useBoard(opts: { background?: boolean } = {}) {
  const snap = useSnapshot();
  const market = useMarket();
  const watchlist = useUI((s) => s.watchlist);
  const watchMeta = useUI((s) => s.watchMeta);
  const rows = snap.data?.rows;
  const enabled = market.tokenValid && !!rows;
  const all = useQuoteMap(enabled);
  const live = useLiveQuotes(watchlist, enabled, { background: opts.background });
  const byKey = useMemo(() => new Map((rows ?? []).map((r) => [r.key, r])), [rows]);
  const board = useMemo(() => {
    const qm = new Map((live.data?.quotes ?? []).map((q) => [q.key, q]));
    // A starred stock missing from today's snapshot (skipped for liquidity, or a partial run) still shows, from live data.
    const watch = watchlist.map((k) => toBoardRow(byKey.get(k) ?? stubRow(k, watchMeta[k], qm.get(k)), qm.get(k) ?? all.map.get(k), watchMeta[k]));
    const universe = (rows ?? []).filter((r) => r.liq !== 'POOR' && !isFund(r)).map((r) => toBoardRow(r, all.map.get(r.key), watchMeta[r.key]));
    return { watch, universe };
  }, [live.data, all.map, byKey, rows, watchlist, watchMeta]);
  return { ...board, live, market, snap, asof: all.asof ?? live.data?.asof ?? null, stale: all.stale, quoteError: all.error };
}
