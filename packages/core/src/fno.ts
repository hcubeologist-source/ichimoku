/**
 * Futures & options view of the scanner: which stocks have F&O, their contract (lot, expiry, strike step), short-side
 * history for bearish setups, and the setup metrics per lot in rupees. Pure: the pipeline passes the instrument master.
 *
 * Short-side history: the long backtest is run on the mirrored price series (p -> K/p, high and low swap). A long on
 * the mirror is a short on the stock: its return g maps back exactly as s = g / (1 + g). Probes are placed at the
 * mirrored equivalents of +5/6/7% so "reached 5%" means the short really made 5%. Ichimoku lines on the mirror are
 * close to, not identical with, the mirrored lines (midpoints of 1/p differ slightly), so signals match the bearish
 * signals on the chart nearly but not exactly. Charges are the equity-delivery ones (higher than futures): conservative.
 */
import { backtestProfile, DEFAULT_SIM, type Trade } from './backtest';
import type { Candle } from './types';
import type { RawInstrument } from './instruments';
import { addSessions, expectOf, priorOf, type Expectation } from './expectation';
import { stopOf, type SetupMetrics } from './metrics';
import type { SnapshotRow } from './snapshot';
import { istDate } from './time';

/** Contract details carried on a snapshot row (kept short: it ships to every browser). */
export interface FoInfo {
  /** Near-month futures lot size and expiry (YYYY-MM-DD, IST). */
  lot: number;
  exp: string;
  /** Next-month lot and expiry: lots are revised, so they can differ. */
  nlot?: number;
  nexp?: string;
  /** Strike interval of near-month options around the last close. */
  step?: number;
}

/** Raw F&O fields the Upstox master carries beyond RawInstrument. */
type RawFo = RawInstrument & { expiry?: number; underlying_key?: string; underlying_type?: string; strike_price?: number };

/**
 * Stock F&O contracts by underlying cash key (NSE_EQ|ISIN). Only expiries on or after `today` count.
 * `closeOf` gives the last close so the strike step is read near the money.
 */
export function foContracts(master: readonly RawInstrument[], today: string, closeOf?: (key: string) => number | undefined): Map<string, FoInfo> {
  const futs = new Map<string, { exp: string; lot: number }[]>();
  const strikes = new Map<string, Map<string, number[]>>();
  for (const r0 of master) {
    const r = r0 as RawFo;
    if (r.segment !== 'NSE_FO' || !r.underlying_key?.startsWith('NSE_EQ|') || !r.expiry) continue;
    const exp = istDate(r.expiry);
    if (exp < today) continue;
    if (r.instrument_type === 'FUT') {
      const l = futs.get(r.underlying_key) ?? [];
      l.push({ exp, lot: r.lot_size ?? 0 });
      futs.set(r.underlying_key, l);
    } else if ((r.instrument_type === 'CE' || r.instrument_type === 'PE') && r.strike_price) {
      const m = strikes.get(r.underlying_key) ?? new Map<string, number[]>();
      const l = m.get(exp) ?? [];
      l.push(r.strike_price);
      m.set(exp, l);
      strikes.set(r.underlying_key, m);
    }
  }
  const out = new Map<string, FoInfo>();
  for (const [key, l] of futs) {
    l.sort((a, b) => (a.exp < b.exp ? -1 : 1));
    const near = l[0]!;
    if (!(near.lot > 0)) continue;
    const info: FoInfo = { lot: near.lot, exp: near.exp };
    const next = l.find((x) => x.exp > near.exp);
    if (next) [info.nlot, info.nexp] = [next.lot, next.exp];
    const ks = strikes.get(key)?.get(near.exp);
    const step = ks ? strikeStep(ks, closeOf?.(key)) : null;
    if (step) info.step = step;
    out.set(key, info);
  }
  return out;
}

const STEPS = [0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000];

/**
 * Strike interval near the money: the smallest standard step whose every multiple in the near-money range is listed.
 * Adjusted contracts after a corporate action add odd strikes (INFY 1114, 1134 between 1120, 1140): those are ignored.
 */
