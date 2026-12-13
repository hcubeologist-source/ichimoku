/** Stage 4: merge the shards and write out/REPORT.md and out/results.json. */
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { OUT, newAcc, universe, type Acc, type Rec } from './common';

const LOCK_FROM = '2026-10-01';
const recs: Rec[] = []; // the site's fill-day rule (main)
const recsIgn: Rec[] = []; // fill-day moves ignored (sensitivity)
const funnel: Record<string, Record<string, number>> = {};
const ungated: Record<string, Acc> = {};
for (const f of readdirSync(OUT).filter((x) => /^plans-\d+\.json$/.test(x))) {
  const j = JSON.parse(readFileSync(join(OUT, f), 'utf8')) as { recs: { site: Rec[]; ignored: Rec[] }; funnel: typeof funnel; ungated: typeof ungated };
  recs.push(...j.recs.site);
  recsIgn.push(...j.recs.ignored);
  for (const [y, m] of Object.entries(j.funnel)) for (const [k, v] of Object.entries(m)) ((funnel[y] ??= {})[k] = (funnel[y]![k] ?? 0) + v);
  for (const [k, a] of Object.entries(j.ungated)) {
    const t = (ungated[k] ??= newAcc());
    t.n += a.n; t.wins += a.wins; t.sumNetR += a.sumNetR; t.sumGrossR += a.sumGrossR; t.sumNetPct += a.sumNetPct;
  }
}
for (const xs of [recs, recsIgn]) xs.sort((a, b) => (a.fillDate < b.fillDate ? -1 : a.fillDate > b.fillDate ? 1 : a.sym < b.sym ? -1 : 1));
const ev = JSON.parse(readFileSync(join(OUT, 'evidence.json'), 'utf8')) as { regimeByDate: Record<string, string>; regimeCount: Record<string, number>; pooledByYear: Record<string, number>; stocks: number; firstDate: string };
const prep = readdirSync(OUT).filter((x) => /^prep-stats-\d+\.json$/.test(x)).map((x) => JSON.parse(readFileSync(join(OUT, x), 'utf8')) as { stocks: number; days: number; skippedThinDays: number; badCandles: number; jumps35: number; noData: string[] });
const prepSum = prep.reduce((a, p) => ({ stocks: a.stocks + p.stocks, days: a.days + p.days, thin: a.thin + p.skippedThinDays, bad: a.bad + p.badCandles, jumps: a.jumps + p.jumps35 }), { stocks: 0, days: 0, thin: 0, bad: 0, jumps: 0 });

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const mean = (xs: number[]) => (xs.length ? sum(xs) / xs.length : 0);
const sd = (xs: number[]) => {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(sum(xs.map((x) => (x - m) ** 2)) / (xs.length - 1));
};
const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : 'n/a');
const f3 = (x: number) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(3) : 'n/a');
const sg = (x: number) => (x >= 0 ? '+' : '') + x.toFixed(2);
const pc = (x: number) => (100 * x).toFixed(1) + '%';
const rs = (x: number) => (x < 0 ? '-' : '') + 'Rs ' + Math.abs(Math.round(x)).toLocaleString('en-IN');
const group = <T>(xs: T[], key: (x: T) => string) => {
  const m = new Map<string, T[]>();
  for (const x of xs) (m.get(key(x)) ?? m.set(key(x), []).get(key(x))!).push(x);
  return [...m].sort((a, b) => (a[0] < b[0] ? -1 : 1));
};

