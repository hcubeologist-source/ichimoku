import { analyse } from './ichimoku';
import { sma } from './indicators';
import type { Candle } from './types';

export type Regime = 'RISK_ON' | 'NEUTRAL' | 'RISK_OFF';

export interface RegimeInputs {
  nifty50?: readonly Candle[];
  nifty500?: readonly Candle[];
  vix?: readonly Candle[];
  /** From the scanner snapshot. */
  breadth?: { pctAboveCloud: number; strongBullish: number; strongBearish: number };
}
export interface RegimeResult {
  regime: Regime;
  score: number;
  maxScore: number;
  reasons: { label: string; points: number; detail: string }[];
}

function indexPoints(name: string, c: readonly Candle[] | undefined, out: RegimeResult['reasons']) {
  if (!c || c.length < 210) return;
  const last = c.at(-1)!.close;
  const a = analyse(c);
  const cl = c.map((x) => x.close);
  const m50 = sma(cl, 50).at(-1)!;
  const m200 = sma(cl, 200).at(-1)!;
  const cloud = a.last?.cloudState;
  out.push({ label: `${name} vs cloud`, points: cloud === 'ABOVE' ? 1 : cloud === 'BELOW' ? -1 : 0, detail: `${cloud?.toLowerCase()} the Ichimoku cloud` });
  out.push({ label: `${name} vs 50 DMA`, points: last > m50 ? 1 : -1, detail: `${last > m50 ? 'above' : 'below'} 50 DMA (${m50.toFixed(0)})` });
  out.push({ label: `${name} vs 200 DMA`, points: last > m200 ? 1 : -1, detail: `${last > m200 ? 'above' : 'below'} 200 DMA (${m200.toFixed(0)})` });
}

/**
 * RISK_ON >= +4, RISK_OFF <= -3, else NEUTRAL (max +/-10 when every input is present). Missing inputs are skipped
 * and reported through maxScore, not guessed. RISK_OFF blocks new longs by default in the Trade Plan.
 */
export function regimeOf(i: RegimeInputs): RegimeResult {
  const reasons: RegimeResult['reasons'] = [];
  indexPoints('Nifty 50', i.nifty50, reasons);
  indexPoints('Nifty 500', i.nifty500, reasons);
  if (i.breadth) {
    const { pctAboveCloud: p, strongBullish: sb, strongBearish: sr } = i.breadth;
    reasons.push({ label: 'Breadth: above cloud', points: p >= 55 ? 1 : p <= 35 ? -1 : 0, detail: `${p.toFixed(0)}% of stocks above their cloud` });
    const ratio = sr === 0 ? (sb > 0 ? Infinity : 1) : sb / sr;
    reasons.push({ label: 'Breadth: strong bull/bear', points: ratio >= 1.5 ? 1 : ratio <= 0.67 ? -1 : 0, detail: `${sb} strong bullish vs ${sr} strong bearish` });
  }
  if (i.vix && i.vix.length >= 10) {
    const v = i.vix.at(-1)!.close;
    const v5 = i.vix.at(-6)!.close;
    reasons.push({ label: 'India VIX level', points: v < 15 ? 1 : v > 22 ? -1 : 0, detail: `VIX ${v.toFixed(1)}` });
    const chg = ((v - v5) / v5) * 100;
    reasons.push({ label: 'India VIX trend', points: chg > 10 ? -1 : chg < -10 ? 1 : 0, detail: `${chg >= 0 ? '+' : ''}${chg.toFixed(0)}% over 5 sessions` });
  }
  const score = reasons.reduce((s, r) => s + r.points, 0);
  const regime: Regime = reasons.length === 0 ? 'NEUTRAL' : score >= 4 ? 'RISK_ON' : score <= -3 ? 'RISK_OFF' : 'NEUTRAL';
  return { regime, score, maxScore: reasons.length >= 0 ? reasons.length : 0, reasons };
}

export function breadthOf(rows: readonly { cloud: string; band: string }[]) {
  const n = rows.length || 1;
  return {
    pctAboveCloud: (100 * rows.filter((r) => r.cloud === 'ABOVE').length) / n,
    strongBullish: rows.filter((r) => r.band === 'STRONG_BULLISH').length,
    strongBearish: rows.filter((r) => r.band === 'STRONG_BEARISH').length,
  };
}
