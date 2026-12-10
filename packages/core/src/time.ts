import type { Candle } from './types';

const IST_MS = 5.5 * 3600_000;

export const istDate = (now: number) => new Date(now + IST_MS).toISOString().slice(0, 10);

/** True while today's daily bar can still change (before 15:45 IST, after the closing auction). */
export const isPartialDaily = (lastDate: string, now: number) => {
  const ist = new Date(now + IST_MS);
  const minutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  return lastDate === istDate(now) && minutes < 15 * 60 + 45;
};

/**
 * Completed bars of a candles payload. `partialLast` was set when the candles were fetched; a payload cached during
 * the session must not have its last bar treated as complete just because the clock has since passed the close.
 * Both checks apply, so the result is safe for old payloads too.
 */
export function completedBars(p: { candles: readonly Candle[]; partialLast?: boolean }, now: number): Candle[] {
  const c = p.partialLast ? p.candles.slice(0, -1) : p.candles;
  return dropPartial(c, now);
}

/** Completed bars only: removes today's in-progress bar so it can never feed a confirmed signal. */
export function dropPartial(candles: readonly Candle[], now: number): Candle[] {
  const last = candles.at(-1);
  return last && isPartialDaily(last.date, now) ? candles.slice(0, -1) : [...candles];
}
