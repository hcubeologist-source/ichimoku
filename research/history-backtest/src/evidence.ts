/**
 * Stage 2 (all stocks, one process): the site's pooled "evidence", rebuilt WALK-FORWARD, plus market context.
 *  - Every stock's backtestProfile trades (the site's own evidence rule) are computed once. A trade only uses bars up to
 *    its own exit, so the list is causal. Evidence for month M uses ONLY trades whose exit date is before M-01.
 *  - Market context for the regime gate is approximated from the stocks themselves (there are no index or VIX files):
 *    an equal-weight index of the stocks (stands in for Nifty 500) and breadth. Nifty 50 and VIX are not available.
 */
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { analyse, backtestProfile, evidenceOf, regimeOf, type Candle, type Evidence, type Regime, type Trade } from '../../../packages/core/src/index';
import { OUT, loadDaily, universe } from './common';

interface Pooled {
  t: Trade;
  exit: string;
}
const pooled: Pooled[] = [];
const dayAgg = new Map<string, { o: number; h: number; l: number; c: number; n: number; above: number; sb: number; sr: number; tot: number }>();
const { all } = universe();
let firstDate = '9999';
for (const sym of all) {
  const c = loadDaily(sym);
  if (c.length < 100) continue;
  firstDate = firstDate < c[0]!.date ? firstDate : c[0]!.date;
  const idx = new Map(c.map((x, i) => [x.date, i]));
  for (const t of backtestProfile(c)) {
    const e = idx.get(t.entryDate);
    if (e === undefined) continue;
    pooled.push({ t, exit: c[Math.min(c.length - 1, e + t.days - 1)]!.date });
  }
  const a = analyse(c);
  for (let i = 1; i < c.length; i++) {
    const pc = c[i - 1]!.close;
    const b = c[i]!;
    const d = dayAgg.get(b.date) ?? { o: 0, h: 0, l: 0, c: 0, n: 0, above: 0, sb: 0, sr: 0, tot: 0 };
    d.o += b.open / pc;
    d.h += b.high / pc;
    d.l += b.low / pc;
    d.c += b.close / pc;
    d.n++;
    const s = a.states[i];
    if (s) {
      d.tot++;
      if (s.cloudState === 'ABOVE') d.above++;
      if (s.band === 'STRONG_BULLISH') d.sb++;
      if (s.band === 'STRONG_BEARISH') d.sr++;
    }
    dayAgg.set(b.date, d);
  }
}
console.log(`pooled evidence trades: ${pooled.length}`);

// Walk-forward evidence by month.
pooled.sort((a, b) => (a.exit < b.exit ? -1 : 1));
const months = [...new Set([...dayAgg.keys()].map((d) => d.slice(0, 7)))].sort();
const evidenceByMonth: Record<string, Evidence> = {};
let p = 0;
const pool: Trade[] = [];
for (const m of months) {
  while (p < pooled.length && pooled[p]!.exit < `${m}-01`) pool.push(pooled[p++]!.t);
  if (pool.length) evidenceByMonth[m] = evidenceOf(pool);
}

// Equal-weight proxy index and regime per day (only days with at least 100 stocks).
const dates = [...dayAgg.keys()].filter((d) => dayAgg.get(d)!.n >= 100).sort();
const proxy: Candle[] = [];
let level = 100;
for (const d of dates) {
  const a = dayAgg.get(d)!;
  proxy.push({ date: d, open: (level * a.o) / a.n, high: (level * a.h) / a.n, low: (level * a.l) / a.n, close: (level * a.c) / a.n, volume: 0 });
  level = proxy.at(-1)!.close;
}
const regimeByDate: Record<string, Regime> = {};
const regimeCount: Record<string, number> = {};
for (let j = 0; j < proxy.length; j++) {
  const a = dayAgg.get(proxy[j]!.date)!;
  const r = regimeOf({
    nifty500: proxy.slice(Math.max(0, j - 399), j + 1),
    breadth: { pctAboveCloud: (100 * a.above) / Math.max(1, a.tot), strongBullish: a.sb, strongBearish: a.sr },
  });
  regimeByDate[proxy[j]!.date] = r.regime;
  regimeCount[r.regime] = (regimeCount[r.regime] ?? 0) + 1;
}
const byYear: Record<string, number> = {};
for (const x of pooled) byYear[x.exit.slice(0, 4)] = (byYear[x.exit.slice(0, 4)] ?? 0) + 1;
const last = months.at(-1)!;
writeFileSync(join(OUT, 'evidence.json'), JSON.stringify({ evidenceByMonth, regimeByDate, regimeCount, pooledByYear: byYear, stocks: all.length, firstDate }));
console.log(`evidence months: ${Object.keys(evidenceByMonth).length}; latest ${last}: n=${evidenceByMonth[last]?.all.n} exp=${evidenceByMonth[last]?.all.expectancyPct.toFixed(2)}%; regimes`, regimeCount);
