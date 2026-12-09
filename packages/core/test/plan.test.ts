import { describe, expect, it } from 'vitest';
import {
  DEFAULT_PLAN, DEFAULT_SIM, allocate, backtestProfile, buildPlan, buildSnapshotRow, chooseStop, evidenceOf, regimeOf, roundTripCharges, sideCharges,
  simulateTrade, sizePlan, summarise, type Candle, type Evidence, type Instrument, type Trade,
} from '../src';

const inst: Instrument = { key: 'NSE_EQ|X', symbol: 'X', name: 'X Ltd', exchange: 'NSE', series: 'EQ', isin: 'I', tick: 0.05, lot: 1 };
const day = (i: number) => new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10);
const bar = (i: number, o: number, h: number, l: number, c: number, v = 1e6): Candle => ({ date: day(i), open: o, high: h, low: l, close: c, volume: v });
const grow = (n: number, rate: number, v = 1e6): Candle[] =>
  Array.from({ length: n }, (_, i) => {
    const c = 100 * (1 + rate) ** i;
    return bar(i, c, c * 1.005, c * 0.995, c, v);
  });
const ok = (a: number, b: number, t = 0.01) => expect(Math.abs(a - b)).toBeLessThan(t);

describe('charges', () => {
  it('buy-side Rs 1 lakh: brokerage, STT, stamp, exchange, SEBI, GST', () => {
    ok(sideCharges('BUY', 100_000), 20 + 100 + 15 + 2.97 + 0.1 + 0.18 * (20 + 2.97 + 0.1), 0.05);
  });
  it('sell side has DP charge but no stamp; brokerage capped at 2.5% for tiny orders', () => {
    expect(sideCharges('SELL', 100_000)).toBeGreaterThan(sideCharges('BUY', 100_000) - 15 + 18 - 1);
    ok(sideCharges('BUY', 100) - 0.1 - 0.015 - 0.18 * 2.5, 2.5, 0.3);
    expect(roundTripCharges(10, 100, 105)).toBeGreaterThan(0);
  });
});

describe('simulateTrade (no look-ahead, stop first, gap aware)', () => {
  const p = { ...DEFAULT_SIM, slippagePct: 0 };
  const flat = (n: number) => Array.from({ length: n }, (_, i) => bar(i, 100, 100.5, 99.5, 100));
  it('enters at the NEXT open, not the signal close', () => {
    const c = [...flat(5), bar(5, 101, 101.5, 100.5, 101), ...flat(3).map((b, i) => bar(6 + i, 101, 101.2, 100.9, 101))];
    expect(simulateTrade(c, 4, () => 95, p)!.entry).toBe(101);
  });
  it('same-candle stop and target: stop wins', () => {
    const c = [...flat(3), bar(3, 100, 106, 94, 100)];
    const t = simulateTrade(c, 2, () => 95, p)!;
    expect(t.reason).toBe('STOP');
    expect(t.reached[5]).toBeNull();
    expect(t.netPct).toBeLessThan(0);
  });
  it('gap below the stop exits at the open, worse than the stop', () => {
    const c = [...flat(3), bar(3, 100, 100.5, 99.5, 100), bar(4, 90, 91, 89, 90)];
    const t = simulateTrade(c, 2, () => 95, p)!;
    expect(t.reason).toBe('GAP_STOP');
    expect(t.exit).toBe(90);
  });
  it('target hit exits at T1; probes record days to first touch; stop after target keeps the win', () => {
    const c = [...flat(3), bar(3, 100, 102, 99.6, 101), bar(4, 101, 106.2, 100.5, 106), bar(5, 106, 107.5, 90, 91)];
    const t = simulateTrade(c, 2, () => 95, p)!;
    expect(t.reason).toBe('TARGET');
    expect(t.days).toBe(2);
    expect(t.reached[5]).toBe(2);
    expect(t.reached[7]).toBeNull(); // 107.5 is +7.5% on day 3 but the stop (95) hit first that candle
    expect(t.netPct).toBeGreaterThan(4);
  });
  it('time stop at the close of the last session', () => {
    const c = [...flat(2), ...Array.from({ length: 15 }, (_, i) => bar(2 + i, 100, 100.4, 99.6, 100.1))];
    const t = simulateTrade(c, 1, () => 95, { ...p, maxHold: 5 })!;
    expect(t.reason).toBe('TIME');
    expect(t.days).toBe(5);
  });
  it('chooseStop takes the tightest valid candidate', () => {
    ok(chooseStop(100, 90, 2, 97, 1.75), 97 * 0.998);
    ok(chooseStop(100, 99, 1, null, 1.75), 99 * 0.997);
  });
});

