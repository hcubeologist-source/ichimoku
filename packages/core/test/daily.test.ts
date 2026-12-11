import { describe, expect, it } from 'vitest';
import { dailyPnl } from '../src/daily';
import { holdingsOf, valueHoldings, type Txn } from '../src/holdings';

const t = (side: 'buy' | 'sell', qty: number, price: number, date: string, symbol = 'AAA'): Txn => ({ book: 'real', key: `NSE_EQ|${symbol}`, symbol, side, qty, price, date });
const bars = [{ date: '2026-12-07', close: 102 }, { date: '2026-12-08', close: 99 }, { date: '2026-12-09', close: 105 }, { date: '2026-12-10', close: 104 }];

describe('daily P&L', () => {
  it('splits profit by day and adds up to realized plus unrealized', () => {
    const txns = [t('buy', 10, 100, '2026-12-07'), t('sell', 4, 103, '2026-12-09')];
    const live = { ltp: 108, prevClose: 104 };
    const r = dailyPnl(txns, () => bars, '2026-12-11', () => live);
    expect(r.days.map((d) => [d.date, d.pnl])).toEqual([['2026-12-07', 20], ['2026-12-08', -30], ['2026-12-09', 52], ['2026-12-10', -6], ['2026-12-11', 24]]);
    const [h] = valueHoldings(holdingsOf(txns, '2026-12-11'), () => live);
    expect(r.days.at(-1)!.cumulative).toBeCloseTo(h!.realized + h!.unrealized!, 2);
  });

  it('counts intraday trades and skips days with nothing held', () => {
    const r = dailyPnl([t('buy', 5, 100, '2026-12-08'), t('sell', 5, 101, '2026-12-08')], () => bars, '2026-12-10');
    expect(r.days.map((d) => [d.date, d.pnl, d.trades])).toEqual([['2026-12-08', 5, 2]]);
  });

  it('flags a stock without price history and books its profit on the sale', () => {
    const r = dailyPnl([t('buy', 2, 50, '2026-12-07'), t('sell', 2, 60, '2026-12-09')], () => undefined, '2026-12-10');
    expect(r.unpriced).toEqual(['AAA']);
    expect(r.days.map((d) => d.pnl)).toEqual([0, 20]);
  });

  it('is empty without trades', () => {
    expect(dailyPnl([], () => bars, '2026-12-10').days).toEqual([]);
  });
});
