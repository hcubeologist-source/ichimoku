import { useMemo, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useWindowVirtualizer } from '@tanstack/react-virtual';
import { addSessions, displayScore, hasHalfPoint, SIZE_LABEL, STAGE_LABEL, type Stage } from '@ichimoku/core';
import { ApiError } from './api';
import { ErrorBlock, Star } from './components';
import { useMarket, useQuoteMap, useSnapshot } from './data';
import { ago, rupees } from './format';
import { SCAN_SORTS, baseFilter, buildScan, sortScan, stageMatch, type ScanRow, type ScanSort, type StageFilter } from './scan';
import { useUI } from './store';
import { Chip, Info, MobileSort, Segmented, SortHead, useSort } from './table';
import { cx } from './ui';

const GRID = 'grid-cols-[1.7fr_1fr_0.8fr_1.15fr_0.65fr_0.6fr_0.85fr_0.6fr_0.6fr_0.55fr_0.5fr]';
const SORT_KEYS = Object.keys(SCAN_SORTS) as ScanSort[];
const sp = (n: number | null | undefined, d = 1) => (n == null || !Number.isFinite(n) ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(d)}%`);
const tone = (n: number | null | undefined) => (n == null || Math.abs(n) < 0.05 ? 'text-muted' : n > 0 ? 'text-bull' : 'text-bear');
const LIQ = { GOOD: ['●', 'text-bull'], OKAY: ['◐', 'text-warn'], POOR: ['○', 'text-bear'] } as const;
const STAGE_TONE: Record<Stage, string> = {
  STARTING: 'border-accent/50 bg-accent/10 text-accent', FRESH: 'border-bull/40 bg-bull/10 text-bull', PULLBACK: 'border-bull/30 text-bull',
  TRENDING: 'border-line text-fg', BUILDING: 'border-line text-muted', EXTENDED: 'border-warn/40 bg-warn/10 text-warn', NONE: 'border-line text-muted',
};
const STAGES: StageFilter[] = ['all', 'STARTING', 'FRESH', 'PULLBACK', 'TRENDING', 'BUILDING', 'EXTENDED'];

export function StageBadge({ x }: { x: Pick<ScanRow, 'stage' | 'stageLive' | 'stageWhy' | 'dir'> }) {
  return (
    <span title={x.stageWhy} className={cx('inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] font-semibold', STAGE_TONE[x.stage])}>
      {x.stageLive && <span aria-label="live">⚡</span>}
      {STAGE_LABEL[x.stage]}
      {x.dir === -1 && x.stage !== 'NONE' && <span className="text-bear">↓</span>}
    </span>
  );
}

function ScoreCell({ x }: { x: ScanRow }) {
  const s = displayScore(x.score);
  const c = displayScore(x.closeScore);
  const moved = x.live && s !== c;
  return (
    <span title={`Ichimoku score in whole points${hasHalfPoint(x.score) ? ' (+½ for moderate volume, not shown)' : ''}. ${x.live ? `Live (provisional until the close): ${s}. Last close: ${c}.` : `At the last close: ${c}.`}${x.r.conf === x.dir && x.dir ? ' Confirmed on two closes.' : ''}`}>
      <span className={cx('num font-semibold', s >= 6 ? 'text-bull' : s <= -6 ? 'text-bear' : '')}>{s}</span>
      <span className="text-muted">/7</span>
      {x.r.conf !== 0 && x.r.conf === x.dir && <span className="ml-1 text-[11px] text-muted" aria-label="confirmed">✔</span>}
      <span className="block text-[11px] text-muted">{moved ? <span className={s > c ? 'text-bull' : 'text-bear'}>{s > c ? '▲' : '▼'} from {c}</span> : x.live ? 'live' : 'close'}</span>
    </span>
  );
}

function Upside({ x }: { x: ScanRow }) {
  const m = x.m;
  if (m.upside == null) return <span className="text-muted" title={x.dir < 0 ? 'Short-side history is computed for F&O stocks only' : 'Shown for bullish-leaning stocks after the daily run'}>—</span>;
  const by = m.days != null && x.r.date ? new Date(addSessions(x.r.date, m.days) + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : null;
  return (
    <span title={`Typical best ${x.dir < 0 ? 'fall' : 'gain'} after ${m.n} past signals on this stock (blended with all stocks), usually within ${m.days} sessions. An average, not a promise.`}>
      <span className={cx('num block font-semibold', x.dir < 0 ? 'text-bear' : 'text-bull')}>{x.dir < 0 ? '−' : '+'}{m.upside.toFixed(1)}%</span>
      {by && <span className="block text-[11px] text-muted">by {by}</span>}
    </span>
  );
}

function RowView({ x, onWhy }: { x: ScanRow; onWhy: (x: ScanRow) => void }) {
  const r = x.r;
  const [liq, liqTone] = LIQ[r.liq];
  const m = x.m;
  return (
    <div className="flex h-full items-center gap-1 border-b border-line pr-1">
      <Star row={r} price={x.q?.ltp} className="!size-10 shrink-0" />
      {/* Desktop: one grid row per stock. */}
      <Link to="/stock/$key" params={{ key: r.key }} className={cx('hidden min-w-0 flex-1 items-center gap-x-2 text-sm sm:grid', GRID)}>
        <span className="min-w-0" title={`${r.name} · ₹${r.turnoverCr.toLocaleString('en-IN')} Cr traded a day · ${r.liq.toLowerCase()} liquidity`}>
          <span className="flex items-center gap-1 truncate font-semibold">
            {r.sym}
            <span className={cx('text-[10px]', liqTone)} aria-label={`${r.liq.toLowerCase()} liquidity`}>{liq}</span>
            {r.fo && <span className="rounded bg-surface2 px-1 text-[9px] font-semibold text-muted">F&amp;O</span>}
          </span>
          <span className="block truncate text-[11px] text-muted">{SIZE_LABEL[x.size]}{x.fund ? ' · fund' : ''} · {r.name}</span>
        </span>
        <span>
          <span className="num block">{rupees(x.b.ltp)}</span>
          <span className={cx('num block text-[11px]', tone(x.today))}>{sp(x.today, 2)}</span>
        </span>
        <ScoreCell x={x} />
        <span className="min-w-0">
          <StageBadge x={x} />
          <span className="block truncate text-[11px] text-muted">{r.age > 0 ? <>{r.age}d · <span className={tone(x.b.sinceSignal)}>{sp(x.b.sinceSignal)}</span></> : x.start ? x.start.reasons[0] : '—'}</span>
        </span>
        <span className={cx('num', x.d5 == null ? 'text-muted' : x.dir * x.d5 >= 3 ? 'font-semibold text-accent' : tone(x.d5))} title="Score points gained or lost over the last 5 sessions">
          {x.d5 == null ? '—' : `${x.d5 > 0 ? '+' : ''}${x.d5}`}
        </span>
        <span className={cx('num', x.rvol == null ? 'text-muted' : x.rvol >= 1.5 ? 'font-semibold text-accent' : x.rvol < 0.8 ? 'text-muted' : '')} title={x.rvolLive ? 'Today so far, projected to a full day, vs the 20-day average' : 'Last session vs the 20-day average'}>
          {x.rvol == null ? '—' : `${x.rvol.toFixed(1)}×`}
        </span>
        <Upside x={x} />
        <span className={cx('num', m.risk == null && 'text-muted')}>{m.risk != null ? <span className="text-bear">{m.risk.toFixed(1)}%</span> : '—'}</span>
        <span className={cx('num', m.rr == null ? 'text-muted' : m.rr >= 2 ? 'font-semibold text-bull' : m.rr >= 1.2 ? '' : 'text-muted')}>{m.rr != null ? `${m.rr.toFixed(1)}×` : '—'}</span>
        <span className={cx('num', m.win == null ? 'text-muted' : m.win >= 0.4 ? 'font-semibold text-bull' : m.win >= 0.3 ? '' : 'text-muted')} title={m.n ? `${m.n} past signals on this stock (blended with all stocks)` : undefined}>{m.win != null ? `${Math.round(m.win * 100)}%` : '—'}</span>
        <span />
      </Link>
      {/* Mobile: a two-line card. */}
      <Link to="/stock/$key" params={{ key: r.key }} className="min-w-0 flex-1 py-1 sm:hidden">
        <span className="flex items-center gap-1.5">
          <span className="truncate font-semibold">{r.sym}</span>
          <span className={cx('text-[10px]', liqTone)}>{liq}</span>
          <StageBadge x={x} />
          <span className="ml-auto num text-sm">{rupees(x.b.ltp)}</span>
        </span>
        <span className="mt-0.5 flex items-center gap-2 text-xs text-muted">
          <span>{SIZE_LABEL[x.size]}</span>
          <span>Score <b className="num text-fg">{displayScore(x.score)}</b></span>
          {x.d5 != null && <span>5d {x.d5 > 0 ? '+' : ''}{x.d5}</span>}
          {x.rvol != null && <span>Vol {x.rvol.toFixed(1)}×</span>}
          <span className={cx('ml-auto num', tone(x.today))}>{sp(x.today, 2)}</span>
        </span>
        <span className="mt-0.5 flex gap-2 text-xs text-muted">
          <span>Up <b className={cx('num', x.dir < 0 ? 'text-bear' : 'text-bull')}>{m.upside != null ? `${x.dir < 0 ? '−' : '+'}${m.upside.toFixed(1)}%` : '—'}</b></span>
          <span>Risk <b className="num text-fg">{m.risk != null ? `${m.risk.toFixed(1)}%` : '—'}</b></span>
          <span>R:R <b className="num text-fg">{m.rr != null ? `${m.rr.toFixed(1)}×` : '—'}</b></span>
          <span>Win <b className="num text-fg">{m.win != null ? `${Math.round(m.win * 100)}%` : '—'}</b></span>
        </span>
      </Link>
      <button onClick={() => onWhy(x)} aria-label={`Why ${r.sym} has rank ${x.rank}`} title="Rank: click for its parts" className="num min-h-10 min-w-10 shrink-0 rounded-lg border border-line px-1.5 text-xs">
        {x.dir === -1 ? '—' : x.rank}
      </button>
    </div>
  );
}

function WhySheet({ x, onClose }: { x: ScanRow; onClose: () => void }) {
  return (
    <div role="dialog" aria-modal="true" aria-label={`Rank of ${x.r.sym}`} className="fixed inset-0 z-30 flex items-end bg-surface2/70 sm:items-center sm:justify-center" onClick={onClose}>
      <div className="w-full max-w-md rounded-t-xl border border-line bg-surface p-4 sm:rounded-xl" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-semibold">{x.r.sym}: rank {x.rank}/100</h3>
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
  const wide = typeof window !== 'undefined' && window.matchMedia('(min-width: 640px)').matches;
  const v = useWindowVirtualizer({ count: rows.length, estimateSize: () => (wide ? 56 : 84), overscan: 10, scrollMargin: parentRef.current?.offsetTop ?? 0 });

  if (snap.isLoading) return <SkeletonList />;
  if (snap.isError) {
    const code = snap.error instanceof ApiError ? snap.error.code : 'network';
    if (code === 'no_snapshot') return <EmptyNoSnapshot reason={(snap.error as ApiError).detail?.reason as string} onRetry={() => snap.refetch()} />;
    return <ErrorBlock code={code} onRetry={() => snap.refetch()} />;
  }
  const d = snap.data!;
  const stale = Date.now() - d.asof > 36 * 3600_000;
  const searching = !!f.search.trim() || f.watchlistOnly;
  const H = <K extends ScanSort>(k: K, label: string, info?: Parameters<typeof SortHead>[0]['info'], align?: 'right') => <SortHead k={k} sort={sort} onSort={toggle} info={info} align={align}>{label}</SortHead>;
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">Scanner</h1>
        <span className="text-sm text-muted">
          {d.rows.length.toLocaleString('en-IN')} stocks · daily data {ago(d.asof)} ·{' '}
          {quotes.asof ? <>prices {market.open ? <span className="text-bull">live</span> : 'last close'} {ago(quotes.asof)}{quotes.stale ? ' (provider busy: last good prices)' : ''}</> : quotes.error ? <span className="text-warn">live prices unavailable: last close shown</span> : 'loading prices…'}
        </span>
        {stale && <span className="rounded-xl border border-warn px-2 py-0.5 text-xs text-warn">⚠ daily data is {ago(d.asof)}: the pipeline may have failed</span>}
      </div>

      <div className="mb-2 flex flex-wrap items-center gap-2">
        <Segmented label="Trend" value={f.trend} onChange={(trend) => setFilters({ trend })} options={[{ k: 'bull', label: 'Bullish', tone: 'bull' }, { k: 'bear', label: 'Bearish', tone: 'bear' }, { k: 'all', label: 'All' }]} />
        <Segmented label="Size" value={f.size} onChange={(size) => setFilters({ size })} options={[{ k: 'all', label: 'All sizes' }, { k: 'LARGE', label: 'Large' }, { k: 'MID', label: 'Mid' }, { k: 'SMALL', label: 'Small' }]} />
        <Info id="stock" />
        <input aria-label="Search symbol or name" placeholder="Search any stock…" value={f.search} onChange={(e) => setFilters({ search: e.target.value })} className="min-h-10 min-w-40 flex-1 rounded-xl border border-line bg-transparent px-3 text-sm sm:max-w-xs" />
      </div>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        {STAGES.map((s) => (
          <Chip key={s} on={f.stage === s} onClick={() => setFilters({ stage: s })} count={counts[s] ?? 0} title={s === 'STARTING' ? 'Trend forming now: first close with every condition, score up 3+ in 5 sessions, or live momentum today (⚡)' : undefined}>
            {s === 'all' ? 'All stages' : s === 'STARTING' ? '⚡ Starting' : STAGE_LABEL[s as Stage]}
          </Chip>
        ))}
        <Info id="stage" />
      </div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Chip on={f.confirmed} onClick={() => setFilters({ confirmed: !f.confirmed })} title="Trend conditions held on the last two closes">✔ Confirmed</Chip>
        <Chip on={f.fno} onClick={() => setFilters({ fno: !f.fno })} title="Stocks with futures and options">F&amp;O</Chip>
        <Chip on={f.watchlistOnly} onClick={() => setFilters({ watchlistOnly: !f.watchlistOnly })}>★ Watchlist</Chip>
        <Chip on={f.liquidOnly} onClick={() => setFilters({ liquidOnly: !f.liquidOnly })} title="Hide poor liquidity (under ₹5 Cr a day) and ETFs/funds">Liquid stocks only</Chip>
        <button onClick={() => { resetFilters(); set({ key: 'rank', dir: 'desc' }); }} className="min-h-10 px-2 text-sm text-muted underline">Reset</button>
        <span className="ml-auto text-sm text-muted">{rows.length.toLocaleString('en-IN')} shown</span>
        <MobileSort sort={sort} set={set} options={SCAN_SORTS} />
      </div>
      {searching && <p className="mb-2 text-xs text-muted">{f.search.trim() ? 'Search covers every stock, whatever the filters.' : 'Watchlist shows every starred stock, whatever the filters.'}</p>}

      {rows.length === 0 ? (
        <p className="rounded-xl border border-line p-4 text-sm text-muted">No stocks match. {f.stage !== 'all' ? 'Try "All stages"' : 'Try another size or trend'}{f.liquidOnly ? ', or turn off "Liquid stocks only"' : ''}.</p>
      ) : (
        <>
          <div role="row" className="label sticky top-0 z-10 hidden items-center gap-1 border-b border-line bg-bg/95 py-2 pr-1 backdrop-blur sm:flex lg:top-0">
            <span className="w-10 shrink-0" />
            <span className={cx('grid flex-1 items-center gap-x-2', GRID)}>
              {H('stock', 'Stock', 'stock')}{H('today', 'Price · today', 'price')}{H('score', 'Score', 'score')}{H('stage', 'Stage', 'stage')}
              {H('mom', '5d', 'momentum')}{H('vol', 'Vol', 'volume')}{H('upside', f.trend === 'bear' ? 'Fall' : 'Upside', 'upside')}{H('risk', 'Risk', 'risk')}
              {H('rr', 'R:R', 'rr')}{H('win', 'Win', 'win')}<span />
            </span>
            <span className="min-w-10 shrink-0">{H('rank', 'Rank', 'rank', 'right')}</span>
          </div>
          <div ref={parentRef} style={{ height: v.getTotalSize(), position: 'relative' }}>
            {v.getVirtualItems().map((vi) => (
              <div key={vi.key} style={{ position: 'absolute', top: 0, left: 0, right: 0, height: vi.size, transform: `translateY(${vi.start - v.options.scrollMargin}px)` }}>
                <RowView x={rows[vi.index]!} onWhy={setWhy} />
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
  return (
    <div className="space-y-2 rounded-xl border border-line p-4">
      <h2 className="text-lg font-semibold">No scanner data yet</h2>
      <p className="text-sm text-muted">
        {reason === 'database_not_bound'
          ? 'The database is not connected to this deployment. Create the free D1 database and bind it (see docs/DEPLOYMENT.md).'
          : 'The daily pipeline has not published a snapshot. Run the "Daily snapshot" GitHub Action once (it needs the Upstox Analytics Token).'}
      </p>
      <button onClick={onRetry} className="min-h-11 rounded-xl border border-line px-4">Check again</button>
    </div>
  );
}
