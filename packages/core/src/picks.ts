/**
 * One list of picks for the whole app.
 *
 * Every page used to run its own screen (Top buys, Best setups, Momentum starting, Fresh, Large caps ...) and the same
 * stock could be "buy" in one place and missing in another. `todaysPicks` classifies every liquid bullish stock ONCE
 * into a tier with one set of numbers; the Dashboard tabs, the Scanner chips and the alerts only filter this list.
 *
 * Tiers (strictest first):
 * - BUY: confirmed on two closes, score 6+, liquid, 0-6% above Kijun (not extended), health Strong/OK, reward:risk 1+,
 *   with history behind the numbers. Ranked by win chance x reward:risk.
 * - EARLY: not a BUY yet, but momentum is starting (live volume-backed breakout, or the trend turned up on the last close).
 * - ALMOST: bullish, confirmed, score 5+, would be a BUY but fails one named rule (`blocker`).
 */
import type { BoardRow } from './alerts';
import { healthOf, type HealthLevel } from './health';
import { setupMetrics, setupStrength, type SetupMetrics } from './metrics';
import { EXTENDED_PCT, isFund, liveStage, type Size } from './momentum';
import { displayScore } from './stockview';

export type PickTier = 'BUY' | 'EARLY' | 'ALMOST';
export const TIER_LABEL: Record<PickTier, string> = { BUY: 'Buy now', EARLY: 'Early', ALMOST: 'Almost' };

export interface Pick {
  b: BoardRow;
  tier: PickTier;
  m: SetupMetrics;
  /** win chance x reward:risk; null without history. */
  strength: number | null;
  stage: ReturnType<typeof liveStage>;
  kijun: number | null;
  /** % above Kijun now. */
  above: number | null;
  level: HealthLevel;
  /** Stop and target from the same metrics as everywhere else. */
  stop: number | null;
  target: number | null;
  /** Why it is in this tier: one line, from the row's own numbers. */
  why: string;
  /** For ALMOST: the one rule it fails. Null for BUY and EARLY. */
  blocker: string | null;
}

/** First BUY rule a bullish confirmed row fails, or null when it passes all. */
function blockerOf(b: BoardRow, m: SetupMetrics, above: number | null, level: HealthLevel, minScore: number): string | null {
  if (displayScore(b.score) < minScore) return `score ${displayScore(b.score)}/7, needs ${minScore}+`;
  if (level === 'WEAK' || level === 'EXIT') return 'trend health is weak';
  if (above == null) return 'no Kijun level';
  if (above < 0) return 'price is below Kijun';
  if (above > EXTENDED_PCT) return `extended, ${above.toFixed(1)}% above Kijun (limit ${EXTENDED_PCT}%)`;
  if (m.rr == null || m.win == null) return 'no past signals to judge it by';
  if (m.rr < 1) return `reward:risk ${m.rr.toFixed(1)}, needs 1+`;
  return null;
}

export interface PickOptions {
  minScore?: number;
  /** Restrict to a size tier (needs `sizes`). */
  size?: Size | 'all';
  sizes?: Map<string, Size>;
}

/** Classify the universe. Returned in tier order (BUY, EARLY, ALMOST), each tier ranked best first. */
export function todaysPicks(universe: readonly BoardRow[], opts: PickOptions = {}): Pick[] {
  const minScore = opts.minScore ?? 6;
  const out: Pick[] = [];
  for (const b of universe) {
    const r = b.row;
    if (r.liq === 'POOR' || isFund(r)) continue;
    if (opts.size && opts.size !== 'all' && opts.sizes?.get(r.key) !== opts.size) continue;
    const stage = liveStage(b);
    const bullish = displayScore(b.score) >= 2;
    if (!bullish) continue;
    const h = healthOf(b);
    const m = setupMetrics(r, { price: b.ltp });
    const above = h.kijun ? (b.ltp / h.kijun - 1) * 100 : null;
    const base = {
      b, m, stage, kijun: h.kijun, above, level: h.level, strength: setupStrength(m),
      stop: m.risk != null ? b.ltp * (1 - m.risk / 100) : null,
      target: m.upside != null ? b.ltp * (1 + m.upside / 100) : null,
    };
    if (r.conf === 1) {
      const blocker = blockerOf(b, m, above, h.level, minScore);
      if (!blocker) {
        out.push({ ...base, tier: 'BUY', blocker: null, why: `Confirmed, score ${displayScore(b.score)}/7, ${above!.toFixed(1)}% above Kijun, reward:risk ${m.rr!.toFixed(1)}.` });
        continue;
      }
      if (stage.stage === 'STARTING' && stage.dir === 1) {
        out.push({ ...base, tier: 'EARLY', blocker: null, why: stage.why });
        continue;
      }
      if (displayScore(b.score) >= 5) out.push({ ...base, tier: 'ALMOST', blocker, why: `Confirmed trend, but ${blocker}.` });
      continue;
    }
    if (stage.stage === 'STARTING' && stage.dir === 1) out.push({ ...base, tier: 'EARLY', blocker: null, why: stage.why });
  }
  const order: Record<PickTier, number> = { BUY: 0, EARLY: 1, ALMOST: 2 };
  return out.sort((x, y) => order[x.tier] - order[y.tier] || (y.strength ?? -1) - (x.strength ?? -1) || y.b.score - x.b.score || y.b.row.turnoverCr - x.b.row.turnoverCr);
}

/** The BUY tier only (what Overview "Top buys" and the alert rules use). */
export const buyPicks = (universe: readonly BoardRow[], opts?: PickOptions): Pick[] => todaysPicks(universe, opts).filter((p) => p.tier === 'BUY');
