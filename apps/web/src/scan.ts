import type { SnapshotRow } from '@ichimoku/core';
import { BAND_ORDER } from './format';
import type { Filters } from './store';

export type Item = { type: 'header'; band: string; count: number } | { type: 'row'; row: SnapshotRow };

const BULLISH = ['STRONG_BULLISH', 'BULLISH_WATCHLIST', 'BUILDING_BULLISH'];

const sorters: Record<Filters['sort'], (a: SnapshotRow, b: SnapshotRow) => number> = {
  rank: (a, b) => b.rank - a.rank || b.score - a.score || b.turnoverCr - a.turnoverCr,
  score: (a, b) => b.score - a.score || b.rank - a.rank,
  kijun: (a, b) => (a.kijunPct < 0 ? 99 : a.kijunPct) - (b.kijunPct < 0 ? 99 : b.kijunPct),
  rvol: (a, b) => b.rvol - a.rvol,
  turnover: (a, b) => b.turnoverCr - a.turnoverCr,
  since: (a, b) => (b.age ? b.moveSince : -999) - (a.age ? a.moveSince : -999),
  expected: (a, b) => (b.exp?.g ?? -999) - (a.exp?.g ?? -999) || b.rank - a.rank,
};

/** Filter, group by Ichimoku band (strongest first) and sort by relevance inside each group. */
export function buildItems(rows: readonly SnapshotRow[], f: Filters, watchlist: readonly string[]): Item[] {
  const q = f.search.trim().toLowerCase();
  const bands = new Set(f.bands.length ? f.bands : BULLISH);
  const watch = new Set(watchlist);
  const kept = rows.filter(
    (r) =>
      (f.watchlistOnly ? watch.has(r.key) : bands.has(r.band)) &&
      (f.exchange === 'ALL' || r.ex === f.exchange) &&
      (f.liq.length === 0 || f.liq.includes(r.liq)) &&
      (!f.confirmedOnly || r.conf === 1) &&
      (!f.fresh || (r.age > 0 && r.age <= 5)) &&
      (!f.volSurge || r.rvol > 1.5) &&
      (!f.nearKijun || (r.kijunPct >= 0 && r.kijunPct <= 2)) &&
      (!q || r.sym.toLowerCase().includes(q) || r.name.toLowerCase().includes(q)),
  );
  const out: Item[] = [];
  for (const band of BAND_ORDER) {
    const g = kept.filter((r) => r.band === band).sort(sorters[f.sort]);
    if (!g.length) continue;
    out.push({ type: 'header', band, count: g.length });
    for (const row of g) out.push({ type: 'row', row });
  }
  return out;
}
