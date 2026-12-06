import { highest, lowest, relativeVolume } from './indicators';
import type { Candle, Series } from './types';

export interface IchimokuConfig {
  tenkan: number;
  kijun: number;
  spanB: number;
  displacement: number;
  /** Max distance above Kijun (fraction) that still earns the proximity point. */
  kijunProximity: number;
  rvolStrong: number; // > this => +1
  rvolOk: number; // > this => +0.5
  volumeAvgPeriod: number;
  /**
   * Which cloud price is compared with. 'displaced' (default, classic Hosoda and what every chart draws): the spans
   * computed `displacement` bars ago, i.e. the cloud plotted under today's candle. 'current': today's spans before
   * shifting; hugs price in trends and whipsaws far more. Span colour (future cloud) always uses today's spans.
   */
  cloudMode: 'displaced' | 'current';
}

export const DEFAULT_ICHIMOKU: IchimokuConfig = {
  tenkan: 9,
  kijun: 26,
  spanB: 52,
  displacement: 26,
  kijunProximity: 0.06,
  rvolStrong: 1.2,
  rvolOk: 1.0,
  volumeAvgPeriod: 20,
  cloudMode: 'displaced',
};

export interface IchimokuSeries {
  tenkan: Series;
  kijun: Series;
  /** Same-session spans: value computed at bar i, NOT shifted. Used for the current-bar signal. */
  spanA: Series;
  spanB: Series;
  /** Standard displaced cloud for charts: length n + displacement; index j holds the span computed at bar j - displacement. */
  cloudA: Series;
  cloudB: Series;
  /** Chart chikou: index j holds close[j + displacement]; the last `displacement` entries are NaN. */
  chikou: Series;
}

const mid = (h: Series, l: Series): Series => h.map((v, i) => (v + l[i]!) / 2);

export function ichimoku(candles: readonly Candle[], cfg: IchimokuConfig = DEFAULT_ICHIMOKU): IchimokuSeries {
  const high = candles.map((c) => c.high);
  const low = candles.map((c) => c.low);
  const close = candles.map((c) => c.close);
  const n = candles.length;
  const tenkan = mid(highest(high, cfg.tenkan), lowest(low, cfg.tenkan));
  const kijun = mid(highest(high, cfg.kijun), lowest(low, cfg.kijun));
  const spanA = tenkan.map((t, i) => (t + kijun[i]!) / 2);
  const spanB = mid(highest(high, cfg.spanB), lowest(low, cfg.spanB));
  const d = cfg.displacement;
  const shift = (s: Series): Series => [...new Array<number>(d).fill(NaN), ...s];
  const chikou: Series = new Array<number>(n).fill(NaN);
  for (let j = 0; j + d < n; j++) chikou[j] = close[j + d]!;
  return { tenkan, kijun, spanA, spanB, cloudA: shift(spanA), cloudB: shift(spanB), chikou };
}

export type Band =
  | 'STRONG_BULLISH'
  | 'BULLISH_WATCHLIST'
  | 'BUILDING_BULLISH'
  | 'NEUTRAL'
  | 'BUILDING_BEARISH'
  | 'BEARISH_WATCHLIST'
  | 'STRONG_BEARISH';

export type CloudState = 'ABOVE' | 'INSIDE' | 'BELOW';

export function bandOf(score: number): Band {
  if (score >= 6) return 'STRONG_BULLISH';
  if (score >= 4) return 'BULLISH_WATCHLIST';
  if (score >= 2) return 'BUILDING_BULLISH';
  if (score <= -6) return 'STRONG_BEARISH';
  if (score <= -4) return 'BEARISH_WATCHLIST';
  if (score <= -2) return 'BUILDING_BEARISH';
  return 'NEUTRAL';
}

export interface ScoreParts {
  cloud: number;
  tenkanKijun: number;
  spanColour: number;
  volume: number;
  kijunDistance: number;
}

export interface BarState {
  index: number;
  date: string;
  score: number;
  parts: ScoreParts;
  band: Band;
  cloudState: CloudState;
  cloudTop: number;
  cloudBottom: number;
  /** (close - kijun) / kijun */
  kijunDistance: number;
  /** price above cloud, Tenkan above Kijun, Span A above Span B. */
  bullishConditions: boolean;
  bearishConditions: boolean;
  /** true when computed on a not-yet-completed bar. Never feeds confirmation. */
  provisional: boolean;
}

export const cloudStateOf = (close: number, a: number, b: number): CloudState => {
  const top = Math.max(a, b);
  const bottom = Math.min(a, b);
  return close > top ? 'ABOVE' : close < bottom ? 'BELOW' : 'INSIDE';
};

