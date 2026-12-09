import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { allocate, DEFAULT_ALLOC, effectiveVerdict, rankByEdge, type Quote, type TradePlan } from '@ichimoku/core';
import { ApiError } from './api';
import { useAlerts } from './alerts';
import { useBoard, type BoardRow } from './board';
import { ErrorBlock, FreshnessBadge, Star } from './components';
import { useLiveQuotes, useMarket, useSnapshot } from './data';
import { BAND_LABEL, ago, lakhCrore, pct, rupees, rupees0 } from './format';
import { askPermission, notifySupported } from './Notifications';
import { enablePush, pushSupported } from './push';
import { PlanCard, VerdictChip } from './PlanCard';
import { useUI } from './store';
import { Card, Chip, Empty, Skeleton, cx } from './ui';

const INDICES = [
  { key: 'NSE_INDEX|Nifty 50', label: 'NIFTY 50' },
  { key: 'NSE_INDEX|Nifty Bank', label: 'BANK NIFTY' },
  { key: 'NSE_INDEX|Nifty 500', label: 'NIFTY 500' },
  { key: 'NSE_INDEX|India VIX', label: 'INDIA VIX' },
];
const REGIME = {
  RISK_ON: { label: 'Risk-on', tone: 'bull', text: 'Conditions favour new long swing trades.' },
  NEUTRAL: { label: 'Neutral', tone: 'warn', text: 'Mixed picture: be selective, keep size modest.' },
  RISK_OFF: { label: 'Risk-off', tone: 'bear', text: 'New longs blocked by default until conditions improve.' },
} as const;

const toneText = (n: number | null | undefined) => (n == null || Math.abs(n) < 0.05 ? 'text-muted' : n > 0 ? 'text-bull' : 'text-bear');
const sp = (n: number | null | undefined, d = 2) => {
  if (n == null || !Number.isFinite(n)) return '—';
  const r = Number(n.toFixed(d)) || 0; // no "-0.0%"
  return `${r > 0 ? '+' : ''}${r.toFixed(d)}%`;
};
const px = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 2 });

/** Percent with a soft coloured background: the main number on every row. */
function Pill({ v, d = 2, className = '' }: { v: number | null | undefined; d?: number; className?: string }) {
  return (
    <span className={cx('num inline-flex min-w-[4.5rem] justify-end rounded-md px-1.5 py-0.5 text-sm font-semibold', v == null ? 'text-muted' : v > 0 ? 'bg-bull/12 text-bull' : v < 0 ? 'bg-bear/12 text-bear' : 'text-muted', className)}>
      {sp(v, d)}
    </span>
  );
}

function ScoreBar({ score }: { score: number }) {
  return (
    <span className="inline-flex items-center gap-[2px]" title={`Ichimoku score ${score} of 7`} aria-label={`Score ${score} of 7`}>
      {Array.from({ length: 7 }, (_, i) => <span key={i} className={cx('h-3 w-1 rounded-sm', i < score ? (score >= 6 ? 'bg-bull' : score >= 4 ? 'bg-bull/60' : 'bg-warn/70') : 'bg-line')} />)}
    </span>
  );
}

/* ───────────────────────── market strip ───────────────────────── */

function MarketStrip() {
  const market = useMarket();
  const q = useLiveQuotes(INDICES.map((i) => i.key), market.tokenValid);
  const m = new Map<string, Quote>((q.data?.quotes ?? []).map((x) => [x.key, x]));
  return (
    <div className="grid grid-cols-2 overflow-hidden rounded-2xl border border-line bg-surface sm:grid-cols-4">
      {INDICES.map((i, n) => {
        const x = m.get(i.key);
        const vix = i.label === 'INDIA VIX';
        return (
          <div key={i.key} className={cx('px-4 py-3', n % 2 === 1 && 'border-l border-line', n >= 2 && 'border-t border-line sm:border-t-0', n === 2 && 'sm:border-l')}>
            <div className="label">{i.label}</div>
            {x ? (
              <div className="mt-1 flex flex-wrap items-baseline gap-x-2">
                <span className="num text-lg font-semibold">{px(x.ltp)}</span>
                <span className={cx('num text-xs font-medium', vix ? toneText(-(x.changePct ?? 0)) : toneText(x.changePct))}>{sp(x.changePct)}</span>
              </div>
            ) : q.isError && !q.data ? (
              <div className="mt-1.5 text-xs text-muted">{q.error instanceof ApiError && q.error.code === 'token_invalid' ? 'Reconnect Upstox' : 'Waiting for data…'}</div>
            ) : (
              <Skeleton className="mt-1.5 h-6 w-28" />
            )}
          </div>
        );
      })}
    </div>
  );
}

