import { describe, expect, it } from 'vitest';
import { holdingsOf, parseAmount, parseDate, parseTxnCsv, summarize, txnsToCsv, valueHoldings, xirr, type Txn } from '../src/holdings';
import { healthOf, nextHealth, personalAlerts } from '../src/health';
import type { BoardRow } from '../src/alerts';
import type { SnapshotRow } from '../src/snapshot';

const t = (o: Partial<Txn> & Pick<Txn, 'symbol' | 'side' | 'qty' | 'price' | 'date'>): Txn => ({ book: 'real', key: `NSE_EQ|${o.symbol}`, name: o.symbol, ...o });

describe('holdings (average cost, as the investment sheet)', () => {
  it('books realized P&L on a full sell: Jio 12 @ 1,350.30 sold @ 1,395 = +536.40', () => {
    const h = holdingsOf([t({ symbol: 'JPL', side: 'buy', qty: 12, price: 1350.3, date: '2026-10-28' }), t({ symbol: 'JPL', side: 'sell', qty: 12, price: 1395, date: '2026-12-09' })]);
    expect(h).toHaveLength(1);
    expect(h[0]!.status).toBe('EXITED');
    expect(h[0]!.realized).toBeCloseTo(536.4, 2);
    expect(h[0]!.qty).toBe(0);
  });

  it('handles partial sells and re-buys at average cost', () => {
    const h = holdingsOf([
      t({ symbol: 'INFY', side: 'buy', qty: 10, price: 100, date: '2026-01-01' }),
      t({ symbol: 'INFY', side: 'buy', qty: 10, price: 120, date: '2026-01-02' }),
      t({ symbol: 'INFY', side: 'sell', qty: 5, price: 130, date: '2026-01-03' }),
    ])[0]!;
    expect(h.avg).toBeCloseTo(110);
    expect(h.qty).toBe(15);
    expect(h.invested).toBeCloseTo(1650);
    expect(h.realized).toBeCloseTo(100);
    expect(h.status).toBe('OPEN');
  });

  it('a sell larger than the holding closes it and goes short with the rest (flagged for a second look)', () => {
    const h = holdingsOf([t({ symbol: 'X', side: 'buy', qty: 5, price: 10, date: '2026-01-01' }), t({ symbol: 'X', side: 'sell', qty: 8, price: 12, date: '2026-01-02' })])[0]!;
    expect(h.oversold).toBe(true);
    expect(h.realized).toBeCloseTo(10);
    expect(h.qty).toBe(-3);
    expect(h.avg).toBeCloseTo(12);
  });

  it('summary: capital invested is peak money in; cash from sales is what came back', () => {
    const txns = [
      t({ symbol: 'A', side: 'buy', qty: 10, price: 100, date: '2026-01-01' }),
      t({ symbol: 'A', side: 'sell', qty: 10, price: 150, date: '2026-03-01' }),
      t({ symbol: 'B', side: 'buy', qty: 4, price: 100, date: '2026-03-02' }),
    ];
    const v = valueHoldings(holdingsOf(txns, '2026-04-01'), (h) => (h.symbol === 'B' ? { ltp: 110, prevClose: 105 } : null));
    const s = summarize(txns, v, '2026-04-01');
    expect(s.capitalInvested).toBe(1000);
    expect(s.realized).toBe(500);
    expect(s.unrealized).toBe(40);
    expect(s.absoluteReturn).toBe(540);
    expect(s.cashFromSales).toBe(1100);
    expect(s.currentValue).toBe(440);
    expect(s.dayPnl).toBe(20);
    expect(s.xirr).not.toBeNull();
  });

  it('today P&L of shares bought today starts from the buy price', () => {
    const v = valueHoldings(holdingsOf([t({ symbol: 'C', side: 'buy', qty: 10, price: 100, date: '2026-05-05' })], '2026-05-05'), () => ({ ltp: 103, prevClose: 90 }));
    expect(v[0]!.dayPnl).toBe(30);
  });

  it('summary XIRR counts a sale once: buy 100, sell half for 80 after a year, hold the rest worth 120', () => {
    const one = [t({ symbol: 'Z', side: 'buy', qty: 2, price: 50, date: '2025-01-01' }), t({ symbol: 'Z', side: 'sell', qty: 1, price: 80, date: '2026-01-01' })];
    const s = summarize(one, valueHoldings(holdingsOf(one, '2026-01-01'), () => ({ ltp: 120, prevClose: 120 })), '2026-01-01');
    // out 100 on day 0, in 80 + 120 = 200 a year later: exactly 100% a year
    expect(s.xirr).toBeCloseTo(100, 0);
  });

  it('xirr of a doubling over one year is about 100%', () => {
    expect(xirr([{ date: '2025-01-01', amount: -100 }, { date: '2026-01-01', amount: 200 }])).toBeCloseTo(100, 0);
  });
});

