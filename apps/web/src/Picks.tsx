/**
 * Today's picks: the ONE list of stocks the app suggests. Built once by core `todaysPicks`; the tabs, the size filter
 * and the sort only filter or reorder that list, so a stock never shows different numbers (or a different verdict)
 * in two places. Phones get a card per stock, wider screens a sortable table.
 */
import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { EXTENDED_PCT, TIER_LABEL, displayScore, sizeTiers, todaysPicks, type Pick, type PickTier, type Size } from '@ichimoku/core';
import { useBoard } from './board';
import { Star } from './components';
import { useSnapshot } from './data';
import { pct, rupees } from './format';
import { HEALTH_TEXT, HEALTH_TONE } from './MyLists';
import { useMyStocks } from './positions';
import { useReadOnly } from './supabase';
import { Info, SortHead, Tabs, Segmented, sortBy, useSort, type SortState } from './table';
import { TradeDialog, type Picked } from './trade';
import { Button, Card, Chip, Dot, cx } from './ui';

const tone = (n: number | null | undefined) => (n == null || Math.abs(n) < 0.005 ? 'text-muted' : n > 0 ? 'text-bull' : 'text-bear');
const pickedOf = (p: Pick): Picked => ({ key: p.b.row.key, sym: p.b.row.sym, name: p.b.row.name, ex: p.b.row.ex === 'BSE' ? 'BSE' : 'NSE' });

type SortKey = 'best' | 'score' | 'price' | 'today' | 'win' | 'upside' | 'risk' | 'rr';
const SORT_KEYS: readonly SortKey[] = ['best', 'score', 'price', 'today', 'win', 'upside', 'risk', 'rr'];
const SORT_LABEL: Record<SortKey, string> = { best: 'Best first', score: 'Score', price: 'Price', today: 'Today', win: 'Win rate', upside: 'Upside', risk: 'Risk', rr: 'Reward:risk' };
const valueOf = (p: Pick, k: SortKey): number | null =>
  k === 'best' ? p.strength : k === 'score' ? p.b.score : k === 'price' ? p.b.ltp : k === 'today' ? p.b.dayPct : k === 'win' ? p.m.win : k === 'upside' ? p.m.upside : k === 'risk' ? p.m.risk : p.m.rr;

const TABS: Record<PickTier, { label: string; hint: string }> = {
  BUY: { label: 'Buy now', hint: `Confirmed trend, liquid, score 6+, not extended (0-${EXTENDED_PCT}% above Kijun), healthy, reward:risk 1+. Ranked by win rate x reward:risk. The short list to act on.` },
  EARLY: { label: 'Early', hint: 'Momentum is starting: a trend turning up on volume (live) or on the last close, before it is confirmed. Earlier and riskier than Buy now.' },
  ALMOST: { label: 'Almost', hint: 'A confirmed trend that fails exactly one Buy now rule. The reason is shown on each stock, so you know what to wait for.' },
};

function Metric({ label, children, className }: { label: string; children: React.ReactNode; className?: string }) {
  return <div className="min-w-0"><div className="text-[10px] font-semibold uppercase tracking-wide text-muted">{label}</div><div className={cx('num text-[15px] font-semibold', className)}>{children}</div></div>;
}

/** Phone layout: one readable card per stock, nothing scrolls sideways. */
function PickCard({ p, held, canTrade, onTrade }: { p: Pick; held: boolean; canTrade: boolean; onTrade: (book: 'real' | 'paper') => void }) {
  const r = p.b.row;
  return (
    <li className="px-4 py-3.5">
      <div className="flex items-start gap-2.5">
        <Star row={r} price={p.b.ltp} className="mt-0.5" />
        <Link to="/stock/$key" params={{ key: r.key }} className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="text-base font-semibold">{r.sym}</span>
            {held && <Chip tone="accent">Held</Chip>}
            <Chip tone={p.tier === 'BUY' ? 'bull' : p.tier === 'EARLY' ? 'accent' : 'warn'}>{TIER_LABEL[p.tier]}</Chip>
          </span>
          <span className="block truncate text-xs text-muted">{r.name}</span>
        </Link>
        <div className="shrink-0 text-right">
          <div className="num text-base font-semibold">{rupees(p.b.ltp)}</div>
          <div className={cx('num text-xs font-semibold', tone(p.b.dayPct))}>{pct(p.b.dayPct)}</div>
        </div>
      </div>
      <div className="mt-3 grid grid-cols-4 gap-2 rounded-lg bg-surface2/60 px-3 py-2.5">
        <Metric label="Score">{displayScore(p.b.score)}<span className="text-xs font-normal text-muted">/7</span></Metric>
        <Metric label="Win">{p.m.win != null ? `${Math.round(p.m.win * 100)}%` : '—'}</Metric>
        <Metric label="Upside" className="text-bull">{p.m.upside != null ? pct(p.m.upside, 1) : '—'}</Metric>
        <Metric label="Risk" className="text-bear">{p.m.risk != null ? `${p.m.risk.toFixed(1)}%` : '—'}</Metric>
      </div>
      <p className="mt-2 text-xs leading-relaxed text-muted">{p.blocker ? <>Waiting for: <b className="font-medium text-fg">{p.blocker}</b></> : p.why}</p>
      {p.tier === 'BUY' && p.kijun != null && (
        <p className="num mt-1 text-xs text-muted">Buy up to <b className="font-semibold text-fg">{rupees(p.kijun * (1 + EXTENDED_PCT / 100))}</b> · Stop <b className="font-semibold text-fg">{p.stop != null ? rupees(p.stop) : '—'}</b> · R:R <b className="font-semibold text-fg">{p.m.rr?.toFixed(1)}</b></p>
      )}
      {canTrade && p.tier !== 'ALMOST' && (
        <div className="mt-3 grid grid-cols-2 gap-2">
          <Button variant="primary" onClick={() => onTrade('real')}>Buy</Button>
          <Button onClick={() => onTrade('paper')}>Paper trade</Button>
        </div>
      )}
    </li>
  );
}

