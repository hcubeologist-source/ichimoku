/**
 * The handful of numbers a swing investor needs per stock, computed the same way on the Scanner, the Desk and for
 * AI agents (MCP): upside, by when, risk to the stop, reward per unit of risk, and how often it worked before.
 *
 * - Upside: how far this stock typically ran after its own past signals (best high vs entry), shrunk towards all
 *   stocks so three lucky trades do not show +25%. An average of best highs, not a target that will be hit.
 * - Risk: distance to the stop the trade plans use (just under Kijun, or 1.75 ATR, whichever is tighter). The plan's
 *   own stop (which also looks at the last swing low) is used when a plan exists. Never less than one ATR (a normal
 *   day's range, and at least 1%): a stop closer than that is hit by noise, and would show absurd ratios like 20x.
 * - Reward:Risk: upside / risk. Below 1 the stop is further away than the typical gain.
 * - Win chance: share of past signals that reached +5% before the stop.
 */
import type { SnapshotRow } from './snapshot';

export interface SetupMetrics {
  /** Expected best gain %, or null without history. */
  upside: number | null;
  /** Sessions after entry by which that gain typically came. */
  days: number | null;
  /** % from price to the stop. */
  risk: number | null;
  /** upside / risk. */
  rr: number | null;
  /** 0-1: reached +5% before the stop in past signals. */
  win: number | null;
  /** This stock's own past signals behind the numbers. */
  n: number;
}

const ATR_MULT = 1.75;

/** % from `price` to the plan-style stop: max(Kijun - 0.3%, price - 1.75 ATR), so the tighter of the two. */
export function riskPctOf(row: Pick<SnapshotRow, 'close' | 'kijunPct' | 'atrPct'>, price = row.close): number | null {
  if (!(price > 0) || !(row.close > 0)) return null;
  const kijun = row.close / (1 + row.kijunPct / 100);
  const atr = (row.atrPct / 100) * row.close;
  const cands = [kijun * 0.997, price - ATR_MULT * atr].filter((s) => Number.isFinite(s) && s > 0 && s < price);
  const stop = cands.length ? Math.max(...cands) : price - ATR_MULT * atr;
  const r = ((price - stop) / price) * 100;
  return Number.isFinite(r) && r > 0 ? Math.round(Math.max(r, minRisk(row)) * 10) / 10 : null;
}

const minRisk = (row: Pick<SnapshotRow, 'atrPct'>) => Math.max(1, row.atrPct || 0);

export function setupMetrics(row: SnapshotRow, opts: { price?: number | null; stopPct?: number | null } = {}): SetupMetrics {
  const e = row.exp;
  const risk = opts.stopPct != null && opts.stopPct > 0 ? Math.round(Math.max(opts.stopPct, minRisk(row)) * 10) / 10 : riskPctOf(row, opts.price ?? row.close);
  const upside = e ? e.g : null;
  const rr = upside != null && risk ? Math.round((upside / risk) * 100) / 100 : null;
  return { upside, days: e ? Math.max(1, Math.round(e.d)) : null, risk, rr, win: e ? e.p : null, n: e?.n ?? 0 };
}

/** Reward per unit of risk, weighted by how often the setup worked on this stock: rr x win. Null without history. */
export const setupStrength = (m: SetupMetrics): number | null => (m.rr != null && m.win != null ? Math.round(m.rr * m.win * 100) / 100 : null);

/**
 * "Best setups" order: higher Ichimoku score first (in whole points), then reward:risk weighted by win chance, so a
 * stock whose setups rarely worked (a liquid-fund ETF with a tiny range, say) cannot lead on a big ratio alone.
 */
export function bestSetupOrder(a: { score: number; m: SetupMetrics; rank: number }, b: { score: number; m: SetupMetrics; rank: number }): number {
  return Math.floor(b.score) - Math.floor(a.score) || (setupStrength(b.m) ?? -1) - (setupStrength(a.m) ?? -1) || b.rank - a.rank;
}
