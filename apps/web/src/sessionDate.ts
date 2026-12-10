/**
 * The latest trading session that has started, by the clock (IST): today once it is a weekday and 09:15 has passed,
 * otherwise the previous weekday. Exchange holidays are not known here; the quote's own session date wins when present.
 */
export function lastSessionDate(now: number): string {
  const ist = new Date(now + 5.5 * 3_600_000);
  const minutes = ist.getUTCHours() * 60 + ist.getUTCMinutes();
  let d = new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()));
  const started = ist.getUTCDay() >= 1 && ist.getUTCDay() <= 5 && minutes >= 9 * 60 + 15;
  if (!started) d = new Date(d.getTime() - 86_400_000);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d = new Date(d.getTime() - 86_400_000);
  return d.toISOString().slice(0, 10);
}
