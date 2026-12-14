/**
 * Portfolio (real investments) and Paper trades: the same screen on two books. Holdings with live value and trend
 * health, exited positions with realized P&L, and the transaction ledger, all filterable and sortable.
 */
import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { healthOf, txnsToCsv, type Book as BookId, type HealthLevel, type ValuedPosition } from '@ichimoku/core';
import { DailyPnlView } from './DailyPnl';
import { lakhCrore, pct, rupees, signed } from './format';
import { nextStep, useBook } from './positions';
import { useReadOnly, useSession } from './supabase';
import { MobileSort, SortHead, sortBy, useSort } from './table';
import { ImportDialog, TradeDialog, downloadText, type Picked } from './trade';
import { Button, Card, Chip, Dot, Empty, Icons, Notice, PageHeader, Skeleton, Stat, StatStrip, Tabs, cx, inputCls } from './ui';
import { legacyPaperTrades, clearLegacyPaper, useTradeMutations } from './userdata';

const tone = (n: number | null | undefined) => (n == null || Math.abs(n) < 0.005 ? 'text-muted' : n > 0 ? 'text-bull' : 'text-bear');
const HEALTH_TONE: Record<HealthLevel, 'bull' | 'muted' | 'warn' | 'bear'> = { STRONG: 'bull', OK: 'muted', WEAK: 'warn', EXIT: 'bear' };
const HEALTH_TEXT: Record<HealthLevel, string> = { STRONG: 'Strong', OK: 'Holding', WEAK: 'Weakening', EXIT: 'Exit signal' };
const HEALTH_ORDER: Record<HealthLevel, number> = { EXIT: 0, WEAK: 1, OK: 2, STRONG: 3 };
const sessionLabel = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

type HoldSort = 'name' | 'value' | 'pnl' | 'pnlPct' | 'day' | 'weight' | 'health';
type View = 'open' | 'daily' | 'exited' | 'ledger';

