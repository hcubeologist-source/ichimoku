import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQueries } from '@tanstack/react-query';
import { closePaper, evaluatePaper, istDate, paperPnl, paperStats, type PaperTrade } from '@ichimoku/core';
import { Change } from './components';
import { candlesQuery, useLiveQuotes, useMarket } from './data';
import { lakhCrore, pct, rupees, rupees0 } from './format';
import { usePaper } from './paperStore';
import { useUI } from './store';
import { Button, Card, Chip, Empty, SectionTitle, Stat } from './ui';

const STATUS = { PENDING: { tone: 'warn', label: '◐ Pending trigger' }, OPEN: { tone: 'accent', label: '● Open' }, CLOSED: { tone: 'muted', label: '■ Closed' }, CANCELLED: { tone: 'muted', label: '✖ Cancelled' } } as const;
const REASON: Record<string, string> = { T1: 'Target 1', T2: 'Target 2', STOP: 'Stop loss', GAP_STOP: 'Gap through stop', BREAKEVEN: 'Stop at cost', TIME: 'Time stop', MANUAL: 'Closed by you' };

/** Re-evaluates every active paper trade against fresh daily candles (incl. today's live bar for touches). */
function useEvaluate(trades: PaperTrade[]) {
  const replaceMany = usePaper((s) => s.replaceMany);
  const active = trades.filter((t) => t.status === 'OPEN' || t.status === 'PENDING');
  const keys = [...new Set(active.map((t) => t.key))];
  const qs = useQueries({ queries: keys.map((k) => ({ ...candlesQuery(k), refetchInterval: 5 * 60_000 })) });
  const sig = qs.map((q) => q.dataUpdatedAt).join(',');
  const last = useRef('');
  useEffect(() => {
    const byKey = new Map(keys.map((k, i) => [k, qs[i]?.data]));
    const changed: PaperTrade[] = [];
    for (const t of active) {
      const d = byKey.get(t.key);
      if (!d) continue;
      const e = evaluatePaper(t, d.candles, { partialDate: d.partialLast ? d.candles.at(-1)?.date : undefined });
      if (JSON.stringify(e) !== JSON.stringify(t)) changed.push(e);
    }
    const s = JSON.stringify(changed.map((c) => c.id + c.status + c.legs.length));
    if (changed.length && s !== last.current) {
      last.current = s;
      replaceMany(changed);
    }
  }, [sig, active.length]);
  return { loading: qs.some((q) => q.isLoading), failed: qs.filter((q) => q.isError).length };
}

function download(name: string, text: string, type: string) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function toCsv(trades: PaperTrade[]) {
  const head = ['symbol', 'status', 'kind', 'verdict_at_open', 'created', 'fill_date', 'fill_price', 'qty', 'stop', 't1', 't2', 'exits', 'net_rs', 'net_pct', 'r_multiple', 'note'];
  const rows = trades.map((t) => {
    const p = paperPnl(t);
    return [t.sym, t.status, t.kind, t.verdictAtOpen ?? '', new Date(t.createdAt).toISOString(), t.fill?.date ?? '', t.fill?.price ?? '', t.qty, t.stop, t.t1, t.t2,
      t.legs.map((l) => `${l.date} ${l.reason} ${l.qty}@${l.price}`).join(' | '), p.net.toFixed(2), p.netPct.toFixed(2), p.r?.toFixed(2) ?? '', t.note];
  });
  return [head, ...rows].map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\n');
}

