/**
 * Read-only tools that let an AI assistant (Claude, ChatGPT, Cursor, ...) discuss the scanner's setups with the owner.
 * Every number comes from the published daily snapshot, live quotes and daily candles, through the SAME core functions
 * the web app uses (priceView, rvolOf, toBoardRow/liveScore, displayScore, setupMetrics/stopOf, relevance, buildPlan).
 * Nothing is invented: an unavailable value is null with a reason.
 */
import {
  addSessions, analyse, assessNews, bestSetupOrder, buildPlan, closeScoreBreakdown, dailyBasics, displayScore, dropPartial, edgeOf,
  hasHalfPoint, ichimokuDetail, isoIst, istDate, levelsOf, marketStatusOf, priceView, relevance, rvolOf, scoreBreakdown, setupMetrics,
  foSetup, setupStrength, signalHistory, stockTrades, stopOf, suggestedStops, targetBeforeStop, toBoardRow,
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

/** Where the data comes from: the Worker reads D1 and its own routes, the local server fetches the public API. */
export interface DataSource {
  snapshot(): Promise<Snapshot>;
  /** Live quotes for up to ~150 keys; may throw or return [] when the provider refuses. */
  quotes(keys: string[]): Promise<Quote[] | QuoteBatch>;
  /** Daily candles (may include today's unfinished bar; callers drop it). */
  candles?(key: string, days: number): Promise<Candle[]>;
  /** Corporate actions (ex-dates). */
  events?(key: string): Promise<EventCheck>;
  /** Recent news for one stock (last 7 days). */
  news?(key: string): Promise<NewsItem[]>;
  /** Raw exchange status, e.g. NORMAL_OPEN. */
  marketStatus?(): Promise<string | null>;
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
const BULLISH = new Set(['STRONG_BULLISH', 'BULLISH_WATCHLIST', 'BUILDING_BULLISH']);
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
    keys.length ? Promise.resolve(ds.quotes(keys.slice(0, 150))).then((r) => r, (e: unknown) => ({ error: e instanceof Error ? e.message : String(e) })) : Promise.resolve([] as Quote[]),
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
    rank: r.rank,
    rank_meaning: 'relevance points 0-100 at the last close (the web app shows it as #N)',
    rank_position: rp.position,
    rank_total: rp.total,
    relevance: rel,
    trade_plan_verdict: plan?.verdict ?? null,
    _b: b,
    _m: m,
  };
}
type View = ReturnType<typeof stockView>;
const publicView = ({ _b, _m, ...v }: View) => (void _b, void _m, v);

const VIEWS = ['best', 'fresh', 'pullback', 'momentum'] as const;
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
    option_premium_reason: 'option quotes are not fetched; check the option chain',
    short_history_method: f.side === 'short' ? 'same desk rules replayed on the mirrored price series; equity-delivery charges (conservative for futures)' : null,
  };
}