/* ───────────────────────── live board ───────────────────────── */

const TABS = {
  momentum: { label: 'Momentum now', hint: "Today's move on bullish setups, weighted by volume vs a normal day" },
  since: { label: 'Top since signal', hint: 'Biggest gain since the current Ichimoku setup started' },
  fresh: { label: 'Fresh signals', hint: 'Setups that started in the last 5 sessions' },
  strong: { label: 'Strong bullish', hint: 'Score 6-7 of 7, ranked by relevance' },
} as const;
type Tab = keyof typeof TABS;

function pick(tab: Tab, rows: BoardRow[]): BoardRow[] {
  switch (tab) {
    case 'momentum':
      return rows.filter((b) => (b.dayPct ?? 0) > 0).sort((a, b) => b.momentum - a.momentum);
    case 'since':
      return rows.filter((b) => b.sinceSignal != null).sort((a, b) => b.sinceSignal! - a.sinceSignal!);
    case 'fresh':
      return rows.filter((b) => b.row.age > 0 && b.row.age <= 5).sort((a, b) => (b.dayPct ?? 0) - (a.dayPct ?? 0));
    case 'strong':
      return rows.filter((b) => b.row.band === 'STRONG_BULLISH').sort((a, b) => b.row.rank - a.row.rank);
  }
}

function BoardTable({ rows, limit }: { rows: BoardRow[]; limit: number }) {
  return (
    <div className="-mx-4 overflow-x-auto sm:-mx-5">
      <table className="num w-full min-w-[640px] text-sm">
        <thead>
          <tr className="label border-b border-line text-left [&>th]:px-2 [&>th]:pb-2 [&>th:first-child]:pl-4 sm:[&>th:first-child]:pl-5">
            <th className="w-10"></th>
            <th>Stock</th>
            <th className="text-right">Price</th>
            <th className="text-right">Today</th>
            <th className="text-right" title="Gain since the current setup started">Since signal</th>
            <th className="text-right" title="Volume so far vs a normal day, adjusted for time of day">Volume</th>
            <th className="pr-4 sm:pr-5">Setup</th>
          </tr>
        </thead>
        <tbody>
          {rows.slice(0, limit).map((b) => (
            <tr key={b.row.key} className="group border-b border-line/60 last:border-0 hover:bg-surface2/60">
              <td className="py-1.5 pl-2 sm:pl-3"><Star row={b.row} price={b.ltp} /></td>
              <td className="px-2">
                <Link to="/stock/$key" params={{ key: b.row.key }} className="block min-w-0">
                  <span className="font-semibold group-hover:underline">{b.row.sym}</span>
                  <span className="block max-w-[14rem] truncate text-xs text-muted">{b.row.name}</span>
                </Link>
              </td>
              <td className="px-2 text-right">{rupees(b.ltp)}</td>
              <td className="px-2 text-right"><Pill v={b.dayPct} /></td>
              <td className="px-2 text-right">
                {b.sinceSignal == null ? <span className="text-muted">—</span> : (
                  <span title={`Setup started ${b.row.age} session(s) ago near ₹${b.signalPrice!.toFixed(2)}`}>
                    <span className={cx('font-semibold', toneText(b.sinceSignal))}>{sp(b.sinceSignal, 1)}</span>
                    <span className="ml-1 text-xs text-muted">{b.row.age}d</span>
                  </span>
                )}
              </td>
              <td className="px-2 text-right">
                {b.projRvol != null ? <span className={cx(b.projRvol >= 2 ? 'font-semibold text-accent' : b.projRvol >= 1.2 ? 'text-fg' : 'text-muted')}>{b.projRvol.toFixed(1)}×</span> : <span className="text-muted">{b.row.rvol.toFixed(1)}× <span className="text-[10px]">prev</span></span>}
              </td>
              <td className="pr-4 sm:pr-5">
                <span className="flex items-center gap-2"><ScoreBar score={b.row.score} /><span className="hidden text-xs text-muted md:inline">{BAND_LABEL[b.row.band]}</span></span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LiveBoard({ universe, liveOk, asof }: { universe: BoardRow[]; liveOk: boolean; asof: number | null }) {
  const [tab, setTab] = useState<Tab>('momentum');
  const [more, setMore] = useState(false);
  const rows = useMemo(() => pick(tab, universe), [tab, universe]);
  return (
    <Card className="lg:col-span-2">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold tracking-tight">Market movers</h2>
          <p className="text-xs text-muted">{TABS[tab].hint}.{asof ? ` Prices ${ago(asof)}.` : ''}{!liveOk && ' Live prices unavailable: showing last close.'}</p>
        </div>
        <div role="tablist" className="flex flex-wrap gap-1 rounded-xl bg-surface2 p-1">
          {(Object.keys(TABS) as Tab[]).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} onClick={() => { setTab(t); setMore(false); }}
              className={cx('rounded-lg px-2.5 py-1.5 text-xs font-semibold transition-colors', tab === t ? 'bg-surface text-fg shadow' : 'text-muted hover:text-fg')}>
              {TABS[t].label}
            </button>
          ))}
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="py-8 text-center text-sm text-muted">{tab === 'momentum' ? 'No bullish setup is up today yet.' : 'Nothing in this list today.'}</p>
      ) : (
        <>
          <BoardTable rows={rows} limit={more ? 40 : 12} />
          {rows.length > 12 && (
            <button onClick={() => setMore((m) => !m)} className="mt-3 w-full rounded-xl border border-line py-2 text-xs font-semibold text-muted hover:text-fg">
              {more ? 'Show fewer' : `Show ${Math.min(40, rows.length) - 12} more`}
            </button>
          )}
        </>
      )}
    </Card>
  );
}