describe('CSV import (Transactions tab format)', () => {
  const csv = `Date,Stock Name,Symbol,Action,Quantity,Price (₹),Trade Value (₹)
21-Sep-2026,National Stock Exchange of India,BOM:544937,Buy,8,"₹1,785.00","₹14,280.00"
08-Dec-2026,Infosys,NSE:INFY,Buy,5,"₹1,212.90","₹6,064.50"
09-Dec-2026,Jio Platforms,,Sell,12,1395,
bad,Trident,TRIDENT,Hold,0,,`;
  it('parses dates, rupee amounts, exchanges and reports bad rows', () => {
    const { rows, missing } = parseTxnCsv(csv);
    expect(missing).toEqual([]);
    expect(rows[0]).toMatchObject({ date: '2026-09-21', symbol: '544937', exchange: 'BSE', side: 'buy', qty: 8, price: 1785, errors: [] });
    expect(rows[1]).toMatchObject({ symbol: 'INFY', exchange: 'NSE', price: 1212.9 });
    expect(rows[2]).toMatchObject({ symbol: '', name: 'Jio Platforms', side: 'sell', errors: [] });
    expect(rows[3]!.errors.length).toBeGreaterThanOrEqual(3);
  });
  it('accepts the sheet without the Symbol column', () => {
    const { rows } = parseTxnCsv('Date,Stock Name,Action,Quantity,Price (₹),Trade Value (₹)\n08-Dec-2026,Infosys,Buy,5,"₹1,212.90","₹6,064.50"');
    expect(rows[0]).toMatchObject({ name: 'Infosys', symbol: '', qty: 5 });
  });
  it('reports missing columns', () => {
    expect(parseTxnCsv('Name,Qty\nA,1').missing).toContain('date');
  });
  it('round-trips export', () => {
    const out = txnsToCsv([t({ symbol: 'INFY', name: 'Infosys, Ltd', side: 'buy', qty: 5, price: 1212.9, date: '2026-12-08' })]);
    const { rows } = parseTxnCsv(out);
    expect(rows[0]).toMatchObject({ date: '2026-12-08', name: 'Infosys, Ltd', symbol: 'INFY', qty: 5, price: 1212.9, errors: [] });
  });
  it('date formats', () => {
    expect(parseDate('2026-12-08')).toBe('2026-12-08');
    expect(parseDate('8/12/2026')).toBe('2026-12-08');
    expect(parseDate('31-Feb-2026')).toBeNull();
  });
});

const row = (o: Partial<SnapshotRow> = {}): SnapshotRow => ({
  key: 'NSE_EQ|X', sym: 'X', name: 'X Ltd', ex: 'NSE', close: 100, date: '2026-12-09', prevClose: 99, score: 7, band: 'STRONG_BULLISH', conf: 1, cloud: 'ABOVE',
  kijunPct: 3, atrPct: 2, rvol: 1.2, turnoverCr: 50, liq: 'GOOD', age: 5, moveSince: 4, pos52: 80, rank: 70, ...o,
} as SnapshotRow);
const board = (r: SnapshotRow, ltp = r.close): BoardRow => ({ row: r, ltp, dayPct: 0, live: true, signalPrice: null, sinceSignal: null, projRvol: null, momentum: 0, sinceAdded: null, now: null, score: r.score } as unknown as BoardRow);

