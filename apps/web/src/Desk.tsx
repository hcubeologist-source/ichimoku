import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { allocate, DEFAULT_ALLOC, edgeOf, effectiveVerdict, rankByEdge, type Edge, type Quote, type TradePlan } from '@ichimoku/core';
import { ApiError } from './api';
import { useAlerts } from './alerts';
import { useBoard, type BoardRow } from './board';
import { ErrorBlock, FreshnessBadge, Star } from './components';
import { useLiveQuotes, useMarket, useSnapshot } from './data';
import { ago, lakhCrore, pct, rupees, rupees0 } from './format';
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

/** Ichimoku score out of 7, number first, with a 7-segment bar that shows half points (6.5). */
function Score({ score, close, live }: { score: number; close?: number; live?: boolean }) {
  const moved = live && close != null && close !== score;
  const tip = live
    ? `Live Ichimoku score ${score} of 7 from the current price (provisional until the 15:30 close). Last close: ${close}.`
    : `Ichimoku score ${score} of 7 at the last close (cloud, Tenkan/Kijun, span colour, volume, Kijun distance)`;
  return (
    <span className="relative inline-flex items-center gap-1.5" title={tip}>
      {live && <span className="absolute -left-1.5 top-0.5 size-1.5 animate-pulse rounded-full bg-bull" aria-label="live" />}
      {moved && <span className={cx('num absolute -bottom-3 left-0 text-[10px]', score > close! ? 'text-bull' : 'text-bear')}>{score > close! ? '▲' : '▼'} from {close}</span>}
      <span className={cx('num w-7 text-right text-sm font-bold', score >= 6.5 ? 'text-bull' : score >= 6 ? 'text-fg' : 'text-muted')}>{score}</span>
      <span className="inline-flex gap-[2px]" aria-hidden>
        {Array.from({ length: 7 }, (_, i) => {
          const fill = Math.min(1, Math.max(0, score - i));
          return (
            <span key={i} className="relative h-3 w-1 overflow-hidden rounded-sm bg-line">
              {fill > 0 && <span className={cx('absolute inset-x-0 bottom-0', score >= 6.5 ? 'bg-bull' : 'bg-bull/60')} style={{ height: `${fill * 100}%` }} />}
            </span>
          );
        })}
      </span>
    </span>
  );
}

/* ───────────────────────── market strip ───────────────────────── */

/** Flashes green/red briefly whenever the value changes, so live ticks are visible even on a flat day. */
function useFlash(v: number | undefined) {
  const prev = useRef(v);
  const [cls, setCls] = useState('');
  useEffect(() => {
    if (v == null || prev.current == null || v === prev.current) {
      prev.current = v;
      return;
    }
    setCls(v > prev.current ? 'tick-up' : 'tick-down');
    prev.current = v;
    const t = setTimeout(() => setCls(''), 700);
    return () => clearTimeout(t);
  }, [v]);
  return cls;
}

function IndexTile({ label, x, vix, error }: { label: string; x?: Quote; vix: boolean; error: string | null }) {
  const flash = useFlash(x?.ltp);
  const dir = x?.change == null ? 0 : vix ? -x.change : x.change;
  const tc = dir > 0 ? 'text-bull' : dir < 0 ? 'text-bear' : 'text-muted';
  // Where the price sits in today's range: makes intraday movement visible even when the % barely changes.
  const range = x?.high != null && x.low != null && x.high > x.low ? (x.ltp - x.low) / (x.high - x.low) : null;
  return (
    <>
      <div className="label">{label}</div>
      {x ? (
        <>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-2">
            <span className={cx('num rounded px-0.5 text-lg font-semibold transition-colors', flash)}>{px(x.ltp)}</span>
            <span className={cx('num text-xs font-semibold', tc)}>
              {x.change == null ? '—' : `${x.change > 0 ? '▲ +' : x.change < 0 ? '▼ −' : ''}${Math.abs(x.change).toFixed(2)} (${sp(x.changePct)})`}
            </span>
          </div>
          {range != null && (
            <div className="mt-1.5 flex items-center gap-1.5 text-[10px] text-muted" title={`Today's range ${px(x.low!)} – ${px(x.high!)}`}>
              <span className="num">L</span>
              <span className="relative h-1 flex-1 rounded-full bg-line">
                <span className={cx('absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full', vix ? 'bg-warn' : 'bg-fg')} style={{ left: `${Math.round(range * 100)}%` }} />
              </span>
              <span className="num">H</span>
            </div>
          )}
        </>
      ) : error ? (
        <div className="mt-1.5 text-xs text-muted">{error}</div>
      ) : (
        <Skeleton className="mt-1.5 h-6 w-28" />
      )}
    </>
  );
}

