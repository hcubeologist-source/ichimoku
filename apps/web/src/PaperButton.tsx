import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { effectiveVerdict, istDate, newPaperTrade, sizePlan, type TradePlan } from '@ichimoku/core';
import { useLiveQuotes, useMarket } from './data';
import { rupees, rupees0 } from './format';
import { usePaper } from './paperStore';
import { useUI } from './store';
import { Button } from './ui';

/** Simulated order from a Trade Plan. Never touches Upstox: paper only. */
export function PaperButton({ plan }: { plan: TradePlan }) {
  const [open, setOpen] = useState(false);
  const has = usePaper((s) => s.trades.some((t) => t.key === plan.key && (t.status === 'OPEN' || t.status === 'PENDING')));
  if (has) return <Link to="/portfolio" className="inline-flex min-h-11 items-center rounded-xl border border-line px-4 text-sm font-semibold hover:bg-surface2">📄 In paper portfolio</Link>;
  return (
    <>
      <Button onClick={() => setOpen(true)}>📄 Paper trade</Button>
      {open && <PaperDialog plan={plan} onClose={() => setOpen(false)} />}
    </>
  );
}

function PaperDialog({ plan, onClose }: { plan: TradePlan; onClose: () => void }) {
  const s = useUI((x) => x.settings);
  const add = usePaper((x) => x.add);
  const market = useMarket();
  const live = useLiveQuotes([plan.key], market.tokenValid);
  const q = live.data?.quotes.find((x) => x.key === plan.key);
  const size = sizePlan(plan, { capital: s.capital, riskPct: s.riskPct, maxPositionPct: s.maxPositionPct });
  const [qty, setQty] = useState(Math.max(1, size.qty));
  const canMarket = market.open && !!q && q.ltp > plan.stop;
  const [mode, setMode] = useState<'TRIGGER' | 'MARKET'>('TRIGGER');
  const verdict = effectiveVerdict(plan, s.userChecksEvents);

  const submit = () => {
    const order = { key: plan.key, sym: plan.sym, planAsOf: plan.asOf, trigger: plan.entry.trigger, ceiling: plan.entry.ceiling, stop: plan.stop, t1: plan.targets.t1, t2: plan.targets.t2, qty, holdSessions: plan.holdSessions, verdict };
    add(newPaperTrade(order, Date.now(), mode === 'MARKET' && q ? { price: q.ltp, date: istDate(Date.now()) } : undefined));
    onClose();
  };

  return (
    <div role="dialog" aria-modal="true" aria-label={`Paper trade ${plan.sym}`} className="fixed inset-0 z-40 flex items-end bg-black/60 sm:items-center sm:justify-center" onClick={onClose}>
      <div className="w-full max-w-md rounded-t-2xl border border-line bg-surface p-5 sm:rounded-2xl" onClick={(e) => e.stopPropagation()}>
        <h3 className="text-lg font-semibold">Paper trade {plan.sym}</h3>
        <p className="mt-1 text-xs text-muted">Simulated only: nothing is sent to Upstox. Fills and exits follow the same rules as the backtest (0.1% slippage, full charges, stop first on an ambiguous bar).</p>
        {verdict !== 'BUY_SETUP' && <p className="mt-2 rounded-xl border border-warn/40 bg-warn/10 p-2 text-xs text-warn">This plan is {verdict.replace('_', ' ')}, not a buy setup. Paper trading it is fine for learning; it will be tagged.</p>}
        <fieldset className="mt-4 space-y-2">
          <legend className="label mb-1">Order</legend>
          <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border border-line p-3 text-sm">
            <input type="radio" name="m" checked={mode === 'TRIGGER'} onChange={() => setMode('TRIGGER')} className="mt-1" />
            <span><b>Trigger order</b> above {rupees(plan.entry.trigger)}, not above {rupees(plan.entry.ceiling)}<span className="block text-xs text-muted">Fills on the first session after {plan.asOf} that trades through the trigger; expires after 3 sessions.</span></span>
          </label>
          <label className={`flex min-h-11 items-start gap-3 rounded-xl border border-line p-3 text-sm ${canMarket ? 'cursor-pointer' : 'opacity-50'}`}>
            <input type="radio" name="m" disabled={!canMarket} checked={mode === 'MARKET'} onChange={() => setMode('MARKET')} className="mt-1" />
            <span><b>Buy now</b> at the live price {q ? rupees(q.ltp) : ''}<span className="block text-xs text-muted">{canMarket ? 'Exits are checked from the next session.' : 'Needs an open market and a live price.'}</span></span>
          </label>
        </fieldset>
        <label className="mt-4 block text-sm font-medium">Quantity
          <input type="number" min={1} step={1} value={qty} onChange={(e) => Number.isFinite(e.target.valueAsNumber) && setQty(Math.max(1, Math.floor(e.target.valueAsNumber)))} className="num mt-1 min-h-11 w-full rounded-xl border border-line bg-surface2 px-3" />
          <span className="mt-1 block text-xs text-muted">Plan size for your capital: {size.qty} shares ({rupees0(size.amount)}). Stop {rupees(plan.stop)} · T1 {rupees(plan.targets.t1)} (half) · T2 {rupees(plan.targets.t2)} · time stop {plan.holdSessions} sessions.</span>
        </label>
        <div className="mt-5 flex gap-2">
          <Button variant="solid" onClick={submit}>Place paper order</Button>
          <Button onClick={onClose}>Cancel</Button>
        </div>
      </div>
    </div>
  );
}
