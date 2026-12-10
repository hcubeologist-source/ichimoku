import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQueries } from '@tanstack/react-query';
import { assessNews, chunk, displayScore, toBoardRow, effectiveVerdict, mergeNews, newsPulse, type NewsAssessment, type NewsItem } from '@ichimoku/core';
import { ApiError, ERROR_TEXT, api } from './api';
import { useQuoteMap, useSnapshot } from './data';
import { BAND_LABEL, ago } from './format';
import { useMyStocks } from './positions';
import { VerdictChip } from './PlanCard';
import { useUI } from './store';
import { Card, Chip, Empty, SectionTitle, Skeleton } from './ui';

const IMPACT = {
  BULLISH: { tone: 'bull', icon: '', label: 'Bullish' },
  BEARISH: { tone: 'bear', icon: '', label: 'Bearish' },
  NEUTRAL: { tone: 'muted', icon: '', label: 'Neutral' },
} as const;
const STRENGTH = { 1: 'mild', 2: 'moderate', 3: 'strong' } as const;
const REL = { HIGH: 'bull', MEDIUM: 'warn', LOW: 'muted' } as const;

export function ImpactChip({ a }: { a: NewsAssessment }) {
  const x = IMPACT[a.impact];
  return (
    <Chip tone={x.tone} title={a.reasons.length ? `Why: ${a.reasons.join(', ')}` : 'No directional cue in the headline'}>
      <span aria-hidden>{x.icon}</span>{x.label}{a.impact !== 'NEUTRAL' && <span className="font-normal opacity-80">· {STRENGTH[a.strength]}</span>}{a.mixed && <span className="font-normal opacity-80">· mixed</span>}
    </Chip>
  );
}

export function RelevanceChip({ a }: { a: NewsAssessment }) {
  return (
    <Chip tone={REL[a.relevanceLabel]} title={`${a.mentioned ? 'Names the stock' : 'Does not name the stock'}${a.roundup ? ', market round-up' : ''}. Score ${a.relevance}/100.`}>
      {a.relevanceLabel.toLowerCase()} relevance
    </Chip>
  );
}

/** One headline with expected impact, relevance and the cues behind them. `ctx` names the stock for relevance. */
export function NewsRow({ n, sym, stockKey, ctx, a: given, tags }: { n: NewsItem; sym?: string; stockKey?: string; ctx?: { sym: string; name: string }; a?: NewsAssessment; tags?: React.ReactNode }) {
  const a = given ?? assessNews(n, ctx ?? { sym: sym ?? '', name: '' }, Date.now());
  const risk = n.severity === 'HIGH';
  return (
    <li className="border-t border-line py-3 first:border-t-0">
      <div className="flex flex-wrap items-center gap-1.5">
        {sym && stockKey && <Link to="/stock/$key" params={{ key: stockKey }} className="mr-1 text-sm font-bold hover:underline">{sym}</Link>}
        <ImpactChip a={a} />
        <RelevanceChip a={a} />
        {risk && <Chip tone="bear" title="Red-flag keyword: blocks a buy setup">Risk flag{n.why ? `: ${n.why}` : ''}</Chip>}
        {tags}
      </div>
      <a href={n.url} target="_blank" rel="noopener noreferrer" className="mt-1 block text-sm font-medium hover:underline">{n.title}</a>
      {n.summary && <p className="mt-0.5 line-clamp-2 text-xs text-muted">{n.summary}</p>}
      <p className="mt-0.5 text-[11px] text-muted">{n.source} · {ago(n.ts)}{a.reasons.length ? ` · cues: ${a.reasons.slice(0, 4).join(', ')}` : ''}{a.roundup ? ' · market round-up' : ''}</p>
    </li>
  );
}

type Scope = 'ALL' | 'MINE' | 'SETUPS';
type ImpactF = 'ALL' | 'BULLISH' | 'BEARISH';
interface Row extends NewsItem {
  key: string;
  sym: string;
  a: NewsAssessment;
}

