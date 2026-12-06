import type { Series } from './types';

const nans = (n: number): Series => new Array<number>(n).fill(NaN);

/** Highest value over trailing `p` bars (inclusive). */
export function highest(x: readonly number[], p: number): Series {
  const out = nans(x.length);
  for (let i = p - 1; i < x.length; i++) {
    let m = -Infinity;
    for (let j = i - p + 1; j <= i; j++) m = Math.max(m, x[j]!);
    out[i] = m;
  }
  return out;
}

export function lowest(x: readonly number[], p: number): Series {
  const out = nans(x.length);
  for (let i = p - 1; i < x.length; i++) {
    let m = Infinity;
    for (let j = i - p + 1; j <= i; j++) m = Math.min(m, x[j]!);
    out[i] = m;
  }
  return out;
}

export function sma(x: readonly number[], p: number): Series {
  const out = nans(x.length);
  let sum = 0;
  for (let i = 0; i < x.length; i++) {
    sum += x[i]!;
    if (i >= p) sum -= x[i - p]!;
    if (i >= p - 1) out[i] = sum / p;
  }
  return out;
}

/** SMA that tolerates leading NaNs. */
export function smaNaN(x: readonly number[], p: number): Series {
  const out = nans(x.length);
  const first = x.findIndex((v) => !Number.isNaN(v));
  if (first < 0) return out;
  sma(x.slice(first), p).forEach((v, i) => (out[first + i] = v));
  return out;
}

/** EMA seeded with the SMA of the first `p` values (TA-Lib / pandas-ta default). Tolerates leading NaNs. */
export function ema(x: readonly number[], p: number): Series {
  const out = nans(x.length);
  const first = x.findIndex((v) => !Number.isNaN(v));
  if (first < 0 || x.length - first < p) return out;
  const k = 2 / (p + 1);
  let prev = 0;
  for (let i = first; i < first + p; i++) prev += x[i]!;
  prev /= p;
  out[first + p - 1] = prev;
  for (let i = first + p; i < x.length; i++) {
    prev = x[i]! * k + prev * (1 - k);
    out[i] = prev;
  }
  return out;
}

/** Wilder smoothing (RMA): seed = SMA of first p, then (prev*(p-1)+x)/p. Tolerates leading NaNs. */
export function rma(x: readonly number[], p: number): Series {
  const out = nans(x.length);
  const first = x.findIndex((v) => !Number.isNaN(v));
  if (first < 0 || x.length - first < p) return out;
  let prev = 0;
  for (let i = first; i < first + p; i++) prev += x[i]!;
  prev /= p;
  out[first + p - 1] = prev;
  for (let i = first + p; i < x.length; i++) {
    prev = (prev * (p - 1) + x[i]!) / p;
    out[i] = prev;
  }
  return out;
}

export function rsi(close: readonly number[], p = 14): Series {
  const gain = nans(close.length);
  const loss = nans(close.length);
  for (let i = 1; i < close.length; i++) {
    const d = close[i]! - close[i - 1]!;
    gain[i] = d > 0 ? d : 0;
    loss[i] = d < 0 ? -d : 0;
  }
  const ag = rma(gain, p);
  const al = rma(loss, p);
  return ag.map((g, i) => {
    const l = al[i]!;
    if (Number.isNaN(g) || Number.isNaN(l)) return NaN;
    return l === 0 ? (g === 0 ? 50 : 100) : 100 - 100 / (1 + g / l);
  });
}

export function trueRange(high: readonly number[], low: readonly number[], close: readonly number[]): Series {
  return high.map((h, i) => {
    if (i === 0) return h - low[i]!;
    const pc = close[i - 1]!;
    return Math.max(h - low[i]!, Math.abs(h - pc), Math.abs(low[i]! - pc));
  });
}

export function atr(high: readonly number[], low: readonly number[], close: readonly number[], p = 14): Series {
  return rma(trueRange(high, low, close), p);
}

