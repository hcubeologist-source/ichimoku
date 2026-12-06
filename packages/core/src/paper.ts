/**
 * Paper trading: simulated positions that follow a Trade Plan with the SAME rules the backtester uses, so paper
 * results are comparable with the evidence. Pure functions; the browser stores the trades.
 *  - Trigger order: fills on the first session after the plan date whose high reaches the trigger (at the open if it
 *    gaps above the trigger, never above the ceiling: a gap over the ceiling cancels). Unfilled after 3 sessions: expires.
 *  - Exits: gap through the stop exits at the open; stop and target on the same bar = stop first (conservative).
 *    Half at T1 then the stop moves to cost; the rest at T2, at cost, or at the close of the time-stop session.
 *  - Slippage 0.1% each way and full delivery charges, as in the backtest.
 */
import { DEFAULT_CHARGES, sideCharges, type ChargeConfig } from './charges';
import type { Candle } from './types';

export type PaperStatus = 'PENDING' | 'OPEN' | 'CLOSED' | 'CANCELLED';
export type ExitReason = 'T1' | 'T2' | 'STOP' | 'GAP_STOP' | 'BREAKEVEN' | 'TIME' | 'MANUAL';

export interface PaperLeg {
  date: string;
  price: number;
  qty: number;
  reason: ExitReason;
}
export interface PaperTrade {
  id: string;
  key: string;
  sym: string;
  createdAt: number;
  /** Close date of the plan the order came from; fills are looked for strictly after it. */
  planAsOf: string;
  kind: 'TRIGGER' | 'MARKET';
  trigger: number;
  ceiling: number;
  qty: number;
  stop: number;
  t1: number;
  t2: number;
  holdSessions: number;
  status: PaperStatus;
  fill: { date: string; price: number } | null;
  legs: PaperLeg[];
  /** Current stop: moves to cost after T1. */
  stopNow: number;
  note: string;
  closeReason?: string;
  /** Verdict when opened, kept for the journal (did BUY SETUPs do better than WATCH?). */
  verdictAtOpen?: string;
}

export const PAPER_SLIPPAGE_PCT = 0.1;
const slipIn = (p: number) => p * (1 + PAPER_SLIPPAGE_PCT / 100);
const slipOut = (p: number) => p * (1 - PAPER_SLIPPAGE_PCT / 100);
const r2 = (x: number) => Math.round(x * 100) / 100;
export const PENDING_SESSIONS = 3;

export interface PaperOrder {
  key: string;
  sym: string;
  planAsOf: string;
  trigger: number;
  ceiling: number;
  stop: number;
  t1: number;
  t2: number;
  qty: number;
  holdSessions: number;
  verdict?: string;
}

export function newPaperTrade(o: PaperOrder, now: number, market?: { price: number; date: string }): PaperTrade {
  const base: PaperTrade = {
    id: `${o.key}-${now.toString(36)}`, key: o.key, sym: o.sym, createdAt: now, planAsOf: o.planAsOf, kind: market ? 'MARKET' : 'TRIGGER',
    trigger: o.trigger, ceiling: o.ceiling, qty: Math.max(1, Math.floor(o.qty)), stop: o.stop, t1: o.t1, t2: o.t2, holdSessions: o.holdSessions,
    status: market ? 'OPEN' : 'PENDING', fill: market ? { date: market.date, price: r2(slipIn(market.price)) } : null, legs: [], stopNow: o.stop, note: '', verdictAtOpen: o.verdict,
  };
  return base;
}

export interface EvalOptions {
  /** Dates of bars that are still in progress (today's live bar): exits on touch are allowed, the time stop is not. */
  partialDate?: string;
}

/** Replays candles over a trade. Idempotent: always recomputes from the fill, so it can run on every refresh. */
export function evaluatePaper(t0: PaperTrade, candles: readonly Candle[], o: EvalOptions = {}): PaperTrade {
  if (t0.status === 'CANCELLED' || (t0.status === 'CLOSED' && t0.legs.some((l) => l.reason === 'MANUAL'))) return t0;
  // Start again from the entry state so repeated evaluation never double-counts legs.
  let t: PaperTrade = { ...t0, legs: t0.legs.filter((l) => l.reason === 'MANUAL'), stopNow: t0.stop, status: t0.fill ? 'OPEN' : 'PENDING', closeReason: undefined };
  if (t.kind === 'TRIGGER') t = { ...t, fill: null, status: 'PENDING' };
  const bars = candles.filter((c) => c.date > t.planAsOf);
  let idx = 0;

  if (t.status === 'PENDING') {
    let filled = false;
    for (; idx < bars.length && idx < PENDING_SESSIONS; idx++) {
      const b = bars[idx]!;
      if (b.open > t.ceiling) return { ...t, status: 'CANCELLED', closeReason: `Gapped open at ${b.open} above the ${t.ceiling} ceiling on ${b.date}: not chased.` };
      if (b.high >= t.trigger) {
        t = { ...t, status: 'OPEN', fill: { date: b.date, price: r2(slipIn(Math.max(b.open, t.trigger))) } };
        filled = true;
        break;
      }
    }
    if (!filled) {
      const complete = bars.filter((b) => b.date !== o.partialDate).length;
      return complete >= PENDING_SESSIONS ? { ...t, status: 'CANCELLED', closeReason: `Not triggered within ${PENDING_SESSIONS} sessions.` } : t;
    }
  } else {
    // Market fill: evaluation starts on the session after the fill (intraday order of high/low before the fill is unknown).
    idx = bars.findIndex((b) => b.date > t.fill!.date);
    if (idx < 0) return t;
  }

  const fill = t.fill!.price;
  let remaining = t.qty - t.legs.reduce((s, l) => s + l.qty, 0);
  let stopNow = t.stopNow;
  let t1Hit = false;
  const legs = [...t.legs];
  let sessions = 0;
  const startIdx = idx;
  for (let j = startIdx; j < bars.length && remaining > 0; j++) {
    const b = bars[j]!;
    sessions++;
    const atCost = stopNow >= fill * 0.999;
    const fillBar = t.kind === 'TRIGGER' && j === startIdx;
    if (!fillBar && b.open <= stopNow) {
      legs.push({ date: b.date, price: r2(slipOut(b.open)), qty: remaining, reason: atCost ? 'BREAKEVEN' : 'GAP_STOP' });
      remaining = 0;
      break;
    }
    if (b.low <= stopNow) {
      legs.push({ date: b.date, price: r2(slipOut(stopNow)), qty: remaining, reason: atCost ? 'BREAKEVEN' : 'STOP' });
      remaining = 0;
      break;
    }
    if (!t1Hit && b.high >= t.t1) {
      t1Hit = true;
      const q = remaining >= 2 ? Math.floor(remaining / 2) : remaining;
      legs.push({ date: b.date, price: r2(slipOut(t.t1)), qty: q, reason: 'T1' });
      remaining -= q;
      stopNow = fill;
    }
    if (remaining > 0 && t1Hit && b.high >= t.t2) {
      legs.push({ date: b.date, price: r2(slipOut(t.t2)), qty: remaining, reason: 'T2' });
      remaining = 0;
      break;
    }
    if (remaining > 0 && sessions >= t.holdSessions && b.date !== o.partialDate) {
      legs.push({ date: b.date, price: r2(slipOut(b.close)), qty: remaining, reason: 'TIME' });
      remaining = 0;
    }
  }
  return { ...t, legs, stopNow, status: remaining > 0 ? 'OPEN' : 'CLOSED', closeReason: remaining > 0 ? undefined : legs.at(-1)?.reason };
}

