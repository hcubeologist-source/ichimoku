const inr = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 2 });
const inr0 = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });

export const rupees = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '—' : `₹${inr.format(n)}`);
export const rupees0 = (n: number) => `₹${inr0.format(n)}`;
/** Indian digit grouping for large values: lakh / crore. */
export function lakhCrore(n: number): string {
  const a = Math.abs(n);
  if (a >= 1e7) return `₹${inr.format(n / 1e7)} Cr`;
  if (a >= 1e5) return `₹${inr.format(n / 1e5)} L`;
  return rupees0(n);
}
export const pct = (n: number | null | undefined, d = 2) => (n == null || !Number.isFinite(n) ? '—' : `${n > 0 ? '+' : ''}${n.toFixed(d)}%`);
/** Signed rupee change with Indian grouping, e.g. +12.40 or -1,203.55. */
export const signed = (n: number | null | undefined) => (n == null || !Number.isFinite(n) ? '—' : `${n > 0 ? '+' : n < 0 ? '−' : ''}${inr.format(Math.abs(n))}`);
/** "▲ +12.40 (+0.91%)": change vs the previous session's close. */
export const changeText = (amount: number | null | undefined, percent: number | null | undefined) =>
  amount == null || percent == null || !Number.isFinite(amount) || !Number.isFinite(percent) ? '—' : `${arrow(amount)} ${signed(amount)} (${pct(percent)})`;
export const arrow = (n: number | null | undefined) => (n == null || n === 0 ? '■' : n > 0 ? '▲' : '▼');
export const tone = (n: number | null | undefined) => (n == null || n === 0 ? 'text-zinc-400' : n > 0 ? 'text-bull' : 'text-bear');

export const BAND_LABEL: Record<string, string> = {
  STRONG_BULLISH: 'Strong Bullish',
  BULLISH_WATCHLIST: 'Bullish Watchlist',
  BUILDING_BULLISH: 'Building Bullish',
  NEUTRAL: 'Neutral',
  BUILDING_BEARISH: 'Building Bearish',
  BEARISH_WATCHLIST: 'Bearish Watchlist',
  STRONG_BEARISH: 'Strong Bearish',
};
export const BAND_ORDER = Object.keys(BAND_LABEL);

export function ago(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 90) return `${s}s ago`;
  if (s < 5400) return `${Math.round(s / 60)} min ago`;
  if (s < 129600) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