describe('trend health and personal alerts', () => {
  it('levels', () => {
    expect(healthOf(board(row())).level).toBe('STRONG');
    expect(healthOf(board(row({ score: 5 }))).level).toBe('OK');
    expect(healthOf(board(row({ score: 5 })), { peak: 7 }).level).toBe('WEAK');
    expect(healthOf(board(row({ kijunPct: -1, score: 6 }))).level).toBe('WEAK');
    expect(healthOf(board(row({ cloud: 'BELOW', score: 2 }))).level).toBe('EXIT');
    expect(healthOf(board(row(), 90), { stop: 92 }).level).toBe('EXIT');
  });

  it('fires once on a drop and needs a close score of 6 to be strong again', () => {
    const strong = healthOf(board(row()));
    const a = nextHealth(null, strong, { position: true });
    expect(a.event).toBeNull();
    const weak = healthOf(board(row({ score: 4 })), { peak: a.state.peak });
    const b = nextHealth(a.state, weak, { position: true });
    expect(b.event).toBe('WEAK');
    expect(nextHealth(b.state, weak, { position: true }).event).toBeNull();
    const liveStrongCloseWeak = { ...strong, closeScore: 5 };
    expect(nextHealth(b.state, liveStrongCloseWeak, { position: true }).state.level).toBe('OK');
  });

  it('a holding gets an exit alert with an action and high relevance; a watchlist one a lower relevance', () => {
    const r = row({ cloud: 'BELOW', score: 2, conf: -1 });
    const [h] = valueHoldings(holdingsOf([t({ symbol: 'X', side: 'buy', qty: 10, price: 120, date: '2026-12-01' })]), () => ({ ltp: 100, prevClose: 101 }));
    const prev = new Map([[r.key, { level: 'STRONG' as const, peak: 7 }]]);
    const mine = personalAlerts([{ b: board(r), real: h, watched: false }], prev, Date.parse('2026-12-10T05:00:00Z'));
    const watch = personalAlerts([{ b: board(r), watched: true }], prev, Date.parse('2026-12-10T05:00:00Z'));
    expect(mine.alerts[0]!.kind).toBe('exit');
    expect(mine.alerts[0]!.severity).toBe('critical');
    expect(mine.alerts[0]!.action).toMatch(/Exit or cut size/);
    expect(watch.alerts[0]!.action).toMatch(/Do not buy/);
    expect(mine.alerts[0]!.relevance).toBeGreaterThan(watch.alerts[0]!.relevance);
  });
});

describe('parseAmount with a mangled rupee sign', () => {
  it('reads "? 1,785.00" and "�1,785.00"', () => {
    expect(parseAmount('? 1,785.00')).toBe(1785);
    expect(parseAmount('�1,785.00')).toBe(1785);
    expect(parseAmount('? 322.96')).toBe(322.96);
  });
});