const LIMIT = 10;

export function Picks() {
  const { universe } = useBoard();
  const snap = useSnapshot();
  const mine = useMyStocks();
  const readOnly = useReadOnly();
  const [tab, setTab] = useState<PickTier>('BUY');
  const [size, setSize] = useState<'all' | Size>('all');
  const [more, setMore] = useState(false);
  const { sort, toggle, set } = useSort<SortKey>('picks', { key: 'best', dir: 'desc' }, SORT_KEYS);
  const [trade, setTrade] = useState<null | { stock: Picked; target: number | null; stop: number | null; book: 'real' | 'paper' }>(null);
  const sizes = useMemo(() => sizeTiers(snap.data?.rows ?? []), [snap.data]);
  const all = useMemo(() => todaysPicks(universe, { size, sizes }), [universe, size, sizes]);
  const counts = useMemo(() => ({ BUY: all.filter((p) => p.tier === 'BUY').length, EARLY: all.filter((p) => p.tier === 'EARLY').length, ALMOST: all.filter((p) => p.tier === 'ALMOST').length }), [all]);
  const held = useMemo(() => new Set(mine.items.filter((i) => i.real || i.paper).map((i) => i.b.row.key)), [mine.items]);
  const rows = useMemo(() => {
    const base = all.filter((p) => p.tier === tab);
    return sort.key === 'best' && sort.dir === 'desc' ? base : sortBy(base, (p) => valueOf(p, sort.key), sort.dir);
  }, [all, tab, sort]);
  const shown = more ? rows : rows.slice(0, LIMIT);
  const H = (k: SortKey, label: string, info?: 'score' | 'upside' | 'risk' | 'rr' | 'win' | 'price', align?: 'right') => <SortHead k={k} sort={sort as SortState<SortKey>} onSort={toggle} info={info} align={align}>{label}</SortHead>;
  const open = (p: Pick, book: 'real' | 'paper') => setTrade({ book, stock: pickedOf(p), stop: p.stop, target: p.target });

  return (
    <Card className="!p-0">
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pb-3 pt-4 sm:px-5">
        <div className="min-w-0">
          <h2 className="text-base font-semibold tracking-tight">Today&apos;s picks</h2>
          <p className="mt-0.5 text-xs leading-relaxed text-muted">{TABS[tab].hint}</p>
        </div>
        <Segmented<'all' | Size> label="Size" value={size} onChange={setSize} options={[{ k: 'all', label: 'All' }, { k: 'LARGE', label: 'Large' }, { k: 'MID', label: 'Mid' }, { k: 'SMALL', label: 'Small' }]} />
      </div>
      <div className="px-2 sm:px-3">
        <Tabs<PickTier> label="Pick tier" value={tab} onChange={(t) => { setTab(t); setMore(false); }} options={(['BUY', 'EARLY', 'ALMOST'] as const).map((k) => ({ k, label: TABS[k].label, count: counts[k] }))} />
      </div>

      {rows.length === 0 ? (
        <p className="px-5 py-10 text-center text-sm text-muted">
          {tab === 'BUY' ? 'No stock passes every Buy now rule. That is a signal too: wait, or look at Early and Almost.' : tab === 'EARLY' ? 'No trend is starting right now. This fills during market hours as trends turn.' : 'Nothing is one rule away right now.'}
        </p>
      ) : (
        <>
          {/* Phones */}
          <div className="sm:hidden">
            <div className="flex items-center justify-between gap-2 border-b border-line/60 px-4 py-2">
              <span className="text-xs text-muted">{rows.length > LIMIT && !more ? `Best ${LIMIT} of ${rows.length}` : `${rows.length} stock${rows.length === 1 ? '' : 's'}`}</span>
              <div className="flex items-center gap-1">
                <select aria-label="Sort by" value={sort.key} onChange={(e) => set({ key: e.target.value as SortKey, dir: 'desc' })} className="min-h-9 rounded-lg border border-line bg-surface2 px-2 text-xs">
                  {SORT_KEYS.map((k) => <option key={k} value={k}>{SORT_LABEL[k]}</option>)}
                </select>
                <button type="button" onClick={() => set({ ...sort, dir: sort.dir === 'desc' ? 'asc' : 'desc' })} aria-label="Reverse sort order" className="min-h-9 rounded-lg border border-line px-2.5 text-xs">{sort.dir === 'desc' ? '▼' : '▲'}</button>
              </div>
            </div>
            <ul className="divide-y divide-line/60">
              {shown.map((p) => <PickCard key={p.b.row.key} p={p} held={held.has(p.b.row.key)} canTrade={!readOnly} onTrade={(book) => open(p, book)} />)}
            </ul>
          </div>

          {/* Tablet and desktop */}
          <div className="hidden overflow-x-auto sm:block">
            <table className="data-table num w-full min-w-[860px] text-sm">
              <thead>
                <tr className="text-left">
                  <th className="w-8 !pl-5" /><th>Stock</th><th>{H('score', 'Score', 'score')}</th><th className="text-right">{H('price', 'Price', 'price', 'right')}</th><th className="text-right">{H('today', 'Today', undefined, 'right')}</th>
                  <th className="text-right">{H('win', 'Win', 'win', 'right')}</th><th className="text-right">{H('upside', 'Upside', 'upside', 'right')}</th><th className="text-right">{H('risk', 'Risk', 'risk', 'right')}</th><th className="text-right">{H('rr', 'R:R', 'rr', 'right')}</th>
                  <th className="text-right">{tab === 'BUY' ? 'Buy up to / Stop' : 'Why'}</th><th className="!pr-5" />
                </tr>
              </thead>
              <tbody>
                {shown.map((p) => {
                  const r = p.b.row;
                  return (
                    <tr key={r.key}>
                      <td className="!pl-5"><Star row={r} price={p.b.ltp} /></td>
                      <td>
                        <Link to="/stock/$key" params={{ key: r.key }} className="font-semibold hover:underline">{r.sym}</Link>
                        {held.has(r.key) && <Chip tone="accent" className="ml-1.5">Held</Chip>}
                        <span className="block max-w-44 truncate text-xs text-muted">{r.name}</span>
                      </td>
                      <td><b>{displayScore(p.b.score)}</b><span className="text-muted">/7</span> <Dot tone={HEALTH_TONE[p.level]}>{HEALTH_TEXT[p.level]}</Dot></td>
                      <td className="text-right">{rupees(p.b.ltp)}</td>
                      <td className={cx('text-right', tone(p.b.dayPct))}>{pct(p.b.dayPct)}</td>
                      <td className="text-right font-semibold">{p.m.win != null ? `${Math.round(p.m.win * 100)}%` : '—'}<span className="block text-[11px] font-normal text-muted">{p.m.n} signals</span></td>
                      <td className="text-right text-bull">{pct(p.m.upside, 1)}<span className="block text-[11px] text-muted">{p.m.days != null ? `~${p.m.days} sessions` : ''}</span></td>
                      <td className="text-right text-bear">{p.m.risk != null ? `${p.m.risk.toFixed(1)}%` : '—'}</td>
                      <td className="text-right font-semibold">{p.m.rr != null ? p.m.rr.toFixed(1) : '—'}</td>
                      <td className="max-w-56 text-right text-xs">
                        {p.tier === 'BUY' && p.kijun != null ? <>{rupees(p.kijun * (1 + EXTENDED_PCT / 100))}<span className="block text-muted">stop {p.stop != null ? rupees(p.stop) : '—'}</span></> : <span className="text-muted">{p.blocker ?? p.stage.why}</span>}
                      </td>
                      <td className="!pr-5 text-right">
                        {!readOnly && p.tier !== 'ALMOST' && <span className="inline-flex gap-1"><Button size="sm" variant="primary" onClick={() => open(p, 'real')}>Buy</Button><Button size="sm" onClick={() => open(p, 'paper')}>Paper</Button></span>}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {rows.length > LIMIT && (
            <div className="border-t border-line px-4 py-3 text-center">
              <Button size="sm" onClick={() => setMore((m) => !m)}>{more ? 'Show fewer' : `Show all ${rows.length}`}</Button>
            </div>
          )}
        </>
      )}
      <p className="flex flex-wrap items-center gap-x-1 border-t border-line px-4 py-2.5 text-[11px] leading-relaxed text-muted sm:px-5">
        Win, Upside and Risk come from this stock&apos;s past signals (history, not a promise). Confirm the market regime and news before buying. <Info id="start" /> What &quot;starting&quot; means.
      </p>
      {trade && <TradeDialog book={trade.book} onClose={() => setTrade(null)} initial={{ stock: trade.stock, side: 'buy', target: trade.target ? Math.round(trade.target * 20) / 20 : null, stop: trade.stop ? Math.round(trade.stop * 20) / 20 : null }} />}
    </Card>
  );
}
