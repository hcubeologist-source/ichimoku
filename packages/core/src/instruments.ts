/** Instrument-master handling (Upstox BOD JSON). Pure: the caller downloads and gunzips. */

export interface RawInstrument {
  segment: string;
  name?: string;
  exchange?: string;
  isin?: string;
  instrument_type?: string;
  instrument_key: string;
  lot_size?: number;
  tick_size?: number;
  trading_symbol?: string;
  security_type?: string;
}

export interface Instrument {
  key: string;
  symbol: string;
  name: string;
  exchange: 'NSE' | 'BSE';
  series: string;
  isin: string;
  tick: number;
  lot: number;
}

export interface UniverseOptions {
  /** NSE series to include. Default: plain equity and trade-for-trade. */
  nseSeries?: string[];
  includeBse?: boolean;
  bseSeries?: string[];
}

/**
 * Active cash equities. NSE wins when the same ISIN trades on both (deeper liquidity); BSE-only ISINs are
 * kept only when includeBse is set. Upstox `tick_size` is in paise for equities, so we convert to rupees.
 */
export function buildUniverse(raw: readonly RawInstrument[], o: UniverseOptions = {}): Instrument[] {
  const nse = new Set(o.nseSeries ?? ['EQ', 'BE']);
  const bse = new Set(o.bseSeries ?? ['A', 'B', 'T', 'X', 'XT', 'EQ']);
  const out = new Map<string, Instrument>();
  const take = (r: RawInstrument, exchange: 'NSE' | 'BSE') => {
    if (!r.isin || !r.trading_symbol || r.security_type === 'SUSPENDED') return;
    if (out.has(r.isin)) return;
    out.set(r.isin, {
      key: r.instrument_key,
      symbol: r.trading_symbol,
      name: r.name ?? r.trading_symbol,
      exchange,
      series: r.instrument_type ?? '',
      isin: r.isin,
      tick: (r.tick_size ?? 5) / 100,
      lot: r.lot_size ?? 1,
    });
  };
  for (const r of raw) if (r.segment === 'NSE_EQ' && nse.has(r.instrument_type ?? '')) take(r, 'NSE');
  if (o.includeBse) for (const r of raw) if (r.segment === 'BSE_EQ' && bse.has(r.instrument_type ?? '')) take(r, 'BSE');
  return [...out.values()].sort((a, b) => a.symbol.localeCompare(b.symbol));
}

/** Batches of at most `n` keys, e.g. 500 per Upstox quote call. */
export function chunk<T>(xs: readonly T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
}
