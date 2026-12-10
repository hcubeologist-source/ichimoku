import { istDate } from './time';
import { liveScore, type LiveScore } from './livescore';
/**
 * Alert rules shared by the browser (in-tab alerts) and the scheduled push job (alerts with the browser closed).
 * Pure: every alert's id is its dedupe key, so the same crossing never fires twice, and the browser and a push
 * notification for the same event carry the same id (used as the notification tag, so the system shows one).
 */
import type { Quote } from './quote';
import type { SnapshotRow } from './snapshot';

export const BULLISH_BANDS = new Set(['STRONG_BULLISH', 'BULLISH_WATCHLIST', 'BUILDING_BULLISH']);

/** What triggers an alert. Thresholds are in percent. */
export interface AlertPrefs {
  /** Show a system notification while a tab is open (needs browser permission). */
  browser: boolean;
  /** Watchlist stock moves this much in a day (either way). Further alerts at 5/3 and 8/3 of it. */
  dayMove: number;
  /** Gain since the stock was starred crosses +N%, +2N%, +4N% (or falls -N%, -2N%). */
  sinceAdded: number;
  /** Bullish-setup stocks breaking out intraday: day move at least this much on above-normal volume. */
  momentum: number;
  momentumOn: boolean;
  /** A stock becomes / stops being a BUY SETUP in the daily snapshot. */
  setups: boolean;
  sound: boolean;
}
export const DEFAULT_ALERTS: AlertPrefs = { browser: false, dayMove: 3, sinceAdded: 5, momentum: 3, momentumOn: true, setups: true, sound: false };

/** When and where a stock was starred: the base for "since added". */
export interface WatchMeta {
  at: number;
  price: number | null;
  band?: string;
  sym?: string;
  name?: string;
  /** Starred before tracking existed: the base is the first live price seen, not the price when starred. */
  backfilled?: boolean;
}

/** One stock as the Desk and the alerts see it: snapshot facts plus the live price. */
export interface BoardRow {
  row: SnapshotRow;
  quote?: Quote;
  ltp: number;
  /** Today's move vs the previous close (live), else the last session's move. */
  dayPct: number | null;
  live: boolean;
  /** Price when the current Ichimoku setup started (from the snapshot's move since start). Null when no setup. */
  signalPrice: number | null;
  /** % from the setup's start to now. */
  sinceSignal: number | null;
  /** Volume so far vs a normal day, adjusted for how much of the session has passed. Null without live volume. */
  projRvol: number | null;
  /** Live momentum: today's move weighted by volume confirmation. */
  momentum: number;
  watch?: WatchMeta;
  /** % since the stock was starred. */
  sinceAdded: number | null;
  /** Provisional Ichimoku read of today's unfinished bar from the live price (null outside a session after the snapshot). */
  now: LiveScore | null;
  /** Score used for lists: the live one while it exists, else the last close's. */
  score: number;
}

/**
 * Expected share of a normal day's volume already traded at `ts` (0.1-1). NSE volume is front-loaded (heavy first
 * hour), so a straight time fraction would overstate early-session volume multiples; t^0.7 is a simple fit.
 */
export function sessionFraction(ts: number): number {
  const ist = new Date(ts + 5.5 * 3_600_000);
  const min = ist.getUTCHours() * 60 + ist.getUTCMinutes() - (9 * 60 + 15);
  const t = Math.min(1, Math.max(0, min / 375));
  return Math.min(1, Math.max(0.1, t ** 0.7));
}

