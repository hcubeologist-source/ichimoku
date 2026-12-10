/**
 * Where a stock is in its move, and whether momentum is starting right now.
 *
 * The scanner used to surface stocks after the move (long-confirmed trends, big day gains). This module classifies
 * every row by stage so the earliest ones can be shown and alerted first:
 *
 * - STARTING: the trend is forming. Either the bullish conditions held for the first time on the last close (one
 *   close, not yet confirmed), or the score rose by 3+ points over the last 5 sessions, and price is still within
 *   6% of Kijun. Live: the intraday read turns bullish on above-normal volume before the close (`momentumStart`).
 * - FRESH: confirmed on two closes, 2-5 sessions old, not extended.
 * - PULLBACK: an older confirmed trend that has come back to 0-2% from Kijun (a low-risk re-entry zone).
 * - TRENDING: an older confirmed trend, 2-6% from Kijun.
 * - EXTENDED: more than 6% from Kijun in the trend's direction: late, the stop is far, do not chase.
 * - BUILDING: score 2+ but not confirmed and not rising fast.
 * - NONE: no direction (score between -2 and 2).
 *
 * Everything mirrors for bearish rows (used by F&O shorts and option sellers).
 */
import type { BoardRow } from './alerts';
import type { SnapshotRow } from './snapshot';
import { NIFTY_100, NIFTY_MIDCAP_150 } from './indexLists';

export type Stage = 'STARTING' | 'FRESH' | 'PULLBACK' | 'TRENDING' | 'BUILDING' | 'EXTENDED' | 'NONE';
export type Dir = 1 | -1 | 0;

export const STAGE_ORDER: Record<Stage, number> = { STARTING: 0, FRESH: 1, PULLBACK: 2, TRENDING: 3, BUILDING: 4, EXTENDED: 5, NONE: 6 };
export const STAGE_LABEL: Record<Stage, string> = {
  STARTING: 'Starting', FRESH: 'Fresh', PULLBACK: 'Pullback', TRENDING: 'Trending', BUILDING: 'Building', EXTENDED: 'Extended', NONE: 'No trend',
};

/** Max distance from Kijun (in the trend's direction) before a move counts as extended. */
export const EXTENDED_PCT = 6;

/** Direction of a score: +1 bullish (2 or more), -1 bearish (-2 or less), 0 none. */
export const dirOf = (score: number): Dir => (score >= 2 ? 1 : score <= -2 ? -1 : 0);

/**
 * Score change over the stored history (last close minus the close 5 sessions earlier). Null before the pipeline
 * stores `hist`.
 */
export function scoreChange(row: Pick<SnapshotRow, 'score' | 'hist'>): number | null {
  const h = row.hist;
  if (!h || h.length < 2) return null;
  return Math.round((row.score - h[0]!) * 2) / 2;
}

export interface StageView {
  stage: Stage;
  dir: Dir;
  /** True when the stage comes from today's live read (momentum starting intraday). */
  live: boolean;
  why: string;
}

/** Daily stage from the last close (see the module comment). */
export function stageOf(row: Pick<SnapshotRow, 'score' | 'conf' | 'age' | 'kijunPct' | 'hist'>): StageView {
  const dir = dirOf(row.score);
  if (!dir) return { stage: 'NONE', dir, live: false, why: 'Score between -2 and +2: no clear direction.' };
  const side = dir > 0 ? 'above' : 'below';
  const k = dir * row.kijunPct;
  const d5 = scoreChange(row);
  const rising = d5 != null && dir * d5 >= 3;
  if (k > EXTENDED_PCT) return { stage: 'EXTENDED', dir, live: false, why: `${k.toFixed(1)}% ${side} Kijun: the move is already well under way and the stop is far.` };
  const confirmed = row.conf === dir;
  if (!confirmed) {
    if (row.age === 1) return { stage: 'STARTING', dir, live: false, why: `Every ${dir > 0 ? 'bullish' : 'bearish'} condition held for the first time on the last close; one more close confirms it.` };
    if (rising) return { stage: 'STARTING', dir, live: false, why: `Score moved ${d5! > 0 ? '+' : ''}${d5} in 5 sessions: the trend is forming.` };
    return { stage: 'BUILDING', dir, live: false, why: 'Leaning one way but not confirmed and not gaining fast.' };
  }
  if (row.age <= 5) return { stage: 'FRESH', dir, live: false, why: `Confirmed ${row.age} session${row.age === 1 ? '' : 's'} ago and only ${k.toFixed(1)}% from Kijun.` };
  if (k >= 0 && k <= 2) return { stage: 'PULLBACK', dir, live: false, why: `A ${row.age}-session trend back within ${k.toFixed(1)}% of Kijun: a tight stop is possible.` };
  return { stage: 'TRENDING', dir, live: false, why: `A ${row.age}-session trend, ${k.toFixed(1)}% from Kijun.` };
}

