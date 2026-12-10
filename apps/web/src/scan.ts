import { bestSetupOrder, setupMetrics, type SetupMetrics, type SnapshotRow } from '@ichimoku/core';
import { BAND_ORDER } from './format';
import type { Filters } from './store';

export type Item = { type: 'header'; band: string; count: number } | { type: 'row'; row: SnapshotRow; m: SetupMetrics };

const BULLISH = ['STRONG_BULLISH', 'BULLISH_WATCHLIST', 'BUILDING_BULLISH'];

type R = { row: SnapshotRow; m: SetupMetrics };
const sorters: Record<Filters['sort'], (a: R, b: R) => number> = {
  best: (a, b) => bestSetupOrder({ score: a.row.score, m: a.m, rank: a.row.rank }, { score: b.row.score, m: b.m, rank: b.row.rank }),
  score: (a, b) => b.row.score - a.row.score || b.row.rank - a.row.rank,
  upside: (a, b) => (b.m.upside ?? -999) - (a.m.upside ?? -999) || b.row.rank - a.row.rank,
  rr: (a, b) => (b.m.rr ?? -999) - (a.m.rr ?? -999) || b.row.rank - a.row.rank,
  win: (a, b) => (b.m.win ?? -1) - (a.m.win ?? -1) || b.row.rank - a.row.rank,
  since: (a, b) => (b.row.age ? b.row.moveSince : -999) - (a.row.age ? a.row.moveSince : -999),
  turnover: (a, b) => b.row.turnoverCr - a.row.turnoverCr,
};

/** Tradable now: confirmed on two closes, score 6+, liquidity not poor, not chasing (at most 6% above Kijun). */
export const isBestSetup = (r: SnapshotRow) => r.conf === 1 && r.score >= 6 && r.liq !== 'POOR' && r.kijunPct >= 0 && r.kijunPct <= 6;

/** Filter, group by Ichimoku band (strongest first) and sort inside each group. */
export function buildItems(rows: readonly SnapshotRow[], f: Filters, watchlist: readonly string[], planStops?: ReadonlyMap<string, number>): Item[] {
  const q = f.search.trim().toLowerCase();
  const bands = new Set(f.bands.length ? f.bands : BULLISH);
  const watch = new Set(watchlist);
  const kept = rows.filter(
    (r) =>
      (f.watchlistOnly ? watch.has(r.key) : bands.has(r.band)) &&
      (f.exchange === 'ALL' || r.ex === f.exchange) &&
      (!f.best || f.watchlistOnly || !!q || isBestSetup(r)) &&
      (!f.fresh || (r.age > 0 && r.age <= 5)) &&
      (!f.nearKijun || (r.kijunPct >= 0 && r.kijunPct <= 2)) &&
      (!q || r.sym.toLowerCase().includes(q) || r.name.toLowerCase().includes(q)),
  );
  const sort = sorters[f.sort] ?? sorters.best;
  const out: Item[] = [];
  for (const band of BAND_ORDER) {
    const g = kept.filter((r) => r.band === band).map((row) => ({ row, m: setupMetrics(row, { stopPct: planStops?.get(row.key) }) })).sort(sort);
    if (!g.length) continue;
    out.push({ type: 'header', band, count: g.length });
    for (const x of g) out.push({ type: 'row', ...x });
  }
  return out;
}
