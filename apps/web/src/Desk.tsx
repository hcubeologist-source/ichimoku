import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { allocate, DEFAULT_ALLOC, displayScore, effectiveVerdict, type TradePlan } from '@ichimoku/core';
import { ApiError } from './api';
import { useAlerts } from './alerts';
import { useBoard, type BoardRow } from './board';
import { AdminOnly, ErrorBlock, FreshnessBadge } from './components';
import { useMarket, useSnapshot } from './data';
import { ago, lakhCrore, rupees, rupees0 } from './format';
import { askPermission, notifySupported } from './Notifications';
import { enablePush, pushSupported } from './push';
import { PlanCard } from './PlanCard';
import { Overview } from './Overview';
import { useUI } from './store';
import { useIsAdmin } from './supabase';
import { Card, Chip, Empty, Skeleton, cx } from './ui';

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

/** Percent with a soft coloured background: the main number on every row. */
function Pill({ v, d = 2, className = '' }: { v: number | null | undefined; d?: number; className?: string }) {
  return (
    <span className={cx('num inline-flex min-w-[4.5rem] justify-end rounded-md px-1.5 py-0.5 text-sm font-semibold', v == null ? 'text-muted' : v > 0 ? 'bg-bull/12 text-bull' : v < 0 ? 'bg-bear/12 text-bear' : 'text-muted', className)}>
      {sp(v, d)}
    </span>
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
        <div className="px-5 pb-5 text-sm text-muted">Star any stock to track it here with its gain since you added it. Your list is saved to your sync code, so it survives logins and other devices.</div>
      ) : (
        <ul>
          <li className="label grid grid-cols-[1fr_auto_auto] gap-3 border-b border-line px-4 pb-1.5 sm:px-5"><span>Stock</span><span className="w-[4.5rem] text-right">Today</span><span className="w-[4.5rem] text-right">Since add</span></li>
          {sorted.map((b) => (
            <li key={b.row.key}>
              <Link to="/stock/$key" params={{ key: b.row.key }} className="grid grid-cols-[1fr_auto_auto] items-center gap-3 border-b border-line/60 px-4 py-2 last:border-0 hover:bg-surface2/60 sm:px-5">
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold">{b.row.sym}</span>
                  <span className="num block truncate text-xs text-muted">{rupees(b.ltp)}{b.row.band !== 'NEUTRAL' || b.score ? ` · ${displayScore(b.score)}/7${b.now ? ' live' : ''}` : ''}</span>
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
                <span aria-hidden className={cx('mt-1.5 size-2 shrink-0 rounded-full', a.tone === 'bull' ? 'bg-bull' : a.tone === 'bear' ? 'bg-bear' : 'bg-warn')} />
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
  const admin = useIsAdmin();
  const { watch, universe, live } = useBoard();
  const d = snap.data;

  const view = useMemo(() => {
    if (!d?.plans) return null;
    const vOf = (p: TradePlan) => effectiveVerdict(p, settings.userChecksEvents);
    const buys = d.plans.filter((p) => vOf(p) === 'BUY_SETUP').sort((a, b) => b.rank - a.rank);
    const watchN = d.plans.filter((p) => vOf(p) === 'WATCH').length;
    const alloc = allocate(buys, [], { ...DEFAULT_ALLOC, capital: settings.capital, riskPct: settings.riskPct, maxPositionPct: settings.maxPositionPct });
    const blockers = new Map<string, number>();
    for (const p of d.plans) if (vOf(p) === 'WATCH') for (const g of p.gates) if (g.status !== 'PASS' && g.id !== 'adv') blockers.set(g.label, (blockers.get(g.label) ?? 0) + 1);
        return { buys, watchN, alloc, blockers: [...blockers.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4) };
  }, [d, settings]);

  // Freshness of the board = its most recently updated price (one quiet stock must not mark everything stale).
  const newest = useMemo(() => {
    const ts = (live.data?.quotes ?? []).reduce((m, q) => Math.max(m, q.ts), 0);
    return ts ? { ts } : undefined;
  }, [live.data]);

  if (snap.isLoading)
    return <div className="space-y-4"><Skeleton className="h-16" /><Skeleton className="h-20" /><div className="grid gap-4 lg:grid-cols-3"><Skeleton className="h-96 lg:col-span-2" /><Skeleton className="h-96" /></div></div>;
  if (snap.isError) {
    const code = snap.error instanceof ApiError ? snap.error.code : 'network';
    if (code === 'no_snapshot')
      return (
        <div className="space-y-4">
          <Empty title="No scanner data yet" action={<button className="min-h-11 rounded-xl border border-line px-4 text-sm font-semibold" onClick={() => snap.refetch()}>Check again</button>}>
            {admin ? 'The daily snapshot has not been published. Run the "Daily snapshot" GitHub Action once.' : 'The daily scores are being prepared. Please check back shortly.'}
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

  // The session the scores belong to: the newest session of any live price once it is past the snapshot's bar, else the snapshot's.
  const liveSession = universe.reduce((m, b) => (b.now && b.quote?.session && b.quote.session > m ? b.quote.session : m), '');
  const scoreDate = new Date(`${liveSession || d!.rows[0]?.date || ''}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });

  return (
    <div className="space-y-5">
      {/* header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Dashboard</h1>
          <p className="text-sm text-muted sm:hidden">{market.open ? 'Live' : 'Scores as of'} {scoreDate}{!market.open && universe.some((b) => b.now) ? ' close (provisional)' : ' close'}</p>
          <p className="hidden text-sm text-muted sm:block">
            {sessionDate} · {market.known ? (market.open ? <span className="text-bull">market open</span> : 'market closed') : 'checking market…'} · {market.open ? <>Ichimoku scores <span className="text-bull">live</span> (provisional, confirmed at close) · last confirmed {signalDate}</> : universe.some((b) => b.now) ? <>Scores use today's finished session (provisional until the 17:00 daily update); last confirmed close {signalDate}</> : <>Ichimoku signals from the {signalDate} close</>}
          </p>
        </div>
        <div className="hidden flex-wrap items-center gap-2 sm:flex">
          <AdminOnly>
            {!d!.complete && <Chip tone="warn">Partial snapshot {d!.progress.done}/{d!.progress.total}</Chip>}
            <FreshnessBadge quote={newest} marketOpen={market.open} tokenValid={market.tokenValid} />
          </AdminOnly>
        </div>
      </div>

      <Overview />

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
        <Card className="hidden !p-4 sm:block">
          <div className="label">Up today</div>
          <div className="num mt-1 text-xl font-bold">{liveN ? `${upToday}/${liveN}` : '—'}</div>
          <div className="text-xs text-muted">of the top bullish setups, live</div>
        </Card>
        <Card className="hidden !p-4 sm:block">
          <div className="label">Strong bullish</div>
          <div className="num mt-1 text-xl font-bold text-bull">{strong}</div>
          <div className="text-xs text-muted">score 6-7 of {d!.rows.length.toLocaleString('en-IN')} scanned</div>
        </Card>
        <Card className="col-span-2 hidden !p-4 sm:block lg:col-span-1">
          <div className="label">Above the cloud</div>
          <div className="num mt-1 text-xl font-bold">{above}%</div>
          <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line"><div className="h-full rounded-full bg-bull" style={{ width: `${above}%` }} /></div>
        </Card>
      </div>

      {/* watchlist + alerts */}
      <div className="grid items-start gap-4 md:grid-cols-2">
        <Watchlist rows={watch} />
        <div className="hidden md:block"><RecentAlerts /></div>
      </div>

      {/* trade setups */}
      <details className="group rounded-xl border border-line bg-surface">
        <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2 px-4 py-3.5 sm:px-5">
        <div className="min-w-0">
          <h2 className="text-base font-semibold tracking-tight">Full trade plans</h2><p className="text-xs text-muted">The strictest screen: every entry gate and the backtest evidence must pass, with entry, stop and two targets. Usually empty. Tap to open.</p></div>
          {view && <span className="text-xs text-muted">{view.buys.length} plan{view.buys.length === 1 ? '' : 's'} · {view.watchN} on watch</span>}
        </summary>
        <div className="border-t border-line p-3 sm:p-4">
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
        </div>
      </details>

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
