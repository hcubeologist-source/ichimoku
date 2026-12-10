import { useMemo, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useWindowVirtualizer } from '@tanstack/react-virtual';
import { addSessions, displayScore, hasHalfPoint, priceView, relevance, setupMetrics, toBoardRow, type Quote, type SnapshotRow } from '@ichimoku/core';
import { ApiError } from './api';
import { Change, ErrorBlock, FreshnessBadge, Star } from './components';
import { useLiveQuotes, useMarket, useSnapshot } from './data';
import { BAND_LABEL, ago, rupees } from './format';
import { buildItems, type Item } from './scan';
import { useUI } from './store';

const SORTS = { best: 'Best setups', rr: 'Reward : risk', upside: 'Upside', win: 'Win chance', score: 'Ichimoku score', since: 'Gain since signal', turnover: 'Most traded' } as const;
const GRID = 'sm:grid-cols-[1.5fr_1fr_0.9fr_0.9fr_0.6fr_0.6fr_0.5fr]';
const LIQ_STYLE = { GOOD: 'text-bull', OKAY: 'text-warn', POOR: 'text-bear' } as const;
const LIQ_ICON = { GOOD: '●', OKAY: '◐', POOR: '○' } as const;
const sp = (n: number) => `${n >= 0 ? '+' : ''}${n.toFixed(1)}%`;

/**
 * One Scanner row. Price, day change, live score and the risk / reward / win figures come from the same core
 * functions the MCP tools use (toBoardRow -> priceView, rvolOf, liveScore; setupMetrics -> stopOf), at the live
 * price when there is one. The list itself is sorted on last-close metrics (every row has those).
 */
function RowView({ r, q, planStop, onWhy }: { r: SnapshotRow; q?: Quote; planStop?: number; onWhy: (r: SnapshotRow) => void }) {
  const b = toBoardRow(r, q, undefined);
  const pv = priceView(r, q);
  const price = b.ltp;
  const m = setupMetrics(r, { price, stopPct: planStop });
  const since = b.sinceSignal;
  const liveScore = b.now ? displayScore(b.now.score) : null;
  const closeScore = displayScore(r.score);
  return (
    <div className="flex h-full items-center gap-1 border-b border-line pr-2">
      <Star row={r} price={q?.ltp} className="!size-11" />
      <Link to="/stock/$key" params={{ key: r.key }} className={`grid min-w-0 flex-1 grid-cols-2 items-center gap-x-3 gap-y-0.5 ${GRID}`}>
        <span className="min-w-0" title={`${r.name} · liquidity ${r.liq.toLowerCase()}, ₹${r.turnoverCr} Cr/day`}>
          <span className="flex items-center gap-1 truncate font-semibold">{r.sym}<span className={`text-[10px] ${LIQ_STYLE[r.liq]}`} aria-label={`${r.liq.toLowerCase()} liquidity`}>{LIQ_ICON[r.liq]}</span></span>
          <span className="block truncate text-xs text-muted">
            {since != null ? <>signal {r.age}d ago · <span className={since >= 0 ? 'text-bull' : 'text-bear'}>{sp(since)}</span></> : r.name}
          </span>
        </span>
        <span className="text-right sm:text-left">
          <span className="block">{rupees(price)}</span>
          <Change quote={q && pv.todayPct != null ? { change: pv.changeAbs, changePct: pv.todayPct } : undefined} row={r} className="block text-xs" />
        </span>
        <span className="text-sm" title={`Ichimoku score in whole points (moderate volume adds a half point, not shown). Last close: ${closeScore}${hasHalfPoint(r.score) ? ' (+½)' : ''}.${b.now ? ` Live (provisional): ${liveScore}${hasHalfPoint(b.now.score) ? ' (+½)' : ''}.` : ''}`}>
          <span className="font-semibold">{liveScore ?? closeScore}</span>
          <span className="text-muted">/7</span>
          <span className="ml-1 text-xs">{r.conf === 1 ? '✔' : r.conf === -1 ? '✖' : '…'}</span>
          <span className="block text-[11px] text-muted">{liveScore != null ? <>live · close {closeScore}</> : r.conf === 1 ? 'confirmed' : r.conf === -1 ? 'bearish' : 'not confirmed'}</span>
        </span>
        <Expected r={r} className="text-sm" />
        <span className="text-sm">{m.risk != null ? <span className="text-bear">−{m.risk.toFixed(1)}%</span> : <span className="text-muted">—</span>}</span>
        <span className={`text-sm ${m.rr == null ? 'text-muted' : m.rr >= 2 ? 'font-semibold text-bull' : m.rr >= 1.2 ? '' : 'text-muted'}`}>{m.rr != null ? `${m.rr.toFixed(1)}×` : '—'}</span>
        <span className={`text-sm ${m.win == null ? 'text-muted' : m.win >= 0.4 ? 'font-semibold text-bull' : m.win >= 0.3 ? '' : 'text-muted'}`}>{m.win != null ? `${Math.round(m.win * 100)}%` : '—'}</span>
      </Link>
      <button onClick={() => onWhy(r)} aria-label={`Why ${r.sym} ranks ${r.rank}`} className="min-h-11 min-w-11 rounded-xl border border-line px-2 text-xs">
        #{r.rank}
      </button>
    </div>
  );
}

