/**
 * Watchlist (every stock a person tracks, with health and next step) and the Alerts inbox (server notifications plus
 * alerts seen in this tab), both filterable and sortable.
 */
import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { byImportance, displayScore, setupMetrics, type HealthLevel } from '@ichimoku/core';
import { useAlerts } from './alerts';
import { Star } from './components';
import { ago, pct, rupees } from './format';
import { useMyStocks, type MyRow } from './positions';
import { useReadOnly, useSession } from './supabase';
import { SortHead, sortBy, useSort } from './table';
import { Button, Card, Chip, Dot, Empty, Icons, PageHeader, Tabs, cx, inputCls, type Tone } from './ui';
import { useNotificationMutations } from './userdata';
import { useClearAlerts, useInbox, type InboxItem } from './inbox';

const tone = (n: number | null | undefined) => (n == null || Math.abs(n) < 0.005 ? 'text-muted' : n > 0 ? 'text-bull' : 'text-bear');
export const HEALTH_TONE: Record<HealthLevel, Tone> = { STRONG: 'bull', OK: 'muted', WEAK: 'warn', EXIT: 'bear' };
export const HEALTH_TEXT: Record<HealthLevel, string> = { STRONG: 'Strong', OK: 'Holding', WEAK: 'Weakening', EXIT: 'Exit signal' };
const ORDER: Record<HealthLevel, number> = { EXIT: 0, WEAK: 1, OK: 2, STRONG: 3 };

type WSort = 'stock' | 'price' | 'day' | 'since' | 'score' | 'health' | 'upside' | 'win';
type Scope = 'all' | 'watch' | 'real' | 'paper';