function MarketStrip() {
  const market = useMarket();
  const q = useLiveQuotes(INDICES.map((i) => i.key), market.tokenValid);
  const m = new Map<string, Quote>((q.data?.quotes ?? []).map((x) => [x.key, x]));
  const error = q.isError && !q.data ? (q.error instanceof ApiError && q.error.code === 'token_invalid' ? 'Reconnect Upstox' : 'Waiting for data…') : null;
  return (
    <div className="grid grid-cols-2 overflow-hidden rounded-2xl border border-line bg-surface sm:grid-cols-4">
      {INDICES.map((i, n) => (
        <div key={i.key} className={cx('min-w-0 px-4 py-3', n % 2 === 1 && 'border-l border-line', n >= 2 && 'border-t border-line sm:border-t-0', n === 2 && 'sm:border-l')}>
          <IndexTile label={i.label} x={m.get(i.key)} vix={i.label === 'INDIA VIX'} error={error} />
        </div>
      ))}
    </div>
  );
}

/* ───────────────────────── live board ───────────────────────── */

type Odds = { edge: Edge; verdict: string; t1Pct: number | null; t2Pct: number | null; t3Pct: number | null; stopPct: number | null; hold: number };
const EMPTY_ODDS = new Map<string, Odds>();
type Row = BoardRow & { odds?: Odds };

const TABS = {
  odds: { label: 'Best odds', hint: 'Biggest expected gain, then average result per trade, from how each stock moved after its past signals' },
  momentum: { label: 'Momentum now', hint: "Today's move, weighted by volume vs a normal day" },
  since: { label: 'Top since signal', hint: 'Biggest gain since the current Ichimoku setup started' },
  fresh: { label: 'Fresh signals', hint: 'Setups that started in the last 5 sessions' },
} as const;
type Tab = keyof typeof TABS;
const SCORES = { 6.5: '7 & 6.5', 6: '6+', 0: 'All bullish' } as const;
type MinScore = 6.5 | 6 | 0;

function pick(tab: Tab, rows: Row[]): Row[] {
  switch (tab) {
    case 'odds':
      return [...rows].sort((a, b) =>
        (b.odds?.edge.gainPct ?? -99) - (a.odds?.edge.gainPct ?? -99) ||
        (b.odds?.edge.evPct ?? -99) - (a.odds?.edge.evPct ?? -99) || (b.odds?.edge.pT1 ?? 0) - (a.odds?.edge.pT1 ?? 0) || b.score - a.score || b.row.rank - a.row.rank);
    case 'momentum':
      return rows.filter((b) => (b.dayPct ?? 0) > 0).sort((a, b) => b.momentum - a.momentum);
    case 'since':
      return rows.filter((b) => b.sinceSignal != null).sort((a, b) => b.sinceSignal! - a.sinceSignal!);
    case 'fresh':
      return rows.filter((b) => b.row.age > 0 && b.row.age <= 5).sort((a, b) => b.score - a.score || (b.dayPct ?? 0) - (a.dayPct ?? 0));
  }
}

const ROWS = 12;
const ROW_H = 'h-[52px]';

/** Stock-specific expected gain; falls back to the chart's resistance target until the run-up history exists. */
/**
 * Stock-specific expected gain with its timeline; falls back to the chart's resistance target (and the plan's
 * holding window) until the stock's run-up history exists.
 */
function Target({ o }: { o?: Odds }) {
  if (!o) return <span className="text-muted">—</span>;
  const g = o.edge.gainPct;
  const main = g ?? o.t3Pct;
  if (main == null) return <span className="text-muted" title="No resistance above and no run-up history yet">—</span>;
  const days = g != null && o.edge.gainDays != null ? Math.max(1, Math.round(o.edge.gainDays)) : null;
  const when = days != null ? `in ~${days}d` : `within ${o.hold}d`;
  const tip = g != null
    ? `After its ${o.edge.nStock} past signals this stock ran up ${sp(g, 1)} on average${days != null ? `, typically by session ${days}` : ''} (blended with all stocks). Next resistance ${o.t3Pct != null ? sp(o.t3Pct, 1) : 'none'} · stop −${o.stopPct?.toFixed(1)}% · time exit after ${o.hold} sessions`
    : `Next chart resistance above the entry; the plan exits after ${o.hold} sessions if it is not reached. Stop −${o.stopPct?.toFixed(1)}%`;
  return (
    <span title={tip}>
      <span className="font-semibold text-bull">{sp(main, 1)}</span>
      <span className="block text-[10px] leading-3 text-muted">{when} · stop −{o.stopPct?.toFixed(1)}%</span>
    </span>
  );
}