/**
 * Expected best gain for a fresh entry today and the date it typically came by, from this stock's past signals
 * (shrunk towards all stocks). The date counts trading sessions from the next session; holidays are not skipped.
 */
export function Expected({ r, className = '' }: { r: SnapshotRow; className?: string }) {
  const e = r.exp;
  if (!e || !r.date) return <span className={`${className} text-muted`} title="Shown for bullish-leaning stocks after the next daily run">—</span>;
  const by = addSessions(r.date, Math.max(1, Math.round(e.d)));
  const label = new Date(by + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
  return (
    <span className={className} title={`After ${e.n} past signals on this stock (blended with all stocks): best gain averaged ${e.g >= 0 ? '+' : ''}${e.g}% and typically came by session ${Math.round(e.d)}. Reached +5% before the stop ${(e.p * 100).toFixed(0)}% of the time. An average of best highs, not a promise.`}>
      <span className="num block font-semibold text-bull">{e.g >= 0 ? '+' : ''}{e.g.toFixed(1)}%</span>
      <span className="block text-[11px] text-muted">by {label}</span>
    </span>
  );
}

function WhySheet({ r, onClose }: { r: SnapshotRow; onClose: () => void }) {
  const { total, parts } = relevance(r);
  return (
    <div role="dialog" aria-modal="true" aria-label={`Ranking of ${r.sym}`} className="fixed inset-0 z-30 flex items-end bg-surface2/70 sm:items-center sm:justify-center" onClick={onClose}>
      <div className="w-full max-w-md rounded-t-xl border border-line bg-surface p-4 sm:rounded-xl" onClick={(e) => e.stopPropagation()}>
        <h3 className="font-semibold">{r.sym}: relevance {total}/100</h3>
        <p className="mb-2 text-xs text-muted">Why it ranks above others with the same Ichimoku score.</p>
        <ul className="space-y-1 text-sm">
          {parts.map((p) => (
            <li key={p.label} className="flex justify-between gap-3">
              <span>{p.label}: <span className="text-muted">{p.why}</span></span>
              <span className={p.points < 0 ? 'text-bear' : p.points > 0 ? 'text-bull' : 'text-muted'}>{p.points > 0 ? '+' : ''}{p.points}</span>
            </li>
          ))}
        </ul>
        <p className="mt-2 text-xs text-muted">Market regime, evidence and news are applied in the Trade Plan gates, not here. Sector strength is not used: Upstox's instrument data has no sector field.</p>
        <button onClick={onClose} className="mt-3 min-h-11 w-full rounded-xl border border-line">Close</button>
      </div>
    </div>
  );
}

export function Scanner() {
  const snap = useSnapshot();
  const market = useMarket();
  const { filters, setFilters, resetFilters, watchlist } = useUI();
  const [why, setWhy] = useState<SnapshotRow | null>(null);
  const planStops = useMemo(() => new Map((snap.data?.plans ?? []).map((p) => [p.key, p.stopPct])), [snap.data]);
  const items = useMemo<Item[]>(() => (snap.data ? buildItems(snap.data.rows, filters, watchlist, planStops) : []), [snap.data, filters, watchlist, planStops]);

  const parentRef = useRef<HTMLDivElement>(null);
  const wide = typeof window !== 'undefined' && window.matchMedia('(min-width: 640px)').matches;
  const v = useWindowVirtualizer({
    count: items.length,
    estimateSize: (i) => (items[i]?.type === 'header' ? 40 : wide ? 56 : 72),
    overscan: 8,
    scrollMargin: parentRef.current?.offsetTop ?? 0,
  });
  const visible = v.getVirtualItems();
  const visibleKeys = visible.map((vi) => items[vi.index]).filter((i): i is Extract<Item, { type: 'row' }> => i?.type === 'row').map((i) => i.row.key);
  const live = useLiveQuotes(visibleKeys, market.tokenValid && !!snap.data);
  const qmap = useMemo(() => new Map((live.data?.quotes ?? []).map((q) => [q.key, q])), [live.data]);

  if (snap.isLoading) return <SkeletonList />;
  if (snap.isError) {
    const code = snap.error instanceof ApiError ? snap.error.code : 'network';
    if (code === 'no_snapshot') return <EmptyNoSnapshot reason={(snap.error as ApiError).detail?.reason as string} onRetry={() => snap.refetch()} />;
    return <ErrorBlock code={code} onRetry={() => snap.refetch()} />;
  }
  const d = snap.data!;
  const age = Date.now() - d.asof;
  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <h1 className="text-2xl font-semibold tracking-tight">Scanner</h1>
        <span className="text-muted">{d.rows.length} stocks · snapshot {ago(d.asof)}</span>
        <FreshnessBadge quote={live.data?.quotes.length ? { ts: Math.max(...live.data.quotes.map((q) => q.ts)) } : undefined} marketOpen={market.open} tokenValid={market.tokenValid} />
        {age > 36 * 3600_000 && <span className="rounded-xl border border-warn px-2 py-0.5 text-xs text-warn">⚠ snapshot is {ago(d.asof)}: pipeline may have failed</span>}
      </div>
      {d.evidence?.accuracy && (
        <details className="mb-3 text-xs text-muted">
          <summary className="cursor-pointer">How to read: <b className="text-fg">Upside</b> = typical best gain after this stock's past signals · <b className="text-fg">Risk</b> = distance to the stop · <b className="text-fg">Reward</b> = upside ÷ risk · <b className="text-fg">Win</b> = how often it reached +5% before the stop. <span className="underline">How accurate?</span></summary>
          <p className="mt-1" title="Each stock's older 70% of signals built the expectation; its newer 30% graded it. Nothing graded was used to make the number.">
            Tested on {d.evidence.accuracy.n.toLocaleString('en-IN')} later signals it had not seen: the upside was reached {Math.round(d.evidence.accuracy.reachedGain * 100)}% of the time
            ({Math.round(d.evidence.accuracy.reachedByDate * 100)}% by the date), typical miss ±{d.evidence.accuracy.medianErrorPts} pts. The highest-upside third really did run further
            ({d.evidence.accuracy.topThirdGain}% vs {d.evidence.accuracy.bottomThirdGain}%), so the ranking carries information, but single numbers are rough. History, not a promise.
          </p>
        </details>
      )}
      {!d.complete && (
        <div role="status" className="mb-3 rounded-xl border border-warn/60 p-2 text-sm">
          ◐ Partial snapshot: {d.progress.done}/{d.progress.total} stocks processed (most liquid first). More appear automatically.
        </div>
      )}
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <input aria-label="Search symbol or name" placeholder="Search…" value={filters.search} onChange={(e) => setFilters({ search: e.target.value })} className="min-h-11 flex-1 rounded-xl border border-line bg-transparent px-3 sm:flex-none" />
        <select aria-label="Sort" value={filters.sort} onChange={(e) => setFilters({ sort: e.target.value as keyof typeof SORTS })} className="min-h-11 rounded-xl border border-line bg-surface2 px-2">
          {Object.entries(SORTS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
        </select>
        <select aria-label="Exchange" value={filters.exchange} onChange={(e) => setFilters({ exchange: e.target.value as 'ALL' | 'NSE' | 'BSE' })} className="min-h-11 rounded-xl border border-line bg-surface2 px-2">
          <option value="ALL">NSE + BSE</option><option value="NSE">NSE</option><option value="BSE">BSE</option>
        </select>
        <Toggle on={filters.best} onClick={() => setFilters({ best: !filters.best })} title="Confirmed on two closes, score 6+, liquidity not poor, not more than 6% above Kijun">Best setups</Toggle>
        <Toggle on={filters.fresh} onClick={() => setFilters({ fresh: !filters.fresh })} title="Setup started in the last 5 sessions">Fresh ≤5d</Toggle>
        <Toggle on={filters.nearKijun} onClick={() => setFilters({ nearKijun: !filters.nearKijun })} title="0-2% above Kijun: the stop can be tight">Pullback</Toggle>
        <Toggle on={filters.watchlistOnly} onClick={() => setFilters({ watchlistOnly: !filters.watchlistOnly })}>★ Watchlist</Toggle>
        <button onClick={resetFilters} className="min-h-11 px-2 text-sm text-muted underline">Reset</button>
      </div>
      {live.isError && <p className="mb-2 text-xs text-warn">⚠ Live prices unavailable ({live.error instanceof ApiError ? live.error.code : 'error'}): showing the last close, not live.</p>}
      {items.length === 0 ? (
        <p className="rounded-xl border border-line p-4 text-muted">No stocks match these filters.{filters.best && ' "Best setups" keeps only confirmed, liquid, not-extended stocks scoring 6+: turn it off to see every bullish stock.'}</p>
      ) : (
        <>
        <div className="label sticky top-0 z-10 hidden items-center gap-1 border-b border-line bg-bg/95 py-2 pr-2 backdrop-blur sm:flex">
          <span className="w-11 shrink-0" />
          <span className="grid flex-1 grid-cols-[1.5fr_1fr_0.9fr_0.9fr_0.6fr_0.6fr_0.5fr] gap-x-3">
            <span>Stock</span><span>Price · today</span><span title="Ichimoku score out of 7 at the last close: trend quality">Score</span>
            <span title="How far this stock typically ran after its own past signals (blended with all stocks), and the date it typically came by">Upside · by</span>
            <span title="Distance to the stop at the last close: just under Kijun or 1.75 ATR, whichever is tighter, never less than one normal day's range (ATR)">Risk</span>
            <span title="Upside divided by risk. 2× = typical gain is twice the loss at the stop.">Reward</span>
            <span title="Share of this stock's past signals that reached +5% before the stop">Win</span>
          </span>
          <span className="min-w-11 text-center">Rank</span>
        </div>
        <div ref={parentRef} style={{ height: v.getTotalSize(), position: 'relative' }}>
          {visible.map((vi) => {
            const it = items[vi.index]!;
            return (
              <div key={vi.key} style={{ position: 'absolute', top: 0, left: 0, right: 0, height: vi.size, transform: `translateY(${vi.start - v.options.scrollMargin}px)` }}>
                {it.type === 'header' ? (
                  <h3 className="flex h-full items-end border-b border-line pb-1 text-sm font-semibold uppercase tracking-wide text-fg">
                    {BAND_LABEL[it.band]} <span className="ml-2 text-muted">{it.count}</span>
                  </h3>
                ) : (
                  <RowView r={it.row} q={qmap.get(it.row.key)} planStop={planStops.get(it.row.key)} onWhy={setWhy} />
                )}
              </div>
            );
          })}
        </div>
        </>
      )}
      {why && <WhySheet r={why} onClose={() => setWhy(null)} />}
    </div>
  );
}

const Toggle = ({ on, onClick, children, title }: { on: boolean; onClick: () => void; children: React.ReactNode; title?: string }) => (
  <button aria-pressed={on} onClick={onClick} title={title} className={`min-h-11 rounded-xl border px-3 text-sm ${on ? 'border-fg bg-fg text-bg' : 'border-line'}`}>
    {on ? '✓ ' : ''}{children}
  </button>
);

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
          : 'The daily pipeline has not published a snapshot. Run the "Daily snapshot" GitHub Action once (it needs the Upstox Analytics Token). The most liquid stocks appear first, within minutes.'}
      </p>
      <button onClick={onRetry} className="min-h-11 rounded-xl border border-line px-4">Check again</button>
    </div>
  );
}