export function strikeStep(strikes: readonly number[], price?: number): number | null {
  let s = [...new Set(strikes)].sort((a, b) => a - b);
  if (price && price > 0) {
    const near = s.filter((x) => Math.abs(x / price - 1) <= 0.1);
    if (near.length >= 3) s = near;
  }
  if (s.length < 3) return null;
  const have = new Set(s.map((x) => Math.round(x * 100)));
  const [lo, hi] = [s[0]!, s.at(-1)!];
  for (const g of STEPS) {
    const first = Math.ceil(lo / g - 1e-9) * g;
    let n = 0;
    let ok = true;
    for (let x = first; x <= hi + 1e-9; x += g) {
      n++;
      if (!have.has(Math.round(x * 100))) { ok = false; break; }
    }
    if (ok && n >= 3) return g;
  }
  return null;
}

/** Price mirror p -> K/p (K = first close squared keeps levels in the same range). High and low swap. */
export function mirrorCandles(c: readonly Candle[]): Candle[] {
  const K = (c[0]?.close ?? 1) ** 2;
  return c.map((x) => ({ date: x.date, open: K / x.open, high: K / x.low, low: K / x.high, close: K / x.close, volume: x.volume }));
}

const SHORT_PROBES = [5, 6, 7];
const toMirror = (s: number) => (100 * (s / 100)) / (1 - s / 100); // short gain % -> mirrored long gain %
const fromMirror = (g: number) => (100 * (g / 100)) / (1 + g / 100); // mirrored long gain % -> short gain %
const r2 = (x: number) => Math.round(x * 100) / 100;

/**
 * Past bearish signals on this stock, traded short: same rules as the long desk (score 4+ on the mirror, confirmed,
 * within 6% of Kijun, entry next open, stop above Kijun / swing high / 1.75 ATR, exit at +5% or after 10 sessions).
 * Returned trades are in short terms: mfePct = best fall %, reached[5] = fell 5% before the stop.
 */
export function shortTrades(c: readonly Candle[]): Trade[] {
  if (c.length < 120) return [];
  const K = (c[0]!.close) ** 2;
  const mirrored = backtestProfile(mirrorCandles(c), { ...DEFAULT_SIM, targetsPct: SHORT_PROBES.map(toMirror), exitTargetPct: toMirror(DEFAULT_SIM.exitTargetPct) });
  return mirrored.map((t) => {
    const reached: Record<number, number | null> = {};
    SHORT_PROBES.forEach((p) => (reached[p] = t.reached[toMirror(p)] ?? null));
    return {
      ...t,
      entry: r2(K / t.entry),
      stop: r2(K / t.stop),
      exit: r2(K / t.exit),
      mfePct: r2(fromMirror(t.mfePct)),
      maePct: r2(fromMirror(t.maePct)),
      netPct: r2(fromMirror(t.netPct)),
      reached,
    };
  });
}

/** Short-side expectation (shrunk towards all F&O stocks' short signals), like `exp` for longs. */
export function shortExpectation(trades: readonly Trade[], pooledShort: readonly Trade[]): Expectation {
  return expectOf(trades, priorOf(pooledShort));
}

export type FoSide = 'long' | 'short';

export interface FoSetup extends SetupMetrics {
  side: FoSide;
  /** Stop price and how it was chosen (Kijun or ATR; mirrored above the price for shorts). */
  stop: number | null;
  /** Rupee figures per lot at `price`, for the contract the expected move fits into. */
  lot: number;
  contractValue: number;
  riskPerLot: number | null;
  rewardPerLot: number | null;
  /** Contract to use: near month, or next month when the expected date falls after near expiry. */
  expiry: string;
  expiryNote: string | null;
  sessionsToExpiry: number;
  expectedBy: string | null;
  /** At-the-money strike (option idea), null without a strike step. */
  atmStrike: number | null;
  optionType: 'CE' | 'PE';
}