function stats(xs: Rec[]) {
  const n = xs.length;
  const netR = xs.map((x) => x.netR);
  const months = group(xs, (x) => x.exitDate.slice(0, 7)).map(([, v]) => sum(v.map((x) => x.netRs)));
  const outcomes: Record<string, number> = {};
  for (const x of xs) outcomes[x.outcome] = (outcomes[x.outcome] ?? 0) + 1;
  const wins = xs.filter((x) => x.netRs > 0);
  const gl = -sum(xs.filter((x) => x.netRs <= 0).map((x) => x.netRs));
  // Drawdown of cumulative net rupees in order of exit.
  let cum = 0, peak = 0, dd = 0;
  for (const x of [...xs].sort((a, b) => (a.exitDate < b.exitDate ? -1 : 1))) {
    cum += x.netRs;
    peak = Math.max(peak, cum);
    dd = Math.max(dd, peak - cum);
  }
  // Open positions per day (fill day to exit day) and capital tied up.
  const open = new Map<string, { n: number; cap: number }>();
  for (const x of xs) {
    for (let d = new Date(x.fillDate + 'T00:00:00Z'); d.toISOString().slice(0, 10) <= x.exitDate; d.setUTCDate(d.getUTCDate() + 1)) {
      const k = d.toISOString().slice(0, 10);
      const o = open.get(k) ?? { n: 0, cap: 0 };
      o.n++; o.cap += x.notional;
      open.set(k, o);
    }
  }
  const mm = mean(months);
  return {
    n,
    winNet: n ? wins.length / n : 0,
    winGross: n ? xs.filter((x) => x.grossRs > 0).length / n : 0,
    avgGrossR: mean(xs.map((x) => x.grossR)),
    avgNetR: mean(netR),
    seR: n > 1 ? sd(netR) / Math.sqrt(n) : NaN,
    avgGrossPct: mean(xs.map((x) => x.grossPct)),
    avgNetPct: mean(xs.map((x) => x.netPct)),
    avgDays: mean(xs.map((x) => x.days)),
    outcomes,
    t1Hit: xs.filter((x) => x.t1).length,
    grossRs: sum(xs.map((x) => x.grossRs)),
    netRs: sum(xs.map((x) => x.netRs)),
    chargesRs: sum(xs.map((x) => x.chargesRs)),
    avgChargesR: mean(xs.map((x) => x.grossR - x.netR)),
    pf: gl > 0 ? sum(wins.map((x) => x.netRs)) / gl : NaN,
    months: months.length,
    monthsProfitable: months.length ? months.filter((m) => m > 0).length / months.length : 0,
    monthT: months.length > 2 ? mm / (sd(months) / Math.sqrt(months.length)) : NaN,
    maxDrawdownRs: dd,
    maxOpen: Math.max(0, ...[...open.values()].map((o) => o.n)),
    avgOpen: mean([...open.values()].map((o) => o.n)),
    maxCapital: Math.max(0, ...[...open.values()].map((o) => o.cap)),
  };
}
type S = ReturnType<typeof stats>;

const headline = (label: string, s: S) =>
  `| ${label} | ${s.n.toLocaleString('en-IN')} | ${pc(s.winNet)} | ${f3(s.avgGrossR)} | ${f3(s.avgNetR)} | ${sg(s.avgGrossPct)}% | ${sg(s.avgNetPct)}% | ${f2(s.avgDays)} | ${rs(s.grossRs)} | ${rs(s.netRs)} |`;
const HEAD = '| Version | Trades | Win rate (after charges) | Avg R before charges | Avg R after charges | Avg % before | Avg % after | Avg days held | Total before charges | Total after charges |\n|---|---|---|---|---|---|---|---|---|---|';

const isRiskOff = (r: Rec) => ev.regimeByDate[r.planDate] === 'RISK_OFF';
const regimeOn = recs.filter((r) => !isRiskOff(r));
const locked = recs.filter((r) => r.planDate >= LOCK_FROM);
const history = recs.filter((r) => r.planDate < LOCK_FROM);
const lockedRegime = regimeOn.filter((r) => r.planDate >= LOCK_FROM);
const all = stats(recs);
const allRegime = stats(regimeOn);
const sLocked = stats(locked);
const ignAll = stats(recsIgn);
const ignHist = stats(recsIgn.filter((r) => r.planDate < LOCK_FROM));
const ignLocked = stats(recsIgn.filter((r) => r.planDate >= LOCK_FROM));
const ignRegime = stats(recsIgn.filter((r) => !isRiskOff(r)));
const sHist = stats(history);

