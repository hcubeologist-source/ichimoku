import {
  Priority, foContracts, liveLevels, shortExpectation, shortTrades, adjustIfNeeded, chunk as chunkOf, mergeNews, backtestProfile, breadthOf, buildPlan, buildSnapshotRow, evidenceOf, expectOf, expectationAccuracy, priorOf, regimeOf, buildUniverse, chunk, dropPartial, istDate, parseUpstoxDate, suspiciousGaps,
  type Candle, type EventCheck, type NewsItem, type Evidence, type ExpectationAccuracy, type NewsCheck, type Instrument, type RawInstrument, type RegimeResult, type SnapshotRow, type Trade, type TradePlan,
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
  /** Present only on the final publish. */
  regime?: RegimeResult | null;
  evidence?: { pooled: Evidence; accuracy?: ExpectationAccuracy | null } | null;
  plans?: TradePlan[];
  /** Market feed: latest headlines across plan candidates and the most liquid names, newest first. */
  news?: FeedNews[];
}
export interface FeedNews extends NewsItem {
  key: string;
  sym: string;
}
export interface Intel {
  /** Per-stock fallback (Google News RSS). */
  news(name: string, now: number): Promise<NewsCheck>;
  /** Batched primary source (Upstox News API, 30 keys per call). A missing key in the result means "not read". */
  newsMany?(keys: string[], now: number): Promise<Map<string, NewsCheck>>;
  events(isin: string, now: number): Promise<EventCheck>;
}
export interface Deps {
  /** Optional news/event lookups. Absent = gates stay UNKNOWN. */
  intel?: Intel;
  client: Pick<UpstoxClient, 'ohlc' | 'dailyCandles' | 'corporateActions'>;
  loadMaster: () => Promise<RawInstrument[]>;
  store: Store;
  publish: (p: Payload) => Promise<void>;
  now: () => number;
  log: (s: string) => void;
  opts: { limit?: number; full?: boolean; publishEvery?: number; historyBudgetMs?: number; includeBse?: boolean; concurrency?: number; historyDays?: number; minTurnoverCr?: number; maxPlans?: number; maxIntel?: number };
}

const DAY = 86_400_000;
const dateOf = (ts: number) => istDate(ts);