export function Watchlist() {
  const { items } = useMyStocks();
  const readOnly = useReadOnly();
  const viewAs = useSession((s) => s.viewAs);
  const [scope, setScope] = useState<Scope>('all');
  const [health, setHealth] = useState<'all' | HealthLevel>('all');
  const [q, setQ] = useState('');
  const { sort, toggle } = useSort<WSort>('watchlist', { key: 'health', dir: 'desc' }, ['stock', 'price', 'day', 'since', 'score', 'health', 'upside', 'win']);
  const counts = { all: items.length, watch: items.filter((i) => i.watched).length, real: items.filter((i) => i.real).length, paper: items.filter((i) => i.paper).length };
  const rows = useMemo(() => {
    const s = q.trim().toUpperCase();
    const list = items.filter((i) => (scope === 'all' || (scope === 'watch' ? i.watched : scope === 'real' ? !!i.real : !!i.paper)) && (health === 'all' || i.health.level === health) && (!s || i.b.row.sym.includes(s) || i.b.row.name.toUpperCase().includes(s)));
    const m = (i: MyRow) => setupMetrics(i.b.row, { price: i.b.ltp });
    const get = (i: MyRow) => sort.key === 'stock' ? i.b.row.sym : sort.key === 'price' ? i.b.ltp : sort.key === 'day' ? i.b.dayPct : sort.key === 'since' ? i.b.sinceAdded ?? (i.real ?? i.paper)?.unrealizedPct ?? null : sort.key === 'score' ? i.health.score : sort.key === 'health' ? -ORDER[i.health.level] : sort.key === 'upside' ? m(i).upside : m(i).win;
    return sortBy(list, get, sort.key === 'stock' ? (sort.dir === 'desc' ? 'asc' : 'desc') : sort.dir);
  }, [items, scope, health, q, sort]);
  const H = (k: WSort, label: string, align?: 'right') => <SortHead k={k} sort={sort} onSort={toggle} align={align}>{label}</SortHead>;

  return (
    <div>
      <PageHeader title="Watchlist" sub={viewAs && readOnly ? `Viewing ${viewAs.name} (read only)` : 'Every stock you track, hold or paper-trade, with its trend health and the next step. Star a stock anywhere to add it.'} />
      {items.length === 0 ? (
        <Empty title="Nothing tracked yet" action={<Link to="/scanner" className="inline-flex min-h-10 items-center rounded-lg bg-accent px-3.5 text-sm font-semibold text-white">Open the Scanner</Link>}>Star stocks from the Dashboard, Scanner or a stock page. Investments and paper trades appear here automatically.</Empty>
      ) : (
        <Card className="!p-0">
          <div className="flex flex-wrap items-end justify-between gap-3 px-4 pt-3 sm:px-5">
            <Tabs value={scope} onChange={setScope} className="border-0" options={[{ id: 'all', label: 'All', count: counts.all }, { id: 'watch', label: 'Starred', count: counts.watch }, { id: 'real', label: 'Portfolio', count: counts.real }, { id: 'paper', label: 'Paper', count: counts.paper }]} />
            <div className="flex flex-wrap gap-2 pb-2">
              <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter stocks" className={cx(inputCls, 'h-9 min-h-9 w-40')} aria-label="Filter stocks" />
              <select value={health} onChange={(e) => setHealth(e.target.value as typeof health)} className={cx(inputCls, 'h-9 min-h-9 w-40')} aria-label="Trend health">
                <option value="all">All trend health</option><option value="STRONG">Strong</option><option value="OK">Holding</option><option value="WEAK">Weakening</option><option value="EXIT">Exit signal</option>
              </select>
            </div>
          </div>
          <div className="overflow-x-auto border-t border-line">
            <table className="data-table num w-full min-w-[980px] text-sm">
              <thead>
                <tr className="text-left">
                  <th className="w-10 !pl-3" />
                  <th>{H('stock', 'Stock')}</th>
                  <th className="text-right">{H('price', 'Price', 'right')}</th>
                  <th className="text-right">{H('day', 'Today', 'right')}</th>
                  <th className="text-right">{H('since', 'Since added / P&L', 'right')}</th>
                  <th>{H('score', 'Score')}</th>
                  <th>{H('health', 'Trend health')}</th>
                  <th className="text-right">{H('upside', 'Upside', 'right')}</th>
                  <th className="text-right">{H('win', 'Win rate', 'right')}</th>
                  <th className="!pr-4 sm:!pr-5">Next step</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((i) => {
                  const m = setupMetrics(i.b.row, { price: i.b.ltp });
                  const pos = i.real ?? i.paper;
                  const since = i.b.sinceAdded ?? pos?.unrealizedPct ?? null;
                  return (
                    <tr key={i.b.row.key}>
                      <td className="!pl-3">{!readOnly && <Star row={i.b.row} price={i.b.ltp} />}</td>
                      <td>
                        <Link to="/stock/$key" params={{ key: i.b.row.key }} className="font-semibold hover:underline">{i.b.row.sym}</Link>
                        <span className="ml-1.5 inline-flex gap-1 align-middle">{i.real && <Chip tone="accent">Portfolio</Chip>}{i.paper && <Chip>Paper</Chip>}</span>
                        <span className="block max-w-52 truncate text-xs text-muted">{i.b.row.name}</span>
                      </td>
                      <td className="text-right">{rupees(i.b.ltp)}</td>
                      <td className={cx('text-right', tone(i.b.dayPct))}>{pct(i.b.dayPct)}</td>
                      <td className={cx('text-right', tone(since))}>{pct(since, 1)}{i.b.watch && <span className="block text-[11px] text-muted">{new Date(i.b.watch.at).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}</span>}</td>
                      <td>{i.b.row.date ? <><b>{displayScore(i.b.score)}</b><span className="text-muted">/7</span>{i.b.now && <span className="ml-1 text-[11px] text-muted">live</span>}</> : <span className="text-xs text-muted">not scanned</span>}</td>
                      <td title={i.health.reasons.join('; ')}><Dot tone={HEALTH_TONE[i.health.level]}>{HEALTH_TEXT[i.health.level]}</Dot><span className="block max-w-44 truncate text-[11px] text-muted">{i.health.reasons[0]}</span></td>
                      <td className="text-right">{m.upside != null ? <span className="text-bull">{pct(m.upside, 1)}</span> : '—'}</td>
                      <td className="text-right">{m.win != null ? `${Math.round(m.win * 100)}%` : '—'}</td>
                      <td className="max-w-72 !pr-4 text-xs sm:!pr-5" title={i.step.text}><b className={cx(i.step.tone === 'bear' ? 'text-bear' : i.step.tone === 'warn' ? 'text-warn' : i.step.tone === 'bull' ? 'text-bull' : 'text-fg')}>{i.step.label}</b><span className="line-clamp-2 text-muted">{i.step.text}</span></td>
                    </tr>
                  );
                })}
                {!rows.length && <tr><td colSpan={10} className="py-10 text-center text-sm text-muted">No stocks match the filters.</td></tr>}
              </tbody>
            </table>
          </div>
        </Card>
      )}
    </div>
  );
}

// ---- Alerts inbox ------------------------------------------------------------------------------------------------

const SEV: Record<InboxItem['severity'], { tone: Tone; label: string }> = { critical: { tone: 'bear', label: 'Act now' }, warning: { tone: 'warn', label: 'Warning' }, positive: { tone: 'bull', label: 'Opportunity' }, info: { tone: 'muted', label: 'Info' } };
const KIND: Record<string, string> = { exit: 'Exit signal', stop: 'Stop hit', weak: 'Weakening', strong: 'Turned strong', target: 'Target reached', momentum: 'Momentum', day: 'Big move', since: 'Since starred', setup: 'Setup', news: 'News' };