export function Book({ book }: { book: BookId }) {
  const v = useBook(book);
  const readOnly = useReadOnly();
  const viewAs = useSession((s) => s.viewAs);
  const [view, setView] = useState<View>('open');
  const [dialog, setDialog] = useState<null | { kind: 'trade'; initial?: { stock?: Picked; side?: 'buy' | 'sell'; qty?: number } } | { kind: 'import' }>(null);
  const [q, setQ] = useState('');
  const [showAttention, setShowAttention] = useState(false);
  const [health, setHealth] = useState<'all' | HealthLevel>('all');
  const { sort, toggle, set: setSort } = useSort<HoldSort>(`book-${book}`, { key: 'value', dir: 'desc' }, ['name', 'value', 'pnl', 'pnlPct', 'day', 'weight', 'health']);
  const legacy = useMemo(() => (book === 'paper' && !readOnly ? legacyPaperTrades() : []), [book, readOnly]);
  const { add } = useTradeMutations();
  const s = v.summary;
  const title = book === 'real' ? 'Portfolio' : 'Paper trades';

  const enriched = useMemo(() => v.positions.map((p) => {
    const b = p.key ? v.board.get(p.key) : undefined;
    const h = b && b.row.date ? healthOf(b, { stop: p.stop, short: p.qty < 0 }) : null;
    const step = b && h ? nextStep({ b, real: book === 'real' ? p : undefined, paper: book === 'paper' ? p : undefined, watched: false }, h) : null;
    return { p, b, h, step };
  }), [v.positions, v.board, book]);

  const open = useMemo(() => {
    const s = q.trim().toUpperCase();
    const list = enriched.filter((x) => x.p.status === 'OPEN' && (!s || x.p.symbol.toUpperCase().includes(s) || x.p.name.toUpperCase().includes(s)) && (health === 'all' || x.h?.level === health));
    const get = (x: (typeof list)[number]) => sort.key === 'name' ? x.p.name : sort.key === 'value' ? x.p.value ?? x.p.invested : sort.key === 'pnl' ? x.p.unrealized : sort.key === 'pnlPct' ? x.p.unrealizedPct : sort.key === 'day' ? x.p.dayPnl : sort.key === 'weight' ? x.p.weight : x.h ? -HEALTH_ORDER[x.h.level] : null;
    return sortBy(list, get, sort.key === 'name' ? (sort.dir === 'desc' ? 'asc' : 'desc') : sort.dir);
  }, [enriched, q, health, sort]);
  const exited = enriched.filter((x) => x.p.status === 'EXITED');
  const counts = { open: enriched.length - exited.length, exited: exited.length, ledger: v.rows.length };
  const attention = enriched.filter((x) => x.p.status === 'OPEN' && (x.h?.level === 'EXIT' || x.h?.level === 'WEAK'));
  const held = (key: string | null, sym: string) => v.positions.find((p) => (key ? p.key === key : p.symbol === sym));

  return (
    <div>
      <PageHeader
        title={title}
        sub={viewAs && readOnly ? `Viewing ${viewAs.name} (read only)` : book === 'real' ? 'Your investments, valued live. Average-cost P&L, the same way as your sheet.' : 'Practice trades at live or chosen prices. Simulated only.'}
        actions={!readOnly && <>
          {book === 'real' && <Button size="sm" onClick={() => setDialog({ kind: 'import' })}>{Icons.upload} Import CSV</Button>}
          {v.rows.length > 0 && <Button size="sm" onClick={() => downloadText(`${book === 'real' ? 'portfolio' : 'paper'}-transactions.csv`, txnsToCsv(v.txns))}>{Icons.download} Export</Button>}
          <Button size="sm" variant="primary" onClick={() => setDialog({ kind: 'trade' })}>{Icons.plus} {book === 'real' ? 'Add transaction' : 'New paper trade'}</Button>
        </>}
      />

      {legacy.length > 0 && (
        <Notice tone="accent" className="mb-4">
          {legacy.length} trade{legacy.length === 1 ? '' : 's'} from the old browser-only Paper page can be moved into your account.
          <span className="ml-2 inline-flex gap-3">
            <button type="button" className="font-semibold text-accent" onClick={async () => { await add.mutateAsync(legacy); clearLegacyPaper(); }}>Import them</button>
            <button type="button" className="text-muted" onClick={() => { clearLegacyPaper(); location.reload(); }}>Discard</button>
          </span>
        </Notice>
      )}

      {v.loading ? (
        <div className="space-y-4"><Skeleton className="h-24" /><Skeleton className="h-72" /></div>
      ) : v.error ? (
        <Notice tone="bear">Could not load trades: {(v.error as Error).message}</Notice>
      ) : v.rows.length === 0 ? (
        <Empty title={book === 'real' ? 'No transactions yet' : 'No paper trades yet'} action={!readOnly && <>
          {book === 'real' && <Button onClick={() => setDialog({ kind: 'import' })}>{Icons.upload} Import CSV</Button>}
          <Button variant="primary" onClick={() => setDialog({ kind: 'trade' })}>{Icons.plus} {book === 'real' ? 'Add transaction' : 'New paper trade'}</Button>
        </>}>
          {book === 'real' ? 'Add your buys and sells, or import the Transactions tab of your sheet as CSV. Holdings, P&L and alerts follow automatically.' : 'Search a stock, choose buy or sell, quantity and price (live or manual). Open trades are tracked live and you get alerts when they weaken.'}
        </Empty>
      ) : (
        <div className="space-y-5">
          <StatStrip cols={book === 'real' ? 4 : 4}>
            <Stat label={book === 'real' ? 'Capital invested' : 'Peak capital used'} value={lakhCrore(s.capitalInvested)} sub="Peak money put in, intraday trades excluded" />
            <Stat label="Current value" value={lakhCrore(s.currentValue)} sub={`${s.openCount} open position${s.openCount === 1 ? '' : 's'}${s.unpriced ? `, ${s.unpriced} at cost` : ''}`} />
            <Stat label="Absolute return" value={<span className={tone(s.absoluteReturn)}>{signed(s.absoluteReturn)}</span>} sub={`${pct(s.absoluteReturnPct)} on capital invested`} />
            <Stat label="Today" value={<span className={tone(s.dayPnl)}>{signed(s.dayPnl)}</span>} sub={`${pct(s.dayPct)} · ${sessionLabel(v.session)} session`} />
            <Stat label="Unrealized P&L" value={<span className={tone(s.unrealized)}>{signed(s.unrealized)}</span>} sub={`${pct(s.unrealizedPct)} on open cost ${lakhCrore(s.openCost)}`} />
            <Stat label="Realized P&L" value={<span className={tone(s.realized)}>{signed(s.realized)}</span>} sub="Booked on sells (average cost), intraday included" />
            <Stat label="Cash from sales" value={lakhCrore(s.cashFromSales)} sub="Sale money not reinvested" />
            <Stat label="Annualized (XIRR)" value={s.xirr != null ? pct(s.xirr, 1) : '—'} sub={s.since ? `Since ${new Date(s.since + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' })}, ${s.days} days` : '—'} />
          </StatStrip>

          {attention.length > 0 && (
            <Card className="!p-0">
              <button type="button" aria-expanded={showAttention} onClick={() => setShowAttention((o) => !o)} className={cx('flex w-full items-center gap-2 px-4 py-3 text-left sm:px-5', showAttention && 'border-b border-line')}>
                <span className={cx('text-muted transition-transform', showAttention && 'rotate-90')}>{Icons.chevron}</span>
                <span className="text-warn">{Icons.warn}</span><h2 className="text-[15px] font-semibold">Needs attention</h2>
                <span className="ml-auto text-xs text-muted sm:ml-0">{attention.length}<span className="hidden sm:inline"> position{attention.length === 1 ? '' : 's'} weakening or with an exit signal</span></span>
              </button>
              {showAttention && <ul>
                {attention.map((x) => (
                  <li key={x.p.symbol} className="border-b border-line/70 last:border-0">
                    <div className="flex items-start gap-3 px-4 py-2.5 sm:flex-wrap sm:items-center sm:gap-x-4 sm:gap-y-1 sm:px-5">
                      <div className="min-w-0 flex-1 sm:flex sm:flex-wrap sm:items-center sm:gap-x-4 sm:gap-y-1">
                        <div className="flex items-center justify-between gap-2 sm:contents">
                          <Link to="/stock/$key" params={{ key: x.p.key ?? '' }} className="font-semibold hover:underline sm:w-28">{x.p.symbol}</Link>
                          <Dot tone={HEALTH_TONE[x.h!.level]}>{HEALTH_TEXT[x.h!.level]}</Dot>
                        </div>
                        <p className="mt-0.5 text-[13px] leading-snug text-muted sm:mt-0 sm:min-w-0 sm:flex-1 sm:text-sm">
                          <span className="line-clamp-2 sm:line-clamp-none">{x.h!.reasons.join('; ')}.</span>{' '}
                          <span className="hidden text-fg sm:inline">{x.step?.text}</span>
                        </p>
                      </div>
                      {!readOnly && <Button size="sm" variant="danger" className="hidden sm:inline-flex" onClick={() => setDialog({ kind: 'trade', initial: { stock: { key: x.p.key, sym: x.p.symbol, name: x.p.name, ex: x.p.key?.startsWith('BSE') ? 'BSE' : 'NSE' }, side: x.p.qty < 0 ? 'buy' : 'sell', qty: Math.abs(x.p.qty) } })}>{x.p.qty < 0 ? 'Buy back' : 'Sell'}</Button>}
                    </div>
                  </li>
                ))}
              </ul>}
            </Card>
          )}

          <Card className="!p-0">
            <div className="flex flex-wrap items-end justify-between gap-3 px-4 pt-3 sm:px-5">
              <Tabs value={view} onChange={setView} options={[{ id: 'open', label: 'Holdings', count: counts.open }, { id: 'daily', label: 'Daily P&L' }, { id: 'exited', label: 'Exited', count: counts.exited }, { id: 'ledger', label: 'Transactions', count: counts.ledger }]} className="border-0" />
              {view === 'open' && (
                <div className="flex w-full items-center gap-2 pb-2 sm:w-auto">
                  <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter stocks" className={cx(inputCls, 'h-9 min-h-9 min-w-0 flex-1 sm:w-40 sm:flex-none')} aria-label="Filter stocks" />
                  <select value={health} onChange={(e) => setHealth(e.target.value as typeof health)} className={cx(inputCls, 'h-9 min-h-9 min-w-0 flex-1 sm:w-40 sm:flex-none')} aria-label="Filter by trend health">
                    <option value="all">All trend health</option><option value="STRONG">Strong</option><option value="OK">Holding</option><option value="WEAK">Weakening</option><option value="EXIT">Exit signal</option>
                  </select>
                </div>
              )}
            </div>
            <div className="border-t border-line">
              {view === 'open' && <HoldingsTable rows={open} book={book} sort={sort} onSort={toggle} setSort={setSort} readOnly={readOnly} onTrade={(initial) => setDialog({ kind: 'trade', initial })} />}
              {view === 'daily' && <DailyPnlView txns={v.txns} />}
              {view === 'exited' && <ExitedTable rows={exited.map((x) => x.p)} />}
              {view === 'ledger' && <Ledger rows={v.rows} readOnly={readOnly} />}
            </div>
          </Card>
        </div>
      )}

      {dialog?.kind === 'trade' && <TradeDialog book={book} onClose={() => setDialog(null)} initial={dialog.initial} held={held} />}
      {dialog?.kind === 'import' && <ImportDialog book={book} onClose={() => setDialog(null)} />}
    </div>
  );
}