export async function runPipeline(d: Deps) {
  const { client, store, log } = d;
  const now = d.now();
  const today = istDate(now);
  const startedAt = Date.now();
  const timings: Record<string, number> = {};
  let lapAt = Date.now();
  const lap = (name: string) => {
    const t = Date.now();
    timings[name] = Math.round((t - lapAt) / 1000);
    log(`time ${name}: ${timings[name]}s`);
    lapAt = t;
  };
  const stats = { stale: 0, deferred: 0, instruments: 0, quoted: 0, backfilled: 0, toppedUp: 0, refetched: 0, failed: 0, adjusted: 0, skippedNoHistory: 0, skippedIlliquid: 0 };

  const master = await d.loadMaster();
  const universe: Instrument[] = buildUniverse(master, { includeBse: d.opts.includeBse });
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
  lap('universe+quotes');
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

  const from = istDate(now - (d.opts.historyDays ?? 1200) * DAY);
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
      // Evidence needs ~3 years; older caches with short history are refetched once.
      let fetchFull = d.opts.full || !s || s.candles.length < 600;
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
      // Out of time for history downloads (the provider's request quota is the limit): keep what is cached for this
      // stock (its row shows its own older date) or leave it for the next attempt. The run still finishes and publishes.
      if (fetchFull && Date.now() - startedAt > (d.opts.historyBudgetMs ?? 12 * 60_000)) {
        if (s && s.candles.length >= 100) {
          stats.stale++;
          const row = buildSnapshotRow(inst, dropPartial(s.candles, now));
          if (row) rows.set(inst.key, row);
        } else stats.deferred++;
        return;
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
      if (done % 100 === 0) log(`progress: ${done}/${order.length} stocks, ${Math.round((Date.now() - startedAt) / 1000)}s`);
    }
  };

  const every = d.opts.publishEvery ?? 200;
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
  lap('history+rows');

  // Market context, evidence and trade plans are computed once here (they need candle history the browser never gets).
  const idx = async (key: string) => client.dailyCandles(key, from, today, { priority: Priority.BACKFILL }).then((c) => dropPartial(c, now)).catch(() => undefined);
  log(`all stocks processed (${rows.size} rows, ${stats.failed} failed); fetching index history`);
  const [nifty50, nifty500, vix] = [await idx('NSE_INDEX|Nifty 50'), await idx('NSE_INDEX|Nifty 500'), await idx('NSE_INDEX|India VIX')];
  const all = [...rows.values()];
  const regime = regimeOf({ nifty50, nifty500, vix, breadth: breadthOf(all) });
  log(`regime: ${regime.regime} (${regime.score}/${regime.maxScore})`);

  log('running backtests');
  const tradesByKey = new Map<string, Trade[]>();
  const pooled: Trade[] = [];
  for (const r of all) {
    const s = store.get(r.key);
    if (!s) continue;
    const t = backtestProfile(dropPartial(s.candles, now));
    tradesByKey.set(r.key, t);
    pooled.push(...t);
  }
  const evidence = evidenceOf(pooled);
  log(`evidence: ${evidence.all.n} pooled trades, net expectancy ${evidence.all.expectancyPct.toFixed(2)}%, hit5 ${(evidence.all.hit[5]! * 100).toFixed(0)}%`);
  // Expected gain and timing for every bullish-leaning row, and how accurate that expectation was out of sample.
  const expPrior = priorOf(pooled);
  for (const r of all) if (r.score >= 2) r.exp = expectOf(tradesByKey.get(r.key) ?? [], expPrior);
  // Futures & options: contract per stock, live levels for both directions, short-side history for bearish setups.
  const foMap = foContracts(master, today, (k) => rows.get(k)?.close);
  const shortByKey = new Map<string, Trade[]>();
  const pooledShort: Trade[] = [];
  for (const r of all) {
    const fo = foMap.get(r.key);
    if (!fo) continue;
    r.fo = fo;
    const s = store.get(r.key);
    if (!s) continue;
    const c = dropPartial(s.candles, now);
    if (!r.lv) {
      const lv = liveLevels(c);
      if (lv) r.lv = lv;
    }
    const t = shortTrades(c);
    shortByKey.set(r.key, t);
    pooledShort.push(...t);
  }
  for (const r of all) if (r.fo && r.score <= -2) r.expS = shortExpectation(shortByKey.get(r.key) ?? [], pooledShort);
  log(`f&o: ${foMap.size} contracts, ${all.filter((r) => r.fo).length} in the scan, ${pooledShort.length} short-side trades`);
  lap('regime+evidence+f&o');
  const accuracy = expectationAccuracy(tradesByKey);
  if (accuracy) log(`expectation accuracy (out of sample, ${accuracy.n} signals): reached expected gain ${(accuracy.reachedGain * 100).toFixed(0)}%, by expected date ${(accuracy.reachedByDate * 100).toFixed(0)}%, median error ${accuracy.medianErrorPts} pts, top third ${accuracy.topThirdGain}% vs bottom third ${accuracy.bottomThirdGain}%`);

  const plans: TradePlan[] = [];
  let intelCalls = 0;
  const byKey = new Map(universe.map((u) => [u.key, u]));
  const candidates = all.filter((r) => r.score >= 4 && r.liq !== 'POOR').sort((a, b) => b.rank - a.rank).slice(0, d.opts.maxPlans ?? 150);

  // News: Upstox News API covers 30 stocks per call, so every candidate plus the 60 most liquid names cost ~7 calls.
  const newsByKey = new Map<string, NewsCheck>();
  const liquid = [...all].sort((a, b) => b.turnoverCr - a.turnoverCr).slice(0, 60);
  const newsKeys = [...new Set([...candidates, ...liquid].map((r) => r.key))];
  if (d.intel?.newsMany) {
    for (const batch of chunkOf(newsKeys, 30)) {
      try {
        for (const [k, v] of await d.intel.newsMany(batch, now)) newsByKey.set(k, v);
      } catch (e) {
        log(`upstox news batch failed: ${(e as Error).message}`);
      }
    }
    log(`upstox news: ${newsByKey.size}/${newsKeys.length} stocks read, ${[...newsByKey.values()].reduce((a, n) => a + n.items.length, 0)} headlines`);
  }

  const avgUp = (t: readonly { mfeDay: number }[]) => {
    const up = t.filter((x) => x.mfeDay > 0);
    return up.length ? up.reduce((a, x) => a + x.mfeDay, 0) / up.length : undefined;
  };
  for (const r of candidates) {
    const s = store.get(r.key);
    if (!s) continue;
    const t = tradesByKey.get(r.key) ?? [];
    const se = t.length ? { n: t.length, hit5: t.filter((x) => x.reached[5] != null).length / t.length, expectancyPct: t.reduce((a, x) => a + x.netPct, 0) / t.length, mfePct: t.reduce((a, x) => a + x.mfePct, 0) / t.length, mfeDays: avgUp(t) } : null;
    const upNews = newsByKey.get(r.key);
    const base = { row: r, candles: dropPartial(s.candles, now), regime: regime.regime, evidence, stockEvidence: se, news: upNews ?? null };
    let plan = buildPlan(base);
    // Events (and the Google fallback for news) cost one call per stock, so only for stocks passing every other gate (capped).
    const eligible = plan && d.intel && intelCalls < (d.opts.maxIntel ?? 60) && plan.gates.every((g) => g.status === 'PASS' || g.id === 'news' || g.id === 'events' || g.id === 'adv');
    if (eligible && d.intel) {
      intelCalls++;
      const inst = byKey.get(r.key);
      const [google, events] = await Promise.all([
        d.intel.news(r.name, now),
        inst ? d.intel.events(inst.isin, now) : Promise.resolve(null),
      ]);
      // Both sources read: union of headlines (a HIGH from either fails the gate). One read: use it. Neither: UNKNOWN.
      const news: NewsCheck = upNews && google.ok ? { ok: true, checkedAt: now, items: mergeNews(upNews.items, google.items) } : upNews ?? google;
      if (news.ok) newsByKey.set(r.key, news);
      plan = buildPlan({ ...base, news, events });
    }
    if (plan) plans.push({ ...plan, evidence: null }); // pooled evidence is shipped once, not per plan
  }
  lap('news+plans');
  const symOf = new Map(all.map((r) => [r.key, r.sym]));
  const feed: FeedNews[] = [];
  for (const [key, n] of newsByKey) for (const it of n.items) feed.push({ ...it, key, sym: symOf.get(key) ?? key, summary: it.summary?.slice(0, 280), thumbnail: undefined });
  feed.sort((a, b) => b.ts - a.ts);
  log(`intel lookups: ${intelCalls}`);
  log(`plans: ${plans.length} (${plans.filter((p) => p.verdict === 'BUY_SETUP').length} BUY SETUP)`);
  await d.publish({ asof: d.now(), rows: all, complete: stats.deferred === 0, progress: { done, total: order.length }, stats: { ...stats }, regime, evidence: { pooled: evidence, accuracy }, plans, news: feed.slice(0, 250) });
  lap('publish');
  log(`done: ${rows.size} rows; ${JSON.stringify(stats)}`);
  return { rows: [...rows.values()], stats, timings };
}
