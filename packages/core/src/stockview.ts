/**
 * The per-stock numbers shown by the web app (Scanner, Desk) and returned by the MCP tools, one function each, so
 * the two can never disagree: day change, relative volume, the headline score and its breakdown.
 */
import type { ScoreParts } from './ichimoku';
import type { LiveLevels, ScoreValues } from './livescore';
import { withPrevClose, type Quote } from './quote';
import type { SnapshotRow } from './snapshot';
import { istDate } from './time';

export type MarketStatus = 'pre_open' | 'open' | 'closed' | 'holiday' | 'unknown';

/** A quote older than this during market hours is not "live". */
export const STALE_MS = 5 * 60_000;

/** ISO timestamp in IST, e.g. 2026-12-10T10:05:12+05:30. */
export function isoIst(ms: number): string {
  return new Date(ms + 5.5 * 3_600_000).toISOString().replace(/\.\d{3}Z$/, '+05:30');
}

/**
 * Expected share of a normal day's volume already traded at `ts` (0.1-1). NSE volume is front-loaded (heavy first
 * hour), so a straight time fraction would overstate early-session volume multiples; t^0.7 is a simple fit.
 */
export function sessionFraction(ts: number): number {
  const ist = new Date(ts + 5.5 * 3_600_000);
  const min = ist.getUTCHours() * 60 + ist.getUTCMinutes() - (9 * 60 + 15);
  const t = Math.min(1, Math.max(0, min / 375));
  return Math.min(1, Math.max(0.1, t ** 0.7));
}

/** True when the quote belongs to a later session than the snapshot's last completed bar. */
export const isNewSession = (row: Pick<SnapshotRow, 'date'>, q: Pick<Quote, 'ts' | 'session'> | undefined): q is Quote =>
  !!q && !!row.date && (q.session ?? istDate(q.ts)) > row.date;

export interface PriceView {
  price: number;
  /** Official previous session close the change is measured from. */
  prevClose: number | null;
  changeAbs: number | null;
  /** Signed: negative means down from the previous close. */
  todayPct: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
  /** Epoch ms the price belongs to. */
  ts: number;
  /** Live: a fresh quote while the market is open. */
  live: boolean;
  /** Why the price is not live (market closed, stale quote, no quote). Null when live. */
  staleReason: string | null;
  /** 'live_quote' | 'last_quote' (market not open) | 'snapshot_close' (no quote at all). */
  basis: 'live_quote' | 'last_quote' | 'snapshot_close';
}

/**
 * Price and day change. With a quote: change = price - previous close, where a missing previous close is filled from
 * the snapshot (the last completed session's close once a new session has opened). Without a quote: the snapshot's
 * own close and its change on that date. Never mixes the two (that is how yesterday's +1.94% once showed as today's).
 */
export function priceView(
  row: Pick<SnapshotRow, 'close' | 'prevClose' | 'date'>,
  quote: Quote | undefined,
  ctx: { now?: number; market?: MarketStatus; stale?: boolean } = {},
): PriceView {
  if (!quote) {
    const pc = row.prevClose > 0 ? row.prevClose : null;
    const ch = pc != null ? row.close - pc : null;
    return { price: row.close, prevClose: pc, changeAbs: ch, todayPct: ch != null && pc ? (ch / pc) * 100 : null, open: null, high: null, low: null, volume: null,
      ts: Date.parse(`${row.date}T15:30:00+05:30`) || 0, live: false, staleReason: `no quote: last close of ${row.date}`, basis: 'snapshot_close' };
  }
  const q = withPrevClose(quote, row as SnapshotRow);
  const pc = q.prevClose && q.prevClose > 0 ? q.prevClose : null;
  const ch = pc != null ? q.ltp - pc : null;
  const now = ctx.now ?? Date.now();
  const age = now - q.ts;
  let staleReason: string | null = null;
  if (ctx.stale) staleReason = 'data provider refused a fresh quote; showing the last good one';
  else if (ctx.market && ctx.market !== 'open') staleReason = `market ${ctx.market.replace('_', '-')}: last traded price`;
  else if (age > STALE_MS) staleReason = `quote is ${Math.round(age / 60_000)} min old`;
  return {
    price: q.ltp, prevClose: pc, changeAbs: ch, todayPct: ch != null && pc ? (ch / pc) * 100 : null,
    open: q.open, high: q.high, low: q.low, volume: q.volume, ts: q.ts,
    live: staleReason === null, staleReason, basis: ctx.market && ctx.market !== 'open' ? 'last_quote' : 'live_quote',
  };
}

/** 20-session average volume (shares) the RVOL is measured against. */
export function avgVolume20(row: Pick<SnapshotRow, 'close' | 'turnoverCr'> & { lv?: LiveLevels }): number | null {
  if (row.lv?.v20) return row.lv.v20;
  return row.close > 0 && row.turnoverCr > 0 ? (row.turnoverCr * 1e7) / row.close : null;
}

/**
 * The one relative-volume figure. During a session after the snapshot: today's volume so far, projected to a full day
 * (front-loaded curve), over the 20-session average. Otherwise: the last completed session's RVOL from the snapshot.
 */
