/** Portfolio / Paper trades "Daily P&L" tab: booked profit or loss per date; open a date to see its trades. */
import { useMemo, useState } from 'react';
import { dailyRealized, type Txn } from '@ichimoku/core';
import { pct, rupees, signed } from './format';
import { cx } from './ui';

const tone = (n: number | null) => (n == null || Math.abs(n) < 0.005 ? 'text-muted' : n > 0 ? 'text-bull' : 'text-bear');
const dateLabel = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}/${d.slice(2, 4)}`;
/** Charges taken on every buy and every sell, as a share of the trade value. */
const CHARGE_RATE = 0.0003;
const r2 = (n: number) => Math.round(n * 100) / 100;
const money = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${rupees(Math.abs(n))}`;

export function DailyPnlView({ txns }: { txns: Txn[] }) {
  const days = useMemo(() => dailyRealized(txns), [txns]);
  const [open, setOpen] = useState<string | null>(null);
  const [charges, setCharges] = useState(false);
  // With charges on, each trade pays 0.03% of its value, and a day's figure is booked P&L less that day's charges.
  const view = useMemo(() => days.map((d) => {
    const trades = d.trades.map((t) => {
      const fee = charges ? r2(t.value * CHARGE_RATE) : 0;
      const pnl = charges ? (t.pnl == null ? -fee : r2(t.pnl - fee)) : t.pnl;
      return { ...t, fee, pnl, pct: charges && t.cost ? (pnl! / t.cost) * 100 : t.pct };
    });
    const fees = r2(trades.reduce((s, t) => s + t.fee, 0));
    const pnl = charges ? r2((d.pnl ?? 0) - fees) : d.pnl;
    return { ...d, trades, fees, pnl, pct: charges && d.cost > 0 ? (pnl! / d.cost) * 100 : d.pct };
  }), [days, charges]);
  const totalFees = r2(view.reduce((s, d) => s + d.fees, 0));
  if (!days.length) return <p className="px-5 py-10 text-center text-sm text-muted">No trades yet.</p>;

  return (
    <>
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-line/70 px-4 py-2.5 text-sm sm:px-5">
      <label className="flex cursor-pointer items-center gap-2"><input type="checkbox" checked={charges} onChange={(e) => setCharges(e.target.checked)} className="size-4" />Deduct 0.03% charges on every buy and sell</label>
      {charges && <span className="text-xs text-muted">Charges in total: {rupees(totalFees)}</span>}
    </div>
    <ul>
      {view.map((d) => {
        const on = open === d.date;
        return (
          <li key={d.date} className="border-b border-line/70 last:border-0">
            <button type="button" aria-expanded={on} onClick={() => setOpen(on ? null : d.date)} className="num flex w-full items-center gap-3 px-4 py-3 text-left text-sm sm:px-5">
              <span className="font-semibold">{dateLabel(d.date)}</span>
              <span className="text-xs text-muted">{d.trades.length} trade{d.trades.length === 1 ? '' : 's'}{charges && ` · charges ${rupees(d.fees)}`}</span>
              <span className={cx('ml-auto text-right font-semibold', tone(d.pnl))}>
                {d.pnl == null ? 'No sales' : money(d.pnl)}
                {d.pct != null && <span className="ml-2 text-xs font-medium">{pct(d.pct)}</span>}
              </span>
              <span aria-hidden className={cx('text-xs text-muted transition-transform', on && 'rotate-180')}>▼</span>
            </button>
            {on && (
              <div className="overflow-x-auto border-t border-line/70 bg-surface2/40">
                <table className="data-table num w-full min-w-[600px] text-sm">
                  <thead><tr className="text-left"><th className="!pl-4 sm:!pl-5">Stock</th><th>Action</th><th className="text-right">Qty</th><th className="text-right">Price</th><th className="text-right">Value</th>{charges && <th className="text-right">Charges</th>}<th className="text-right">{charges ? 'Net P&L' : 'P&L'}</th><th className="!pr-4 text-right sm:!pr-5">Return</th></tr></thead>
                  <tbody>
                    {d.trades.map(({ txn, value, pnl, pct: ret, fee }, i) => (
                      <tr key={txn.id ?? i}>
                        <td className="!pl-4 font-semibold sm:!pl-5">{txn.symbol}</td>
                        <td className={txn.side === 'buy' ? 'text-bull' : 'text-bear'}>{txn.side === 'buy' ? 'Buy' : 'Sell'}</td>
                        <td className="text-right">{txn.qty}</td>
                        <td className="text-right">{rupees(txn.price)}</td>
                        <td className="text-right">{rupees(value)}</td>
                        {charges && <td className="text-right text-muted">{rupees(fee)}</td>}
                        <td className={cx('text-right font-semibold', tone(pnl))}>{signed(pnl)}</td>
                        <td className={cx('!pr-4 text-right sm:!pr-5', tone(pnl))}>{pct(ret)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </li>
        );
      })}
    </ul>
    </>
  );
}