/** Close whatever is open at a given price (user action). */
export function closePaper(t: PaperTrade, price: number, date: string): PaperTrade {
  if (t.status === 'PENDING') return { ...t, status: 'CANCELLED', closeReason: 'Cancelled by you before it triggered.' };
  if (t.status !== 'OPEN' || !t.fill) return t;
  const remaining = t.qty - t.legs.reduce((s, l) => s + l.qty, 0);
  return { ...t, status: 'CLOSED', closeReason: 'MANUAL', legs: [...t.legs, { date, price: r2(slipOut(price)), qty: remaining, reason: 'MANUAL' }] };
}

export interface PaperPnl {
  realised: number;
  unrealised: number;
  charges: number;
  /** Net P&L (realised + unrealised - all charges, incl. estimated exit charges on the open part). */
  net: number;
  netPct: number;
  /** Net result over initial risk (fill - stop) x qty. */
  r: number | null;
  openQty: number;
}

export function paperPnl(t: PaperTrade, ltp?: number | null, c: ChargeConfig = DEFAULT_CHARGES): PaperPnl {
  if (!t.fill) return { realised: 0, unrealised: 0, charges: 0, net: 0, netPct: 0, r: null, openQty: 0 };
  const f = t.fill.price;
  const realised = t.legs.reduce((s, l) => s + (l.price - f) * l.qty, 0);
  const openQty = t.qty - t.legs.reduce((s, l) => s + l.qty, 0);
  const mark = ltp && ltp > 0 ? ltp : f;
  const unrealised = openQty > 0 ? (slipOut(mark) - f) * openQty : 0;
  const sellDays = new Set(t.legs.map((l) => l.date));
  let charges = sideCharges('BUY', f * t.qty, c);
  for (const l of t.legs) charges += sideCharges('SELL', l.price * l.qty, c);
  // DP charge is per scrip per sell day, not per leg.
  charges -= Math.max(0, t.legs.length - sellDays.size) * c.dpSell;
  if (openQty > 0) charges += sideCharges('SELL', mark * openQty, c);
  const net = realised + unrealised - charges;
  const risk = (f - t.stop) * t.qty;
  return { realised, unrealised, charges, net, netPct: (net / (f * t.qty)) * 100, r: risk > 0 ? net / risk : null, openQty };
}

export interface PaperStats {
  closed: number;
  wins: number;
  winRate: number;
  net: number;
  avgNetPct: number;
  avgR: number | null;
  profitFactor: number | null;
  best: number;
  worst: number;
}

export function paperStats(trades: readonly PaperTrade[]): PaperStats {
  const closed = trades.filter((t) => t.status === 'CLOSED' && t.fill);
  const p = closed.map((t) => paperPnl(t));
  const wins = p.filter((x) => x.net > 0);
  const gw = wins.reduce((s, x) => s + x.net, 0);
  const gl = -p.filter((x) => x.net <= 0).reduce((s, x) => s + x.net, 0);
  const rs = p.map((x) => x.r).filter((x): x is number => x !== null);
  return {
    closed: closed.length,
    wins: wins.length,
    winRate: closed.length ? wins.length / closed.length : 0,
    net: p.reduce((s, x) => s + x.net, 0),
    avgNetPct: p.length ? p.reduce((s, x) => s + x.netPct, 0) / p.length : 0,
    avgR: rs.length ? rs.reduce((s, x) => s + x, 0) / rs.length : null,
    profitFactor: gl > 0 ? gw / gl : gw > 0 ? null : 0,
    best: p.length ? Math.max(...p.map((x) => x.net)) : 0,
    worst: p.length ? Math.min(...p.map((x) => x.net)) : 0,
  };
}