export function macd(close: readonly number[], fast = 12, slow = 26, signal = 9) {
  const f = ema(close, fast);
  const s = ema(close, slow);
  const line = f.map((v, i) => v - s[i]!);
  const sig = ema(line, signal);
  return { line, signal: sig, hist: line.map((v, i) => v - sig[i]!) };
}

export function stochastic(high: readonly number[], low: readonly number[], close: readonly number[], k = 14, d = 3, smoothK = 3) {
  const hh = highest(high, k);
  const ll = lowest(low, k);
  const raw = close.map((c, i) => {
    const r = hh[i]! - ll[i]!;
    return Number.isNaN(r) ? NaN : r === 0 ? 50 : (100 * (c - ll[i]!)) / r;
  });
  const sk = smaNaN(raw, smoothK);
  return { k: sk, d: smaNaN(sk, d) };
}

export function adx(high: readonly number[], low: readonly number[], close: readonly number[], p = 14) {
  const n = close.length;
  const pdm = nans(n);
  const mdm = nans(n);
  for (let i = 1; i < n; i++) {
    const up = high[i]! - high[i - 1]!;
    const dn = low[i - 1]! - low[i]!;
    pdm[i] = up > dn && up > 0 ? up : 0;
    mdm[i] = dn > up && dn > 0 ? dn : 0;
  }
  const a = atr(high, low, close, p);
  const sp = rma(pdm, p);
  const sm = rma(mdm, p);
  const plusDI = sp.map((v, i) => (100 * v) / a[i]!);
  const minusDI = sm.map((v, i) => (100 * v) / a[i]!);
  const dx = plusDI.map((v, i) => {
    const s = v + minusDI[i]!;
    return Number.isNaN(s) ? NaN : s === 0 ? 0 : (100 * Math.abs(v - minusDI[i]!)) / s;
  });
  return { plusDI, minusDI, adx: rma(dx, p) };
}

export function bollinger(close: readonly number[], p = 20, mult = 2) {
  const mid = sma(close, p);
  const upper = nans(close.length);
  const lower = nans(close.length);
  for (let i = p - 1; i < close.length; i++) {
    let v = 0;
    for (let j = i - p + 1; j <= i; j++) v += (close[j]! - mid[i]!) ** 2;
    const sd = Math.sqrt(v / p); // population sd (TA-Lib / Bollinger's definition)
    upper[i] = mid[i]! + mult * sd;
    lower[i] = mid[i]! - mult * sd;
  }
  return { mid, upper, lower };
}

export function donchian(high: readonly number[], low: readonly number[], p = 20) {
  const upper = highest(high, p);
  const lower = lowest(low, p);
  return { upper, lower, mid: upper.map((u, i) => (u + lower[i]!) / 2) };
}

export function obv(close: readonly number[], volume: readonly number[]): Series {
  const out: Series = [];
  let acc = 0;
  for (let i = 0; i < close.length; i++) {
    if (i > 0) acc += close[i]! > close[i - 1]! ? volume[i]! : close[i]! < close[i - 1]! ? -volume[i]! : 0;
    out.push(acc);
  }
  return out;
}

export function cmf(high: readonly number[], low: readonly number[], close: readonly number[], volume: readonly number[], p = 20): Series {
  const mfv = close.map((c, i) => {
    const r = high[i]! - low[i]!;
    return r === 0 ? 0 : ((c - low[i]! - (high[i]! - c)) / r) * volume[i]!;
  });
  const out = nans(close.length);
  for (let i = p - 1; i < close.length; i++) {
    let a = 0;
    let b = 0;
    for (let j = i - p + 1; j <= i; j++) {
      a += mfv[j]!;
      b += volume[j]!;
    }
    out[i] = b === 0 ? 0 : a / b;
  }
  return out;
}

