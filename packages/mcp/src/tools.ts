/**
 * Read-only tools that let an AI assistant (Claude, ChatGPT, Cursor, ...) discuss the scanner's setups with the owner.
 * Every number comes from the published daily snapshot, live quotes and daily candles, through the SAME core functions
 * the web app uses (priceView, rvolOf, toBoardRow/liveScore, displayScore, setupMetrics/stopOf, relevance, buildPlan).
 * Nothing is invented: an unavailable value is null with a reason.
 */
import {
  addSessions, analyse, assessNews, buildPlan, closeScoreBreakdown, dailyBasics, displayScore, dropPartial, edgeOf,
  hasHalfPoint, ichimokuDetail, isoIst, istDate, levelsOf, marketStatusOf, priceView, relevance, rvolOf, scoreBreakdown, setupMetrics,
  foSetup, setupStrength, signalHistory, stockTrades, stopOf, suggestedStops, targetBeforeStop, toBoardRow,
  foIdea, GLOSSARY, isFund, liveStage, momentumStart, premiumOf, scoreChange, sizeTiers, STAGE_LABEL, STAGE_ORDER,
  actionFor, bestSetupOrder, dailyRealized, EXTENDED_PCT, HEALTH_LABEL, HEALTH_RANK, healthOf, holdingsOf, relevanceOf, summarize, valueHoldings,
  type BoardRow, type Health, type MyStock, type PersonalKind, type Position, type Txn,
  type FoIdea, type FoPlay, type OptionChain,
  type Candle, type EventCheck, type Evidence, type ExpectationAccuracy, type MarketStatus, type NewsCheck, type NewsItem, type Quote,
  type RegimeResult, type SnapshotRow, type TradePlan, type Trade,
} from '@ichimoku/core';

export interface Snapshot {
  asof: number;
  rows: SnapshotRow[];
  complete: boolean;
  progress?: { done: number; total: number };
  regime?: RegimeResult | null;
  evidence?: { pooled: Evidence; accuracy?: ExpectationAccuracy | null } | null;
  plans?: TradePlan[];
  news?: (NewsItem & { key: string; sym: string })[];
}

export interface QuoteBatch {
  quotes: Quote[];
  /** True when the provider refused and these are the last good prices. */
  stale?: boolean;
}

/** The signed-in person behind a personal key: their own trades, watchlist and alert settings (read only). */
export interface Account {
  name: string | null;
  trades: { book: 'real' | 'paper'; key: string | null; symbol: string; name: string | null; side: 'buy' | 'sell'; qty: number; price: number; date: string; charges: number | null; target: number | null; stop: number | null }[];
  watchlist: { key: string; symbol: string; name: string | null; added_at: string; added_price: number | null }[];
  prefs: Record<string, unknown>;
}

/** Where the data comes from: the Worker reads D1 and its own routes, the local server fetches the public API. */
export interface DataSource {
  snapshot(): Promise<Snapshot>;
  /** Live quotes for any keys (served from the shared all-quotes feed); may throw or return [] when the provider refuses. */
  quotes(keys: string[]): Promise<Quote[] | QuoteBatch>;
  /** Daily candles (may include today's unfinished bar; callers drop it). */
  candles?(key: string, days: number): Promise<Candle[]>;
  /** Corporate actions (ex-dates). */
  events?(key: string): Promise<EventCheck>;
  /** Recent news for one stock (last 7 days). */
  news?(key: string): Promise<NewsItem[]>;
  /** Option chain near the money for one stock and expiry (YYYY-MM-DD). */
  optionChain?(key: string, expiry: string): Promise<OptionChain>;
  /** Raw exchange status, e.g. NORMAL_OPEN. */
  marketStatus?(): Promise<string | null>;
  /** The person this connection belongs to (a personal key was used), or null for the public connection. */
  account?(): Promise<Account | null>;
  /** Base URL of the web app, for links. */
  siteUrl: string;
  /** Human-readable origin of the data, returned as `data_source`. */
  sourceName?: string;
}

export const DISCLAIMER =
  'Decision support from historical Ichimoku signals, not investment advice. Upside and win chance are averages of past signals, not promises. The owner decides every trade.';

const BAND_TEXT: Record<string, string> = {
  STRONG_BULLISH: 'strong bullish', BULLISH_WATCHLIST: 'bullish watchlist', BUILDING_BULLISH: 'building bullish', NEUTRAL: 'neutral',
  BUILDING_BEARISH: 'building bearish', BEARISH_WATCHLIST: 'bearish watchlist', STRONG_BEARISH: 'strong bearish',
};
const r1 = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 10) / 10);
const r2 = (x: number | null | undefined) => (x == null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
const pct0 = (x: number | null | undefined) => (x == null ? null : Math.round(x * 100));
const HISTORY_DAYS = 1200; // same window as the daily pipeline

function findRow(s: Snapshot, symbol: string): SnapshotRow | undefined {
  const q = symbol.trim().toUpperCase().replace(/^(NSE|BSE)[:_ ]/, '');
  return s.rows.find((r) => r.sym.toUpperCase() === q && r.ex === 'NSE') ?? s.rows.find((r) => r.sym.toUpperCase() === q) ?? s.rows.find((r) => r.key.toUpperCase() === symbol.trim().toUpperCase());
}

/** Shared per-request context: market status and quotes fetched once. */
interface Ctx {
  now: number;
  market: MarketStatus;
  quotes: Map<string, Quote>;
  stale: boolean;
  quoteError: string | null;
}

async function context(ds: DataSource, keys: string[]): Promise<Ctx> {
  const now = Date.now();
  const [raw, batch] = await Promise.all([
    ds.marketStatus ? ds.marketStatus().catch(() => null) : Promise.resolve(null),
    keys.length ? Promise.resolve(ds.quotes(keys)).then((r) => r, (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) })) : Promise.resolve([] as Quote[]),
  ]);
  const err = (batch as { error?: string }).error ?? null;
  const list = err ? [] : Array.isArray(batch) ? batch : (batch as QuoteBatch).quotes;
  return { now, market: marketStatusOf(raw, now), quotes: new Map(list.map((q) => [q.key, q])), stale: !err && !Array.isArray(batch) && !!(batch as QuoteBatch).stale, quoteError: err };
}

let rankPositions: { asof: number; pos: Map<string, number>; total: number } | null = null;
function rankPosition(s: Snapshot, key: string): { position: number | null; total: number } {
  if (rankPositions?.asof !== s.asof) {
    const ranked = s.rows.filter((r) => r.rank > 0).sort((a, b) => b.rank - a.rank || b.turnoverCr - a.turnoverCr);
    rankPositions = { asof: s.asof, pos: new Map(ranked.map((r, i) => [r.key, i + 1])), total: ranked.length };
  }
  return { position: rankPositions.pos.get(key) ?? null, total: rankPositions.total };
}

/**
 * One stock as both the web app and the agent see it. Field names from v1 are kept (see README for deprecations).
 * All values derive from priceView / rvolOf / toBoardRow / setupMetrics, exactly as the Scanner and Desk compute them.
 */
function stockView(s: Snapshot, r: SnapshotRow, ctx: Ctx, plan: TradePlan | undefined, ds: DataSource) {
  const q = ctx.quotes.get(r.key);
  const pv = priceView(r, q, { now: ctx.now, market: ctx.market, stale: ctx.stale });
  const b = toBoardRow(r, q, undefined);
  const rv = rvolOf(r, q);
  const st = stopOf(r, pv.price, plan?.stopPct);
  const m = setupMetrics(r, { price: pv.price, stopPct: plan?.stopPct });
  const points = b.score;
  const kijunPct = b.now?.kijunPct ?? r.kijunPct;
  const rel = relevance({ ...r, score: points, rvol: rv.rvol ?? 0, kijunPct });
  const rp = rankPosition(s, r.key);
  const stg = liveStage(b);
  const d5 = scoreChange(r);
  return {
    symbol: r.sym,
    name: r.name,
    exchange: r.ex,
    price: pv.price,
    prev_close: pv.prevClose,
    change_abs: r2(pv.changeAbs),
    today_pct: r2(pv.todayPct),
    as_of: isoIst(pv.ts),
    price_is_live: pv.live,
    stale_reason: pv.staleReason ?? (ctx.quoteError ? `quote unavailable: ${ctx.quoteError}` : null),
    market_status: ctx.market,
    snapshot_date: r.date,
    data_source: ds.sourceName ?? 'ichimoku scanner',
    ichimoku_score: displayScore(points),
    score_points: points,
    score_has_half_point: hasHalfPoint(points),
    score_at_last_close: displayScore(r.score),
    score_points_at_last_close: r.score,
    score_is_live: !!b.now,
    trend: BAND_TEXT[b.now?.band ?? r.band] ?? r.band,
    confirmed_on_two_closes: r.conf === 1,
    stage: STAGE_LABEL[stg.stage].toLowerCase(),
    stage_direction: stg.dir === 1 ? 'bullish' : stg.dir === -1 ? 'bearish' : null,
    stage_is_live: stg.live,
    stage_why: stg.why,
    momentum_starting_now: stg.start ? { direction: stg.start.dir === 1 ? 'bullish' : 'bearish', strength: stg.start.strength, reasons: stg.start.reasons } : null,
    score_change_5d: d5 == null ? null : b.now && r.hist?.length ? Math.round((points - r.hist[0]!) * 2) / 2 : d5,
    size: (sizeTiers(s.rows).get(r.key) ?? 'SMALL').toLowerCase(),
    is_fund: isFund(r),
    has_fno: !!r.fo,
    upside_pct: m.upside,
    expected_by_date: m.days != null && r.date ? addSessions(r.date, m.days) : null,
    upside_typically_within_sessions: m.days,
    risk_to_stop_pct: m.risk,
    stop_price: st?.stop ?? null,
    stop_method: st?.method ?? null,
    reward_to_risk: m.rr,
    win_chance_pct: pct0(m.win),
    win_chance_sample: m.n,
    setup_strength: setupStrength(m),
    past_signals_on_this_stock: m.n,
    signal_age_sessions: r.age || null,
    gain_since_signal_pct: r1(b.sinceSignal),
    pct_above_kijun: r2(kijunPct),
    rvol: r2(rv.rvol),
    rvol_basis: rv.basis,
    /** @deprecated same value as rvol */
    volume_vs_normal: r2(rv.rvol),
    liquidity: r.liq.toLowerCase(),
    avg_traded_value_cr: r.turnoverCr,
    position_in_52w_range_pct: r.pos52,
    rank: rel.total,
    rank_meaning: 'relevance 0-100 (live during the session), the Scanner default order; rank_at_last_close is the pipeline value',
    rank_at_last_close: r.rank,
    rank_position: rp.position,
    rank_total: rp.total,
    relevance: rel,
    trade_plan_verdict: plan?.verdict ?? null,
    _b: b,
    _m: m,
    _stage: stg.stage,
  };
}
type View = ReturnType<typeof stockView>;
const publicView = ({ _b, _m, _stage, ...v }: View) => (void _b, void _m, void _stage, v);

const VIEWS = ['all', 'starting', 'best', 'fresh', 'pullback', 'large', 'momentum'] as const;
const SORTS = ['rank', 'score', 'stage', 'score_change_5d', 'rvol', 'today_pct', 'upside_pct', 'risk_to_stop_pct', 'reward_to_risk', 'win_chance_pct', 'traded_value'] as const;
type SortName = (typeof SORTS)[number];
const sortVal = (v: View, k: SortName): number | null =>
  k === 'rank' ? v.rank : k === 'score' ? v.score_points : k === 'stage' ? -STAGE_ORDER[v._stage] * 100 + (v.stage_is_live ? 50 : 0) + (v.momentum_starting_now?.strength ?? 0) : k === 'score_change_5d' ? v.score_change_5d : k === 'rvol' ? v.rvol : k === 'today_pct' ? v.today_pct : k === 'upside_pct' ? v.upside_pct : k === 'risk_to_stop_pct' ? v.risk_to_stop_pct : k === 'reward_to_risk' ? v.reward_to_risk : k === 'win_chance_pct' ? v.win_chance_pct : v.avg_traded_value_cr;