export function AlertsPage() {
  const items = useInbox();
  const readOnly = useReadOnly();
  const { markRead, remove } = useNotificationMutations();
  const markLocal = useAlerts((s) => s.markAllRead);
  const clearAll = useClearAlerts();
  const [sev, setSev] = useState<'all' | InboxItem['severity']>('all');
  const [kind, setKind] = useState('all');
  const [unread, setUnread] = useState(false);
  const [order, setOrder] = useState<'time' | 'importance'>('importance');
  const kinds = [...new Set(items.map((i) => i.kind))];
  const list = useMemo(() => {
    const l = items.filter((i) => (sev === 'all' || i.severity === sev) && (kind === 'all' || i.kind === kind) && (!unread || !i.read));
    return order === 'time' ? l : [...l].sort((a, b) => (a.read === b.read ? byImportance(a, b) || b.at - a.at : a.read ? 1 : -1));
  }, [items, sev, kind, unread, order]);
  const unreadN = items.filter((i) => !i.read).length;
  return (
    <div>
      <PageHeader title="Alerts" sub="Ranked by how much each one matters to you: whether you hold the stock, how big the position is, and how serious the signal is. Each alert carries the ideal next step."
        actions={!readOnly && items.length > 0 && <>
          {unreadN > 0 && <Button onClick={() => { markRead.mutate('all'); markLocal(); }}>{Icons.check} Mark all read</Button>}
          <Button variant="danger" onClick={() => { if (window.confirm('Clear all alerts on every device you are signed in on? Your watchlist and trades are not touched.')) clearAll(); }}>Clear all</Button>
        </>} />
      <Card className="!p-0">
        <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-3 sm:px-5">
          <select value={sev} onChange={(e) => setSev(e.target.value as typeof sev)} className={cx(inputCls, 'h-9 min-h-9 w-36')} aria-label="Severity"><option value="all">All severities</option><option value="critical">Act now</option><option value="warning">Warning</option><option value="positive">Opportunity</option><option value="info">Info</option></select>
          <select value={kind} onChange={(e) => setKind(e.target.value)} className={cx(inputCls, 'h-9 min-h-9 w-40')} aria-label="Type"><option value="all">All types</option>{kinds.map((k) => <option key={k} value={k}>{KIND[k] ?? k}</option>)}</select>
          <select value={order} onChange={(e) => setOrder(e.target.value as typeof order)} className={cx(inputCls, 'h-9 min-h-9 w-40')} aria-label="Order"><option value="importance">Most important first</option><option value="time">Newest first</option></select>
          <label className="ml-1 flex items-center gap-2 text-sm text-muted"><input type="checkbox" checked={unread} onChange={(e) => setUnread(e.target.checked)} className="size-4" />Unread only</label>
          <span className="ml-auto text-xs text-muted">{unreadN} unread · {items.length} total</span>
        </div>
        {list.length === 0 ? (
          <p className="px-5 py-12 text-center text-sm text-muted">{items.length ? 'No alerts match the filters.' : 'No alerts yet. You will be told when a stock you hold, paper-trade or star weakens, gives an exit signal, turns strong, or hits your stop or target.'}</p>
        ) : (
          <ul>
            {list.map((a) => (
              <li key={a.id} className={cx('grid grid-cols-[auto_1fr_auto] gap-x-4 gap-y-1 border-b border-line/70 px-4 py-3.5 last:border-0 sm:px-5', !a.read && 'bg-accent/[0.04]')}>
                <div className="flex w-24 flex-col gap-1 pt-0.5">
                  <Chip tone={SEV[a.severity].tone}>{SEV[a.severity].label}</Chip>
                  <span className="num text-[11px] text-muted" title="Relevance to you, 0-100">Relevance {a.relevance}</span>
                </div>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-baseline gap-x-2">
                    {a.key ? <Link to="/stock/$key" params={{ key: a.key }} className="font-semibold hover:underline" onClick={() => a.dbId && !a.read && !readOnly && markRead.mutate([a.dbId])}>{a.title}</Link> : <span className="font-semibold">{a.title}</span>}
                    <span className="text-xs text-muted">{KIND[a.kind] ?? a.kind} · {ago(a.at)}</span>
                  </div>
                  <p className="mt-0.5 text-sm text-muted">{a.body}</p>
                  {a.action && <p className="mt-1.5 rounded-md border border-line bg-surface2 px-2.5 py-1.5 text-sm"><span className="label mr-2">Next step</span>{a.action}</p>}
                </div>
                <div className="flex items-start gap-1">
                  {!a.read && <span aria-label="unread" className="mt-2 size-2 rounded-full bg-accent" />}
                  {a.dbId && !readOnly && <button type="button" aria-label="Delete alert" className="grid size-8 place-items-center rounded-md text-muted hover:bg-surface2 hover:text-fg" onClick={() => remove.mutate([a.dbId!])}>{Icons.x}</button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
