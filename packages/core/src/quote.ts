/** Quote normaliser: the only place prices are merged. Rules are tested in test/quote.test.ts. */

export interface Tick {
  key: string;
  ltp?: number;
  /** Exchange/last-trade time, epoch ms. */
  ts?: number;
  prevClose?: number;
  open?: number;
  high?: number;
  low?: number;
  /** Cumulative day volume. */
  volume?: number;
}

export interface Quote {
  key: string;
  ltp: number;
  prevClose: number | null;
  /** Always recomputed: ltp - prevClose. */
  change: number | null;
  /** Always recomputed: (ltp - prevClose) / prevClose * 100. */
  changePct: number | null;
  open: number | null;
  high: number | null;
  low: number | null;
  volume: number | null;
  ts: number;
  receivedAt: number;
}

const ok = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n > 0;

/**
 * Merge a tick onto the previous quote.
 * - A tick without a valid LTP never erases anything (it may still fill prevClose/ohlc).
 * - A tick older than the current quote never replaces LTP/ts/volume.
 * - prevClose is only ever replaced by a valid positive number.
 * - change/changePct are recomputed from the merged LTP and previous close, never trusted from the feed.
 * Returns undefined when there is nothing usable yet (no LTP ever seen).
 */
export function mergeTick(prev: Quote | undefined, t: Tick, now: number): Quote | undefined {
  const tsOk = typeof t.ts === 'number' && Number.isFinite(t.ts) && t.ts > 0;
  const newer = !prev || (tsOk ? t.ts! >= prev.ts : true);
  const takeLtp = ok(t.ltp) && newer;
  const ltp = takeLtp ? t.ltp! : prev?.ltp;
  if (ltp === undefined) return undefined;

  const prevClose = ok(t.prevClose) ? t.prevClose : (prev?.prevClose ?? null);
  const pick = (a: number | undefined, b: number | null | undefined) => (newer && ok(a) ? a : (b ?? null));
  const volume = newer && typeof t.volume === 'number' && t.volume >= 0 && (prev?.volume == null || t.volume >= prev.volume) ? t.volume : (prev?.volume ?? null);
  return {
    key: t.key,
    ltp,
    prevClose,
    change: prevClose ? ltp - prevClose : null,
    changePct: prevClose ? ((ltp - prevClose) / prevClose) * 100 : null,
    open: pick(t.open, prev?.open),
    high: pick(t.high, prev?.high),
    low: pick(t.low, prev?.low),
    volume,
    ts: takeLtp && tsOk ? t.ts! : (prev?.ts ?? (tsOk ? t.ts! : now)),
    receivedAt: takeLtp ? now : (prev?.receivedAt ?? now),
  };
}

export type FreshnessStatus = 'LIVE' | 'DELAYED' | 'STALE' | 'MARKET_CLOSED' | 'TOKEN_INVALID' | 'NO_DATA';

export interface Freshness {
  status: FreshnessStatus;
  ageSec: number | null;
  label: string;
}

export interface FreshnessOpts {
  /** From Upstox market-status endpoint, never the browser clock. */
  marketOpen: boolean;
  tokenValid: boolean;
  liveSec?: number;
  staleSec?: number;
}

export function freshness(q: Pick<Quote, 'ts'> | undefined, now: number, o: FreshnessOpts): Freshness {
  // An invalid token must never display as live, whatever the cache holds.
  if (!o.tokenValid) return { status: 'TOKEN_INVALID', ageSec: null, label: 'RECONNECT UPSTOX' };
  if (!q) return { status: 'NO_DATA', ageSec: null, label: 'NO DATA' };
  const age = Math.max(0, Math.round((now - q.ts) / 1000));
  if (!o.marketOpen) return { status: 'MARKET_CLOSED', ageSec: age, label: 'MARKET CLOSED' };
  if (age <= (o.liveSec ?? 5)) return { status: 'LIVE', ageSec: age, label: 'LIVE' };
  if (age <= (o.staleSec ?? 60)) return { status: 'DELAYED', ageSec: age, label: `DELAYED ${age}s` };
  return { status: 'STALE', ageSec: age, label: 'STALE' };
}

/** Exchange status strings that mean continuous trading. See Upstox "Market Status Appendix". */
export const isMarketOpenStatus = (s: string | undefined) => s === 'NORMAL_OPEN';
