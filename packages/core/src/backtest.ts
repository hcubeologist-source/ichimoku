import { analyse, type IchimokuConfig } from './ichimoku';
import { atr, swings } from './indicators';
import { DEFAULT_CHARGES, roundTripCharges, type ChargeConfig } from './charges';
import type { Candle } from './types';

/**
 * Stop selection shared by the Trade Plan and the backtest so evidence describes the SAME rule that is traded:
 * the tightest valid of (just below Kijun, entry - mult*ATR, just below the last swing low).
 */
export function chooseStop(entry: number, kijun: number, atrV: number, swingLow: number | null, atrMult = 1.75): number {
  const cands = [kijun * 0.997, entry - atrMult * atrV, swingLow !== null ? swingLow * 0.998 : NaN].filter((s) => Number.isFinite(s) && s > 0 && s < entry);
  return cands.length ? Math.max(...cands) : entry - atrMult * atrV;
}

export interface SimParams {
  targetsPct: number[]; // reached-before-stop probes, e.g. [5, 6, 7]
  exitTargetPct: number; // the plan's full exit (T1)
  maxHold: number; // time stop in sessions
  slippagePct: number;
  notional: number; // Rs used for charge calculation
  charges: ChargeConfig;
}
export const DEFAULT_SIM: SimParams = { targetsPct: [5, 6, 7], exitTargetPct: 5, maxHold: 10, slippagePct: 0.1, notional: 100_000, charges: DEFAULT_CHARGES };

export interface Trade {
  signalDate: string;
  entryDate: string;
  entry: number;
  stop: number;
  exit: number;
  reason: 'TARGET' | 'STOP' | 'GAP_STOP' | 'TIME';
  days: number;
  mfePct: number;
  /** Session (1 = entry day) on which the best high was first made. */
  mfeDay: number;
  maePct: number;
  /** Net of slippage and full Indian charges, % of entry value. */
  netPct: number;
  /** Net P&L over initial risk. */
  rMultiple: number;
  /** For each probe: sessions to first touch, or null if the stop / time stop came first. */
  reached: Record<number, number | null>;
}

/**
 * One trade: signal at the close of `signalIdx`, entry at the NEXT open (+slippage). Completed candles only.
 * Bars are walked in order; a gap through the stop exits at the open; if the stop and a target share a candle the
 * stop is assumed to hit first. Probes keep running after the exit target until stop/time so hit-rates are honest.
 */
export function simulateTrade(c: readonly Candle[], signalIdx: number, stopFor: (entry: number) => number, p: SimParams = DEFAULT_SIM): Trade | null {
  const ei = signalIdx + 1;
  if (ei >= c.length) return null;
  const entry = c[ei]!.open * (1 + p.slippagePct / 100);
  const stop = stopFor(entry);
  if (!(stop > 0 && stop < entry)) return null;

  const reached: Record<number, number | null> = Object.fromEntries(p.targetsPct.map((t) => [t, null]));
  let exit: number | undefined;
  let reason: Trade['reason'] = 'TIME';
  let exitDay = 0;
  let mfe = entry;
  let mfeDay = 0;
  let mae = entry;
  const last = Math.min(c.length - 1, ei + p.maxHold - 1);
  for (let j = ei; j <= last; j++) {
    const b = c[j]!;
    const day = j - ei + 1;
    if (b.open <= stop) {
      if (exit === undefined) [exit, reason, exitDay] = [b.open * (1 - p.slippagePct / 100), 'GAP_STOP', day];
      mae = Math.min(mae, b.open);
      break;
    }
    if (b.low <= stop) {
      if (exit === undefined) [exit, reason, exitDay] = [stop * (1 - p.slippagePct / 100), 'STOP', day];
      mae = Math.min(mae, stop);
      break;
    }
    mae = Math.min(mae, b.low);
    if (b.high > mfe) [mfe, mfeDay] = [b.high, day];
    for (const t of p.targetsPct) if (reached[t] === null && b.high >= entry * (1 + t / 100)) reached[t] = day;
    if (exit === undefined && b.high >= entry * (1 + p.exitTargetPct / 100)) {
      [exit, reason, exitDay] = [entry * (1 + p.exitTargetPct / 100) * (1 - p.slippagePct / 100), 'TARGET', day];
    }
    if (j === last && exit === undefined) [exit, reason, exitDay] = [b.close * (1 - p.slippagePct / 100), 'TIME', day];
  }
  if (exit === undefined) return null;
  const qty = Math.max(1, Math.floor(p.notional / entry));
  const gross = (exit - entry) * qty;
  const net = gross - roundTripCharges(qty, entry, exit, p.charges);
  return {
    signalDate: c[signalIdx]!.date,
    entryDate: c[ei]!.date,
    entry,
    stop,
    exit,
    reason,
    days: exitDay,
    mfePct: ((mfe - entry) / entry) * 100,
    mfeDay,
    maePct: ((mae - entry) / entry) * 100,
    netPct: (net / (qty * entry)) * 100,
    rMultiple: net / (qty * (entry - stop)),
    reached,
  };
}

