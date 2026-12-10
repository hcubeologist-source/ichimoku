import { Suspense, lazy, useMemo } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { analyse, completedBars, displayScore, hasHalfPoint, indicatorPanel, latestSignals, mergeNews, type CrossEvent, type ScoreParts } from '@ichimoku/core';
import { ApiError } from './api';
import { Change, ErrorBlock, FreshnessBadge, Star } from './components';
import { toBoardRow } from './board';
import { useUI } from './store';
import { useCandles, useLiveQuotes, useMarket, useNews, useSnapshot } from './data';
import { NewsRow } from './News';
import { BAND_LABEL, pct, rupees, tone } from './format';
import { PlanCard } from './PlanCard';
import { Card, Chip } from './ui';

// Chart code (lightweight-charts) is only downloaded when a stock page opens.
const Chart = lazy(() => import('./Chart'));

const EVENT = { PRICE_CLOUD: 'Kumo breakout', PRICE_KIJUN: 'Kijun sen cross', TENKAN_KIJUN: 'Tenkan / Kijun cross', CHIKOU_PRICE: 'Chikou span cross', SPAN_AB: 'Senkou span cross' } as const;
const STRENGTH = { STRONG: 'Strong', NEUTRAL: 'Neutral', WEAK: 'Weak' } as const;
const LEAN = { BULL: { c: 'text-bull', i: '▲' }, BEAR: { c: 'text-bear', i: '▼' }, NEUTRAL: { c: 'text-muted', i: '■' }, CAUTION: { c: 'text-warn', i: '◐' } } as const;
const dd = (d: string) => new Date(d + 'T00:00:00').toLocaleDateString('en-IN', { day: 'numeric', month: 'short' });
const label = (e: CrossEvent) => (e.direction === 'BEAR' && e.kind === 'PRICE_CLOUD' ? 'Kumo breakdown' : EVENT[e.kind]);
const PARTS: [keyof ScoreParts, string][] = [['cloud', 'Price vs cloud'], ['tenkanKijun', 'Tenkan vs Kijun'], ['spanColour', 'Span A vs B'], ['volume', 'Volume vs 20-day avg'], ['kijunDistance', 'Distance from Kijun']];

