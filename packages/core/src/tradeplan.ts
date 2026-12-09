import { chooseStop, type Evidence } from './backtest';
import { DEFAULT_CHARGES, roundTripCharges, type ChargeConfig } from './charges';
import { analyse } from './ichimoku';
import { atr, sma, swings } from './indicators';
import { eventsGate, newsGate, type EventCheck, type NewsCheck } from './intel';
import type { Regime } from './regime';
import type { SnapshotRow } from './snapshot';
import type { Candle } from './types';

export interface PlanConfig {
  riskPct: number; // % of capital risked per trade
  maxPositionPct: number; // % of capital per position
  stopCapPct: number;
  atrMult: number;
  t1Pct: number;
  t2Pct: number;
  minRR: number; // net R:R to T1
  maxExtensionPct: number; // above Kijun
  holdSessions: number;
  minEvidenceN: number;
  maxAdvPct: number; // order value as % of average daily traded value
  minScore: number;
  blockRiskOff: boolean;
  /** While true, news/event gates must PASS (not merely be unknown) for BUY SETUP. */
  requireNewsCheck: boolean;
}
export const DEFAULT_PLAN: PlanConfig = {
  riskPct: 0.75, maxPositionPct: 20, stopCapPct: 3.5, atrMult: 1.75, t1Pct: 5, t2Pct: 7, minRR: 1.5, maxExtensionPct: 6,
  holdSessions: 10, minEvidenceN: 30, maxAdvPct: 1, minScore: 4, blockRiskOff: true, requireNewsCheck: true,
};

export type Verdict = 'BUY_SETUP' | 'WATCH' | 'NO_TRADE';
export type GateStatus = 'PASS' | 'FAIL' | 'UNKNOWN';
export interface Gate {
  id: string;
  label: string;
  status: GateStatus;
  reason: string;
  /** A failed hard gate means NO TRADE; a failed soft gate means WATCH. */
  hard: boolean;
}

export interface TradePlan {
  key: string;
  sym: string;
  name: string;
  verdict: Verdict;
  gates: Gate[];
  asOf: string;
  rank: number;
  close: number;
  entry: { trigger: number; zoneLow: number; zoneHigh: number; ceiling: number; text: string };
  stop: number;
  stopPct: number;
  targets: { t1: number; t2: number; t3: number | null };
  /** Net of round-trip charges. */
  rrNet: number;
  riskPerShare: number;
  costPerShare: number;
  turnoverRs: number;
  holdSessions: number;
  evidence: Evidence | null;
  /** mfePct: average best gain reached (high vs entry) within the holding window after this stock's past signals. */
  stockEvidence: { n: number; hit5: number; expectancyPct: number; mfePct?: number; mfeDays?: number } | null;
  news: NewsCheck | null;
  events: EventCheck | null;
}

export interface PlanInputs {
  row: SnapshotRow;
  candles: readonly Candle[]; // completed bars only
  regime: Regime | null;
  evidence: Evidence | null;
  stockEvidence?: TradePlan['stockEvidence'];
  news?: NewsCheck | null;
  events?: EventCheck | null;
  cfg?: PlanConfig;
  charges?: ChargeConfig;
}

const r2 = (x: number) => Math.round(x * 100) / 100;