export interface Summary {
  n: number;
  winRate: number;
  /** % of trades that reached each probe before the stop within the holding window. */
  hit: Record<number, number>;
  medianDaysToT1: number | null;
  /** Mean net return per trade, %. */
  expectancyPct: number;
  profitFactor: number | null;
  avgMaePct: number;
  avgMfePct: number;
  /** Average session on which the best high came (trades that rose at all). */
  avgMfeDays?: number;
}
export interface Evidence {
  all: Summary;
  inSample: Summary;
  outOfSample: Summary;
  /** Fewer than 30 trades: label "insufficient evidence" and block BUY SETUP. */
  sufficient: boolean;
}

const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
};

export function summarise(trades: readonly Trade[], probes: number[] = DEFAULT_SIM.targetsPct): Summary {
  const n = trades.length;
  const wins = trades.filter((t) => t.netPct > 0);
  const gw = wins.reduce((s, t) => s + t.netPct, 0);
  const gl = -trades.filter((t) => t.netPct <= 0).reduce((s, t) => s + t.netPct, 0);
  const t1 = probes[0]!;
  return {
    n,
    winRate: n ? wins.length / n : 0,
    hit: Object.fromEntries(probes.map((p) => [p, n ? trades.filter((t) => t.reached[p] !== null && t.reached[p] !== undefined).length / n : 0])),
    medianDaysToT1: median(trades.map((t) => t.reached[t1]).filter((d): d is number => d !== null && d !== undefined)),
    expectancyPct: n ? trades.reduce((s, t) => s + t.netPct, 0) / n : 0,
    profitFactor: gl > 0 ? gw / gl : gw > 0 ? null : 0,
    avgMaePct: n ? trades.reduce((s, t) => s + t.maePct, 0) / n : 0,
    avgMfePct: n ? trades.reduce((s, t) => s + t.mfePct, 0) / n : 0,
    avgMfeDays: (() => {
      const up = trades.filter((t) => t.mfeDay > 0);
      return up.length ? up.reduce((s, t) => s + t.mfeDay, 0) / up.length : undefined;
    })(),
  };
}

/** 70/30 chronological split by signal date: in-sample first, out-of-sample last. Shown separately, never blended away. */
export function evidenceOf(trades: readonly Trade[], minN = 30): Evidence {
  const sorted = [...trades].sort((a, b) => (a.signalDate < b.signalDate ? -1 : 1));
  const cut = Math.floor(sorted.length * 0.7);
  return { all: summarise(sorted), inSample: summarise(sorted.slice(0, cut)), outOfSample: summarise(sorted.slice(cut)), sufficient: sorted.length >= minN };
}

/**
 * The signal profile the desk trades: confirmed bullish on two completed closes, score >= minScore, 0-6% above Kijun,
 * liquidity not Poor (20-day average traded value >= Rs 5 crore). Non-overlapping: after a trade, wait until it has exited.
 */
export function backtestProfile(candles: readonly Candle[], p: SimParams = DEFAULT_SIM, minScore = 4, cfg?: IchimokuConfig, maxExtension = 0.06, maxStopPct = Infinity): Trade[] {
  if (candles.length < 100) return [];
  const a = analyse(candles, cfg);
  const hi = candles.map((c) => c.high);
  const lo = candles.map((c) => c.low);
  const cl = candles.map((c) => c.close);
  const atrS = atr(hi, lo, cl);
  const trades: Trade[] = [];
  let free = 0;
  for (let i = 80; i < candles.length - 1; i++) {
    if (i < free) continue;
    const s = a.states[i];
    const prev = a.states[i - 1];
    if (!s || !prev || !s.bullishConditions || !prev.bullishConditions || s.score < minScore || s.kijunDistance < 0 || s.kijunDistance > maxExtension) continue;
    let tv = 0;
    for (let k = i - 19; k <= i; k++) tv += candles[k]!.close * candles[k]!.volume;
    if (tv / 20 < 5e7) continue;
    const atrV = atrS[i]!;
    const sw = swings(hi.slice(0, i + 1), lo.slice(0, i + 1), 3).lows.filter((l) => l.index >= i - 30).at(-1)?.price ?? null;
    const kijun = a.ich.kijun[i]!;
    // Optional stop cap: the Trade Plan refuses setups whose tightest valid stop is too far (NaN = no trade).
    const t = simulateTrade(candles, i, (entry) => {
      const s = chooseStop(entry, kijun, atrV, sw);
      return ((entry - s) / entry) * 100 <= maxStopPct ? s : NaN;
    }, p);
    if (!t) continue;
    trades.push(t);
    free = i + 1 + t.days; // next signal only after the position is closed
  }
  return trades;
}
