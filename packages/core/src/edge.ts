/**
 * Trade odds: how often this kind of setup reached +5% before its stop, and what it earned net of costs.
 * A single stock rarely has enough history to stand alone (often 5-15 signals), so its record is shrunk towards
 * the pooled record of every stock (empirical-Bayes style, prior weight K trades). This is a historical
 * frequency for the SAME rule, not a promise; it is shown with its sample size.
 */
import type { Evidence } from './backtest';
import type { TradePlan } from './tradeplan';

export const EDGE_PRIOR_K = 20;

export interface Edge {
  /** Shrunk probability of reaching T1 (+5%) before the stop within the holding window. */
  pT1: number | null;
  /** Shrunk mean net return per trade, %. */
  evPct: number | null;
  /**
   * Expected gain from this stock: how far it typically ran (best high vs entry, before stop or time exit) after
   * its past signals, shrunk towards the pooled figure. Null until the stock's own run-up history is known.
   */
  gainPct: number | null;
  /** Sessions after entry by which that best high typically came (same blending). */
  gainDays: number | null;
  /** Trades behind the number: this stock's own and the pooled count. */
  nStock: number;
  nPooled: number;
  /** 'stock+pooled' when the stock has its own history, 'pooled' otherwise, 'none' when evidence is missing. */
  basis: 'stock+pooled' | 'pooled' | 'none';
  confidence: 'LOW' | 'MEDIUM' | 'HIGH';
}

export function edgeOf(plan: Pick<TradePlan, 'stockEvidence'>, pooled: Evidence | null | undefined, k = EDGE_PRIOR_K): Edge {
  const s = plan.stockEvidence;
  if (!pooled || pooled.all.n === 0) {
    if (!s || s.n === 0) return { pT1: null, evPct: null, gainPct: null, gainDays: null, nStock: 0, nPooled: 0, basis: 'none', confidence: 'LOW' };
    return { pT1: s.hit5, evPct: s.expectancyPct, gainPct: s.mfePct ?? null, gainDays: s.mfeDays ?? null, nStock: s.n, nPooled: 0, basis: 'stock+pooled', confidence: s.n >= 30 ? 'MEDIUM' : 'LOW' };
  }
  const p0 = pooled.all.hit[5] ?? 0;
  const e0 = pooled.all.expectancyPct;
  const n = s?.n ?? 0;
  const pT1 = n ? (s!.hit5 * n + p0 * k) / (n + k) : p0;
  const evPct = n ? (s!.expectancyPct * n + e0 * k) / (n + k) : e0;
  const g0 = pooled.all.avgMfePct;
  const gainPct = n && s!.mfePct != null ? (s!.mfePct * n + g0 * k) / (n + k) : null;
  const d0 = pooled.all.avgMfeDays;
  const gainDays = gainPct != null && s!.mfeDays != null ? (d0 != null ? (s!.mfeDays * n + d0 * k) / (n + k) : s!.mfeDays) : null;
  const confidence = !pooled.sufficient ? 'LOW' : n >= 15 ? 'HIGH' : n >= 5 ? 'MEDIUM' : 'LOW';
  return { pT1, evPct, gainPct, gainDays, nStock: n, nPooled: pooled.all.n, basis: n ? 'stock+pooled' : 'pooled', confidence };
}

/**
 * Order for "best odds": verdict first (BUY SETUP before WATCH), then expected net return, then probability,
 * then relevance. Never promotes a WATCH above a BUY SETUP: the gates still decide what is tradable.
 */
export function rankByEdge<T extends Pick<TradePlan, 'stockEvidence' | 'rank' | 'rrNet'>>(plans: readonly T[], pooled: Evidence | null | undefined, verdictOf: (p: T) => string): (T & { edge: Edge })[] {
  const order: Record<string, number> = { BUY_SETUP: 0, WATCH: 1, NO_TRADE: 2 };
  return plans
    .map((p) => ({ ...p, edge: edgeOf(p, pooled) }))
    .sort((a, b) =>
      (order[verdictOf(a)] ?? 3) - (order[verdictOf(b)] ?? 3) ||
      (b.edge.evPct ?? -99) - (a.edge.evPct ?? -99) ||
      (b.edge.pT1 ?? 0) - (a.edge.pT1 ?? 0) ||
      b.rank - a.rank,
    );
}
