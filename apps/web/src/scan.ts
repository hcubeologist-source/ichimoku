/**
 * Scanner model: one row per stock with every number the table shows, computed once from the snapshot row and its
 * live quote through the same core functions the MCP tools use. The table sorts on exactly these values, so what you
 * see is what is sorted (the old list sorted on the last close while showing live numbers, and grouped by band).
 */
import {
  dirOf, isFund, liveStage, relevance, rvolOf, setupMetrics, shortStopOf, sizeTiers, STAGE_ORDER, toBoardRow,
  type BoardRow, type Dir, type MomentumStart, type Quote, type RankPart, type SetupMetrics, type Size, type SnapshotRow, type Stage,
} from '@ichimoku/core';
import { sortBy, type SortDir } from './table';

export interface ScanRow {
  r: SnapshotRow;
  q?: Quote;
  b: BoardRow;
  /** Score shown (live during the session, else the last close), in points. */
  score: number;
  closeScore: number;
  live: boolean;
  dir: Dir;
  stage: Stage;
  stageLive: boolean;
  stageWhy: string;
  start: MomentumStart | null;
  size: Size;
  fund: boolean;
  /** Score change over 5 sessions (live score for today during the session). */
  d5: number | null;
  rvol: number | null;
  rvolLive: boolean;
  today: number | null;
  /** Metrics in the row's own direction (a bearish row: fall, stop above). */
  m: SetupMetrics;
  rank: number;
  rankParts: RankPart[];
}

const shortMetrics = (r: SnapshotRow, price: number): SetupMetrics => {
  const e = r.expS;
  const risk = shortStopOf(r, price)?.pct ?? null;
  const upside = e ? e.g : null;
  return { upside, days: e ? Math.max(1, Math.round(e.d)) : null, risk, rr: upside != null && risk ? Math.round((upside / risk) * 100) / 100 : null, win: e ? e.p : null, n: e?.n ?? 0 };
};

export function buildScan(rows: readonly SnapshotRow[], quotes: ReadonlyMap<string, Quote>, planStops?: ReadonlyMap<string, number>): ScanRow[] {
  const sizes = sizeTiers(rows);
  return rows.map((r) => {
    const q = quotes.get(r.key);
    const b = toBoardRow(r, q, undefined);
    const st = liveStage(b);
    const rv = rvolOf(r, q);
    const dir = st.live ? st.dir : dirOf(b.score);
    const kijunPct = b.now?.kijunPct ?? r.kijunPct;
    const rel = relevance({ ...r, score: b.score, rvol: rv.rvol ?? r.rvol, kijunPct });
    const m = dir < 0 ? shortMetrics(r, b.ltp) : setupMetrics(r, { price: b.ltp, stopPct: planStops?.get(r.key) });
    return {
      r, q, b, score: b.score, closeScore: r.score, live: !!b.now, dir, stage: st.stage, stageLive: st.live, stageWhy: st.why, start: st.start,
      size: sizes.get(r.key) ?? 'SMALL', fund: isFund(r),
      d5: r.hist?.length ? Math.round((b.score - r.hist[0]!) * 2) / 2 : null,
      rvol: rv.rvol, rvolLive: rv.basis === 'today_projected', today: b.dayPct, m, rank: rel.total, rankParts: rel.parts,
    };
  });
}

export type Trend = 'bull' | 'bear' | 'all';
export type StageFilter = 'all' | 'STARTING' | 'FRESH' | 'PULLBACK' | 'TRENDING' | 'BUILDING' | 'EXTENDED';
export type SizeFilter = 'all' | Size;

export interface ScanFilters {
  search: string;
  trend: Trend;
  stage: StageFilter;
  size: SizeFilter;
  confirmed: boolean;
  fno: boolean;
  watchlistOnly: boolean;
  /** Hide poor liquidity and ETFs/funds. */
  liquidOnly: boolean;
}

/** Everything except the stage filter (the stage chips show counts over this set). */
export function baseFilter(x: ScanRow, f: ScanFilters, watch: ReadonlySet<string>): boolean {
  const q = f.search.trim().toLowerCase();
  if (q) return x.r.sym.toLowerCase().includes(q) || x.r.name.toLowerCase().includes(q);
  if (f.watchlistOnly) return watch.has(x.r.key);
  if (f.trend === 'bull' && x.dir !== 1) return false;
  if (f.trend === 'bear' && x.dir !== -1) return false;
  if (f.size !== 'all' && x.size !== f.size) return false;
  if (f.confirmed && x.r.conf !== x.dir) return false;
  if (f.fno && !x.r.fo) return false;
  if (f.liquidOnly && (x.r.liq === 'POOR' || x.fund)) return false;
  return true;
}

export const stageMatch = (x: ScanRow, s: StageFilter) => s === 'all' || x.stage === s;

export type ScanSort = 'stock' | 'price' | 'today' | 'score' | 'stage' | 'mom' | 'vol' | 'upside' | 'risk' | 'rr' | 'win' | 'rank';
export const SCAN_SORTS: Record<ScanSort, string> = {
  rank: 'Score (0-100)', score: 'Ichimoku score', stage: 'Stage (early first)', mom: 'Momentum 5d', vol: 'Volume', today: 'Today %', upside: 'Upside', risk: 'Risk', rr: 'Reward : risk', win: 'Win chance', stock: 'Most traded', price: 'Price',
};

/**
 * Sort value per column. Direction-aware where it matters: in the bearish view a score of -7 is the strongest, so
 * "high to low" means strongest first in both views. Stage: earliest first is "high". Risk: "high to low" = most risk
 * first (click again for the safest).
 */
export function sortValue(x: ScanRow, k: ScanSort, trend: Trend): number | null {
  const s = trend === 'bear' ? -1 : 1;
  switch (k) {
    case 'stock': return x.r.turnoverCr;
    case 'price': return x.b.ltp;
    case 'today': return x.today;
    case 'score': return s * x.score;
    case 'stage': return -(STAGE_ORDER[x.stage] * 100) + (x.stageLive ? 50 : 0) + (x.start?.strength ?? 0) - (x.r.age || 0) / 10;
    case 'mom': return x.d5 == null ? null : s * x.d5;
    case 'vol': return x.rvol;
    case 'upside': return x.m.upside;
    case 'risk': return x.m.risk;
    case 'rr': return x.m.rr;
    case 'win': return x.m.win;
    case 'rank': return trend === 'bear' ? Math.abs(x.score) * 10 + (x.r.conf === -1 ? 20 : 0) : x.rank;
  }
}

export function sortScan(rows: readonly ScanRow[], k: ScanSort, dir: SortDir, trend: Trend): ScanRow[] {
  const tie = (a: ScanRow, b: ScanRow) => b.rank - a.rank || b.r.turnoverCr - a.r.turnoverCr;
  return sortBy(rows, (x) => sortValue(x, k, trend), dir, tie);
}