/** Nulls last in either direction; ties by rank then traded value. */
function sortViews(items: View[], k: SortName, order: 'desc' | 'asc'): View[] {
  const m = order === 'asc' ? 1 : -1;
  return [...items].sort((a, b) => {
    const x = sortVal(a, k);
    const y = sortVal(b, k);
    if (x == null || y == null) return x == null && y == null ? b.rank - a.rank : x == null ? 1 : -1;
    return m * (x - y) || b.rank - a.rank || b.avg_traded_value_cr - a.avg_traded_value_cr;
  });
}
type ViewName = (typeof VIEWS)[number];

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ds: DataSource, args: Record<string, unknown>) => Promise<unknown>;
}

const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : d);
const optNum = (v: unknown) => (v == null || v === '' ? null : num(v, NaN));
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : d);

const FIELDS_NOTE =
  'today_pct is signed; negative means down from previous close (prev_close). ichimoku_score is whole points 0-7 (score_points keeps a half point from moderate volume). rvol is the one relative-volume figure (today projected to a full day during the session).';

/** Candles, analysis and history for one stock; null with a reason when candles are unavailable. */
async function deepData(ds: DataSource, r: SnapshotRow, now: number) {
  if (!ds.candles) return { error: 'candles not available from this data source' } as const;
  try {
    const c = dropPartial(await ds.candles(r.key, HISTORY_DAYS), now);
    if (c.length < 120) return { error: `only ${c.length} daily candles available` } as const;
    const a = analyse(c);
    return { c, a, trades: stockTrades(c) };
  } catch (e) {
    return { error: `candles unavailable: ${e instanceof Error ? e.message : String(e)}` } as const;
  }
}

const GATE_VALUE: Record<string, (p: TradePlan, r: SnapshotRow) => string | number | null> = {
  signal: (_p, r) => `score ${displayScore(r.score)} at close, ${r.conf === 1 ? 'confirmed' : 'not confirmed'}`,
  liquidity: (_p, r) => `Rs ${r.turnoverCr} Cr/day`,
  extension: (_p, r) => `${r.kijunPct}% above Kijun`,
  stopcap: (p) => `${p.stopPct}%`,
  rr: (p) => p.rrNet,
};

function planView(plan: TradePlan, r: SnapshotRow, source: string, pooled: Evidence | null | undefined) {
  const edge = edgeOf(plan, pooled);
  const failing = plan.gates.filter((g) => g.id !== 'adv' && g.status !== 'PASS');
  return {
    source,
    verdict: plan.verdict,
    status: plan.verdict === 'BUY_SETUP' ? 'buy_setup' : 'blocked',
    failing_gates: failing.map((g) => g.label),
    as_of: plan.asOf,
    entry: plan.entry.text,
    entry_trigger: plan.entry.trigger,
    entry_zone: [plan.entry.zoneLow, plan.entry.zoneHigh],
    do_not_buy_above: plan.entry.ceiling,
    stop: plan.stop,
    stop_pct: plan.stopPct,
    t1: plan.targets.t1,
    t2: plan.targets.t2,
    t3_resistance: plan.targets.t3,
    targets: plan.targets,
    net_reward_to_risk_at_t1: plan.rrNet,
    holding_window_sessions: plan.holdSessions,
    gates: plan.gates.map((g) => ({ gate: g.label, id: g.id, passed: g.status === 'PASS', status: g.status, value: GATE_VALUE[g.id]?.(plan, r) ?? null, why: g.reason, blocks_trade: g.hard ? 'yes (hard)' : 'watch only (soft)' })),
    historical_odds: { reach_plus5_before_stop_pct: pct0(edge.pT1), avg_net_result_per_trade_pct: r2(edge.evPct), own_trades: edge.nStock, pooled_trades: edge.nPooled, confidence: edge.confidence.toLowerCase() },
  };
}

function eventsView(e: EventCheck | null, asOf: string, holdDays = 14, reason?: string) {
  if (!e || !e.ok) return { available: false, reason: reason ?? 'corporate-action source could not be read', next_results_date: null, next_ex_date: null, next_board_meeting: null, in_holding_window: null, in_holding_window_reason: reason ?? 'corporate-action source could not be read' };
  const end = new Date(Date.parse(asOf) + holdDays * 86_400_000).toISOString().slice(0, 10);
  const upcoming = e.events.filter((x) => x.date > asOf).sort((a, b) => (a.date < b.date ? -1 : 1));
  const next = (k: string) => upcoming.find((x) => x.kind === k) ?? null;
  const ex = upcoming.find((x) => x.kind !== 'OTHER' && x.kind !== 'RESULTS' && x.kind !== 'BOARD_MEETING') ?? null;
  return {
    available: true,
    next_results_date: next('RESULTS')?.date ?? null,
    next_results_date_reason: next('RESULTS') ? null : 'no free source lists results dates: check the company calendar',
    next_ex_date: ex ? { date: ex.date, what: ex.text } : null,
    next_ex_date_reason: ex ? null : 'none announced in the corporate-action feed',
    next_board_meeting: next('BOARD_MEETING')?.date ?? null,
    next_board_meeting_reason: next('BOARD_MEETING') ? null : 'none announced in the corporate-action feed',
    upcoming: upcoming.slice(0, 5),
    in_holding_window: upcoming.some((x) => x.kind !== 'OTHER' && x.date <= end),
    holding_window_end: end,
  };
}

async function newsCheckFor(ds: DataSource, s: Snapshot, r: SnapshotRow, now: number): Promise<{ check: NewsCheck | null; items: NewsItem[]; source: string }> {
  const fromSnap = (s.news ?? []).filter((n) => n.key === r.key);
  if (fromSnap.length) return { check: { ok: true, checkedAt: s.asof, items: fromSnap }, items: fromSnap, source: 'daily snapshot' };
  if (ds.news) {
    try {
      const items = await ds.news(r.key);
      return { check: { ok: true, checkedAt: now, items }, items, source: 'live (Upstox news, last 7 days)' };
    } catch {
      /* fall through */
    }
  }
  return { check: null, items: [], source: 'unavailable' };
}

function stockEvidenceOf(trades: readonly Trade[]): TradePlan['stockEvidence'] {
  if (!trades.length) return null;
  const up = trades.filter((x) => x.mfeDay > 0);
  return {
    n: trades.length, hit5: trades.filter((x) => x.reached[5] != null).length / trades.length, expectancyPct: trades.reduce((a, x) => a + x.netPct, 0) / trades.length,
    mfePct: trades.reduce((a, x) => a + x.mfePct, 0) / trades.length, mfeDays: up.length ? up.reduce((a, x) => a + x.mfeDay, 0) / up.length : undefined,
  };
}

/** F&O block for one stock at `price` (null fields with reasons; the same foSetup the web F&O tab uses). */
function fnoView(r: SnapshotRow, price: number, planStopPct?: number) {
  if (!r.fo) return { has_fno: false, reason: 'not in the NSE F&O list (or contracts not loaded yet by the daily run)' };
  const f = foSetup(r, { price, planStopPct });
  const base = { has_fno: true, near_expiry: r.fo.exp, near_lot: r.fo.lot, next_expiry: r.fo.nexp ?? null, next_lot: r.fo.nlot ?? null, strike_step: r.fo.step ?? null };
  if (!f) return { ...base, side: null, reason: 'score between -2 and 2: no directional setup' };
  return {
    ...base,
    side: f.side,
    idea: f.side === 'long' ? 'long future, or buy an at-the-money call' : 'short future, or buy an at-the-money put',
    expected_move_pct: f.upside == null ? null : f.side === 'short' ? -f.upside : f.upside,
    expected_move_reason: f.upside == null ? 'no history for this direction yet (added by the daily run)' : null,
    expected_by_date: f.expectedBy,
    risk_to_stop_pct: f.risk,
    stop_price: f.stop,
    reward_to_risk: f.rr,
    win_chance_pct: pct0(f.win),
    win_chance_sample: f.n,
    contract_expiry: f.expiry,
    contract_note: f.expiryNote,
    sessions_to_expiry: f.sessionsToExpiry,
    lot: f.lot,
    contract_value_rs: f.contractValue,
    risk_per_lot_rs: f.riskPerLot,
    reward_per_lot_rs: f.rewardPerLot,
    atm_strike: f.atmStrike,
    option_type: f.optionType,
    margin_rs: null,
    margin_reason: 'set by the exchange (SPAN + exposure) and the broker; not available from a read-only source',
    option_premium: null,
    option_premium_reason: 'call fno_setups with with_premium=true for live premiums',
    ideas: Object.fromEntries((['buy', 'sell', 'futures'] as const).map((p) => {
      const i = foIdea(r, p, { price });
      return [p === 'buy' ? 'buy_options' : p === 'sell' ? 'sell_options' : 'futures', i ? { label: i.label, expiry: i.expiry, stop_price: i.stop, target_price: i.target, cushion_pct: i.cushionPct, fit: i.fit } : null];
    })),
    short_history_method: f.side === 'short' ? 'same desk rules replayed on the mirrored price series; equity-delivery charges (conservative for futures)' : null,
  };
}

// ---- decision tools: top_buys, portfolio_review, trend_health -------------------------------------------------------

const SIZE_ARG = { type: 'string', enum: ['any', 'large', 'mid', 'small'], default: 'any' } as const;
const rs = (x: number | null | undefined) => (x == null ? 'n/a' : `Rs ${x.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`);

/** Health block shared by trend_health and portfolio_review. */
function healthView(h: Health, price: number) {
  return {
    level: h.level,
    label: HEALTH_LABEL[h.level],
    reasons: h.reasons,
    kijun: r2(h.kijun),
    pct_above_kijun: h.kijun ? r2((price / h.kijun - 1) * 100) : null,
    score_now: h.score,
    score_at_last_close: h.closeScore,
  };
}

/** One-line reason for a top_buys row, every number from the row itself. */
function buyReason(v: View): string {
  const parts = [
    `score ${v.ichimoku_score}/7${v.confirmed_on_two_closes ? ' confirmed' : ''}`,
    `${v.stage} stage`,
    v.pct_above_kijun != null ? `${v.pct_above_kijun}% above Kijun` : null,
    v.win_chance_pct != null ? `${v.win_chance_pct}% of ${v.win_chance_sample} past signals reached +5% before the stop` : null,
    v.upside_pct != null ? `typical best gain +${v.upside_pct}%${v.upside_typically_within_sessions != null ? ` within ${v.upside_typically_within_sessions} sessions` : ''}` : null,
    v.risk_to_stop_pct != null ? `${v.risk_to_stop_pct}% risk (reward:risk ${v.reward_to_risk ?? 'n/a'})` : null,
    v.momentum_starting_now ? 'momentum starting today' : null,
  ];
  return `${v.symbol}: ${parts.filter(Boolean).join(', ')}.`;
}