describe('profile backtest and evidence', () => {
  it('produces non-overlapping trades on a steady uptrend', () => {
    const t = backtestProfile(grow(260, 0.002));
    expect(t.length).toBeGreaterThan(3);
    for (let i = 1; i < t.length; i++) expect(t[i]!.entryDate > t[i - 1]!.entryDate).toBe(true);
    expect(t.every((x) => x.stop < x.entry)).toBe(true);
  });
  it('illiquid names produce no trades', () => expect(backtestProfile(grow(260, 0.002, 100))).toHaveLength(0));
  it('70/30 chronological split and the 30-trade sufficiency flag', () => {
    const mk = (i: number, net: number): Trade => ({ signalDate: day(i), entryDate: day(i + 1), entry: 100, stop: 97, exit: 100, reason: 'TIME', days: 3, mfePct: 1, mfeDay: 1, maePct: -1, netPct: net, rMultiple: net / 3, reached: { 5: net > 0 ? 2 : null, 6: null, 7: null } });
    const trades = Array.from({ length: 40 }, (_, i) => mk(i, i < 28 ? 1 : -1));
    const e = evidenceOf(trades);
    expect(e.inSample.n).toBe(28);
    expect(e.outOfSample.n).toBe(12);
    expect(e.inSample.expectancyPct).toBe(1);
    expect(e.outOfSample.expectancyPct).toBe(-1);
    expect(e.sufficient).toBe(true);
    expect(evidenceOf(trades.slice(0, 29)).sufficient).toBe(false);
    expect(summarise(trades).hit[5]).toBeCloseTo(28 / 40);
  });
});

describe('regime', () => {
  it('uptrending index + healthy breadth + calm VIX is risk-on; the mirror is risk-off; nothing is neutral', () => {
    const up = grow(260, 0.002);
    const dn = Array.from({ length: 260 }, (_, i) => bar(i, 300 - i, 301 - i, 299 - i, 300 - i));
    const calm = Array.from({ length: 20 }, (_, i) => bar(i, 12, 12, 12, 12 - i * 0.01));
    const high = Array.from({ length: 20 }, (_, i) => bar(i, 25, 25, 25, 25 + i));
    expect(regimeOf({ nifty50: up, nifty500: up, vix: calm, breadth: { pctAboveCloud: 70, strongBullish: 300, strongBearish: 50 } }).regime).toBe('RISK_ON');
    expect(regimeOf({ nifty50: dn, nifty500: dn, vix: high, breadth: { pctAboveCloud: 20, strongBullish: 20, strongBearish: 300 } }).regime).toBe('RISK_OFF');
    expect(regimeOf({}).regime).toBe('NEUTRAL');
  });
});

