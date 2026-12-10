/**
 * Full per-stock analysis from daily candles (completed bars only): every Ichimoku line and the cloud, the score
 * breakdown at the last close, crosses and twists, support/resistance levels, this stock's signal history, and a
 * position check. Shared by the MCP tools and (later) the Stock page; nothing here fetches data.
 */
import { DEFAULT_SIM, backtestProfile, chooseStop, type Trade } from './backtest';
import { DEFAULT_ICHIMOKU, analyse, type Analysis } from './ichimoku';
import { atr, range52, swings } from './indicators';
import type { ScoreValues } from './livescore';
import { scoreBreakdown, type ScoreCondition } from './stockview';
import type { Candle } from './types';

const r2 = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const pctFrom = (from: number, to: number) => r2(((to - from) / from) * 100);
/** Linear-interpolated quantile (q = 0.5 is the usual median). */
export function quantile(xs: readonly number[], q: number): number | null {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q;
  const lo = Math.floor(pos);
  return s[lo]! + (s[Math.min(s.length - 1, lo + 1)]! - s[lo]!) * (pos - lo);
}
const median = (xs: number[]) => quantile(xs, 0.5);

export interface DailyBasics {
  lastDate: string;
  lastClose: number;
  atr14: number | null;
  atrPct: number | null;
  avgVolume20d: number | null;
  high52w: number;
  low52w: number;
  /** Position of `price` in the 52-week range, 0-100. */
  pos52wPct: number | null;
}

export function dailyBasics(c: readonly Candle[], price: number): DailyBasics {
  const n = c.length - 1;
  const hi = c.map((x) => x.high);
  const lo = c.map((x) => x.low);
  const cl = c.map((x) => x.close);
  const a = atr(hi, lo, cl)[n];
  const r = range52(hi, lo, cl);
  const h = Math.max(r.high[n]!, price);
  const l = Math.min(r.low[n]!, price);
  const v = c.slice(-20).map((x) => x.volume);
  return {
    lastDate: c[n]!.date, lastClose: cl[n]!, atr14: r2(a), atrPct: a != null ? r2((a / price) * 100) : null,
    avgVolume20d: v.length ? Math.round(v.reduce((s, x) => s + x, 0) / v.length) : null,
    high52w: r2(h)!, low52w: r2(l)!, pos52wPct: h > l ? Math.round(((price - l) / (h - l)) * 100) : null,
  };
}

export interface IchimokuDetail {
  /** Lines from the last completed session (they move intraday; recomputed at the close). */
  linesAsOf: string;
  tenkan: number;
  kijun: number;
  /** The displaced cloud under the last bar (what price is compared with). */
  senkouA: number;
  senkouB: number;
  /** Today's spans: the cloud 26 sessions ahead. */
  futureSenkouA: number;
  futureSenkouB: number;
  cloudTop: number;
  cloudBottom: number;
  cloudColourNow: 'green' | 'red' | 'flat';
  cloudColourAhead: 'green' | 'red' | 'flat';
  cloudThicknessPct: number | null;
  priceVsCloud: 'above' | 'inside' | 'below';
  /** % from price to the nearest cloud edge (positive above the top, negative below the bottom, 0 inside). */
  distanceFromCloudPct: number | null;
  pctAboveTenkan: number | null;
  pctAboveKijun: number | null;
  kijunSlope: 'rising' | 'flat' | 'falling';
  chikou: { close: number; price26Ago: number; date26Ago: string; vsPrice: 'above' | 'below' | 'equal' };
  lastTkCross: { type: 'bullish' | 'bearish'; date: string; vsCloud: 'above' | 'inside' | 'below'; sessionsAgo: number } | null;
  lastKumoTwist: { type: 'bullish' | 'bearish'; computedOn: string; sessionsAgo: number } | null;
  /** A change of cloud colour within the next 26 sessions of the plotted cloud, from spans already known. */
  upcomingTwist: { type: 'bullish' | 'bearish'; inSessions: number } | null;
  lastCloudBreakout: { type: 'bullish' | 'bearish'; date: string; sessionsAgo: number } | null;
}

const colour = (a: number, b: number) => (a > b ? 'green' : a < b ? 'red' : 'flat') as 'green' | 'red' | 'flat';

