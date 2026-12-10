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
import { Chip, Info, MobileSort, Segmented, SortHead, sortBy, Tabs, useSort } from './table';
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
const SORT_LABEL: Record<SortKey, string> = { fit: 'Fit', score: 'Ichimoku score', stage: 'Stage (early first)', move: 'Move', risk: 'Risk', rr: 'Reward : risk', win: 'Win chance', cushion: 'Cushion', expiry: 'Sessions to expiry', lot: 'Per lot', today: 'Today %', stock: 'Most traded' };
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

/** Fixed column widths (rem) so header and cells always line up; the stock column takes the rest. */
const COLS: Record<FoPlay, string> = {
  buy: 'minmax(5rem,1fr) 7.5rem 5.5rem 6rem 7.5rem 4.5rem 4rem 3.5rem 3.5rem 3.25rem',
  sell: 'minmax(5rem,1fr) 7.5rem 5.5rem 6rem 7.5rem 5.25rem 5.5rem 3.5rem 3.25rem',
  futures: 'minmax(5rem,1fr) 7.5rem 5.5rem 6rem 4rem 4.5rem 4rem 3.5rem 3.5rem 5.5rem 3.25rem',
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
    <span className="min-w-0 truncate whitespace-nowrap" title={`${i.label}, expiry ${shortDate(i.expiry)} (${i.sessionsToExpiry} sessions)${i.expiryNote ? `: ${i.expiryNote}` : ''}`}>
      <span className={cx('num font-semibold', i.action === 'SELL' ? 'text-warn' : 'text-accent')}>{i.strike ?? 'ATM'} {i.optionType}</span>
      <span className="ml-1.5 text-xs text-muted">{shortDate(i.expiry)}{i.expiryNote ? '*' : ''}</span>
    </span>
  );
}