export function buildPlan(i: PlanInputs): TradePlan | null {
  const cfg = i.cfg ?? DEFAULT_PLAN;
  const ch = i.charges ?? DEFAULT_CHARGES;
  const c = i.candles;
  if (c.length < 80) return null;
  const a = analyse(c);
  const last = a.last;
  if (!last) return null;
  const n = c.length - 1;
  const hi = c.map((x) => x.high);
  const lo = c.map((x) => x.low);
  const cl = c.map((x) => x.close);
  const atrV = atr(hi, lo, cl)[n]!;
  const kijun = a.ich.kijun[n]!;
  const sw = swings(hi, lo, 3);
  const swingLow = sw.lows.filter((l) => l.index >= n - 30).at(-1)?.price ?? null;

  // Entry: buy strength through the last high (not before), inside a zone anchored at Kijun, never chase past the ceiling.
  const trigger = r2(c[n]!.high * 1.001);
  const ceiling = r2(Math.min(trigger * 1.015, kijun * (1 + cfg.maxExtensionPct / 100)));
  const zoneLow = r2(Math.max(kijun, c[n]!.close * 0.985));
  const entry = trigger;
  const stop = r2(chooseStop(entry, kijun, atrV, swingLow, cfg.atrMult));
  const risk = entry - stop;
  const stopPct = (risk / entry) * 100;
  const t1 = r2(entry * (1 + cfg.t1Pct / 100));
  const t2 = r2(entry * (1 + cfg.t2Pct / 100));
  const resistances = [...sw.highs.filter((h) => h.price > t2).map((h) => h.price), Math.max(...hi.slice(-252))].filter((p) => p > t2);
  const t3 = resistances.length ? r2(Math.min(...resistances)) : null;

  const qtyRef = Math.max(1, Math.floor(100_000 / entry));
  const costPerShare = roundTripCharges(qtyRef, entry, t1, ch) / qtyRef;
  const rrNet = (t1 - entry - costPerShare) / (risk + costPerShare);

  const turnover = (i.row.turnoverCr ?? 0) * 1e7;
  const m200 = sma(cl, 200);
  const rising200 = Number.isFinite(m200[n]!) && m200[n]! > (m200[n - 10] ?? Infinity);
  const above200 = Number.isFinite(m200[n]!) && cl[n]! > m200[n]!;

  const g = (id: string, label: string, status: GateStatus, reason: string, hard = false): Gate => ({ id, label, status, reason, hard });
  const ev = i.evidence;
  const evOk = !!ev && ev.sufficient;
  const oosOk = !ev || ev.outOfSample.n < 10 || ev.outOfSample.expectancyPct > 0;
  const nw = newsGate(i.news);
  const evg = eventsGate(i.events, c[c.length - 1]!.date, 14);
  const gates: Gate[] = [
    g('signal', 'Confirmed Strong Bullish / Bullish Watchlist', a.confirmedBullish && last.score >= cfg.minScore ? 'PASS' : 'FAIL',
      a.confirmedBullish ? `Confirmed, score ${last.score}${last.score >= cfg.minScore ? '' : ` below ${cfg.minScore}`}.` : 'Not confirmed on two consecutive closes.', true),
    g('liquidity', 'Liquidity not Poor', i.row.liq !== 'POOR' ? 'PASS' : 'FAIL', `${i.row.liq.toLowerCase()}: avg traded value Rs ${i.row.turnoverCr} crore/day.`, true),
    g('trend', 'Above rising 200 DMA or above cloud', (above200 && rising200) || last.cloudState === 'ABOVE' ? 'PASS' : 'FAIL',
      last.cloudState === 'ABOVE' ? 'Price above the cloud.' : above200 && rising200 ? 'Above a rising 200 DMA.' : 'Below the cloud and not above a rising 200 DMA.', true),
    g('regime', 'Market regime not RISK-OFF', i.regime === null ? 'UNKNOWN' : i.regime === 'RISK_OFF' && cfg.blockRiskOff ? 'FAIL' : 'PASS',
      i.regime === null ? 'Regime not available.' : `Regime is ${i.regime.replace('_', '-')}.`),
    g('news', 'No high-risk news', nw.status, nw.reason),
    g('events', 'No results/ex-date/board meeting in holding window', evg.status, evg.reason),
    g('extension', `Not extended >${cfg.maxExtensionPct}% above Kijun`, last.kijunDistance * 100 <= cfg.maxExtensionPct ? 'PASS' : 'FAIL', `${(last.kijunDistance * 100).toFixed(1)}% above Kijun.`),
    g('stopcap', `Stop within ${cfg.stopCapPct}% cap`, stopPct <= cfg.stopCapPct ? 'PASS' : 'FAIL', `Tightest valid stop is ${stopPct.toFixed(1)}% below entry.`),
    g('rr', `Net R:R to T1 at least ${cfg.minRR}`, rrNet >= cfg.minRR ? 'PASS' : 'FAIL', `${rrNet.toFixed(2)} after charges (reward ${cfg.t1Pct}%, risk ${stopPct.toFixed(1)}%).`),
    g('evidence', `Evidence: at least ${cfg.minEvidenceN} pooled trades, positive net expectancy`,
      !ev ? 'UNKNOWN' : !evOk ? 'FAIL' : ev.all.expectancyPct > 0 && oosOk ? 'PASS' : 'FAIL',
      !ev ? 'Evidence not computed yet.' : !evOk ? `Insufficient evidence: ${ev.all.n} pooled trades.` : `${ev.all.n} trades, net expectancy ${ev.all.expectancyPct.toFixed(2)}%${ev.outOfSample.n >= 10 ? `, out-of-sample ${ev.outOfSample.expectancyPct.toFixed(2)}%` : ''}.`),
    g('adv', `Order below ${cfg.maxAdvPct}% of daily traded value`, 'UNKNOWN', 'Checked when the position is sized.'),
  ];

  const hardFail = gates.some((x) => x.hard && x.status === 'FAIL');
  const anyFail = gates.some((x) => x.status === 'FAIL');
  const unknownBlocks = gates.some((x) => x.status === 'UNKNOWN' && ((x.id === 'news' || x.id === 'events') ? cfg.requireNewsCheck : x.id === 'evidence' || x.id === 'regime'));
  const verdict: Verdict = hardFail ? 'NO_TRADE' : anyFail || unknownBlocks ? 'WATCH' : 'BUY_SETUP';

  return {
    key: i.row.key, sym: i.row.sym, name: i.row.name, verdict, gates, asOf: c[n]!.date, rank: i.row.rank, close: c[n]!.close,
    entry: { trigger, zoneLow, zoneHigh: ceiling, ceiling, text: `Buy on a move above ${trigger} (prior high). Zone ${zoneLow}-${ceiling}. Do not chase above ${ceiling}.` },
    stop, stopPct: r2(stopPct), targets: { t1, t2, t3 }, rrNet: r2(rrNet), riskPerShare: r2(risk), costPerShare: r2(costPerShare),
    turnoverRs: turnover, holdSessions: cfg.holdSessions, evidence: ev, stockEvidence: i.stockEvidence ?? null,
    news: i.news ?? null, events: i.events ?? null,
  };
}