export function ichimokuDetail(c: readonly Candle[], price: number, a: Analysis = analyse(c)): IchimokuDetail {
  const n = c.length - 1;
  const d = DEFAULT_ICHIMOKU.displacement;
  const { ich } = a;
  const t = ich.tenkan[n]!;
  const k = ich.kijun[n]!;
  const sa = ich.cloudA[n]!;
  const sb = ich.cloudB[n]!;
  const top = Math.max(sa, sb);
  const bot = Math.min(sa, sb);
  const fa = ich.spanA[n]!;
  const fb = ich.spanB[n]!;
  const k5 = ich.kijun[n - 5]!;
  const slope = Math.abs(k - k5) / k5 < 0.001 ? 'flat' : k > k5 ? 'rising' : 'falling';
  const where = price > top ? 'above' : price < bot ? 'below' : 'inside';
  const tk = a.events.filter((e) => e.kind === 'TENKAN_KIJUN').at(-1);
  const tw = a.events.filter((e) => e.kind === 'SPAN_AB').at(-1);
  const br = a.events.filter((e) => e.kind === 'PRICE_CLOUD').at(-1);
  // Plotted cloud at future bar n + j is the span computed at bar n + j - d (already known for j <= d).
  let upcoming: IchimokuDetail['upcomingTwist'] = null;
  const nowSign = Math.sign(sa - sb);
  for (let j = 1; j <= d && !upcoming; j++) {
    const i = n + j - d;
    const s = Math.sign(ich.spanA[i]! - ich.spanB[i]!);
    if (s !== 0 && s !== nowSign) upcoming = { type: s > 0 ? 'bullish' : 'bearish', inSessions: j };
  }
  const p26 = c[n - d]!;
  return {
    linesAsOf: c[n]!.date,
    tenkan: r2(t)!, kijun: r2(k)!, senkouA: r2(sa)!, senkouB: r2(sb)!, futureSenkouA: r2(fa)!, futureSenkouB: r2(fb)!,
    cloudTop: r2(top)!, cloudBottom: r2(bot)!, cloudColourNow: colour(sa, sb), cloudColourAhead: colour(fa, fb),
    cloudThicknessPct: r2(((top - bot) / price) * 100), priceVsCloud: where,
    distanceFromCloudPct: where === 'above' ? pctFrom(top, price) : where === 'below' ? pctFrom(bot, price) : 0,
    pctAboveTenkan: pctFrom(t, price), pctAboveKijun: pctFrom(k, price), kijunSlope: slope,
    chikou: { close: c[n]!.close, price26Ago: p26.close, date26Ago: p26.date, vsPrice: c[n]!.close > p26.close ? 'above' : c[n]!.close < p26.close ? 'below' : 'equal' },
    lastTkCross: tk ? { type: tk.direction === 'BULL' ? 'bullish' : 'bearish', date: tk.date, vsCloud: (a.states[tk.index]?.cloudState.toLowerCase() ?? 'inside') as 'above' | 'inside' | 'below', sessionsAgo: n - tk.index } : null,
    lastKumoTwist: tw ? { type: tw.direction === 'BULL' ? 'bullish' : 'bearish', computedOn: tw.date, sessionsAgo: n - tw.index } : null,
    upcomingTwist: upcoming,
    lastCloudBreakout: br ? { type: br.direction === 'BULL' ? 'bullish' : 'bearish', date: br.date, sessionsAgo: n - br.index } : null,
  };
}

/** Score breakdown at the last completed close, from the same parts the snapshot's score came from. */
export function closeScoreBreakdown(c: readonly Candle[], a: Analysis = analyse(c)): { score: number; conditions: ScoreCondition[] } | null {
  const n = c.length - 1;
  const s = a.last;
  if (!s) return null;
  const v20 = c.slice(n - 20, n).reduce((x, b) => x + b.volume, 0) / 20;
  const values: ScoreValues = {
    price: c[n]!.close, tenkan: a.ich.tenkan[n]!, kijun: a.ich.kijun[n]!, spanA: a.ich.spanA[n]!, spanB: a.ich.spanB[n]!,
    cloudTop: s.cloudTop, cloudBottom: s.cloudBottom, rvol: v20 > 0 ? c[n]!.volume / v20 : null,
  };
  return { score: s.score, conditions: scoreBreakdown(s.parts, values) };
}

export interface Level {
  kind: 'support' | 'resistance';
  source: string;
  price: number;
  distancePct: number;
}

/** Nearest supports and resistances: Kijun, Tenkan, cloud edges, swing highs/lows of the last 60 sessions. */
export function levelsOf(c: readonly Candle[], price: number, det: IchimokuDetail): { supports: Level[]; resistances: Level[] } {
  const n = c.length - 1;
  const from = Math.max(0, n - 60);
  const sw = swings(c.map((x) => x.high), c.map((x) => x.low), 3);
  const raw: { source: string; price: number }[] = [
    { source: 'Kijun', price: det.kijun },
    { source: 'Tenkan', price: det.tenkan },
    { source: 'Cloud top', price: det.cloudTop },
    { source: 'Cloud bottom', price: det.cloudBottom },
    ...sw.highs.filter((h) => h.index >= from).map((h) => ({ source: `Swing high ${c[h.index]!.date}`, price: h.price })),
    ...sw.lows.filter((l) => l.index >= from).map((l) => ({ source: `Swing low ${c[l.index]!.date}`, price: l.price })),
    { source: '60-session high', price: Math.max(...c.slice(from).map((x) => x.high)) },
    { source: '60-session low', price: Math.min(...c.slice(from).map((x) => x.low)) },
  ];
  const lv = raw.filter((x) => Number.isFinite(x.price) && x.price > 0).map((x) => ({ ...x, price: r2(x.price)!, distancePct: pctFrom(price, x.price)! }));
  return {
    supports: lv.filter((x) => x.price < price).sort((a, b) => b.price - a.price).slice(0, 6).map((x) => ({ kind: 'support' as const, ...x })),
    resistances: lv.filter((x) => x.price > price).sort((a, b) => a.price - b.price).slice(0, 6).map((x) => ({ kind: 'resistance' as const, ...x })),
  };
}

