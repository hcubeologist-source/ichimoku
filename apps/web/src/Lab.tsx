import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { DEFAULT_ICHIMOKU, DEFAULT_SIM, backtestProfile, dropPartial, evidenceOf, type Evidence, type Trade } from '@ichimoku/core';
import { ApiError, ERROR_TEXT } from './api';
import { candlesQuery, useSnapshot } from './data';
import { pct } from './format';
import { EvidenceLine } from './PlanCard';
import { useUI } from './store';
import { Button, Card, Empty, SectionTitle } from './ui';

type Mode = 'displaced' | 'current';
interface Params {
  minScore: number;
  targetPct: number;
  maxHold: number;
  maxExtPct: number;
  slippagePct: number;
  /** Skip setups whose tightest valid stop is further than this (the desk's plan refuses them). 0 = no cap. */
  maxStopPct: number;
}
const DEFAULTS: Params = { minScore: 4, targetPct: 5, maxHold: 10, maxExtPct: 6, slippagePct: 0.1, maxStopPct: 3.5 };
interface Result {
  mode: Mode;
  trades: (Trade & { sym: string })[];
  ev: Evidence;
}

function run(candles: Parameters<typeof backtestProfile>[0], p: Params, mode: Mode) {
  const probes = [...new Set([p.targetPct, p.targetPct + 1, p.targetPct + 2])];
  return backtestProfile(candles, { ...DEFAULT_SIM, targetsPct: probes, exitTargetPct: p.targetPct, maxHold: p.maxHold, slippagePct: p.slippagePct }, p.minScore, { ...DEFAULT_ICHIMOKU, cloudMode: mode }, p.maxExtPct / 100, p.maxStopPct > 0 ? p.maxStopPct : Infinity);
}

/**
 * Cumulative net return at a FIXED size per trade (sum of net %), in entry order, as an inline SVG. Not compounded:
 * signals from many stocks overlap in time, and compounding them one after another would wildly exaggerate.
 */
function Equity({ results }: { results: Result[] }) {
  const series = results.map((r) => {
    const t = [...r.trades].sort((a, b) => (a.entryDate < b.entryDate ? -1 : 1));
    let eq = 0;
    return [0, ...t.map((x) => (eq += x.netPct))];
  });
  const all = series.flat();
  if (all.length < 3) return null;
  const lo = Math.min(...all);
  const hi = Math.max(...all);
  const W = 600;
  const H = 180;
  const path = (s: number[]) => s.map((v, i) => `${i ? 'L' : 'M'}${((i / Math.max(1, s.length - 1)) * W).toFixed(1)},${(H - ((v - lo) / (hi - lo || 1)) * H).toFixed(1)}`).join('');
  const colors = ['var(--accent)', 'var(--warn)'];
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-44 w-full" role="img" aria-label="Cumulative net return per trade at a fixed size">
        <line x1="0" x2={W} y1={H - ((0 - lo) / (hi - lo || 1)) * H} y2={H - ((0 - lo) / (hi - lo || 1)) * H} stroke="var(--line)" strokeDasharray="4 4" />
        {series.map((s, i) => <path key={i} d={path(s)} fill="none" stroke={colors[i]} strokeWidth="2" />)}
      </svg>
      <figcaption className="mt-1 flex flex-wrap gap-4 text-xs text-muted">
        {results.map((r, i) => <span key={r.mode}><span style={{ color: colors[i] }}>━</span> {r.mode === 'displaced' ? 'Standard cloud' : 'Same-day cloud'}: {pct(series[i]!.at(-1)!, 1)} total</span>)}
        <span>Sum of net % per trade at a fixed size, after costs (hypothetical, not compounded).</span>
      </figcaption>
    </figure>
  );
}

function Num({ label, value, onChange, step, min, max, suffix }: { label: string; value: number; onChange: (n: number) => void; step: number; min: number; max: number; suffix?: string }) {
  return (
    <label className="block text-sm">
      <span className="font-medium">{label}</span>
      <span className="mt-1 flex items-center gap-1">
        <input type="number" value={value} step={step} min={min} max={max} onChange={(e) => Number.isFinite(e.target.valueAsNumber) && onChange(Math.min(max, Math.max(min, e.target.valueAsNumber)))} className="num min-h-11 w-24 rounded-xl border border-line bg-surface2 px-2" />
        {suffix && <span className="text-xs text-muted">{suffix}</span>}
      </span>
    </label>
  );
}