const topBuys: ToolDef = {
  name: 'top_buys',
  title: 'Top buys now',
  description:
    'The clean "what to buy now" list, ranked by highest probability. Only stocks that are confirmed bullish on two closes, liquid (not poor liquidity, not an ETF/fund), score >= min_score (default 6, live during the session), not extended (0-6% above Kijun), trend health STRONG or OK, and reward:risk >= min_reward_to_risk (default 1). ' +
    'Ranked by setup strength = win chance x reward:risk, then whole score, then relevance (core setupMetrics / bestSetupOrder / relevance, live prices from the shared quote feed). ' +
    'Each row: price, entry zone (trade plan zone when the stock has one, else Kijun to the not-extended limit Kijun + 6%), do_not_buy_above, stop (core stopOf; trade-plan stop when a plan exists), target from the typical upside, risk %, reward:risk, win %, typical sessions + expected-by date, stage, size tier, trend health, plan verdict and a one-line reason. ' +
    'Pair it with market_overview (regime) before buying. ' + FIELDS_NOTE,
  inputSchema: {
    type: 'object',
    properties: {
      limit: { type: 'number', minimum: 1, maximum: 30, default: 10 },
      size: SIZE_ARG,
      min_score: { type: 'number', minimum: 0, maximum: 7, default: 6, description: 'Minimum Ichimoku score (whole points)' },
      max_risk_pct: { type: 'number', exclusiveMinimum: 0, description: 'Only setups whose stop is at most this % below the price' },
      min_reward_to_risk: { type: 'number', minimum: 0, default: 1, description: 'Typical upside / risk; 0 to turn off' },
      fno_only: { type: 'boolean', default: false },
    },
    additionalProperties: false,
  },
  async run(ds, a) {
    const s = await ds.snapshot();
    const limit = Math.max(1, Math.min(30, Math.round(num(a.limit, 10))));
    const sizeF = ['large', 'mid', 'small'].includes(str(a.size)) ? str(a.size).toUpperCase() : null;
    const minScore = num(a.min_score, 6);
    const maxRisk = optNum(a.max_risk_pct);
    const minRr = num(a.min_reward_to_risk, 1);
    const sizes = sizeTiers(s.rows);
    const plans = new Map((s.plans ?? []).map((p) => [p.key, p]));
    const pool = s.rows.filter((r) => r.conf === 1 && r.liq !== 'POOR' && !isFund(r) && (!bool(a.fno_only, false) || !!r.fo) && (!sizeF || sizes.get(r.key) === sizeF));
    const ctx = await context(ds, pool.map((r) => r.key));
    const excluded = { below_min_score: 0, extended_or_below_kijun: 0, weak_or_exit_health: 0, no_history: 0, reward_to_risk_too_low: 0, risk_too_high: 0 };
    const picks: { v: View; h: Health; plan: TradePlan | undefined }[] = [];
    for (const r of pool) {
      const plan = plans.get(r.key);
      const v = stockView(s, r, ctx, plan, ds);
      if (v.ichimoku_score < minScore) { excluded.below_min_score++; continue; }
      const k = v.pct_above_kijun;
      if (k == null || k < 0 || k > EXTENDED_PCT) { excluded.extended_or_below_kijun++; continue; }
      const h = healthOf(v._b);
      if (h.level === 'WEAK' || h.level === 'EXIT') { excluded.weak_or_exit_health++; continue; }
      if (v.reward_to_risk == null || v.win_chance_pct == null) { excluded.no_history++; continue; }
      if (v.reward_to_risk < minRr) { excluded.reward_to_risk_too_low++; continue; }
      if (maxRisk != null && (v.risk_to_stop_pct == null || v.risk_to_stop_pct > maxRisk)) { excluded.risk_too_high++; continue; }
      picks.push({ v, h, plan });
    }
    const key = (x: { v: View }) => ({ score: x.v.score_points, m: x.v._m, rank: x.v.rank });
    picks.sort((x, y) => (setupStrength(y.v._m) ?? -1) - (setupStrength(x.v._m) ?? -1) || bestSetupOrder(key(x), key(y)));
    const regime = s.regime?.regime ?? null;
    return {
      as_of: isoIst(ctx.now),
      market_status: ctx.market,
      prices: ctx.quotes.size ? (ctx.stale ? 'last good quotes (provider refused fresh ones)' : 'live quotes') : `close of ${s.rows[0]?.date ?? istDate(s.asof)}`,
      regime: s.regime ? { state: regime, score: `${s.regime.score}/${s.regime.maxScore}` } : null,
      regime_warning: regime === 'RISK_OFF' ? 'Market regime is risk-off: historically a poor time for new longs. Treat this list as a watchlist or size down.' : null,
      rule: `confirmed bullish, liquid, score >= ${minScore}, 0-${EXTENDED_PCT}% above Kijun, health STRONG/OK, reward:risk >= ${minRr}${maxRisk != null ? `, risk <= ${maxRisk}%` : ''}; ranked by win chance x reward:risk, then score, then relevance`,
      candidates_checked: pool.length,
      matching: picks.length,
      excluded,
      buys: picks.slice(0, limit).map(({ v, h, plan }, i) => {
        const kijun = h.kijun;
        const ceiling = plan ? plan.entry.ceiling : kijun != null ? r2(kijun * (1 + EXTENDED_PCT / 100)) : null;
        const target = v.upside_pct != null && v.price > 0 ? r2(v.price * (1 + v.upside_pct / 100)) : null;
        return {
          position: i + 1,
          symbol: v.symbol,
          name: v.name,
          price: v.price,
          today_pct: v.today_pct,
          price_is_live: v.price_is_live,
          entry_zone: plan ? [plan.entry.zoneLow, plan.entry.zoneHigh] : kijun != null ? [r2(kijun), ceiling] : null,
          entry_zone_source: plan ? `trade plan (${plan.entry.text})` : 'Kijun to Kijun + 6% (the scanner\'s not-extended limit); nearer Kijun = smaller risk',
          do_not_buy_above: ceiling,
          stop_price: v.stop_price,
          stop_method: v.stop_method,
          risk_to_stop_pct: v.risk_to_stop_pct,
          target_price: target,
          target_basis: 'price x (1 + typical upside): the average best gain after past signals, not a promise',
          upside_pct: v.upside_pct,
          reward_to_risk: v.reward_to_risk,
          win_chance_pct: v.win_chance_pct,
          win_chance_sample: v.win_chance_sample,
          setup_strength: v.setup_strength,
          typical_sessions: v.upside_typically_within_sessions,
          expected_by_date: v.expected_by_date,
          ichimoku_score: v.ichimoku_score,
          score_is_live: v.score_is_live,
          stage: v.stage,
          momentum_starting_now: v.momentum_starting_now,
          size: v.size,
          has_fno: v.has_fno,
          trend_health: h.level,
          avg_traded_value_cr: v.avg_traded_value_cr,
          relevance: v.rank,
          trade_plan_verdict: v.trade_plan_verdict,
          trade_plan_targets: plan ? { t1: plan.targets.t1, t2: plan.targets.t2 } : null,
          reason: buyReason(v),
          chart: `${ds.siteUrl}/stock/${encodeURIComponent(v._b.row.key)}`,
        };
      }),
      how_to_read: 'setup_strength = reward_to_risk x win chance (0-1). Size each buy so a hit stop costs a fixed share of capital (e.g. 1%): shares = capital x 1% / (price - stop). Call analyze_stock on a pick for its gates, levels, events and news before buying.',
      note: DISCLAIMER,
    };
  },
};

const trendHealth: ToolDef = {
  name: 'trend_health',
  title: 'Trend health',
  description:
    'Trend health of stocks you hold or watch, exactly as the web app\'s health column and personal alerts judge it (core healthOf): STRONG (score 6+, above cloud and Kijun), OK (holding), WEAK (score 4 or less, last close below Kijun, or price back inside the cloud today) or EXIT (last close below the cloud, bearish trend confirmed, or your stop hit), with reasons, the Kijun price (the natural trailing stop) and the score now vs at the last close. Optional stops per symbol.',
  inputSchema: {
    type: 'object',
    properties: {
      symbols: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 50 },
      stops: { type: 'object', additionalProperties: { type: 'number' }, description: 'Optional { SYMBOL: stop_price } to check stop hits' },
    },
    required: ['symbols'],
    additionalProperties: false,
  },
  async run(ds, a) {
    const s = await ds.snapshot();
    const syms = Array.isArray(a.symbols) ? a.symbols.map(String).slice(0, 50) : [];
    const stops = (a.stops && typeof a.stops === 'object' ? a.stops : {}) as Record<string, unknown>;
    const found = syms.map((x) => ({ x, r: findRow(s, x) }));
    const rows = found.filter((f) => f.r).map((f) => f.r!);
    const ctx = await context(ds, rows.map((r) => r.key));
    const stopFor = (sym: string, input: string) => optNum(stops[sym] ?? stops[input] ?? stops[input.toUpperCase()]);
    const out = found.filter((f) => f.r).map(({ x, r }) => {
      const q = ctx.quotes.get(r!.key);
      const b = toBoardRow(r!, q, undefined);
      const pv = priceView(r!, q, { now: ctx.now, market: ctx.market, stale: ctx.stale });
      const stop = stopFor(r!.sym, x);
      const h = healthOf(b, { stop });
      return {
        symbol: r!.sym,
        name: r!.name,
        price: pv.price,
        today_pct: r2(pv.todayPct),
        as_of: isoIst(pv.ts),
        price_is_live: pv.live,
        ...healthView(h, b.ltp),
        score_is_live: !!b.now,
        cloud: (b.now?.cloud ?? r!.cloud).toLowerCase(),
        your_stop: stop,
        stage: STAGE_LABEL[liveStage(b).stage].toLowerCase(),
      };
    });
    out.sort((x, y) => HEALTH_RANK[x.level] - HEALTH_RANK[y.level]);
    return {
      as_of: isoIst(ctx.now),
      market_status: ctx.market,
      stocks: out,
      not_found: found.filter((f) => !f.r).map((f) => f.x),
      levels: 'EXIT > WEAK > OK > STRONG in urgency; sorted most urgent first. The Kijun price is the natural trailing stop for a long.',
      note: DISCLAIMER,
    };
  },
};

type ActionKind = PersonalKind | 'hold';
const ACTION_ORDER: Record<ActionKind, number> = { stop: 0, exit: 1, weak: 2, target: 3, hold: 4, strong: 5, momentum: 6, day: 7 };


const NOT_LINKED = {
  error: 'not_linked',
  message: 'This connection is not signed in to a person. In the web app open Settings, AI assistants, create a personal key, and add the connector with the private URL shown there. Until then, pass holdings or transactions yourself.',
};

const txnsOf = (acct: Account, book: 'real' | 'paper'): Txn[] =>
  acct.trades.filter((t) => t.book === book).map((t) => ({ book, key: t.key, symbol: t.symbol, name: t.name, side: t.side, qty: Number(t.qty), price: Number(t.price), date: String(t.date).slice(0, 10), charges: optNum(t.charges), target: optNum(t.target), stop: optNum(t.stop) }));

interface HoldingIn { symbol: string; qty: number; avg_price: number; stop?: number | null; target?: number | null }
interface TxnIn { date: string; symbol: string; side: string; qty: number; price: number; charges?: number | null; stop?: number | null; target?: number | null; key?: string | null }