export interface SignalHistory {
  pastSignals: number;
  /** Share of past signals whose high reached +X% before the stop, within 5 and 10 sessions. */
  hitRates: { targetPct: number; within5: number | null; within10: number | null }[];
  medianBestGainPct: number | null;
  /** 25th / 75th percentile of the best gain. */
  p25BestGainPct: number | null;
  p75BestGainPct: number | null;
  medianMaxDrawdownPct: number | null;
  avgNetResultPct: number | null;
  firstSignal: string | null;
  lastSignal: string | null;
  holdSessions: number;
  rule: string;
}

/** This stock's own record under the desk's signal rule (the same backtest the pipeline runs), with +3/+5/+7% probes. */
export function signalHistory(c: readonly Candle[], trades: readonly Trade[] = stockTrades(c)): SignalHistory {
  const n = trades.length;
  const rate = (t: number, days: number) => (n ? r2(trades.filter((x) => x.reached[t] != null && x.reached[t]! <= days).length / n) : null);
  return {
    pastSignals: n,
    hitRates: [3, 5, 7].map((t) => ({ targetPct: t, within5: rate(t, 5), within10: rate(t, 10) })),
    medianBestGainPct: r2(median(trades.map((t) => t.mfePct))),
    p25BestGainPct: r2(quantile(trades.map((t) => t.mfePct), 0.25)),
    p75BestGainPct: r2(quantile(trades.map((t) => t.mfePct), 0.75)),
    medianMaxDrawdownPct: r2(median(trades.map((t) => t.maePct))),
    avgNetResultPct: n ? r2(trades.reduce((s, t) => s + t.netPct, 0) / n) : null,
    firstSignal: trades[0]?.signalDate ?? null,
    lastSignal: trades.at(-1)?.signalDate ?? null,
    holdSessions: DEFAULT_SIM.maxHold,
    rule: 'Confirmed bullish on two closes, score 4+, 0-6% above Kijun, liquid; entry next open; stop under Kijun / swing low / 1.75 ATR; exit at +5% or after 10 sessions; costs included.',
  };
}

export const stockTrades = (c: readonly Candle[]): Trade[] => backtestProfile(c, { ...DEFAULT_SIM, targetsPct: [3, 5, 6, 7] });

export interface PositionInput {
  entryPrice: number;
  entryDate?: string | null;
  targetPct: number;
  stopPrice?: number | null;
  holdingDays: number;
}

/** For each past signal, did +targetPct come before -stopPct within `days` sessions (stop first when both share a bar)? */
export function targetBeforeStop(c: readonly Candle[], trades: readonly Trade[], targetPct: number, stopPct: number, days: number) {
  const byDate = new Map(c.map((x, i) => [x.date, i]));
  let hit = 0;
  let stopped = 0;
  let n = 0;
  for (const t of trades) {
    const ei = byDate.get(t.entryDate);
    if (ei == null) continue;
    n++;
    const tgt = t.entry * (1 + targetPct / 100);
    const stp = t.entry * (1 - stopPct / 100);
    for (let j = ei; j < Math.min(c.length, ei + days); j++) {
      const b = c[j]!;
      if (b.low <= stp) { stopped++; break; }
      if (b.high >= tgt) { hit++; break; }
    }
  }
  return { n, hit, stopped, probability: n ? r2(hit / n) : null };
}

/** Candidate stops for a held position, each with its % from the entry price. */
export function suggestedStops(c: readonly Candle[], price: number, entry: number, det: IchimokuDetail, basics: DailyBasics) {
  const n = c.length - 1;
  const sw = swings(c.map((x) => x.high), c.map((x) => x.low), 3).lows.filter((l) => l.index >= n - 30 && l.price < price).at(-1);
  const at = basics.atr14;
  const out = [
    { method: 'Just under Kijun (Kijun x 0.997)', price: det.kijun * 0.997 },
    sw ? { method: `Below recent swing low (${c[sw.index]!.date})`, price: sw.price * 0.998 } : null,
    at != null ? { method: '1 ATR below price', price: price - at } : null,
    at != null ? { method: '1.5 ATR below price', price: price - 1.5 * at } : null,
    at != null ? { method: 'Trade-plan rule (tighter of Kijun / swing low / 1.75 ATR, from entry)', price: chooseStop(entry, det.kijun, at, sw?.price ?? null) } : null,
  ].filter((x): x is { method: string; price: number } => !!x && Number.isFinite(x.price) && x.price > 0);
  return out.map((x) => ({ method: x.method, price: r2(x.price)!, pctFromEntry: pctFrom(entry, x.price)!, pctFromPrice: pctFrom(price, x.price)!, alreadyBelowPrice: x.price < price }));
}
