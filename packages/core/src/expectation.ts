/**
 * Expected gain and timing per stock, and how accurate that expectation has been.
 *
 * For each past signal on a stock the backtest records the best high reached (vs entry) before the stop or the
 * time exit, and the session it came on. A stock's expectation is the average of those, shrunk towards the average
 * over every stock (prior weight K signals), so a stock with three lucky trades does not show +25%.
 *
 * Accuracy is measured out of sample: each stock's older 70% of signals build the expectation, its newer 30% test
 * it. Nothing in the test period is used to make the number it is graded against.
 */
import type { Trade } from './backtest';

export const EXPECT_PRIOR_K = 20;

export interface Expectation {
  /** Expected best gain %, shrunk. */
  g: number;
  /** Session after entry by which that best high typically came (1 = entry day), shrunk. */
  d: number;
  /** Probability of reaching +5% before the stop, shrunk. */
  p: number;
  /** This stock's own past signals behind it. */
  n: number;
}

const r1 = (x: number) => Math.round(x * 10) / 10;
const r2 = (x: number) => Math.round(x * 100) / 100;

function raw(trades: readonly Trade[]) {
  const n = trades.length;
  const up = trades.filter((t) => t.mfeDay > 0);
  return {
    n,
    g: n ? trades.reduce((s, t) => s + t.mfePct, 0) / n : 0,
    d: up.length ? up.reduce((s, t) => s + t.mfeDay, 0) / up.length : 0,
    p: n ? trades.filter((t) => t.reached[5] != null).length / n : 0,
  };
}

/** Average over every stock's signals: the prior each stock is shrunk towards. */
export function priorOf(trades: readonly Trade[]): Omit<Expectation, 'n'> {
  const { g, d, p } = raw(trades);
  return { g, d, p };
}

export function expectOf(trades: readonly Trade[], prior: Omit<Expectation, 'n'>, k = EXPECT_PRIOR_K): Expectation {
  const s = raw(trades);
  const w = (x: number, x0: number) => (x * s.n + x0 * k) / (s.n + k);
  return { g: r1(w(s.g, prior.g)), d: r1(w(s.d || prior.d, prior.d)), p: r2(w(s.p, prior.p)), n: s.n };
}

export interface ExpectationAccuracy {
  /** Out-of-sample signals graded. */
  n: number;
  /** Share whose best high reached the expected gain at some point before the stop / time exit. */
  reachedGain: number;
  /** Share that reached it by the expected session (best high came on or before it). */
  reachedByDate: number;
  /** Median |realised best gain - expected gain|, percentage points. */
  medianErrorPts: number;
  /** Average realised best gain for the third of signals with the highest vs the lowest expectation. */
  topThirdGain: number;
  bottomThirdGain: number;
  /** Same, average net result per trade (after stops and charges). */
  topThirdNet: number;
  bottomThirdNet: number;
}

/** Grades each stock's expectation (built on its older 70% of signals) on its newer 30%. */
export function expectationAccuracy(byStock: ReadonlyMap<string, readonly Trade[]>, k = EXPECT_PRIOR_K): ExpectationAccuracy | null {
  const train: Trade[] = [];
  const split = new Map<string, { tr: Trade[]; te: Trade[] }>();
  for (const [key, ts] of byStock) {
    const sorted = [...ts].sort((a, b) => (a.signalDate < b.signalDate ? -1 : 1));
    const cut = Math.floor(sorted.length * 0.7);
    const tr = sorted.slice(0, cut);
    const te = sorted.slice(cut);
    train.push(...tr);
    split.set(key, { tr, te });
  }
  const prior = priorOf(train);
  const graded: { g: number; d: number; mfe: number; day: number; net: number }[] = [];
  for (const { tr, te } of split.values()) {
    if (!te.length) continue;
    const e = expectOf(tr, prior, k);
    for (const t of te) graded.push({ g: e.g, d: e.d, mfe: t.mfePct, day: t.mfeDay, net: t.netPct });
  }
  const n = graded.length;
  if (n < 30) return null;
  const errs = graded.map((x) => Math.abs(x.mfe - x.g)).sort((a, b) => a - b);
  const byG = [...graded].sort((a, b) => b.g - a.g);
  const third = Math.max(1, Math.floor(n / 3));
  const avg = (xs: typeof graded, f: (x: (typeof graded)[number]) => number) => xs.reduce((s, x) => s + f(x), 0) / xs.length;
  const top = byG.slice(0, third);
  const bottom = byG.slice(-third);
  return {
    n,
    reachedGain: r2(graded.filter((x) => x.mfe >= x.g).length / n),
    reachedByDate: r2(graded.filter((x) => x.mfe >= x.g && x.day <= Math.round(x.d)).length / n),
    medianErrorPts: r1(errs[Math.floor(n / 2)]!),
    topThirdGain: r1(avg(top, (x) => x.mfe)),
    bottomThirdGain: r1(avg(bottom, (x) => x.mfe)),
    topThirdNet: r2(avg(top, (x) => x.net)),
    bottomThirdNet: r2(avg(bottom, (x) => x.net)),
  };
}

/** Date `n` trading sessions after `date` (weekends skipped; exchange holidays are not known here, so it can be a day early). */
export function addSessions(date: string, n: number): string {
  const d = new Date(date + 'T00:00:00Z');
  let left = Math.max(0, Math.round(n));
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) left--;
  }
  return d.toISOString().slice(0, 10);
}
