import { Link } from '@tanstack/react-router';
import { edgeOf, effectiveVerdict, sizePlan, type Edge, type Evidence, type Gate, type TradePlan, type Verdict } from '@ichimoku/core';
import { useState } from 'react';
import { TradeDialog } from './trade';
import { useReadOnly } from './supabase';
import { lakhCrore, pct, rupees, rupees0 } from './format';
import { useUI } from './store';
import { Card, Chip, Stat } from './ui';

export const VERDICT: Record<Verdict, { label: string; tone: 'bull' | 'warn' | 'bear'; icon: string }> = {
  BUY_SETUP: { label: 'BUY SETUP', tone: 'bull', icon: '' },
  WATCH: { label: 'WATCH', tone: 'warn', icon: '' },
  NO_TRADE: { label: 'NO TRADE', tone: 'bear', icon: '' },
};
const G_ICON = { PASS: 'Pass', FAIL: 'Fail', UNKNOWN: 'Check' } as const;
const G_CLASS = { PASS: 'text-bull', FAIL: 'text-bear', UNKNOWN: 'text-warn' } as const;

export function VerdictChip({ v }: { v: Verdict }) {
  const x = VERDICT[v];
  return <Chip tone={x.tone}><span aria-hidden>{x.icon}</span>{x.label}</Chip>;
}

export function EvidenceLine({ e, stock }: { e: Evidence | null | undefined; stock?: TradePlan['stockEvidence'] }) {
  if (!e) return <p className="text-xs text-muted">Evidence not computed yet.</p>;
  const a = e.all;
  if (!e.sufficient) return <p className="text-xs text-warn">Insufficient evidence: {a.n} pooled trades (need 30). BUY SETUP is not allowed.</p>;
  return (
    <p className="num text-xs text-muted">
      {a.n} pooled trades · reached +5% before stop <b className="text-fg">{(a.hit[5]! * 100).toFixed(0)}%</b> · +6% {(a.hit[6]! * 100).toFixed(0)}% · +7% {(a.hit[7]! * 100).toFixed(0)}% · median {a.medianDaysToT1 ?? '—'} d to +5% · net expectancy{' '}
      <b className={a.expectancyPct > 0 ? 'text-bull' : 'text-bear'}>{pct(a.expectancyPct)}</b> after costs · avg drawdown {pct(a.avgMaePct, 1)}
      {e.outOfSample.n >= 10 && <> · out-of-sample ({e.outOfSample.n}) {pct(e.outOfSample.expectancyPct)}</>}
      {stock && stock.n > 0 && <> · this stock: {stock.n} trades, +5% hit {(stock.hit5 * 100).toFixed(0)}%</>}
    </p>
  );
}

/** Historical odds for this rule on this stock, shrunk toward the pooled record. A frequency, never a promise. */
export function OddsLine({ edge }: { edge: Edge }) {
  if (edge.pT1 === null) return null;
  const conf = { HIGH: 'text-fg', MEDIUM: 'text-fg', LOW: 'text-warn' }[edge.confidence];
  return (
    <p className="num text-xs text-muted">
      Odds: <b className={conf}>{(edge.pT1 * 100).toFixed(0)}%</b> of similar signals reached +5% before the stop · avg net <b className={(edge.evPct ?? 0) > 0 ? 'text-bull' : 'text-bear'}>{pct(edge.evPct)}</b> per trade
      {' '}({edge.basis === 'stock+pooled' ? `${edge.nStock} on this stock, blended with ${edge.nPooled.toLocaleString('en-IN')} pooled` : `${edge.nPooled.toLocaleString('en-IN')} pooled`}; {edge.confidence.toLowerCase()} confidence)
    </p>
  );
}

export function GateList({ gates }: { gates: Gate[] }) {
  return (
    <ul className="space-y-1 text-sm">
      {gates.map((g) => (
        <li key={g.id} className="flex gap-2">
          <span aria-label={g.status} className={`w-4 shrink-0 text-center font-bold ${G_CLASS[g.status]}`}>{G_ICON[g.status]}</span>
          <span><span className="font-medium">{g.label}.</span> <span className="text-muted">{g.reason}</span></span>
        </li>
      ))}
    </ul>
  );
}

const SEV = { HIGH: 'text-bear', WATCH: 'text-warn', INFO: 'text-muted' } as const;
const SEV_ICON = { HIGH: 'High', WATCH: 'Watch', INFO: 'Info' } as const;