export function Stock() {
  const { key } = useParams({ from: '/stock/$key' });
  const candles = useCandles(key);
  const snap = useSnapshot();
  const market = useMarket();
  const live = useLiveQuotes([key], market.tokenValid);
  const row = snap.data?.rows.find((r) => r.key === key);
  const quote = live.data?.quotes.find((q) => q.key === key);
  const plan = snap.data?.plans?.find((p) => p.key === key);
  const news = useNews([key]);
  const watchMeta = useUI((s) => (s.watchlist.includes(key) ? s.watchMeta[key] : undefined));
  const board = row ? toBoardRow(row, quote, watchMeta) : null;

  const analysis = useMemo(() => {
    if (!candles.data) return null;
    const done = completedBars(candles.data, Date.now());
    return done.length >= 80 ? { done, a: analyse(done), ind: indicatorPanel(done) } : { done, a: null, ind: null };
  }, [candles.data]);

  const Header = (
    <div className="mb-3">
      <Link to="/scanner" className="text-sm text-muted underline">← Scanner</Link>
      <div className="mt-1 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{row?.sym ?? watchMeta?.sym ?? key.split('|')[1]}</h1>
        <Star row={row ?? { key, sym: watchMeta?.sym ?? key.split('|')[1] ?? key }} price={quote?.ltp ?? row?.close} />
        {row && <span className="text-muted">{row.name}</span>}
        <FreshnessBadge quote={quote} marketOpen={market.open} tokenValid={market.tokenValid} />
      </div>
      <div className="mt-1 flex items-baseline gap-3 text-xl">
        <span>{rupees(quote?.ltp ?? row?.close)}</span>
        {(quote ?? row) && <Change quote={quote?.change != null ? quote : undefined} row={row} className="text-base" />}
      </div>
      {(board?.sinceSignal != null || board?.sinceAdded != null) && (
        <div className="mt-2 flex flex-wrap gap-2 text-sm">
          {board?.sinceSignal != null && <span className="rounded-lg border border-line px-2 py-1">Since signal <b className={board.sinceSignal >= 0 ? 'text-bull' : 'text-bear'}>{pct(board.sinceSignal, 1)}</b> <span className="text-muted">({row!.age} sessions, from ₹{board.signalPrice!.toFixed(2)})</span></span>}
          {board?.sinceAdded != null && <span className="rounded-lg border border-line px-2 py-1">Since you starred it <b className={board.sinceAdded >= 0 ? 'text-bull' : 'text-bear'}>{pct(board.sinceAdded, 1)}</b> <span className="text-muted">(from ₹{watchMeta!.price!.toFixed(2)})</span></span>}
        </div>
      )}
    </div>
  );

  if (candles.isLoading) return <div>{Header}<div aria-busy="true" className="h-[360px] animate-pulse rounded-xl bg-surface2" /></div>;
  if (candles.isError) return <div>{Header}<ErrorBlock code={candles.error instanceof ApiError ? candles.error.code : 'network'} onRetry={() => candles.refetch()} /></div>;
  if (!analysis?.a) return <div>{Header}<p className="rounded-xl border border-line p-4 text-muted">Not enough completed daily history ({analysis?.done.length ?? 0} bars; need 80) for an Ichimoku read.</p></div>;

  const { a, done, ind } = analysis;
  const headlines = mergeNews(news.data?.news[key] ?? [], plan?.news?.items ?? [], 15);
  const last = a.last!;
  // One score everywhere: the same rule as the Desk, Scanner, F&O and the MCP (toBoardRow): live from today's
  // quote while a session after the snapshot exists, else the snapshot's last close. The candles only fill in the
  // breakdown for the close the headline refers to.
  const closeState = row ? (a.states.find((st) => st?.date === row.date) ?? null) : null;
  const sc = board?.now
    ? { score: board.now.score, parts: board.now.parts, band: board.now.band, cloud: board.now.cloud, kijunPct: board.now.kijunPct, when: market.open ? 'live today, provisional until the 15:30 close' : "today's close, from live prices (daily data refreshes after the evening run)" }
    : row && closeState
      ? { score: row.score, parts: closeState.parts, band: row.band, cloud: row.cloud, kijunPct: row.kijunPct, when: `at the ${dd(row.date)} close` }
      : { score: last.score, parts: last.parts, band: last.band, cloud: last.cloudState, kijunPct: Math.round(last.kijunDistance * 10000) / 100, when: `at the ${dd(last.date)} close` };
  return (
    <div className="space-y-4">
      {Header}
      <Suspense fallback={<div aria-busy="true" className="h-[360px] animate-pulse rounded-xl bg-surface2" />}>
        <Chart candles={done} ich={a.ich} />
      </Suspense>
      {candles.data?.partialLast && <p className="text-xs text-muted">Today's in-progress bar is hidden: signals use completed closes only.</p>}

      <section aria-labelledby="sc" className="rounded-xl border border-line p-4">
        <h3 id="sc" className="font-semibold">Ichimoku score: {displayScore(sc.score)} / 7{hasHalfPoint(sc.score) ? ' (+½ volume)' : ''} · {BAND_LABEL[sc.band]}</h3>
        <p className="text-sm text-muted">
          {sc.when}
          {board?.now && row && <> · at the {dd(row.date)} close it was <b className="text-fg">{displayScore(row.score)}</b></>}
          {' · '}{a.confirmedBullish ? '✔ confirmed bullish on two closes' : a.confirmedBearish ? '✖ confirmed bearish on two closes' : 'not confirmed on two closes'}
        </p>
        <table className="mt-2 w-full text-sm">
          <tbody>
            {PARTS.map(([k, label]) => (
              <tr key={k} className="border-t border-line">
                <td className="py-1">{label}</td>
                <td className={`py-1 text-right ${sc.parts[k] > 0 ? 'text-bull' : sc.parts[k] < 0 ? 'text-bear' : 'text-muted'}`}>{sc.parts[k] > 0 ? '+' : ''}{sc.parts[k]}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-muted">Price vs the standard (displaced) cloud: {sc.cloud.toLowerCase()} · {sc.kijunPct >= 0 ? '+' : ''}{sc.kijunPct.toFixed(1)}% from Kijun. The same score is shown on the Desk, Scanner, F&amp;O and to AI agents.</p>
      </section>

      <section aria-labelledby="sg" className="rounded-xl border border-line p-4">
        <h3 id="sg" className="font-semibold">Ichimoku signals</h3>
        <p className="text-xs text-muted">Latest of each signal. Strength by where it happened against the cloud: above = strong, inside = neutral, below = weak (mirrored for bearish).</p>
        <div className="overflow-x-auto">
          <table className="num mt-2 w-full min-w-[460px] text-sm">
            <thead><tr className="label text-left"><th className="py-1">Date</th><th>Close</th><th>Signal</th><th></th><th>Strength</th></tr></thead>
            <tbody>
              {latestSignals(a.events).map((e) => (
                <tr key={e.kind} className="border-t border-line">
                  <td className="py-1.5">{e.date}</td>
                  <td>{e.close.toFixed(2)}</td>
                  <td><Chip tone={e.direction === 'BULL' ? 'bull' : 'bear'}>{e.direction === 'BULL' ? '▲ Bull' : '▼ Bear'}</Chip></td>
                  <td>{label(e)}</td>
                  <td className={e.strength === 'STRONG' ? 'font-semibold' : 'text-muted'}>{e.strength ? STRENGTH[e.strength] : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="mt-3 text-sm">
          {a.journey ? (
            <p>
              {a.journey.direction === 'BULL' ? 'Full bullish alignment (price above the cloud, Tenkan above Kijun, green future cloud)' : 'Full bearish alignment (price below the cloud, Tenkan below Kijun, red future cloud)'} since {a.journey.startDate} at {rupees(a.journey.startClose)}: {a.journey.tenure} sessions,{' '}
              <span className={tone(a.journey.moveSinceStart)}>{pct(a.journey.moveSinceStart * 100)} since</span>.
            </p>
          ) : <p className="text-muted">No full bullish or bearish alignment right now.</p>}
        </div>
        <details className="mt-2">
          <summary className="cursor-pointer text-sm text-muted">Full signal history</summary>
          <ol className="mt-2 space-y-1 text-sm">
            {[...a.events].slice(-25).reverse().map((e: CrossEvent) => (
              <li key={`${e.index}-${e.kind}-${e.direction}`} className="flex gap-2">
                <span className="w-24 shrink-0 text-muted">{e.date}</span>
                <span className={e.direction === 'BULL' ? 'text-bull' : 'text-bear'}>{e.direction === 'BULL' ? '▲' : '▼'} {label(e)}</span>
                {e.strength && <span className="text-xs text-muted">{STRENGTH[e.strength]}</span>}
              </li>
            ))}
          </ol>
        </details>
      </section>

      {ind && ind.readings.length > 0 && (
        <section aria-labelledby="ind" className="rounded-xl border border-line p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 id="ind" className="font-semibold">Supporting indicators</h3>
            <span className="text-sm"><span className="text-bull">{ind.bull} bullish</span> · <span className="text-bear">{ind.bear} bearish</span> · {ind.readings.length - ind.bull - ind.bear} neutral or caution</span>
          </div>
          <p className="text-xs text-muted">A second opinion on the last completed close. They do not change the Ichimoku score or the gates.</p>
          <ul className="mt-2 grid gap-x-6 gap-y-2 sm:grid-cols-2">
            {ind.readings.map((r) => (
              <li key={r.id} className="flex gap-2 text-sm">
                <span aria-label={r.lean} className={`w-4 shrink-0 text-center ${LEAN[r.lean].c}`}>{LEAN[r.lean].i}</span>
                <span className="min-w-0"><span className="font-medium">{r.name}</span> <span className="num">{r.value}</span><span className="block text-xs text-muted">{r.text}</span></span>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-labelledby="nw" className="rounded-xl border border-line p-4">
        <div className="flex flex-wrap items-baseline justify-between gap-2">
          <h3 id="nw" className="font-semibold">News, last 7 days</h3>
          <span className="text-xs text-muted">{news.isFetching ? 'checking Upstox…' : news.isError ? '⚠ live news unavailable' : 'Upstox News API'}</span>
        </div>
        {headlines.length === 0 ? (
          <p className="mt-1 text-sm text-muted">{news.isError && !plan?.news?.ok ? 'Could not read news: not verified as news-free.' : news.isLoading ? 'Loading…' : 'No headlines in the last 7 days.'}</p>
        ) : <ul className="mt-1">{headlines.map((n) => <NewsRow key={n.url + n.ts} n={n} />)}</ul>}
      </section>

      {plan ? (
        <PlanCard plan={plan} evidence={snap.data?.evidence?.pooled} />
      ) : (
        <Card>
          <h3 className="font-semibold">Trade Plan</h3>
          <p className="mt-1 text-sm text-muted">{row && row.score >= 4 && row.liq !== 'POOR' ? "This stock is outside today's top candidates, so no plan was generated. It does not say BUY." : 'No plan: the stock does not meet the minimum signal or liquidity requirements. It does not say BUY.'}</p>
        </Card>
      )}
    </div>
  );
}
