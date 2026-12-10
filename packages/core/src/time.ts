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

/** Minutes after which the day's closing data is expected to be published (the daily run is due at 17:00 IST). */
export const SNAPSHOT_DUE_MIN = 17 * 60 + 45;

const dayMs = 86_400_000;
const isWeekend = (d: string) => {
  const w = new Date(`${d}T00:00:00Z`).getUTCDay();
  return w === 0 || w === 6;
};

/**
 * The trading session whose closing data the daily snapshot should hold by now: today once the run is due (17:45 IST)
 * on a trading day, otherwise the latest earlier trading day. `holidays` are exchange-closed dates (YYYY-MM-DD);
 * without them only weekends are skipped.
 */
export function expectedSession(now: number, holidays: ReadonlySet<string> = new Set()): string {
  const ist = new Date(now + IST_MS);
  const today = ist.toISOString().slice(0, 10);
  const minutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  const trading = (d: string) => !isWeekend(d) && !holidays.has(d);
  let d = today;
  if (!(trading(d) && minutes >= SNAPSHOT_DUE_MIN)) d = new Date(Date.parse(`${d}T00:00:00Z`) - dayMs).toISOString().slice(0, 10);
  while (!trading(d)) d = new Date(Date.parse(`${d}T00:00:00Z`) - dayMs).toISOString().slice(0, 10);
  return d;
}

export interface Staleness {
  stale: boolean;
  /** Date the scores are from. */
  snapshotDate: string | null;
  /** Date they should be from by now. */
  expected: string;
}

/**
 * Is the daily snapshot out of date? It is when it is older than the session it should hold. The provider's own latest
 * session (when known) caps the expectation, so an exchange holiday the clock does not know about never raises a
 * false warning.
 */
export function snapshotStaleness(snapshotDate: string | null | undefined, now: number, opts: { holidays?: ReadonlySet<string>; quoteSession?: string } = {}): Staleness {
  let expected = expectedSession(now, opts.holidays);
  if (opts.quoteSession && opts.quoteSession < expected) expected = opts.quoteSession;
  return { stale: !snapshotDate || snapshotDate < expected, snapshotDate: snapshotDate ?? null, expected };
}