describe('summary follows the sheet, except that same-day trades are intraday', () => {
  const csv = `Date,Stock Name,Symbol,Action,Quantity,Price
21-Sep-26,"National Stock Exchange of India",BOM:544937,Buy,8,1785.00
28-Oct-26,"Jio Platforms",NSE:JPL,Buy,12,1350.30
08-Dec-26,"Dr. Reddy's Laboratories",NSE:DRREDDY,Buy,5,1408.68
08-Dec-26,"Infosys",NSE:INFY,Buy,5,1212.90
09-Dec-26,"Jio Platforms",NSE:JPL,Sell,12,1395.00
09-Dec-26,"Borosil",NSE:BOROLTD,Buy,30,322.96
09-Dec-26,"Trident",NSE:TRIDENT,Buy,400,25.27
09-Dec-26,"Standard Engineering Technology",NSE:SETL,Buy,25,398.00
10-Dec-26,"National Stock Exchange of India",BOM:544937,Sell,8,2411.75
10-Dec-26,"Ghcl",NSE:GHCL,Buy,20,446.27
10-Dec-26,"Ather Energy",NSE:ATHERENERG,Buy,4,2025.70
10-Dec-26,"Infosys",NSE:INFY,Sell,5,1228.10
10-Dec-26,"Trident",NSE:TRIDENT,Sell,400,27.25
10-Dec-26,"Gujarat Pipavav Port",NSE:GPPL,Buy,35,170.91
10-Dec-26,"Borosil",NSE:BOROLTD,Sell,30,317.00
10-Dec-26,"Rainbow Childrens Medicare",NSE:RAINBOW,Buy,30,1369.95
10-Dec-26,"Rainbow Childrens Medicare",NSE:RAINBOW,Sell,30,1339.64
10-Dec-26,"Ghcl",NSE:GHCL,Sell,20,476.87
10-Dec-26,"Dr. Reddy's Laboratories",NSE:DRREDDY,Sell,5,1420.00
10-Dec-26,"Apollo Tyres",NSE:APOLLOTYRE,Buy,25,438.75
10-Dec-26,"Fiem Industries",NSE:FIEMIND,Buy,5,2144.70`;
  it('peak money, cash from sales and absolute return follow row order', () => {
    const txns: Txn[] = parseTxnCsv(csv).rows.map((r, i) => ({ book: 'real', key: null, symbol: r.symbol, name: r.name, side: r.side!, qty: r.qty!, price: r.price!, date: r.date!, createdAt: i }));
    const px: Record<string, number> = { 'NSE:APOLLOTYRE': 435, 'NSE:ATHERENERG': 2035, 'NSE:FIEMIND': 2130.1, 'NSE:GPPL': 170.01, 'NSE:SETL': 406.1 };
    const valued = valueHoldings(holdingsOf(txns, '2026-12-10'), (h) => ({ ltp: px[h.symbol] ?? 0, prevClose: null }));
    const s = summarize(txns, valued, '2026-12-10');
    // Same-day pairs (Ghcl, Rainbow) are intraday: out of capital, in the return. The sheet counted them as capital (74,862).
    expect(s.capitalInvested).toBeCloseTo(56598.3, 2);
    expect(s.cashFromSales).toBeCloseTo(17167.6, 2);
    expect(s.realized).toBeCloseTo(5998.9, 1);
    expect(s.intradayPnl).toBeCloseTo(-297.3, 1);
    expect(s.absoluteReturn).toBeCloseTo(s.currentValue - 39728, 1);
  });
});

describe("day's P&L for shares bought in the current session", () => {
  it('starts from the price paid, not the previous close: stock +100 on the day, bought at the high', () => {
    // prev close 1000, now 1100 (+100). 5 shares bought today at 1150: P&L is 5 x (1100 - 1150) = -250, not +500.
    const h = holdingsOf([t({ symbol: 'Q', side: 'buy', qty: 5, price: 1150, date: '2026-12-10' })], '2026-12-10');
    const v = valueHoldings(h, () => ({ ltp: 1100, prevClose: 1000 }))[0]!;
    expect(v.dayPnl).toBe(-250);
  });
  it('mixes older and new shares: 10 older follow the previous close, 5 new start from their buy price', () => {
    const h = holdingsOf([t({ symbol: 'Q', side: 'buy', qty: 10, price: 900, date: '2026-12-01' }), t({ symbol: 'Q', side: 'buy', qty: 5, price: 1150, date: '2026-12-10' })], '2026-12-10');
    expect(valueHoldings(h, () => ({ ltp: 1100, prevClose: 1000 }))[0]!.dayPnl).toBe(10 * 100 + 5 * -50);
  });
  it('trades after the last session (before the next open) also count from the price paid', () => {
    const h = holdingsOf([t({ symbol: 'Q', side: 'buy', qty: 5, price: 1150, date: '2026-12-11' })], '2026-12-10');
    expect(valueHoldings(h, () => ({ ltp: 1100, prevClose: 1000 }))[0]!.dayPnl).toBe(-250);
  });
});

