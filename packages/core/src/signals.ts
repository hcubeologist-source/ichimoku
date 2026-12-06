/**
 * Supporting indicators read on the last COMPLETED bar. They do not change the Ichimoku score or the gates; they are
 * a second opinion so the user can see whether momentum, trend strength and money flow agree with the cloud.
 */
import { adx, bollinger, cmf, macd, mfi, obv, range52, rollingVwap, rsi, sma, stochastic } from './indicators';
import type { Candle } from './types';

export type Lean = 'BULL' | 'BEAR' | 'NEUTRAL' | 'CAUTION';
export interface Reading {
  id: string;
  name: string;
  value: string;
  lean: Lean;
  text: string;
}
export interface Confluence {
  readings: Reading[];
  bull: number;
  bear: number;
  /** -100..100: (bull - bear) / readings. */
  score: number;
}

const f = (x: number, d = 1) => (Number.isFinite(x) ? x.toFixed(d) : '—');

export function indicatorPanel(c: readonly Candle[]): Confluence {
  const n = c.length - 1;
  if (n < 60) return { readings: [], bull: 0, bear: 0, score: 0 };
  const hi = c.map((x) => x.high);
  const lo = c.map((x) => x.low);
  const cl = c.map((x) => x.close);
  const vol = c.map((x) => x.volume);
  const close = cl[n]!;
  const out: Reading[] = [];
  const add = (id: string, name: string, value: string, lean: Lean, text: string) => out.push({ id, name, value, lean, text });

  const r = rsi(cl)[n]!;
  add('rsi', 'RSI 14', f(r), r >= 75 ? 'CAUTION' : r >= 55 ? 'BULL' : r <= 25 ? 'CAUTION' : r <= 45 ? 'BEAR' : 'NEUTRAL',
    r >= 75 ? 'Overbought: momentum strong but late to enter.' : r >= 55 ? 'Bullish momentum.' : r <= 25 ? 'Oversold: weak, bounce possible.' : r <= 45 ? 'Bearish momentum.' : 'No momentum edge.');

  const m = macd(cl);
  const ml = m.line[n]!;
  const ms = m.signal[n]!;
  const rising = m.hist[n]! > m.hist[n - 1]!;
  add('macd', 'MACD 12/26/9', `${f(ml, 2)} / ${f(ms, 2)}`, ml > ms ? (ml > 0 ? 'BULL' : 'NEUTRAL') : ml < 0 ? 'BEAR' : 'NEUTRAL',
    `${ml > ms ? 'Above' : 'Below'} signal, ${ml > 0 ? 'above' : 'below'} zero; histogram ${rising ? 'rising' : 'falling'}.`);

  const a = adx(hi, lo, cl);
  const av = a.adx[n]!;
  const pd = a.plusDI[n]!;
  const md = a.minusDI[n]!;
  add('adx', 'ADX 14', `${f(av)} (+DI ${f(pd)} / -DI ${f(md)})`, av < 20 ? 'NEUTRAL' : pd > md ? 'BULL' : 'BEAR',
    av < 20 ? 'Weak trend: breakouts fail more often.' : `${av >= 25 ? 'Strong' : 'Developing'} ${pd > md ? 'up' : 'down'}trend.`);

  const s = stochastic(hi, lo, cl);
  const k = s.k[n]!;
  const d = s.d[n]!;
  add('stoch', 'Stochastic 14/3/3', `${f(k)} / ${f(d)}`, k >= 85 ? 'CAUTION' : k > d && k > 50 ? 'BULL' : k < d && k < 50 ? 'BEAR' : 'NEUTRAL',
    k >= 85 ? 'Overbought zone.' : k <= 15 ? 'Oversold zone.' : `%K ${k > d ? 'above' : 'below'} %D.`);

  const b = bollinger(cl);
  const width = b.upper[n]! - b.lower[n]!;
  const pb = width > 0 ? (close - b.lower[n]!) / width : 0.5;
  const bw = (width / b.mid[n]!) * 100;
  const bwAvg = (() => {
    let sum = 0;
    let cnt = 0;
    for (let i = n - 120; i <= n; i++) if (i >= 0 && Number.isFinite(b.upper[i]!)) { sum += ((b.upper[i]! - b.lower[i]!) / b.mid[i]!) * 100; cnt++; }
    return cnt ? sum / cnt : bw;
  })();
  add('bb', 'Bollinger %B', f(pb * 100, 0) + '%', pb > 1 ? 'CAUTION' : pb > 0.6 ? 'BULL' : pb < 0.2 ? 'BEAR' : 'NEUTRAL',
    `${pb > 1 ? 'Closed above the upper band.' : pb < 0 ? 'Closed below the lower band.' : `${f(pb * 100, 0)}% of the band.`} Width ${f(bw)}%${bw < bwAvg * 0.7 ? ' (squeeze: expansion likely)' : ''}.`);

  const cf = cmf(hi, lo, cl, vol)[n]!;
  add('cmf', 'Chaikin money flow 20', f(cf, 2), cf > 0.05 ? 'BULL' : cf < -0.05 ? 'BEAR' : 'NEUTRAL', cf > 0.05 ? 'Accumulation.' : cf < -0.05 ? 'Distribution.' : 'Flat money flow.');

  const mf = mfi(hi, lo, cl, vol)[n]!;
  add('mfi', 'Money flow index 14', f(mf), mf >= 80 ? 'CAUTION' : mf >= 55 ? 'BULL' : mf <= 20 ? 'CAUTION' : mf <= 45 ? 'BEAR' : 'NEUTRAL', mf >= 80 ? 'Overbought on volume.' : mf <= 20 ? 'Oversold on volume.' : mf >= 55 ? 'Buying pressure.' : mf <= 45 ? 'Selling pressure.' : 'Balanced.');

  const ob = obv(cl, vol);
  const obSlope = ob[n]! - ob[n - 20]!;
  const px20 = close - cl[n - 20]!;
  add('obv', 'OBV 20-day trend', obSlope > 0 ? 'rising' : 'falling', obSlope > 0 && px20 >= 0 ? 'BULL' : obSlope < 0 && px20 <= 0 ? 'BEAR' : 'CAUTION',
    obSlope > 0 && px20 < 0 ? 'Volume rising while price falls: possible accumulation.' : obSlope < 0 && px20 > 0 ? 'Price up on falling volume: divergence.' : 'Volume confirms the price trend.');

  const vw = rollingVwap(hi, lo, cl, vol)[n]!;
  add('vwap', '20-day VWAP', f(vw, 2), close > vw ? 'BULL' : 'BEAR', `Close ${f(((close - vw) / vw) * 100)}% ${close > vw ? 'above' : 'below'} the volume-weighted average of 20 sessions.`);

  const s50 = sma(cl, 50)[n]!;
  const s200 = sma(cl, 200)[n]!;
  if (Number.isFinite(s200)) {
    add('ma', '50 / 200 DMA', `${f(s50, 0)} / ${f(s200, 0)}`, close > s50 && s50 > s200 ? 'BULL' : close < s50 && s50 < s200 ? 'BEAR' : 'NEUTRAL',
      `${s50 > s200 ? 'Golden' : 'Death'} cross regime; price ${close > s50 ? 'above' : 'below'} the 50 DMA.`);
  } else if (Number.isFinite(s50)) {
    add('ma', '50 DMA', f(s50, 0), close > s50 ? 'BULL' : 'BEAR', `Price ${close > s50 ? 'above' : 'below'} the 50 DMA (under 200 bars of history).`);
  }

  const pos = range52(hi, lo, cl).position[n]!;
  add('52w', '52-week range', `${f(pos * 100, 0)}%`, pos >= 0.8 ? 'BULL' : pos <= 0.2 ? 'BEAR' : 'NEUTRAL', pos >= 0.95 ? 'At or near a 52-week high: no overhead supply.' : pos >= 0.8 ? 'Upper part of the yearly range.' : pos <= 0.2 ? 'Near the yearly low.' : 'Mid-range.');

  const bull = out.filter((x) => x.lean === 'BULL').length;
  const bear = out.filter((x) => x.lean === 'BEAR').length;
  return { readings: out, bull, bear, score: Math.round(((bull - bear) / out.length) * 100) };
}
