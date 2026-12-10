/**
 * F&O desk: the ~200 stocks with NSE futures and options, split into long setups (bullish score) and short setups
 * (bearish score, tradable with short futures or puts). Every number comes from the same core functions as the Scanner
 * and the MCP (toBoardRow, priceView, foSetup), at the live price when the market is open.
 */
import { useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { displayScore, foSetup, hasHalfPoint, priceView, setupStrength, toBoardRow, type FoSetup, type FoSide, type Quote, type SnapshotRow } from '@ichimoku/core';
import { ApiError } from './api';
import { Change, ErrorBlock, FreshnessBadge, Star } from './components';
import { useLiveQuotes, useMarket, useSnapshot } from './data';
import { ago, rupees } from './format';

const GRID = 'sm:grid-cols-[1.4fr_1fr_0.7fr_0.9fr_0.8fr_0.5fr_0.5fr_1.1fr_1fr]';
const shortDate = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
const inr = (n: number) => `₹${Math.round(n).toLocaleString('en-IN')}`;

type Filter = 'confirmed' | 'fresh' | 'near';
const FILTERS: Record<Filter, { label: string; test: (r: SnapshotRow) => boolean }> = {
  confirmed: { label: 'Confirmed', test: (r) => Math.abs(r.conf) === 1 && Math.sign(r.conf) === Math.sign(r.score) },
  fresh: { label: 'Fresh ≤5d', test: (r) => r.age > 0 && r.age <= 5 },
  near: { label: 'Near Kijun (≤3%)', test: (r) => Math.abs(r.kijunPct) <= 3 },
};

/**
 * Min/max filters for every column. Values are the row's figures at the last close (the same ones the list is
 * ordered by); during the session the row shows live figures, which can differ slightly.
 */
interface RangeDef { label: string; unit: string; get: (x: Row) => number | null; step: number }
const RANGES = {
  score: { label: 'Score (strength, 0-7)', unit: '', get: (x) => Math.abs(displayScore(x.r.score)), step: 1 },
  price: { label: 'Price', unit: '₹', get: (x) => x.r.close, step: 10 },
  today: { label: 'Today', unit: '%', get: (x) => (x.r.prevClose ? ((x.r.close - x.r.prevClose) / x.r.prevClose) * 100 : null), step: 0.5 },
  move: { label: 'Expected move', unit: '%', get: (x) => x.f.upside, step: 0.5 },
  days: { label: 'Move within (sessions)', unit: 'd', get: (x) => x.f.days, step: 1 },
  risk: { label: 'Risk to stop', unit: '%', get: (x) => x.f.risk, step: 0.5 },
  rr: { label: 'Reward : risk', unit: '×', get: (x) => x.f.rr, step: 0.1 },
  win: { label: 'Win chance', unit: '%', get: (x) => (x.f.win != null ? x.f.win * 100 : null), step: 5 },
  sample: { label: 'Past signals', unit: '', get: (x) => x.f.n, step: 1 },
  lot: { label: 'Lot size', unit: 'qty', get: (x) => x.f.lot, step: 25 },
  value: { label: 'Contract value', unit: '₹', get: (x) => x.f.contractValue, step: 50_000 },
  riskLot: { label: 'Risk per lot', unit: '₹', get: (x) => x.f.riskPerLot, step: 5_000 },
  rewardLot: { label: 'Reward per lot', unit: '₹', get: (x) => x.f.rewardPerLot, step: 5_000 },
  expiry: { label: 'Sessions to expiry', unit: 'd', get: (x) => x.f.sessionsToExpiry, step: 1 },
  kijun: { label: 'Distance from Kijun', unit: '%', get: (x) => Math.abs(x.r.kijunPct), step: 0.5 },
  age: { label: 'Signal age', unit: 'd', get: (x) => x.r.age, step: 1 },
  turnover: { label: 'Daily traded value', unit: '₹ Cr', get: (x) => x.r.turnoverCr, step: 10 },
} satisfies Record<string, RangeDef>;
type RangeKey = keyof typeof RANGES;
type Ranges = Partial<Record<RangeKey, { min?: number; max?: number }>>;
const inRanges = (x: Row, rg: Ranges) =>
  (Object.entries(rg) as [RangeKey, { min?: number; max?: number }][]).every(([k, { min, max }]) => {
    if (min == null && max == null) return true;
    const v = (RANGES[k] as RangeDef).get(x);
    if (v == null) return false; // a filter on a value the row does not have excludes it
    return (min == null || v >= min) && (max == null || v <= max);
  });

const SORTS = {
  best: 'Best setups', score_desc: 'Score: high to low', score_asc: 'Score: low to high',
  rr: 'Reward : risk', win: 'Win chance', move: 'Expected move', risk: 'Lowest risk', riskLot: 'Lowest risk per lot',
  rewardLot: 'Highest reward per lot', value: 'Smallest contract', expiry: 'Most time to expiry', turnover: 'Most traded',
} as const;
/** Column sorts: [metric, direction] (1 = high first). */
const COLUMN_SORT: Partial<Record<keyof typeof SORTS, [RangeKey, 1 | -1]>> = {
  rr: ['rr', 1], win: ['win', 1], move: ['move', 1], risk: ['risk', -1], riskLot: ['riskLot', -1], rewardLot: ['rewardLot', 1], value: ['value', -1], expiry: ['expiry', 1], turnover: ['turnover', 1],
};
type SortKey = keyof typeof SORTS;

interface Row {
  r: SnapshotRow;
  f: FoSetup;
}

/** Close-score order: stronger trend first (whole points, either direction), then reward:risk x win chance. */
function order(a: Row, b: Row) {
  return Math.floor(Math.abs(b.r.score)) - Math.floor(Math.abs(a.r.score)) || (setupStrength(b.f) ?? -1) - (setupStrength(a.f) ?? -1) || b.r.turnoverCr - a.r.turnoverCr;
}

function FoRow({ r, q, planStop, showSide }: { r: SnapshotRow; q?: Quote; planStop?: number; showSide: boolean }) {
  const b = toBoardRow(r, q, undefined);
  const pv = priceView(r, q);
  const f = foSetup(r, { price: b.ltp, planStopPct: planStop });
  if (!f) return null;
  const short = f.side === 'short';
  const live = b.now ? displayScore(b.now.score) : null;
  const close = displayScore(r.score);
  const turned = live != null && Math.sign(live) !== Math.sign(close) && live !== 0;
  const moveTone = short ? 'text-bear' : 'text-bull';
  return (
    <li className="flex items-center gap-1 border-b border-line py-2 pr-2">
      <Star row={r} price={q?.ltp} className="!size-11" />
      <Link to="/stock/$key" params={{ key: r.key }} className={`grid min-w-0 flex-1 grid-cols-2 items-center gap-x-3 gap-y-1 ${GRID}`}>
        <span className="min-w-0">
          <span className="flex items-center gap-1.5 truncate font-semibold">
            {r.sym}
            {showSide && <span className={`rounded px-1 text-[10px] font-semibold ${short ? 'bg-bear/15 text-bear' : 'bg-bull/15 text-bull'}`}>{short ? 'SHORT' : 'LONG'}</span>}
          </span>
          <span className="block truncate text-xs text-muted" title={f.expiryNote ?? undefined}>
            lot {f.lot} · {shortDate(f.expiry)}{f.expiryNote ? ' (next)' : ''} · {f.sessionsToExpiry}d
          </span>
        </span>
        <span className="text-right sm:text-left">
          <span className="num block">{rupees(b.ltp)}</span>
          <Change quote={q && pv.todayPct != null ? { change: pv.changeAbs, changePct: pv.todayPct } : undefined} row={r} className="block text-xs" />
        </span>
        <span className="text-sm" title={`Ichimoku score in whole points; negative = bearish. Last close ${close}${hasHalfPoint(r.score) ? ' (+½)' : ''}.${b.now ? ` Live (provisional) ${live}.` : ''}`}>
          <span className={`num font-semibold ${(live ?? close) < 0 ? 'text-bear' : ''}`}>{live ?? close}</span>
          <span className="text-muted">/7</span>
          <span className="block text-[11px] text-muted">{live != null ? <>live · close {close}</> : Math.abs(r.conf) === 1 ? 'confirmed' : 'not confirmed'}</span>
          {turned && <span className="block text-[11px] text-warn">trend flipped today</span>}
        </span>
        <span className="text-sm" title={short ? 'Typical best fall after this stock’s past bearish signals, traded short (blended with all F&O stocks).' : 'Typical best gain after this stock’s past signals (blended with all stocks).'}>
          {f.upside != null ? (
            <>
              <span className={`num block font-semibold ${moveTone}`}>{short ? '−' : '+'}{f.upside.toFixed(1)}%</span>
              {f.expectedBy && <span className="block text-[11px] text-muted">by {shortDate(f.expectedBy)}</span>}
            </>
          ) : (
            <span className="text-muted" title="Appears after the next daily run">—</span>
          )}
        </span>
        <span className="text-sm" title={`Stop ${f.stop != null ? rupees(f.stop) : '—'} (${short ? 'above' : 'below'} the price: Kijun or 1.75 ATR, whichever is tighter; never closer than one ATR)`}>
          {f.risk != null ? <span className="num block text-bear">{f.risk.toFixed(1)}%</span> : <span className="text-muted">—</span>}
          {f.stop != null && <span className="num block text-[11px] text-muted">SL {rupees(f.stop)}</span>}
        </span>
        <span className={`num text-sm ${f.rr == null ? 'text-muted' : f.rr >= 2 ? 'font-semibold text-bull' : f.rr >= 1.2 ? '' : 'text-muted'}`}><span className="text-[11px] text-muted sm:hidden">reward </span>{f.rr != null ? `${f.rr.toFixed(1)}×` : '—'}</span>
        <span className={`num text-sm ${f.win == null ? 'text-muted' : f.win >= 0.4 ? 'font-semibold text-bull' : f.win >= 0.3 ? '' : 'text-muted'}`} title={`Share of ${f.n} past ${short ? 'short' : 'long'} signals on this stock (blended) that moved 5% before the stop`}>
          <span className="text-[11px] text-muted sm:hidden">win </span>{f.win != null ? `${Math.round(f.win * 100)}%` : '—'}
        </span>
        <span className="text-xs" title="One futures lot at the current price. Margin is set by the exchange and your broker (often 15-25% of the contract value): check it before trading.">
          <span className="num block text-sm">{inr(f.contractValue)}</span>
          <span className="num block text-muted">
            {f.riskPerLot != null && <span className="text-bear">−{inr(f.riskPerLot)}</span>}
            {f.rewardPerLot != null && <> / <span className="text-bull">+{inr(f.rewardPerLot)}</span></>}
          </span>
        </span>
        <span className="text-xs" title={short ? 'Bearish idea: short the future, or buy an at-the-money put (risk limited to the premium).' : 'Bullish idea: buy the future, or buy an at-the-money call (risk limited to the premium).'}>
          {f.atmStrike != null ? (
            <>
              <span className="num block text-sm font-semibold">{f.atmStrike} {f.optionType}</span>
              <span className="block text-muted">or {short ? 'short' : 'long'} FUT</span>
            </>
          ) : (
            <span className="text-muted">{short ? 'short' : 'long'} FUT</span>
          )}
        </span>
      </Link>
    </li>
  );
}

export function Fno() {
  const snap = useSnapshot();
  const market = useMarket();
  const [side, setSide] = useState<FoSide>('long');
  const [filters, setFilters] = useState<Set<Filter>>(new Set(['confirmed']));
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<SortKey>('best');
  const [ranges, setRanges] = useState<Ranges>({});
  const activeRanges = Object.values(ranges).filter((v) => v && (v.min != null || v.max != null)).length;
  const planStops = useMemo(() => new Map((snap.data?.plans ?? []).map((p) => [p.key, p.stopPct])), [snap.data]);

  const { rows, counts, total } = useMemo(() => {
    const fo = (snap.data?.rows ?? []).filter((r) => r.fo);
    const withSetup: Row[] = fo.map((r) => ({ r, f: foSetup(r, { planStopPct: planStops.get(r.key) }) })).filter((x): x is Row => !!x.f);
    const q = search.trim().toLowerCase();
    const pass = (x: Row) => (q ? x.r.sym.toLowerCase().includes(q) || x.r.name.toLowerCase().includes(q) : [...filters].every((k) => FILTERS[k].test(x.r)) && inRanges(x, ranges));
    const counts = { long: withSetup.filter((x) => x.f.side === 'long' && pass(x)).length, short: withSetup.filter((x) => x.f.side === 'short' && pass(x)).length };
    return { rows: withSetup.filter((x) => (q || x.f.side === side) && pass(x)).sort(order), counts, total: fo.length };
  }, [snap.data, planStops, side, filters, search, ranges]);

  const keys = useMemo(() => rows.slice(0, 200).map((x) => x.r.key), [rows]);
  const live = useLiveQuotes(keys, market.tokenValid && !!snap.data);
  const qmap = useMemo(() => new Map((live.data?.quotes ?? []).map((q) => [q.key, q])), [live.data]);
  // Score sorts use the score the row shows: live during the session, else the last close. Strength = distance from 0,
  // so on the Short tab -7 counts as the highest score.
  const sorted = useMemo(() => {
    if (sort === 'best') return rows;
    const col = COLUMN_SORT[sort];
    if (col) {
      const [k, dir] = col;
      const v = (x: Row) => (RANGES[k] as RangeDef).get(x);
      return [...rows].sort((a, b) => {
        const [x, y] = [v(a), v(b)];
        if (x == null || y == null) return (x == null ? 1 : 0) - (y == null ? 1 : 0) || order(a, b);
        return dir * (y - x) || order(a, b);
      });
    }
    const shown = (r: SnapshotRow) => toBoardRow(r, qmap.get(r.key), undefined).score;
    const dir = sort === 'score_desc' ? 1 : -1;
    return [...rows]
      .map((x) => ({ x, s: Math.abs(displayScore(shown(x.r))) }))
      .sort((a, b) => dir * (b.s - a.s) || order(a.x, b.x))
      .map((y) => y.x);
  }, [rows, sort, qmap]);

  if (snap.isLoading) return <p className="text-muted">Loading…</p>;
  if (snap.isError) return <ErrorBlock code={snap.error instanceof ApiError ? snap.error.code : 'network'} onRetry={() => snap.refetch()} />;
  const d = snap.data!;
  const toggle = (k: Filter) => setFilters((s) => {
    const n = new Set(s);
    if (n.has(k)) n.delete(k);
    else n.add(k);
    return n;
  });

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <h1 className="text-2xl font-semibold tracking-tight">F&amp;O</h1>
        <span className="text-muted">{total} stocks with futures &amp; options · snapshot {ago(d.asof)}</span>
        <FreshnessBadge quote={live.data?.quotes.length ? { ts: Math.max(...live.data.quotes.map((q) => q.ts)) } : undefined} marketOpen={market.open} tokenValid={market.tokenValid} />
      </div>

      {total === 0 ? (
        <div className="rounded-xl border border-line p-4 text-sm text-muted">
          F&amp;O contracts are added by the daily pipeline. They appear after its next run.
        </div>
      ) : (
        <>
          <details className="mb-3 text-xs text-muted">
            <summary className="cursor-pointer">How to read</summary>
            <ul className="mt-2 list-disc space-y-1 pl-5">
              <li><b>Long</b> = bullish score (2 or more): buy the future or an at-the-money call. <b>Short</b> = bearish score (−2 or less): sell the future or buy an at-the-money put.</li>
              <li><b>Move</b>: typical best move after this stock&apos;s past signals in that direction (blended with all stocks), and by when. Short-side history replays the same rules on the mirrored price series.</li>
              <li><b>Risk</b>: distance to the stop (SL), <b>Reward</b> = move ÷ risk, <b>Win</b> = share of past signals that moved 5% before the stop.</li>
              <li><b>Per lot</b>: one futures lot at the current price, then the rupee loss at the stop and the typical best move. Margin is set by the exchange and your broker: check it before trading. Futures are leveraged; a stop is not guaranteed through a gap.</li>
              <li>When the typical move comes after this month&apos;s expiry, the next-month contract (and its lot) is used.</li>
              <li>Option premiums are not shown: check the option chain for the strike&apos;s price and liquidity.</li>
            </ul>
          </details>

          <div className="mb-3 flex flex-wrap items-center gap-2">
            <div role="tablist" aria-label="Direction" className="inline-flex rounded-xl border border-line p-0.5">
              {(['long', 'short'] as const).map((s) => (
                <button key={s} role="tab" aria-selected={side === s} onClick={() => setSide(s)} className={`min-h-10 rounded-lg px-3 text-sm font-medium ${side === s ? (s === 'long' ? 'bg-bull/15 text-bull' : 'bg-bear/15 text-bear') : 'text-muted'}`}>
                  {s === 'long' ? 'Long' : 'Short'} <span className="num text-xs">{counts[s]}</span>
                </button>
              ))}
            </div>
            {(Object.keys(FILTERS) as Filter[]).map((k) => (
              <button key={k} aria-pressed={filters.has(k)} onClick={() => toggle(k)} className={`min-h-10 rounded-xl border px-3 text-sm ${filters.has(k) ? 'border-fg bg-fg text-bg' : 'border-line text-muted'}`}>{FILTERS[k].label}</button>
            ))}
            <select value={sort} onChange={(e) => setSort(e.target.value as SortKey)} aria-label="Sort F&O setups" className="min-h-10 rounded-xl border border-line bg-surface px-3 text-sm">
              {(Object.keys(SORTS) as SortKey[]).map((k) => <option key={k} value={k}>{SORTS[k]}</option>)}
            </select>
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search F&O stock…" aria-label="Search F&O stocks" className="min-h-10 flex-1 rounded-xl border border-line bg-surface px-3 text-sm sm:max-w-xs" />
          </div>

          <details className="mb-3 rounded-xl border border-line" open={activeRanges > 0 || undefined}>
            <summary className="flex min-h-10 cursor-pointer items-center gap-2 px-3 text-sm">
              Column filters{activeRanges > 0 && <span className="rounded-lg bg-fg px-1.5 text-xs text-bg">{activeRanges}</span>}
              <span className="text-xs text-muted">min / max for every metric</span>
            </summary>
            <div className="grid gap-x-4 gap-y-2 border-t border-line p-3 sm:grid-cols-2 lg:grid-cols-3">
              {(Object.keys(RANGES) as RangeKey[]).map((k) => {
                const d = RANGES[k] as RangeDef;
                const cur = ranges[k] ?? {};
                const set = (which: 'min' | 'max', raw: string) =>
                  setRanges((r) => ({ ...r, [k]: { ...r[k], [which]: raw.trim() === '' || !Number.isFinite(Number(raw)) ? undefined : Number(raw) } }));
                return (
                  <label key={k} className="flex items-center gap-2 text-xs">
                    <span className="w-36 shrink-0 text-muted">{d.label}{d.unit ? <span className="opacity-70"> ({d.unit})</span> : null}</span>
                    <input type="number" inputMode="decimal" step={d.step} value={cur.min ?? ''} onChange={(e) => set('min', e.target.value)} placeholder="min" aria-label={`${d.label} minimum`} className="num min-h-9 w-full min-w-0 rounded-lg border border-line bg-surface px-2" />
                    <input type="number" inputMode="decimal" step={d.step} value={cur.max ?? ''} onChange={(e) => set('max', e.target.value)} placeholder="max" aria-label={`${d.label} maximum`} className="num min-h-9 w-full min-w-0 rounded-lg border border-line bg-surface px-2" />
                  </label>
                );
              })}
              <div className="flex items-center gap-3 text-xs text-muted sm:col-span-2 lg:col-span-3">
                <button onClick={() => setRanges({})} disabled={!activeRanges} className="min-h-9 rounded-lg border border-line px-3 text-fg disabled:opacity-40">Clear column filters</button>
                Filters use last-close figures; rows show live figures during the session. Search ignores filters.
              </div>
            </div>
          </details>

          <div className={`hidden gap-x-3 border-b border-line pb-2 pl-12 pr-2 text-[11px] uppercase tracking-wide text-muted sm:grid ${GRID}`}>
            <span>Stock · contract</span><span>Price · today</span><span>Score</span><span>{side === 'short' && !search.trim() ? 'Fall' : 'Move'} · by</span><span>Risk · SL</span><span>Reward</span><span>Win</span><span>Per lot · risk / reward</span><span>Option idea</span>
          </div>
          {rows.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted">No {side} F&amp;O setups match. Try removing a filter.</p>
          ) : (
            <ul>{sorted.map((x) => <FoRow key={x.r.key} r={x.r} q={qmap.get(x.r.key)} planStop={x.f.side === 'long' ? planStops.get(x.r.key) : undefined} showSide={!!search.trim()} />)}</ul>
          )}
          <p className="mt-3 text-xs text-muted">Decision support from historical Ichimoku signals, not investment advice. Derivatives can lose more than the margin posted.</p>
        </>
      )}
    </div>
  );
}
