/**
 * Read-only tools that let an AI assistant (Claude, ChatGPT, Cursor, ...) discuss the scanner's setups with the owner.
 * Every number comes from the published daily snapshot plus, when available, live quotes: nothing is invented here.
 * Outputs are compact JSON with plain-English field names so an agent can reason over them and quote them.
 */
import {
  assessNews, bestSetupOrder, edgeOf, istDate, relevance, setupMetrics, setupStrength, toBoardRow,
  type Evidence, type ExpectationAccuracy, type NewsItem, type Quote, type RegimeResult, type SnapshotRow, type TradePlan,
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

/** Where the data comes from: the Worker reads D1 directly, the local server fetches the public API. */
export interface DataSource {
  snapshot(): Promise<Snapshot>;
  /** Live quotes for up to ~150 keys; may throw or return [] outside market hours or when Upstox refuses. */
  quotes(keys: string[]): Promise<Quote[]>;
  /** Base URL of the web app, for links. */
  siteUrl: string;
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

function findRow(s: Snapshot, symbol: string): SnapshotRow | undefined {
  const q = symbol.trim().toUpperCase().replace(/^(NSE|BSE)[:_ ]/, '');
  return s.rows.find((r) => r.sym.toUpperCase() === q && r.ex === 'NSE') ?? s.rows.find((r) => r.sym.toUpperCase() === q) ?? s.rows.find((r) => r.key.toUpperCase() === symbol.trim().toUpperCase());
}

async function safeQuotes(ds: DataSource, keys: string[]): Promise<Map<string, Quote>> {
  if (!keys.length) return new Map();
  try {
    return new Map((await ds.quotes(keys.slice(0, 150))).map((q) => [q.key, q]));
  } catch {
    return new Map();
  }
}

/** One stock as the agent sees it: the six metrics plus enough context to explain them. */
function stockView(r: SnapshotRow, q: Quote | undefined, plan: TradePlan | undefined) {
  const b = toBoardRow(r, q, undefined);
  const m = setupMetrics(r, { price: b.ltp, stopPct: plan?.stopPct });
  return {
    symbol: r.sym,
    name: r.name,
    exchange: r.ex,
    price: b.ltp,
    price_is_live: !!q,
    today_pct: r2(b.dayPct),
    ichimoku_score: b.score,
    score_at_last_close: r.score,
    score_is_live: !!b.now,
    trend: BAND_TEXT[b.now?.band ?? r.band] ?? r.band,
    confirmed_on_two_closes: r.conf === 1,
    upside_pct: m.upside,
    upside_typically_within_sessions: m.days,
    risk_to_stop_pct: m.risk,
    reward_to_risk: m.rr,
    win_chance_pct: pct0(m.win),
    setup_strength: setupStrength(m),
    past_signals_on_this_stock: m.n,
    signal_age_sessions: r.age || null,
    gain_since_signal_pct: r1(b.sinceSignal),
    pct_above_kijun: r.kijunPct,
    volume_vs_normal: r2(b.projRvol ?? r.rvol),
    liquidity: r.liq.toLowerCase(),
    avg_traded_value_cr: r.turnoverCr,
    position_in_52w_range_pct: r.pos52,
    trade_plan_verdict: plan?.verdict ?? null,
  };
}

const VIEWS = ['best', 'fresh', 'pullback', 'momentum'] as const;
type View = (typeof VIEWS)[number];

export interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  run: (ds: DataSource, args: Record<string, unknown>) => Promise<unknown>;
}

const str = (v: unknown, d = '') => (typeof v === 'string' ? v : d);
const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(Number(v)) ? Number(v) : d);
const bool = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : d);

