import { useEffect, useRef } from 'react';
import { CandlestickSeries, HistogramSeries, LineSeries, createChart, type Time } from 'lightweight-charts';
import type { Candle, IchimokuSeries } from '@ichimoku/core';

/** Next `n` weekdays after `last` (holidays unknown): only used to place the displaced cloud on the time axis. */
function futureDates(last: string, n: number): string[] {
  const out: string[] = [];
  const d = new Date(last + 'T00:00:00Z');
  while (out.length < n) {
    d.setUTCDate(d.getUTCDate() + 1);
    if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) out.push(d.toISOString().slice(0, 10));
  }
  return out;
}

const pts = (dates: string[], vals: number[]) => dates.map((t, i) => ({ time: t as Time, value: vals[i]! })).filter((p) => Number.isFinite(p.value));

export default function Chart({ candles, ich, dark = true }: { candles: Candle[]; ich: IchimokuSeries; dark?: boolean }) {
  const el = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!el.current || candles.length === 0) return;
    const fg = dark ? '#a1a1aa' : '#52525b';
    const chart = createChart(el.current, {
      autoSize: true,
      layout: { background: { color: 'transparent' }, textColor: fg },
      grid: { vertLines: { color: dark ? '#18181b' : '#e4e4e7' }, horzLines: { color: dark ? '#18181b' : '#e4e4e7' } },
      rightPriceScale: { borderVisible: false },
      timeScale: { borderVisible: false, rightOffset: 8 },
    });
    const dates = candles.map((c) => c.date);
    const all = [...dates, ...futureDates(dates.at(-1)!, 26)];

    // The cloud is two lines (Span A, Span B) on the standard 26-bar displaced axis.
    chart.addSeries(LineSeries, { color: 'rgba(34,197,94,0.7)', lineWidth: 1, priceLineVisible: false, lastValueVisible: false }).setData(pts(all, ich.cloudA));
    chart.addSeries(LineSeries, { color: 'rgba(239,68,68,0.7)', lineWidth: 1, priceLineVisible: false, lastValueVisible: false }).setData(pts(all, ich.cloudB));

    const price = chart.addSeries(CandlestickSeries, { upColor: '#22c55e', downColor: '#ef4444', borderVisible: false, wickUpColor: '#22c55e', wickDownColor: '#ef4444' });
    price.setData(candles.map((c) => ({ time: c.date as Time, open: c.open, high: c.high, low: c.low, close: c.close })));

    chart.addSeries(LineSeries, { color: '#38bdf8', lineWidth: 1, priceLineVisible: false, lastValueVisible: false }).setData(pts(dates, ich.tenkan));
    chart.addSeries(LineSeries, { color: '#f59e0b', lineWidth: 2, priceLineVisible: false, lastValueVisible: false }).setData(pts(dates, ich.kijun));
    chart.addSeries(LineSeries, { color: 'rgba(168,85,247,0.8)', lineWidth: 1, priceLineVisible: false, lastValueVisible: false }).setData(pts(dates, ich.chikou));

    const vol = chart.addSeries(HistogramSeries, { priceFormat: { type: 'volume' }, priceScaleId: 'vol', priceLineVisible: false, lastValueVisible: false });
    chart.priceScale('vol').applyOptions({ scaleMargins: { top: 0.82, bottom: 0 } });
    vol.setData(candles.map((c) => ({ time: c.date as Time, value: c.volume, color: c.close >= c.open ? 'rgba(34,197,94,0.35)' : 'rgba(239,68,68,0.35)' })));

    chart.timeScale().setVisibleLogicalRange({ from: Math.max(0, candles.length - 130), to: candles.length + 28 });
    return () => chart.remove();
  }, [candles, ich, dark]);
  return <div ref={el} role="img" aria-label="Candlestick chart with Ichimoku cloud, Tenkan, Kijun and Chikou lines" className="h-[360px] w-full sm:h-[460px]" />;
}
