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
  /** Close scores of the previous 5 sessions, oldest first (hist[0] = 5 sessions ago): how fast the trend is forming. */
  hist?: number[];
}

export interface RankPart {
  label: string;
  points: number;
  why: string;
}

/**
 * Relevance 0-100: which stocks deserve attention first. Rewards trend strength, confirmation, a tight stop (close to
 * Kijun), size and liquidity (large, heavily traded names rank above thin ones with the same score), volume, an early
 * stage (fresh setups, a score that is rising fast) and penalises extended moves. Bearish rows score 0 (this is the
 * long-side rank; F&O shorts have their own fit score).
 */
export function relevance(r: Pick<SnapshotRow, 'score' | 'conf' | 'kijunPct' | 'liq' | 'rvol' | 'age' | 'band'> & { turnoverCr?: number; hist?: number[] }): { total: number; parts: RankPart[] } {
  if (r.score < 2) return { total: 0, parts: [{ label: 'Not bullish', points: 0, why: 'Score below 2: not a long candidate.' }] };
  const parts: RankPart[] = [];
  const add = (label: string, points: number, why: string) => parts.push({ label, points, why });
  add('Ichimoku score', Math.round((r.score / 7) * 30), `Score ${displayScore(r.score)} of 7${hasHalfPoint(r.score) ? ' (+½ for moderate volume)' : ''}.`);
  add('Confirmation', r.conf === 1 ? 15 : 0, r.conf === 1 ? 'Conditions held on two consecutive closes.' : 'Not yet confirmed on two closes.');
  const k = r.kijunPct;
  add('Kijun risk', k < 0 ? 0 : k <= 2 ? 15 : k <= 4 ? 10 : k <= 6 ? 5 : 0, k < 0 ? 'Below Kijun.' : `${k.toFixed(1)}% above Kijun: ${k <= 2 ? 'tight stop possible' : k <= 6 ? 'moderate stop distance' : 'extended'}.`);
  const t = r.turnoverCr;
  if (r.liq === 'POOR') add('Size & liquidity', -30, 'Poor liquidity (under Rs 5 crore a day) blocks entry.');
  else if (t == null) add('Size & liquidity', r.liq === 'GOOD' ? 8 : 4, `${r.liq.toLowerCase()} liquidity.`);
  else add('Size & liquidity', t >= 500 ? 15 : t >= 100 ? 12 : t >= 20 ? 8 : 4, `Rs ${Math.round(t).toLocaleString('en-IN')} crore traded a day: ${t >= 500 ? 'a market leader' : t >= 100 ? 'heavily traded' : t >= 20 ? 'well traded' : 'thinly traded'}.`);
  add('Relative volume', r.rvol > 1.5 ? 10 : r.rvol > 1.2 ? 7 : r.rvol > 1 ? 3 : 0, `RVOL ${r.rvol.toFixed(2)}x.`);
  const fresh = r.age === 0 ? 0 : r.age <= 5 ? 10 : r.age <= 15 ? 6 : r.age <= 30 ? 2 : 0;
  add('Freshness', fresh, r.age ? `Setup is ${r.age} sessions old.` : 'No active setup.');
  const d5 = r.hist?.length ? r.score - r.hist[0]! : null;
  add('Momentum', d5 != null && d5 >= 3 ? 5 : 0, d5 == null ? 'Score history not stored yet.' : `Score ${d5 >= 0 ? '+' : ''}${d5} over 5 sessions${d5 >= 3 ? ': forming fast' : ''}.`);
  add('Extension', k > 6 ? -10 : 0, k > 6 ? 'More than 6% above Kijun: do not chase.' : 'Not extended.');
  return { total: Math.min(100, Math.max(0, parts.reduce((s, p) => s + p.points, 0))), parts };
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
  const hist = a.states.slice(-6, -1).map((x) => x?.score ?? 0);
  if (hist.length === 5) row.hist = hist;
  row.rank = relevance(row).total;
  // Live levels for every row: a neutral or bearish stock can start a move today, and the early read needs them.
  const lv = liveLevels(candles);
  if (lv) row.lv = lv;
  return row;
}