export function mfi(high: readonly number[], low: readonly number[], close: readonly number[], volume: readonly number[], p = 14): Series {
  const tp = close.map((c, i) => (high[i]! + low[i]! + c) / 3);
  const out = nans(close.length);
  for (let i = p; i < close.length; i++) {
    let pos = 0;
    let neg = 0;
    for (let j = i - p + 1; j <= i; j++) {
      const flow = tp[j]! * volume[j]!;
      if (tp[j]! > tp[j - 1]!) pos += flow;
      else if (tp[j]! < tp[j - 1]!) neg += flow;
    }
    out[i] = neg === 0 ? (pos === 0 ? 50 : 100) : 100 - 100 / (1 + pos / neg);
  }
  return out;
}

export function roc(close: readonly number[], p = 12): Series {
  return close.map((c, i) => (i < p ? NaN : (100 * (c - close[i - p]!)) / close[i - p]!));
}

export function cci(high: readonly number[], low: readonly number[], close: readonly number[], p = 20): Series {
  const tp = close.map((c, i) => (high[i]! + low[i]! + c) / 3);
  const m = sma(tp, p);
  const out = nans(close.length);
  for (let i = p - 1; i < close.length; i++) {
    let md = 0;
    for (let j = i - p + 1; j <= i; j++) md += Math.abs(tp[j]! - m[i]!);
    md /= p;
    out[i] = md === 0 ? 0 : (tp[i]! - m[i]!) / (0.015 * md);
  }
  return out;
}

/** Relative volume: volume / average of the previous p bars (today excluded). */
export function relativeVolume(volume: readonly number[], p = 20): Series {
  const out = nans(volume.length);
  for (let i = p; i < volume.length; i++) {
    let s = 0;
    for (let j = i - p; j < i; j++) s += volume[j]!;
    out[i] = s === 0 ? NaN : volume[i]! / (s / p);
  }
  return out;
}

/** Session VWAP is intraday-only; on daily bars this is the rolling p-bar volume-weighted typical price. */
export function rollingVwap(high: readonly number[], low: readonly number[], close: readonly number[], volume: readonly number[], p = 20): Series {
  const out = nans(close.length);
  for (let i = p - 1; i < close.length; i++) {
    let pv = 0;
    let v = 0;
    for (let j = i - p + 1; j <= i; j++) {
      pv += ((high[j]! + low[j]! + close[j]!) / 3) * volume[j]!;
      v += volume[j]!;
    }
    out[i] = v === 0 ? NaN : pv / v;
  }
  return out;
}

/** 52-week (252-session) high/low (expanding until enough history) and close position within the range (0..1). */
export function range52(high: readonly number[], low: readonly number[], close: readonly number[], p = 252) {
  const hi: Series = [];
  const lo: Series = [];
  for (let i = 0; i < close.length; i++) {
    let h = -Infinity;
    let l = Infinity;
    for (let j = Math.max(0, i - p + 1); j <= i; j++) {
      h = Math.max(h, high[j]!);
      l = Math.min(l, low[j]!);
    }
    hi.push(h);
    lo.push(l);
  }
  return { high: hi, low: lo, position: close.map((c, i) => (hi[i]! === lo[i]! ? NaN : (c - lo[i]!) / (hi[i]! - lo[i]!))) };
}

/** Classic floor pivots from the previous completed bar. */
export function pivots(high: number, low: number, close: number) {
  const p = (high + low + close) / 3;
  return { p, r1: 2 * p - low, s1: 2 * p - high, r2: p + (high - low), s2: p - (high - low) };
}

/** Swing highs/lows: a bar that is the strict extreme of k bars either side. Only confirmed k bars later. */
export function swings(high: readonly number[], low: readonly number[], k = 3) {
  const highs: { index: number; price: number }[] = [];
  const lows: { index: number; price: number }[] = [];
  for (let i = k; i < high.length - k; i++) {
    let isH = true;
    let isL = true;
    for (let j = i - k; j <= i + k; j++) {
      if (j === i) continue;
      if (high[j]! >= high[i]!) isH = false;
      if (low[j]! <= low[i]!) isL = false;
    }
    if (isH) highs.push({ index: i, price: high[i]! });
    if (isL) lows.push({ index: i, price: low[i]! });
  }
  return { highs, lows };
}
