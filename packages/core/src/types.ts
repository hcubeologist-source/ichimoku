/** One completed daily bar. `date` is YYYY-MM-DD in IST. */
export interface Candle {
  date: string;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

export type Series = number[]; // aligned to input, NaN during warm-up

export const columns = (c: readonly Candle[]) => ({
  open: c.map((x) => x.open),
  high: c.map((x) => x.high),
  low: c.map((x) => x.low),
  close: c.map((x) => x.close),
  volume: c.map((x) => x.volume),
});
