import { analyse, type Band } from './ichimoku';
import { atr, range52, relativeVolume } from './indicators';
import type { Instrument } from './instruments';
import { liveLevels, type LiveLevels } from './livescore';
import type { FoInfo } from './fno';
import type { Expectation } from './expectation';
import type { Candle } from './types';
import { displayScore, hasHalfPoint } from './stockview';

export type Liquidity = 'GOOD' | 'OKAY' | 'POOR';

/** Average daily traded value (close x volume, 20 sessions), in rupees. */
export function avgTurnover(candles: readonly Candle[], p = 20): number {
  const w = candles.slice(-p);
  return w.length ? w.reduce((s, c) => s + c.close * c.volume, 0) / w.length : 0;
}

const CRORE = 1e7;
/** Good above Rs 20 crore, Okay Rs 5-20 crore, Poor below Rs 5 crore. Poor always blocks. */
export const liquidityOf = (turnover: number): Liquidity => (turnover >= 20 * CRORE ? 'GOOD' : turnover >= 5 * CRORE ? 'OKAY' : 'POOR');

/** One compact scanner row per instrument. Computed once per day by the pipeline, identical on every device. */
export interface SnapshotRow {
  key: string;
  sym: string;
  name: string;
  ex: 'NSE' | 'BSE';
  /** Last completed close and its date. */
  close: number;
  date: string;
  prevClose: number;
  score: number;
  band: Band;
  /** 1 = confirmed bullish, -1 = confirmed bearish, 0 = none. */
  conf: -1 | 0 | 1;
  cloud: 'ABOVE' | 'INSIDE' | 'BELOW';
  /** % above Kijun (negative = below). */
  kijunPct: number;
  atrPct: number;
  rvol: number;
  /** Average daily traded value, Rs crore. */
  turnoverCr: number;
  liq: Liquidity;
  /** Bars the directional setup has held; 0 when none. */
  age: number;
  /** % move since the setup started. */
  moveSince: number;
  /** Position inside 52-week range, 0-100. */
  pos52: number;
  rank: number;
  /** Levels for a live (provisional) score of today's bar; bullish-leaning rows only, to keep the snapshot small. */
  lv?: LiveLevels;
  /** Expected best gain and its timing from this stock's past signals (shrunk); bullish-leaning rows only. */
  exp?: Expectation;
  /** Futures & options contract (stocks in the NSE F&O list only). */
  fo?: FoInfo;
  /** Short-side expectation from past bearish signals (F&O bearish-leaning rows only): g = typical best fall %. */
  expS?: Expectation;
}

export interface RankPart {
  label: string;
  points: number;
  why: string;
}

/**
 * Group-aware relevance: among stocks with the same Ichimoku score, the ones that are confirmed, close to
 * Kijun (small risk), liquid, volume-backed, young and not extended rank higher. Sector strength and market
 * regime join in phase 5 (they need index data); until then they are absent, not zero-faked.
 */
export function relevance(r: Pick<SnapshotRow, 'score' | 'conf' | 'kijunPct' | 'liq' | 'rvol' | 'age' | 'band'>): { total: number; parts: RankPart[] } {
  if (r.score < 2) return { total: 0, parts: [{ label: 'Not bullish', points: 0, why: 'Score below 2: not a long candidate.' }] };
  const parts: RankPart[] = [];
  const add = (label: string, points: number, why: string) => parts.push({ label, points, why });
  add('Ichimoku score', Math.round((r.score / 7) * 30), `Score ${displayScore(r.score)} of 7${hasHalfPoint(r.score) ? ' (+½ for moderate volume)' : ''}.`);
  add('Confirmation', r.conf === 1 ? 20 : 0, r.conf === 1 ? 'Conditions held on two consecutive closes.' : 'Not yet confirmed on two closes.');
  const k = r.kijunPct;
  add('Kijun risk', k < 0 ? 0 : k <= 2 ? 15 : k <= 4 ? 10 : k <= 6 ? 5 : 0, k < 0 ? 'Below Kijun.' : `${k.toFixed(1)}% above Kijun: ${k <= 2 ? 'tight stop possible' : k <= 6 ? 'moderate stop distance' : 'extended'}.`);
  add('Liquidity', r.liq === 'GOOD' ? 10 : r.liq === 'OKAY' ? 5 : -30, r.liq === 'POOR' ? 'Poor liquidity blocks entry.' : `${r.liq.toLowerCase()} liquidity.`);
  add('Relative volume', r.rvol > 1.5 ? 10 : r.rvol > 1.2 ? 7 : r.rvol > 1 ? 3 : 0, `RVOL ${r.rvol.toFixed(2)}x.`);
  const fresh = r.age === 0 ? 0 : r.age <= 5 ? 10 : r.age <= 15 ? 6 : r.age <= 30 ? 2 : 0;
  add('Freshness', fresh, r.age ? `Setup is ${r.age} sessions old.` : 'No active setup.');
  add('Extension', k > 6 ? -10 : 0, k > 6 ? 'More than 6% above Kijun: do not chase.' : 'Not extended.');
  return { total: Math.max(0, parts.reduce((s, p) => s + p.points, 0)), parts };
}

const round = (x: number, d = 2) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : 0);

/** `candles` must be completed bars only (use dropPartial). Needs ~80 bars for a full Ichimoku read. */
export function buildSnapshotRow(inst: Instrument, candles: readonly Candle[]): SnapshotRow | null {
  if (candles.length < 80) return null;
  const a = analyse(candles);
  const last = a.last;
  if (!last) return null;
  const hi = candles.map((c) => c.high);
  const lo = candles.map((c) => c.low);
  const cl = candles.map((c) => c.close);
  const n = candles.length - 1;
  const atrV = atr(hi, lo, cl)[n]!;
  const rv = relativeVolume(candles.map((c) => c.volume))[n]!;
  const pos = range52(hi, lo, cl).position[n]!;
  const turnover = avgTurnover(candles);
  const row: SnapshotRow = {
    key: inst.key,
    sym: inst.symbol,
    name: inst.name,
    ex: inst.exchange,
    close: round(candles[n]!.close),
    date: candles[n]!.date,
    prevClose: round(candles[n - 1]!.close),
    score: last.score,
    band: last.band,
    conf: a.confirmedBullish ? 1 : a.confirmedBearish ? -1 : 0,
    cloud: last.cloudState,
    kijunPct: round(last.kijunDistance * 100),
    atrPct: round((atrV / candles[n]!.close) * 100),
    rvol: round(Number.isFinite(rv) ? rv : 0),
    turnoverCr: round(turnover / CRORE),
    liq: liquidityOf(turnover),
    age: a.journey?.tenure ?? 0,
    moveSince: round((a.journey?.moveSinceStart ?? 0) * 100),
    pos52: round((Number.isFinite(pos) ? pos : 0) * 100, 0),
    rank: 0,
  };
  row.rank = relevance(row).total;
  if (row.score >= 2) {
    const lv = liveLevels(candles);
    if (lv) row.lv = lv;
  }
  return row;
}