const portfolioReview: ToolDef = {
  name: 'portfolio_review',
  title: 'Portfolio review',
  description:
    'Review the owner\'s portfolio with the same functions the web app\'s Portfolio and alerts use. Give holdings [{symbol, qty, avg_price, stop?, target?}] and/or raw transactions [{date YYYY-MM-DD, symbol, side buy|sell, qty, price, charges?, stop?, target?}] (average-cost rules, core holdingsOf). ' +
    'For each open position: live price, P&L (Rs and %), today\'s P&L, weight in the portfolio, trend health (STRONG / OK / WEAK / EXIT with reasons), the ideal next step (core actionFor: stop hit, exit, weakening, target reached, strong, or hold), the Kijun trailing stop, the scanner\'s stop rule (core stopOf), a suggested stop (the highest of these below the price; never lower an existing stop), and the typical upside left. ' +
    'Sorted with what needs action first. A portfolio summary (capital invested, value, unrealized and realized P&L, absolute return, XIRR when transactions span 30+ days; core summarize). Read-only: nothing is stored.',
  inputSchema: {
    type: 'object',
    properties: {
      book: { type: 'string', enum: ['real', 'paper'], default: 'real', description: 'When this connection is signed in to a person and no holdings or transactions are given: their real portfolio or their paper trades' },
      holdings: {
        type: 'array',
        maxItems: 200,
        items: { type: 'object', properties: { symbol: { type: 'string' }, qty: { type: 'number', exclusiveMinimum: 0 }, avg_price: { type: 'number', exclusiveMinimum: 0 }, stop: { type: 'number' }, target: { type: 'number' } }, required: ['symbol', 'qty', 'avg_price'] },
      },
      transactions: {
        type: 'array',
        maxItems: 2000,
        items: {
          type: 'object',
          properties: { date: { type: 'string', description: 'YYYY-MM-DD' }, symbol: { type: 'string' }, side: { type: 'string', enum: ['buy', 'sell'] }, qty: { type: 'number', exclusiveMinimum: 0 }, price: { type: 'number', exclusiveMinimum: 0 }, charges: { type: 'number' }, stop: { type: 'number' }, target: { type: 'number' } },
          required: ['date', 'symbol', 'side', 'qty', 'price'],
        },
      },
    },
    additionalProperties: false,
  },
  async run(ds, a) {
    const hin = (Array.isArray(a.holdings) ? a.holdings : []) as HoldingIn[];
    let tin = (Array.isArray(a.transactions) ? a.transactions : []) as TxnIn[];
    let owner: string | null = null;
    if (!hin.length && !tin.length) {
      const acct = await ds.account?.();
      if (!acct) return { ...NOT_LINKED, error: 'Give holdings [{symbol, qty, avg_price}] or transactions [{date, symbol, side, qty, price}], or sign this connection in to an account (Settings, AI assistants, personal key) so it reads the saved portfolio.' };
      const book = str(a.book, 'real') === 'paper' ? 'paper' : 'real';
      tin = txnsOf(acct, book).map((t) => ({ date: t.date, symbol: t.symbol, side: t.side, qty: t.qty, price: t.price, charges: t.charges, stop: t.stop, target: t.target, key: t.key }));
      owner = `${acct.name ?? 'your account'} (${book === 'real' ? 'portfolio' : 'paper trades'})`;
      if (!tin.length) return { account: owner, error: 'No trades recorded in this book yet.' };
    }
    const s = await ds.snapshot();
    const invalid: string[] = [];
    const rowOf = new Map<string, SnapshotRow | undefined>();
    const lookup = (sym: string) => {
      const k = sym.trim().toUpperCase();
      if (!rowOf.has(k)) rowOf.set(k, findRow(s, k));
      return rowOf.get(k);
    };
    const now = Date.now();
    const today = istDate(now);
    // Transactions: the user's own, then one synthetic buy per direct holding (dated today: cost basis only, no XIRR).
    const txns: Txn[] = [];
    for (const t of tin) {
      const side = str(t.side).toLowerCase().startsWith('s') ? 'sell' : str(t.side).toLowerCase().startsWith('b') ? 'buy' : null;
      const qty = num(t.qty, NaN);
      const price = num(t.price, NaN);
      const date = str(t.date).slice(0, 10);
      if (!side || !(qty > 0) || !(price > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !str(t.symbol).trim()) { invalid.push(`transaction ${JSON.stringify(t)}`); continue; }
      const r = (t.key ? s.rows.find((x) => x.key === t.key) : undefined) ?? lookup(str(t.symbol));
      txns.push({ book: 'real', key: r?.key ?? null, symbol: r?.sym ?? str(t.symbol).trim().toUpperCase(), name: r?.name ?? null, side, qty, price, date, charges: optNum(t.charges), stop: optNum(t.stop), target: optNum(t.target) });
    }
    const fromTxns = holdingsOf(txns, today);
    const direct: Position[] = [];
    for (const h of hin) {
      const qty = num(h.qty, NaN);
      const avg = num(h.avg_price, NaN);
      if (!(qty > 0) || !(avg > 0) || !str(h.symbol).trim()) { invalid.push(`holding ${JSON.stringify(h)}`); continue; }
      const r = lookup(str(h.symbol));
      const sym = r?.sym ?? str(h.symbol).trim().toUpperCase();
      direct.push({ book: 'real', key: r?.key ?? null, symbol: sym, name: r?.name ?? sym, qty, avg, invested: Math.round(qty * avg * 100) / 100, realized: 0, soldCost: 0, status: 'OPEN', openedOn: null, lastDate: today, target: optNum(h.target), stop: optNum(h.stop), boughtToday: { qty: 0, cost: 0 }, oversold: false, trades: 1 });
      txns.push({ book: 'real', key: r?.key ?? null, symbol: sym, side: 'buy', qty, price: avg, date: today });
    }
    const positions = [...fromTxns, ...direct];
    const rowFor = (p: Position) => (p.key ? s.rows.find((r) => r.key === p.key) : lookup(p.symbol));
    const open = positions.filter((p) => p.status === 'OPEN');
    const keys = [...new Set(open.map(rowFor).filter((r): r is SnapshotRow => !!r).map((r) => r.key))];
    const ctx = await context(ds, keys);
    const plans = new Map((s.plans ?? []).map((p) => [p.key, p]));
    const boards = new Map<string, BoardRow>();
    const pvs = new Map<string, ReturnType<typeof priceView>>();
    for (const k of keys) {
      const r = s.rows.find((x) => x.key === k)!;
      boards.set(k, toBoardRow(r, ctx.quotes.get(k), undefined));
      pvs.set(k, priceView(r, ctx.quotes.get(k), { now: ctx.now, market: ctx.market, stale: ctx.stale }));
    }
    const valued = valueHoldings(positions, (p) => {
      const r = rowFor(p);
      const pv = r ? pvs.get(r.key) : undefined;
      return pv && pv.price > 0 ? { ltp: pv.price, prevClose: pv.prevClose } : null;
    });
    const summary = summarize(txns, valued, today);

    const reviewed = valued.filter((p) => p.status === 'OPEN').map((p) => {
      const r = rowFor(p);
      const b = r ? boards.get(r.key) : undefined;
      const base = {
        symbol: p.symbol,
        name: p.name,
        qty: p.qty,
        avg_price: r2(p.avg),
        invested: p.invested,
        price: p.ltp,
        value: p.value,
        pnl: p.unrealized,
        pnl_pct: r2(p.unrealizedPct),
        today_pnl: p.dayPnl,
        today_pct: r2(p.dayPct),
        weight_pct: r1(p.weight),
        your_stop: p.stop,
        your_target: p.target,
      };
      if (!r || !b) {
        return { ...base, action_kind: 'unknown' as const, next_step: 'Not in today\'s scan (illiquid, renamed or a typo): check the symbol with search_stocks.', health: null, attention: 0, _order: 8, _w: p.weight ?? 0 };
      }
      const short = p.qty < 0;
      const h = healthOf(b, { stop: p.stop, short });
      const my: MyStock = { b, real: p, watched: true };
      const stopHit = !!p.stop && b.ltp > 0 && (short ? b.ltp >= p.stop : b.ltp <= p.stop);
      const targetHit = !!p.target && (short ? b.ltp <= p.target : b.ltp >= p.target);
      const kind: ActionKind = stopHit ? 'stop' : h.level === 'EXIT' ? 'exit' : h.level === 'WEAK' ? 'weak' : targetHit ? 'target' : h.level === 'STRONG' ? 'strong' : 'hold';
      const trail = h.kijun != null && (short ? h.kijun > b.ltp : h.kijun < b.ltp) ? r2(h.kijun) : null;
      const rule = stopOf(r, b.ltp, plans.get(r.key)?.stopPct);
      // A long's stop sits below the price (raise it); a short's sits above (lower it).
      const below = short ? [p.stop, trail].filter((x): x is number => x != null && x > b.ltp) : [p.stop, trail, rule?.stop].filter((x): x is number => x != null && x > 0 && x < b.ltp);
      const suggested = below.length ? (short ? Math.min(...below) : Math.max(...below)) : null;
      const m = setupMetrics(r, { price: b.ltp });
      const next = kind === 'hold'
        ? `Hold: the trend is intact but not strong (${h.reasons.join('; ')}). Keep the stop at ${rs(suggested)}; do not add until the score is 6+ on a close.`
        : actionFor(kind, my, h);
      return {
        ...base,
        action_kind: kind,
        next_step: next,
        health: healthView(h, b.ltp),
        score_is_live: !!b.now,
        stage: STAGE_LABEL[liveStage(b).stage].toLowerCase(),
        stop_kijun_trail: trail,
        stop_kijun_trail_rule: 'Kijun now (live when available): the natural trailing stop; sell on a close below it',
        stop_scanner_rule: rule?.stop ?? null,
        stop_scanner_rule_method: rule?.method ?? null,
        suggested_stop: suggested,
        suggested_stop_pct_below_price: suggested != null ? r2(((b.ltp - suggested) / b.ltp) * 100) : null,
        suggested_stop_rule: 'highest of your stop, the Kijun trail and the scanner stop that is still below the price (never lower an existing stop)',
        typical_upside_pct: m.upside,
        distance_to_your_target_pct: p.target ? r2((p.target / b.ltp - 1) * 100) : null,
        attention: kind === 'hold' ? relevanceOf('day', my) : relevanceOf(kind, my),
        chart: `${ds.siteUrl}/stock/${encodeURIComponent(r.key)}`,
        _order: ACTION_ORDER[kind],
        _w: p.weight ?? 0,
      };
    });
    reviewed.sort((x, y) => x._order - y._order || y.attention - x.attention || y._w - x._w);
    const byKind: Record<string, number> = {};
    for (const x of reviewed) byKind[x.action_kind] = (byKind[x.action_kind] ?? 0) + 1;
    const needs = reviewed.filter((x) => x._order <= ACTION_ORDER.target);
    return {
      ...(owner ? { account: owner } : {}),
      as_of: isoIst(ctx.now),
      market_status: ctx.market,
      prices: ctx.quotes.size ? (ctx.stale ? 'last good quotes (provider refused fresh ones)' : 'live quotes') : `close of ${s.rows[0]?.date ?? istDate(s.asof)}`,
      summary: {
        capital_invested: summary.capitalInvested,
        current_value: summary.currentValue,
        open_cost: summary.openCost,
        unrealized_pnl: summary.unrealized,
        unrealized_pct: r2(summary.unrealizedPct),
        realized_pnl: summary.realized,
        absolute_return: summary.absoluteReturn,
        absolute_return_pct: r2(summary.absoluteReturnPct),
        today_pnl: summary.dayPnl,
        today_pct: r2(summary.dayPct),
        xirr_pct: r2(summary.xirr),
        xirr_reason: summary.xirr != null ? null : tin.length ? 'could not be solved from these transactions' : 'holdings without dates: give transactions for XIRR',
        since: tin.length ? summary.since : null,
        open_positions: summary.openCount,
        exited_positions: summary.exitedCount,
        unpriced_positions: summary.unpriced,
        actions: byKind,
        needs_action: needs.map((x) => `${x.symbol}: ${x.action_kind}`),
      },
      positions: reviewed.map(({ _order, _w, ...x }) => (void _order, void _w, x)),
      exited: valued.filter((p) => p.status === 'EXITED').map((p) => ({ symbol: p.symbol, realized_pnl: p.realized, trades: p.trades, last_date: p.lastDate })),
      invalid_rows: invalid,
      oversold: valued.filter((p) => p.oversold).map((p) => `${p.symbol}: a sell was larger than the shares held; the extra was ignored`),
      how_to_read: 'action_kind order: stop (your stop hit) > exit (trend broken) > weak > target (your target reached) > hold > strong. weight_pct is the share of current value. Health and next steps are the same text the web app alerts use.',
      note: DISCLAIMER,
    };
  },
};

export const TOOLS: ToolDef[] = [
  {
    name: 'my_watchlist',
    title: 'My watchlist',
    description:
      'The signed-in person\'s starred stocks with live price, today\'s change, trend health (STRONG / OK / WEAK / EXIT with reasons) and the move since they starred it. Only works when this connection uses a personal key (Settings, AI assistants in the web app); otherwise it says how to connect. Most urgent first.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(ds) {
      const acct = await ds.account?.();
      if (!acct) return NOT_LINKED;
      if (!acct.watchlist.length) return { account: acct.name, watchlist: [], note: 'The watchlist is empty.' };
      const s = await ds.snapshot();
      const keys = acct.watchlist.map((w) => w.key).filter((k) => s.rows.some((r) => r.key === k));
      const ctx = await context(ds, keys);
      const items = acct.watchlist.map((w) => {
        const r = s.rows.find((x) => x.key === w.key);
        if (!r) return { symbol: w.symbol, name: w.name, note: 'Not in today\'s scan (illiquid or renamed).', _o: 9 };
        const q = ctx.quotes.get(r.key);
        const b = toBoardRow(r, q, undefined);
        const pv = priceView(r, q, { now: ctx.now, market: ctx.market, stale: ctx.stale });
        const h = healthOf(b, {});
        return {
          symbol: r.sym, name: r.name, price: pv.price, today_pct: r2(pv.todayPct), price_is_live: pv.live,
          starred_at: w.added_at.slice(0, 10), price_when_starred: w.added_price, since_starred_pct: w.added_price ? r2((pv.price / w.added_price - 1) * 100) : null,
          ...healthView(h, b.ltp), stage: STAGE_LABEL[liveStage(b).stage].toLowerCase(), chart: `${ds.siteUrl}/stock/${encodeURIComponent(r.key)}`, _o: HEALTH_RANK[h.level],
        };
      });
      items.sort((x, y) => x._o - y._o);
      return { account: acct.name, as_of: isoIst(ctx.now), market_status: ctx.market, watchlist: items.map(({ _o, ...x }) => x), note: DISCLAIMER };
    },
  },
  {
    name: 'my_daily_pnl',
    title: 'My daily P&L',
    description:
      'The signed-in person\'s booked profit or loss per trade date (the Daily P&L tab of the web app): for each date the total in rupees and %, and every trade of that day with its own P&L. Same rules as the portfolio (average cost, intraday pairs, shorts). Needs a personal key.',
    inputSchema: { type: 'object', properties: { book: { type: 'string', enum: ['real', 'paper'], default: 'real' }, days: { type: 'number', minimum: 1, maximum: 120, default: 20, description: 'How many most recent trade dates' } }, additionalProperties: false },
    async run(ds, a) {
      const acct = await ds.account?.();
      if (!acct) return NOT_LINKED;
      const book = str(a.book, 'real') === 'paper' ? 'paper' : 'real';
      const days = dailyRealized(txnsOf(acct, book)).slice(0, Math.min(120, Math.max(1, Math.round(num(a.days, 20)))));
      return {
        account: acct.name, book,
        days: days.map((d) => ({ date: d.date, pnl: d.pnl, pnl_pct: r2(d.pct), trades: d.trades.map((t) => ({ symbol: t.txn.symbol, side: t.txn.side, qty: t.txn.qty, price: t.txn.price, value: t.value, pnl: t.pnl, return_pct: r2(t.pct) })) })),
        note: 'pnl is booked profit or loss (sells and buy-backs); null means nothing was closed that day. Intraday pairs count as profit or loss only.',
      };
    },
  },
  {
    name: 'market_overview',
    title: 'Market overview',
    description:
      'Start here. Market status (pre_open/open/closed/holiday), Indian market regime (risk-on / neutral / risk-off with reasons), breadth of Ichimoku trends across ~1,500 NSE/BSE stocks, how many trade plans pass every gate today and what blocks the rest, the historical record of all signals, and how reliable the expected-gain numbers have been out of sample.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(ds) {
      const [s, ctx] = await Promise.all([ds.snapshot(), context(ds, [])]);
      const bands: Record<string, number> = {};
      for (const r of s.rows) bands[BAND_TEXT[r.band] ?? r.band] = (bands[BAND_TEXT[r.band] ?? r.band] ?? 0) + 1;
      const plans = s.plans ?? [];
      const blockers = new Map<string, number>();
      for (const p of plans) if (p.verdict === 'WATCH') for (const g of p.gates) if (g.status !== 'PASS' && g.id !== 'adv') blockers.set(g.label, (blockers.get(g.label) ?? 0) + 1);
      const pooled = s.evidence?.pooled?.all;
      const acc = s.evidence?.accuracy;
      return {
        as_of: isoIst(ctx.now),
        market_status: ctx.market,
        data_source: ds.sourceName ?? 'ichimoku scanner',
        snapshot_date: s.rows[0]?.date ?? istDate(s.asof),
        snapshot_published: isoIst(s.asof),
        snapshot_complete: s.complete,
        stocks_scanned: s.rows.length,
        regime: s.regime ? { state: s.regime.regime, score: `${s.regime.score}/${s.regime.maxScore}`, reasons: s.regime.reasons.map((x) => `${x.points > 0 ? '+' : ''}${x.points} ${x.label}: ${x.detail}`) } : null,
        trend_breadth: bands,
        pct_above_cloud: Math.round((100 * s.rows.filter((r) => r.cloud === 'ABOVE').length) / Math.max(1, s.rows.length)),
        score_7_count: s.rows.filter((r) => displayScore(r.score) >= 7).length,
        trade_plans: {
          buy_setups: plans.filter((p) => p.verdict === 'BUY_SETUP').map((p) => p.sym),
          on_watch: plans.filter((p) => p.verdict === 'WATCH').length,
          most_common_blockers: [...blockers.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([label, n]) => ({ gate: label, stocks: n })),
        },
        historical_record_all_signals: pooled
          ? { trades: pooled.n, reached_plus5_before_stop_pct: pct0(pooled.hit[5]), avg_net_result_per_trade_pct: r2(pooled.expectancyPct), avg_best_gain_pct: r2(pooled.avgMfePct) }
          : null,
        expected_gain_accuracy_out_of_sample: acc
          ? { signals_tested: acc.n, reached_expected_gain_pct: pct0(acc.reachedGain), reached_by_expected_date_pct: pct0(acc.reachedByDate), median_miss_pts: acc.medianErrorPts, top_third_avg_best_gain_pct: acc.topThirdGain, bottom_third_avg_best_gain_pct: acc.bottomThirdGain }
          : null,
        note: DISCLAIMER,
      };
    },
  },
  topBuys,
  {
    name: 'find_setups',
    title: 'Find setups',
    description:
      'Scan every stock (about 1,300 NSE names) exactly as the web Scanner does, with live prices for all of them during market hours: price, prev_close, today_pct (signed), ichimoku_score (whole points, live), stage (starting/fresh/pullback/trending/building/extended, early first), momentum_starting_now (live early signal with reasons), score_change_5d, size (large = Nifty 100, mid = Nifty Midcap 150, small = the rest), rvol, upside_pct + expected_by_date, risk_to_stop_pct + stop_price, reward_to_risk, win_chance_pct, rank (0-100, the default order). ' +
      'Views: "all" = every bullish stock; "starting" = trends forming now (earliest entries; live during market hours); "best" = score 6+, confirmed, not extended; "fresh" = confirmed in the last 5 sessions; "pullback" = older trend back within 2% of Kijun; "large" = the 100 most traded stocks; "momentum" = up most today on volume. ' +
      'Filter by size and direction, sort by any column (sort_by + order). Call explain_metrics for how each number is computed. ' + FIELDS_NOTE,
    inputSchema: {
      type: 'object',
      properties: {
        view: { type: 'string', enum: [...VIEWS], default: 'all' },
        direction: { type: 'string', enum: ['bullish', 'bearish'], default: 'bullish', description: 'bearish lists downtrends (for shorts / puts)' },
        size: { type: 'string', enum: ['any', 'large', 'mid', 'small'], default: 'any' },
        sort_by: { type: 'string', enum: [...SORTS], default: 'rank' },
        order: { type: 'string', enum: ['desc', 'asc'], default: 'desc', description: 'desc = high to low' },
        limit: { type: 'number', minimum: 1, maximum: 50, default: 15 },
        min_score: { type: 'number', minimum: 0, maximum: 7, description: 'Minimum score strength (default 2; 6 for view "best")' },
        fno_only: { type: 'boolean', default: false },
        include_illiquid: { type: 'boolean', default: false, description: 'Include poor liquidity (< Rs 5 crore a day) and ETFs/funds' },
      },
      additionalProperties: false,
    },
    async run(ds, a) {
      const s = await ds.snapshot();
      const view = (VIEWS as readonly string[]).includes(str(a.view)) ? (str(a.view) as ViewName) : 'all';
      const bear = str(a.direction) === 'bearish';
      const sizeF = ['large', 'mid', 'small'].includes(str(a.size)) ? str(a.size) : view === 'large' ? 'large' : 'any';
      const sortBy: SortName = (SORTS as readonly string[]).includes(str(a.sort_by)) ? (str(a.sort_by) as SortName) : view === 'starting' ? 'stage' : view === 'momentum' ? 'today_pct' : 'rank';
      const order = str(a.order) === 'asc' ? 'asc' : 'desc';
      const limit = Math.max(1, Math.min(50, Math.round(num(a.limit, 15))));
      const minScore = num(a.min_score, view === 'best' ? 6 : 2);
      const plans = new Map((s.plans ?? []).map((p) => [p.key, p]));
      const sizes = sizeTiers(s.rows);
      const pool = s.rows.filter((r) => (bool(a.include_illiquid, false) || (r.liq !== 'POOR' && !isFund(r))) && (!bool(a.fno_only, false) || !!r.fo) && (sizeF === 'any' || sizes.get(r.key) === sizeF.toUpperCase()));
      const ctx = await context(ds, pool.map((r) => r.key));
      const dirOk = (v: View) => (bear ? v.score_points <= -minScore : v.score_points >= minScore);
      let items = pool.map((r) => stockView(s, r, ctx, plans.get(r.key), ds)).filter(dirOk);
      if (view === 'starting') items = items.filter((v) => v._stage === 'STARTING' && v.stage_direction === (bear ? 'bearish' : 'bullish'));
      if (view === 'best') items = items.filter((v) => v.confirmed_on_two_closes === !bear && (bear ? true : (v.pct_above_kijun ?? 99) >= 0 && (v.pct_above_kijun ?? 99) <= 6));
      if (view === 'fresh') items = items.filter((v) => v._stage === 'FRESH');
      if (view === 'pullback') items = items.filter((v) => v._stage === 'PULLBACK');
      if (view === 'momentum') {
        if (!ctx.quotes.size) return { view, market_status: ctx.market, stocks: [], note: 'Momentum needs live prices; none are available now (market closed or the data provider refused). Try view "starting" or "best".' };
        items = items.filter((v) => (bear ? (v.today_pct ?? 0) < 0 : (v.today_pct ?? 0) > 0));
      }
      const sorted = sortViews(items, sortBy, bear && sortBy === 'score' ? (order === 'desc' ? 'asc' : 'desc') : order);
      return {
        view,
        direction: bear ? 'bearish' : 'bullish',
        sort_by: sortBy,
        order,
        as_of: isoIst(ctx.now),
        market_status: ctx.market,
        prices: ctx.quotes.size ? (ctx.stale ? 'last good quotes (provider refused fresh ones)' : 'live quotes for every stock') : `close of ${s.rows[0]?.date ?? istDate(s.asof)}`,
        matching: sorted.length,
        stocks: sorted.slice(0, limit).map(publicView),
        how_to_read: `${FIELDS_NOTE} stage orders the move: starting (earliest) > fresh > pullback > trending > building > extended (late). momentum_starting_now is a live, provisional signal. upside_pct and win_chance_pct come from this stock's past signals (blended with all stocks). For bearish rows those long-side fields do not apply: use fno_setups.`,
        note: DISCLAIMER,
      };
    },
  },
  {
    name: 'momentum_scan',
    title: 'Momentum starting now',
    description:
      'The earliest signals: stocks whose Ichimoku trend is turning RIGHT NOW (live), before the move has run. A stock qualifies when, on volume at least 1.3x normal and with a day move of 0.5-6% (not already spent), price broke through the cloud today or the live score is 4+ and 2+ points above the last close (or a setup that started forming at the last close extends today), and price is within 6% of Kijun. ' +
      'Outside market hours it returns the daily "starting" stage instead (first close with every condition, or score up 3+ in 5 sessions). Each row has reasons and a strength used for ordering. Provisional until the 15:30 close.',
    inputSchema: {
      type: 'object',
      properties: { direction: { type: 'string', enum: ['bullish', 'bearish', 'both'], default: 'bullish' }, size: { type: 'string', enum: ['any', 'large', 'mid', 'small'], default: 'any' }, fno_only: { type: 'boolean', default: false }, limit: { type: 'number', minimum: 1, maximum: 50, default: 20 } },
      additionalProperties: false,
    },
    async run(ds, a) {
      const s = await ds.snapshot();
      const want = str(a.direction, 'bullish');
      const sizeF = str(a.size, 'any');
      const sizes = sizeTiers(s.rows);
      const pool = s.rows.filter((r) => r.liq !== 'POOR' && !isFund(r) && (!bool(a.fno_only, false) || !!r.fo) && (sizeF === 'any' || sizes.get(r.key) === sizeF.toUpperCase()));
      const ctx = await context(ds, pool.map((r) => r.key));
      const plans = new Map((s.plans ?? []).map((p) => [p.key, p]));
      const okDir = (d: 1 | -1 | 0) => (want === 'both' ? d !== 0 : want === 'bearish' ? d === -1 : d === 1);
      const live = pool.map((r) => ({ r, st: momentumStart(toBoardRow(r, ctx.quotes.get(r.key), undefined)) })).filter((x) => x.st && okDir(x.st.dir)).sort((x, y) => y.st!.strength - x.st!.strength);
      const lim = Math.max(1, Math.min(50, Math.round(num(a.limit, 20))));
      if (live.length || ctx.market === 'open') {
        return {
          basis: 'live',
          as_of: isoIst(ctx.now),
          market_status: ctx.market,
          matching: live.length,
          stocks: live.slice(0, lim).map(({ r }) => publicView(stockView(s, r, ctx, plans.get(r.key), ds))),
          note: `Live and provisional: a start can fail by the close. ${DISCLAIMER}`,
        };
      }
      const daily = pool.map((r) => stockView(s, r, ctx, plans.get(r.key), ds)).filter((v) => v._stage === 'STARTING' && okDir(v.stage_direction === 'bullish' ? 1 : v.stage_direction === 'bearish' ? -1 : 0));
      return {
        basis: 'last close (market not open)',
        as_of: isoIst(ctx.now),
        market_status: ctx.market,
        matching: daily.length,
        stocks: sortViews(daily, 'rank', 'desc').slice(0, lim).map(publicView),
        note: DISCLAIMER,
      };
    },
  },
  {
    name: 'explain_metrics',
    title: 'Explain metrics',
    description: 'How every number in this scanner is calculated and how to use it (score, stage, momentum, volume, upside, risk, reward:risk, win chance, rank, F&O fit, strike, cushion, premium ...). The same text the web app shows behind its info buttons.',
    inputSchema: { type: 'object', properties: { metric: { type: 'string', enum: Object.keys(GLOSSARY), description: 'Omit for all' } }, additionalProperties: false },
    async run(_ds, a) {
      const id = str(a.metric);
      const g = GLOSSARY as Record<string, unknown>;
      return id && g[id] ? { [id]: g[id] } : GLOSSARY;
    },
  },
  {
    name: 'analyze_stock',
    title: 'Analyze a stock',
    description:
      'Everything about one stock (any symbol in the scan, not only top candidates). Quote: price, prev_close, change_abs, today_pct (signed), open/high/low, volume, avg_volume_20d, rvol, atr_14 and atr_pct, 52-week high/low/position, as_of, market_status, price_is_live/stale_reason. ' +
      'Ichimoku (9/26/52): tenkan, kijun, senkou_a/b (current cloud) and future_senkou_a/b, cloud colour now/ahead, cloud top/bottom/thickness, price vs cloud and distance, % above Tenkan/Kijun, Kijun slope, chikou vs price 26 sessions ago, last TK cross, last kumo twist, upcoming twist, last cloud breakout. ' +
      'Score breakdown (live and last close) of the 5 weighted conditions that add up to 7 points, confirmation and trend start date. The six setup metrics with their inputs. A trade plan for every symbol (status "blocked" with failing gates when it does not pass), every gate with value and why. Support/resistance levels, corporate events, this stock\'s signal history (hit rates for +3/+5/+7% within 5 and 10 sessions, median best gain and drawdown, average net result), news. ' +
      'Optional include_candles (0-60) returns recent daily OHLCV. ' + FIELDS_NOTE,
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string', description: 'NSE/BSE trading symbol, e.g. INFY' },
        include_candles: { type: 'number', minimum: 0, maximum: 60, default: 0 },
      },
      required: ['symbol'],
      additionalProperties: false,
    },
    async run(ds, a) {
      const s = await ds.snapshot();
      const r = findRow(s, str(a.symbol));
      if (!r) return { error: `No stock "${str(a.symbol)}" in today's scan. It may be illiquid (under Rs 1 crore/day traded) or the symbol is different: try search_stocks.` };
      const [ctx, deep, ev, nw] = await Promise.all([
        context(ds, [r.key]),
        deepData(ds, r, Date.now()),
        ds.events ? ds.events(r.key).catch(() => null) : Promise.resolve(null),
        newsCheckFor(ds, s, r, Date.now()),
      ]);
      const snapPlan = (s.plans ?? []).find((p) => p.key === r.key);
      const base = stockView(s, r, ctx, snapPlan, ds);
      const { _b: b, _m: _unused, ...view } = base;
      void _unused;
      const q = ctx.quotes.get(r.key);
      const pv = priceView(r, q, { now: ctx.now, market: ctx.market, stale: ctx.stale });
      const rv = rvolOf(r, q);
      const now = Date.now();

      const liveBreakdown = b.now ? { score: displayScore(b.now.score), score_points: b.now.score, conditions: scoreBreakdown(b.now.parts, b.now.values) } : null;
      let ichimokuBlock: unknown = { error: 'error' in deep ? deep.error : null };
      let closeBreakdown: unknown = null;
      let levels: unknown = null;
      let history: unknown = null;
      let basics: ReturnType<typeof dailyBasics> | null = null;
      let plan: TradePlan | null | undefined = snapPlan;
      let planSource = snapPlan ? 'daily snapshot (same plan the web app shows)' : 'computed now from daily candles';
      if (!('error' in deep)) {
        const det = ichimokuDetail(deep.c, pv.price, deep.a);
        basics = dailyBasics(deep.c, pv.price);
        ichimokuBlock = {
          lines_as_of: det.linesAsOf,
          tenkan: det.tenkan, kijun: det.kijun, senkou_a: det.senkouA, senkou_b: det.senkouB, future_senkou_a: det.futureSenkouA, future_senkou_b: det.futureSenkouB,
          cloud_top: det.cloudTop, cloud_bottom: det.cloudBottom, cloud_colour_now: det.cloudColourNow, cloud_colour_ahead: det.cloudColourAhead, cloud_thickness_pct: det.cloudThicknessPct,
          price_vs_cloud: det.priceVsCloud, distance_from_cloud_pct: det.distanceFromCloudPct, pct_above_tenkan: det.pctAboveTenkan, pct_above_kijun: det.pctAboveKijun, kijun_slope: det.kijunSlope,
          chikou: { close: det.chikou.close, price_26_sessions_ago: det.chikou.price26Ago, date_26_sessions_ago: det.chikou.date26Ago, chikou_vs_price: det.chikou.vsPrice },
          last_tk_cross: det.lastTkCross ? { type: det.lastTkCross.type, date: det.lastTkCross.date, vs_cloud: det.lastTkCross.vsCloud, sessions_ago: det.lastTkCross.sessionsAgo } : null,
          last_kumo_twist: det.lastKumoTwist ? { type: det.lastKumoTwist.type, computed_on: det.lastKumoTwist.computedOn, sessions_ago: det.lastKumoTwist.sessionsAgo, note: 'span A crossed span B on this date; on the chart it is plotted 26 sessions later' } : null,
          upcoming_twist: det.upcomingTwist ? { type: det.upcomingTwist.type, in_sessions: det.upcomingTwist.inSessions } : null,
          upcoming_twist_reason: det.upcomingTwist ? null : 'cloud keeps its colour for the next 26 sessions (from spans already known)',
          last_cloud_breakout: det.lastCloudBreakout ? { type: det.lastCloudBreakout.type, date: det.lastCloudBreakout.date, sessions_ago: det.lastCloudBreakout.sessionsAgo } : null,
          note: 'Lines are from the last completed session; price comparisons use the current price.',
        };
        const cb = closeScoreBreakdown(deep.c, deep.a);
        closeBreakdown = cb ? { score: displayScore(cb.score), score_points: cb.score, conditions: cb.conditions } : null;
        const lv = levelsOf(deep.c, pv.price, det);
        levels = { supports: lv.supports.map((x) => ({ source: x.source, price: x.price, distance_pct: x.distancePct })), resistances: lv.resistances.map((x) => ({ source: x.source, price: x.price, distance_pct: x.distancePct })) };
        const h = signalHistory(deep.c, deep.trades);
        history = {
          past_signals: h.pastSignals, first_signal: h.firstSignal, last_signal: h.lastSignal,
          hit_rates: h.hitRates.map((x) => ({ target_pct: x.targetPct, within_5_sessions_pct: pct0(x.within5), within_10_sessions_pct: pct0(x.within10) })),
          median_best_gain_pct: h.medianBestGainPct, p25_best_gain_pct: h.p25BestGainPct, p75_best_gain_pct: h.p75BestGainPct, median_max_drawdown_pct: h.medianMaxDrawdownPct, avg_net_result_after_costs_pct: h.avgNetResultPct,
          rule: h.rule,
          note: 'Raw history of this stock only. upside_pct / win_chance_pct above are the same history blended with all stocks (so they differ slightly).',
        };
        if (!plan) plan = buildPlan({ row: r, candles: deep.c, regime: s.regime?.regime ?? null, evidence: s.evidence?.pooled ?? null, stockEvidence: stockEvidenceOf(deep.trades), news: nw.check, events: ev });
      } else {
        planSource = 'unavailable';
      }
      const asOfDate = r.date || istDate(now);
      const candlesOut = !('error' in deep) && num(a.include_candles, 0) > 0
        ? deep.c.slice(-Math.min(60, Math.round(num(a.include_candles, 0)))).map((c) => ({ date: c.date, open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume }))
        : undefined;
      return {
        ...view,
        quote: {
          price: pv.price, prev_close: pv.prevClose, change_abs: r2(pv.changeAbs), today_pct: r2(pv.todayPct), open: pv.open, high: pv.high, low: pv.low, volume: pv.volume,
          avg_volume_20d: basics?.avgVolume20d ?? r.lv?.v20 ?? null, rvol: r2(rv.rvol), rvol_basis: rv.basis,
          atr_14: basics?.atr14 ?? r2((r.atrPct / 100) * r.close), atr_pct: basics?.atrPct ?? r.atrPct,
          high_52w: basics?.high52w ?? null, low_52w: basics?.low52w ?? null, position_in_52w_pct: basics?.pos52wPct ?? r.pos52,
          as_of: isoIst(pv.ts), price_is_live: pv.live, stale_reason: pv.staleReason, basis: pv.basis,
        },
        cloud: r.cloud.toLowerCase(),
        atr_pct: r.atrPct,
        ichimoku: ichimokuBlock,
        score_breakdown: {
          how: 'Five weighted conditions add up to at most 7 points: price vs cloud 2, Tenkan vs Kijun 2, cloud colour ahead 1, volume 1 (half point for moderate volume), distance to Kijun 1. Bearish conditions subtract. ichimoku_score = score_points without the half point.',
          live: liveBreakdown ?? { reason: b.now ? null : 'no live session after the snapshot (market not open yet today, or no quote)' },
          last_close: closeBreakdown ?? { reason: 'error' in deep ? deep.error : 'not enough history' },
        },
        confirmed_on_two_closes: r.conf === 1,
        trend_started: !('error' in deep) && deep.a.journey ? { date: deep.a.journey.startDate, direction: deep.a.journey.direction.toLowerCase(), sessions: deep.a.journey.tenure, close_then: deep.a.journey.startClose } : null,
        setup_inputs: {
          upside: `average best gain after ${view.past_signals_on_this_stock} past signals on this stock, blended with all stocks (shrinkage 20 signals); typically by session ${view.upside_typically_within_sessions}`,
          risk: `${view.risk_to_stop_pct}% from ${view.price} to stop ${view.stop_price} (method: ${view.stop_method}; never less than one ATR / 1%)`,
          reward_to_risk: 'upside_pct / risk_to_stop_pct',
          win_chance: `share of past signals (n=${view.win_chance_sample}, blended) that reached +5% before the stop`,
        },
        levels: levels ?? { reason: 'error' in deep ? deep.error : null },
        trade_plan: plan ? planView(plan, r, planSource, s.evidence?.pooled) : { status: 'unavailable', reason: 'error' in deep ? deep.error : 'not enough history to build a plan' },
        events: eventsView(ev, asOfDate, 14, ds.events ? undefined : 'events not available from this data source'),
        signal_history: history ?? { reason: 'error' in deep ? deep.error : null },
        news_source: nw.source,
        news: nw.items.length
          ? nw.items.slice(0, 8).map((n) => {
              const x = assessNews(n, { sym: r.sym, name: r.name }, now);
              return { title: n.title, source: n.source, date: new Date(n.ts).toISOString().slice(0, 10), url: n.url, risk_flag: n.severity, expected_impact: `${x.impact.toLowerCase()}${x.impact !== 'NEUTRAL' ? ` (${['', 'mild', 'moderate', 'strong'][x.strength]})` : ''}`, cues: x.reasons };
            })
          : nw.source === 'unavailable' ? 'News could not be read.' : 'No news in the last 7 days.',
        fno: fnoView(r, pv.price, snapPlan?.stopPct),
        candles: candlesOut,
        chart: `${ds.siteUrl}/stock/${encodeURIComponent(r.key)}`,
        note: DISCLAIMER,
      };
    },
  },
  {
    name: 'check_position',
    title: 'Check a position',
    description:
      'Facts about a position you hold or plan: current P&L, distance to your target and stop, the historical probability (this stock\'s past signals, and the pooled set where comparable) of reaching the target before the stop within the holding period, suggested stop levels (Kijun, swing low, 1 / 1.5 ATR, trade-plan rule) with % from entry, the scanner\'s realistic upside vs your target, and Ichimoku exit conditions to watch. ' +
      'Facts only, no buy/sell instruction. Inputs: symbol, entry_price, optional entry_date (YYYY-MM-DD), target_pct or target_price, optional stop_price, holding_days (default 10). ' + FIELDS_NOTE,
    inputSchema: {
      type: 'object',
      properties: {
        symbol: { type: 'string' },
        entry_price: { type: 'number', exclusiveMinimum: 0 },
        entry_date: { type: 'string', description: 'YYYY-MM-DD' },
        target_pct: { type: 'number', description: 'Target gain from entry, %' },
        target_price: { type: 'number' },
        stop_price: { type: 'number' },
        holding_days: { type: 'number', minimum: 1, maximum: 60, default: 10, description: 'Sessions you intend to hold from entry' },
      },
      required: ['symbol', 'entry_price'],
      additionalProperties: false,
    },
    async run(ds, a) {
      const s = await ds.snapshot();
      const r = findRow(s, str(a.symbol));
      if (!r) return { error: `No stock "${str(a.symbol)}" in today's scan: try search_stocks.` };
      const entry = num(a.entry_price, NaN);
      if (!(entry > 0)) return { error: 'entry_price must be a positive number.' };
      const tp = optNum(a.target_price);
      const tpct = optNum(a.target_pct);
      const targetPrice = tp != null && tp > 0 ? tp : tpct != null ? entry * (1 + tpct / 100) : null;
      if (targetPrice == null || !(targetPrice > entry)) return { error: 'Give target_pct (> 0) or target_price above entry_price.' };
      const targetPct = (targetPrice / entry - 1) * 100;
      const hold = Math.max(1, Math.min(60, Math.round(num(a.holding_days, 10))));
      const entryDate = str(a.entry_date) || null;

      const [ctx, deep, ev] = await Promise.all([context(ds, [r.key]), deepData(ds, r, Date.now()), ds.events ? ds.events(r.key).catch(() => null) : Promise.resolve(null)]);
      if ('error' in deep) return { error: `Cannot check the position: ${deep.error}` };
      const pv = priceView(r, ctx.quotes.get(r.key), { now: ctx.now, market: ctx.market, stale: ctx.stale });
      const price = pv.price;
      const det = ichimokuDetail(deep.c, price, deep.a);
      const basics = dailyBasics(deep.c, price);
      const stops = suggestedStops(deep.c, price, entry, det, basics);
      const planRule = stops.find((x) => x.method.startsWith('Trade-plan'));
      const stopPrice = optNum(a.stop_price) ?? planRule?.price ?? null;
      const stopSource = optNum(a.stop_price) != null ? 'yours' : 'trade-plan rule (no stop_price given)';
      const stopPctFromEntry = stopPrice != null ? ((entry - stopPrice) / entry) * 100 : null;

      const held = entryDate ? deep.c.filter((c) => c.date >= entryDate).length + (pv.basis === 'live_quote' && entryDate <= istDate(ctx.now) && istDate(ctx.now) > deep.c.at(-1)!.date ? 1 : 0) : null;
      const remaining = held != null ? Math.max(0, hold - held) : hold;
      const fromEntry = stopPctFromEntry != null && stopPctFromEntry > 0 ? targetBeforeStop(deep.c, deep.trades, targetPct, stopPctFromEntry, hold) : null;
      const needFromNow = (targetPrice / price - 1) * 100;
      const stopFromNow = stopPrice != null ? ((price - stopPrice) / price) * 100 : null;
      const fromNow = needFromNow > 0 && stopFromNow != null && stopFromNow > 0 && remaining > 0 ? targetBeforeStop(deep.c, deep.trades, needFromNow, stopFromNow, remaining) : null;
      const pooled = s.evidence?.pooled?.all;
      const probe = [5, 6, 7].find((x) => Math.abs(x - targetPct) <= 0.5);
      const h = signalHistory(deep.c, deep.trades);
      const m = setupMetrics(r, { price, stopPct: (s.plans ?? []).find((p) => p.key === r.key)?.stopPct });
      const evv = eventsView(ev, istDate(ctx.now), Math.ceil(remaining * 1.45) || 1, ds.events ? undefined : 'events not available from this data source');
      const tkBear = det.tenkan < det.kijun;
      const exits = [
        { condition: 'Close below Kijun', price_level: det.kijun, triggered_now: price < det.kijun, detail: `price ${price} vs Kijun ${det.kijun} (${det.pctAboveKijun}% above)` },
        { condition: 'Close inside / below the cloud', price_level: det.cloudTop, triggered_now: det.priceVsCloud !== 'above', detail: `price is ${det.priceVsCloud} the cloud (${det.cloudBottom}-${det.cloudTop})` },
        { condition: 'Tenkan crosses below Kijun', price_level: null, triggered_now: tkBear, detail: `Tenkan ${det.tenkan} vs Kijun ${det.kijun}${det.lastTkCross ? `; last cross ${det.lastTkCross.type} on ${det.lastTkCross.date}` : ''}` },
        { condition: 'Chikou falls below price 26 sessions ago', price_level: det.chikou.price26Ago, triggered_now: det.chikou.vsPrice === 'below', detail: `last close ${det.chikou.close} vs ${det.chikou.price26Ago} on ${det.chikou.date26Ago}` },
        { condition: 'Results / ex-date inside the holding period', price_level: null, triggered_now: evv.in_holding_window === true, detail: evv.available ? (evv.next_ex_date ? `next ex-date ${evv.next_ex_date.date}` : 'no ex-date listed') + '; results dates are not in any free source' : (evv as { reason: string }).reason },
      ];
      const pnl = price - entry;
      const summary = [
        `${r.sym} at ${price} (${pv.live ? 'live' : pv.staleReason}), ${pnl >= 0 ? 'up' : 'down'} ${Math.abs(r2((pnl / entry) * 100)!)}% from your entry ${entry}.`,
        `Target ${r2(targetPrice)} (+${r2(targetPct)}% from entry) is ${r2(needFromNow)}% away; stop ${stopPrice != null ? `${r2(stopPrice)} (${stopSource}) is ${r2(stopFromNow)}% below the price` : 'not set'}.`,
        fromEntry ? `On this stock's ${fromEntry.n} past signals, +${r2(targetPct)}% came before a ${r2(stopPctFromEntry)}% stop within ${hold} sessions ${Math.round((fromEntry.probability ?? 0) * 100)}% of the time.` : '',
        m.upside != null ? `The scanner's typical best gain for this stock is ${m.upside}% (raw history median ${h.medianBestGainPct}%); your target is ${targetPct > (m.upside ?? 0) ? 'above' : 'within'} that.` : '',
        `Ichimoku now: price ${det.priceVsCloud} the cloud, ${det.pctAboveKijun}% above Kijun, Tenkan ${tkBear ? 'below' : 'above'} Kijun, score ${displayScore(toBoardRow(r, ctx.quotes.get(r.key), undefined).score)}/7.`,
        exits.filter((x) => x.triggered_now).length ? `Exit conditions already true: ${exits.filter((x) => x.triggered_now).map((x) => x.condition).join(', ')}.` : 'None of the listed exit conditions is true right now.',
      ].filter(Boolean).join(' ');
      return {
        symbol: r.sym,
        as_of: isoIst(pv.ts),
        market_status: ctx.market,
        price_is_live: pv.live,
        stale_reason: pv.staleReason,
        price,
        prev_close: pv.prevClose,
        today_pct: r2(pv.todayPct),
        entry_price: entry,
        entry_date: entryDate,
        entry_date_reason: entryDate ? null : 'not given',
        sessions_held: held,
        sessions_held_reason: held == null ? 'no entry_date given' : null,
        sessions_remaining: remaining,
        pnl_pct: r2((pnl / entry) * 100),
        pnl_per_share: r2(pnl),
        target_price: r2(targetPrice),
        target_pct_from_entry: r2(targetPct),
        distance_to_target_pct: r2(needFromNow),
        stop_price: r2(stopPrice),
        stop_source: stopSource,
        stop_pct_from_entry: r2(stopPctFromEntry),
        distance_to_stop_pct: r2(stopFromNow),
        probability: {
          this_stock_from_entry: fromEntry ? { target_before_stop_pct: pct0(fromEntry.probability), hits: fromEntry.hit, stopped: fromEntry.stopped, sample: fromEntry.n, window_sessions: hold } : null,
          this_stock_from_entry_reason: fromEntry ? null : 'stop is not below the entry price',
          this_stock_from_now: fromNow ? { target_before_stop_pct: pct0(fromNow.probability), sample: fromNow.n, window_sessions: remaining, needs_gain_pct: r2(needFromNow), stop_pct: r2(stopFromNow) } : null,
          this_stock_from_now_reason: fromNow ? null : needFromNow <= 0 ? 'target already reached' : remaining <= 0 ? 'holding period is over' : 'stop is not below the current price',
          pooled_all_stocks: probe != null && pooled ? { target_pct: probe, reached_before_stop_pct: pct0(pooled.hit[probe]), sample: pooled.n, window_sessions: 10, stop: 'trade-plan stop rule' } : null,
          pooled_all_stocks_reason: probe != null && pooled ? null : 'the pooled record only stores +5/+6/+7% within 10 sessions with the plan stop; not comparable to this target',
          method: 'Past signals of the desk rule on this stock; each one is re-run with your target and stop (% from its entry) for the given sessions; stop counts first when both fall on one bar.',
        },
        suggested_stops: stops.map((x) => ({ method: x.method, price: x.price, pct_from_entry: x.pctFromEntry, pct_from_price: x.pctFromPrice, below_current_price: x.alreadyBelowPrice })),
        realistic_target: {
          scanner_upside_pct: m.upside,
          scanner_upside_price: m.upside != null ? r2(entry * (1 + m.upside / 100)) : null,
          history_best_gain_pct: { p25: h.p25BestGainPct, median: h.medianBestGainPct, p75: h.p75BestGainPct, sample: h.pastSignals },
          your_target_pct: r2(targetPct),
          your_target_vs_typical: m.upside == null ? null : targetPct > (h.p75BestGainPct ?? Infinity) ? 'above the 75th percentile of past best gains' : targetPct > (m.upside ?? 0) ? 'above the typical best gain' : 'within the typical best gain',
        },
        exit_conditions: exits,
        events: evv,
        atr_14: basics.atr14,
        ichimoku: { tenkan: det.tenkan, kijun: det.kijun, cloud_top: det.cloudTop, cloud_bottom: det.cloudBottom, price_vs_cloud: det.priceVsCloud, kijun_slope: det.kijunSlope, lines_as_of: det.linesAsOf },
        summary,
        note: DISCLAIMER,
      };
    },
  },
  portfolioReview,
  trendHealth,
  {
    name: 'fno_setups',
    title: 'F&O setups',
    description:
      'Stocks with NSE futures & options, as concrete trade ideas for the play you choose, exactly as the web F&O page shows them. ' +
      'play "buy_options": buy a call (bullish) or put (bearish) at the money; early-stage trends rank first because the move must come before expiry. ' +
      'play "sell_options": sell a put below support (bullish) or a call above resistance (bearish), strike at or beyond the trend stop; established trends with a wide cushion rank first; needs a score of 4+. ' +
      'play "futures": long or short one lot, with rupees per lot at the stop and at the typical move. ' +
      'Each row: stock fields of find_setups plus idea {label e.g. "BUY 1500 CE", strike, option_type, expiry, sessions_to_expiry, lot, stop, target, expected move, reward_to_risk, win_chance_pct, cushion_pct / cushion_atr (sellers), time_fit (buyers), fit 0-100 with its parts}. ' +
      'with_premium adds the live option premium (ltp, bid/ask, OI, IV, delta, PoP, cost or credit per lot, breakeven) for the top rows. Margin is not available. ' + FIELDS_NOTE,
    inputSchema: {
      type: 'object',
      properties: {
        play: { type: 'string', enum: ['buy_options', 'sell_options', 'futures'], default: 'buy_options' },
        direction: { type: 'string', enum: ['bullish', 'bearish'], default: 'bullish' },
        side: { type: 'string', enum: ['long', 'short'], description: 'Deprecated: same as direction bullish/bearish' },
        stage: { type: 'string', enum: ['any', 'early', 'starting', 'fresh', 'pullback', 'trending'], default: 'any', description: 'early = starting + fresh' },
        size: { type: 'string', enum: ['any', 'large', 'mid', 'small'], default: 'any' },
        confirmed_only: { type: 'boolean', default: false, description: 'Only trends confirmed on two closes' },
        max_risk_per_lot_rs: { type: 'number', description: 'Futures: cap on the rupee loss per lot at the stop' },
        sort_by: { type: 'string', enum: ['fit', 'stage', 'score', 'reward_to_risk', 'win_chance_pct', 'expected_move_pct', 'cushion_atr', 'sessions_to_expiry', 'traded_value'], default: 'fit' },
        order: { type: 'string', enum: ['desc', 'asc'], default: 'desc' },
        limit: { type: 'number', minimum: 1, maximum: 40, default: 15 },
        with_premium: { type: 'boolean', default: false, description: 'Fetch the live option premium for the first 5 rows (options plays only)' },
      },
      additionalProperties: false,
    },
    async run(ds, a) {
      const s = await ds.snapshot();
      const play: FoPlay = str(a.play) === 'sell_options' ? 'sell' : str(a.play) === 'futures' ? 'futures' : 'buy';
      const bear = str(a.direction) === 'bearish' || str(a.side) === 'short';
      const limit = Math.max(1, Math.min(40, Math.round(num(a.limit, 15))));
      const cap = optNum(a.max_risk_per_lot_rs);
      const stageF = str(a.stage, 'any');
      const sizeF = str(a.size, 'any');
      const plans = new Map((s.plans ?? []).map((p) => [p.key, p]));
      const sizes = sizeTiers(s.rows);
      const all = s.rows.filter((r) => r.fo);
      if (!all.length) return { play, stocks: [], note: 'F&O contracts are added by the daily pipeline; none in this snapshot yet.' };
      const ctx = await context(ds, all.map((r) => r.key));
      const today = istDate(ctx.now);
      const items = all
        .filter((r) => sizeF === 'any' || sizes.get(r.key) === sizeF.toUpperCase())
        .map((r) => {
          const v = stockView(s, r, ctx, plans.get(r.key), ds);
          const idea = foIdea(r, play, { price: v.price, score: v.score_points, stage: v._stage, rvol: v.rvol, planStopPct: bear ? null : plans.get(r.key)?.stopPct, today });
          return { r, v, idea };
        })
        .filter((x): x is { r: SnapshotRow; v: View; idea: FoIdea } => !!x.idea && (x.idea.dir === -1) === bear)
        .filter(({ r, idea }) => !bool(a.confirmed_only, false) || r.conf === idea.dir)
        .filter(({ v }) => stageF === 'any' || (stageF === 'early' ? v._stage === 'STARTING' || v._stage === 'FRESH' : v._stage === stageF.toUpperCase()))
        .filter(({ idea }) => cap == null || (idea.riskPerLot ?? Infinity) <= cap);
      const key = str(a.sort_by, 'fit');
      const val = ({ v, idea }: { r: SnapshotRow; v: View; idea: FoIdea }): number | null =>
        key === 'stage' ? -STAGE_ORDER[v._stage] : key === 'score' ? Math.abs(v.score_points) : key === 'reward_to_risk' ? idea.rr : key === 'win_chance_pct' ? idea.win : key === 'expected_move_pct' ? idea.upside : key === 'cushion_atr' ? idea.cushionAtr : key === 'sessions_to_expiry' ? idea.sessionsToExpiry : key === 'traded_value' ? v.avg_traded_value_cr : idea.fit;
      const m = str(a.order) === 'asc' ? 1 : -1;
      items.sort((x, y) => {
        const [p, q] = [val(x), val(y)];
        if (p == null || q == null) return p == null && q == null ? 0 : p == null ? 1 : -1;
        return m * (p - q) || y.idea.fit - x.idea.fit;
      });
      const top = items.slice(0, limit);
      const chains = new Map<string, OptionChain | { error: string }>();
      if (bool(a.with_premium, false) && play !== 'futures' && ds.optionChain) {
        await Promise.all(top.slice(0, 5).map(async ({ r, idea }) => {
          try {
            chains.set(r.key, await ds.optionChain!(r.key, idea.expiry));
          } catch (e) {
            chains.set(r.key, { error: e instanceof Error ? e.message : String(e) });
          }
        }));
      }
      return {
        play: play === 'buy' ? 'buy_options' : play === 'sell' ? 'sell_options' : 'futures',
        direction: bear ? 'bearish' : 'bullish',
        as_of: isoIst(ctx.now),
        market_status: ctx.market,
        fno_stocks: all.length,
        matching: items.length,
        stocks: top.map(({ r, v, idea }) => {
          const ch = chains.get(r.key);
          const prem = ch && !('error' in ch) ? premiumOf(idea, ch) : null;
          return {
            ...publicView(v),
            idea: {
              label: idea.label, action: idea.action, option_type: idea.optionType, strike: idea.strike, expiry: idea.expiry, expiry_note: idea.expiryNote, sessions_to_expiry: idea.sessionsToExpiry, lot: idea.lot,
              stop_price: idea.stop, risk_to_stop_pct: idea.risk, target_price: idea.target, expected_move_pct: idea.upside == null ? null : idea.dir * idea.upside, expected_by_date: idea.expectedBy,
              reward_to_risk: idea.rr, win_chance_pct: pct0(idea.win), win_chance_sample: idea.n, cushion_pct: idea.cushionPct, cushion_atr: idea.cushionAtr, time_fit: idea.timeFit,
              contract_value_rs: idea.contractValue, risk_per_lot_rs: idea.riskPerLot, reward_per_lot_rs: idea.rewardPerLot,
              fit: idea.fit, fit_parts: idea.fitParts,
              premium: prem ? { ltp: prem.ltp, bid: prem.bid, ask: prem.ask, spread_pct: prem.spreadPct, oi: prem.oi, iv: prem.iv, delta: prem.delta, pop_pct: prem.pop, per_lot_rs: prem.perLot, breakeven: prem.breakeven, max_loss_per_lot_rs: prem.maxLossPerLot, credit_per_lot_rs: prem.creditPerLot } : null,
              premium_reason: prem ? null : play === 'futures' ? 'futures: no premium' : ch && 'error' in ch ? `option chain unavailable: ${ch.error}` : bool(a.with_premium, false) ? 'not fetched for this row (first 5 only) or strike not in the chain' : 'set with_premium=true to fetch',
              margin_rs: null,
              margin_reason: 'set by the exchange and the broker; not available from a read-only source',
            },
          };
        }),
        how_to_read: `${FIELDS_NOTE} Levels (stop, target) are on the stock. Option buyers lose at most the premium; option sellers keep the credit only if price stays beyond the strike and can lose more; futures are leveraged and gaps can jump the stop. Call explain_metrics for fit, strike, cushion and premium.`,
        note: DISCLAIMER,
      };
    },
  },
  {
    name: 'compare_stocks',
    title: 'Compare stocks',
    description: 'Side-by-side for 2-10 symbols, with the same fields and functions as find_setups (price, prev_close, today_pct, as_of, score, rvol, upside, risk, reward:risk, win chance, trend age, liquidity, plan verdict). ' + FIELDS_NOTE,
    inputSchema: { type: 'object', properties: { symbols: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 10 } }, required: ['symbols'], additionalProperties: false },
    async run(ds, a) {
      const s = await ds.snapshot();
      const syms = Array.isArray(a.symbols) ? a.symbols.map(String).slice(0, 10) : [];
      const found = syms.map((x) => ({ x, r: findRow(s, x) }));
      const rows = found.filter((f) => f.r).map((f) => f.r!);
      const ctx = await context(ds, rows.map((r) => r.key));
      const plans = new Map((s.plans ?? []).map((p) => [p.key, p]));
      return {
        as_of: isoIst(ctx.now),
        market_status: ctx.market,
        stocks: rows.map((r) => publicView(stockView(s, r, ctx, plans.get(r.key), ds))),
        not_found: found.filter((f) => !f.r).map((f) => f.x),
        note: DISCLAIMER,
      };
    },
  },
  {
    name: 'search_stocks',
    title: 'Search stocks',
    description: 'Find stocks by symbol or company name fragment. Returns symbol, name, score (last close, whole points) and trend so you can call analyze_stock.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number', default: 10, maximum: 30 } }, required: ['query'], additionalProperties: false },
    async run(ds, a) {
      const s = await ds.snapshot();
      const q = str(a.query).trim().toLowerCase();
      if (!q) return { stocks: [] };
      const hits = s.rows
        .filter((r) => r.sym.toLowerCase().includes(q) || r.name.toLowerCase().includes(q))
        .sort((x, y) => Number(y.sym.toLowerCase() === q) - Number(x.sym.toLowerCase() === q) || y.turnoverCr - x.turnoverCr)
        .slice(0, Math.min(30, num(a.limit, 10)));
      return { snapshot_date: s.rows[0]?.date ?? null, stocks: hits.map((r) => ({ symbol: r.sym, name: r.name, exchange: r.ex, score: displayScore(r.score), score_points: r.score, trend: BAND_TEXT[r.band], close: r.close, close_date: r.date })) };
    },
  },
  {
    name: 'market_news',
    title: 'Market news',
    description: 'Recent news (last 7 days) on scanner candidates and the most traded stocks, each with an expected impact (bullish/bearish/neutral) from a transparent keyword model. Optionally filter by symbol or keep only high-risk items.',
    inputSchema: {
      type: 'object',
      properties: { symbol: { type: 'string' }, high_risk_only: { type: 'boolean', default: false }, limit: { type: 'number', default: 15, maximum: 50 } },
      additionalProperties: false,
    },
    async run(ds, a) {
      const s = await ds.snapshot();
      const sym = str(a.symbol).trim().toUpperCase();
      const rows = new Map(s.rows.map((r) => [r.key, r]));
      const now = Date.now();
      const items = (s.news ?? [])
        .filter((n) => (!sym || n.sym.toUpperCase() === sym) && (!bool(a.high_risk_only, false) || n.severity === 'HIGH'))
        .sort((x, y) => y.ts - x.ts)
        .slice(0, Math.min(50, num(a.limit, 15)))
        .map((n) => {
          const x = assessNews(n, { sym: n.sym, name: rows.get(n.key)?.name ?? n.sym }, now);
          return { symbol: n.sym, title: n.title, date: new Date(n.ts).toISOString().slice(0, 16).replace('T', ' '), source: n.source, url: n.url, risk_flag: n.severity, expected_impact: x.impact.toLowerCase(), strength: ['', 'mild', 'moderate', 'strong'][x.strength], relevance: x.relevanceLabel.toLowerCase() };
        });
      return { news: items, note: 'Impact is a keyword reading guide, not a prediction: read the article.' };
    },
  },
];