export const TOOLS: ToolDef[] = [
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
  {
    name: 'find_setups',
    title: 'Find setups',
    description:
      'Ranked list of bullish Ichimoku setups, computed exactly as the web app Scanner/Desk: price, prev_close, change_abs, today_pct (signed), as_of, ichimoku_score (0-7 whole points), rvol, upside_pct + expected_by_date, risk_to_stop_pct + stop_price, reward_to_risk, win_chance_pct, rank. ' +
      'Views: "best" = score 6+, confirmed, liquid, not extended, ranked by reward:risk weighted by win chance; "fresh" = trend started in the last 5 sessions; "pullback" = within 2% above Kijun (tight stop); "momentum" = up most today on volume (needs market hours). ' + FIELDS_NOTE,
    inputSchema: {
      type: 'object',
      properties: {
        view: { type: 'string', enum: [...VIEWS], default: 'best' },
        limit: { type: 'number', minimum: 1, maximum: 40, default: 15 },
        min_score: { type: 'number', minimum: 0, maximum: 7, description: 'Minimum Ichimoku score (default 6 for best, 4 otherwise).' },
        exchange: { type: 'string', enum: ['ALL', 'NSE', 'BSE'], default: 'ALL' },
        live: { type: 'boolean', default: true, description: 'Use live prices and live (provisional) scores when the market is open.' },
      },
      additionalProperties: false,
    },
    async run(ds, a) {
      const s = await ds.snapshot();
      const view = (VIEWS as readonly string[]).includes(str(a.view)) ? (str(a.view) as ViewName) : 'best';
      const limit = Math.max(1, Math.min(40, Math.round(num(a.limit, 15))));
      const minScore = num(a.min_score, view === 'best' ? 6 : 4);
      const ex = str(a.exchange, 'ALL');
      const plans = new Map((s.plans ?? []).map((p) => [p.key, p]));
      let pool = s.rows.filter((r) => BULLISH.has(r.band) && r.liq !== 'POOR' && (ex === 'ALL' || r.ex === ex));
      if (view === 'best') pool = pool.filter((r) => r.conf === 1 && r.kijunPct >= 0 && r.kijunPct <= 6);
      if (view === 'fresh') pool = pool.filter((r) => r.age > 0 && r.age <= 5);
      if (view === 'pullback') pool = pool.filter((r) => r.kijunPct >= 0 && r.kijunPct <= 2);
      // Live quotes for the most relevant 150 (one call); the rest keep the last close.
      pool.sort((x, y) => y.score - x.score || y.rank - x.rank);
      const ctx = await context(ds, bool(a.live, true) || view === 'momentum' ? pool.slice(0, 150).map((r) => r.key) : []);
      let items = pool.map((r) => stockView(s, r, ctx, plans.get(r.key), ds)).filter((v) => v.score_points >= minScore);
      if (view === 'momentum') {
        if (!ctx.quotes.size) return { view, market_status: ctx.market, stocks: [], note: 'Momentum needs live prices; none are available now (market closed or the data provider refused). Try view "best".' };
        items = items.filter((v) => (v.today_pct ?? 0) > 0).sort((x, y) => y._b.momentum - x._b.momentum);
      } else {
        items.sort((x, y) => bestSetupOrder({ score: x.score_points, m: x._m, rank: x.rank }, { score: y.score_points, m: y._m, rank: y.rank }));
      }
      return {
        view,
        as_of: isoIst(ctx.now),
        market_status: ctx.market,
        prices: ctx.quotes.size ? (ctx.stale ? 'last good quotes (provider refused fresh ones)' : 'live quotes') : `close of ${s.rows[0]?.date ?? istDate(s.asof)}`,
        matching: items.length,
        stocks: items.slice(0, limit).map(publicView),
        how_to_read: `${FIELDS_NOTE} upside_pct and win_chance_pct come from this stock's past signals (blended with all stocks). reward_to_risk = upside / risk. setup_strength = reward_to_risk x win chance.`,
        note: DISCLAIMER,
      };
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
  {
    name: 'fno_setups',
    title: 'F&O setups',
    description:
      'Stocks with NSE futures & options, split by direction: "long" (bullish score 2+: long future or ATM call) and "short" (bearish score -2 or less: short future or ATM put). ' +
      'Each row: the stock fields of find_setups plus fno {side, expected_move_pct (negative for shorts) and expected_by_date, risk_to_stop_pct, stop_price, reward_to_risk, win_chance_pct, lot, contract_expiry, contract_value_rs, risk_per_lot_rs, reward_per_lot_rs, atm_strike, option_type}. ' +
      'Same numbers as the web F&O tab. Margin and option premiums are not available (null with reason). ' + FIELDS_NOTE,
    inputSchema: {
      type: 'object',
      properties: {
        side: { type: 'string', enum: ['long', 'short'], default: 'long' },
        limit: { type: 'number', minimum: 1, maximum: 40, default: 15 },
        confirmed_only: { type: 'boolean', default: true, description: 'Only setups whose conditions held on two closes' },
        max_risk_per_lot_rs: { type: 'number', description: 'Optional cap on the rupee loss per lot at the stop' },
      },
      additionalProperties: false,
    },
    async run(ds, a) {
      const s = await ds.snapshot();
      const side = str(a.side, 'long') === 'short' ? 'short' : 'long';
      const limit = Math.max(1, Math.min(40, Math.round(num(a.limit, 15))));
      const cap = optNum(a.max_risk_per_lot_rs);
      const plans = new Map((s.plans ?? []).map((p) => [p.key, p]));
      const all = s.rows.filter((r) => r.fo);
      if (!all.length) return { side, stocks: [], note: 'F&O contracts are added by the daily pipeline; none in this snapshot yet.' };
      let pool = all.filter((r) => (side === 'long' ? r.score >= 2 : r.score <= -2));
      if (bool(a.confirmed_only, true)) pool = pool.filter((r) => r.conf === (side === 'long' ? 1 : -1));
      pool.sort((x, y) => Math.abs(y.score) - Math.abs(x.score) || y.turnoverCr - x.turnoverCr);
      const ctx = await context(ds, pool.slice(0, 150).map((r) => r.key));
      const items = pool.map((r) => {
        const v = stockView(s, r, ctx, plans.get(r.key), ds);
        const fno = fnoView(r, v.price, side === 'long' ? plans.get(r.key)?.stopPct : undefined) as ReturnType<typeof fnoView> & { reward_to_risk?: number | null; win_chance_pct?: number | null; risk_per_lot_rs?: number | null };
        return { v, fno, strength: fno.reward_to_risk != null && fno.win_chance_pct != null ? fno.reward_to_risk * fno.win_chance_pct : -1 };
      })
        .filter((x) => cap == null || (x.fno.risk_per_lot_rs ?? Infinity) <= cap)
        .sort((x, y) => Math.floor(Math.abs(y.v.score_points_at_last_close)) - Math.floor(Math.abs(x.v.score_points_at_last_close)) || y.strength - x.strength);
      return {
        side,
        as_of: isoIst(ctx.now),
        market_status: ctx.market,
        fno_stocks: all.length,
        matching: items.length,
        stocks: items.slice(0, limit).map((x) => ({ ...publicView(x.v), fno: x.fno })),
        how_to_read: `${FIELDS_NOTE} For shorts, the top-level upside/win fields are the long-side figures; use the fno block. Futures are leveraged and gaps can jump the stop.`,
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
    description: 'Review today\'s market and the best Ichimoku setups together, then shortlist candidates with their risks.',
    arguments: [{ name: 'focus', description: 'Optional: a sector, a stock, a holding period or a risk budget to focus on', required: false }],
    text: (focus?: string) =>
      `You are my swing-trading research partner for Indian equities (NSE/BSE). Use the ichimoku tools for every number; never invent prices or statistics.\n\n` +
      `1. Call market_overview and summarise the market status, regime and what it means for new long positions.\n` +
      `2. Call find_setups (view "best", then "fresh" and "pullback" if useful) and shortlist 3-5 candidates. For each, explain score, upside vs risk (reward_to_risk), win chance, how far it has already run since the signal, and liquidity. today_pct is signed: negative means down today.\n` +
      `3. Call analyze_stock on the shortlist: walk through the Ichimoku structure, the trade plan's failing gates, the entry trigger, stop and targets, levels, events and news risk.\n` +
      `4. For a position I already hold, call check_position with my entry, target and holding period.\n` +
      `5. Be candid: the historical average result per trade across all signals is in market_overview; if it is negative, say so and treat these as watchlist ideas, not buys. Check as_of and price_is_live before quoting a price.\n` +
      `6. End with a short table (symbol, entry trigger, stop, upside, reward:risk, win chance, plan status) and the questions I should answer before buying.\n\n` +
      `This is decision support, not investment advice; I make every decision.` +
      (focus ? `\n\nFocus: ${focus}` : ''),
  },
];
