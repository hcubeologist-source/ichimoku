/**
 * Stage 3 (sharded by stock): replay the site's swing rules day by day on each stock.
 *  A. SITE RULES: every day, buildPlan() on bars up to that day. BUY_SETUP -> a trigger order, replayed with evaluatePaper()
 *     (trigger fill, ceiling cancel, 3-session expiry, stop first, half at T1 then stop to cost, T2, time stop,
 *     0.1% slippage each way). Charges from charges.ts. One open or pending order per stock at a time.
 *  B. SCORE STUDY: every third day, the same entry/stop/targets with NO signal gates except liquidity and the 3.5% stop cap,
 *     bucketed by Ichimoku score, to show whether higher scores do better (the live rule only trades scores 5 to 7).
 * Usage: node plans.mjs k/N
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  DEFAULT_CHARGES, analyse, atr, buildPlan, chooseStop, evaluatePaper, liquidityOf, newPaperTrade, paperPnl, swings,
  type Candle, type ChargeConfig, type EventCheck, type Evidence, type NewsCheck, type PaperTrade, type SnapshotRow,
} from '../../../packages/core/src/index';
import { OUT, loadDaily, newAcc, shardArg, universe, type Acc, type Rec } from './common';

const RISK_RS = 500;
const CAP_RS = 75_000;
const WINDOW = 400; // bars given to buildPlan (the live site holds about a year of daily bars)
const ZERO: ChargeConfig = { brokerageFlat: 0, brokeragePct: 0, sttPct: 0, exchangePct: 0, sebiPct: 0, gstPct: 0, stampBuyPct: 0, dpSell: 0 };
// The history has no news or corporate-event data. Both gates are treated as PASS, as if the owner had checked them.
const NEWS_PASS: NewsCheck = { ok: true, checkedAt: 0, items: [] };
const EVENTS_PASS: EventCheck = { ok: true, checkedAt: 0, events: [], coversResults: true };
const r2 = (x: number) => Math.round(x * 100) / 100;

const { evidenceByMonth } = JSON.parse(readFileSync(join(OUT, 'evidence.json'), 'utf8')) as { evidenceByMonth: Record<string, Evidence> };
const [k, n] = shardArg();

const qtyFor = (entry: number, stop: number) => {
  const risk = entry - stop;
  return risk > 0 ? Math.min(Math.floor(RISK_RS / risk), Math.floor(CAP_RS / entry)) : 0;
};

interface Order { trigger: number; ceiling: number; stop: number; t1: number; t2: number; qty: number }
type Result =
  | { kind: 'cancel'; lastIdx: number; why: 'gap' | 'expired' }
  | { kind: 'unresolved' }
  | { kind: 'closed'; t: PaperTrade; fillIdx: number; lastIdx: number };

/**
 * Two fill-day conventions. 'site' = the site's paper rule exactly: a trigger order that fills on a bar is also exposed to that
 * bar's low (a daily bar cannot say whether the low came before or after the fill, so the stop counts: pessimistic).
 * 'ignored' = same fill, but the fill-day's own high and low are not used afterwards (the core's MARKET path starts the next
 * session): optimistic about stops, pessimistic about targets. The truth lies between; intraday candles could settle it.
 */
type Mode = 'site' | 'ignored';
const MODES: Mode[] = ['site', 'ignored'];

