/**
 * F&O desk v2. Pick how you want to play (buy options, sell options, futures) and which way (bullish or bearish);
 * every F&O stock with a trend that suits it is listed with a concrete idea (strike, expiry, stop, target) and a Fit
 * score for that play. Open a row for the live option premium from the option chain. All numbers come from the
 * same core functions as the Scanner and the MCP (buildScan -> toBoardRow / liveStage, foIdea, premiumOf).
 */
import { Fragment, useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { displayScore, foIdea, istDate, premiumOf, SIZE_LABEL, STAGE_LABEL, type FoIdea, type FoPlay, type OptionChain, type Stage } from '@ichimoku/core';
import { ApiError, api } from './api';
import { ErrorBlock, Star } from './components';
import { useMarket, useQuoteMap, useSnapshot } from './data';
import { ago, rupees } from './format';
import { buildScan, type ScanRow, type SizeFilter } from './scan';
import { StageBadge } from './Scanner';
import { Chip, Info, MobileSort, Segmented, SortHead, sortBy, useSort } from './table';
import { cx } from './ui';

type Dir = 'bull' | 'bear';
type StageF = 'all' | 'early' | Stage;
interface Row { x: ScanRow; i: FoIdea }

const shortDate = (d: string | null) => (d ? new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : '—');
const inr = (n: number | null | undefined) => (n == null ? '—' : `₹${Math.round(n).toLocaleString('en-IN')}`);
const sp = (n: number | null | undefined, d = 1) => (n == null || !Number.isFinite(n) ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n).toFixed(d)}%`);
const tone = (n: number | null | undefined) => (n == null || Math.abs(n) < 0.05 ? 'text-muted' : n > 0 ? 'text-bull' : 'text-bear');

const PLAY_TEXT: Record<FoPlay, Record<Dir, string>> = {
  buy: {
    bull: 'Buy a call (CE). You pay the premium, which is the most you can lose. The stock must rise before expiry, so trends that are just starting rank first.',
    bear: 'Buy a put (PE). You pay the premium, which is the most you can lose. The stock must fall before expiry, so downtrends that are just starting rank first.',
  },
  sell: {
    bull: 'Sell a put (PE) below support. You collect the premium and keep it if the stock stays above the strike until expiry. Losses grow if it breaks down, so only confirmed uptrends with room to the strike are listed.',
    bear: 'Sell a call (CE) above resistance. You collect the premium and keep it if the stock stays below the strike until expiry. Losses grow if it rallies, so only confirmed downtrends with room to the strike are listed.',
  },
  futures: {
    bull: 'Buy the future. One lot moves rupee for rupee with the stock: the loss at the stop and the typical gain are shown per lot.',
    bear: 'Sell the future. One lot gains as the stock falls: the loss at the stop and the typical fall are shown per lot.',
  },
};

type SortKey = 'fit' | 'stock' | 'today' | 'score' | 'stage' | 'move' | 'risk' | 'rr' | 'win' | 'cushion' | 'expiry' | 'lot';
const SORT_LABEL: Record<SortKey, string> = { fit: 'Fit', score: 'Score', stage: 'Stage (early first)', move: 'Move', risk: 'Risk', rr: 'Reward : risk', win: 'Win chance', cushion: 'Cushion', expiry: 'Sessions to expiry', lot: 'Per lot', today: 'Today %', stock: 'Most traded' };
const SORT_KEYS = Object.keys(SORT_LABEL) as SortKey[];
const STAGE_RANK: Record<Stage, number> = { STARTING: 6, FRESH: 5, PULLBACK: 4, TRENDING: 3, BUILDING: 2, EXTENDED: 1, NONE: 0 };

function value(r: Row, k: SortKey): number | null {
  const { x, i } = r;
  switch (k) {
    case 'fit': return i.fit;
    case 'stock': return x.r.turnoverCr;
    case 'today': return x.today;
    case 'score': return Math.abs(x.score);
    case 'stage': return STAGE_RANK[x.stage] * 10 + (x.stageLive ? 5 : 0) - (x.r.age || 0) / 100;
    case 'move': return i.upside;
    case 'risk': return i.risk;
    case 'rr': return i.rr;
    case 'win': return i.win;
    case 'cushion': return i.cushionAtr;
    case 'expiry': return i.sessionsToExpiry;
    case 'lot': return i.play === 'futures' ? i.riskPerLot : i.contractValue;
  }
}

const GRIDS: Record<FoPlay, string> = {
  buy: 'grid-cols-[1.5fr_1fr_0.7fr_1fr_1.25fr_0.95fr_0.85fr_0.55fr_0.55fr_0.55fr]',
  sell: 'grid-cols-[1.5fr_1fr_0.7fr_1fr_1.25fr_0.9fr_0.9fr_0.7fr_0.55fr_0.55fr]',
  futures: 'grid-cols-[1.5fr_1fr_0.7fr_1fr_0.95fr_0.85fr_0.55fr_0.55fr_1.15fr_0.55fr]',
};

function FitBadge({ i }: { i: FoIdea }) {
  return (
    <span title={i.fitParts.map((p) => `${p.label} ${p.points > 0 ? '+' : ''}${p.points}`).join(' · ') || 'No points'} className={cx('num inline-flex min-w-9 justify-center rounded-md px-1.5 py-0.5 text-xs font-bold', i.fit >= 60 ? 'bg-bull/15 text-bull' : i.fit >= 40 ? 'bg-surface2 text-fg' : 'text-muted')}>
      {i.fit}
    </span>
  );
}

function IdeaCell({ i }: { i: FoIdea }) {
  return (
    <span className="min-w-0">
      <span className={cx('num block truncate font-semibold', i.action === 'SELL' ? 'text-warn' : 'text-accent')}>{i.label}</span>
      <span className="block truncate text-[11px] text-muted" title={i.expiryNote ?? undefined}>{shortDate(i.expiry)}{i.expiryNote ? ' (next)' : ''} · {i.sessionsToExpiry} sessions</span>
    </span>
  );
}

function FoRow({ row, play, open, onToggle }: { row: Row; play: FoPlay; open: boolean; onToggle: () => void }) {
  const { x, i } = row;
  const r = x.r;
  const fall = i.dir < 0;
  const s = displayScore(x.score);
  const cells = (
    <>
      <span className="min-w-0">
        <span className="flex items-center gap-1 truncate font-semibold">{r.sym}<span className="text-[10px] font-normal text-muted">{SIZE_LABEL[x.size]}</span></span>
        <span className="block truncate text-[11px] text-muted">lot {i.lot.toLocaleString('en-IN')} · ₹{r.turnoverCr.toLocaleString('en-IN')} Cr/day</span>
      </span>
      <span>
        <span className="num block">{rupees(x.b.ltp)}</span>
        <span className={cx('num block text-[11px]', tone(x.today))}>{sp(x.today, 2)}</span>
      </span>
      <span title={x.live ? `Live score ${s}, last close ${displayScore(x.closeScore)}` : `Score at the last close`}>
        <span className={cx('num font-semibold', s < 0 ? 'text-bear' : 'text-bull')}>{s}</span><span className="text-muted">/7</span>
        <span className="block text-[11px] text-muted">{r.conf === i.dir ? '✔ confirmed' : 'not confirmed'}</span>
      </span>
      <span className="min-w-0"><StageBadge x={x} /><span className="block truncate text-[11px] text-muted">{r.age > 0 ? `${r.age}d old` : x.start?.reasons[0] ?? ''}</span></span>
      {play !== 'futures' && <IdeaCell i={i} />}
      {play === 'sell' ? (
        <>
          <span title="Distance from the price to the sold strike">
            <span className="num block font-semibold">{i.cushionPct != null ? `${i.cushionPct.toFixed(1)}%` : '—'}</span>
            <span className={cx('num block text-[11px]', i.cushionAtr == null ? 'text-muted' : i.cushionAtr >= 2 ? 'text-bull' : i.cushionAtr < 1 ? 'text-bear' : 'text-muted')}>{i.cushionAtr != null ? `${i.cushionAtr.toFixed(1)} ATR` : ''}</span>
          </span>
          <span title="The trend's stop: if price closes beyond it, the view is wrong. The strike sits at or beyond it.">
            <span className="num block">{rupees(i.stop)}</span>
            <span className="num block text-[11px] text-muted">{i.risk != null ? `${i.risk.toFixed(1)}% away` : ''}</span>
          </span>
          <span className="num">{i.sessionsToExpiry}d</span>
        </>
      ) : (
        <>
          <span title={`Typical best ${fall ? 'fall' : 'gain'} after ${i.n} past signals (blended with all F&O stocks)`}>
            <span className={cx('num block font-semibold', fall ? 'text-bear' : 'text-bull')}>{i.upside != null ? `${fall ? '−' : '+'}${i.upside.toFixed(1)}%` : '—'}</span>
            <span className={cx('block text-[11px]', i.timeFit === 'tight' ? 'text-warn' : 'text-muted')}>{i.target != null ? `${rupees(i.target)} by ${shortDate(i.expectedBy)}` : ''}</span>
          </span>
          <span title="Exit if the stock reaches this level">
            <span className="num block text-bear">{i.risk != null ? `${i.risk.toFixed(1)}%` : '—'}</span>
            <span className="num block text-[11px] text-muted">SL {rupees(i.stop)}</span>
          </span>
          <span className={cx('num', i.rr == null ? 'text-muted' : i.rr >= 2 ? 'font-semibold text-bull' : '')}>{i.rr != null ? `${i.rr.toFixed(1)}×` : '—'}</span>
        </>
      )}
      <span className={cx('num', i.win == null ? 'text-muted' : i.win >= 0.4 ? 'font-semibold text-bull' : '')} title={`${i.n} past ${fall ? 'short' : 'long'} signals on this stock`}>{i.win != null ? `${Math.round(i.win * 100)}%` : '—'}</span>
      {play === 'futures' && (
        <span title="One lot at the current price: loss at the stop / typical gain. Margin is set by the exchange and your broker.">
          <span className="num block">{inr(i.contractValue)}</span>
          <span className="num block text-[11px]"><span className="text-bear">−{inr(i.riskPerLot)}</span> / <span className="text-bull">+{inr(i.rewardPerLot)}</span></span>
        </span>
      )}
      <span className="flex justify-end"><FitBadge i={i} /></span>
    </>
  );
  return (
    <li className="border-b border-line">
      <div className="flex items-center gap-1 pr-1">
        <Star row={r} price={x.q?.ltp} className="!size-10 shrink-0" />
        <button type="button" onClick={onToggle} aria-expanded={open} className={cx('hidden min-w-0 flex-1 items-center gap-x-2 py-2 text-left text-sm sm:grid', GRIDS[play])}>{cells}</button>
        <button type="button" onClick={onToggle} aria-expanded={open} className="min-w-0 flex-1 py-2 text-left sm:hidden">
          <span className="flex items-center gap-1.5"><b>{r.sym}</b><StageBadge x={x} /><span className="ml-auto num text-sm">{rupees(x.b.ltp)}</span></span>
          <span className="mt-0.5 flex items-center gap-2 text-xs"><span className={cx('num font-semibold', i.action === 'SELL' ? 'text-warn' : 'text-accent')}>{i.label}</span><span className="text-muted">{shortDate(i.expiry)}</span><span className="ml-auto"><FitBadge i={i} /></span></span>
          <span className="mt-0.5 flex gap-2 text-xs text-muted">
            {play === 'sell' ? <span>Cushion <b className="num text-fg">{i.cushionPct?.toFixed(1) ?? '—'}%</b></span> : <span>Move <b className="num text-fg">{i.upside != null ? `${fall ? '−' : '+'}${i.upside.toFixed(1)}%` : '—'}</b></span>}
            <span>SL <b className="num text-fg">{rupees(i.stop)}</b></span>
            <span>Win <b className="num text-fg">{i.win != null ? `${Math.round(i.win * 100)}%` : '—'}</b></span>
          </span>
        </button>
        <span aria-hidden className={cx('w-4 shrink-0 text-center text-xs text-muted transition-transform', open && 'rotate-90')}>›</span>
      </div>
      {open && <Detail row={row} />}
    </li>
  );
}

/** Opened row: the idea in words, live premium from the option chain, and a few strikes around it. */
function Detail({ row }: { row: Row }) {
  const { x, i } = row;
  const chain = useQuery({
    queryKey: ['chain', x.r.key, i.expiry],
    queryFn: () => api<OptionChain>(`/api/market/chain/${encodeURIComponent(x.r.key)}?expiry=${i.expiry}`, { timeoutMs: 12_000 }),
    enabled: i.play !== 'futures',
    staleTime: 30_000,
    refetchInterval: 60_000,
    retry: false,
  });
  const p = premiumOf(i, chain.data);
  const fall = i.dir < 0;
  const ladder = useMemo(() => {
    if (!chain.data || i.strike == null) return [];
    const rows = chain.data.rows;
    const at = rows.findIndex((r) => Math.abs(r.strike - i.strike!) < 1e-6);
    return at < 0 ? [] : rows.slice(Math.max(0, at - 3), at + 4);
  }, [chain.data, i.strike]);
  const side = i.optionType === 'CE' ? 'ce' : 'pe';
  return (
    <div className="mb-2 ml-11 mr-5 grid gap-3 rounded-xl border border-line bg-surface p-3 text-sm sm:grid-cols-2">
      <div className="space-y-1">
        <p className="font-semibold">{i.label} · {shortDate(i.expiry)} expiry · lot {i.lot.toLocaleString('en-IN')}</p>
        {i.play === 'buy' && <p className="text-muted">Thesis: {x.r.sym} {fall ? 'falls' : 'rises'} towards <b className="text-fg">{rupees(i.target)}</b> ({fall ? '−' : '+'}{i.upside?.toFixed(1) ?? '—'}%, typical by {shortDate(i.expectedBy)}). Exit if it {fall ? 'rises above' : 'falls below'} <b className="text-fg">{rupees(i.stop)}</b>. {i.timeFit === 'tight' && <span className="text-warn">The typical move takes about as long as the time left: consider the next expiry.</span>}</p>}
        {i.play === 'sell' && <p className="text-muted">Thesis: {x.r.sym} stays {fall ? 'below' : 'above'} <b className="text-fg">{i.strike}</b> until expiry. The trend breaks at <b className="text-fg">{rupees(i.stop)}</b>: buy the option back if it closes {fall ? 'above' : 'below'} it. Cushion {i.cushionPct?.toFixed(1)}% ({i.cushionAtr?.toFixed(1)} normal days&apos; range).</p>}
        {i.play === 'futures' && <p className="text-muted">{i.action === 'BUY' ? 'Long' : 'Short'} 1 lot = {inr(i.contractValue)} of stock. Loss at the stop {rupees(i.stop)}: <b className="text-bear">−{inr(i.riskPerLot)}</b>. Typical {fall ? 'fall' : 'gain'}: <b className="text-bull">+{inr(i.rewardPerLot)}</b>. Margin is set by the exchange and your broker (check before trading). A stop does not protect against a gap.</p>}
        <p className="text-xs text-muted">Fit {i.fit}: {i.fitParts.map((q) => `${q.label} ${q.points > 0 ? '+' : ''}${q.points}`).join(' · ') || 'no points'}.</p>
        <p className="text-xs text-muted">{x.stageWhy}</p>
        <Link to="/stock/$key" params={{ key: x.r.key }} className="inline-block text-xs underline">Open {x.r.sym} chart and plan →</Link>
      </div>
      {i.play !== 'futures' && (
        <div>
          <p className="mb-1 flex items-center gap-1 font-semibold">Premium <Info id="premium" /></p>
          {chain.isLoading ? <p className="text-muted">Loading option chain…</p> : chain.isError ? (
            <p className="text-muted">Option chain unavailable ({chain.error instanceof ApiError ? chain.error.code : 'error'}). Check the premium at your broker.</p>
          ) : !p ? <p className="text-muted">No price for this strike in the chain yet.</p> : (
            <>
              <p>
                <b className="num">₹{p.ltp!.toFixed(2)}</b>{p.bid != null && p.ask != null && <span className="text-muted"> (bid {p.bid} / ask {p.ask}{p.spreadPct != null ? `, spread ${p.spreadPct}%` : ''})</span>}
              </p>
              <p className="text-muted">
                {i.action === 'BUY' ? <>Cost per lot <b className="text-fg">{inr(p.perLot)}</b> (max loss) · breakeven {rupees(p.breakeven)}</> : <>Credit per lot <b className="text-fg">{inr(p.perLot)}</b> · breakeven {rupees(p.breakeven)} · losses beyond that are open-ended</>}
              </p>
              <p className="text-xs text-muted">OI {p.oi?.toLocaleString('en-IN') ?? '—'} · IV {p.iv != null ? `${p.iv.toFixed(1)}%` : '—'} · delta {p.delta?.toFixed(2) ?? '—'}{p.pop != null ? ` · PoP ${p.pop.toFixed(0)}% (Upstox estimate)` : ''}{chain.data?.pcr != null ? ` · PCR ${chain.data.pcr}` : ''}</p>
              {ladder.length > 0 && (
                <table className="mt-2 w-full text-xs">
                  <thead className="text-muted"><tr><th className="text-left font-normal">Strike</th><th className="text-right font-normal">{i.optionType} premium</th><th className="text-right font-normal">OI</th><th className="text-right font-normal">PoP</th></tr></thead>
                  <tbody>
                    {ladder.map((r) => {
                      const o = r[side];
                      return (
                        <tr key={r.strike} className={cx(Math.abs(r.strike - i.strike!) < 1e-6 && 'font-semibold text-fg', 'num')}>
                          <td>{r.strike}</td><td className="text-right">{o?.ltp?.toFixed(2) ?? '—'}</td><td className="text-right">{o?.oi?.toLocaleString('en-IN') ?? '—'}</td><td className="text-right">{o?.pop != null ? `${o.pop.toFixed(0)}%` : '—'}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </>
          )}
        </div>
      )}
    </div>
  );
}

export function Fno() {
  const snap = useSnapshot();
  const market = useMarket();
  const quotes = useQuoteMap(market.tokenValid && !!snap.data);
  const [play, setPlay] = useState<FoPlay>(() => (localStorage.getItem('fno:play') as FoPlay) || 'buy');
  const [dir, setDir] = useState<Dir>(() => (localStorage.getItem('fno:dir') as Dir) || 'bull');
  const [stage, setStage] = useState<StageF>('all');
  const [size, setSize] = useState<SizeFilter>('all');
  const [confirmed, setConfirmed] = useState(false);
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const { sort, toggle, set } = useSort<SortKey>('fno', { key: 'fit', dir: 'desc' }, SORT_KEYS);
  const planStops = useMemo(() => new Map((snap.data?.plans ?? []).map((p) => [p.key, p.stopPct])), [snap.data]);
  const today = istDate(Date.now());

  const scan = useMemo(() => (snap.data ? buildScan(snap.data.rows.filter((r) => r.fo), quotes.map, planStops) : []), [snap.data, quotes.map, planStops]);
  const ideas = useMemo(
    () => scan.map((x) => ({ x, i: foIdea(x.r, play, { price: x.b.ltp, score: x.score, stage: x.stage, rvol: x.rvol, planStopPct: x.dir > 0 ? planStops.get(x.r.key) : null, today }) })).filter((y): y is Row => !!y.i),
    [scan, play, planStops, today],
  );
  const q = search.trim().toLowerCase();
  const base = useMemo(
    () => ideas.filter(({ x, i }) => (q ? x.r.sym.toLowerCase().includes(q) || x.r.name.toLowerCase().includes(q) : (i.dir > 0) === (dir === 'bull') && (size === 'all' || x.size === size) && (!confirmed || x.r.conf === i.dir))),
    [ideas, q, dir, size, confirmed],
  );
  const counts = useMemo(() => {
    const c: Record<string, number> = { all: base.length, early: 0 };
    for (const { x } of base) {
      c[x.stage] = (c[x.stage] ?? 0) + 1;
      if (x.stage === 'STARTING' || x.stage === 'FRESH') c.early!++;
    }
    return c;
  }, [base]);
  const rows = useMemo(() => {
    const kept = q ? base : base.filter(({ x }) => stage === 'all' || (stage === 'early' ? x.stage === 'STARTING' || x.stage === 'FRESH' : x.stage === stage));
    return sortBy(kept, (r) => value(r, sort.key), sort.dir, (a, b) => b.i.fit - a.i.fit || b.x.r.turnoverCr - a.x.r.turnoverCr);
  }, [base, q, stage, sort]);

  if (snap.isLoading) return <p className="text-muted">Loading…</p>;
  if (snap.isError) return <ErrorBlock code={snap.error instanceof ApiError ? snap.error.code : 'network'} onRetry={() => snap.refetch()} />;
  const d = snap.data!;
  const total = d.rows.filter((r) => r.fo).length;
  const choose = (p: FoPlay) => { setPlay(p); localStorage.setItem('fno:play', p); setOpen(null); };
  const chooseDir = (v: Dir) => { setDir(v); localStorage.setItem('fno:dir', v); setOpen(null); };
  const H = (k: SortKey, label: string, info?: Parameters<typeof SortHead>[0]['info'], align?: 'right') => <SortHead k={k} sort={sort} onSort={toggle} info={info} align={align}>{label}</SortHead>;
  const fall = dir === 'bear';
  const stages: StageF[] = play === 'sell' ? ['all', 'FRESH', 'PULLBACK', 'TRENDING', 'EXTENDED'] : ['all', 'early', 'STARTING', 'FRESH', 'PULLBACK', 'TRENDING'];

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
        <h1 className="text-2xl font-semibold tracking-tight">F&amp;O</h1>
        <span className="text-sm text-muted">{total} stocks with futures &amp; options · daily data {ago(d.asof)}{quotes.asof ? <> · prices {market.open ? <span className="text-bull">live</span> : 'last close'} {ago(quotes.asof)}</> : ''}</span>
      </div>

      {total === 0 ? (
        <div className="rounded-xl border border-line p-4 text-sm text-muted">F&amp;O contracts are added by the daily pipeline. They appear after its next run.</div>
      ) : (
        <>
          <div className="mb-3 grid gap-3 rounded-2xl border border-line bg-surface p-3 sm:grid-cols-[auto_auto_1fr] sm:items-center">
            <div>
              <p className="label mb-1 flex items-center gap-1">I want to <Info id="play" /></p>
              <Segmented label="Play" value={play} onChange={choose} options={[{ k: 'buy', label: 'Buy options' }, { k: 'sell', label: 'Sell options' }, { k: 'futures', label: 'Futures' }]} />
            </div>
            <div>
              <p className="label mb-1">My view</p>
              <Segmented label="Direction" value={dir} onChange={chooseDir} options={[{ k: 'bull', label: play === 'futures' ? 'Bullish (long)' : play === 'buy' ? 'Bullish (CE)' : 'Bullish (sell PE)', tone: 'bull' }, { k: 'bear', label: play === 'futures' ? 'Bearish (short)' : play === 'buy' ? 'Bearish (PE)' : 'Bearish (sell CE)', tone: 'bear' }]} />
            </div>
            <p className="text-sm text-muted">{PLAY_TEXT[play][dir]}</p>
          </div>

          <div className="mb-2 flex flex-wrap items-center gap-2">
            {stages.map((s) => (
              <Chip key={s} on={stage === s} onClick={() => setStage(s)} count={counts[s] ?? 0}>
                {s === 'all' ? 'All stages' : s === 'early' ? 'Early (Starting + Fresh)' : s === 'STARTING' ? '⚡ Starting' : STAGE_LABEL[s]}
              </Chip>
            ))}
            <Info id="stage" />
          </div>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <Segmented label="Size" value={size} onChange={setSize} options={[{ k: 'all', label: 'All sizes' }, { k: 'LARGE', label: 'Large' }, { k: 'MID', label: 'Mid' }, { k: 'SMALL', label: 'Small' }]} />
            <Chip on={confirmed} onClick={() => setConfirmed(!confirmed)} title="Trend conditions held on the last two closes">✔ Confirmed</Chip>
            <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search F&O stock…" aria-label="Search F&O stocks" className="min-h-10 min-w-40 flex-1 rounded-xl border border-line bg-transparent px-3 text-sm sm:max-w-xs" />
            <span className="ml-auto text-sm text-muted">{rows.length} shown</span>
            <MobileSort sort={sort} set={set} options={SORT_LABEL} />
          </div>

          <div role="row" className="label sticky top-0 z-10 hidden items-center gap-1 border-b border-line bg-bg/95 py-2 pr-1 backdrop-blur sm:flex">
            <span className="w-10 shrink-0" />
            <span className={cx('grid flex-1 items-center gap-x-2', GRIDS[play])}>
              {H('stock', 'Stock', 'stock')}{H('today', 'Price', 'price')}{H('score', 'Score', 'score')}{H('stage', 'Stage', 'stage')}
              {play !== 'futures' && <span className="flex items-center gap-1">Idea <Info id="strike" /></span>}
              {play === 'sell' ? (
                <>{H('cushion', 'Cushion', 'cushion')}{H('risk', 'Trend stop', 'risk')}{H('expiry', 'Expiry', 'expiry')}</>
              ) : (
                <>{H('move', fall ? 'Fall · by' : 'Move · by', 'upside')}{H('risk', 'Risk · SL', 'risk')}{H('rr', 'R:R', 'rr')}</>
              )}
              {H('win', 'Win', 'win')}
              {play === 'futures' && H('lot', 'Per lot', 'lot')}
              {H('fit', 'Fit', 'fit', 'right')}
            </span>
            <span className="w-4 shrink-0" />
          </div>
          {rows.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted">No {fall ? 'bearish' : 'bullish'} F&amp;O stocks suit this play with these filters.{play === 'sell' ? ' Selling options needs a score of 4+ (an established trend).' : ''}</p>
          ) : (
            <ul>
              {rows.map((row) => (
                <Fragment key={row.x.r.key}>
                  <FoRow row={row} play={play} open={open === row.x.r.key} onToggle={() => setOpen(open === row.x.r.key ? null : row.x.r.key)} />
                </Fragment>
              ))}
            </ul>
          )}
          <p className="mt-3 text-xs text-muted">Decision support from historical Ichimoku signals, not investment advice. Derivatives are leveraged: option sellers and futures traders can lose more than the margin posted. Check margin, premium and liquidity at your broker.</p>
        </>
      )}
    </div>
  );
}
