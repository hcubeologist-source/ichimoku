import { useMemo } from 'react';
import { Link } from '@tanstack/react-router';
import { allocate, DEFAULT_ALLOC, effectiveVerdict, rankByEdge, type Quote, type SnapshotRow, type TradePlan } from '@ichimoku/core';
import { ApiError } from './api';
import { Change, ErrorBlock, FreshnessBadge } from './components';
import { useLiveQuotes, useMarket, useSnapshot } from './data';
import { BAND_LABEL, ago, changeText, lakhCrore, pct, rupees, rupees0, tone } from './format';
import { PlanCard, VerdictChip } from './PlanCard';
import { useUI } from './store';
import { Card, Chip, Empty, SectionTitle, Skeleton, Stat } from './ui';

const INDICES = [
  { key: 'NSE_INDEX|Nifty 50', label: 'Nifty 50' },
  { key: 'NSE_INDEX|Nifty 500', label: 'Nifty 500' },
  { key: 'NSE_INDEX|Nifty Bank', label: 'Bank Nifty' },
  { key: 'NSE_INDEX|India VIX', label: 'India VIX' },
];
const REGIME = {
  RISK_ON: { label: 'RISK-ON', tone: 'bull', icon: '▲', text: 'Conditions favour new long swing trades.' },
  NEUTRAL: { label: 'NEUTRAL', tone: 'warn', icon: '◆', text: 'Mixed picture: be selective and keep size modest.' },
  RISK_OFF: { label: 'RISK-OFF', tone: 'bear', icon: '▼', text: 'New longs are blocked by default until conditions improve.' },
} as const;

function IndexTiles() {
  const market = useMarket();
  const q = useLiveQuotes(INDICES.map((i) => i.key), market.tokenValid);
  const m = new Map<string, Quote>((q.data?.quotes ?? []).map((x) => [x.key, x]));
  return (
    <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
      {INDICES.map((i) => {
        const x = m.get(i.key);
        return (
          <Card key={i.key} className="!p-3 sm:!p-4">
            <div className="flex items-center justify-between gap-2">
              <span className="label">{i.label}</span>
              {i.key === INDICES[0]!.key && <FreshnessBadge quote={x} marketOpen={market.open} tokenValid={market.tokenValid} />}
            </div>
            {x ? (
              <>
                <div className="num mt-1 text-xl font-semibold">{x.ltp.toLocaleString('en-IN', { maximumFractionDigits: 2 })}</div>
                <div className={`num text-sm ${i.label === 'India VIX' ? tone(-(x.changePct ?? 0)) : tone(x.changePct)}`}>{changeText(x.change, x.changePct)}</div>
              </>
            ) : q.isError ? <div className="mt-2 text-xs text-warn">{q.error instanceof ApiError && q.error.code === 'token_invalid' ? '⚠ Reconnect Upstox' : `⚠ unavailable${q.error instanceof ApiError ? ` (${q.error.code})` : ''}`}</div> : <Skeleton className="mt-2 h-9" />}
          </Card>
        );
      })}
    </div>
  );
}

/** In-app alerts (no push on the free plan): what changed since the user last acknowledged. */
function Alerts({ plans, verdicts, watchlist, seen, onAck }: { plans: { key: string; sym: string; gates: { id: string; status: string; reason: string }[] }[]; verdicts: Record<string, string>; watchlist: string[]; seen: Record<string, string>; onAck: (m: Record<string, string>) => void }) {
  const first = Object.keys(seen).length === 0;
  const items: { key: string; sym: string; text: string; tone: 'bull' | 'bear' }[] = [];
  for (const p of plans) {
    const now = verdicts[p.key] ?? 'WATCH';
    const before = seen[p.key];
    if (!first && now === 'BUY_SETUP' && before !== 'BUY_SETUP') items.push({ key: p.key, sym: p.sym, text: 'is a new BUY SETUP', tone: 'bull' });
    else if (!first && before === 'BUY_SETUP' && now !== 'BUY_SETUP') items.push({ key: p.key, sym: p.sym, text: `is no longer a buy setup (${now.replace('_', ' ').toLowerCase()})`, tone: 'bear' });
    const newsFail = p.gates.find((g) => g.id === 'news' && g.status === 'FAIL');
    if (watchlist.includes(p.key) && newsFail) items.push({ key: p.key, sym: p.sym, text: `high-risk news: ${newsFail.reason}`, tone: 'bear' });
  }
  if (items.length === 0 && !first) return null;
  return (
    <Card>
      <SectionTitle aside={<button className="min-h-11 underline" onClick={() => onAck(verdicts)}>{first ? 'Start tracking changes' : 'Mark all seen'}</button>}>What changed</SectionTitle>
      {items.length === 0 ? (
        <p className="text-sm text-muted">Alerts appear here when a stock becomes or stops being a buy setup, or a starred stock gets high-risk news. Nothing is pushed to your phone.</p>
      ) : (
        <ul className="space-y-1 text-sm">
          {items.map((a) => (
            <li key={a.key + a.text} className="flex gap-2"><span aria-hidden className={a.tone === 'bull' ? 'text-bull' : 'text-bear'}>{a.tone === 'bull' ? '▲' : '▼'}</span><span><Link to="/stock/$key" params={{ key: a.key }} className="font-semibold hover:underline">{a.sym}</Link> {a.text}</span></li>
          ))}
        </ul>
      )}
    </Card>
  );
}