/* ───────────────────────── watchlist + alerts ───────────────────────── */

function Watchlist({ rows }: { rows: BoardRow[] }) {
  const [sort, setSort] = useState<'added' | 'day' | 'since'>('day');
  const sorted = useMemo(() => {
    const r = [...rows];
    if (sort === 'day') r.sort((a, b) => (b.dayPct ?? -99) - (a.dayPct ?? -99));
    else if (sort === 'since') r.sort((a, b) => (b.sinceAdded ?? -99) - (a.sinceAdded ?? -99));
    else r.sort((a, b) => (b.watch?.at ?? 0) - (a.watch?.at ?? 0));
    return r;
  }, [rows, sort]);
  return (
    <Card className="!p-0">
      <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-4 sm:px-5">
        <h2 className="text-base font-semibold tracking-tight">Watchlist <span className="text-sm font-normal text-muted">{rows.length}</span></h2>
        {rows.length > 1 && (
          <select aria-label="Sort watchlist" value={sort} onChange={(e) => setSort(e.target.value as typeof sort)} className="rounded-lg border border-line bg-surface2 px-2 py-1 text-xs">
            <option value="day">Today</option><option value="since">Since added</option><option value="added">Recently added</option>
          </select>
        )}
      </div>
      {rows.length === 0 ? (
        <div className="px-5 pb-5 text-sm text-muted">Tap ☆ on any stock to track it here with its gain since you added it. Your list is saved to your sync code, so it survives logins and other devices.</div>
      ) : (
        <ul>
          <li className="label grid grid-cols-[1fr_auto_auto] gap-3 border-b border-line px-4 pb-1.5 sm:px-5"><span>Stock</span><span className="w-[4.5rem] text-right">Today</span><span className="w-[4.5rem] text-right">Since add</span></li>
          {sorted.map((b) => (
            <li key={b.row.key}>
              <Link to="/stock/$key" params={{ key: b.row.key }} className="grid grid-cols-[1fr_auto_auto] items-center gap-3 border-b border-line/60 px-4 py-2 last:border-0 hover:bg-surface2/60 sm:px-5">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold">{b.row.sym}</span>
                  <span className="num block truncate text-xs text-muted">{rupees(b.ltp)}{b.row.band !== 'NEUTRAL' || b.row.score ? ` · ${b.row.score}/7` : ''}</span>
                </span>
                <Pill v={b.dayPct} />
                <span className="w-[4.5rem] text-right" title={b.watch?.price ? `${b.watch.backfilled ? 'Tracking from' : 'Added at'} ₹${b.watch.price.toFixed(2)} on ${new Date(b.watch.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}` : 'Waiting for a live price'}>
                  <span className={cx('num text-sm font-semibold', toneText(b.sinceAdded))}>{sp(b.sinceAdded, 1)}</span>
                  {b.watch && <span className="block text-[10px] text-muted">{new Date(b.watch.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function RecentAlerts() {
  const items = useAlerts((s) => s.items).slice(0, 5);
  const prefs = useUI((s) => s.alertPrefs);
  const setPrefs = useUI((s) => s.setAlertPrefs);
  const perm = notifySupported() ? Notification.permission : 'unsupported';
  return (
    <Card className="!p-0">
      <div className="flex items-center justify-between gap-2 px-4 pb-2 pt-4 sm:px-5">
        <h2 className="text-base font-semibold tracking-tight">Alerts</h2>
        <Link to="/settings" className="text-xs text-muted hover:text-fg">Settings</Link>
      </div>
      {!prefs.browser && perm !== 'unsupported' && (
        <div className="mx-4 mb-3 rounded-xl border border-accent/40 bg-accent/10 p-3 text-xs sm:mx-5">
          <p className="text-fg">Get a notification when a starred stock moves {prefs.dayMove}%+, or a bullish setup breaks out on volume, even with the browser closed.</p>
          <button disabled={perm === 'denied'} onClick={async () => {
              const ok = (await askPermission()) === 'granted';
              setPrefs({ browser: ok });
              if (ok && pushSupported()) await enablePush();
            }} className="mt-2 rounded-lg bg-accent px-3 py-1.5 font-semibold text-black disabled:opacity-50">
            {perm === 'denied' ? 'Blocked in browser settings' : 'Turn on notifications'}
          </button>
        </div>
      )}
      {items.length === 0 ? (
        <p className="px-5 pb-5 text-sm text-muted">Quiet so far. Alerts appear here and in the bell.</p>
      ) : (
        <ul>
          {items.map((a) => (
            <li key={a.id}>
              <Link to="/stock/$key" params={{ key: a.key }} className="flex gap-2 border-t border-line/60 px-4 py-2 hover:bg-surface2/60 sm:px-5">
                <span aria-hidden className={cx('mt-0.5 text-xs', a.tone === 'bull' ? 'text-bull' : a.tone === 'bear' ? 'text-bear' : 'text-warn')}>{a.kind === 'momentum' ? '⚡' : a.tone === 'bull' ? '▲' : a.tone === 'bear' ? '▼' : '!'}</span>
                <span className="min-w-0 flex-1"><span className="block truncate text-sm font-medium">{a.title}</span><span className="block text-[11px] text-muted">{ago(a.ts)}</span></span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/* ───────────────────────── page ───────────────────────── */

export function Desk() {
  const snap = useSnapshot();
  const market = useMarket();
  const settings = useUI((s) => s.settings);
  const { watch, universe, live, asof } = useBoard();
  const d = snap.data;

  const view = useMemo(() => {
    if (!d?.plans) return null;
    const vOf = (p: TradePlan) => effectiveVerdict(p, settings.userChecksEvents);
    const buys = d.plans.filter((p) => vOf(p) === 'BUY_SETUP').sort((a, b) => b.rank - a.rank);
    const watchN = d.plans.filter((p) => vOf(p) === 'WATCH').length;
    const verdicts: Record<string, string> = Object.fromEntries(d.plans.map((p) => [p.key, vOf(p)]));
    const alloc = allocate(buys, [], { ...DEFAULT_ALLOC, capital: settings.capital, riskPct: settings.riskPct, maxPositionPct: settings.maxPositionPct });
    const blockers = new Map<string, number>();
    for (const p of d.plans) if (vOf(p) === 'WATCH') for (const g of p.gates) if (g.status !== 'PASS' && g.id !== 'adv') blockers.set(g.label, (blockers.get(g.label) ?? 0) + 1);
    const odds = rankByEdge(d.plans.filter((p) => vOf(p) !== 'NO_TRADE'), d.evidence?.pooled, vOf).slice(0, 8);
    return { verdicts, buys, watchN, alloc, odds, blockers: [...blockers.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4) };
  }, [d, settings]);

  const liveBy = useMemo(() => new Map(universe.map((b) => [b.row.key, b])), [universe]);

  if (snap.isLoading)
    return <div className="space-y-4"><Skeleton className="h-16" /><Skeleton className="h-20" /><div className="grid gap-4 lg:grid-cols-3"><Skeleton className="h-96 lg:col-span-2" /><Skeleton className="h-96" /></div></div>;
  if (snap.isError) {
    const code = snap.error instanceof ApiError ? snap.error.code : 'network';
    if (code === 'no_snapshot')
      return (
        <div className="space-y-4">
          <MarketStrip />
          <Empty title="No scanner data yet" action={<button className="min-h-11 rounded-xl border border-line px-4 text-sm font-semibold" onClick={() => snap.refetch()}>Check again</button>}>
            The daily snapshot has not been published. Run the "Daily snapshot" GitHub Action once.
          </Empty>
        </div>
      );
    return <ErrorBlock code={code} onRetry={() => snap.refetch()} />;
  }
  const regime = d!.regime ? REGIME[d!.regime.regime] : null;
  const strong = d!.rows.filter((r) => r.band === 'STRONG_BULLISH').length;
  const above = Math.round((100 * d!.rows.filter((r) => r.cloud === 'ABOVE').length) / Math.max(1, d!.rows.length));
  const upToday = universe.filter((b) => b.live && (b.dayPct ?? 0) > 0).length;
  const liveN = universe.filter((b) => b.live).length;
  const sessionDate = new Date().toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' });
  const signalDate = d!.rows[0]?.date ? new Date(d!.rows[0].date + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—';

  return (
    <div className="space-y-5">
      {/* header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Desk</h1>
          <p className="text-sm text-muted">
            {sessionDate} · {market.known ? (market.open ? <span className="text-bull">market open</span> : 'market closed') : 'checking market…'} · Ichimoku signals from the {signalDate} close
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!d!.complete && <Chip tone="warn">◐ Partial snapshot {d!.progress.done}/{d!.progress.total}</Chip>}
          <FreshnessBadge quote={live.data?.quotes[0]} marketOpen={market.open} tokenValid={market.tokenValid} />
        </div>
      </div>

      <MarketStrip />

      {/* regime + breadth */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Card className={cx('col-span-2 !p-4 lg:col-span-1', regime && (regime.tone === 'bull' ? 'border-bull/40' : regime.tone === 'bear' ? 'border-bear/40' : 'border-warn/40'))}>
          <div className="label">Market regime</div>
          {regime && d!.regime ? (
            <details className="group">
              <summary className="cursor-pointer list-none">
                <span className={cx('mt-1 block text-xl font-bold', regime.tone === 'bull' ? 'text-bull' : regime.tone === 'bear' ? 'text-bear' : 'text-warn')}>{regime.label} <span className="text-sm font-medium text-muted">{d!.regime.score > 0 ? '+' : ''}{d!.regime.score}/{d!.regime.maxScore}</span></span>
                <span className="block text-xs text-muted">{regime.text} <span className="underline group-open:hidden">Why</span></span>
              </summary>
              <ul className="mt-2 space-y-1 text-xs">
                {d!.regime.reasons.map((r) => (
                  <li key={r.label} className="flex gap-2"><span className={cx('w-6 shrink-0 text-right font-semibold', toneText(r.points))}>{r.points > 0 ? '+' : ''}{r.points}</span><span><b className="font-medium">{r.label}</b> <span className="text-muted">{r.detail}</span></span></li>
                ))}
              </ul>
            </details>
          ) : <p className="mt-1 text-sm text-muted">Appears after the first full snapshot.</p>}
        </Card>
        <Card className="!p-4">
          <div className="label">Up today</div>
          <div className="num mt-1 text-xl font-bold">{liveN ? `${upToday}/${liveN}` : '—'}</div>
          <div className="text-xs text-muted">of the top bullish setups, live</div>
        </Card>
        <Card className="!p-4">
          <div className="label">Strong bullish</div>
          <div className="num mt-1 text-xl font-bold text-bull">{strong}</div>
          <div className="text-xs text-muted">score 6-7 of {d!.rows.length.toLocaleString('en-IN')} scanned</div>
        </Card>
        <Card className="col-span-2 !p-4 lg:col-span-1">
          <div className="label">Above the cloud</div>
          <div className="num mt-1 text-xl font-bold">{above}%</div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line"><div className="h-full rounded-full bg-bull" style={{ width: `${above}%` }} /></div>
        </Card>
      </div>

      {/* movers + watchlist */}
      <div className="grid items-start gap-4 lg:grid-cols-3">
        <LiveBoard universe={universe} liveOk={!live.isError || !!live.data} asof={asof} />
        <div className="order-first space-y-4 lg:order-none">
          <Watchlist rows={watch} />
          <RecentAlerts />
        </div>
      </div>

      {/* trade setups */}
      <section>
        <div className="mb-3 flex items-end justify-between gap-3">
          <h2 className="text-base font-semibold tracking-tight">Trade setups</h2>
          {view && <span className="text-xs text-muted">{view.buys.length} buy setup{view.buys.length === 1 ? '' : 's'} · {view.watchN} on watch</span>}
        </div>
        {!view ? (
          <Empty title="Trade plans are being computed">They arrive with the first complete snapshot run.</Empty>
        ) : view.buys.length === 0 ? (
          <Card className="!p-4">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="font-semibold">No stock passes every gate today.</span>
              <span className="text-sm text-muted">Gates are not loosened to manufacture trades. Most common blockers:</span>
            </div>
            <div className="mt-2 flex flex-wrap gap-1.5">{view.blockers.map(([l, n]) => <Chip key={l}>{l} <span className="text-fg">{n}</span></Chip>)}</div>
          </Card>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">{view.buys.slice(0, 10).map((p) => <PlanCard key={p.key} plan={p} evidence={d!.evidence?.pooled} compact />)}</div>
        )}
      </section>

      {view && view.odds.length > 0 && (
        <Card>
          <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold tracking-tight">Closest to a buy</h2>
              <p className="text-xs text-muted">Best historical odds for the desk's rule, net of charges. Past frequencies, not a promise.</p>
            </div>
          </div>
          <div className="-mx-4 overflow-x-auto sm:-mx-5">
            <table className="num w-full min-w-[620px] text-sm">
              <thead><tr className="label border-b border-line text-left [&>th]:px-2 [&>th]:pb-2"><th className="!pl-4 sm:!pl-5">Stock</th><th>Verdict</th><th className="text-right">Today</th><th className="text-right" title="Share of similar past signals that reached +5% before the stop">Hit +5% first</th><th className="text-right">Avg net</th><th className="text-right">Net R:R</th><th className="!pr-4 sm:!pr-5">Evidence</th></tr></thead>
              <tbody>
                {view.odds.map((p) => {
                  const b = liveBy.get(p.key);
                  return (
                    <tr key={p.key} className="border-b border-line/60 last:border-0 hover:bg-surface2/60 [&>td]:px-2 [&>td]:py-2">
                      <td className="!pl-4 font-semibold sm:!pl-5"><Link to="/stock/$key" params={{ key: p.key }} className="hover:underline">{p.sym}</Link></td>
                      <td><VerdictChip v={view.verdicts[p.key] as TradePlan['verdict']} /></td>
                      <td className="text-right"><Pill v={b?.dayPct} /></td>
                      <td className="text-right">{p.edge.pT1 === null ? '—' : `${(p.edge.pT1 * 100).toFixed(0)}%`}</td>
                      <td className={cx('text-right', toneText(p.edge.evPct))}>{pct(p.edge.evPct)}</td>
                      <td className="text-right">{p.rrNet.toFixed(2)}</td>
                      <td className="!pr-4 text-xs text-muted sm:!pr-5">{p.edge.nStock} own trades · {p.edge.confidence.toLowerCase()}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>
      )}

      {view && view.alloc.lines.length > 0 && (
        <Card>
          <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
            <h2 className="text-base font-semibold tracking-tight">Allocation</h2>
            <span className="text-xs text-muted">capital {lakhCrore(settings.capital)} · open risk {view.alloc.openRiskPct.toFixed(2)}% of 3% cap</span>
          </div>
          <div className="overflow-x-auto">
            <table className="num w-full min-w-[560px] text-sm">
              <thead><tr className="label text-left"><th className="py-1">Stock</th><th>Qty</th><th>Amount</th><th>% cap</th><th>Stop loss</th><th>T1 profit</th><th>T2 profit</th></tr></thead>
              <tbody>
                {view.alloc.lines.map((l) => (
                  <tr key={l.plan.key} className="border-t border-line">
                    <td className="py-2 font-semibold"><Link to="/stock/$key" params={{ key: l.plan.key }} className="hover:underline">{l.plan.sym}</Link></td>
                    <td>{l.size.qty}</td><td>{rupees0(l.size.amount)}</td><td>{l.size.pctOfCapital}%</td>
                    <td className="text-bear">-{rupees0(l.size.stopLossRs)}</td><td className="text-bull">+{rupees0(l.size.t1ProfitRs)}</td><td className="text-bull">+{rupees0(l.size.t2ProfitRs)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}