export const TOOLS: ToolDef[] = [
  {
    name: 'market_overview',
    title: 'Market overview',
    description:
      'Start here. Indian market regime (risk-on / neutral / risk-off with reasons), breadth of Ichimoku trends across ~1,500 NSE/BSE stocks, how many trade plans pass every gate today and what blocks the rest, and how reliable the expected-gain numbers have been out of sample.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    async run(ds) {
      const s = await ds.snapshot();
      const bands: Record<string, number> = {};
      for (const r of s.rows) bands[BAND_TEXT[r.band] ?? r.band] = (bands[BAND_TEXT[r.band] ?? r.band] ?? 0) + 1;
      const plans = s.plans ?? [];
      const blockers = new Map<string, number>();
      for (const p of plans) if (p.verdict === 'WATCH') for (const g of p.gates) if (g.status !== 'PASS' && g.id !== 'adv') blockers.set(g.label, (blockers.get(g.label) ?? 0) + 1);
      const pooled = s.evidence?.pooled?.all;
      const acc = s.evidence?.accuracy;
      return {
        snapshot_date: s.rows[0]?.date ?? istDate(s.asof),
        snapshot_complete: s.complete,
        stocks_scanned: s.rows.length,
        regime: s.regime ? { state: s.regime.regime, score: `${s.regime.score}/${s.regime.maxScore}`, reasons: s.regime.reasons.map((x) => `${x.points > 0 ? '+' : ''}${x.points} ${x.label}: ${x.detail}`) } : null,
        trend_breadth: bands,
        pct_above_cloud: Math.round((100 * s.rows.filter((r) => r.cloud === 'ABOVE').length) / Math.max(1, s.rows.length)),
        score_7_count: s.rows.filter((r) => r.score >= 7).length,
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
      'Ranked list of bullish Ichimoku setups with the six numbers that matter: score (0-7 trend quality), upside % (typical best gain after this stock\'s past signals), risk % (distance to the stop), reward_to_risk, win_chance_pct (reached +5% before the stop) and today\'s move. ' +
      'Views: "best" = score 6+, confirmed, liquid, not extended, ranked by reward:risk weighted by win chance; "fresh" = trend started in the last 5 sessions; "pullback" = within 2% above Kijun (tight stop); "momentum" = up most today on volume (needs market hours).',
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
      const view = (VIEWS as readonly string[]).includes(str(a.view)) ? (str(a.view) as View) : 'best';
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
      const quotes = bool(a.live, true) || view === 'momentum' ? await safeQuotes(ds, pool.slice(0, 150).map((r) => r.key)) : new Map<string, Quote>();
      let items = pool.map((r) => ({ r, v: stockView(r, quotes.get(r.key), plans.get(r.key)), b: toBoardRow(r, quotes.get(r.key), undefined) })).filter((x) => x.v.ichimoku_score >= minScore);
      if (view === 'momentum') {
        if (!quotes.size) return { view, stocks: [], note: 'Momentum needs live prices; none are available now (market closed or the data provider refused). Try view "best".' };
        items = items.filter((x) => (x.b.dayPct ?? 0) > 0).sort((x, y) => y.b.momentum - x.b.momentum);
      } else {
        items.sort((x, y) => bestSetupOrder({ score: x.v.ichimoku_score, m: setupMetrics(x.r, { price: x.v.price }), rank: x.r.rank }, { score: y.v.ichimoku_score, m: setupMetrics(y.r, { price: y.v.price }), rank: y.r.rank }));
      }
      return {
        view,
        as_of: quotes.size ? 'live prices' : `close of ${s.rows[0]?.date ?? istDate(s.asof)}`,
        matching: items.length,
        stocks: items.slice(0, limit).map((x) => x.v),
        how_to_read: 'upside_pct and win_chance_pct come from this stock\'s past signals (blended with all stocks). reward_to_risk = upside / risk. setup_strength = reward_to_risk x win chance.',
        note: DISCLAIMER,
      };
    },
  },
  {
    name: 'analyze_stock',
    title: 'Analyze a stock',
    description:
      'Everything the scanner knows about one stock: live price and Ichimoku score, the six setup metrics, the trade plan (entry trigger, stop, targets, holding window) with every gate and why it passed or failed, historical odds on this stock, why it ranks where it does, and recent news with expected impact. Use the NSE symbol, e.g. "RELIANCE".',
    inputSchema: { type: 'object', properties: { symbol: { type: 'string', description: 'NSE/BSE trading symbol, e.g. TATAMOTORS' } }, required: ['symbol'], additionalProperties: false },
    async run(ds, a) {
      const s = await ds.snapshot();
      const r = findRow(s, str(a.symbol));
      if (!r) return { error: `No stock "${str(a.symbol)}" in today's scan. It may be illiquid (under Rs 1 crore/day traded) or the symbol is different: try search_stocks.` };
      const q = (await safeQuotes(ds, [r.key])).get(r.key);
      const plan = (s.plans ?? []).find((p) => p.key === r.key);
      const edge = plan ? edgeOf(plan, s.evidence?.pooled) : null;
      const now = Date.now();
      const news = (s.news ?? []).filter((n) => n.key === r.key).slice(0, 8).map((n) => {
        const x = assessNews(n, { sym: r.sym, name: r.name }, now);
        return { title: n.title, source: n.source, date: new Date(n.ts).toISOString().slice(0, 10), url: n.url, risk_flag: n.severity, expected_impact: `${x.impact.toLowerCase()}${x.impact !== 'NEUTRAL' ? ` (${['', 'mild', 'moderate', 'strong'][x.strength]})` : ''}`, cues: x.reasons };
      });
      return {
        ...stockView(r, q, plan),
        cloud: r.cloud.toLowerCase(),
        atr_pct: r.atrPct,
        relevance: relevance(r),
        trade_plan: plan
          ? {
              verdict: plan.verdict,
              as_of: plan.asOf,
              entry: plan.entry.text,
              entry_trigger: plan.entry.trigger,
              do_not_buy_above: plan.entry.ceiling,
              stop: plan.stop,
              stop_pct: plan.stopPct,
              targets: plan.targets,
              net_reward_to_risk_at_t1: plan.rrNet,
              holding_window_sessions: plan.holdSessions,
              gates: plan.gates.map((g) => ({ gate: g.label, status: g.status, why: g.reason, blocks_trade: g.hard ? 'yes (hard)' : 'watch only (soft)' })),
              historical_odds: edge
                ? { reach_plus5_before_stop_pct: pct0(edge.pT1), avg_net_result_per_trade_pct: r2(edge.evPct), own_trades: edge.nStock, pooled_trades: edge.nPooled, confidence: edge.confidence.toLowerCase() }
                : null,
            }
          : 'No trade plan today: plans are built for the top bullish candidates only.',
        news: news.length ? news : 'No news in the last 7 days in the snapshot.',
        chart: `${ds.siteUrl}/stock/${encodeURIComponent(r.key)}`,
        note: DISCLAIMER,
      };
    },
  },
  {
    name: 'compare_stocks',
    title: 'Compare stocks',
    description: 'Side-by-side setup metrics for 2-10 symbols (score, upside, risk, reward:risk, win chance, trend age, liquidity, plan verdict), to help decide between candidates.',
    inputSchema: { type: 'object', properties: { symbols: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 10 } }, required: ['symbols'], additionalProperties: false },
    async run(ds, a) {
      const s = await ds.snapshot();
      const syms = Array.isArray(a.symbols) ? a.symbols.map(String).slice(0, 10) : [];
      const found = syms.map((x) => ({ x, r: findRow(s, x) }));
      const rows = found.filter((f) => f.r).map((f) => f.r!);
      const quotes = await safeQuotes(ds, rows.map((r) => r.key));
      const plans = new Map((s.plans ?? []).map((p) => [p.key, p]));
      return {
        stocks: rows.map((r) => stockView(r, quotes.get(r.key), plans.get(r.key))),
        not_found: found.filter((f) => !f.r).map((f) => f.x),
        note: DISCLAIMER,
      };
    },
  },
  {
    name: 'search_stocks',
    title: 'Search stocks',
    description: 'Find stocks by symbol or company name fragment. Returns symbol, name, score and trend so you can call analyze_stock.',
    inputSchema: { type: 'object', properties: { query: { type: 'string' }, limit: { type: 'number', default: 10, maximum: 30 } }, required: ['query'], additionalProperties: false },
    async run(ds, a) {
      const s = await ds.snapshot();
      const q = str(a.query).trim().toLowerCase();
      if (!q) return { stocks: [] };
      const hits = s.rows
        .filter((r) => r.sym.toLowerCase().includes(q) || r.name.toLowerCase().includes(q))
        .sort((x, y) => Number(y.sym.toLowerCase() === q) - Number(x.sym.toLowerCase() === q) || y.turnoverCr - x.turnoverCr)
        .slice(0, Math.min(30, num(a.limit, 10)));
      return { stocks: hits.map((r) => ({ symbol: r.sym, name: r.name, exchange: r.ex, score: r.score, trend: BAND_TEXT[r.band], close: r.close })) };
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
      `1. Call market_overview and summarise the regime and what it means for new long positions.\n` +
      `2. Call find_setups (view "best", then "fresh" and "pullback" if useful) and shortlist 3-5 candidates. For each, explain score, upside vs risk (reward_to_risk), win chance, how far it has already run since the signal, and liquidity.\n` +
      `3. Call analyze_stock on the shortlist: walk through the trade plan gates that fail, the entry trigger, stop and targets, and any news risk.\n` +
      `4. Be candid: the historical average result per trade across all signals is shown in market_overview; if it is negative, say so and treat these as watchlist ideas, not buys. Point out concentration and event risks.\n` +
      `5. End with a short table (symbol, entry trigger, stop, upside, reward:risk, win chance, verdict) and the questions I should answer before buying.\n\n` +
      `This is decision support, not investment advice; I make every decision.` +
      (focus ? `\n\nFocus: ${focus}` : ''),
  },
];