export const PROMPTS = [
  {
    name: 'discuss_opportunities',
    title: 'Discuss investment opportunities',
    description: 'Review today\'s market, the top buys and (optionally) my portfolio together, then shortlist candidates with their risks.',
    arguments: [{ name: 'focus', description: 'Optional: a sector, a stock, a holding period or a risk budget to focus on', required: false }],
    text: (focus?: string) =>
      `You are my swing-trading research partner for Indian equities (NSE/BSE). Use the ichimoku tools for every number; never invent prices or statistics.\n\n` +
      `1. Call market_overview and summarise the market status, regime and what it means for new long positions.\n` +
      `2. Call top_buys for the clean "what to buy now" list (confirmed, liquid, not extended, ranked by win chance x reward:risk). If it is short or empty, say so, then look at find_setups (view "starting", "fresh" or "pullback") for watchlist ideas. Shortlist 3-5 and, for each, explain score, stage, upside vs risk (reward_to_risk), win chance, how far it has already run, liquidity and the one-line reason. today_pct is signed: negative means down today.\n` +
      `3. Call analyze_stock on the shortlist: walk through the Ichimoku structure, the trade plan's failing gates, the entry zone, stop and target, levels, events and news risk.\n` +
      `4. If this connection is signed in to my account, call portfolio_review (no arguments) and my_watchlist first; otherwise, if I share my holdings or transactions, call portfolio_review first and lead with what needs action (stop hit, exit, weakening, target reached), with the suggested trailing stop for each. For one position with an entry, target and holding period, call check_position; for a quick health read of a list, trend_health.\n` +
      `5. Be candid: the historical average result per trade across all signals is in market_overview; if it is negative or the regime is risk-off, say so and treat these as watchlist ideas, not buys. Check as_of and price_is_live before quoting a price.\n` +
      `6. End with a short table (symbol, entry zone, stop, target, risk %, reward:risk, win chance, plan status) and the questions I should answer before buying.\n\n` +
      `This is decision support, not investment advice; I make every decision.` +
      (focus ? `\n\nFocus: ${focus}` : ''),
  },
];