export function Lab() {
  const snap = useSnapshot();
  const qc = useQueryClient();
  const watchlist = useUI((s) => s.watchlist);
  const [p, setP] = useState<Params>(DEFAULTS);
  const [scope, setScope] = useState<'stock' | 'watchlist' | 'plans' | 'liquid'>('plans');
  const [sym, setSym] = useState('');
  const [compare, setCompare] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [results, setResults] = useState<Result[] | null>(null);
  const rows = snap.data?.rows ?? [];

  const universe = (): { key: string; sym: string }[] => {
    if (scope === 'stock') {
      const s = sym.trim().toUpperCase();
      const r = rows.find((x) => x.sym === s) ?? rows.find((x) => x.sym.startsWith(s));
      return r ? [{ key: r.key, sym: r.sym }] : [];
    }
    if (scope === 'watchlist') return rows.filter((r) => watchlist.includes(r.key)).slice(0, 25).map((r) => ({ key: r.key, sym: r.sym }));
    if (scope === 'plans') return (snap.data?.plans ?? []).slice().sort((a, b) => b.rank - a.rank).slice(0, 25).map((x) => ({ key: x.key, sym: x.sym }));
    return rows.slice().sort((a, b) => b.turnoverCr - a.turnoverCr).slice(0, 25).map((r) => ({ key: r.key, sym: r.sym }));
  };

  const go = async () => {
    const u = universe();
    if (!u.length) return setErr(scope === 'stock' ? 'Pick a stock from the scanner list.' : 'Nothing in this basket yet.');
    setErr(null);
    setResults(null);
    const modes: Mode[] = compare ? ['displaced', 'current'] : ['displaced'];
    const acc: Record<Mode, (Trade & { sym: string })[]> = { displaced: [], current: [] };
    let failed = 0;
    // 5 downloads at a time (each is one edge-cached call); the backtest itself runs as each stock arrives.
    let next = 0;
    let loaded = 0;
    let fatal: string | null = null;
    const worker = async () => {
      while (next < u.length && !fatal) {
        const s = u[next++]!;
        try {
          const d = await qc.fetchQuery(candlesQuery(s.key, 1500));
          const c = dropPartial(d.candles, Date.now());
          for (const m of modes) for (const t of run(c, p, m)) acc[m].push({ ...t, sym: s.sym });
        } catch (e) {
          failed++;
          if (e instanceof ApiError && (e.code === 'token_invalid' || e.code === 'no_credentials')) fatal = ERROR_TEXT[e.code] ?? e.code;
        }
        loaded++;
        setBusy(`${loaded}/${u.length} stocks`);
        await new Promise((r) => setTimeout(r, 0)); // keep the page responsive
      }
    };
    await Promise.all(Array.from({ length: Math.min(5, u.length) }, worker));
    if (fatal) {
      setErr(fatal);
      setBusy(null);
      return;
    }
    setBusy(null);
    if (failed) setErr(`${failed} of ${u.length} stocks could not be loaded and were left out.`);
    setResults(modes.map((m) => ({ mode: m, trades: acc[m], ev: evidenceOf(acc[m]) })));
  };

  const t1 = p.targetPct;
  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">Strategy lab</h1>
        <p className="text-sm text-muted">Backtest the desk's exact entry, stop and exit rules on real daily history (about 4 years). Signals use completed closes; entry is the next open plus slippage; a stop and a target on the same bar count as the stop; full Indian delivery charges are included.</p>
      </div>

      <Card>
        <SectionTitle aside={snap.data?.evidence ? 'from the last pipeline run, all scanned stocks' : undefined}>Live evidence behind every Trade Plan</SectionTitle>
        <EvidenceLine e={snap.data?.evidence?.pooled} />
      </Card>

      <Card>
        <SectionTitle>Run a backtest</SectionTitle>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Basket">
          {([['plans', "Today's plan candidates"], ['watchlist', 'Watchlist'], ['liquid', '25 most traded'], ['stock', 'One stock']] as const).map(([k, l]) => (
            <button key={k} aria-pressed={scope === k} onClick={() => setScope(k)} className={`min-h-11 rounded-xl border px-3 text-sm ${scope === k ? 'border-fg bg-fg text-bg' : 'border-line'}`}>{l}</button>
          ))}
        </div>
        {scope === 'stock' && (
          <div className="mt-3">
            <input list="lab-syms" value={sym} onChange={(e) => setSym(e.target.value)} placeholder="Symbol, e.g. DRREDDY" aria-label="Stock symbol" className="min-h-11 w-full rounded-xl border border-line bg-transparent px-3 uppercase sm:w-64" />
            <datalist id="lab-syms">{rows.slice(0, 3000).map((r) => <option key={r.key} value={r.sym}>{r.name}</option>)}</datalist>
          </div>
        )}
        <div className="mt-4 grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6">
          <Num label="Min Ichimoku score" value={p.minScore} step={0.5} min={2} max={7} onChange={(minScore) => setP({ ...p, minScore })} />
          <Num label="Target" value={p.targetPct} step={0.5} min={1} max={20} suffix="%" onChange={(targetPct) => setP({ ...p, targetPct })} />
          <Num label="Time stop" value={p.maxHold} step={1} min={2} max={40} suffix="sessions" onChange={(maxHold) => setP({ ...p, maxHold })} />
          <Num label="Max above Kijun" value={p.maxExtPct} step={0.5} min={0.5} max={20} suffix="%" onChange={(maxExtPct) => setP({ ...p, maxExtPct })} />
          <Num label="Slippage each way" value={p.slippagePct} step={0.05} min={0} max={1} suffix="%" onChange={(slippagePct) => setP({ ...p, slippagePct })} />
          <Num label="Stop cap (0 = off)" value={p.maxStopPct} step={0.5} min={0} max={15} suffix="%" onChange={(maxStopPct) => setP({ ...p, maxStopPct })} />
        </div>
        <label className="mt-4 flex min-h-11 cursor-pointer items-center gap-3 text-sm">
          <input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} className="size-5" />
          Compare the standard (displaced) cloud with the same-day cloud
        </label>
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button variant="solid" onClick={go} disabled={!!busy || !snap.data}>{busy ? 'Running…' : 'Run backtest'}</Button>
          <Button onClick={() => setP(DEFAULTS)}>Desk defaults</Button>
          {busy && <span role="status" className="text-sm text-muted">Loading {busy}</span>}
        </div>
        {err && <p className="mt-2 text-sm text-warn">⚠ {err}</p>}
        {!snap.data && <p className="mt-2 text-xs text-muted">Needs the daily snapshot (stock list) first.</p>}
      </Card>

      {results && (
        results.every((r) => r.trades.length === 0) ? <Empty title="No trades">No signal matched these rules in the history loaded. That is a result, not an error: try a wider basket or looser score.</Empty> : (
          <>
            <Card>
              <SectionTitle aside={`${results[0]!.trades.length ? new Set(results[0]!.trades.map((t) => t.sym)).size : 0} stocks with signals`}>Results</SectionTitle>
              <div className="overflow-x-auto">
                <table className="num w-full min-w-[620px] text-sm">
                  <thead><tr className="label text-left"><th className="py-1">Cloud</th><th>Trades</th><th>Win rate</th><th>Hit +{t1}% first</th><th>Median days</th><th>Net / trade</th><th>Profit factor</th><th>Avg drawdown</th><th>Out-of-sample</th></tr></thead>
                  <tbody>
                    {results.map((r) => {
                      const a = r.ev.all;
                      return (
                        <tr key={r.mode} className="border-t border-line">
                          <td className="py-2 font-semibold">{r.mode === 'displaced' ? 'Standard' : 'Same-day'}</td>
                          <td>{a.n}{!r.ev.sufficient && <span className="text-warn"> (few)</span>}</td>
                          <td>{(a.winRate * 100).toFixed(0)}%</td>
                          <td>{((a.hit[t1] ?? 0) * 100).toFixed(0)}%</td>
                          <td>{a.medianDaysToT1 ?? '—'}</td>
                          <td className={a.expectancyPct > 0 ? 'text-bull' : 'text-bear'}>{pct(a.expectancyPct)}</td>
                          <td>{a.profitFactor === null ? '∞' : a.profitFactor.toFixed(2)}</td>
                          <td>{pct(a.avgMaePct, 1)}</td>
                          <td className={r.ev.outOfSample.expectancyPct > 0 ? 'text-bull' : 'text-bear'}>{r.ev.outOfSample.n ? `${pct(r.ev.outOfSample.expectancyPct)} (${r.ev.outOfSample.n})` : '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
              <p className="mt-2 text-xs text-muted">Out-of-sample = the most recent 30% of signals, kept apart. Fewer than 30 trades is too few to trust. Past results do not guarantee future ones.</p>
              <div className="mt-4"><Equity results={results} /></div>
            </Card>
            <Card>
              <SectionTitle aside="latest 60, standard cloud">Trades</SectionTitle>
              <div className="overflow-x-auto">
                <table className="num w-full min-w-[620px] text-sm">
                  <thead><tr className="label text-left"><th className="py-1">Stock</th><th>Signal</th><th>Entry</th><th>Stop</th><th>Exit</th><th>Why</th><th>Days</th><th>Net</th><th>R</th></tr></thead>
                  <tbody>
                    {[...results[0]!.trades].sort((a, b) => (a.entryDate < b.entryDate ? 1 : -1)).slice(0, 60).map((t, i) => (
                      <tr key={i} className="border-t border-line">
                        <td className="py-1.5 font-semibold">{t.sym}</td><td>{t.signalDate}</td><td>{t.entry.toFixed(2)}</td><td>{t.stop.toFixed(2)}</td><td>{t.exit.toFixed(2)}</td>
                        <td className="text-xs">{t.reason.replace('_', ' ').toLowerCase()}</td><td>{t.days}</td>
                        <td className={t.netPct > 0 ? 'text-bull' : 'text-bear'}>{pct(t.netPct)}</td><td>{t.rMultiple.toFixed(2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
          </>
        )
      )}
      <p className="text-xs text-muted">The daily pipeline runs the default rules over every scanned stock to produce the evidence on each plan. Changing parameters here does not change the Desk. <Link to="/settings" className="underline">Settings</Link></p>
    </div>
  );
}