/** Upstox News API in batches of 30 stocks; every batch is edge-cached 10 min, and the market batches are shared by all visitors. */
function useNewsBatches(batches: string[][]) {
  return useQueries({
    queries: batches.map((b) => ({
      queryKey: ['news', b.join(',')],
      queryFn: () => api<{ news: Record<string, NewsItem[]>; asof: number }>(`/api/market/news?keys=${b.map(encodeURIComponent).join(',')}`, { timeoutMs: 10_000 }),
      staleTime: 5 * 60_000,
      refetchInterval: 10 * 60_000,
      retry: false,
    })),
  });
}

export function News() {
  const snap = useSnapshot();
  const quotes = useQuoteMap(!!snap.data);
  const watchlist = useUI((s) => s.watchlist);
  const userChecks = useUI((s) => s.settings.userChecksEvents);
  const myStocks = useMyStocks();
  const [scope, setScope] = useState<Scope>('ALL');
  const [impact, setImpact] = useState<ImpactF>('ALL');
  const [hideLow, setHideLow] = useState(true);
  const [sort, setSort] = useState<'relevance' | 'latest'>('relevance');
  const [q, setQ] = useState('');

  const rows = snap.data?.rows ?? [];
  const plans = snap.data?.plans ?? [];
  const rowOf = useMemo(() => new Map(rows.map((r) => [r.key, r])), [rows]);
  const verdictOf = useMemo(() => new Map(plans.map((p) => [p.key, effectiveVerdict(p, userChecks)])), [plans, userChecks]);
  const paperKeys = useMemo(() => new Set(myStocks.items.filter((i) => i.real || i.paper).map((i) => i.b.row.key)), [myStocks.items]);
  const setupKeys = useMemo(() => plans.filter((p) => verdictOf.get(p.key) !== 'NO_TRADE').sort((a, b) => b.rank - a.rank).map((p) => p.key), [plans, verdictOf]);

  // Coverage: your stocks (one personal batch) + the market (most traded and strongest bullish: identical for every visitor, so cached once).
  const batches = useMemo(() => {
    const mine = [...new Set([...watchlist, ...paperKeys, ...setupKeys])].slice(0, 30).sort();
    const liquid = [...rows].sort((a, b) => b.turnoverCr - a.turnoverCr).slice(0, 60);
    const bullish = rows.filter((r) => r.score >= 4 && r.liq !== 'POOR').sort((a, b) => b.rank - a.rank).slice(0, 60);
    const market = [...new Set([...liquid, ...bullish].map((r) => r.key))].sort();
    return [...(mine.length ? [mine] : []), ...chunk(market, 30)];
  }, [watchlist, paperKeys, setupKeys, rows]);
  const live = useNewsBatches(batches);
  const liveOk = live.filter((x) => x.data).length;
  const liveErr = live.find((x) => x.error)?.error;
  const errCode = liveErr instanceof ApiError ? liveErr.code : liveErr ? 'network' : null;
  const loading = snap.isLoading || (live.length > 0 && live.every((x) => x.isLoading));

  const all = useMemo<Row[]>(() => {
    const byKey = new Map<string, NewsItem[]>();
    for (const n of snap.data?.news ?? []) byKey.set(n.key, [...(byKey.get(n.key) ?? []), n]);
    for (const x of live) for (const [k, v] of Object.entries(x.data?.news ?? {})) byKey.set(k, mergeNews(v, byKey.get(k) ?? [], 20));
    const now = Date.now();
    const out: Row[] = [];
    for (const [key, list] of byKey) {
      const r = rowOf.get(key);
      const sym = r?.sym ?? key.split('|')[1] ?? key;
      for (const n of list) out.push({ ...n, key, sym, a: assessNews(n, { sym, name: r?.name ?? '' }, now) });
    }
    return out;
  }, [snap.data, rowOf, live.map((x) => x.dataUpdatedAt).join(',')]);

  const mine = (k: string) => watchlist.includes(k) || paperKeys.has(k);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return all
      .filter((n) => (scope === 'ALL' || (scope === 'MINE' ? mine(n.key) : verdictOf.has(n.key) && verdictOf.get(n.key) !== 'NO_TRADE')))
      .filter((n) => impact === 'ALL' || n.a.impact === impact)
      .filter((n) => !hideLow || n.a.relevanceLabel !== 'LOW' || mine(n.key))
      .filter((n) => !s || n.sym.toLowerCase().includes(s) || n.title.toLowerCase().includes(s))
      .map((n) => ({ ...n, boost: n.a.relevance + (mine(n.key) ? 15 : 0) + (verdictOf.get(n.key) === 'BUY_SETUP' ? 10 : 0) }))
      .sort((x, y) => (sort === 'latest' ? y.ts - x.ts : y.boost - x.boost || y.ts - x.ts));
  }, [all, scope, impact, hideLow, q, sort, watchlist, paperKeys, verdictOf]);

  // News pulse: net, relevance- and recency-weighted impact per stock.
  const pulse = useMemo(() => {
    const now = Date.now();
    const by = new Map<string, Row[]>();
    for (const n of all) by.set(n.key, [...(by.get(n.key) ?? []), n]);
    const list = [...by.entries()].map(([key, items]) => ({ key, sym: items[0]!.sym, row: rowOf.get(key), n: items.length, score: newsPulse(items.map((i) => ({ score: i.a.score, relevance: i.a.relevance, roundup: i.a.roundup, ts: i.ts })), now) }));
    return { bull: list.filter((x) => x.score >= 0.3).sort((a, b) => b.score - a.score).slice(0, 8), bear: list.filter((x) => x.score <= -0.3).sort((a, b) => a.score - b.score).slice(0, 8) };
  }, [all, rowOf]);

  const counts = { bull: all.filter((n) => n.a.impact === 'BULLISH').length, bear: all.filter((n) => n.a.impact === 'BEARISH').length };
  const stocksCovered = new Set(batches.flat()).size;

  const tagsFor = (n: Row) => {
    const r = rowOf.get(n.key);
    const v = verdictOf.get(n.key);
    const sc = r ? toBoardRow(r, quotes.map.get(r.key), undefined).score : 0;
    return (
      <>
        {watchlist.includes(n.key) && <Chip tone="accent">Watchlist</Chip>}
        {paperKeys.has(n.key) && <Chip tone="accent">Holding</Chip>}
        {v && v !== 'NO_TRADE' && <VerdictChip v={v} />}
        {r && <Chip title="Ichimoku score now (live or today's finished session; same number as the Dashboard and Scanner)">{BAND_LABEL[r.band]} {displayScore(sc)}/7</Chip>}
        {r && n.a.impact !== 'NEUTRAL' && (sc >= 4) === (n.a.impact === 'BULLISH') && Math.abs(sc) >= 4 && <Chip tone={n.a.impact === 'BULLISH' ? 'bull' : 'bear'} title="Headline direction agrees with the Ichimoku trend">Agrees with chart</Chip>}
      </>
    );
  };

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">News</h1>
        <p className="text-sm text-muted">
          Last 7 days from the Upstox News API for {stocksCovered || 'the'} stocks: your watchlist, paper positions and today's setups, the 60 most traded and the 60 strongest bullish names. Refreshed every 10 minutes.
          Impact and relevance come from a transparent keyword model (cues shown on each item): a guide to what to read first, not a prediction.
        </p>
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        <Card className="!p-4"><div className="label">Headlines</div><div className="num mt-1 text-2xl font-semibold">{all.length}</div><div className="text-xs text-muted">{liveOk}/{batches.length} live batches read</div></Card>
        <Card className="!p-4"><div className="label">Bullish impact</div><div className="num mt-1 text-2xl font-semibold text-bull">{counts.bull}</div></Card>
        <Card className="!p-4"><div className="label">Bearish impact</div><div className="num mt-1 text-2xl font-semibold text-bear">{counts.bear}</div></Card>
      </div>

      {(pulse.bull.length > 0 || pulse.bear.length > 0) && (
        <Card>
          <SectionTitle aside="relevance- and recency-weighted, last 7 days">News pulse by stock</SectionTitle>
          <div className="grid gap-4 sm:grid-cols-2">
            {([['bull', 'Most bullish news flow', pulse.bull], ['bear', 'Most bearish news flow', pulse.bear]] as const).map(([k, title, list]) => (
              <div key={k}>
                <div className={`label mb-1 ${k === 'bull' ? '!text-bull' : '!text-bear'}`}>{title}</div>
                {list.length === 0 ? <p className="text-sm text-muted">None.</p> : (
                  <ul className="space-y-1 text-sm">
                    {list.map((x) => (
                      <li key={x.key} className="flex items-center justify-between gap-2">
                        <button onClick={() => { setQ(x.sym); setScope('ALL'); setImpact('ALL'); }} className="min-h-9 text-left font-semibold hover:underline">{x.sym}</button>
                        <span className="flex items-center gap-2 text-xs text-muted">
                          {x.row && <span>{BAND_LABEL[x.row.band]}</span>}
                          <span>{x.n} item{x.n > 1 ? 's' : ''}</span>
                          <span className={`num font-semibold ${x.score > 0 ? 'text-bull' : 'text-bear'}`}>{x.score > 0 ? '+' : ''}{x.score.toFixed(1)}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            ))}
          </div>
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <input aria-label="Filter news" placeholder="Symbol or keyword…" value={q} onChange={(e) => setQ(e.target.value)} className="min-h-11 flex-1 rounded-xl border border-line bg-transparent px-3 sm:max-w-xs" />
        <Seg value={scope} onChange={setScope} options={[['ALL', 'All stocks'], ['MINE', 'Mine'], ['SETUPS', 'Setups']]} label="Which stocks" />
        <Seg value={impact} onChange={setImpact} options={[['ALL', 'Any impact'], ['BULLISH', 'Bullish'], ['BEARISH', 'Bearish']]} label="Impact" />
        <select aria-label="Sort" value={sort} onChange={(e) => setSort(e.target.value as 'relevance' | 'latest')} className="min-h-11 rounded-xl border border-line bg-surface2 px-2 text-sm">
          <option value="relevance">Most relevant</option><option value="latest">Latest</option>
        </select>
        <button aria-pressed={hideLow} onClick={() => setHideLow(!hideLow)} className={`min-h-11 rounded-xl border px-3 text-sm ${hideLow ? 'border-fg bg-fg text-bg' : 'border-line'}`}>Hide low relevance</button>
      </div>
      {errCode && <p className="text-xs text-warn">Some live news could not be read ({ERROR_TEXT[errCode] ?? errCode}). A stock missing here is not verified as news-free.</p>}

      <Card>
        <SectionTitle aside={`${shown.length} shown`}>Headlines</SectionTitle>
        {loading ? <Skeleton className="h-40" /> : shown.length === 0 ? (
          <Empty title={all.length ? 'Nothing matches these filters' : 'No headlines yet'}>
            {all.length ? 'Try "Any impact", "All stocks" or turn off "Hide low relevance".' : 'Live news needs the Upstox News API route on the deployed site; the daily scan adds news after its next run.'}
          </Empty>
        ) : (
          <ul>{shown.slice(0, 250).map((n) => <NewsRow key={n.key + n.url + n.ts} n={n} sym={n.sym} stockKey={n.key} a={n.a} tags={tagsFor(n)} />)}</ul>
        )}
      </Card>
    </div>
  );
}

function Seg<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: [T, string][]; label: string }) {
  return (
    <div role="group" aria-label={label} className="flex overflow-hidden rounded-xl border border-line">
      {options.map(([v, l]) => (
        <button key={v} aria-pressed={value === v} onClick={() => onChange(v)} className={`min-h-11 px-3 text-sm ${value === v ? 'bg-fg text-bg' : 'hover:bg-surface2'}`}>{l}</button>
      ))}
    </div>
  );
}