export function rvolOf(row: SnapshotRow, quote: Quote | undefined): { rvol: number | null; basis: 'today_projected' | 'last_session' } {
  if (isNewSession(row, quote) && quote.volume != null && quote.volume > 0) {
    const avg = avgVolume20(row);
    if (avg) return { rvol: quote.volume / sessionFraction(quote.ts) / avg, basis: 'today_projected' };
  }
  return { rvol: Number.isFinite(row.rvol) ? row.rvol : null, basis: 'last_session' };
}

/**
 * Headline Ichimoku score: whole points only. The score is a weighted sum (cloud 2, Tenkan/Kijun 2, span colour 1,
 * volume 1, Kijun distance 1 = 7); moderate volume (RVOL 1.0-1.2) earns half a point, which is shown separately.
 * Truncated toward zero, so the band (thresholds 2, 4, 6) never changes.
 */
export const displayScore = (points: number): number => Math.trunc(points) + 0;
export const hasHalfPoint = (points: number): boolean => Math.abs(points - Math.trunc(points)) >= 0.25;

export interface ScoreCondition {
  name: string;
  /** Points earned (signed: bearish conditions subtract). */
  points: number;
  maxPoints: number;
  passed: boolean;
  value: string;
  threshold: string;
  why: string;
}

const f2 = (x: number) => (Math.round(x * 100) / 100).toString();

/** The five weighted conditions behind a score, from the same parts and values the score was computed from. */
export function scoreBreakdown(parts: ScoreParts, v: ScoreValues, cfg = { rvolStrong: 1.2, rvolOk: 1.0, kijunProximity: 0.06 }): ScoreCondition[] {
  const dist = (v.price - v.kijun) / v.kijun;
  const where = v.price > v.cloudTop ? 'above' : v.price < v.cloudBottom ? 'below' : 'inside';
  return [
    { name: 'Price vs cloud', points: parts.cloud, maxPoints: 2, passed: parts.cloud > 0, value: `price ${f2(v.price)} ${where} cloud ${f2(v.cloudBottom)}-${f2(v.cloudTop)}`, threshold: 'above the cloud top (+2), below the bottom (-2)', why: `Price is ${where} the cloud.` },
    { name: 'Tenkan vs Kijun', points: parts.tenkanKijun, maxPoints: 2, passed: parts.tenkanKijun > 0, value: `Tenkan ${f2(v.tenkan)} vs Kijun ${f2(v.kijun)}`, threshold: 'Tenkan above Kijun (+2), below (-1)', why: v.tenkan > v.kijun ? 'Tenkan above Kijun: short-term momentum up.' : v.tenkan < v.kijun ? 'Tenkan below Kijun.' : 'Tenkan equals Kijun.' },
    { name: 'Cloud colour ahead', points: parts.spanColour, maxPoints: 1, passed: parts.spanColour > 0, value: `Span A ${f2(v.spanA)} vs Span B ${f2(v.spanB)}`, threshold: 'Span A above Span B (+1), below (-1)', why: v.spanA > v.spanB ? 'Future cloud is green (bullish).' : v.spanA < v.spanB ? 'Future cloud is red (bearish).' : 'Spans equal.' },
    { name: 'Volume', points: parts.volume, maxPoints: 1, passed: Math.abs(parts.volume) >= 1, value: v.rvol == null ? 'RVOL unknown' : `RVOL ${f2(v.rvol)}x`, threshold: `> ${cfg.rvolStrong}x full point, ${cfg.rvolOk}-${cfg.rvolStrong}x half point (in the trend's direction)`, why: v.rvol == null ? 'No volume yet.' : v.rvol > cfg.rvolStrong ? 'Strong volume.' : v.rvol > cfg.rvolOk ? 'Moderate volume: half point.' : 'Volume at or below normal: no point.' },
    { name: 'Distance to Kijun', points: parts.kijunDistance, maxPoints: 1, passed: parts.kijunDistance !== 0, value: `${f2(dist * 100)}% from Kijun`, threshold: `0 to ${cfg.kijunProximity * 100}% above Kijun in an uptrend (mirror in a downtrend)`, why: Math.abs(dist) <= cfg.kijunProximity ? 'Close to Kijun: a tight stop is possible.' : `More than ${cfg.kijunProximity * 100}% from Kijun: extended.` },
  ];
}

/**
 * Upstox market status (NORMAL_OPEN, PRE_OPEN_START, NORMAL_CLOSE, ...) to one of five states. A closed market on a
 * weekday during normal hours (09:15-15:30 IST) is a holiday.
 */
export function marketStatusOf(raw: string | null | undefined, now: number): MarketStatus {
  if (!raw) return 'unknown';
  if (raw === 'NORMAL_OPEN') return 'open';
  if (raw.startsWith('PRE_OPEN')) return 'pre_open';
  const ist = new Date(now + 5.5 * 3_600_000);
  const min = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const weekday = ist.getUTCDay() >= 1 && ist.getUTCDay() <= 5;
  return weekday && min >= 9 * 60 + 15 && min < 15 * 60 + 30 && /CLOSE/.test(raw) ? 'holiday' : 'closed';
}