export function Intel({ plan }: { plan: TradePlan }) {
  const items = plan.news?.items.slice(0, 6) ?? [];
  const evs = plan.events?.events.filter((e) => e.kind !== 'OTHER').slice(0, 4) ?? [];
  if (!plan.news && !plan.events) return <p className="text-xs text-muted">News and events are looked up only for stocks that pass every other gate.</p>;
  return (
    <div className="space-y-2">
      {plan.news?.ok === false && <p className="text-xs text-warn">News feed could not be read; not verified.</p>}
      {items.length > 0 && (
        <ul className="space-y-1 text-sm">
          {items.map((n) => (
            <li key={n.url + n.ts} className="flex gap-2">
              <span aria-label={n.severity} className={`w-4 shrink-0 text-center font-bold ${SEV[n.severity]}`}>{SEV_ICON[n.severity]}</span>
              <span><a href={n.url} target="_blank" rel="noopener noreferrer" className="hover:underline">{n.title}</a> <span className="text-xs text-muted">{n.source} · {new Date(n.ts).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}{n.why ? ` · ${n.why}` : ''}</span></span>
            </li>
          ))}
        </ul>
      )}
      {plan.news?.ok && items.length === 0 && <p className="text-xs text-muted">No headlines in the last 7 days.</p>}
      {evs.length > 0 && <p className="text-xs text-warn">Upcoming: {evs.map((e) => `${e.text} (${e.date})`).join('; ')}</p>}
    </div>
  );
}

export function PlanCard({ plan, evidence, compact = false }: { plan: TradePlan; evidence?: Evidence | null; compact?: boolean }) {
  const s = useUI((x) => x.settings);
  const verdict = effectiveVerdict(plan, s.userChecksEvents);
  const size = sizePlan(plan, { capital: s.capital, riskPct: s.riskPct, maxPositionPct: s.maxPositionPct });
  const failing = plan.gates.filter((g) => g.status === 'FAIL');
  const unknown = plan.gates.filter((g) => g.status === 'UNKNOWN' && (g.id === 'news' || g.id === 'events'));
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <Link to="/stock/$key" params={{ key: plan.key }} className="text-lg font-semibold hover:underline">{plan.sym}</Link>
            <VerdictChip v={verdict} />{verdict !== plan.verdict && <Chip tone="warn" title="You attested that you check results dates yourself">you verify results date</Chip>}
          </div>
          <p className="truncate text-xs text-muted">{plan.name} · as of {plan.asOf} close · relevance {plan.rank}</p>
        </div>
        <Stat label="Net R:R to T1" value={plan.rrNet.toFixed(2)} tone={plan.rrNet >= 1.5 ? 'bull' : 'bear'} />
      </div>

      <div className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <Stat label="Entry above" value={rupees(plan.entry.trigger)} sub={`do not chase > ${rupees(plan.entry.ceiling)}`} />
        <Stat label="Stop loss" value={rupees(plan.stop)} sub={`${plan.stopPct}% below`} tone="bear" />
        <Stat label="Target 1 · +5%" value={rupees(plan.targets.t1)} tone="bull" />
        <Stat label="Target 2 · +7%" value={rupees(plan.targets.t2)} sub={plan.targets.t3 ? `T3 ${rupees(plan.targets.t3)}` : undefined} tone="bull" />
      </div>

      <div className="mt-4 rounded-xl bg-surface2 p-3">
        <div className="label mb-1">Position for {lakhCrore(s.capital)} capital, {s.riskPct}% risk</div>
        {size.qty > 0 ? (
          <p className="num text-sm">
            <b>{size.qty}</b> shares · {rupees0(size.amount)} ({size.pctOfCapital}% of capital) · max loss at stop <b className="text-bear">{rupees0(size.stopLossRs)}</b> · net profit T1 <b className="text-bull">{rupees0(size.t1ProfitRs)}</b>, T2 <b className="text-bull">{rupees0(size.t2ProfitRs)}</b>
            <span className="text-muted"> · sized by {size.binding}</span>
          </p>
        ) : <p className="text-sm text-warn">No position fits the risk, position or liquidity limits.</p>}
        <p className="mt-1 text-xs text-muted">Exit on target or stop; time stop after {plan.holdSessions} sessions; after T1 move the stop to cost. Charges included.</p>
      </div>

      <div className="mt-3 space-y-1"><OddsLine edge={edgeOf(plan, evidence)} /><EvidenceLine e={evidence} stock={plan.stockEvidence} /></div>

      {compact ? (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {failing.map((g) => <Chip key={g.id} tone="bear">{g.label}</Chip>)}
          {unknown.length > 0 && <Chip tone="warn" title="News or event source unavailable or incomplete">? News/events unverified</Chip>}
        </div>
      ) : (
        <>
          <div className="mt-4"><div className="label mb-2">Gates</div><GateList gates={plan.gates} /></div>
          <div className="mt-4"><div className="label mb-2">News and events</div><Intel plan={plan} /></div>
        </>
      )}
      <PaperTrade plan={plan} />
    </Card>
  );
}

/** Opens a paper buy pre-filled with this plan's stop and first target. */
function PaperTrade({ plan }: { plan: TradePlan }) {
  const [open, setOpen] = useState(false);
  const readOnly = useReadOnly();
  if (readOnly) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      <button type="button" onClick={() => setOpen(true)} className="inline-flex min-h-9 items-center rounded-lg border border-line px-3 text-sm font-semibold hover:bg-surface2">Paper trade this</button>
      {open && <TradeDialog book="paper" onClose={() => setOpen(false)} initial={{ stock: { key: plan.key, sym: plan.sym, name: plan.name, ex: plan.key.startsWith('BSE') ? 'BSE' : 'NSE' }, side: 'buy', target: plan.targets.t1, stop: plan.stop }} />}
    </div>
  );
}