function BoardTable({ rows, limit }: { rows: Row[]; limit: number }) {
  const shown = rows.slice(0, limit);
  return (
    <div className="-mx-4 overflow-x-auto sm:-mx-5">
      {/* Fixed column widths: switching tabs never moves the columns. */}
      <table className="num w-full min-w-[740px] table-fixed text-sm">
        <colgroup>
          <col className="w-10" /><col /><col className="w-[76px]" /><col className="w-[84px]" /><col className="w-[74px]" /><col className="w-[86px]" /><col className="w-[52px]" /><col className="w-[104px]" /><col className="w-[68px]" /><col className="w-[52px]" />
        </colgroup>
        <thead>
          <tr className="label border-b border-line text-left [&>th]:whitespace-nowrap [&>th]:px-2 [&>th]:pb-2 [&>th]:font-semibold">
            <th></th>
            <th>Stock</th>
            <th>Score</th>
            <th className="text-right">Price</th>
            <th className="text-right">Today</th>
            <th className="text-right" title="Gain since the current setup started">Since signal</th>
            <th className="text-right" title="How often this setup on this stock reached +5% before the stop (its own history blended with all stocks)">Win %</th>
            <th className="text-right" title="Expected gain from this stock: how far it typically ran after its own past signals (best high vs entry). Below: the next chart resistance, or the stop.">Target</th>
            <th className="text-right" title="Average result per trade for this setup on this stock after charges, counting the losers too (historical)">Avg/trade</th>
            <th className="pr-4 text-right sm:pr-5" title="Volume so far vs a normal day, adjusted for time of day">Vol</th>
          </tr>
        </thead>
        <tbody>
          {shown.map((b) => (
            <tr key={b.row.key} className={cx('group border-b border-line/60 hover:bg-surface2/60', ROW_H)}>
              <td className="pl-1.5 sm:pl-2.5"><Star row={b.row} price={b.ltp} /></td>
              <td className="px-2">
                <Link to="/stock/$key" params={{ key: b.row.key }} className="block min-w-0">
                  <span className="flex items-center gap-1.5">
                    <span className="truncate font-semibold group-hover:underline">{b.row.sym}</span>
                    {b.odds?.verdict === 'BUY_SETUP' && <Chip tone="bull">BUY</Chip>}
                  </span>
                  <span className="block truncate text-xs text-muted">{b.row.name}</span>
                </Link>
              </td>
              <td className="px-2"><Score score={b.score} close={b.row.score} live={!!b.now} /></td>
              <td className="px-2 text-right">{rupees(b.ltp)}</td>
              <td className="px-2 text-right"><Pill v={b.dayPct} className="!min-w-0" /></td>
              <td className="px-2 text-right">
                {b.sinceSignal == null ? <span className="text-muted">—</span> : (
                  <span title={`Setup started ${b.row.age} session(s) ago near ₹${b.signalPrice!.toFixed(2)}`}>
                    <span className={cx('font-semibold', toneText(b.sinceSignal))}>{sp(b.sinceSignal, 1)}</span>
                    <span className="ml-1 text-xs text-muted">{b.row.age}d</span>
                  </span>
                )}
              </td>
              <td className="px-2 text-right">
                {b.odds?.edge.pT1 != null ? (
                  <span className={cx('font-semibold', b.odds.edge.pT1 >= 0.4 ? 'text-bull' : b.odds.edge.pT1 >= 0.3 ? 'text-fg' : 'text-muted')} title={`${b.odds.edge.nStock} past trades on this stock · ${b.odds.edge.confidence.toLowerCase()} confidence`}>
                    {(b.odds.edge.pT1 * 100).toFixed(0)}%
                  </span>
                ) : <span className="text-muted" title="Not a trade-plan candidate today: no estimate">—</span>}
              </td>
              <td className="px-2 text-right">
                <Target o={b.odds} />
              </td>
              <td className="px-2 text-right">
                {b.odds?.edge.evPct != null ? <span className={cx('font-semibold', toneText(b.odds.edge.evPct))}>{sp(b.odds.edge.evPct, 2)}</span> : <span className="text-muted">—</span>}
              </td>
              <td className="pr-4 text-right sm:pr-5">
                {b.projRvol != null ? <span className={cx(b.projRvol >= 2 ? 'font-semibold text-accent' : b.projRvol >= 1.2 ? 'text-fg' : 'text-muted')}>{b.projRvol.toFixed(1)}×</span> : <span className="text-muted" title="Previous session">{b.row.rvol.toFixed(1)}×</span>}
              </td>
            </tr>
          ))}
          {/* Keep the card the same height on every tab. */}
          {shown.length < Math.min(limit, ROWS) && Array.from({ length: Math.min(limit, ROWS) - shown.length }, (_, i) => (
            <tr key={`pad${i}`} className={ROW_H} aria-hidden>
              {i === 0 && shown.length === 0 ? <td colSpan={10} className="text-center text-sm text-muted">Nothing in this list right now.</td> : <td colSpan={10} />}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function LiveBoard({ universe, odds, liveOk, asof }: { universe: BoardRow[]; odds: Map<string, Odds>; liveOk: boolean; asof: number | null }) {
  const [tab, setTab] = useState<Tab>('odds');
  const [minScore, setMinScore] = useState<MinScore>(6.5);
  const [more, setMore] = useState(false);
  const rows = useMemo(() => pick(tab, universe.filter((b) => b.score >= minScore).map((b) => ({ ...b, odds: odds.get(b.row.key) }))), [tab, universe, odds, minScore]);
  return (
    <Card className="min-w-0">
      <div className="mb-3 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-base font-semibold tracking-tight">Top setups</h2>
          <p className="truncate text-xs text-muted">{TABS[tab].hint}.{asof ? ` Prices ${ago(asof)}.` : ''}{!liveOk && ' Live prices unavailable: last close.'}</p>
        </div>
        <div role="group" aria-label="Minimum Ichimoku score" className="flex shrink-0 rounded-lg border border-line p-0.5 text-xs">
          {([6.5, 6, 0] as MinScore[]).map((s) => (
            <button key={s} aria-pressed={minScore === s} onClick={() => { setMinScore(s); setMore(false); }}
              className={cx('rounded-md px-2 py-1 font-semibold', minScore === s ? 'bg-fg text-bg' : 'text-muted hover:text-fg')}>
              {SCORES[s]}
            </button>
          ))}
        </div>
      </div>
      <div role="tablist" className="mb-2 flex flex-wrap gap-x-1 border-b border-line">
        {(Object.keys(TABS) as Tab[]).map((t) => (
          <button key={t} role="tab" aria-selected={tab === t} onClick={() => { setTab(t); setMore(false); }}
            className={cx('-mb-px shrink-0 whitespace-nowrap border-b-2 px-3 py-2 text-sm font-semibold outline-none transition-colors', tab === t ? 'border-fg text-fg' : 'border-transparent text-muted hover:text-fg')}>
            {TABS[t].label}
          </button>
        ))}
      </div>
      <BoardTable rows={rows} limit={more ? 40 : ROWS} />
      <div className="mt-3 flex items-center justify-between gap-3 text-xs text-muted">
        <span>{rows.length} stock{rows.length === 1 ? '' : 's'} · Win % = reached +5% before the stop in past signals · Avg/trade counts wins and losses · past results, not a promise</span>
        {rows.length > ROWS && (
          <button onClick={() => setMore((m) => !m)} className="shrink-0 rounded-lg border border-line px-3 py-1.5 font-semibold hover:text-fg">
            {more ? 'Show fewer' : `Show ${Math.min(40, rows.length) - ROWS} more`}
          </button>
        )}
      </div>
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
                  <span className="num block truncate text-xs text-muted">{rupees(b.ltp)}{b.row.band !== 'NEUTRAL' || b.score ? ` · ${b.score}/7${b.now ? ' live' : ''}` : ''}</span>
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
    const up = (t: number, p: TradePlan) => (p.entry.trigger > 0 ? (t / p.entry.trigger - 1) * 100 : null);
    const edges = new Map<string, Odds>(d.plans.map((p) => [p.key, { edge: edgeOf(p, d.evidence?.pooled), verdict: vOf(p), t1Pct: up(p.targets.t1, p), t2Pct: up(p.targets.t2, p), t3Pct: p.targets.t3 != null ? up(p.targets.t3, p) : null, stopPct: p.stopPct, hold: p.holdSessions }]));
    return { verdicts, buys, watchN, alloc, odds, edges, blockers: [...blockers.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4) };
  }, [d, settings]);

  const liveBy = useMemo(() => new Map(universe.map((b) => [b.row.key, b])), [universe]);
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
            {sessionDate} · {market.known ? (market.open ? <span className="text-bull">market open</span> : 'market closed') : 'checking market…'} · {market.open ? <>Ichimoku scores <span className="text-bull">live</span> (provisional, confirmed at close) · last confirmed {signalDate}</> : <>Ichimoku signals from the {signalDate} close</>}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {!d!.complete && <Chip tone="warn">◐ Partial snapshot {d!.progress.done}/{d!.progress.total}</Chip>}
          <FreshnessBadge quote={newest} marketOpen={market.open} tokenValid={market.tokenValid} />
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
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1fr)_330px]">
        <LiveBoard universe={universe} odds={view?.edges ?? EMPTY_ODDS} liveOk={!live.isError || !!live.data} asof={asof} />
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
