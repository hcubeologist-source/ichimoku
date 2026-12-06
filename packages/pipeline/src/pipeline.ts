import {
  Priority, adjustIfNeeded, buildSnapshotRow, buildUniverse, chunk, dropPartial, istDate, parseUpstoxDate, suspiciousGaps,
  type Candle, type Instrument, type RawInstrument, type SnapshotRow,
} from '@ichimoku/core';
import type { OhlcQuote, UpstoxClient } from '@ichimoku/upstox';

export interface StoredSeries {
  candles: Candle[];
  /** Ex-dates of corporate actions already applied to these candles. */
  adjusted: string[];
}
export interface Store {
  get(key: string): StoredSeries | undefined;
  set(key: string, v: StoredSeries): void;
}
export interface Payload {
  asof: number;
  rows: SnapshotRow[];
  /** false while the backfill is still running: the scanner shows what exists, labelled partial. */
  complete: boolean;
  progress: { done: number; total: number };
  stats: Record<string, number>;
}
export interface Deps {
  client: Pick<UpstoxClient, 'ohlc' | 'dailyCandles' | 'corporateActions'>;
  loadMaster: () => Promise<RawInstrument[]>;
  store: Store;
  publish: (p: Payload) => Promise<void>;
  now: () => number;
  log: (s: string) => void;
  opts: { limit?: number; full?: boolean; publishEvery?: number; includeBse?: boolean; concurrency?: number; historyDays?: number; minTurnoverCr?: number };
}

const DAY = 86_400_000;
const dateOf = (ts: number) => istDate(ts);

export async function runPipeline(d: Deps) {
  const { client, store, log } = d;
  const now = d.now();
  const today = istDate(now);
  const stats = { instruments: 0, quoted: 0, backfilled: 0, toppedUp: 0, refetched: 0, failed: 0, adjusted: 0, skippedNoHistory: 0, skippedIlliquid: 0 };

  const universe: Instrument[] = buildUniverse(await d.loadMaster(), { includeBse: d.opts.includeBse });
  stats.instruments = universe.length;
  log(`universe: ${universe.length} instruments`);

  // 1) One quote call per 500 symbols gives a liquidity prior (so the most liquid names are processed first)
  //    and today's bar for the cheap top-up path.
  const quotes = new Map<string, OhlcQuote>();
  for (const batch of chunk(universe.map((u) => u.key), 500)) {
    try {
      for (const q of await client.ohlc(batch, { priority: Priority.BACKFILL })) quotes.set(q.key, q);
    } catch (e) {
      log(`quote batch failed: ${(e as Error).message}`);
    }
  }
  stats.quoted = quotes.size;
  log(`quotes: ${quotes.size}`);
  const prior = (i: Instrument) => {
    const q = quotes.get(i.key);
    return q ? q.ltp * (q.live?.volume ?? 0) : -1;
  };
  let order = [...universe].sort((a, b) => prior(b) - prior(a));
  if (quotes.size > 0) order = order.filter((i) => quotes.has(i.key)); // no quote = not trading/suspended
  // Poor liquidity (< Rs 5 crore/day) always blocks entry, so thin stocks are not worth a history call: skipping them
  // cuts the first run from ~2,800 requests to ~1,500 and keeps it inside one 30-minute rate window.
  const minTurnover = (d.opts.minTurnoverCr ?? 1) * 1e7;
  if (quotes.size > 0 && minTurnover > 0) {
    const before = order.length;
    order = order.filter((i) => prior(i) >= minTurnover || store.get(i.key) !== undefined);
    stats.skippedIlliquid = before - order.length;
  }
  if (d.opts.limit) order = order.slice(0, d.opts.limit);

  const from = istDate(now - (d.opts.historyDays ?? 420) * DAY);
  const rows = new Map<string, SnapshotRow>();
  let done = 0;
  const publish = async (complete: boolean) => {
    const list = [...rows.values()];
    await d.publish({ asof: d.now(), rows: list, complete, progress: { done, total: order.length }, stats: { ...stats } });
  };

  const process = async (inst: Instrument) => {
    try {
      let s = store.get(inst.key);
      const q = quotes.get(inst.key);
      const last = s?.candles.at(-1)?.date;
      const liveDate = q?.live?.ts ? dateOf(q.live.ts) : undefined;
      let fetchFull = d.opts.full || !s || s.candles.length < 80;
      if (!fetchFull && last && liveDate && liveDate > last) {
        // Cheap top-up is only safe when we are exactly one session behind. If last cached date is more than
        // 5 calendar days old we may have missed sessions (holidays make this a bound, not an exact test).
        const gapDays = (Date.parse(liveDate) - Date.parse(last)) / DAY;
        if (gapDays > 5) fetchFull = true;
        else {
          const lv = q!.live!;
          const bar: Candle = { date: liveDate, open: lv.open, high: lv.high, low: lv.low, close: lv.close, volume: lv.volume };
          s = { ...s!, candles: [...s!.candles.filter((c) => c.date < liveDate), bar] };
          stats.toppedUp++;
        }
      }
      if (fetchFull) {
        const candles = await client.dailyCandles(inst.key, from, today, { priority: Priority.BACKFILL });
        if (candles.length === 0) {
          stats.skippedNoHistory++;
          return;
        }
        s = { candles, adjusted: [] };
        stats.refetched++;
        // Only chase corporate actions where the data shows a suspicious jump: a handful of calls, not thousands.
        const gaps = suspiciousGaps(candles);
        if (gaps.length) {
          const acts = (await client.corporateActions(inst.isin, { priority: Priority.BACKFILL }).catch(() => [])) ?? [];
          const mapped = acts
            .filter((a) => /split|bonus/i.test(a.name) && a.ratio)
            .map((a) => ({ exDate: parseUpstoxDate(a.expiry_date) ?? '', kind: (/bonus/i.test(a.name) ? 'BONUS' : 'SPLIT') as 'BONUS' | 'SPLIT', ratio: a.ratio! }))
            .filter((a) => a.exDate);
          const r = adjustIfNeeded(candles, mapped);
          if (r.applied.length) {
            s = { candles: r.candles, adjusted: r.applied.map((a) => a.exDate) };
            stats.adjusted++;
          }
          log(`${inst.symbol}: gaps ${gaps.join(',')} applied=${r.applied.length} skipped=${r.skipped.map((k) => k.reason).join('|') || '-'}`);
        }
      }
      stats.backfilled += fetchFull ? 1 : 0;
      store.set(inst.key, s!);
      const row = buildSnapshotRow(inst, dropPartial(s!.candles, now));
      if (row) rows.set(inst.key, row);
    } catch (e) {
      stats.failed++;
      log(`${inst.symbol}: ${(e as Error).message}`);
      if ((e as Error).name === 'TokenInvalidError' || /401/.test((e as Error).message)) throw e; // fatal: stop early
    } finally {
      done++;
    }
  };

  const every = d.opts.publishEvery ?? 400;
  let next = 0;
  let nextPublish = every;
  const worker = async () => {
    while (next < order.length) {
      await process(order[next++]!);
      if (done >= nextPublish) {
        nextPublish += every;
        await publish(false).catch((e) => log(`publish failed: ${(e as Error).message}`));
      }
    }
  };
  await Promise.all(Array.from({ length: d.opts.concurrency ?? 8 }, worker));
  await publish(true);
  log(`done: ${rows.size} rows; ${JSON.stringify(stats)}`);
  return { rows: [...rows.values()], stats };
}