type Enriched = { p: ValuedPosition; h: ReturnType<typeof healthOf> | null; step: ReturnType<typeof nextStep> | null };

/** One side of the stop / target display: the price you set and how far it sits from your average cost (a short's levels mirror a long's). */
function Level({ label, price, avg, ltp, tone: t }: { label: string; price: number | null; avg: number; ltp: number | null; tone: 'bull' | 'bear' }) {
  const lab = <span className={cx('text-[11px] font-semibold uppercase tracking-wide', t === 'bull' ? 'text-bull' : 'text-bear')}>{label}</span>;
  if (!price) return <>{lab}<span className="text-muted">Not set</span><span /></>;
  const fromAvg = avg > 0 ? (price / avg - 1) * 100 : null;
  const fromNow = ltp ? (price / ltp - 1) * 100 : null;
  const tip = `${label} ${rupees(price)}${fromAvg != null ? `, ${pct(fromAvg)} from your average cost` : ''}${fromNow != null ? `, ${pct(fromNow)} from the current price` : ''}`;
  return <>{lab}<b className="font-semibold" title={tip}>{rupees(price)}</b><span className="text-[11px] text-muted" title={tip}>{fromAvg != null ? pct(fromAvg) : ''}</span></>;
}

function HoldingsTable({ rows, book, sort, onSort, setSort, readOnly, onTrade }: { rows: Enriched[]; book: BookId; sort: { key: HoldSort; dir: 'asc' | 'desc' }; onSort: (k: HoldSort) => void; setSort: (s: { key: HoldSort; dir: 'asc' | 'desc' }) => void; readOnly: boolean; onTrade: (i: { stock: Picked; side: 'buy' | 'sell'; qty?: number }) => void }) {
  if (!rows.length) return <p className="px-5 py-10 text-center text-sm text-muted">No open positions match.</p>;
  const H = (k: HoldSort, label: string, align?: 'right') => <SortHead k={k} sort={sort} onSort={onSort} align={align}>{label}</SortHead>;
  const actions = (p: ValuedPosition, stock: Picked, cls = '') => !readOnly && (
    <span className={cx('inline-flex gap-1', cls)}>
      {p.qty < 0 ? (
        <>
          <Button size="sm" className="flex-1" title="Buy back the whole short" onClick={() => onTrade({ stock, side: 'buy', qty: -p.qty })}>Cover</Button>
          <Button size="sm" variant="danger" className="flex-1" title="Sell more, adding to the short" onClick={() => onTrade({ stock, side: 'sell' })}>Short</Button>
        </>
      ) : (
        <>
          <Button size="sm" className="flex-1" onClick={() => onTrade({ stock, side: 'buy' })}>{book === 'paper' ? 'Add' : 'Buy'}</Button>
          <Button size="sm" variant="danger" className="flex-1" onClick={() => onTrade({ stock, side: 'sell', qty: p.qty })}>{book === 'paper' ? 'Close' : 'Sell'}</Button>
        </>
      )}
    </span>
  );
  return (
    <>
    {/* Phones and tablets: one card per holding. The table needs a wide desktop screen. */}
    <div className="xl:hidden">
      <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2 sm:px-5">
        <span className="text-xs text-muted">{rows.length} position{rows.length === 1 ? '' : 's'}</span>
        <MobileSort className="" sort={sort} set={setSort} options={{ name: 'Name', value: 'Value', pnl: 'P&L ₹', pnlPct: 'Return %', day: 'Today', weight: 'Weight', health: 'Health' }} />
      </div>
      <ul className="grid divide-y divide-line md:grid-cols-2 md:divide-y-0 md:gap-px md:bg-line">
        {rows.map(({ p, h, step }) => {
          const stock: Picked = { key: p.key, sym: p.symbol, name: p.name, ex: p.key?.startsWith('BSE') ? 'BSE' : 'NSE' };
          const short = p.qty < 0;
          return (
            <li key={p.symbol + p.key} className="space-y-2 px-3 py-2.5 sm:px-5 md:bg-surface">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {p.key ? <Link to="/stock/$key" params={{ key: p.key }} className="text-base font-semibold hover:underline">{p.symbol}</Link> : <span className="text-base font-semibold">{p.symbol}</span>}
                    {short && <Chip tone="bear" title="Sold first, not yet bought back.">Short</Chip>}
                    {p.oversold && <Chip tone="warn" title="One sell was larger than the shares held, so it closed the holding and the rest went short.">Check sells</Chip>}
                  </div>
                  <span className="block truncate text-xs text-muted">{p.name}</span>
                </div>
                <div className={cx('shrink-0 text-right', tone(p.unrealized))}>
                  <div className="num text-base font-semibold">{signed(p.unrealized)}</div>
                  <div className="num text-xs">{pct(p.unrealizedPct)}</div>
                </div>
              </div>
              <dl className="num grid grid-cols-3 gap-x-3 text-sm">
                <div><dt className="label !text-[10px]">Qty @ avg</dt><dd><span className={cx('font-semibold', short && 'text-bear')}>{p.qty}</span> <span className="text-xs text-muted">@ {rupees(p.avg)}</span></dd></div>
                <div><dt className="label !text-[10px]">Price</dt><dd>{p.ltp != null ? rupees(p.ltp) : <span className="text-xs text-muted">no price</span>} <span className={cx('text-xs', tone(p.dayPnl))}>{pct(p.dayPct)}</span></dd></div>
                <div className="text-right"><dt className="label !text-[10px]">Value</dt><dd className="font-semibold">{p.value != null ? rupees(p.value) : '—'}</dd></div>
              </dl>
              <div className="num grid grid-cols-2 gap-x-3 text-xs">
                {([['Stop', p.stop, 'bear'], ['Target', p.target, 'bull']] as const).map(([label, price, t]) => {
                  const d = price && p.avg > 0 ? (price / p.avg - 1) * 100 : null;
                  return (
                    <div key={label} className="flex items-baseline gap-1.5 whitespace-nowrap">
                      <span className={cx('text-[10px] font-semibold uppercase tracking-wide', t === 'bull' ? 'text-bull' : 'text-bear')}>{label}</span>
                      {price ? <><b className="font-semibold">{rupees(price)}</b><span className="text-[11px] text-muted">{d != null ? pct(d) : ''}</span></> : <span className="text-muted">Not set</span>}
                    </div>
                  );
                })}
              </div>
              <div className="flex items-center justify-between gap-2" title={h?.reasons.join('; ')}>
                <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs">
                  {h ? <><Dot tone={HEALTH_TONE[h.level]}>{HEALTH_TEXT[h.level]}</Dot><span className="text-muted">{short ? 'Bearish ' : ''}{h.score}/7</span></> : <span className="text-muted">Not scanned</span>}
                  {p.weight != null && <span className="text-muted">· {p.weight.toFixed(1)}%</span>}
                </div>
                {actions(p, stock, 'shrink-0 [&_button]:min-h-8 [&_button]:px-3')}
              </div>
              {step && <p className="line-clamp-2 text-xs leading-snug" title={step.text}><b className={cx(step.tone === 'bear' ? 'text-bear' : step.tone === 'warn' ? 'text-warn' : step.tone === 'bull' ? 'text-bull' : 'text-fg')}>{step.label}</b> <span className="text-muted">{step.text}</span></p>}
            </li>
          );
        })}
      </ul>
    </div>
    <table className="data-table num hidden w-full table-fixed text-sm xl:table [&_td]:align-middle [&_td]:!px-2 [&_th]:!px-2">
      <colgroup>
        <col className="w-[15%]" /><col className="w-[9%]" /><col className="w-[11%]" /><col className="w-[11%]" /><col className="w-[10%]" /><col className="w-[15%]" /><col className="w-[19%]" /><col className="w-[10%]" />
      </colgroup>
      <thead>
        <tr className="text-left">
          <th className="!pl-4 sm:!pl-5">{H('name', 'Stock')}</th>
          <th className="text-right">Qty · Avg</th>
          <th className="text-right">{H('day', 'Price · Day', 'right')}</th>
          <th className="text-right"><span className="inline-flex flex-wrap justify-end gap-x-2">{H('value', 'Value', 'right')}{H('weight', 'Weight', 'right')}</span></th>
          <th className="text-right"><span className="inline-flex flex-wrap justify-end gap-x-2">{H('pnl', 'P&L', 'right')}{H('pnlPct', 'Return', 'right')}</span></th>
          <th>Stop · Target</th>
          <th>{H('health', 'Health · Next step')}</th>
          <th className="!pr-4 sm:!pr-5" />
        </tr>
      </thead>
      <tbody>
        {rows.map(({ p, h, step }) => {
          const stock: Picked = { key: p.key, sym: p.symbol, name: p.name, ex: p.key?.startsWith('BSE') ? 'BSE' : 'NSE' };
          const short = p.qty < 0;
          return (
            <tr key={p.symbol + p.key}>
              <td className="!pl-4 sm:!pl-5">
                <div className="flex flex-wrap items-center gap-x-1.5">
                  {p.key ? <Link to="/stock/$key" params={{ key: p.key }} className="font-semibold hover:underline">{p.symbol}</Link> : <span className="font-semibold">{p.symbol}</span>}
                  {short && <Chip tone="bear" title="Sold first, not yet bought back. A fall in price is a profit, a rise is a loss. Target sits below the sell price, stop above it.">Short</Chip>}
                  {p.oversold && <Chip tone="warn" title="One sell was larger than the shares held, so it closed the holding and the rest went short.">Check sells</Chip>}
                </div>
                <span className="block truncate text-xs text-muted" title={p.name}>{p.name}</span>
              </td>
              <td className="text-right"><span className={cx('font-semibold', short && 'text-bear')}>{p.qty}</span><span className="block text-[11px] text-muted">@ {rupees(p.avg)}</span></td>
              <td className="text-right">{p.ltp != null ? rupees(p.ltp) : <span className="text-xs text-muted">no price</span>}<span className={cx('block text-[11px]', tone(p.dayPnl))}>{signed(p.dayPnl)} · {pct(p.dayPct)}</span></td>
              <td className="text-right"><b className="font-semibold">{p.value != null ? rupees(p.value) : '—'}</b><span className="block text-[11px] text-muted">{p.weight != null ? `${p.weight.toFixed(1)}% of book` : ''}</span></td>
              <td className={cx('text-right', tone(p.unrealized))}><b className="font-semibold">{signed(p.unrealized)}</b><span className="block text-[11px]">{pct(p.unrealizedPct)}</span></td>
              <td className="text-xs">
                <div className="grid w-max grid-cols-[3rem_auto_auto] items-baseline gap-x-2 gap-y-0.5">
                  <Level label="Stop" price={p.stop} avg={p.avg} ltp={p.ltp} tone="bear" />
                  <Level label="Target" price={p.target} avg={p.avg} ltp={p.ltp} tone="bull" />
                </div>
              </td>
              <td title={h?.reasons.join('; ')}>
                {h ? <div className="flex flex-wrap items-center gap-x-2"><Dot tone={HEALTH_TONE[h.level]}>{HEALTH_TEXT[h.level]}</Dot><span className="text-[11px] text-muted">{short ? 'Bearish ' : ''}{h.score}/7</span></div> : <span className="text-xs text-muted">Not scanned</span>}
                {step && <div className="mt-0.5 flex min-w-0 gap-1.5 text-xs" title={step.text}><b className={cx('shrink-0', step.tone === 'bear' ? 'text-bear' : step.tone === 'warn' ? 'text-warn' : step.tone === 'bull' ? 'text-bull' : 'text-fg')}>{step.label}</b><span className="truncate text-muted">{step.text}</span></div>}
              </td>
              <td className="!pr-4 text-right sm:!pr-5">
                {!readOnly && <span className="inline-flex gap-1">
                  {short ? (
                    <>
                      <Button size="sm" title="Buy back the whole short" onClick={() => onTrade({ stock, side: 'buy', qty: -p.qty })}>Cover</Button>
                      <Button size="sm" variant="danger" title="Sell more, adding to the short" onClick={() => onTrade({ stock, side: 'sell' })}>Short</Button>
                    </>
                  ) : (
                    <>
                      <Button size="sm" onClick={() => onTrade({ stock, side: 'buy' })}>{book === 'paper' ? 'Add' : 'Buy'}</Button>
                      <Button size="sm" variant="danger" onClick={() => onTrade({ stock, side: 'sell', qty: p.qty })}>{book === 'paper' ? 'Close' : 'Sell'}</Button>
                    </>
                  )}
                </span>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
    </>
  );
}

function ExitedTable({ rows }: { rows: ValuedPosition[] }) {
  if (!rows.length) return <p className="px-5 py-10 text-center text-sm text-muted">Nothing exited yet.</p>;
  const total = rows.reduce((s, r) => s + r.realized, 0);
  const totalCost = rows.reduce((s, r) => s + r.soldCost, 0);
  return (
    <div className="overflow-x-auto">
      <table className="data-table num w-full min-w-[560px] text-sm">
        <thead><tr className="text-left"><th className="!pl-4 sm:!pl-5">Stock</th><th>Last trade</th><th className="text-right">Trades</th><th className="text-right">Realized P&L</th><th className="!pr-4 text-right sm:!pr-5">Return</th></tr></thead>
        <tbody>
          {sortBy(rows, (r) => r.lastDate, 'desc').map((r) => (
            <tr key={r.symbol + r.key}>
              <td className="!pl-4 sm:!pl-5"><b>{r.symbol}</b><span className="block text-xs text-muted">{r.name}</span></td>
              <td>{r.lastDate}</td>
              <td className="text-right">{r.trades}</td>
              <td className={cx('text-right font-semibold', tone(r.realized))}>{signed(r.realized)}</td>
              <td className={cx('!pr-4 text-right sm:!pr-5', tone(r.realized))}>{r.soldCost > 0 ? pct((r.realized / r.soldCost) * 100) : '-'}</td>
            </tr>
          ))}
          <tr><td className="!pl-4 font-semibold sm:!pl-5" colSpan={3}>Total realized</td><td className={cx('text-right font-semibold', tone(total))}>{signed(total)}</td><td className={cx('!pr-4 text-right font-semibold sm:!pr-5', tone(total))}>{totalCost > 0 ? pct((total / totalCost) * 100) : '-'}</td></tr>
        </tbody>
      </table>
    </div>
  );
}

function Ledger({ rows, readOnly }: { rows: ReturnType<typeof useBook>['rows']; readOnly: boolean }) {
  const { remove } = useTradeMutations();
  const [side, setSide] = useState<'all' | 'buy' | 'sell'>('all');
  const [q, setQ] = useState('');
  const list = useMemo(() => {
    const s = q.trim().toUpperCase();
    return [...rows].reverse().filter((r) => (side === 'all' || r.side === side) && (!s || r.symbol.toUpperCase().includes(s) || (r.name ?? '').toUpperCase().includes(s)));
  }, [rows, side, q]);
  return (
    <>
      <div className="flex flex-wrap gap-2 px-4 py-2 sm:px-5">
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter stocks" className={cx(inputCls, 'h-9 min-h-9 w-40')} aria-label="Filter transactions" />
        <select value={side} onChange={(e) => setSide(e.target.value as typeof side)} className={cx(inputCls, 'h-9 min-h-9 w-32')} aria-label="Buy or sell"><option value="all">Buys and sells</option><option value="buy">Buys</option><option value="sell">Sells</option></select>
      </div>
      <div className="overflow-x-auto">
        <table className="data-table num w-full min-w-[760px] text-sm">
          <thead><tr className="text-left"><th className="!pl-4 sm:!pl-5">Date</th><th>Stock</th><th>Action</th><th className="text-right">Qty</th><th className="text-right">Price</th><th className="text-right">Trade value</th><th>Price from</th><th>Note</th><th /></tr></thead>
          <tbody>
            {list.map((r) => (
              <tr key={r.id}>
                <td className="!pl-4 sm:!pl-5">{r.traded_on}</td>
                <td><b>{r.symbol}</b><span className="block max-w-44 truncate text-xs text-muted">{r.name}</span></td>
                <td className={r.side === 'buy' ? 'font-semibold text-bull' : 'font-semibold text-bear'}>{r.side === 'buy' ? 'Buy' : 'Sell'}</td>
                <td className="text-right">{Number(r.qty)}</td>
                <td className="text-right">{rupees(Number(r.price))}</td>
                <td className="text-right">{rupees(Number(r.qty) * Number(r.price))}</td>
                <td className="text-xs text-muted">{r.price_source === 'live' ? 'Live price' : r.price_source === 'import' ? 'Imported' : 'Manual'}</td>
                <td className="max-w-48 truncate text-xs text-muted" title={r.note ?? ''}>{r.note ?? ''}</td>
                <td className="!pr-4 text-right sm:!pr-5">{!readOnly && <button type="button" aria-label={`Delete ${r.side} ${r.symbol} on ${r.traded_on}`} className="text-muted hover:text-bear" onClick={() => confirm(`Delete this ${r.side} of ${Number(r.qty)} ${r.symbol} on ${r.traded_on}?`) && remove.mutate([r.id])}>{Icons.trash}</button>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

export const Portfolio = () => <Book book="real" />;
export const Paper = () => <Book book="paper" />;