export interface MomentumStart {
  dir: 1 | -1;
  /** Higher = stronger start (used to order the list and pick the top alerts). */
  strength: number;
  reasons: string[];
}

/** Live thresholds, exported so the info texts quote the same numbers. */
export const START_RULES = { minRvol: 1.3, minDayPct: 0.5, maxDayPct: 6, minScore: 4, minLift: 2 } as const;

/**
 * Momentum starting right now, from the live (provisional) read of today's bar. Fires when, on above-normal volume
 * and before the stock has run far today, either:
 * - price broke through the cloud today (it closed inside or on the other side yesterday), or
 * - the live score is 4+ and at least 2 points higher than at the last close, or
 * - the daily stage was already STARTING and today extends it.
 * Not when the day move is already above 6% or price is more than 6% from Kijun (late), or liquidity is poor.
 */
export function momentumStart(b: Pick<BoardRow, 'row' | 'now' | 'dayPct' | 'projRvol'>): MomentumStart | null {
  const { row: r, now } = b;
  if (!now || b.dayPct == null || b.projRvol == null || r.liq === 'POOR') return null;
  const dir: 1 | -1 | 0 = now.score >= START_RULES.minScore ? 1 : now.score <= -START_RULES.minScore ? -1 : 0;
  if (!dir) return null;
  const day = dir * b.dayPct;
  if (b.projRvol < START_RULES.minRvol || day < START_RULES.minDayPct || day > START_RULES.maxDayPct) return null;
  if (dir * now.kijunPct > EXTENDED_PCT) return null;
  const lift = dir * (now.score - r.score);
  const cloudBreak = dir > 0 ? now.cloud === 'ABOVE' && r.cloud !== 'ABOVE' : now.cloud === 'BELOW' && r.cloud !== 'BELOW';
  const daily = stageOf(r);
  const reasons: string[] = [];
  if (cloudBreak) reasons.push(dir > 0 ? 'broke above the cloud today' : 'broke below the cloud today');
  if (lift >= START_RULES.minLift) reasons.push(`score ${Math.trunc(r.score)} → ${Math.trunc(now.score)} today`);
  if (!reasons.length && daily.stage === 'STARTING' && daily.dir === dir) reasons.push('setup forming since the last close and extending today');
  if (!reasons.length) return null;
  reasons.push(`${b.projRvol.toFixed(1)}× normal volume`, `${b.dayPct > 0 ? '+' : ''}${b.dayPct.toFixed(1)}% today`);
  const strength = Math.round((Math.max(0, lift) + (cloudBreak ? 2 : 0) + Math.min(3, b.projRvol) + Math.min(3, day / 1.5)) * 10) / 10;
  return { dir, strength, reasons };
}

/** Stage with the live read on top: a live momentum start overrides the daily stage. */
export function liveStage(b: Pick<BoardRow, 'row' | 'now' | 'dayPct' | 'projRvol'>): StageView & { start: MomentumStart | null } {
  const start = momentumStart(b);
  if (start) return { stage: 'STARTING', dir: start.dir, live: true, why: `Live: ${start.reasons.join(', ')}.`, start };
  return { ...stageOf(b.row), start: null };
}

export type Size = 'LARGE' | 'MID' | 'SMALL';
export const SIZE_LABEL: Record<Size, string> = { LARGE: 'Large', MID: 'Mid', SMALL: 'Small' };

const sizeCache = new WeakMap<readonly SnapshotRow[], Map<string, Size>>();
/**
 * Size tier from NSE's official index lists: Nifty 100 = Large, Nifty Midcap 150 = Mid (the SEBI top-100 / next-150
 * market-cap split), everything else Small. A BSE listing takes the tier of the same symbol on NSE. The lists live in
 * indexLists.ts (scripts/update-index-lists.mjs refreshes them after each rebalance).
 */
export function sizeOf(sym: string): Size {
  return NIFTY_100.has(sym) ? 'LARGE' : NIFTY_MIDCAP_150.has(sym) ? 'MID' : 'SMALL';
}
export function sizeTiers(rows: readonly SnapshotRow[]): Map<string, Size> {
  const hit = sizeCache.get(rows);
  if (hit) return hit;
  const m = new Map<string, Size>();
  for (const r of rows) m.set(r.key, isFund(r) ? 'SMALL' : sizeOf(r.sym));
  sizeCache.set(rows, m);
  return m;
}

/** ETFs and index/liquid funds (BEES, ETF, IETF ...): not companies, kept out of the size ranks. */
export const isFund = (r: Pick<SnapshotRow, 'sym' | 'name'>) => /BEES$|ETF|IETF$|^LIQUID|GOLD|SILVER/i.test(r.sym) || /\bETF\b|EXCHANGE TRADED|INDEX FUND/i.test(r.name);