/** Trading sessions from `from` (exclusive) to `to` (inclusive), weekends skipped. */
export function sessionsBetween(from: string, to: string): number {
  let n = 0;
  for (let d = from; d < to && n < 400; ) {
    d = addSessions(d, 1);
    if (d <= to) n++;
  }
  return n;
}

/** Long when the score is 2+, short when it is -2 or below, none in between. */
export const foSideOf = (score: number): FoSide | null => (score >= 2 ? 'long' : score <= -2 ? 'short' : null);

/** Stop for a short: the lower of Kijun + 0.3% and price + 1.75 ATR above the price, never closer than one ATR. */
export function shortStopOf(row: Pick<SnapshotRow, 'close' | 'kijunPct' | 'atrPct'>, price = row.close): { stop: number; pct: number; method: 'kijun' | 'atr_1.75' | 'atr_floor' } | null {
  if (!(price > 0) || !(row.close > 0)) return null;
  const kijun = row.close / (1 + row.kijunPct / 100);
  const atr = (row.atrPct / 100) * row.close;
  const opts = [{ s: kijun * 1.003, m: 'kijun' as const }, { s: price + 1.75 * atr, m: 'atr_1.75' as const }].filter((x) => Number.isFinite(x.s) && x.s > price);
  const best = opts.length ? opts.reduce((a, b) => (b.s < a.s ? b : a)) : { s: price + 1.75 * atr, m: 'atr_1.75' as const };
  let pct = ((best.s - price) / price) * 100;
  let method: 'kijun' | 'atr_1.75' | 'atr_floor' = best.m;
  const floor = Math.max(1, row.atrPct || 0);
  if (!Number.isFinite(pct) || pct <= 0) return null;
  if (pct < floor) [pct, method] = [floor, 'atr_floor'];
  pct = Math.round(pct * 10) / 10;
  return { stop: r2(price * (1 + pct / 100)), pct, method };
}

/**
 * The F&O setup for one row at `price`: side from the score, the matching history (exp for longs, expS for shorts),
 * stop, reward:risk, and rupees per lot. Null for stocks without F&O or without a directional score.
 */
export function foSetup(row: SnapshotRow, opts: { price?: number | null; score?: number; planStopPct?: number | null; today?: string } = {}): FoSetup | null {
  const fo = row.fo;
  const side = foSideOf(opts.score ?? row.score);
  if (!fo || !side) return null;
  const price = opts.price ?? row.close;
  const e = side === 'long' ? row.exp : row.expS;
  const st = side === 'long' ? stopOf(row, price, opts.planStopPct) : shortStopOf(row, price);
  const risk = st?.pct ?? null;
  const upside = e ? e.g : null;
  const days = e ? Math.max(1, Math.round(e.d)) : null;
  const expectedBy = days != null && row.date ? addSessions(row.date, days) : null;
  const today = opts.today ?? row.date;
  const useNext = !!(expectedBy && fo.nexp && expectedBy > fo.exp);
  const expiry = useNext ? fo.nexp! : fo.exp;
  const lot = useNext ? fo.nlot ?? fo.lot : fo.lot;
  const value = r2(price * lot);
  return {
    side,
    upside,
    days,
    risk,
    rr: upside != null && risk ? r2(upside / risk) : null,
    win: e ? e.p : null,
    n: e?.n ?? 0,
    stop: st?.stop ?? null,
    lot,
    contractValue: value,
    riskPerLot: risk != null ? Math.round((value * risk) / 100) : null,
    rewardPerLot: upside != null ? Math.round((value * upside) / 100) : null,
    expiry,
    expiryNote: useNext ? `typical move comes after the ${fo.exp} expiry: next month (lot ${lot})` : null,
    sessionsToExpiry: sessionsBetween(today, expiry),
    expectedBy,
    atmStrike: fo.step ? Math.round(price / fo.step) * fo.step : null,
    optionType: side === 'long' ? 'CE' : 'PE',
  };
}