const yearRows = (xs: Rec[]) =>
  group(xs, (x) => x.fillDate.slice(0, 4)).map(([y, v]) => {
    const s = stats(v);
    return { y, s };
  });
const yearTable = (xs: Rec[]) =>
  '| Year (fill date) | Trades | Win rate | Avg R before | Avg R after | Total after charges | Per trade after charges | Months profitable | Avg days |\n|---|---|---|---|---|---|---|---|---|\n' +
  yearRows(xs).map(({ y, s }) => `| ${y} | ${s.n} | ${pc(s.winNet)} | ${f3(s.avgGrossR)} | ${f3(s.avgNetR)} | ${rs(s.netRs)} | ${rs(s.netRs / s.n)} | ${pc(s.monthsProfitable)} | ${f2(s.avgDays)} |`).join('\n');

const outcomeRows = (s: S) => {
  const o = s.outcomes;
  const g = (k: string) => o[k] ?? 0;
  return [
    ['Reached T2 (+7%): half sold at T1, rest at T2', g('T2')],
    ['Reached T1 (+5%) then stopped at cost', g('T1+cost')],
    ['Reached T1 then closed at the time stop', g('T1+time')],
    ['Reached T1 with only one share, sold in full', g('T1 (all)')],
    ['Stopped out before T1 (stop)', g('STOP')],
    ['Stopped out before T1 (gap through the stop, exit at the open)', g('GAP_STOP')],
    ['Time stop before T1 (closed after 10 sessions)', g('TIME')],
  ] as [string, number][];
};
const outcomeTable = (s: S) =>
  '| How the trade ended | Trades | Share |\n|---|---|---|\n' + outcomeRows(s).map(([l, c]) => `| ${l} | ${c.toLocaleString('en-IN')} | ${pc(c / Math.max(1, s.n))} |`).join('\n') + `\n\nTrades that reached T1 at all: ${s.t1Hit.toLocaleString('en-IN')} (${pc(s.t1Hit / Math.max(1, s.n))}).`;

const byGroup = (xs: Rec[], key: (r: Rec) => string, label: string) =>
  `| ${label} | Trades | Win rate | Avg R before | Avg R after | Avg % after | Total after charges |\n|---|---|---|---|---|---|---|\n` +
  group(xs, key).map(([k, v]) => {
    const s = stats(v);
    return `| ${k} | ${s.n.toLocaleString('en-IN')} | ${pc(s.winNet)} | ${f3(s.avgGrossR)} | ${f3(s.avgNetR)} | ${sg(s.avgNetPct)}% | ${rs(s.netRs)} |`;
  }).join('\n');

const stopBucket = (r: Rec) => (r.stopPct < 0.75 ? '1: under 0.75%' : r.stopPct < 1.5 ? '2: 0.75 to 1.5%' : r.stopPct < 2.5 ? '3: 1.5 to 2.5%' : '4: 2.5 to 3.5%');
const stopTable = (xs: Rec[], label: string) => byGroup(xs, stopBucket, 'Stop distance (' + label + ')');
const bandName = (b: string) => (b === 'STRONG_BULLISH' ? 'Strong Bullish (score 6 and up)' : b === 'BULLISH_WATCHLIST' ? 'Bullish Watchlist (score 4 to 5.5)' : b);

