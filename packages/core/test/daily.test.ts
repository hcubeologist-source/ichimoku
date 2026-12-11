import { describe, expect, it } from 'vitest';
import { dailyRealized } from '../src/daily';
import { holdingsOf, type Txn } from '../src/holdings';

const t = (side: 'buy' | 'sell', qty: number, price: number, date: string, symbol = 'AAA'): Txn => ({ book: 'real', key: `NSE_EQ|${symbol}`, symbol, side, qty, price, date });

describe('booked P&L by date', () => {
  it('groups trades by date and adds up to realized P&L', () => {
    const txns = [t('buy', 10, 100, '2026-12-07'), t('sell', 4, 103, '2026-12-09'), t('sell', 6, 90, '2026-12-10'), t('buy', 5, 50, '2026-12-10', 'BBB'), t('sell', 5, 52, '2026-12-10', 'BBB')];
    const days = dailyRealized(txns);
    expect(days.map((d) => [d.date, d.pnl])).toEqual([['2026-12-10', -50], ['2026-12-09', 12], ['2026-12-07', null]]);
    expect(days[0]!.trades.map((x) => x.pnl)).toEqual([-60, null, 10]);
    expect(days[1]!.pct).toBeCloseTo(3, 5);
    expect(days.reduce((s, d) => s + (d.pnl ?? 0), 0)).toBeCloseTo(holdingsOf(txns).reduce((s, h) => s + h.realized, 0), 2);
  });
});