/**
 * Score bar `i`. Price-vs-cloud uses the cloud chosen by `cfg.cloudMode` (default: the displaced cloud drawn under
 * bar i); Span A vs B (cloud colour) uses today's spans, i.e. the future cloud.
 *
 * Volume and Kijun-distance points are directional: they add to a bullish read and subtract from a
 * bearish one (mirror), so heavy volume on a falling stock deepens the bearish score rather than
 * lifting it toward neutral. Direction = sign of (cloud + Tenkan/Kijun) points.
 */
export function scoreBar(
  candles: readonly Candle[],
  ich: IchimokuSeries,
  rvol: Series,
  i: number,
  cfg: IchimokuConfig = DEFAULT_ICHIMOKU,
  provisional = false,
): BarState | null {
  const c = candles[i];
  const t = ich.tenkan[i];
  const k = ich.kijun[i];
  const a = ich.spanA[i];
  const b = ich.spanB[i];
  const disp = cfg.cloudMode !== 'current';
  const ca = disp ? ich.cloudA[i] : a;
  const cb = disp ? ich.cloudB[i] : b;
  if (!c || [t, k, a, b, ca, cb].some((v) => v === undefined || Number.isNaN(v))) return null;
  const tk = t!;
  const kj = k!;
  const sa = a!;
  const sb = b!;
  const cloudState = cloudStateOf(c.close, ca!, cb!);
  const cloud = cloudState === 'ABOVE' ? 2 : cloudState === 'BELOW' ? -2 : 0;
  const tenkanKijun = tk > kj ? 2 : tk < kj ? -1 : 0;
  const spanColour = sa > sb ? 1 : sa < sb ? -1 : 0;
  const dir = Math.sign(cloud + tenkanKijun);
  const rv = rvol[i]!;
  const volPts = Number.isNaN(rv) ? 0 : rv > cfg.rvolStrong ? 1 : rv > cfg.rvolOk ? 0.5 : 0;
  const dist = (c.close - kj) / kj;
  const distPts = dir > 0 ? (dist >= 0 && dist <= cfg.kijunProximity ? 1 : 0) : dir < 0 ? (dist <= 0 && dist >= -cfg.kijunProximity ? -1 : 0) : 0;
  const parts: ScoreParts = { cloud, tenkanKijun, spanColour, volume: dir * volPts, kijunDistance: distPts };
  const score = cloud + tenkanKijun + spanColour + parts.volume + distPts;
  return {
    index: i,
    date: c.date,
    score,
    parts,
    band: bandOf(score),
    cloudState,
    cloudTop: Math.max(ca!, cb!),
    cloudBottom: Math.min(ca!, cb!),
    kijunDistance: dist,
    bullishConditions: cloudState === 'ABOVE' && tk > kj && sa > sb,
    bearishConditions: cloudState === 'BELOW' && tk < kj && sa < sb,
    provisional,
  };
}

export interface CrossEvent {
  index: number;
  date: string;
  kind: 'PRICE_CLOUD' | 'PRICE_KIJUN' | 'TENKAN_KIJUN' | 'CHIKOU_PRICE' | 'SPAN_AB';
  direction: 'BULL' | 'BEAR';
  /** Classic strength by where the cross happens vs the cloud: bullish above = STRONG, inside = NEUTRAL, below = WEAK (mirrored for bearish). Null for the cloud breakout itself. */
  strength: 'STRONG' | 'NEUTRAL' | 'WEAK' | null;
  close: number;
}

/** Most recent event of each kind, newest first: the one-line-per-signal summary charting sites show. */
export function latestSignals(events: readonly CrossEvent[]): CrossEvent[] {
  const m = new Map<string, CrossEvent>();
  for (const e of events) m.set(e.kind, e);
  return [...m.values()].sort((a, b) => b.index - a.index);
}

export interface Analysis {
  ich: IchimokuSeries;
  states: (BarState | null)[];
  /** Last completed bar's state. */
  last: BarState | null;
  /** Bullish conditions held on the last two completed closes. */
  confirmedBullish: boolean;
  confirmedBearish: boolean;
  journey: SetupJourney | null;
  events: CrossEvent[];
}

export interface SetupJourney {
  direction: 'BULL' | 'BEAR';
  /** Consecutive completed bars the directional conditions have held (including today). */
  tenure: number;
  startIndex: number;
  startDate: string;
  startClose: number;
  /** (last close - start close) / start close */
  moveSinceStart: number;
  /** Confirmation needs two closes, so a tenure of 1 is "pending". */
  confirmed: boolean;
}

