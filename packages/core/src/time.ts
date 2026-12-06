import type { Candle } from './types';

const IST_MS = 5.5 * 3600_000;

export const istDate = (now: number) => new Date(now + IST_MS).toISOString().slice(0, 10);

/** True while today's daily bar can still change (before 15:45 IST, after the closing auction). */
export const isPartialDaily = (lastDate: string, now: number) => {
  const ist = new Date(now + IST_MS);
  const minutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return lastDate === istDate(now) && minutes < 15 * 60 + 45;
};

/** Completed bars only: removes today's in-progress bar so it can never feed a confirmed signal. */
export function dropPartial(candles: readonly Candle[], now: number): Candle[] {
  const last = candles.at(-1);
  return last && isPartialDaily(last.date, now) ? candles.slice(0, -1) : [...candles];
}