/** Starred stocks with live price and change vs the previous session (falls back to the last two closes). */
function WatchGrid({ rows }: { rows: SnapshotRow[] }) {
  const market = useMarket();
  const live = useLiveQuotes(rows.map((r) => r.key), market.tokenValid);
  const m = new Map((live.data?.quotes ?? []).map((q) => [q.key, q]));
  return (
    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
      {rows.map((r) => {
        const q = m.get(r.key);
        return (
          <Link key={r.key} to="/stock/$key" params={{ key: r.key }} className="flex items-center justify-between gap-2 rounded-xl border border-line bg-surface p-3 hover:bg-surface2">
            <div className="min-w-0"><div className="font-semibold">{r.sym}</div><div className="truncate text-xs text-muted">{BAND_LABEL[r.band]} · {r.score}/7</div></div>
            <div className="num text-right"><div>{rupees(q?.ltp ?? r.close)}</div><Change quote={q?.change != null ? q : undefined} row={r} className="block text-xs" /></div>
          </Link>
        );
      })}
    </div>
  );
}

export function Desk() {
  const snap = useSnapshot();
  const settings = useUI((s) => s.settings);
  const watchlist = useUI((s) => s.watchlist);
  const seen = useUI((s) => s.seen);
  const setSeen = useUI((s) => s.setSeen);
  const d = snap.data;

  const view = useMemo(() => {
    if (!d?.plans) return null;
    const vOf = (p: TradePlan) => effectiveVerdict(p, settings.userChecksEvents);
    const buys = d.plans.filter((p) => vOf(p) === 'BUY_SETUP').sort((a, b) => b.rank - a.rank);
    const watch = d.plans.filter((p) => vOf(p) === 'WATCH').sort((a, b) => b.rank - a.rank);
    const verdicts: Record<string, string> = Object.fromEntries(d.plans.map((p) => [p.key, vOf(p)]));
    const alloc = allocate(buys, [], { ...DEFAULT_ALLOC, capital: settings.capital, riskPct: settings.riskPct, maxPositionPct: settings.maxPositionPct });
    // What stops the WATCH list from becoming BUY: count failing / unverified gates, most common first.
    const blockers = new Map<string, number>();
    for (const p of watch) for (const g of p.gates) if (g.status !== 'PASS' && g.id !== 'adv') blockers.set(g.label, (blockers.get(g.label) ?? 0) + 1);
    const odds = rankByEdge(d.plans.filter((p) => vOf(p) !== 'NO_TRADE'), d.evidence?.pooled, vOf).slice(0, 10);
    return { verdicts, buys, watch, alloc, odds, blockers: [...blockers.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4) };
  }, [d, settings]);

  if (snap.isLoading) return <div className="space-y-4"><Skeleton className="h-28" /><Skeleton className="h-24" /><Skeleton className="h-64" /></div>;
  if (snap.isError) {
    const code = snap.error instanceof ApiError ? snap.error.code : 'network';
    if (code === 'no_snapshot')
      return (
        <div className="space-y-4">
          <IndexTiles />
          <Empty title="No scanner data yet" action={<button className="min-h-11 rounded-xl border border-line px-4 text-sm font-semibold" onClick={() => snap.refetch()}>Check again</button>}>
            The daily snapshot has not been published. Run the "Daily snapshot" GitHub Action once. The most liquid stocks appear within minutes.
          </Empty>
        </div>
      );
    return <ErrorBlock code={code} onRetry={() => snap.refetch()} />;
  }
  const regime = d!.regime ? REGIME[d!.regime.regime] : null;
  const strong = d!.rows.filter((r) => r.band === 'STRONG_BULLISH').length;
  const above = Math.round((100 * d!.rows.filter((r) => r.cloud === 'ABOVE').length) / Math.max(1, d!.rows.length));
  const watched = d!.rows.filter((r) => watchlist.includes(r.key));

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Today's Desk</h1>
          <p className="text-sm text-muted">Signals from the {d!.rows[0]?.date} close · snapshot {ago(d!.asof)} · {d!.rows.length} stocks scanned</p>
        </div>
        {!d!.complete && <Chip tone="warn">◐ Partial snapshot {d!.progress.done}/{d!.progress.total}</Chip>}
      </div>

      {regime && d!.regime ? (
        <Card className={regime.tone === 'bull' ? 'border-bull/40' : regime.tone === 'bear' ? 'border-bear/40' : 'border-warn/40'}>
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div>
              <div className="label">Market regime</div>
              <div className={`mt-1 flex items-center gap-2 text-3xl font-bold tracking-tight ${regime.tone === 'bull' ? 'text-bull' : regime.tone === 'bear' ? 'text-bear' : 'text-warn'}`}>
                <span aria-hidden>{regime.icon}</span>{regime.label}
              </div>
              <p className="mt-1 text-sm text-muted">{regime.text} Score {d!.regime.score} of ±{d!.regime.maxScore}.</p>
            </div>
            <div className="grid grid-cols-3 gap-5">
              <Stat label="Above cloud" value={`${above}%`} />
              <Stat label="Strong bullish" value={strong} />
              <Stat label="Scanned" value={d!.rows.length} />
            </div>
          </div>
          <details className="mt-3">
            <summary className="cursor-pointer text-sm text-muted">Why this regime</summary>
            <ul className="mt-2 grid gap-1 text-sm sm:grid-cols-2">
              {d!.regime.reasons.map((r) => (
                <li key={r.label} className="flex gap-2"><span className={`w-8 shrink-0 text-right font-semibold ${r.points > 0 ? 'text-bull' : r.points < 0 ? 'text-bear' : 'text-muted'}`}>{r.points > 0 ? '+' : ''}{r.points}</span><span><b className="font-medium">{r.label}</b> <span className="text-muted">{r.detail}</span></span></li>
              ))}
            </ul>
          </details>
        </Card>
      ) : (
        <Card><p className="text-sm text-muted">Market regime appears when the first full snapshot completes.</p></Card>
      )}

      <IndexTiles />

      {view && <Alerts plans={d!.plans ?? []} verdicts={view.verdicts} watchlist={watchlist} seen={seen} onAck={setSeen} />}

      <section>
        <SectionTitle aside={view ? `${view.buys.length} qualifying` : undefined}>Buy setups</SectionTitle>
        {!view ? (
          <Empty title="Trade plans are being computed">They arrive with the first complete snapshot run.</Empty>
        ) : view.buys.length === 0 ? (
          <Empty title="No qualifying trade today">
            Gates were not loosened to manufacture ideas. {view.watch.length} stock{view.watch.length === 1 ? ' is' : 's are'} on watch.
            {view.blockers.length > 0 && <> Most common blockers: {view.blockers.map(([l, n]) => `${l} (${n})`).join('; ')}.</>}
          </Empty>
        ) : (
          <div className="grid gap-4 lg:grid-cols-2">{view.buys.slice(0, 10).map((p) => <PlanCard key={p.key} plan={p} evidence={d!.evidence?.pooled} compact />)}</div>
        )}
      </section>

      {view && view.odds.length > 0 && (
        <Card>
          <SectionTitle aside="buy setups first, then by expected net return">Best odds</SectionTitle>
          <div className="overflow-x-auto">
            <table className="num w-full min-w-[600px] text-sm">
              <thead><tr className="label text-left"><th className="py-1">Stock</th><th>Verdict</th><th title="Share of similar past signals that reached +5% before the stop">Hit +5% first</th><th>Avg net / trade</th><th>Net R:R</th><th>Evidence</th><th>Relevance</th></tr></thead>
              <tbody>
                {view.odds.map((p) => (
                  <tr key={p.key} className="border-t border-line">
                    <td className="py-2 font-semibold"><Link to="/stock/$key" params={{ key: p.key }} className="hover:underline">{p.sym}</Link></td>
                    <td><VerdictChip v={view.verdicts[p.key] as TradePlan['verdict']} /></td>
                    <td>{p.edge.pT1 === null ? '—' : `${(p.edge.pT1 * 100).toFixed(0)}%`}</td>
                    <td className={(p.edge.evPct ?? 0) > 0 ? 'text-bull' : 'text-bear'}>{pct(p.edge.evPct)}</td>
                    <td>{p.rrNet.toFixed(2)}</td>
                    <td className="text-xs text-muted">{p.edge.nStock} own · {p.edge.confidence.toLowerCase()}</td>
                    <td>{p.rank}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-muted">Historical frequencies for the desk's exact rule (each stock's own record blended with all stocks'), net of charges. They describe the past, not a guarantee. A WATCH stays a WATCH until its blockers clear.</p>
        </Card>
      )}

      {view && view.alloc.lines.length > 0 && (
        <Card>
          <SectionTitle aside={`capital ${lakhCrore(settings.capital)} · cash reserve 10% · open risk ${view.alloc.openRiskPct.toFixed(2)}% of 3% cap`}>Allocation</SectionTitle>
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
          <p className="mt-2 text-xs text-muted">Net of charges. Sector limits are not applied (sector is not in Upstox's instrument master). {view.alloc.skipped.length > 0 && `${view.alloc.skipped.length} skipped by portfolio limits.`}</p>
        </Card>
      )}

      {view && view.watch.length > 0 && (
        <section>
          <SectionTitle aside="not tradable yet: see the blockers">On watch</SectionTitle>
          <div className="grid gap-4 lg:grid-cols-2">{view.watch.slice(0, 6).map((p) => <PlanCard key={p.key} plan={p} evidence={d!.evidence?.pooled} compact />)}</div>
        </section>
      )}

      <section>
        <SectionTitle aside={<Link to="/scanner" className="underline">Open scanner</Link>}>Watchlist</SectionTitle>
        {watched.length === 0 ? <Empty title="Nothing starred yet">Star stocks in the scanner to track them here.</Empty> : (
          <WatchGrid rows={watched} />
        )}
      </section>
    </div>
  );
}
