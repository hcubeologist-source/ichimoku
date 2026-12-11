/**
 * Profit or loss of a book for each trading day, rebuilt from the transactions and daily closing prices:
 * day P&L = value at the close - value at the previous close - money paid for buys + money received from sells
 * (charges included). Booked and open profit are both counted, so the days add up to realized + unrealized P&L.
 */
import type { PriceOf, Txn } from './holdings';

export interface DayPnl {
  date: string;
  pnl: number;
  /** On the previous day's value plus the day's buys; null when there is no base. */
  pct: number | null;
  /** Running total up to and including this day. */
  cumulative: number;
  trades: number;
}

export interface DailyPnl {
  /** Oldest first; days with nothing held and no trade are left out. */
  days: DayPnl[];
  /** Symbols without any price history: carried at their last trade price, so their daily moves are missing. */
  unpriced: string[];
}

export function dailyPnl(
  txns: readonly Txn[],
  barsOf: (key: string) => readonly { date: string; close: number }[] | undefined,
  /** Last trading session; its row uses `liveOf` prices, and trades dated later are counted in it. */
  session: string,
  liveOf?: (key: string) => PriceOf | null | undefined,
): DailyPnl {
  const groups = new Map<string, { key: string | null; symbol: string; trades: Txn[] }>();
  for (const t of [...txns].filter((x) => x.qty > 0 && x.price > 0).sort((a, b) => a.date.localeCompare(b.date))) {
    const id = t.key ?? t.symbol.toUpperCase();
    const g = groups.get(id) ?? { key: t.key, symbol: t.symbol, trades: [] };
    g.trades.push(t);
    groups.set(id, g);
  }
  const first = [...groups.values()].map((g) => g.trades[0]!.date).sort()[0];
  if (!first) return { days: [], unpriced: [] };

  const unpriced: string[] = [];
  const dates = new Set<string>([session]);
  const state = [...groups.values()].map((g) => {
    const bars = (g.key ? barsOf(g.key) : undefined) ?? [];
    const closes = new Map(bars.map((b) => [b.date, b.close]));
    if (!bars.length) {
      unpriced.push(g.symbol);
      for (const t of g.trades) if (t.date <= session) dates.add(t.date);
    }
    for (const b of bars) if (b.date >= first && b.date <= session) dates.add(b.date);
    return { ...g, closes, next: 0, qty: 0, mark: 0 };
  });

  const days: DayPnl[] = [];
  let cumulative = 0;
  for (const date of [...dates].sort()) {
    let pnl = 0;
    let base = 0;
    let trades = 0;
    let active = false;
    for (const s of state) {
      const prevQty = s.qty;
      let flow = 0;
      let tradePrice = 0;
      let t = s.trades[s.next];
      while (t && (t.date <= date || date === session)) {
        const charges = Math.max(0, t.charges ?? 0);
        const money = t.qty * t.price;
        if (t.side === 'buy') {
          s.qty += t.qty;
          flow += money + charges;
          base += money;
        } else {
          s.qty -= t.qty;
          flow -= money - charges;
        }
        tradePrice = t.price;
        trades++;
        t = s.trades[++s.next];
      }
      if (Math.abs(s.qty) < 1e-9) s.qty = 0;
      if (!prevQty && !s.qty && !tradePrice) continue;
      active = true;
      const live = date === session && s.key ? liveOf?.(s.key) : null;
      const close = (live && live.ltp > 0 ? live.ltp : s.closes.get(date)) ?? (s.closes.size ? s.mark || tradePrice : tradePrice || s.mark);
      const prev = live?.prevClose || s.mark;
      pnl += s.qty * close - prevQty * prev - flow;
      base += Math.abs(prevQty * prev);
      s.mark = close;
    }
    if (!active) continue;
    cumulative += pnl;
    days.push({ date, pnl: Math.round(pnl * 100) / 100, pct: base > 0 ? (pnl / base) * 100 : null, cumulative: Math.round(cumulative * 100) / 100, trades });
  }
  return { days, unpriced };
}