// Score study (no gates).
const scoreStudy = (conf: 'C' | 'U', mode: 'site' | 'ignored' = 'site') => {
  const keys = ['<0', '0', '1', '2', '3', '4', '5', '6', '7'];
  return (
    '| Ichimoku score | Trades | Win rate | Avg R before | Avg R after | Avg % after |\n|---|---|---|---|---|---|\n' +
    keys.map((k) => {
      const a = ungated[`${mode}|${conf}|${k}`];
      if (!a || a.n === 0) return `| ${k} | 0 | | | | |`;
      return `| ${k} | ${a.n.toLocaleString('en-IN')} | ${pc(a.wins / a.n)} | ${f3(a.sumGrossR / a.n)} | ${f3(a.sumNetR / a.n)} | ${sg(a.sumNetPct / a.n)}% |`;
    }).join('\n')
  );
};
const studyAll = (mode: 'site' | 'ignored' = 'site'): Acc => {
  const t = newAcc();
  for (const [k, a] of Object.entries(ungated)) if (k.startsWith(mode + '|') && !k.endsWith('|orders')) { t.n += a.n; t.wins += a.wins; t.sumNetR += a.sumNetR; t.sumGrossR += a.sumGrossR; t.sumNetPct += a.sumNetPct; }
  return t;
};
const sa = studyAll();
const sa2 = studyAll('ignored');

// Funnel.
const fkeys = ['candidates', 'fail:evidence', 'fail:stopcap', 'fail:rr', 'fail:extension', 'watch', 'no-trade', 'no-evidence-yet', 'too-wide-for-500-risk', 'site-buy-setup-with-evidence', 'buy-setup', 'cancel-gap-over-ceiling', 'cancel-not-triggered', 'filled', 'unresolved-at-data-end'];
const funnelTable =
  `| Year | ${fkeys.join(' | ')} |\n|---|${fkeys.map(() => '---').join('|')}|\n` +
  Object.keys(funnel).filter((y) => !y.endsWith('~')).sort().map((y) => `| ${y} | ${fkeys.map((k) => (funnel[y]![k] ?? 0).toLocaleString('en-IN')).join(' | ')} |`).join('\n');

// Intraday comparison.
const intra: [string, number, number, number][] = [
  ['Score 90-100', 81_324, 48.1, 0.143],
  ['Score 80-90', 81_011, 46.8, 0.083],
  ['Score 60-80', 164_523, 45.2, 0.037],
  ['Locked Oct-Dec 2026, score 60+', 9_076, 49.3, 0.107],
];
const intraTable =
  '| Intraday (Day Trader India) | Trades | Won | R per trade before charges | After charges at Rs 50 (0.10R) | After charges at Rs 75 (0.15R) | After charges at Rs 100 (0.20R) |\n|---|---|---|---|---|---|---|\n' +
  intra.map(([l, n, w, r]) => `| ${l} | ${n.toLocaleString('en-IN')} | ${w}% | ${f3(r)} | ${f3(r - 0.1)} | ${f3(r - 0.15)} | ${f3(r - 0.2)} |`).join('\n');
const swingRow = (l: string, s: S) => `| ${l} | ${s.n.toLocaleString('en-IN')} | ${pc(s.winNet)} | ${f3(s.avgGrossR)} | ${f3(s.avgNetR)} (charges took ${f3(s.avgGrossR - s.avgNetR).replace('+', '')}R) |`;

const best = yearRows(recs).filter(({ s }) => s.n >= 30).sort((a, b) => b.s.netRs - a.s.netRs);
const yearsPos = yearRows(recs).filter(({ s }) => s.netRs > 0).length;
const yrs = yearRows(recs).length;
const ci = (s: S) => `${f3(s.avgNetR - 1.96 * s.seR)} to ${f3(s.avgNetR + 1.96 * s.seR)}`;
const conclusionPath = join(process.cwd(), 'research', 'history-backtest', 'conclusion.md');
const conclusion = existsSync(conclusionPath) ? readFileSync(conclusionPath, 'utf8') : '(conclusion not written yet)';
const u = universe();
const pooledYears = Object.entries(ev.pooledByYear).sort().map(([y, c]) => `${y}: ${c.toLocaleString('en-IN')}`).join(', ');

