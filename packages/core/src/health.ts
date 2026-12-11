/**
 * Trend health of a stock someone holds, paper-trades or watches, and the personal alerts built on it. Shared by the
 * browser (in-tab alerts, health column) and the scheduled push job, so both say the same thing.
 *
 * Levels (score is whole points 0-7):
 * - STRONG  score 6+, price above the cloud and above Kijun.
 * - OK      neither strong nor weakening.
 * - WEAK    score 4 or lower, or 2+ points below the best score since the stock was bought / starred, or the last close
 *           below Kijun, or the live price back inside the cloud.
 * - EXIT    the last close below the cloud, a confirmed bearish trend, or the stop hit (live).
 *
 * Alerts fire on a change of level (once per level per day), never on a state that merely persists. A stock that
 * weakened counts as STRONG again only when its last CLOSE scores 6+, so one hovering around a line does not ping
 * every check.
 */
import { displayScore } from './stockview';
import { stopOf, setupMetrics } from './metrics';
import type { BoardRow } from './alerts';
import type { ValuedPosition } from './holdings';

export type HealthLevel = 'STRONG' | 'OK' | 'WEAK' | 'EXIT';
export const HEALTH_RANK: Record<HealthLevel, number> = { EXIT: 0, WEAK: 1, OK: 2, STRONG: 3 };
export const HEALTH_LABEL: Record<HealthLevel, string> = { STRONG: 'Strong', OK: 'Holding', WEAK: 'Weakening', EXIT: 'Exit signal' };

export interface Health {
  level: HealthLevel;
  /** Whole-point score used (live during the session, else the last close). */
  score: number;
  closeScore: number;
  reasons: string[];
  /** Kijun price now (live when available): the natural trailing stop. */
  kijun: number | null;
}

/** Kijun price from a % distance. */
const kijunFrom = (price: number, pct: number | null | undefined) => (pct == null || !Number.isFinite(pct) || pct <= -100 ? null : price / (1 + pct / 100));

export function healthOf(b: BoardRow, ctx: { peak?: number | null; stop?: number | null; short?: boolean } = {}): Health {
  const r = b.row;
  const closeScore = displayScore(r.score);
  const score = b.now ? displayScore(b.now.score) : closeScore;
  const cloudNow = b.now?.cloud ?? r.cloud;
  const kijunPctNow = b.now?.kijunPct ?? r.kijunPct;
  const kijun = kijunFrom(b.ltp, kijunPctNow);
  const reasons: string[] = [];
  if (ctx.short) return shortHealth(b, ctx, { score, closeScore, cloudNow, kijunPctNow, kijun });
  const peak = Math.max(ctx.peak ?? score, score);

  const exit: string[] = [];
  if (ctx.stop && b.ltp > 0 && b.ltp <= ctx.stop) exit.push(`price ₹${b.ltp.toFixed(2)} at or below your stop ₹${ctx.stop.toFixed(2)}`);
  if (r.date && r.cloud === 'BELOW') exit.push('closed below the Ichimoku cloud');
  if (r.conf === -1) exit.push('bearish trend confirmed on two closes');
  if (exit.length) return { level: 'EXIT', score, closeScore, reasons: exit, kijun };

  const weak: string[] = [];
  if (score <= 4) weak.push(`score ${score} of 7`);
  if (peak - score >= 2) weak.push(`score down from ${peak} to ${score}`);
  if (r.date && r.kijunPct < 0) weak.push('closed below Kijun');
  if (b.now && cloudNow !== 'ABOVE' && r.cloud === 'ABOVE') weak.push(`price back ${cloudNow === 'BELOW' ? 'below' : 'inside'} the cloud today`);
  if (weak.length) return { level: 'WEAK', score, closeScore, reasons: weak, kijun };

  if (score >= 6 && cloudNow === 'ABOVE' && kijunPctNow >= 0) {
    reasons.push(`score ${score} of 7, above cloud and Kijun`);
    return { level: 'STRONG', score, closeScore, reasons, kijun };
  }
  reasons.push(`score ${score} of 7`);
  return { level: 'OK', score, closeScore, reasons, kijun };
}

