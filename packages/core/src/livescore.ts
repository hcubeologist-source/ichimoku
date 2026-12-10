/**
 * Live (provisional) Ichimoku score without candles in the browser.
 *
 * The daily snapshot stores, per stock, the few numbers the next bar's score depends on: the displaced cloud under
 * it (fixed 26 bars in advance), the highest high / lowest low of the previous 8, 25 and 51 completed bars (Tenkan,
 * Kijun and Span B windows minus today) and the 20-bar average volume. Today's live high, low, last price and
 * volume complete the windows, giving exactly what `liveState` would compute from full candles.
 *
 * A live score is provisional: it can change until the close and never counts as confirmation.
 */
import { DEFAULT_ICHIMOKU, analyse, bandOf, cloudStateOf, type Band, type IchimokuConfig, type ScoreParts } from './ichimoku';
import type { Candle } from './types';

export interface LiveLevels {
  /** Displaced cloud under the next bar. */
  ca: number;
  cb: number;
  /** Extremes of the previous (period - 1) completed bars for Tenkan, Kijun, Span B. */
  h8: number;
  l8: number;
  h25: number;
  l25: number;
  h51: number;
  l51: number;
  /** Average volume of the last `volumeAvgPeriod` completed bars. */
  v20: number;
}

const r = (x: number) => Math.round(x * 100) / 100;

/** Levels for the bar after the last completed candle. Null when there is not enough history. */
export function liveLevels(candles: readonly Candle[], cfg: IchimokuConfig = DEFAULT_ICHIMOKU): LiveLevels | null {
  const n = candles.length;
  if (n < cfg.spanB + cfg.displacement) return null;
  const ich = analyse(candles, cfg).ich;
  const ca = ich.cloudA[n];
  const cb = ich.cloudB[n];
  if (ca === undefined || cb === undefined || Number.isNaN(ca) || Number.isNaN(cb)) return null;
  const win = (p: number) => {
    const s = candles.slice(n - (p - 1));
    return [Math.max(...s.map((c) => c.high)), Math.min(...s.map((c) => c.low))] as const;
  };
  const [h8, l8] = win(cfg.tenkan);
  const [h25, l25] = win(cfg.kijun);
  const [h51, l51] = win(cfg.spanB);
  const vs = candles.slice(n - cfg.volumeAvgPeriod).map((c) => c.volume);
  const v20 = vs.reduce((a, b) => a + b, 0) / cfg.volumeAvgPeriod;
  return { ca: r(ca), cb: r(cb), h8, l8, h25, l25, h51, l51, v20: Math.round(v20) };
}

export interface LiveScore {
  /** Sum of the weighted points (can carry a half point from moderate volume). See `displayScore` for the headline. */
  score: number;
  band: Band;
  cloud: 'ABOVE' | 'INSIDE' | 'BELOW';
  kijunPct: number;
  /** The five weighted conditions behind `score`, with the values they were judged on. */
  parts: ScoreParts;
  values: ScoreValues;
}

/** Inputs of each score condition, so a breakdown can say what was compared with what. */
export interface ScoreValues {
  price: number;
  tenkan: number;
  kijun: number;
  /** Today's spans (they colour the cloud 26 sessions ahead). */
  spanA: number;
  spanB: number;
  /** The displaced cloud under the bar, which price is compared with. */
  cloudTop: number;
  cloudBottom: number;
  rvol: number | null;
}

/**
 * Score of today's unfinished bar from the stored levels and a live quote. `rvol` is today's relative volume from
 * `rvolOf` (projected to a full day), so the score, the Scanner and the MCP all use the same volume figure.
 */
export function liveScore(
  lv: LiveLevels,
  q: { ltp: number; high?: number | null; low?: number | null },
  rvol: number | null,
  cfg: IchimokuConfig = DEFAULT_ICHIMOKU,
): LiveScore {
  const hi = Math.max(q.high ?? q.ltp, q.ltp);
  const lo = Math.min(q.low ?? q.ltp, q.ltp);
  const tenkan = (Math.max(lv.h8, hi) + Math.min(lv.l8, lo)) / 2;
  const kijun = (Math.max(lv.h25, hi) + Math.min(lv.l25, lo)) / 2;
  const sa = (tenkan + kijun) / 2;
  const sb = (Math.max(lv.h51, hi) + Math.min(lv.l51, lo)) / 2;
  const cloudState = cloudStateOf(q.ltp, lv.ca, lv.cb);
  const cloud = cloudState === 'ABOVE' ? 2 : cloudState === 'BELOW' ? -2 : 0;
  const tk = tenkan > kijun ? 2 : tenkan < kijun ? -1 : 0;
  const colour = sa > sb ? 1 : sa < sb ? -1 : 0;
  const dir = Math.sign(cloud + tk);
  const volPts = rvol == null || Number.isNaN(rvol) ? 0 : rvol > cfg.rvolStrong ? 1 : rvol > cfg.rvolOk ? 0.5 : 0;
  const dist = (q.ltp - kijun) / kijun;
  const distPts = dir > 0 ? (dist >= 0 && dist <= cfg.kijunProximity ? 1 : 0) : dir < 0 ? (dist <= 0 && dist >= -cfg.kijunProximity ? -1 : 0) : 0;
  const parts: ScoreParts = { cloud, tenkanKijun: tk, spanColour: colour, volume: dir * volPts, kijunDistance: distPts };
  const score = cloud + tk + colour + parts.volume + distPts;
  const values: ScoreValues = { price: q.ltp, tenkan, kijun, spanA: sa, spanB: sb, cloudTop: Math.max(lv.ca, lv.cb), cloudBottom: Math.min(lv.ca, lv.cb), rvol };
  return { score, band: bandOf(score), cloud: cloudState, kijunPct: Math.round(dist * 10000) / 100, parts, values };
}