export interface Sizing {
  qty: number;
  amount: number;
  pctOfCapital: number;
  stopLossRs: number; // max loss at stop, incl. charges
  t1ProfitRs: number; // net
  t2ProfitRs: number; // net
  binding: 'risk' | 'position-cap' | 'liquidity' | 'none';
  advOk: boolean;
}

/** Size from capital and risk %. Risk includes round-trip charges; position and liquidity caps can bind first. */
export function sizePlan(p: TradePlan, o: { capital: number; riskPct: number; maxPositionPct: number; maxAdvPct?: number; charges?: ChargeConfig }): Sizing {
  const ch = o.charges ?? DEFAULT_CHARGES;
  const byRisk = Math.floor((o.capital * o.riskPct) / 100 / (p.riskPerShare + p.costPerShare));
  const byCap = Math.floor((o.capital * o.maxPositionPct) / 100 / p.entry.trigger);
  const byAdv = p.turnoverRs > 0 ? Math.floor((p.turnoverRs * (o.maxAdvPct ?? 1)) / 100 / p.entry.trigger) : Infinity;
  const qty = Math.max(0, Math.min(byRisk, byCap, byAdv));
  const binding = qty === byAdv && byAdv < Math.min(byRisk, byCap) ? 'liquidity' : qty === byCap && byCap < byRisk ? 'position-cap' : qty === byRisk ? 'risk' : 'none';
  const e = p.entry.trigger;
  const net = (exit: number) => (exit - e) * qty - roundTripCharges(qty, e, exit, ch);
  return {
    qty, amount: r2(qty * e), pctOfCapital: r2((qty * e * 100) / o.capital), stopLossRs: Math.round(-net(p.stop)),
    t1ProfitRs: Math.round(net(p.targets.t1)), t2ProfitRs: Math.round(net(p.targets.t2)), binding, advOk: qty <= byAdv,
  };
}

/**
 * No free source lists results dates, so the events gate is usually UNKNOWN. The user may attest that they checked the
 * company calendar themselves; only then does a plan whose every other gate passes become BUY SETUP. Never the default.
 */
export function effectiveVerdict(p: TradePlan, userChecksEvents: boolean): Verdict {
  if (p.verdict !== 'WATCH' || !userChecksEvents) return p.verdict;
  const blocking = p.gates.filter((g) => g.id !== 'adv' && g.status !== 'PASS');
  return blocking.length > 0 && blocking.every((g) => g.id === 'events' && g.status === 'UNKNOWN') ? 'BUY_SETUP' : p.verdict;
}