/**
 * Health of a short position: the same ladder mirrored. A falling stock is healthy for the short, a rising one is not.
 * The score in the result is the bearish score (-score), so "higher is better" holds and the peak logic is unchanged.
 */
function shortHealth(b: BoardRow, ctx: { peak?: number | null; stop?: number | null }, m: { score: number; closeScore: number; cloudNow: string; kijunPctNow: number; kijun: number | null }): Health {
  const r = b.row;
  const score = -m.score;
  const closeScore = -m.closeScore;
  const peak = Math.max(ctx.peak ?? score, score);
  const base = { score, closeScore, kijun: m.kijun };

  const exit: string[] = [];
  if (ctx.stop && b.ltp > 0 && b.ltp >= ctx.stop) exit.push(`price ₹${b.ltp.toFixed(2)} at or above your stop ₹${ctx.stop.toFixed(2)}`);
  if (r.date && r.cloud === 'ABOVE') exit.push('closed above the Ichimoku cloud');
  if (r.conf === 1) exit.push('bullish trend confirmed on two closes');
  if (exit.length) return { level: 'EXIT', reasons: exit, ...base };

  const weak: string[] = [];
  if (score <= 4) weak.push(`bearish score ${score} of 7`);
  if (peak - score >= 2) weak.push(`bearish score down from ${peak} to ${score}`);
  if (r.date && r.kijunPct > 0) weak.push('closed above Kijun');
  if (b.now && m.cloudNow !== 'BELOW' && r.cloud === 'BELOW') weak.push(`price back ${m.cloudNow === 'ABOVE' ? 'above' : 'inside'} the cloud today`);
  if (weak.length) return { level: 'WEAK', reasons: weak, ...base };

  if (score >= 6 && m.cloudNow === 'BELOW' && m.kijunPctNow <= 0) return { level: 'STRONG', reasons: [`bearish score ${score} of 7, below cloud and Kijun`], ...base };
  return { level: 'OK', reasons: [`bearish score ${score} of 7`], ...base };
}

export interface HealthState {
  level: HealthLevel;
  peak: number | null;
}

export type HealthEvent = 'EXIT' | 'WEAK' | 'STRONG' | null;

/** Next stored state and the event to announce, with hysteresis on the way back up. */
export function nextHealth(prev: HealthState | null, h: Health, opts: { position: boolean }): { state: HealthState; event: HealthEvent } {
  const peak = Math.max(prev?.peak ?? h.score, h.score);
  let level = h.level;
  // Back to STRONG after weakness needs the close, not a live wobble.
  if (prev && HEALTH_RANK[prev.level] <= HEALTH_RANK.WEAK && level === 'STRONG' && h.closeScore < 6) level = 'OK';
  // After an exit signal the best score restarts, so a recovery is judged from where it is now.
  const state = { level, peak: level === 'EXIT' ? h.score : peak };
  if (!prev) return { state, event: opts.position && (level === 'EXIT' || level === 'WEAK') ? level : null };
  if (level === prev.level) return { state, event: null };
  if (level === 'EXIT') return { state, event: 'EXIT' };
  if (level === 'WEAK' && HEALTH_RANK[prev.level] > HEALTH_RANK.WEAK) return { state, event: 'WEAK' };
  if (level === 'STRONG') return { state, event: 'STRONG' };
  return { state, event: null };
}

// ---- personal alerts ------------------------------------------------------------------------------------------

export type AlertSeverity = 'critical' | 'warning' | 'info' | 'positive';
export type PersonalKind = 'exit' | 'weak' | 'strong' | 'stop' | 'target' | 'momentum' | 'day';

export interface PersonalAlert {
  /** Dedupe key: one per person, stock, kind and day. */
  id: string;
  key: string;
  sym: string;
  kind: PersonalKind;
  severity: AlertSeverity;
  /** 0-100: how much this deserves attention now (kind, whether money is in it, position size, P&L). */
  relevance: number;
  title: string;
  text: string;
  /** The ideal next step for this person, in one sentence. */
  action: string;
}