describe('intraday and short sells', () => {
  const T = (side: 'buy' | 'sell', qty: number, price: number, date: string, extra = {}) => ({ book: 'real' as const, key: 'NSE_EQ|X', symbol: 'X', side, qty, price, date, ...extra });

  it('a same-day buy and sell is realized but never counts as capital invested', () => {
    const txns = [T('buy', 10, 100, '2026-12-01'), T('buy', 100, 50, '2026-12-02'), T('sell', 100, 52, '2026-12-02')];
    const hs = holdingsOf(txns, '2026-12-03');
    const h = hs[0]!;
    expect(h.qty).toBe(10);
    expect(h.realized).toBe(200);
    const s = summarize(txns, valueHoldings(hs, () => ({ ltp: 100, prevClose: 100 })), '2026-12-03');
    expect(s.capitalInvested).toBe(1000);
    expect(s.intradayPnl).toBe(200);
    expect(s.absoluteReturn).toBe(200);
  });

  it('a short sell covered by a buy the same day books the profit and leaves nothing open', () => {
    const txns = [T('sell', 50, 200, '2026-12-03'), T('buy', 50, 195, '2026-12-03')];
    const [h] = holdingsOf(txns, '2026-12-03');
    expect(h!.status).toBe('EXITED');
    expect(h!.realized).toBe(250);
    expect(h!.oversold).toBe(false);
    const s = summarize(txns, valueHoldings([h!], () => null), '2026-12-03');
    expect(s.capitalInvested).toBe(0);
    expect(s.absoluteReturn).toBe(250);
    expect(s.dayPnl).toBe(250);
  });

  it('a partly closed day leaves the rest as a normal position and splits the charges', () => {
    const txns = [T('buy', 10, 100, '2026-12-03', { charges: 10 }), T('sell', 4, 110, '2026-12-03', { charges: 4 })];
    const [h] = holdingsOf(txns, '2026-12-04');
    expect(h!.qty).toBe(6);
    expect(h!.invested).toBe(606);
    expect(h!.realized).toBeCloseTo(4 * 10 - 4 - 4, 6);
  });
});

describe('open short positions', () => {
  const T = (side: 'buy' | 'sell', qty: number, price: number, date: string, extra = {}) => ({ book: 'real' as const, key: 'NSE_EQ|S', symbol: 'S', side, qty, price, date, ...extra });

  it('shows negative quantity and loses when the price rises, gains when it falls', () => {
    const hs = holdingsOf([T('sell', 400, 100, '2026-12-01', { target: 95, stop: 104 })], '2026-12-02');
    const h = hs[0]!;
    expect(h.qty).toBe(-400);
    expect(h.avg).toBe(100);
    expect(h.status).toBe('OPEN');
    expect(h.target).toBe(95);
    expect(h.stop).toBe(104);
    const up = valueHoldings(hs, () => ({ ltp: 103, prevClose: 102 }))[0]!;
    expect(up.unrealized).toBe(-1200);
    expect(up.unrealizedPct).toBeCloseTo(-3, 6);
    expect(up.dayPnl).toBe(-400);
    const down = valueHoldings(hs, () => ({ ltp: 96, prevClose: 98 }))[0]!;
    expect(down.unrealized).toBe(1600);
    expect(down.unrealizedPct).toBeCloseTo(4, 6);
  });

  it('buying back books profit below the sell price and keeps the rest short; capital is untouched', () => {
    const txns = [T('sell', 400, 100, '2026-12-01'), T('buy', 150, 96, '2026-12-02')];
    const [h] = holdingsOf(txns, '2026-12-03');
    expect(h!.qty).toBe(-250);
    expect(h!.realized).toBe(600);
    const s = summarize(txns, valueHoldings([h!], () => ({ ltp: 98, prevClose: 98 })), '2026-12-03');
    expect(s.capitalInvested).toBe(0);
    expect(s.realized).toBe(600);
    expect(s.unrealized).toBe(500);
    expect(s.absoluteReturn).toBe(1100);
  });

  it('a buy larger than the short covers it and the rest becomes a normal holding', () => {
    const [h] = holdingsOf([T('sell', 10, 100, '2026-12-01'), T('buy', 15, 90, '2026-12-02')], '2026-12-03');
    expect(h!.qty).toBe(5);
    expect(h!.realized).toBe(100);
    expect(h!.avg).toBe(90);
  });
});
