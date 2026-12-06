import type { Candle } from './types';

export interface CorporateAction {
  /** Ex-date, YYYY-MM-DD. */
  exDate: string;
  kind: 'SPLIT' | 'BONUS';
  /** Multiply prices BEFORE exDate by this to make them comparable (e.g. 1:1 bonus = 0.5, 10->2 split = 0.2). */
  priceFactor: number;
}

/**
 * Upstox ratio strings ("1:1") are ambiguous (old:new vs held:bonus), so we never trust them blindly.
 * We derive the factor from candidates and confirm against the actual price gap in the data.
 */
export function candidateFactors(kind: 'SPLIT' | 'BONUS', ratio: string): number[] {
  const m = /^(\d+(?:\.\d+)?)\s*:\s*(\d+(?:\.\d+)?)$/.exec(ratio.trim());
  if (!m) return [];
  const a = Number(m[1]);
  const b = Number(m[2]);
  if (!(a > 0 && b > 0)) return [];
  return kind === 'BONUS'
    ? [a / (a + b), b / (a + b)] // "a bonus per b held" or the reverse
    : [b / a, a / b]; // old:new or new:old face value
}

const idxOnOrAfter = (c: readonly Candle[], date: string) => c.findIndex((x) => x.date >= date);

/**
 * Did the series already absorb this action? Compares the close-to-close move across the ex-date with
 * the expected factor. Returns 'ADJUSTED' (smooth), 'UNADJUSTED' (gap ~ factor) or 'UNKNOWN'.
 */
export function detectAdjustment(candles: readonly Candle[], exDate: string, factor: number, tol = 0.15): 'ADJUSTED' | 'UNADJUSTED' | 'UNKNOWN' {
  const i = idxOnOrAfter(candles, exDate);
  if (i <= 0) return 'UNKNOWN';
  const move = candles[i]!.close / candles[i - 1]!.close;
  if (Math.abs(move / factor - 1) <= tol) return 'UNADJUSTED';
  if (Math.abs(move - 1) <= 0.25) return 'ADJUSTED';
  return 'UNKNOWN';
}

/** Back-adjust candles before each action's ex-date. Volume is scaled inversely. Input is not mutated. */
export function applyActions(candles: readonly Candle[], actions: readonly CorporateAction[]): Candle[] {
  return candles.map((c) => {
    let f = 1;
    for (const a of actions) if (c.date < a.exDate) f *= a.priceFactor;
    return f === 1 ? c : { ...c, open: c.open * f, high: c.high * f, low: c.low * f, close: c.close * f, volume: Math.round(c.volume / f) };
  });
}

/**
 * Convenience: only adjust actions that the data shows are NOT already reflected. If the series shows
 * neither a clean gap nor a smooth join we skip the action and report it, rather than guess.
 */
export function adjustIfNeeded(candles: readonly Candle[], actions: readonly { exDate: string; kind: 'SPLIT' | 'BONUS'; ratio: string }[]) {
  const apply: CorporateAction[] = [];
  const skipped: { exDate: string; reason: string }[] = [];
  for (const a of actions) {
    const factors = candidateFactors(a.kind, a.ratio);
    const hit = factors.find((f) => detectAdjustment(candles, a.exDate, f) === 'UNADJUSTED');
    if (hit !== undefined) apply.push({ exDate: a.exDate, kind: a.kind, priceFactor: hit });
    else skipped.push({ exDate: a.exDate, reason: factors.some((f) => detectAdjustment(candles, a.exDate, f) === 'ADJUSTED') ? 'already adjusted' : 'no matching gap' });
  }
  return { candles: applyActions(candles, apply), applied: apply, skipped };
}