export function Portfolio() {
  const trades = usePaper((s) => s.trades);
  const { update, remove, setNote, importAll } = usePaper();
  const capital = useUI((s) => s.settings.capital);
  const market = useMarket();
  const ev = useEvaluate(trades);
  const active = trades.filter((t) => t.status === 'OPEN' || t.status === 'PENDING');
  const done = trades.filter((t) => t.status === 'CLOSED' || t.status === 'CANCELLED');
  const live = useLiveQuotes(active.map((t) => t.key), market.tokenValid && active.length > 0);
  const qmap = useMemo(() => new Map((live.data?.quotes ?? []).map((q) => [q.key, q])), [live.data]);
  const fileRef = useRef<HTMLInputElement>(null);
  const [msg, setMsg] = useState('');

  const stats = paperStats(trades);
  const byVerdict = (v: string) => paperStats(trades.filter((t) => (t.verdictAtOpen ?? 'BUY_SETUP') === v));
  const open = active.filter((t) => t.status === 'OPEN').map((t) => ({ t, p: paperPnl(t, qmap.get(t.key)?.ltp) }));
  const deployed = open.reduce((s, x) => s + (x.t.fill?.price ?? 0) * x.p.openQty, 0);
  const unreal = open.reduce((s, x) => s + x.p.net, 0);
  const openRisk = open.reduce((s, x) => s + Math.max(0, ((x.t.fill?.price ?? 0) - x.t.stopNow) * x.p.openQty), 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Paper portfolio</h1>
          <p className="text-sm text-muted">Simulated trades from Trade Plans: same rules as the backtest. Stored in this browser only. No orders reach Upstox.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button onClick={() => download(`paper-trades-${istDate(Date.now())}.csv`, toCsv(trades), 'text/csv')} disabled={!trades.length}>Export CSV</Button>
          <Button onClick={() => download(`paper-backup-${istDate(Date.now())}.json`, JSON.stringify(trades), 'application/json')} disabled={!trades.length}>Backup</Button>
          <Button onClick={() => fileRef.current?.click()}>Restore</Button>
          <input ref={fileRef} type="file" accept="application/json" className="hidden" onChange={async (e) => {
            const f = e.target.files?.[0];
            if (!f) return;
            try {
              const n = importAll(JSON.parse(await f.text()) as PaperTrade[]);
              setMsg(`Restored ${n} trades (duplicates skipped).`);
            } catch {
              setMsg('That file is not a paper-trade backup.');
            }
            e.target.value = '';
          }} />
        </div>
      </div>
      {msg && <p role="status" className="text-sm text-muted">{msg}</p>}

      <Card>
        <div className="grid grid-cols-2 gap-5 sm:grid-cols-3 lg:grid-cols-6">
          <Stat label="Open positions" value={open.length} sub={`${active.length - open.length} pending`} />
          <Stat label="Deployed" value={lakhCrore(deployed)} sub={`${((deployed / capital) * 100).toFixed(1)}% of capital`} />
          <Stat label="Open P&L (net)" value={rupees0(unreal)} tone={unreal > 0 ? 'bull' : unreal < 0 ? 'bear' : undefined} sub={`risk to stops ${rupees0(openRisk)}`} />
          <Stat label="Closed P&L (net)" value={rupees0(stats.net)} tone={stats.net > 0 ? 'bull' : stats.net < 0 ? 'bear' : undefined} sub={`${stats.closed} trades`} />
          <Stat label="Win rate" value={stats.closed ? `${(stats.winRate * 100).toFixed(0)}%` : '—'} sub={stats.avgR !== null ? `avg ${stats.avgR.toFixed(2)}R` : undefined} />
          <Stat label="Profit factor" value={!stats.closed ? "—" : stats.profitFactor === null ? "∞" : stats.profitFactor.toFixed(2)} sub={stats.closed ? `avg ${pct(stats.avgNetPct)}` : undefined} />
        </div>
        {stats.closed >= 4 && (
          <p className="mt-3 text-xs text-muted">BUY SETUP trades: {byVerdict('BUY_SETUP').closed} closed, win {(byVerdict('BUY_SETUP').winRate * 100).toFixed(0)}%, avg {pct(byVerdict('BUY_SETUP').avgNetPct)} · WATCH trades: {byVerdict('WATCH').closed} closed, win {(byVerdict('WATCH').winRate * 100).toFixed(0)}%, avg {pct(byVerdict('WATCH').avgNetPct)}. Fewer than 30 trades says little.</p>
        )}
      </Card>

      <section>
        <SectionTitle aside={ev.loading ? 'checking against latest candles…' : ev.failed ? `⚠ ${ev.failed} could not be refreshed` : 'checked against daily candles every 5 min'}>Active</SectionTitle>
        {active.length === 0 ? (
          <Empty title="No open paper trades" action={<Link to="/" className="inline-flex min-h-11 items-center rounded-xl border border-line px-4 text-sm font-semibold">Go to the Desk</Link>}>Open a Trade Plan and press "Paper trade" to simulate it.</Empty>
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            {active.map((t) => {
              const q = qmap.get(t.key);
              const p = paperPnl(t, q?.ltp);
              return (
                <Card key={t.id} className="!p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <Link to="/stock/$key" params={{ key: t.key }} className="text-lg font-semibold hover:underline">{t.sym}</Link>
                      <Chip tone={STATUS[t.status].tone}>{STATUS[t.status].label}</Chip>
                      {t.verdictAtOpen && t.verdictAtOpen !== 'BUY_SETUP' && <Chip tone="warn">{t.verdictAtOpen.replace('_', ' ')}</Chip>}
                    </div>
                    <span className="num text-sm">{q ? rupees(q.ltp) : '—'} {q?.change != null ? <Change quote={q} className="text-xs" /> : <span className="text-xs text-muted">{q ? 'live' : 'no live price'}</span>}</span>
                  </div>
                  <div className="num mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
                    <div><div className="label">{t.fill ? 'Filled' : 'Trigger'}</div>{t.fill ? `${rupees(t.fill.price)} · ${t.fill.date.slice(5)}` : rupees(t.trigger)}</div>
                    <div><div className="label">Qty</div>{t.status === 'OPEN' ? `${p.openQty} of ${t.qty}` : t.qty}</div>
                    <div><div className="label">Stop</div><span className="text-bear">{rupees(t.stopNow)}</span>{t.stopNow !== t.stop && <span className="text-xs text-muted"> (at cost)</span>}</div>
                    <div><div className="label">T1 / T2</div><span className="text-bull">{rupees(t.t1)} / {rupees(t.t2)}</span></div>
                  </div>
                  {t.status === 'OPEN' && (
                    <p className="num mt-2 text-sm">Net P&L <b className={p.net >= 0 ? 'text-bull' : 'text-bear'}>{rupees0(p.net)} ({pct(p.netPct)})</b>{p.r !== null && <> · {p.r.toFixed(2)}R</>}<span className="text-muted"> · after charges{t.legs.length ? ` · booked: ${t.legs.map((l) => `${l.qty}@${l.price} ${REASON[l.reason]}`).join(', ')}` : ''}</span></p>
                  )}
                  {t.status === 'PENDING' && <p className="mt-2 text-xs text-muted">Waiting for a trade above {rupees(t.trigger)} after {t.planAsOf}; cancelled if it opens above {rupees(t.ceiling)} or does not trigger within 3 sessions.</p>}
                  <div className="mt-3 flex flex-wrap gap-2">
                    {t.status === 'OPEN' && <Button disabled={!q} onClick={() => q && update(closePaper(t, q.ltp, istDate(Date.now())))}>Close at {q ? rupees(q.ltp) : 'live price'}</Button>}
                    {t.status === 'PENDING' && <Button onClick={() => update(closePaper(t, 0, istDate(Date.now())))}>Cancel order</Button>}
                  </div>
                  <Note t={t} onSave={setNote} />
                </Card>
              );
            })}
          </div>
        )}
      </section>

      <section>
        <SectionTitle aside={`${done.length} trades`}>Journal</SectionTitle>
        {done.length === 0 ? <Empty title="No closed trades yet">Closed and cancelled paper trades appear here with their exits, net result and your notes.</Empty> : (
          <div className="space-y-2">
            {done.map((t) => {
              const p = paperPnl(t);
              return (
                <details key={t.id} className="rounded-xl border border-line bg-surface p-3">
                  <summary className="flex cursor-pointer flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                    <b>{t.sym}</b>
                    <Chip tone={STATUS[t.status].tone}>{STATUS[t.status].label}</Chip>
                    <span className="text-muted">{t.fill ? `${t.fill.date} → ${t.legs.at(-1)?.date ?? ''}` : new Date(t.createdAt).toLocaleDateString('en-IN')}</span>
                    {t.fill && <span className={`num font-semibold ${p.net >= 0 ? 'text-bull' : 'text-bear'}`}>{rupees0(p.net)} · {pct(p.netPct)}{p.r !== null ? ` · ${p.r.toFixed(2)}R` : ''}</span>}
                    <span className="text-xs text-muted">{t.status === 'CANCELLED' ? t.closeReason : REASON[t.closeReason ?? ''] ?? ''}</span>
                  </summary>
                  <div className="mt-2 space-y-1 text-sm">
                    {t.fill && <p className="num">Bought {t.qty} at {rupees(t.fill.price)} on {t.fill.date} ({t.kind === 'MARKET' ? 'at market' : `trigger ${t.trigger}`}). {t.legs.map((l) => `Sold ${l.qty} at ${rupees(l.price)} on ${l.date} (${REASON[l.reason]})`).join('. ')}. Charges {rupees0(p.charges)}.</p>}
                    <Note t={t} onSave={setNote} />
                    <button className="min-h-11 text-xs text-muted underline" onClick={() => confirm(`Delete the ${t.sym} paper trade from the journal?`) && remove(t.id)}>Delete</button>
                  </div>
                </details>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}

function Note({ t, onSave }: { t: PaperTrade; onSave: (id: string, note: string) => void }) {
  const [v, setV] = useState(t.note);
  return (
    <label className="mt-2 block">
      <span className="sr-only">Journal note for {t.sym}</span>
      <textarea value={v} onChange={(e) => setV(e.target.value)} onBlur={() => v !== t.note && onSave(t.id, v)} rows={2} placeholder="Journal: why you took it, what you saw, what you learned…" className="w-full rounded-xl border border-line bg-surface2 p-2 text-sm" />
    </label>
  );
}
