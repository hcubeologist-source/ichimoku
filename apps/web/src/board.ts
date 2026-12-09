import { useMemo } from 'react';
import { candidates, stubRow, toBoardRow } from '@ichimoku/core';
import { useLiveQuotes, useMarket, useSnapshot } from './data';
import { useUI } from './store';

export { BULLISH_BANDS, candidates, sessionFraction, toBoardRow, type BoardRow } from '@ichimoku/core';

/**
 * The live board: watchlist plus the top bullish candidates, one REST call (and the shared websocket).
 * Used by the Desk and the alert engine with the same key set, so they share one query.
 */
export function useBoard(opts: { background?: boolean } = {}) {
  const snap = useSnapshot();
  const market = useMarket();
  const watchlist = useUI((s) => s.watchlist);
  const watchMeta = useUI((s) => s.watchMeta);
  const rows = snap.data?.rows;
  const { cands, keys, byKey } = useMemo(() => {
    const all = rows ?? [];
    const byKey = new Map(all.map((r) => [r.key, r]));
    const cands = candidates(all, 120);
    const keys = [...new Set([...watchlist, ...cands.map((r) => r.key)])].slice(0, 150);
    return { cands, keys, byKey };
  }, [rows, watchlist]);
  const live = useLiveQuotes(keys, market.tokenValid && !!rows, { max: 150, background: opts.background });
  const board = useMemo(() => {
    const qm = new Map((live.data?.quotes ?? []).map((q) => [q.key, q]));
    // A starred stock missing from today's snapshot (skipped for liquidity, or a partial run) still shows, from live data.
    const watch = watchlist.map((k) => toBoardRow(byKey.get(k) ?? stubRow(k, watchMeta[k], qm.get(k)), qm.get(k), watchMeta[k]));
    const universe = cands.map((r) => toBoardRow(r, qm.get(r.key), watchMeta[r.key]));
    return { watch, universe };
  }, [live.data, cands, byKey, watchlist, watchMeta]);
  return { ...board, live, market, snap, asof: live.data?.asof ?? null };
}