function FoRow({ row, play, open, onToggle }: { row: Row; play: FoPlay; open: boolean; onToggle: () => void }) {
  const { x, i } = row;
  const r = x.r;
  const fall = i.dir < 0;
  const s = displayScore(x.score);
  const conf = r.conf === i.dir;
  const cells = (
    <>
      <span className="flex min-w-0 items-center gap-1.5" title={`${r.name} · ${SIZE_LABEL[x.size]} cap · lot ${i.lot.toLocaleString('en-IN')} · ₹${r.turnoverCr.toLocaleString('en-IN')} Cr traded a day`}>
        <span className="truncate font-semibold">{r.sym}</span>
      </span>
      <span className="num whitespace-nowrap text-right">
        {rupees(x.b.ltp)}<span className={cx('ml-1.5 text-xs', tone(x.today))}>{sp(x.today, 1)}</span>
      </span>
      <span className="whitespace-nowrap text-right" title={`${x.live ? `Live score ${s}, last close ${displayScore(x.closeScore)}` : 'Score at the last close'}.${conf ? ' Confirmed on two closes (✓).' : ' Not confirmed yet.'}`}>
        {conf && <span className="mr-1 text-[11px] text-muted">✓</span>}
        <span className={cx('num font-semibold', s < 0 ? 'text-bear' : 'text-bull')}>{s}</span><span className="text-muted">/7</span>
      </span>
      <span className="min-w-0" title={`${x.stageWhy}${r.age > 0 ? ` Signal ${r.age} sessions old.` : ''}`}><StageBadge x={x} /></span>
      {play !== 'futures' ? <IdeaCell i={i} /> : <span className="num text-right" title={i.expiryNote ?? undefined}>{shortDate(i.expiry)}</span>}
      {play === 'sell' ? (
        <>
          <span className="num whitespace-nowrap text-right" title={`Strike is ${i.cushionPct?.toFixed(1) ?? '—'}% from the price${i.cushionAtr != null ? `, ${i.cushionAtr.toFixed(1)} ATR` : ''}`}>
            <span className="font-semibold">{i.cushionPct != null ? `${i.cushionPct.toFixed(1)}%` : '—'}</span>
          </span>
          <span className="num text-right" title={`The trend's stop: if price closes beyond it, the view is wrong${i.risk != null ? ` (${i.risk.toFixed(1)}% away)` : ''}. The strike sits at or beyond it.`}>{rupees(i.stop)}</span>
        </>
      ) : (
        <>
          <span className={cx('num text-right font-semibold', fall ? 'text-bear' : 'text-bull')} title={`Typical best ${fall ? 'fall' : 'gain'} after ${i.n} past signals (blended with all F&O stocks)${i.target != null ? `: about ${rupees(i.target)} by ${shortDate(i.expectedBy)}` : ''}${i.timeFit === 'tight' ? '. Tight for this expiry.' : ''}`}>
            {i.upside != null ? `${fall ? '−' : '+'}${i.upside.toFixed(1)}%` : '—'}{i.timeFit === 'tight' && <span className="text-warn">*</span>}
          </span>
          <span className="num text-right text-bear" title={`Stop loss ${rupees(i.stop)}`}>{i.risk != null ? `${i.risk.toFixed(1)}%` : '—'}</span>
          <span className={cx('num text-right', i.rr == null ? 'text-muted' : i.rr >= 2 ? 'font-semibold text-bull' : '')}>{i.rr != null ? `${i.rr.toFixed(1)}×` : '—'}</span>
        </>
      )}
      <span className={cx('num text-right', i.win == null ? 'text-muted' : i.win >= 0.4 ? 'font-semibold text-bull' : '')} title={`${i.n} past ${fall ? 'short' : 'long'} signals on this stock`}>{i.win != null ? `${Math.round(i.win * 100)}%` : '—'}</span>
      {play === 'futures' && (
        <span className="num text-right" title={`One lot at the current price. Loss at the stop −${inr(i.riskPerLot)}, typical gain +${inr(i.rewardPerLot)}. Margin is set by the exchange and your broker.`}>{inr(i.contractValue)}</span>
      )}
      <span className="flex justify-end"><FitBadge i={i} /></span>
    </>
  );
  return (
    <li className="border-b border-line/70">
      <div className="flex items-center gap-1 pr-1 hover:bg-surface/60">
        <Star row={r} price={x.q?.ltp} className="!size-10 shrink-0" />
        <button type="button" onClick={onToggle} aria-expanded={open} className="hidden min-h-12 min-w-0 flex-1 items-center gap-x-2.5 text-left text-sm xl:grid" style={{ gridTemplateColumns: COLS[play] }}>{cells}</button>
        <button type="button" onClick={onToggle} aria-expanded={open} className="min-w-0 flex-1 py-2 text-left xl:hidden">
          <span className="flex items-center gap-2"><b className="shrink-0">{r.sym}</b><StageBadge x={x} /><span className="ml-auto num text-sm">{rupees(x.b.ltp)}</span><span className={cx('num w-14 text-right text-xs', tone(x.today))}>{sp(x.today, 1)}</span></span>
          <span className="mt-1 flex items-center gap-3 overflow-hidden whitespace-nowrap text-xs text-muted">
            <span className={cx('num font-semibold', i.action === 'SELL' ? 'text-warn' : 'text-accent')}>{i.label}</span>
            <span>{shortDate(i.expiry)}</span>
            {play === 'sell' ? <span>Cushion <b className="num text-fg">{i.cushionPct?.toFixed(1) ?? '—'}%</b></span> : <span>Move <b className="num text-fg">{i.upside != null ? `${fall ? '−' : '+'}${i.upside.toFixed(1)}%` : '—'}</b></span>}
            <span className="hidden sm:inline">Win <b className="num text-fg">{i.win != null ? `${Math.round(i.win * 100)}%` : '—'}</b></span>
            <span className="ml-auto"><FitBadge i={i} /></span>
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
  const H = (k: SortKey, label: string, info?: Parameters<typeof SortHead>[0]['info'], align: 'left' | 'right' = 'right') => <SortHead k={k} sort={sort} onSort={toggle} info={info} align={align}>{label}</SortHead>;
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

          <Tabs
            label="Stage"
            value={stage}
            onChange={setStage}
            options={stages.map((st) => ({ k: st, count: counts[st] ?? 0, label: st === 'all' ? 'All' : st === 'early' ? 'Early' : st === 'STARTING' ? <><span className="text-accent">⚡</span>Starting</> : STAGE_LABEL[st], title: st === 'early' ? 'Starting + Fresh' : undefined }))}
            after={<Info id="stage" />}
          />
          <div className="-mx-4 flex items-center gap-2 overflow-x-auto px-4 py-3 [scrollbar-width:none] sm:mx-0 sm:flex-wrap sm:px-0">
            <Segmented label="Size" value={size} onChange={setSize} options={[{ k: 'all', label: 'All sizes' }, { k: 'LARGE', label: 'Large' }, { k: 'MID', label: 'Mid' }, { k: 'SMALL', label: 'Small' }]} />
            <Chip on={confirmed} onClick={() => setConfirmed(!confirmed)} title="Trend conditions held on the last two closes">Confirmed</Chip>
            <input type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search F&O stock…" aria-label="Search F&O stocks" className="min-h-9 w-44 shrink-0 rounded-xl border border-line bg-surface px-3 text-sm sm:w-56" />
            <span className="ml-auto flex items-center gap-2">
              <span className="text-[13px] text-muted">{rows.length} shown</span>
              <MobileSort sort={sort} set={set} options={SORT_LABEL} />
            </span>
          </div>

          <div role="row" className="label sticky top-0 z-10 hidden items-center gap-1 border-y border-line bg-bg/95 py-2.5 pr-1 backdrop-blur xl:flex">
            <span className="w-10 shrink-0" />
            <span className="grid flex-1 items-center gap-x-2.5" style={{ gridTemplateColumns: COLS[play] }}>
              {H('stock', 'Stock', 'stock', 'left')}{H('today', 'Price', 'price')}{H('score', 'Ichimoku', 'score')}{H('stage', 'Stage', 'stage', 'left')}
              {play !== 'futures' ? <span className="flex items-center gap-1 whitespace-nowrap">Strike <Info id="strike" /></span> : H('expiry', 'Expiry', 'expiry')}
              {play === 'sell' ? (
                <>{H('cushion', 'Cushion', 'cushion')}{H('risk', 'Stop', 'risk')}</>
              ) : (
                <>{H('move', fall ? 'Fall' : 'Move', 'upside')}{H('risk', 'Risk', 'risk')}{H('rr', 'R:R', 'rr')}</>
              )}
              {H('win', 'Win', 'win')}
              {play === 'futures' && H('lot', 'Per lot', 'lot')}
              {H('fit', 'Fit', 'fit')}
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