export function toBoardRow(row: SnapshotRow, quote: Quote | undefined, watch: WatchMeta | undefined): BoardRow {
  const live = quote?.changePct != null;
  const ltp = quote?.ltp ?? row.close;
  const dayPct = live ? quote!.changePct : row.prevClose ? ((row.close - row.prevClose) / row.prevClose) * 100 : null;
  const signalPrice = row.age > 0 && Number.isFinite(row.moveSince) ? row.close / (1 + row.moveSince / 100) : null;
  const sinceSignal = signalPrice ? (ltp / signalPrice - 1) * 100 : null;
  const avgVol = row.close > 0 ? (row.turnoverCr * 1e7) / row.close : 0;
  const projRvol = quote?.volume && avgVol > 0 ? quote.volume / (avgVol * sessionFraction(quote.ts)) : null;
  const vf = projRvol == null ? 1 : Math.sqrt(Math.min(4, Math.max(0.5, projRvol)));
  const momentum = (dayPct ?? 0) * vf;
  const sinceAdded = watch?.price ? (ltp / watch.price - 1) * 100 : null;
  // Only a quote from a session AFTER the snapshot's last bar describes the unfinished bar the levels were built for.
  // Volume so far is projected to a full day: comparing 20 minutes of trading with a whole day's average would take
  // the volume point away from nearly every stock each morning (a 7 read as a 6 until the afternoon).
  const now = row.lv && quote && row.date && istDate(quote.ts) > row.date
    ? liveScore(row.lv, { ...quote, volume: quote.volume != null ? quote.volume / sessionFraction(quote.ts) : null })
    : null;
  return { row, quote, ltp, dayPct, live, signalPrice, sinceSignal, projRvol, momentum, watch, sinceAdded, now, score: now?.score ?? row.score };
}

/** A starred stock missing from the snapshot (skipped for liquidity, or a partial run): enough to show and alert. */
export function stubRow(key: string, meta: WatchMeta | undefined, q: Quote | undefined): SnapshotRow {
  const px = q?.ltp ?? meta?.price ?? 0;
  return { key, sym: meta?.sym ?? key.split('|')[1] ?? key, name: meta?.name ?? '', ex: key.startsWith('BSE') ? 'BSE' : 'NSE', close: px, date: '', prevClose: q?.prevClose ?? 0,
    score: 0, band: 'NEUTRAL', conf: 0, cloud: 'INSIDE', kijunPct: 0, atrPct: 0, rvol: 0, turnoverCr: 0, liq: 'OKAY', age: 0, moveSince: 0, pos52: 0, rank: 0 };
}

/**
 * Bullish, tradable-liquidity names most likely to matter today: the live universe for momentum and alerts.
 * Every stock scoring 6.5 or 7 is always in it (the Desk's default list), then the rest by relevance up to `n`.
 */
export function candidates(rows: readonly SnapshotRow[], n = 120): SnapshotRow[] {
  const byRank = (a: SnapshotRow, b: SnapshotRow) => b.rank - a.rank || b.turnoverCr - a.turnoverCr;
  const ok = rows.filter((r) => BULLISH_BANDS.has(r.band) && r.liq !== 'POOR');
  const top = ok.filter((r) => r.score >= 6.5).sort(byRank);
  const rest = ok.filter((r) => r.score < 6.5).sort(byRank);
  return [...top, ...rest].slice(0, Math.max(n, top.length));
}

export type AlertKind = 'day' | 'since' | 'momentum' | 'setup' | 'news';
export interface NewAlert {
  id: string;
  key: string;
  sym: string;
  kind: AlertKind;
  title: string;
  text: string;
  tone: 'bull' | 'bear' | 'warn';
}

const istDay = (ts: number) => new Date(ts + 5.5 * 3_600_000).toISOString().slice(0, 10);
const f1 = (n: number) => `${n > 0 ? '+' : ''}${n.toFixed(1)}%`;

/** Day-move levels from the base threshold: 3 -> 3, 5, 8. */
export const dayLevels = (n: number) => [n, Math.round((n * 5) / 3), Math.round((n * 8) / 3)];

/**
 * Price alerts for one evaluation.
 * - Watchlist day move crosses each level, up or down (per session).
 * - Watchlist gain since starred crosses +N, +2N, +4N or -N, -2N (per star).
 * - Bullish-setup stocks with a strong day on above-normal volume (per session, at most 5 per evaluation).
 * Quotes older than 18 h are ignored, so a late evaluation does not replay the day as news.
 */
