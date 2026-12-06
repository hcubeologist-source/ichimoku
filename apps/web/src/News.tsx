import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { effectiveVerdict, mergeNews, type NewsItem } from '@ichimoku/core';
import { ApiError, ERROR_TEXT } from './api';
import { useNews, useSnapshot, type FeedNews } from './data';
import { ago } from './format';
import { useUI } from './store';
import { Card, Chip, Empty, SectionTitle, Skeleton } from './ui';

const SEV = { HIGH: { tone: 'bear', icon: '✖', label: 'High risk' }, WATCH: { tone: 'warn', icon: '◐', label: 'Worth a glance' }, INFO: { tone: 'muted', icon: '·', label: 'Info' } } as const;
type Filter = 'ALL' | 'HIGH' | 'WATCH';

export function NewsRow({ n, sym, stockKey }: { n: NewsItem; sym?: string; stockKey?: string }) {
  const s = SEV[n.severity];
  return (
    <li className="flex gap-3 border-t border-line py-3 first:border-t-0">
      <span aria-label={s.label} className={`w-4 shrink-0 pt-0.5 text-center font-bold ${n.severity === 'HIGH' ? 'text-bear' : n.severity === 'WATCH' ? 'text-warn' : 'text-muted'}`}>{s.icon}</span>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          {sym && stockKey && <Link to="/stock/$key" params={{ key: stockKey }} className="text-xs font-bold hover:underline">{sym}</Link>}
          <a href={n.url} target="_blank" rel="noopener noreferrer" className="text-sm font-medium hover:underline">{n.title}</a>
        </div>
        {n.summary && <p className="mt-0.5 line-clamp-2 text-xs text-muted">{n.summary}</p>}
        <p className="mt-0.5 text-[11px] text-muted">{n.source} · {ago(n.ts)}{n.why ? ` · flagged: ${n.why}` : ''}</p>
      </div>
    </li>
  );
}

export function News() {
  const snap = useSnapshot();
  const watchlist = useUI((s) => s.watchlist);
  const userChecks = useUI((s) => s.settings.userChecksEvents);
  const [filter, setFilter] = useState<Filter>('ALL');
  const [q, setQ] = useState('');

  // Live: watchlist first, then today's buy setups, up to the API's 30-stock limit.
  const rows = snap.data?.rows ?? [];
  const symOf = useMemo(() => new Map(rows.map((r) => [r.key, r.sym])), [rows]);
  const buys = (snap.data?.plans ?? []).filter((p) => effectiveVerdict(p, userChecks) !== 'NO_TRADE').sort((a, b) => b.rank - a.rank).map((p) => p.key);
  const liveKeys = [...new Set([...watchlist, ...buys])].slice(0, 30);
  const live = useNews(liveKeys);

  const items = useMemo(() => {
    const byKey = new Map<string, NewsItem[]>();
    for (const n of snap.data?.news ?? []) byKey.set(n.key, [...(byKey.get(n.key) ?? []), n]);
    for (const [k, v] of Object.entries(live.data?.news ?? {})) byKey.set(k, mergeNews(v, byKey.get(k) ?? [], 20));
    const all: FeedNews[] = [];
    for (const [key, list] of byKey) for (const n of list) all.push({ ...n, key, sym: symOf.get(key) ?? key.split('|')[1] ?? key });
    const s = q.trim().toLowerCase();
    return all
      .filter((n) => (filter === 'ALL' || n.severity === filter) && (!s || n.sym.toLowerCase().includes(s) || n.title.toLowerCase().includes(s)))
      .sort((a, b) => b.ts - a.ts);
  }, [snap.data, live.data, symOf, filter, q]);

  const watched = items.filter((n) => watchlist.includes(n.key));
  const high = items.filter((n) => n.severity === 'HIGH').length;
  const liveErr = live.error instanceof ApiError ? live.error.code : live.isError ? 'network' : null;

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">News</h1>
        <p className="text-sm text-muted">Upstox News API (last 7 days) for your watchlist and today's setups, refreshed every 10 minutes, plus the daily scan of every plan candidate and the 60 most traded stocks. Google News fills gaps for stocks that pass every other gate.</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <input aria-label="Filter news" placeholder="Symbol or keyword…" value={q} onChange={(e) => setQ(e.target.value)} className="min-h-11 flex-1 rounded-xl border border-line bg-transparent px-3 sm:max-w-xs" />
        {(['ALL', 'HIGH', 'WATCH'] as Filter[]).map((f) => (
          <button key={f} aria-pressed={filter === f} onClick={() => setFilter(f)} className={`min-h-11 rounded-xl border px-3 text-sm ${filter === f ? 'border-fg bg-fg text-bg' : 'border-line'}`}>
            {f === 'ALL' ? 'All' : f === 'HIGH' ? `✖ High risk${high ? ` (${high})` : ''}` : '◐ Worth a glance'}
          </button>
        ))}
        <span className="text-xs text-muted">{live.isFetching ? 'refreshing…' : live.data ? `live ${ago(live.data.asof)}` : ''}</span>
      </div>
      {liveErr && <p className="text-xs text-warn">⚠ Live news unavailable ({ERROR_TEXT[liveErr] ?? liveErr}). Showing the daily scan only; a stock missing here is not verified as news-free.</p>}

      {watchlist.length > 0 && (
        <Card>
          <SectionTitle aside={`${watchlist.length} starred`}>Your watchlist</SectionTitle>
          {live.isLoading ? <Skeleton className="h-24" /> : watched.length === 0 ? <p className="text-sm text-muted">No headlines for starred stocks in the last 7 days{filter !== 'ALL' ? ' at this severity' : ''}.</p> : (
            <ul>{watched.slice(0, 30).map((n) => <NewsRow key={n.key + n.url + n.ts} n={n} sym={n.sym} stockKey={n.key} />)}</ul>
          )}
        </Card>
      )}

      <Card>
        <SectionTitle aside={<span><Chip tone="bear">✖ high risk</Chip> blocks a buy setup · keyword screen only: read the article</span>}>All headlines</SectionTitle>
        {snap.isLoading ? <Skeleton className="h-40" /> : items.length === 0 ? (
          <Empty title="No headlines yet">The daily snapshot carries news once the pipeline has run with the Upstox News API. Live news needs stocks on your watchlist or today's plans.</Empty>
        ) : (
          <ul>{items.slice(0, 200).map((n) => <NewsRow key={n.key + n.url + n.ts} n={n} sym={n.sym} stockKey={n.key} />)}</ul>
        )}
      </Card>
    </div>
  );
}