describe('trade plan', () => {
  const candles = grow(260, 0.002);
  const row = buildSnapshotRow(inst, candles)!;
  const good: Evidence = evidenceOf(Array.from({ length: 60 }, (_, i) => ({ signalDate: day(i), entryDate: day(i + 1), entry: 100, stop: 98, exit: 105, reason: 'TARGET' as const, days: 4, mfePct: 6, mfeDay: 1, maePct: -1, netPct: 1.2, rMultiple: 0.6, reached: { 5: 4, 6: 6, 7: null } })));
  it('builds entry, stop, targets with sane geometry and net R:R', () => {
    const p = buildPlan({ row, candles, regime: 'RISK_ON', evidence: good, cfg: { ...DEFAULT_PLAN, requireNewsCheck: false } })!;
    expect(p.stop).toBeLessThan(p.entry.trigger);
    expect(p.targets.t1).toBeGreaterThan(p.entry.trigger * 1.049);
    expect(p.targets.t2).toBeGreaterThan(p.targets.t1);
    expect(p.stopPct).toBeLessThanOrEqual(3.5);
    expect(p.rrNet).toBeGreaterThan(1.5);
    expect(p.entry.ceiling).toBeGreaterThan(p.entry.trigger);
  });
  it('all gates pass (with news check waived) gives BUY SETUP; by default unverified news keeps it at WATCH', () => {
    expect(buildPlan({ row, candles, regime: 'RISK_ON', evidence: good, cfg: { ...DEFAULT_PLAN, requireNewsCheck: false } })!.verdict).toBe('BUY_SETUP');
    const d = buildPlan({ row, candles, regime: 'RISK_ON', evidence: good })!;
    expect(d.verdict).toBe('WATCH');
    expect(d.gates.find((g) => g.id === 'news')!.status).toBe('UNKNOWN');
  });
  it('insufficient or negative evidence can never be a BUY SETUP', () => {
    const few = evidenceOf(good.all.n ? [] : []);
    expect(buildPlan({ row, candles, regime: 'RISK_ON', evidence: few, cfg: { ...DEFAULT_PLAN, requireNewsCheck: false } })!.verdict).toBe('WATCH');
    expect(buildPlan({ row, candles, regime: 'RISK_ON', evidence: null, cfg: { ...DEFAULT_PLAN, requireNewsCheck: false } })!.verdict).toBe('WATCH');
  });
  it('RISK-OFF blocks new longs; poor liquidity is NO TRADE', () => {
    expect(buildPlan({ row, candles, regime: 'RISK_OFF', evidence: good, cfg: { ...DEFAULT_PLAN, requireNewsCheck: false } })!.verdict).toBe('WATCH');
    expect(buildPlan({ row: { ...row, liq: 'POOR' }, candles, regime: 'RISK_ON', evidence: good })!.verdict).toBe('NO_TRADE');
  });
  it('sizing: risk binds, never exceeds position cap or 1% of daily traded value', () => {
    const p = buildPlan({ row, candles, regime: 'RISK_ON', evidence: good, cfg: { ...DEFAULT_PLAN, requireNewsCheck: false } })!;
    const s = sizePlan(p, { capital: 500_000, riskPct: 0.75, maxPositionPct: 20 });
    expect(s.qty).toBeGreaterThan(0);
    expect(s.amount).toBeLessThanOrEqual(100_000 + p.entry.trigger);
    expect(s.stopLossRs).toBeLessThanOrEqual(3750 + 10);
    expect(s.t1ProfitRs).toBeGreaterThan(0);
    const thin = sizePlan({ ...p, turnoverRs: 5e5 }, { capital: 5_000_000, riskPct: 1, maxPositionPct: 20 });
    expect(thin.binding).toBe('liquidity');
    expect(thin.amount).toBeLessThanOrEqual(5e5 * 0.01 + p.entry.trigger);
  });
  it('allocation: max positions, cash reserve, open-risk cap; only BUY SETUPs', () => {
    const base = buildPlan({ row, candles, regime: 'RISK_ON', evidence: good, cfg: { ...DEFAULT_PLAN, requireNewsCheck: false } })!;
    const plans = Array.from({ length: 8 }, (_, i) => ({ ...base, sym: `S${i}`, rank: 90 - i }));
    const r = allocate([...plans, { ...base, sym: 'W', verdict: 'WATCH' as const, rank: 99 }], []);
    expect(r.lines.length).toBeLessThanOrEqual(5);
    expect(r.lines.every((l) => l.plan.verdict === 'BUY_SETUP')).toBe(true);
    expect(r.cash).toBeGreaterThanOrEqual(500_000 * 0.1 - 1);
    expect(r.openRiskPct).toBeLessThanOrEqual(3);
    const tight = allocate(plans, [], { ...{ capital: 500_000, riskPct: 0.75, maxPositionPct: 20, maxPositions: 5, maxPerSector: 2, maxSectorPct: 35, cashReservePct: 10 }, maxOpenRiskPct: 1 });
    expect(tight.lines.length).toBeLessThan(r.lines.length); // 1% open-risk cap binds before the position-count cap
    expect(tight.openRiskPct).toBeLessThanOrEqual(1);
    expect(tight.skipped.some((s) => /open risk/.test(s.reason))).toBe(true);
  });
});