const md = `# Ichimoku swing strategy: long-history backtest

Generated offline from the 5-minute history in \`day-trader-india/data/history5m\`. Nothing here touches the live site, its data or its build. Money figures are for **Rs 500 risked per trade** (shares = 500 / (trigger - stop), capped at Rs 75,000 a position), so they line up with the intraday app. "R" is one risk unit (Rs 500 when the stop is hit with no costs).

## 1. Conclusion

${conclusion}

## 2. Headline numbers (the site's rules, 2015 to 11 Dec 2026)

**The site's own evidence gate would have blocked every trade.** The site only shows a BUY SETUP when the pooled past record of the same signal has a positive net expectancy. Rebuilt month by month from earlier trades only, that record was negative in all 138 months (about -0.4% per trade after charges on the site's own evidence rule, with 56,832 pooled trades by the end). So the strict answer is: **0 BUY SETUPs in 11 years**. To learn anything about the setup, versions A to B2 below switch that one gate off and apply every other gate (stop cap, net R:R of 1.5, liquidity, extension, trend, plus the 2-close confirmation) exactly as the site does.

- **A (main).** The site's paper-trading rules as written. A trigger order that fills on a bar is also exposed to that bar's low, because a daily bar cannot tell whether the low came before or after the fill. This is the conservative reading of the rule.
- **A2 (sensitivity).** Same entries, but the fill day's own high and low are ignored afterwards (the core's market-order path, which starts checking on the next session). This is kinder to stops and unkind to targets. The real result lies somewhere between A and A2; the 5-minute candles could settle it exactly.
- **B and B2 (sensitivity).** A and A2 minus days an approximate market regime calls RISK-OFF (section 8).

${HEAD}
| Site rules including the evidence gate | 0 | | | | | | | | |
${headline('A. Evidence gate off, site fill rule (all history)', all)}
${headline('A. before the locked test', sHist)}
${headline('A2. fill-day moves ignored (all history)', ignAll)}
${headline('A2. before the locked test', ignHist)}
${headline('B. A plus approximate regime filter', allRegime)}
${headline('B2. A2 plus approximate regime filter', ignRegime)}

"Before charges" still includes the site's 0.1% slippage each way. "After charges" adds full Indian delivery charges from charges.ts (brokerage, STT both sides, exchange, SEBI, GST, stamp, depository fee per sell day). Win rate counts a trade as won when it made money after charges.

- Average R after charges for version A is ${f3(all.avgNetR)} with a 95% range of ${ci(all)} (statistical noise only; it ignores the problems in section 8).
- Average charges per trade: ${f3(all.avgGrossR - all.avgNetR).replace('+', '')}R (about ${rs(all.chargesRs / Math.max(1, all.n))} a trade).
- Average win after charges: ${pc(all.winNet)} of trades; profit factor ${f2(all.pf)}.
- Months with a profit (by exit month): ${pc(all.monthsProfitable)} of ${all.months} months. Monthly t-stat of net rupees: ${f2(all.monthT)} (about 2 or more is usually read as "not just luck").
- Years with a profit: ${yearsPos} of ${yrs}. Best year: ${best[0]?.y} (${rs(best[0]?.s.netRs ?? 0)}); worst year with 30+ trades: ${best.at(-1)?.y} (${rs(best.at(-1)?.s.netRs ?? 0)}).
- Worst peak-to-trough fall in cumulative net rupees: ${rs(all.maxDrawdownRs)}. Most positions open at once: ${all.maxOpen}; average ${f2(all.avgOpen)}; peak money tied up ${rs(all.maxCapital)}. The backtest takes every BUY SETUP with no cash limit, so this is what it would have needed.

### How trades ended (version A)

${outcomeTable(all)}

### How trades ended (version A2, fill-day moves ignored)

${outcomeTable(ignAll)}

### By stop distance (how far below the entry the stop sat)

The site picks the tightest valid stop (just under Kijun, 1.75 ATR, or the last swing low), and the stop cap only limits how far it can be, not how close. Very tight stops sit inside normal one-day noise.

${stopTable(recs, 'A, site fill rule')}

${stopTable(recsIgn, 'A2, fill-day moves ignored')}

## 3. Per year

**Version A (site fill rule)**

${yearTable(recs)}

**Version A2 (fill-day moves ignored)**

${yearTable(recsIgn)}

## 4. Locked final test: last 3 months (plans made from ${LOCK_FROM} to 11 Dec 2026)

Locked means these trades were not used to build anything: the strategy has no fitted settings, and the only learned part (the evidence gate) was rebuilt walk-forward from earlier trades. Trades still open on 11 Dec 2026 are left out.

${HEAD}
${headline('A. Locked Oct-Dec 2026', sLocked)}
${headline('B. Locked, with regime filter', stats(lockedRegime))}
${headline('A2. Locked, fill-day moves ignored', ignLocked)}

Win rate ${pc(sLocked.winNet)}, ${sLocked.n} trades, average R after charges ${f3(sLocked.avgNetR)} (95% range ${ci(sLocked)}). With so few trades from one short stretch of market, treat this as a spot check, not a verdict.

${outcomeTable(sLocked)}

## 5. Does a higher score do better?

### Trades the site's rules actually took (version A)

The live rules only take confirmed bullish setups with a score of 4 or more, and confirmed bullish already means at least 5 of 7 points. So only scores 5, 6 and 7 can appear here.

${byGroup(recs, (r) => `Score ${Math.min(7, Math.floor(r.score))}`, 'Ichimoku score (whole points)')}

${byGroup(recs, (r) => bandName(r.band), 'Signal strength')}

### Trades under A2 (fill-day moves ignored)

${byGroup(recsIgn, (r) => `Score ${Math.min(7, Math.floor(r.score))}`, 'Ichimoku score (whole points)')}

${byGroup(recsIgn, (r) => bandName(r.band), 'Signal strength')}

### Every stock-day, no signal gates (to see the full 0 to 7 range), site fill rule

For every third trading day of every stock (liquidity not Poor, stop within 3.5%), I applied the same entry, stop, targets and exit rules, whatever the score and with no confirmation needed. Trades can overlap, so read the pattern, not the exact figures. Totals: ${sa.n.toLocaleString('en-IN')} trades, win rate ${pc(sa.wins / Math.max(1, sa.n))}, average R after charges ${f3(sa.sumNetR / Math.max(1, sa.n))}.

**Confirmed bullish on two closes** (what the site requires):

${scoreStudy('C')}

**Not confirmed** (everything else):

${scoreStudy('U')}

Same study with fill-day moves ignored (A2). Totals: ${sa2.n.toLocaleString('en-IN')} trades, win rate ${pc(sa2.wins / Math.max(1, sa2.n))}, average R after charges ${f3(sa2.sumNetR / Math.max(1, sa2.n))}.

**Confirmed bullish:**

${scoreStudy('C', 'ignored')}

**Not confirmed:**

${scoreStudy('U', 'ignored')}

## 6. Order funnel (version A)

How many stock-days passed each step. "fail:" columns count each gate that failed on a stock-day that already looked like a setup. "no-evidence-yet" is the early months before 30 earlier trades existed.

${funnelTable}

## 7. Side by side with the intraday strategy

Intraday figures are the ones you supplied (before charges, same history, months its model had not seen). Intraday charges of Rs 50 to 100 a trade at Rs 500 risk are 0.10R to 0.20R, shown three ways.

${intraTable}

| Swing (this backtest) | Trades | Won | R before charges | R after charges |
|---|---|---|---|---|
${swingRow('Version A, 2015 to Dec 2026', all)}
${swingRow('Version A, before the locked test', sHist)}
${swingRow('Version A, locked Oct-Dec 2026', sLocked)}
${swingRow('Version A2 (fill-day moves ignored), all', ignAll)}
${swingRow('Version A2, before the locked test', ignHist)}
${swingRow('Version A2, locked Oct-Dec 2026', ignLocked)}
${swingRow('Version B (regime filter), all', allRegime)}

Note the intraday "after charges" rows are estimates from your figures; the swing rows use the real charge model.

## 8. What was missing from the history, and how each piece was treated

| Rule input | In the history? | Treatment |
|---|---|---|
| News gate (high-risk headlines) | No | Treated as PASS, as if you had read the news. Real news would have skipped some trades, so this is slightly generous. |
| Results / board-meeting / ex-date gate | No | Treated as PASS (the site itself needs you to attest this by hand). Overnight earnings gaps are therefore in the results. |
| Regime gate (Nifty 50, Nifty 500, India VIX, breadth) | No index or VIX files | Version A: not applied. Version B: approximated from the stocks themselves (equal-weight index of the ${u.all.length} stocks standing in for Nifty 500, plus breadth; no Nifty 50 or VIX). Regime days: ${Object.entries(ev.regimeCount).map(([k, v]) => `${k} ${v}`).join(', ')}. This is an approximation, not the site's real regime. |
| Evidence gate (30+ pooled trades, positive expectancy) | Rebuilt, then switched off | It failed in every month (see section 2), so versions A to B2 ignore it and apply every other gate. Walk-forward: the evidence used on any day only contains trades that had already exited before the first of that month, refreshed monthly (the site refreshes nightly). Pooled evidence trades by exit year: ${pooledYears}. |
| Stock-level edge ranking, expectation, allocation | Not used | They only rank or size candidates; they do not decide whether a trade is allowed. Every BUY SETUP is taken, each with Rs 500 risk, no cash limit. |
| F&O, live quotes, intraday levels | No | Not needed by the swing rules. |
| Liquidity | Approximated | 20-day average of close x volume, same as the site, but only for the ${u.all.length} stocks in the folder. |

## 9. Problems and limits (read these)

- **Survivorship bias.** The ${u.all.length} stocks are today's liquid names. Stocks that collapsed, were delisted or fell out of the liquid list are missing, which flatters a long-only strategy. The same applies to the intraday numbers, so the comparison is fair, but the absolute swing results are likely too good.
- **Daily bars are built from 5-minute candles** (regular session). The close is the last 5-minute close, not the official closing price, so entries and signals can differ a little from the site.
- **Rules were not tuned on this history by me**, but they were designed by someone who has seen the market; the 5%/7% targets, 1.75 ATR and 10-day hold were not re-fitted, and nothing was changed after seeing results.
- **Same-day clustering.** Many setups appear together when the market turns, so the ${all.n.toLocaleString('en-IN')} trades are fewer independent bets than they look. The monthly t-stat above is the safer read.
- **Evidence window.** buildPlan sees the last ${400} bars (the live site holds about one year). ATR smoothing can differ in the fourth decimal from a full-history run.
- **Fills.** Daily bars cannot show the order of high and low within a day. The site's rules (stop first, trigger fill at the trigger or the open) are used as they are; real fills on gap days may be worse than the 0.1% slippage.
- **Data quality.** ${prepSum.stocks} stocks, ${prepSum.days.toLocaleString('en-IN')} daily bars; ${prepSum.thin} thin days (<50 five-minute candles) skipped; ${prepSum.bad} bad five-minute candles dropped; ${prepSum.jumps} day-to-day moves above 35% (possible un-adjusted corporate actions or real circuit moves; left in). Excluded as funds, not stocks: ${u.excluded.join(', ')}.
- **Liquidity history.** If the broker adjusted prices but not volumes for splits, early-year turnover would look too small and some past setups would be missed (this reduces trade counts, not quality).
- **Charges** use the site's default delivery rates, including the flat depository fee per sell day, which is large on small positions.
`;
writeFileSync(join(OUT, 'REPORT.md'), md);
writeFileSync(join(OUT, 'results.json'), JSON.stringify({ all, allRegime, locked: sLocked, history: sHist, funnel, ungated }, null, 1));
console.log(`report written: ${recs.length} trades`);
