import { Suspense, lazy, useMemo } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { analyse, dropPartial, type CrossEvent, type ScoreParts } from '@ichimoku/core';
import { ApiError } from './api';
import { ErrorBlock, FreshnessBadge } from './components';
import { useCandles, useLiveQuotes, useMarket, useSnapshot } from './data';
import { BAND_LABEL, arrow, pct, rupees, tone } from './format';
import { PlanCard } from './PlanCard';
import { Card } from './ui';

// Chart code (lightweight-charts) is only downloaded when a stock page opens.
const Chart = lazy(() => import('./Chart'));

const EVENT = { PRICE_CLOUD: 'Price / cloud', PRICE_KIJUN: 'Price / Kijun', TENKAN_KIJUN: 'Tenkan / Kijun', CHIKOU_PRICE: 'Chikou / price', SPAN_AB: 'Span A / B' } as const;
const PARTS: [keyof ScoreParts, string][] = [['cloud', 'Close vs cloud'], ['tenkanKijun', 'Tenkan vs Kijun'], ['spanColour', 'Span A vs B'], ['volume', 'Volume vs 20-day avg'], ['kijunDistance', 'Distance from Kijun']];

export function Stock() {
  const { key } = useParams({ from: '/stock/$key' });
  const candles = useCandles(key);
  const snap = useSnapshot();
  const market = useMarket();
  const live = useLiveQuotes([key], market.tokenValid);
  const row = snap.data?.rows.find((r) => r.key === key);
  const quote = live.data?.quotes.find((q) => q.key === key);
  const plan = snap.data?.plans?.find((p) => p.key === key);

  const analysis = useMemo(() => {
    if (!candles.data) return null;
    const done = dropPartial(candles.data.candles, Date.now());
    return done.length >= 80 ? { done, a: analyse(done) } : { done, a: null };
  }, [candles.data]);

  const Header = (
    <div className="mb-3">
      <Link to="/scanner" className="text-sm text-muted underline">← Scanner</Link>
      <div className="mt-1 flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">{row?.sym ?? key.split('|')[1]}</h1>
        {row && <span className="text-muted">{row.name}</span>}
        <FreshnessBadge quote={quote} marketOpen={market.open} tokenValid={market.tokenValid} />
      </div>
      <div className="mt-1 flex items-baseline gap-3 text-xl">
        <span>{rupees(quote?.ltp ?? row?.close)}</span>
        {(quote ?? row) && <span className={`text-base ${tone(quote ? quote.changePct : row ? row.close - row.prevClose : 0)}`}>{arrow(quote?.changePct)} {pct(quote?.changePct)}</span>}
        {!quote && row && <span className="text-xs text-muted">last close {row.date}</span>}
      </div>
    </div>
  );

  if (candles.isLoading) return <div>{Header}<div aria-busy="true" className="h-[360px] animate-pulse rounded-xl bg-surface2" /></div>;
  if (candles.isError) return <div>{Header}<ErrorBlock code={candles.error instanceof ApiError ? candles.error.code : 'network'} onRetry={() => candles.refetch()} /></div>;
  if (!analysis?.a) return <div>{Header}<p className="rounded-xl border border-line p-4 text-muted">Not enough completed daily history ({analysis?.done.length ?? 0} bars; need 80) for an Ichimoku read.</p></div>;

  const { a, done } = analysis;
  const last = a.last!;
  return (
    <div className="space-y-4">
      {Header}
      <Suspense fallback={<div aria-busy="true" className="h-[360px] animate-pulse rounded-xl bg-surface2" />}>
        <Chart candles={done} ich={a.ich} />
      </Suspense>
      {candles.data?.partialLast && <p className="text-xs text-muted">Today's in-progress bar is hidden: signals use completed closes only.</p>}

      <section aria-labelledby="sc" className="rounded-xl border border-line p-4">
        <h3 id="sc" className="font-semibold">Ichimoku score: {last.score} / 7 · {BAND_LABEL[last.band]}</h3>
        <p className="text-sm text-muted">{a.confirmedBullish ? '✔ Confirmed bullish (two consecutive closes)' : a.confirmedBearish ? '✖ Confirmed bearish' : '… Not confirmed'}, as of {last.date}</p>
        <table className="mt-2 w-full text-sm">
          <tbody>
            {PARTS.map(([k, label]) => (
              <tr key={k} className="border-t border-line">
                <td className="py-1">{label}</td>
                <td className={`py-1 text-right ${last.parts[k] > 0 ? 'text-bull' : last.parts[k] < 0 ? 'text-bear' : 'text-muted'}`}>{last.parts[k] > 0 ? '+' : ''}{last.parts[k]}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="mt-2 text-xs text-muted">Cloud: {last.cloudState.toLowerCase()} · {last.kijunDistance >= 0 ? '+' : ''}{(last.kijunDistance * 100).toFixed(1)}% from Kijun</p>
      </section>

      <section aria-labelledby="jr" className="rounded-xl border border-line p-4">
        <h3 id="jr" className="font-semibold">Setup journey</h3>
        {a.journey ? (
          <p className="text-sm text-fg">
            {a.journey.direction === 'BULL' ? 'Bullish' : 'Bearish'} conditions started {a.journey.startDate} at {rupees(a.journey.startClose)}, held {a.journey.tenure} sessions,{' '}
            <span className={tone(a.journey.moveSinceStart)}>{pct(a.journey.moveSinceStart * 100)} since</span>.
          </p>
        ) : <p className="text-sm text-muted">No active directional setup.</p>}
        <ol className="mt-2 space-y-1 text-sm">
          {[...a.events].slice(-10).reverse().map((e: CrossEvent) => (
            <li key={`${e.index}-${e.kind}`} className="flex gap-2">
              <span className="w-24 text-muted">{e.date}</span>
              <span className={e.direction === 'BULL' ? 'text-bull' : 'text-bear'}>{e.direction === 'BULL' ? '▲' : '▼'} {EVENT[e.kind]}</span>
            </li>
          ))}
        </ol>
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