export function priceAlerts(watch: BoardRow[], universe: BoardRow[], p: AlertPrefs, now: number): NewAlert[] {
  const out: NewAlert[] = [];
  const fresh = (b: BoardRow) => b.live && b.quote && now - b.quote.ts < 18 * 3_600_000;
  for (const b of watch) {
    if (!fresh(b)) continue;
    const day = istDay(b.quote!.ts);
    const d = b.dayPct ?? 0;
    const hit = dayLevels(p.dayMove).filter((l) => Math.abs(d) >= l).at(-1);
    if (hit) {
      const up = d > 0;
      out.push({ id: `day:${b.row.key}:${day}:${up ? '+' : '-'}${hit}`, key: b.row.key, sym: b.row.sym, kind: 'day', tone: up ? 'bull' : 'bear',
        title: `${b.row.sym} ${f1(d)} today`, text: `Watchlist stock ${up ? 'up' : 'down'} more than ${hit}% at ₹${b.ltp.toFixed(2)}.` });
    }
    if (b.sinceAdded != null && b.watch) {
      const n = p.sinceAdded;
      const s = b.sinceAdded;
      const lvl = s >= 0 ? [n, 2 * n, 4 * n].filter((l) => s >= l).at(-1) : [-n, -2 * n].filter((l) => s <= l).at(-1);
      if (lvl) out.push({ id: `since:${b.row.key}:${b.watch.at}:${lvl}`, key: b.row.key, sym: b.row.sym, kind: 'since', tone: lvl > 0 ? 'bull' : 'bear',
        title: `${b.row.sym} ${f1(s)} since you starred it`, text: `From ₹${b.watch.price!.toFixed(2)} to ₹${b.ltp.toFixed(2)}.` });
    }
  }
  if (p.momentumOn) {
    const movers = universe
      .filter((b) => fresh(b) && BULLISH_BANDS.has(b.row.band) && (b.dayPct ?? 0) >= p.momentum && (b.projRvol ?? 0) >= 1.5)
      .sort((a, b) => b.momentum - a.momentum)
      .slice(0, 5);
    for (const b of movers) {
      out.push({ id: `mom:${b.row.key}:${istDay(b.quote!.ts)}`, key: b.row.key, sym: b.row.sym, kind: 'momentum', tone: 'bull',
        title: `Momentum: ${b.row.sym} ${f1(b.dayPct!)}`, text: `${b.projRvol!.toFixed(1)}× normal volume on a ${b.row.band === 'STRONG_BULLISH' ? 'strong bullish' : 'bullish'} setup${b.sinceSignal != null ? ` (${f1(b.sinceSignal)} since signal)` : ''}.` });
    }
  }
  return out;
}

/** Setup changes between two snapshot verdict maps, plus high-risk news on starred stocks. */
export function setupAlerts(
  plans: { key: string; sym: string; gates: { id: string; status: string; reason: string }[] }[],
  verdicts: Record<string, string>,
  before: Record<string, string> | null,
  watchlist: string[],
  date: string,
): NewAlert[] {
  const out: NewAlert[] = [];
  for (const p of plans) {
    const now = verdicts[p.key] ?? 'WATCH';
    const was = before?.[p.key];
    if (before && now === 'BUY_SETUP' && was !== 'BUY_SETUP')
      out.push({ id: `setup:${p.key}:${date}:in`, key: p.key, sym: p.sym, kind: 'setup', tone: 'bull', title: `${p.sym} is a new BUY SETUP`, text: 'Every gate passed in the latest snapshot. Review the trade plan.' });
    else if (before && was === 'BUY_SETUP' && now !== 'BUY_SETUP')
      out.push({ id: `setup:${p.key}:${date}:out`, key: p.key, sym: p.sym, kind: 'setup', tone: 'bear', title: `${p.sym} is no longer a buy setup`, text: `Now ${now.replace('_', ' ').toLowerCase()}.` });
    const news = p.gates.find((g) => g.id === 'news' && g.status === 'FAIL');
    if (watchlist.includes(p.key) && news)
      out.push({ id: `news:${p.key}:${date}`, key: p.key, sym: p.sym, kind: 'news', tone: 'warn', title: `${p.sym}: high-risk news`, text: news.reason });
  }
  return out;
}
