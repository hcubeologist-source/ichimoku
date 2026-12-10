import { useMemo, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useVirtualizer } from '@tanstack/react-virtual';
import { addSessions, displayScore, hasHalfPoint, SIZE_LABEL, STAGE_LABEL, type Stage } from '@ichimoku/core';
import { ApiError } from './api';
import { ErrorBlock, Star } from './components';
import { useMarket, useQuoteMap, useSnapshot } from './data';
import { ago, rupees } from './format';
import { SCAN_SORTS, baseFilter, buildScan, sortScan, stageMatch, type ScanRow, type ScanSort, type StageFilter } from './scan';
import { DEFAULT_FILTERS, useUI } from './store';
import { useIsAdmin } from './supabase';
import { Chip, Info, MobileSort, Segmented, SortHead, Tabs, useSort } from './table';
import { cx } from './ui';

/** Fixed column widths (rem) so headers and cells always line up; the stock column takes the rest. */
const COLS = (with5d: boolean) => `minmax(6rem,1fr) 5rem 4.25rem 5.5rem 6.5rem ${with5d ? '3rem ' : ''}3.5rem 5rem 4rem 3.5rem 3.5rem`;
const SORT_KEYS = Object.keys(SCAN_SORTS) as ScanSort[];
const sp = (n: number | null | undefined, d = 1) => (n == null || !Number.isFinite(n) ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(d)}%`);
const tone = (n: number | null | undefined) => (n == null || Math.abs(n) < 0.05 ? 'text-muted' : n > 0 ? 'text-bull' : 'text-bear');
const LIQ = { GOOD: ['', ''], OKAY: ['Thin', 'text-warn'], POOR: ['Illiquid', 'text-bear'] } as const;
const STAGE_TONE: Record<Stage, string> = {
  STARTING: 'border-accent/50 bg-accent/10 text-accent', FRESH: 'border-bull/40 bg-bull/10 text-bull', PULLBACK: 'border-bull/30 text-bull',
  TRENDING: 'border-line text-fg', BUILDING: 'border-line text-muted', EXTENDED: 'border-warn/40 bg-warn/10 text-warn', NONE: 'border-line text-muted',
};
const STAGES: StageFilter[] = ['all', 'STARTING', 'FRESH', 'PULLBACK', 'TRENDING', 'BUILDING', 'EXTENDED'];

export function StageBadge({ x }: { x: Pick<ScanRow, 'stage' | 'stageLive' | 'stageWhy' | 'dir'> }) {
  return (
    <span title={x.stageWhy} className={cx('inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-semibold', STAGE_TONE[x.stage])}>
      {x.stageLive && <span aria-label="live" className="size-1.5 rounded-full bg-accent" />}
      {STAGE_LABEL[x.stage]}
      {x.dir === -1 && x.stage !== 'NONE' && <span className="text-bear">down</span>}
    </span>
  );
}

function ScoreCell({ x }: { x: ScanRow }) {
  const s = displayScore(x.score);
  const c = displayScore(x.closeScore);
  const conf = x.r.conf !== 0 && x.r.conf === x.dir;
  return (
    <span className="whitespace-nowrap text-right" title={`Ichimoku score in whole points${hasHalfPoint(x.score) ? ' (+½ for moderate volume, not shown)' : ''}. ${x.live ? `Live (provisional until the close): ${s}. Last close: ${c}.` : `At the last close: ${c}.`}${conf ? ' Confirmed on two closes (✓).' : ''}`}>
      {conf && <span className="mr-1 text-[11px] text-muted" aria-label="confirmed">conf.</span>}
      <span className={cx('num font-semibold', s >= 6 ? 'text-bull' : s <= -6 ? 'text-bear' : '')}>{s}</span>
      <span className="text-muted">/7</span>
    </span>
  );
}

function Upside({ x }: { x: ScanRow }) {
  const m = x.m;
  if (m.upside == null) return <span className="text-right text-muted" title={x.dir < 0 ? 'Short-side history is computed for F&O stocks only' : 'Shown for bullish-leaning stocks after the daily run'}>—</span>;
  const by = m.days != null && x.r.date ? new Date(addSessions(x.r.date, m.days) + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : null;
  return (
    <span className={cx('num text-right font-semibold', x.dir < 0 ? 'text-bear' : 'text-bull')} title={`Typical best ${x.dir < 0 ? 'fall' : 'gain'} after ${m.n} past signals on this stock (blended with all stocks), usually within ${m.days} sessions${by ? ` (around ${by})` : ''}. An average, not a promise.`}>
      {x.dir < 0 ? '−' : '+'}{m.upside.toFixed(1)}%
    </span>
  );
}

function StockCell({ x }: { x: ScanRow }) {
  const r = x.r;
  const [liq, liqTone] = LIQ[r.liq];
  return (
    <span className="flex min-w-0 items-center gap-1.5" title={`${r.name} · ${SIZE_LABEL[x.size]} cap${x.fund ? ' (fund)' : ''} · ₹${r.turnoverCr.toLocaleString('en-IN')} Cr traded a day · ${r.liq.toLowerCase()} liquidity`}>
      <span className="truncate font-semibold">{r.sym}</span>
      {liq && <span className={cx('text-[10px]', liqTone)} aria-label={`${r.liq.toLowerCase()} liquidity`}>{liq}</span>}
      {r.fo && <span className="shrink-0 rounded bg-surface2 px-1 text-[9px] font-semibold text-muted">F&amp;O</span>}
    </span>
  );
}

function RowView({ x, with5d, onWhy }: { x: ScanRow; with5d: boolean; onWhy: (x: ScanRow) => void }) {
  const r = x.r;
  const m = x.m;
  const stageTitle = `${x.stageWhy}${r.age > 0 ? ` Signal ${r.age} session${r.age === 1 ? '' : 's'} old, ${sp(x.b.sinceSignal)} since.` : ''}`;
  return (
    <div className="flex h-full items-center gap-1 border-b border-line/70 pr-1 hover:bg-surface/60">
      <Star row={r} price={x.q?.ltp} className="!size-10 shrink-0" />
      {/* Wide screens: one line per stock, columns fixed to the header. */}
      <Link to="/stock/$key" params={{ key: r.key }} className="hidden min-w-0 flex-1 items-center gap-x-2.5 text-sm xl:grid" style={{ gridTemplateColumns: COLS(with5d) }}>
        <StockCell x={x} />
        <span className="num text-right">{rupees(x.b.ltp)}</span>
        <span className={cx('num text-right', tone(x.today))}>{sp(x.today, 2)}</span>
        <ScoreCell x={x} />
        <span className="min-w-0" title={stageTitle}><StageBadge x={x} /></span>
        {with5d && (
          <span className={cx('num text-right', x.d5 == null ? 'text-muted' : x.dir * x.d5 >= 3 ? 'font-semibold text-accent' : tone(x.d5))} title="Score points gained or lost over the last 5 sessions">
            {x.d5 == null ? '—' : `${x.d5 > 0 ? '+' : ''}${x.d5}`}
          </span>
        )}
        <span className={cx('num text-right', x.rvol == null ? 'text-muted' : x.rvol >= 1.5 ? 'font-semibold text-accent' : x.rvol < 0.8 ? 'text-muted' : '')} title={x.rvolLive ? 'Today so far, projected to a full day, vs the 20-day average' : 'Last session vs the 20-day average'}>
          {x.rvol == null ? '—' : `${x.rvol.toFixed(1)}×`}
        </span>
        <Upside x={x} />
        <span className={cx('num text-right', m.risk == null ? 'text-muted' : 'text-bear')}>{m.risk != null ? `${m.risk.toFixed(1)}%` : '—'}</span>
        <span className={cx('num text-right', m.rr == null ? 'text-muted' : m.rr >= 2 ? 'font-semibold text-bull' : m.rr >= 1.2 ? '' : 'text-muted')}>{m.rr != null ? `${m.rr.toFixed(1)}×` : '—'}</span>
        <span className={cx('num text-right', m.win == null ? 'text-muted' : m.win >= 0.4 ? 'font-semibold text-bull' : m.win >= 0.3 ? '' : 'text-muted')} title={m.n ? `${m.n} past signals on this stock (blended with all stocks)` : undefined}>{m.win != null ? `${Math.round(m.win * 100)}%` : '—'}</span>
      </Link>
      {/* Narrower screens: a two-line card. */}
      <Link to="/stock/$key" params={{ key: r.key }} className="min-w-0 flex-1 py-1.5 xl:hidden">
        <span className="flex items-center gap-2">
          <span className="flex min-w-0 shrink-0 items-center gap-1.5 font-semibold">{r.sym}{r.fo && <span className="rounded bg-surface2 px-1 text-[9px] font-semibold text-muted">F&amp;O</span>}</span>
          <span className="ml-auto num text-sm">{rupees(x.b.ltp)}</span>
          <span className={cx('num w-12 text-right text-xs', tone(x.today))}>{sp(x.today, 1)}</span>
        </span>
        <span className="mt-1 flex items-center gap-2.5 overflow-hidden whitespace-nowrap text-xs text-muted">
          <StageBadge x={x} />
          <span><b className="num text-fg">{displayScore(x.score)}</b>/7</span>
          <span>{x.dir < 0 ? 'Fall' : 'Up'} <b className={cx('num', x.dir < 0 ? 'text-bear' : 'text-bull')}>{m.upside != null ? `${x.dir < 0 ? '−' : '+'}${m.upside.toFixed(1)}%` : '—'}</b></span>
          <span>Risk <b className="num text-fg">{m.risk != null ? `${m.risk.toFixed(1)}%` : '—'}</b></span>
          <span className="hidden sm:inline">Vol <b className="num text-fg">{x.rvol != null ? `${x.rvol.toFixed(1)}×` : '—'}</b></span>
          <span className="hidden sm:inline">Win <b className="num text-fg">{m.win != null ? `${Math.round(m.win * 100)}%` : '—'}</b></span>
        </span>
      </Link>
      <button onClick={() => onWhy(x)} aria-label={`Why ${r.sym} scores ${x.rank}`} title="Overall score 0-100: click for its parts" className={cx('num ml-6 grid h-8 w-12 shrink-0 place-items-center rounded-lg text-xs font-semibold hover:bg-surface2', x.rank >= 75 ? 'bg-bull/10 text-bull' : 'bg-surface2/60 text-fg')}>
        {x.dir === -1 ? '—' : x.rank}
      </button>
    </div>
  );
}

function WhySheet({ x, onClose }: { x: ScanRow; onClose: () => void }) {
  return (
    <div role="dialog" aria-modal="true" aria-label={`Score of ${x.r.sym}`} className="fixed inset-0 z-30 flex items-end bg-surface2/70 sm:items-center sm:justify-center" onClick={onClose}>
      <div className="w-full max-w-md rounded-t-xl border border-line bg-surface p-4 sm:rounded-xl" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-semibold">{x.r.sym}: score {x.rank}/100</h3>
        <p className="mb-2 text-xs text-muted">{x.stageWhy}</p>
        <ul className="space-y-1 text-sm">
          {x.rankParts.map((p) => (
            <li key={p.label} className="flex justify-between gap-3">
              <span>{p.label}: <span className="text-muted">{p.why}</span></span>
              <span className={p.points < 0 ? 'text-bear' : p.points > 0 ? 'text-bull' : 'text-muted'}>{p.points > 0 ? '+' : ''}{p.points}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-muted">Computed from the live score and volume during the session. Market regime, news and events are applied in the trade plan, not here.</p>
        <button onClick={onClose} className="mt-3 min-h-11 w-full rounded-xl border border-line">Close</button>
      </div>
    </div>
  );
}

export function Scanner() {
  const snap = useSnapshot();
  const market = useMarket();
  const quotes = useQuoteMap(market.tokenValid && !!snap.data);
  const { filters: f, setFilters, resetFilters, watchlist } = useUI();
  const { sort, toggle, set } = useSort<ScanSort>('scanner', { key: 'rank', dir: 'desc' }, SORT_KEYS);
  const [why, setWhy] = useState<ScanRow | null>(null);
  const planStops = useMemo(() => new Map((snap.data?.plans ?? []).map((p) => [p.key, p.stopPct])), [snap.data]);
  const all = useMemo(() => (snap.data ? buildScan(snap.data.rows, quotes.map, planStops) : []), [snap.data, quotes.map, planStops]);
  const watch = useMemo(() => new Set(watchlist), [watchlist]);
  const base = useMemo(() => all.filter((x) => baseFilter(x, f, watch)), [all, f, watch]);
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: base.length };
    for (const x of base) c[x.stage] = (c[x.stage] ?? 0) + 1;
    return c;
  }, [base]);
  const rows = useMemo(() => sortScan(f.search.trim() || f.watchlistOnly ? base : base.filter((x) => stageMatch(x, f.stage)), sort.key, sort.dir, f.trend), [base, f.stage, f.search, f.watchlistOnly, sort, f.trend]);

  const parentRef = useRef<HTMLDivElement>(null);
  const wide = typeof window !== 'undefined' && window.matchMedia('(min-width: 1280px)').matches;
  // The page scrolls inside #app-scroll (the app shell keeps the header and the phone's bottom bar fixed), not the window.
  const scroller = () => document.getElementById('app-scroll');
  const marginOf = () => {
    const el = parentRef.current;
    const sc = scroller();
    return el && sc ? el.getBoundingClientRect().top - sc.getBoundingClientRect().top + sc.scrollTop : 0;
  };
  const v = useVirtualizer({ count: rows.length, estimateSize: () => (wide ? 48 : 64), overscan: 10, getScrollElement: scroller, scrollMargin: marginOf() });
  const with5d = useMemo(() => all.some((x) => x.d5 != null), [all]);

  if (snap.isLoading) return <SkeletonList />;
  if (snap.isError) {
    const code = snap.error instanceof ApiError ? snap.error.code : 'network';
    if (code === 'no_snapshot') return <EmptyNoSnapshot reason={(snap.error as ApiError).detail?.reason as string} onRetry={() => snap.refetch()} />;
    return <ErrorBlock code={code} onRetry={() => snap.refetch()} />;
  }
  const d = snap.data!;
  const stale = Date.now() - d.asof > 36 * 3600_000;
  const searching = !!f.search.trim() || f.watchlistOnly;
  const dirty = (Object.keys(DEFAULT_FILTERS) as (keyof typeof DEFAULT_FILTERS)[]).some((k) => k !== 'stage' && k !== 'search' && f[k] !== DEFAULT_FILTERS[k]);
  const H = <K extends ScanSort>(k: K, label: string, info?: Parameters<typeof SortHead>[0]['info'], align: 'left' | 'right' = 'right') => <SortHead k={k} sort={sort} onSort={toggle} info={info} align={align}>{label}</SortHead>;
  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Scanner</h1>
          <p className="mt-0.5 text-sm text-muted">
            {d.rows.length.toLocaleString('en-IN')} stocks · daily data {ago(d.asof)} ·{' '}
            {quotes.asof ? <>prices {market.open ? <span className="text-bull">live</span> : 'last close'}{quotes.stale ? ' (provider busy: last good prices)' : ''}</> : quotes.error ? <span className="text-warn">live prices unavailable: last close shown</span> : 'loading prices…'}
          </p>
        </div>
        <input type="search" aria-label="Search symbol or name" placeholder="Search any stock…" value={f.search} onChange={(e) => setFilters({ search: e.target.value })} className="min-h-10 w-full rounded-xl border border-line bg-surface px-3 text-sm sm:w-64" />
      </div>
      {stale && <p className="mb-3 rounded-xl border border-warn px-3 py-2 text-xs text-warn">Daily data is {ago(d.asof)}: the pipeline may have failed.</p>}

      <Tabs
        label="Stage"
        value={f.stage}
        onChange={(stage) => setFilters({ stage })}
        options={STAGES.map((s) => ({
          k: s,
          count: counts[s] ?? 0,
          title: s === 'STARTING' ? 'Trend forming now: first close with every condition, score up 3+ in 5 sessions, or live momentum today (⚡)' : undefined,
          label: s === 'all' ? 'All' : s === 'STARTING' ? 'Starting' : STAGE_LABEL[s as Stage],
        }))}
        after={<Info id="stage" />}
      />

      <div className="-mx-4 flex items-center gap-2 overflow-x-auto px-4 py-3 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0">
        <Segmented label="Trend" value={f.trend} onChange={(trend) => setFilters({ trend })} options={[{ k: 'bull', label: 'Bullish', tone: 'bull' }, { k: 'bear', label: 'Bearish', tone: 'bear' }, { k: 'all', label: 'Both' }]} />
        <Segmented label="Size" value={f.size} onChange={(size) => setFilters({ size })} options={[{ k: 'all', label: 'All sizes' }, { k: 'LARGE', label: 'Large' }, { k: 'MID', label: 'Mid' }, { k: 'SMALL', label: 'Small' }]} />
        <span aria-hidden className="mx-1 hidden h-5 w-px bg-line sm:block" />
        <Chip on={f.confirmed} onClick={() => setFilters({ confirmed: !f.confirmed })} title="Trend conditions held on the last two closes">Confirmed</Chip>
        <Chip on={f.fno} onClick={() => setFilters({ fno: !f.fno })} title="Stocks with futures and options">F&amp;O</Chip>
        <Chip on={f.watchlistOnly} onClick={() => setFilters({ watchlistOnly: !f.watchlistOnly })}>Watchlist</Chip>
        <Chip on={f.liquidOnly} onClick={() => setFilters({ liquidOnly: !f.liquidOnly })} title="Hide poor liquidity (under ₹5 Cr a day) and ETFs/funds">Liquid only</Chip>
        {dirty && <button onClick={() => { resetFilters(); set({ key: 'rank', dir: 'desc' }); }} className="min-h-9 px-2 text-[13px] text-muted hover:text-fg">Reset</button>}
        <span className="ml-auto hidden text-[13px] text-muted sm:inline">{rows.length.toLocaleString('en-IN')} shown</span>
      </div>
      <div className="mb-2 flex items-center justify-between gap-2 sm:hidden">
        <span className="text-[13px] text-muted">{rows.length.toLocaleString('en-IN')} shown</span>
        <MobileSort sort={sort} set={set} options={SCAN_SORTS} />
      </div>
      {searching && <p className="mb-2 text-xs text-muted">{f.search.trim() ? 'Search covers every stock, whatever the filters.' : 'Watchlist shows every starred stock, whatever the filters.'}</p>}

      {rows.length === 0 ? (
        <p className="rounded-xl border border-line p-4 text-sm text-muted">No stocks match. {f.stage !== 'all' ? 'Try the "All" tab' : 'Try another size or trend'}{f.liquidOnly ? ', or turn off "Liquid only"' : ''}.</p>
      ) : (
        <>
          <div role="row" className="label sticky top-0 z-10 hidden items-center gap-1 border-y border-line bg-bg/95 py-2.5 pr-1 backdrop-blur xl:flex">
            <span className="w-10 shrink-0" />
            <span className="grid flex-1 items-center gap-x-2.5" style={{ gridTemplateColumns: COLS(with5d) }}>
              {H('stock', 'Stock', 'stock', 'left')}{H('price', 'Price', 'price')}{H('today', 'Today')}{H('score', 'Ichimoku', 'score')}{H('stage', 'Stage', 'stage', 'left')}
              {with5d && H('mom', '5d', 'momentum')}{H('vol', 'Vol', 'volume')}{H('upside', f.trend === 'bear' ? 'Fall' : 'Upside', 'upside')}{H('risk', 'Risk', 'risk')}
              {H('rr', 'R:R', 'rr')}{H('win', 'Win', 'win')}
            </span>
            <span className="w-[4.5rem] shrink-0">{H('rank', 'Score', 'rank')}</span>
          </div>
          <div ref={parentRef} style={{ height: v.getTotalSize(), position: 'relative' }}>
            {v.getVirtualItems().map((vi) => (
              <div key={vi.key} style={{ position: 'absolute', top: 0, left: 0, right: 0, height: vi.size, transform: `translateY(${vi.start - v.options.scrollMargin}px)` }}>
                <RowView x={rows[vi.index]!} with5d={with5d} onWhy={setWhy} />
              </div>
            ))}
          </div>
        </>
      )}
      <p className="mt-3 text-xs text-muted">Decision support from historical Ichimoku signals, not investment advice. Live scores are provisional until the 15:30 close.</p>
      {why && <WhySheet x={why} onClose={() => setWhy(null)} />}
    </div>
  );
}

function SkeletonList() {
  return (
    <div aria-busy="true" aria-label="Loading scanner" className="space-y-2">
      {Array.from({ length: 8 }, (_, i) => <div key={i} className="h-14 animate-pulse rounded-xl bg-surface2" />)}
    </div>
  );
}

function EmptyNoSnapshot({ reason, onRetry }: { reason?: string; onRetry: () => void }) {
  const admin = useIsAdmin();
  return (
    <div className="space-y-2 rounded-xl border border-line p-4">
      <h2 className="text-lg font-semibold">No scanner data yet</h2>
      <p className="text-sm text-muted">
        {!admin
          ? 'The daily scores are being prepared. Please check back shortly.'
          : reason === 'database_not_bound'
            ? 'The database is not connected to this deployment. Create the free D1 database and bind it (see docs/DEPLOYMENT.md).'
            : 'The daily pipeline has not published a snapshot. Run the "Daily snapshot" GitHub Action once (it needs the Upstox Analytics Token).'}
      </p>
      <button onClick={onRetry} className="min-h-11 rounded-xl border border-line px-4">Check again</button>
    </div>
  );
}
