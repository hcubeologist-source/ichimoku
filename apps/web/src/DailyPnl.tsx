/** Portfolio / Paper trades "Daily P&L" tab: which trading days made money and which lost it. */
import { useMemo, useState } from 'react';
import { useQueries } from '@tanstack/react-query';
import { dailyPnl, priceView, type BoardRow, type Txn } from '@ichimoku/core';
import { candlesQuery } from './data';
import { pct, signed } from './format';
import { Button, Dot, Notice, Skeleton, Stat, StatStrip, cx, inputCls } from './ui';

const tone = (n: number) => (Math.abs(n) < 0.005 ? 'text-muted' : n > 0 ? 'text-bull' : 'text-bear');
const dayLabel = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const monthLabel = (m: string) => new Date(`${m}-01T00:00:00`).toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });

export function DailyPnlView({ txns, session, board }: { txns: Txn[]; session: string; board: Map<string, BoardRow> }) {
  const keys = useMemo(() => [...new Set(txns.flatMap((t) => (t.key ? [t.key] : [])))].sort(), [txns]);
  const span = useMemo(() => {
    const first = txns.reduce((a, t) => (t.date < a ? t.date : a), session);
    return Math.ceil((Date.parse(session) - Date.parse(first)) / 86_400_000) + 20;
  }, [txns, session]);
  const results = useQueries({ queries: keys.map((k) => candlesQuery(k, span)) });
  const loaded = results.filter((r) => r.data).length;
  const failed = results.filter((r) => r.isError && !r.data);
  const [month, setMonth] = useState('all');

  const report = loaded === keys.length ? dailyPnl(
    txns,
    (k) => results[keys.indexOf(k)]?.data?.candles,
    session,
    (k) => {
      const b = board.get(k);
      return b && b.ltp > 0 ? { ltp: b.ltp, prevClose: priceView(b.row, b.quote).prevClose } : null;
    },
  ) : null;

  if (failed.length) {
    return (
      <div className="px-4 py-4 sm:px-5">
        <Notice tone="bear">Could not load price history for {failed.length} stock{failed.length === 1 ? '' : 's'}, so daily figures would be wrong.</Notice>
        <Button size="sm" className="mt-3" onClick={() => failed.forEach((r) => void r.refetch())}>Try again</Button>
      </div>
    );
  }
  if (!report) return <div className="space-y-3 px-4 py-4 sm:px-5"><p className="text-sm text-muted">Loading price history, {loaded} of {keys.length} stocks</p><Skeleton className="h-56" /></div>;

  const months = [...new Set(report.days.map((d) => d.date.slice(0, 7)))].reverse();
  const days = report.days.filter((d) => month === 'all' || d.date.startsWith(month)).reverse();
  if (!days.length) return <p className="px-5 py-10 text-center text-sm text-muted">No trading days yet.</p>;
  const up = days.filter((d) => d.pnl > 0);
  const down = days.filter((d) => d.pnl < 0);
  const total = days.reduce((s, d) => s + d.pnl, 0);
  const best = days.reduce((a, d) => (d.pnl > a.pnl ? d : a));
  const worst = days.reduce((a, d) => (d.pnl < a.pnl ? d : a));
  const max = Math.max(...days.map((d) => Math.abs(d.pnl)), 1);

  return (
    <div>
      <div className="flex flex-wrap items-center gap-3 px-4 py-2 sm:px-5">
        <select value={month} onChange={(e) => setMonth(e.target.value)} className={cx(inputCls, 'h-9 min-h-9 w-44')} aria-label="Filter by month">
          <option value="all">All months</option>
          {months.map((m) => <option key={m} value={m}>{monthLabel(m)}</option>)}
        </select>
        <p className="text-sm text-muted">Total <b className={cx('num', tone(total))}>{signed(total)}</b> over {days.length} day{days.length === 1 ? '' : 's'}</p>
      </div>
      <div className="px-4 pb-3 sm:px-5">
        <StatStrip cols={4}>
          <Stat label="Profit days" value={<span className="text-bull">{up.length}</span>} sub={`${Math.round((up.length / days.length) * 100)}% of days`} />
          <Stat label="Loss days" value={<span className="text-bear">{down.length}</span>} sub={`${Math.round((down.length / days.length) * 100)}% of days`} />
          <Stat label="Best day" value={<span className={tone(best.pnl)}>{signed(best.pnl)}</span>} sub={dayLabel(best.date)} />
          <Stat label="Worst day" value={<span className={tone(worst.pnl)}>{signed(worst.pnl)}</span>} sub={dayLabel(worst.date)} />
        </StatStrip>
      </div>
      {report.unpriced.length > 0 && <Notice tone="warn" className="mx-4 mb-3 sm:mx-5">No price history for {report.unpriced.join(', ')}: counted only on the days you traded them.</Notice>}
      <div className="overflow-x-auto">
        <table className="data-table num w-full min-w-[640px] text-sm">
          <thead><tr className="text-left"><th className="!pl-4 sm:!pl-5">Date</th><th>Result</th><th className="text-right">Day P&L</th><th className="text-right">Day %</th><th className="w-40" aria-label="Size of the day" /><th className="text-right">Trades</th><th className="!pr-4 text-right sm:!pr-5">Total till date</th></tr></thead>
          <tbody>
            {days.map((d) => (
              <tr key={d.date}>
                <td className="whitespace-nowrap !pl-4 sm:!pl-5">{dayLabel(d.date)}</td>
                <td><Dot tone={d.pnl > 0 ? 'bull' : d.pnl < 0 ? 'bear' : 'muted'}>{d.pnl > 0 ? 'Profit' : d.pnl < 0 ? 'Loss' : 'Flat'}</Dot></td>
                <td className={cx('text-right font-semibold', tone(d.pnl))}>{signed(d.pnl)}</td>
                <td className={cx('text-right', tone(d.pnl))}>{pct(d.pct)}</td>
                <td><span aria-hidden className={cx('block h-2 rounded-sm', d.pnl >= 0 ? 'bg-bull' : 'bg-bear')} style={{ width: `${(Math.abs(d.pnl) / max) * 100}%` }} /></td>
                <td className="text-right text-muted">{d.trades || '—'}</td>
                <td className={cx('!pr-4 text-right sm:!pr-5', tone(d.cumulative))}>{signed(d.cumulative)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