/** One stock on a person's list, with whatever they hold of it. */
export interface MyStock {
  b: BoardRow;
  real?: ValuedPosition;
  paper?: ValuedPosition;
  watched: boolean;
}

const rs = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 2 })}`;
const pc = (n: number) => `${n > 0 ? '+' : ''}${n.toFixed(1)}%`;
const BASE: Record<PersonalKind, number> = { stop: 92, exit: 85, target: 80, weak: 65, strong: 55, momentum: 45, day: 40 };
const SEVERITY: Record<PersonalKind, AlertSeverity> = { stop: 'critical', exit: 'critical', target: 'positive', weak: 'warning', strong: 'positive', momentum: 'info', day: 'info' };

export function relevanceOf(kind: PersonalKind, s: MyStock): number {
  let r = BASE[kind];
  const pos = s.real ?? s.paper;
  if (s.real) r += 10;
  else if (s.paper) r += 5;
  else if (!s.watched) r -= 15;
  if (pos?.weight) r += Math.min(8, pos.weight / 5);
  if ((kind === 'exit' || kind === 'weak') && pos?.unrealizedPct != null && pos.unrealizedPct < 0) r += 4;
  return Math.max(0, Math.min(100, Math.round(r)));
}

function shortAction(kind: PersonalKind, pnl: number | null | undefined, trail: string | null): string {
  switch (kind) {
    case 'stop':
      return 'Buy back as planned: the stop is there to cap this loss.';
    case 'exit':
      return pnl != null && pnl > 0 ? `Book the profit (${pc(pnl)}): buy back, or keep at most a small part with a stop at ${trail ?? 'today\'s high'}.` : `Buy back or cut size: the fall behind the short has turned${pnl != null ? ` (position ${pc(pnl)})` : ''}.`;
    case 'weak':
      return trail ? `Do not add. Tighten the stop to Kijun at ${trail}; buy back if it closes above.` : 'Do not add. Tighten the stop and buy back on a close above Kijun.';
    case 'target':
      return 'Buy back at least half here and trail the rest with the stop at your entry or Kijun.';
    case 'strong':
      return trail ? `Hold the short. Trail the stop down to Kijun at ${trail}.` : 'Hold the short and let the fall run.';
    case 'momentum':
      return 'This momentum is upwards: it works against your short. Check the stop.';
    case 'day':
      return 'Check the position: big moves often retrace part of the day.';
  }
}

/** The ideal next step, in plain words, for what the person has in the stock. */
export function actionFor(kind: PersonalKind, s: MyStock, h: Health): string {
  const pos = s.real ?? s.paper;
  const owned = !!pos && pos.status === 'OPEN';
  const short = owned && pos!.qty < 0;
  const pnl = pos?.unrealizedPct;
  const trail = h.kijun && (short ? h.kijun > s.b.ltp : h.kijun < s.b.ltp) ? rs(h.kijun) : null;
  if (short) return shortAction(kind, pnl, trail);
  const plan = stopOf(s.b.row, s.b.ltp);
  const m = setupMetrics(s.b.row, { price: s.b.ltp });
  switch (kind) {
    case 'stop':
      return owned ? 'Exit as planned: the stop is there to cap this loss.' : 'Your stop level was hit.';
    case 'exit':
      if (!owned) return 'Do not buy. Wait for a close back above the cloud before considering it again.';
      return pnl != null && pnl > 0
        ? `Book the profit (${pc(pnl)}): sell, or keep at most a small part with a stop at ${trail ?? 'today\'s low'}.`
        : `Exit or cut size: the trend behind the buy has broken${pnl != null ? ` (position ${pc(pnl)})` : ''}.`;
    case 'weak':
      if (!owned) return 'Wait: no new entry until the score is back to 6 or more on a close.';
      return trail ? `Do not add. Tighten the stop to Kijun at ${trail}; sell if it closes below.` : 'Do not add. Tighten the stop and sell on a close below Kijun.';
    case 'target':
      return 'Book at least half here and trail the rest with the stop at your entry or Kijun.';
    case 'strong':
      if (owned) return trail ? `Hold. Trail the stop up to Kijun at ${trail}.` : 'Hold and let the trend run.';
      return plan
        ? `Buy zone near ${rs(s.b.ltp)}, stop ${rs(plan.stop)} (${plan.pct.toFixed(1)}% risk)${m.upside != null ? `, typical upside ${pc(m.upside)}` : ''}.`
        : `Buy zone near ${rs(s.b.ltp)} with a stop under Kijun.`;
    case 'momentum':
      return plan ? `Early momentum: wait for the close to confirm, then buy with a stop at ${rs(plan.stop)}.` : 'Early momentum: wait for the close to confirm before buying.';
    case 'day':
      return owned ? 'Check the position: big moves often retrace part of the day.' : 'Review the chart before acting on one day.';
  }
}

const istDay = (ts: number) => new Date(ts + 5.5 * 3_600_000).toISOString().slice(0, 10);

/**
 * Personal alerts for one person at one check. `states` is the stored health per stock (updated in place in the
 * returned map). Sorted by relevance, most important first.
 */
export function personalAlerts(
  items: readonly MyStock[],
  states: ReadonlyMap<string, HealthState>,
  now: number,
): { alerts: PersonalAlert[]; states: Map<string, HealthState>; health: Map<string, Health> } {
  const out: PersonalAlert[] = [];
  const next = new Map(states);
  const health = new Map<string, Health>();
  const day = istDay(now);
  for (const s of items) {
    const r = s.b.row;
    if (!(s.b.ltp > 0) || !r.date) continue;
    const pos = s.real?.status === 'OPEN' ? s.real : s.paper?.status === 'OPEN' ? s.paper : undefined;
    const prev = states.get(r.key) ?? null;
    const short = !!pos && pos.qty < 0;
    const h = healthOf(s.b, { peak: prev?.peak, stop: pos?.stop, short });
    health.set(r.key, h);
    const { state, event } = nextHealth(prev, h, { position: !!pos });
    next.set(r.key, state);
    const push = (kind: PersonalKind, title: string, text: string) =>
      out.push({ id: `${kind}:${r.key}:${day}`, key: r.key, sym: r.sym, kind, severity: SEVERITY[kind], relevance: relevanceOf(kind, s), title, text, action: actionFor(kind, s, h) });
    const where = s.real?.status === 'OPEN' ? 'In your portfolio' : s.paper?.status === 'OPEN' ? 'Paper trade' : 'Watchlist';
    if (pos?.stop && (short ? s.b.ltp >= pos.stop : s.b.ltp <= pos.stop)) push('stop', `${r.sym} hit your stop`, `${where}: ${rs(s.b.ltp)} vs stop ${rs(pos.stop)}.`);
    else if (event === 'EXIT') push('exit', `${r.sym}: ${short ? 'cover signal' : 'exit signal'}`, `${where}: ${h.reasons.join('; ')}.${short ? '' : ` Score ${h.score} of 7.`}`);
    else if (event === 'WEAK') push('weak', `${r.sym} is weakening`, `${where}: ${h.reasons.join('; ')}.`);
    else if (event === 'STRONG') push('strong', `${r.sym} turned strong`, `${where}: ${h.reasons.join('; ')}.`);
    if (pos?.target && (short ? s.b.ltp <= pos.target : s.b.ltp >= pos.target)) push('target', `${r.sym} reached your target`, `${where}: ${rs(s.b.ltp)} vs target ${rs(pos.target)}${pos.unrealizedPct != null ? `, position ${pc(pos.unrealizedPct)}` : ''}.`);
  }
  out.sort((a, b) => b.relevance - a.relevance);
  return { alerts: out, states: next, health };
}

/** Rank of what deserves attention, for a list of alerts that may mix kinds: critical first, then relevance. */
export const SEVERITY_ORDER: Record<AlertSeverity, number> = { critical: 0, warning: 1, positive: 2, info: 3 };
export function byImportance(a: Pick<PersonalAlert, 'severity' | 'relevance'>, b: Pick<PersonalAlert, 'severity' | 'relevance'>): number {
  return SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || b.relevance - a.relevance;
}