/** Analyse completed daily candles only. Provisional/live state is separate: see `liveState`. */
export function analyse(candles: readonly Candle[], cfg: IchimokuConfig = DEFAULT_ICHIMOKU): Analysis {
  const ich = ichimoku(candles, cfg);
  const rvol = relativeVolume(
    candles.map((c) => c.volume),
    cfg.volumeAvgPeriod,
  );
  const states = candles.map((_, i) => scoreBar(candles, ich, rvol, i, cfg));
  const n = candles.length;
  const last = states[n - 1] ?? null;
  const prev = states[n - 2] ?? null;
  const confirmedBullish = !!(last?.bullishConditions && prev?.bullishConditions);
  const confirmedBearish = !!(last?.bearishConditions && prev?.bearishConditions);

  let journey: SetupJourney | null = null;
  if (last && (last.bullishConditions || last.bearishConditions)) {
    const bull = last.bullishConditions;
    let s = n - 1;
    while (s - 1 >= 0 && (bull ? states[s - 1]?.bullishConditions : states[s - 1]?.bearishConditions)) s--;
    const startClose = candles[s]!.close;
    journey = {
      direction: bull ? 'BULL' : 'BEAR',
      tenure: n - s,
      startIndex: s,
      startDate: candles[s]!.date,
      startClose,
      moveSinceStart: (candles[n - 1]!.close - startClose) / startClose,
      confirmed: n - s >= 2,
    };
  }
  return { ich, states, last, confirmedBullish, confirmedBearish, journey, events: crossEvents(candles, ich, states, cfg) };
}

export function crossEvents(
  candles: readonly Candle[],
  ich: IchimokuSeries,
  states: readonly (BarState | null)[],
  cfg: IchimokuConfig = DEFAULT_ICHIMOKU,
): CrossEvent[] {
  const out: CrossEvent[] = [];
  const d = cfg.displacement;
  const push = (i: number, kind: CrossEvent['kind'], direction: CrossEvent['direction']) => {
    const st = states[i]!.cloudState;
    const strength = kind === 'PRICE_CLOUD' ? null : st === 'INSIDE' ? 'NEUTRAL' : (st === 'ABOVE') === (direction === 'BULL') ? 'STRONG' : 'WEAK';
    out.push({ index: i, date: candles[i]!.date, kind, direction, strength, close: candles[i]!.close });
  };
  for (let i = 1; i < candles.length; i++) {
    const s = states[i];
    const p = states[i - 1];
    if (!s || !p) continue;
    if (s.cloudState === 'ABOVE' && p.cloudState !== 'ABOVE') push(i, 'PRICE_CLOUD', 'BULL');
    if (s.cloudState === 'BELOW' && p.cloudState !== 'BELOW') push(i, 'PRICE_CLOUD', 'BEAR');
    const c = candles[i]!.close;
    const pc = candles[i - 1]!.close;
    const k = ich.kijun[i]!;
    const pk = ich.kijun[i - 1]!;
    if (c > k && pc <= pk) push(i, 'PRICE_KIJUN', 'BULL');
    if (c < k && pc >= pk) push(i, 'PRICE_KIJUN', 'BEAR');
    const t = ich.tenkan[i]!;
    const pt = ich.tenkan[i - 1]!;
    if (t > k && pt <= pk) push(i, 'TENKAN_KIJUN', 'BULL');
    if (t < k && pt >= pk) push(i, 'TENKAN_KIJUN', 'BEAR');
    if (i - d - 1 >= 0) {
      const now = c - candles[i - d]!.close;
      const before = pc - candles[i - 1 - d]!.close;
      if (now > 0 && before <= 0) push(i, 'CHIKOU_PRICE', 'BULL');
      if (now < 0 && before >= 0) push(i, 'CHIKOU_PRICE', 'BEAR');
    }
    if (s.cloudTop !== undefined) {
      const a = ich.spanA[i]!;
      const b = ich.spanB[i]!;
      const pa = ich.spanA[i - 1]!;
      const pb = ich.spanB[i - 1]!;
      if (a > b && pa <= pb) push(i, 'SPAN_AB', 'BULL');
      if (a < b && pa >= pb) push(i, 'SPAN_AB', 'BEAR');
    }
  }
  return out;
}

/**
 * Intraday/provisional read: append a not-yet-complete bar built from the live quote and score it.
 * The result is flagged `provisional` and is never used for confirmation.
 */
export function liveState(
  completed: readonly Candle[],
  live: { date: string; ltp: number; high: number; low: number; open: number; volume: number },
  cfg: IchimokuConfig = DEFAULT_ICHIMOKU,
): BarState | null {
  const bar: Candle = { date: live.date, open: live.open, high: live.high, low: live.low, close: live.ltp, volume: live.volume };
  const all = [...completed, bar];
  const ich = ichimoku(all, cfg);
  const rvol = relativeVolume(
    all.map((c) => c.volume),
    cfg.volumeAvgPeriod,
  );
  return scoreBar(all, ich, rvol, all.length - 1, cfg, true);
}
