/**
 * Booked profit or loss per trade date, from the transactions alone. Each trade's figure is what it added to realized
 * P&L under the holdingsOf rules (average cost, intraday pairs, shorts), so the days add up to the portfolio's total.
 */
import { holdingsOf, type Txn } from './holdings';

export interface DayTrade {
  txn: Txn;
  value: number;
  /** Booked by this trade; null when it only opens or adds to a position. */
  pnl: number | null;
  pct: number | null;
  /** Cost basis of what this trade closed (the base of pct); null when it booked nothing. */
  cost: number | null;
}

export interface TradeDay {
  date: string;
  /** Null on a day with nothing sold or covered. */
  pnl: number | null;
  pct: number | null;
  /** Cost basis of everything closed that day (the base of pct). */
  cost: number;
  trades: DayTrade[];
}

const round = (n: number) => Math.round(n * 100) / 100;

/** Newest day first. */
export function dailyRealized(txns: readonly Txn[]): TradeDay[] {
  const seen = new Map<string, { txns: Txn[]; realized: number; cost: number }>();
  const days = new Map<string, TradeDay & { cost: number }>();
  for (const t of [...txns].filter((x) => x.qty > 0 && x.price > 0).sort((a, b) => a.date.localeCompare(b.date))) {
    const id = t.key ?? t.symbol.toUpperCase();
    const s = seen.get(id) ?? { txns: [], realized: 0, cost: 0 };
    seen.set(id, s);
    s.txns.push(t);
    const h = holdingsOf(s.txns)[0]!;
    const cost = h.soldCost - s.cost;
    const pnl = Math.abs(cost) > 0.005 ? round(h.realized - s.realized) : null;
    s.realized = h.realized;
    s.cost = h.soldCost;
    const day = days.get(t.date) ?? { date: t.date, pnl: null, pct: null, cost: 0, trades: [] };
    days.set(t.date, day);
    day.trades.push({ txn: t, value: round(t.qty * t.price), pnl, pct: pnl == null ? null : (pnl / cost) * 100, cost: pnl == null ? null : cost });
    if (pnl != null) {
      day.pnl = round((day.pnl ?? 0) + pnl);
      day.cost += cost;
      day.pct = (day.pnl / day.cost) * 100;
    }
  }
  return [...days.values()].reverse().map(({ date, pnl, pct, cost, trades }) => ({ date, pnl, pct, cost, trades }));
}