function replay(c: readonly Candle[], i: number, sym: string, o: Order, mode: Mode): Result {
  const bars = c.slice(i + 1, i + 26);
  if (mode === 'ignored') {
    for (let j = 0; j < Math.min(3, bars.length); j++) {
      const b = bars[j]!;
      if (b.open > o.ceiling) return { kind: 'cancel', lastIdx: i + 1 + j, why: 'gap' };
      if (b.high < o.trigger) continue;
      const pt = newPaperTrade({ key: sym, sym, planAsOf: c[i]!.date, trigger: o.trigger, ceiling: o.ceiling, stop: o.stop, t1: o.t1, t2: o.t2, qty: o.qty, holdSessions: 10 }, 0, { price: Math.max(b.open, o.trigger), date: b.date });
      const res = evaluatePaper(pt, bars);
      if (res.status !== 'CLOSED') return { kind: 'unresolved' };
      const lastDate = res.legs.at(-1)!.date;
      return { kind: 'closed', t: res, fillIdx: i + 1 + j, lastIdx: i + 1 + bars.findIndex((x) => x.date === lastDate) };
    }
    return bars.length >= 3 ? { kind: 'cancel', lastIdx: i + 3, why: 'expired' } : { kind: 'unresolved' };
  }
  const pt = newPaperTrade({ key: sym, sym, planAsOf: c[i]!.date, trigger: o.trigger, ceiling: o.ceiling, stop: o.stop, t1: o.t1, t2: o.t2, qty: o.qty, holdSessions: 10 }, 0);
  const res = evaluatePaper(pt, bars);
  if (res.status === 'CANCELLED') {
    const gap = bars.slice(0, 3).findIndex((b) => b.open > o.ceiling);
    return { kind: 'cancel', lastIdx: i + 1 + (gap >= 0 ? gap : 2), why: gap >= 0 ? 'gap' : 'expired' };
  }
  if (res.status !== 'CLOSED' || !res.fill) return { kind: 'unresolved' };
  const lastDate = res.legs.at(-1)!.date;
  return { kind: 'closed', t: res, fillIdx: i + 1 + bars.findIndex((b) => b.date === res.fill!.date), lastIdx: i + 1 + bars.findIndex((b) => b.date === lastDate) };
}

function outcomeOf(t: PaperTrade): string {
  const rs = t.legs.map((l) => l.reason);
  const last = rs.at(-1);
  if (rs.includes('T2')) return 'T2';
  if (rs.includes('T1')) return last === 'BREAKEVEN' ? 'T1+cost' : last === 'TIME' ? 'T1+time' : 'T1 (all)';
  return last === 'GAP_STOP' ? 'GAP_STOP' : last === 'STOP' ? 'STOP' : 'TIME';
}

const funnel: Record<string, Record<string, number>> = {};
const recs: Record<Mode, Rec[]> = { site: [], ignored: [] };
const ungated: Record<string, Acc> = {};
const bump = (year: string, key: string, by = 1) => {
  const f = (funnel[year] ??= {});
  f[key] = (f[key] ?? 0) + by;
};
const { all } = universe();
const t0 = Date.now();
let done = 0;
for (let s = k; s < all.length; s += n) {
  const sym = all[s]!;
  const c = loadDaily(sym);
  if (c.length < 100) continue;
  const a = analyse(c);
  const hi = c.map((x) => x.high);
  const lo = c.map((x) => x.low);
  const cl = c.map((x) => x.close);
  const atrS = atr(hi, lo, cl);
  const lowsAll = swings(hi, lo, 3).lows; // a swing at index j needs bars up to j+3, so it is only used from day j+3
  const tv = new Array<number>(c.length).fill(0);
  let run = 0;
  for (let i = 0; i < c.length; i++) {
    run += c[i]!.close * c[i]!.volume;
    if (i >= 20) run -= c[i - 20]!.close * c[i - 20]!.volume;
    if (i >= 19) tv[i] = run / 20;
  }

  for (const mode of MODES) {
  // A. Site rules.
  let free = 0;
  for (let i = 79; i < c.length - 1; i++) {
    if (i < free) continue;
    const st = a.states[i];
    const pv = a.states[i - 1];
    if (!st || !pv || !st.bullishConditions || !pv.bullishConditions || st.score < 4 || tv[i]! < 5e7 || st.kijunDistance * 100 > 6) continue;
    const date = c[i]!.date;
    const yr = mode === 'site' ? date.slice(0, 4) : `${date.slice(0, 4)}~`;
    bump(yr, 'candidates');
    const row = { key: sym, sym, name: sym, liq: liquidityOf(tv[i]!), turnoverCr: Math.round(tv[i]! / 1e5) / 100, rank: 0 } as SnapshotRow;
    const plan = buildPlan({ row, candles: c.slice(Math.max(0, i - WINDOW + 1), i + 1), regime: 'NEUTRAL', evidence: evidenceByMonth[date.slice(0, 7)] ?? null, news: NEWS_PASS, events: EVENTS_PASS });
    if (!plan) continue;
    for (const g of plan.gates) if (g.status === 'FAIL') bump(yr, `fail:${g.id}`);
    if (!evidenceByMonth[date.slice(0, 7)]) bump(yr, 'no-evidence-yet');
    // The pooled evidence gate is recorded but NOT applied: in this history it fails in every month (pooled net expectancy is
    // negative), so applying it would mean no trade at all. Every other gate decides. See the report, section 1.
    const hardFail = plan.gates.some((g) => g.hard && g.status === 'FAIL');
    const otherFail = plan.gates.some((g) => g.id !== 'evidence' && g.status === 'FAIL');
    if (hardFail || otherFail) {
      bump(yr, hardFail ? 'no-trade' : 'watch');
      continue;
    }
    if (plan.verdict === 'BUY_SETUP') bump(yr, 'site-buy-setup-with-evidence');
    const qty = qtyFor(plan.entry.trigger, plan.stop);
    if (qty < 1) {
      bump(yr, 'too-wide-for-500-risk');
      continue;
    }
    bump(yr, 'buy-setup');
    const res = replay(c, i, sym, { trigger: plan.entry.trigger, ceiling: plan.entry.ceiling, stop: plan.stop, t1: plan.targets.t1, t2: plan.targets.t2, qty }, mode);
    if (res.kind === 'unresolved') {
      bump(yr, 'unresolved-at-data-end');
      break;
    }
    if (res.kind === 'cancel') {
      bump(yr, res.why === 'gap' ? 'cancel-gap-over-ceiling' : 'cancel-not-triggered');
      free = res.lastIdx + 1;
      continue;
    }
    const gross = paperPnl(res.t, null, ZERO);
    const net = paperPnl(res.t, null, DEFAULT_CHARGES);
    const fill = res.t.fill!.price;
    recs[mode].push({
      sym, planDate: date, fillDate: res.t.fill!.date, exitDate: c[res.lastIdx]!.date, score: st.score, band: st.band, fill, stop: res.t.stop, qty: res.t.qty,
      stopPct: plan.stopPct, netRs: net.net, grossRs: gross.net, chargesRs: net.charges, netR: net.r ?? 0, grossR: gross.r ?? 0, netPct: net.netPct, grossPct: gross.netPct,
      days: res.lastIdx - res.fillIdx + 1, outcome: outcomeOf(res.t), t1: res.t.legs.some((l) => l.reason === 'T1'), notional: fill * res.t.qty,
    });
    bump(yr, 'filled');
    free = res.lastIdx + 1;
  }

  // B. Score study (no signal gates).
  let li = 0;
  for (let i = 79; i < c.length - 1; i += 3) {
    const st = a.states[i];
    if (!st || tv[i]! < 5e7) continue;
    while (li + 1 < lowsAll.length && lowsAll[li + 1]!.index <= i - 3) li++;
    const low = lowsAll[li];
    const swingLow = low && low.index <= i - 3 && low.index >= i - 30 ? low.price : null;
    const kijun = a.ich.kijun[i]!;
    const trigger = r2(c[i]!.high * 1.001);
    const stop = r2(chooseStop(trigger, kijun, atrS[i]!, swingLow, 1.75));
    const stopPct = ((trigger - stop) / trigger) * 100;
    const qty = qtyFor(trigger, stop);
    if (!(stop > 0 && stop < trigger) || stopPct > 3.5 || qty < 1) continue;
    const res = replay(c, i, sym, { trigger, ceiling: r2(Math.min(trigger * 1.015, kijun * 1.06)), stop, t1: r2(trigger * 1.05), t2: r2(trigger * 1.07), qty }, mode);
    const conf = !!(st.bullishConditions && a.states[i - 1]?.bullishConditions);
    const key = `${mode}|${conf ? 'C' : 'U'}|${st.score < 0 ? '<0' : Math.min(7, Math.floor(st.score))}`;
    const acc = (ungated[key] ??= newAcc());
    if (res.kind !== 'closed') {
      const o = (ungated[`${key}|orders`] ??= newAcc());
      o.n++;
      continue;
    }
    const g = paperPnl(res.t, null, ZERO);
    const nt = paperPnl(res.t, null, DEFAULT_CHARGES);
    acc.n++;
    if (nt.net > 0) acc.wins++;
    acc.sumNetR += nt.r ?? 0;
    acc.sumGrossR += g.r ?? 0;
    acc.sumNetPct += nt.netPct;
  }
  }
  if (++done % 10 === 0) console.log(`shard ${k}/${n}: ${done} stocks, ${recs.site.length} trades, ${Math.round((Date.now() - t0) / 1000)}s`);
}
writeFileSync(join(OUT, `plans-${k}.json`), JSON.stringify({ recs, funnel, ungated }));
console.log(`shard ${k}/${n} done: ${done} stocks, ${recs.site.length} trades, ${Math.round((Date.now() - t0) / 1000)}s`);
