import { describe, expect, it } from 'vitest';
import type { SnapshotRow, TradePlan } from '@ichimoku/core';
import { handleBody, handleRpc, type Account, type DataSource, type Snapshot } from '../src';

const row = (sym: string, o: Partial<SnapshotRow> = {}): SnapshotRow => ({
  key: `NSE_EQ|${sym}`, sym, name: `${sym} Ltd`, ex: 'NSE', close: 100, date: '2026-12-09', prevClose: 99, score: 6, band: 'STRONG_BULLISH', conf: 1,
  cloud: 'ABOVE', kijunPct: 2, atrPct: 2, rvol: 1.3, turnoverCr: 30, liq: 'GOOD', age: 4, moveSince: 3, pos52: 80, rank: 70,
  exp: { g: 6, d: 4, p: 0.4, n: 12 }, ...o,
});

const snap: Snapshot = {
  asof: Date.parse('2026-12-09T12:00:00Z'),
  complete: true,
  rows: [
    row('ALPHA', { score: 7, exp: { g: 7, d: 4, p: 0.45, n: 20 } }),
    row('BETA', { score: 6, exp: { g: 4, d: 5, p: 0.3, n: 10 } }),
    row('GAMMA', { score: 7, kijunPct: 9 }), // extended: not a "best" setup
    row('DELTA', { score: 5, band: 'BULLISH_WATCHLIST', age: 2 }),
    row('BEAR', { score: -6, band: 'STRONG_BEARISH', conf: -1 }),
  ],
  regime: { regime: 'RISK_ON', score: 8, maxScore: 10, reasons: [{ label: 'Nifty 50 vs cloud', points: 1, detail: 'above' }] },
  plans: [{ key: 'NSE_EQ|ALPHA', sym: 'ALPHA', name: 'ALPHA Ltd', verdict: 'WATCH', gates: [{ id: 'evidence', label: 'Evidence', status: 'FAIL', reason: 'negative', hard: false }], asOf: '2026-12-09', rank: 80, close: 100,
    entry: { trigger: 101, zoneLow: 100, zoneHigh: 102, ceiling: 103, text: 'Buy above 101' }, stop: 97, stopPct: 3.9, targets: { t1: 106, t2: 108, t3: null }, rrNet: 1.2, riskPerShare: 4, costPerShare: 0.2, turnoverRs: 3e8, holdSessions: 10,
    evidence: null, stockEvidence: { n: 20, hit5: 0.45, expectancyPct: 0.2 }, news: null, events: null } as TradePlan],
  news: [{ key: 'NSE_EQ|ALPHA', sym: 'ALPHA', title: 'ALPHA wins large order', source: 'x', ts: Date.now() - 3600_000, url: 'https://example.com', severity: 'INFO', why: null }],
};

const ds: DataSource = { siteUrl: 'https://example.test', snapshot: async () => snap, quotes: async () => [] };
const call = async (name: string, args: Record<string, unknown> = {}) => {
  const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, ds);
  const res = r!.result as { structuredContent: Record<string, unknown>; isError: boolean; content: { text: string }[] };
  if (!res.structuredContent) throw new Error(res.content[0]!.text);
  return res.structuredContent;
};

describe('mcp protocol', () => {
  it('initializes, lists tools and prompts, ignores notifications', async () => {
    const init = await handleRpc({ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } }, ds);
    expect((init!.result as { protocolVersion: string }).protocolVersion).toBe('2025-06-18');
    // Icons (spec 2025-11-25) are absolute URLs on the site serving the MCP; older protocol versions still negotiate.
    const info = (init!.result as { serverInfo: { name: string; icons: { src: string; mimeType: string; sizes: string[] }[]; websiteUrl: string } }).serverInfo;
    expect(info.name).toBe('ichimoku-scanner');
    expect(info.websiteUrl).toBe('https://example.test');
    expect(info.icons.map((i) => i.src)).toContain('https://example.test/icon-192.png');
    expect(info.icons.find((i) => i.src.endsWith('icon-192.png'))).toMatchObject({ mimeType: 'image/png', sizes: ['192x192'] });
    const v = async (pv: string) => ((await handleRpc({ jsonrpc: '2.0', id: 9, method: 'initialize', params: { protocolVersion: pv } }, ds))!.result as { protocolVersion: string }).protocolVersion;
    expect(await v('2025-11-25')).toBe('2025-11-25');
    expect(await v('2024-11-05')).toBe('2024-11-05');
    expect(await v('1999-01-01')).toBe('2025-11-25');
    expect(await handleRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, ds)).toBeNull();
    const tools = await handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, ds);
    expect((tools!.result as { tools: { name: string }[] }).tools.map((t) => t.name)).toEqual(['my_watchlist', 'my_daily_pnl', 'market_overview', 'top_buys', 'find_setups', 'momentum_scan', 'explain_metrics', 'analyze_stock', 'check_position', 'portfolio_review', 'trend_health', 'fno_setups', 'compare_stocks', 'search_stocks', 'market_news']);
    const batch = await handleBody([{ jsonrpc: '2.0', id: 3, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/cancelled' }], ds);
    expect(batch).toEqual([{ jsonrpc: '2.0', id: 3, result: {} }]);
    const prompt = await handleRpc({ jsonrpc: '2.0', id: 4, method: 'prompts/get', params: { name: 'discuss_opportunities', arguments: { focus: 'banks' } } }, ds);
    expect(JSON.stringify(prompt)).toContain('Focus: banks');
    expect(JSON.stringify(prompt)).toContain('top_buys');
    expect(JSON.stringify(prompt)).toContain('portfolio_review');
    expect((await handleRpc({ jsonrpc: '2.0', id: 5, method: 'nope' }, ds))!.error!.code).toBe(-32601);
  });

  it('find_setups "best" keeps confirmed, not-extended 6+ ordered by rank; sorts on any column', async () => {
    const r = await call('find_setups', { view: 'best' });
    const stocks = r.stocks as { symbol: string; reward_to_risk: number; win_chance_pct: number; trade_plan_verdict: string | null }[];
    expect(stocks.map((s) => s.symbol)).toEqual(['ALPHA', 'BETA']);
    expect(stocks[0]!.win_chance_pct).toBe(45);
    expect(stocks[0]!.trade_plan_verdict).toBe('WATCH');
    // Fresh = confirmed in the last 5 sessions and not extended (GAMMA is 9% above Kijun: extended).
    expect(((await call('find_setups', { view: 'fresh', min_score: 4 })).stocks as { symbol: string }[]).map((s) => s.symbol).sort()).toEqual(['ALPHA', 'BETA', 'DELTA']);
    const asc = (await call('find_setups', { sort_by: 'score', order: 'asc' })).stocks as { score_points: number }[];
    expect(asc.map((s) => s.score_points)).toEqual([...asc.map((s) => s.score_points)].sort((x, y) => x - y));
    expect((await call('explain_metrics', { metric: 'score' })).score).toBeTruthy();
    expect(((await call('find_setups', { view: 'momentum' })).note as string)).toMatch(/live prices/);
  });

  it('analyze_stock returns plan gates, odds and news; unknown symbol is a readable error', async () => {
    const r = await call('analyze_stock', { symbol: 'alpha' });
    expect(r.symbol).toBe('ALPHA');
    expect((r.trade_plan as { gates: unknown[]; stop: number }).stop).toBe(97);
    expect((r.news as { expected_impact: string }[])[0]!.expected_impact).toMatch(/bullish/);
    const bad = await call('analyze_stock', { symbol: 'ZZZ' });
    expect(bad.error).toMatch(/No stock/);
  });

  it('market_overview summarises regime and breadth', async () => {
    const r = await call('market_overview');
    expect((r.regime as { state: string }).state).toBe('RISK_ON');
    expect(r.score_7_count).toBe(2);
    expect((r.trade_plans as { on_watch: number }).on_watch).toBe(1);
  });

  it('top_buys: confirmed, liquid, not extended, ranked by win x reward:risk with entry, stop, target and reason', async () => {
    const r = await call('top_buys');
    const buys = r.buys as { symbol: string; setup_strength: number; entry_zone: number[]; stop_price: number; stop_method: string; target_price: number; upside_pct: number; price: number; reason: string; trend_health: string; risk_to_stop_pct: number }[];
    // GAMMA is extended, DELTA scores 5, BEAR is bearish.
    expect(buys.map((b) => b.symbol)).toEqual(['ALPHA', 'BETA']);
    expect(buys[0]!.setup_strength).toBeGreaterThan(buys[1]!.setup_strength);
    expect(buys[0]!.entry_zone).toEqual([100, 102]); // the trade plan's zone
    expect(buys[0]!.stop_method).toBe('trade_plan');
    expect(buys[0]!.risk_to_stop_pct).toBe(3.9);
    expect(buys[0]!.target_price).toBe(107); // 100 x (1 + 7%)
    expect(buys[1]!.entry_zone[0]).toBeCloseTo(100 / 1.02, 2); // Kijun when there is no plan
    expect(buys[0]!.reason).toMatch(/^ALPHA: score 7\/7 confirmed/);
    expect(buys.every((b) => b.trend_health === 'STRONG')).toBe(true);
    expect(((await call('top_buys', { max_risk_pct: 3 })).buys as { symbol: string }[]).map((b) => b.symbol)).toEqual(['BETA']);
    expect(((await call('top_buys', { min_score: 7 })).buys as { symbol: string }[]).map((b) => b.symbol)).toEqual(['ALPHA']);
    expect((await call('top_buys', { min_score: 5 })).excluded).toMatchObject({ extended_or_below_kijun: 1 });
  });

  it('trend_health: levels with reasons, most urgent first, stop hits and unknown symbols', async () => {
    const r = await call('trend_health', { symbols: ['beta', 'bear', 'zzz', 'delta'], stops: { BETA: 101 } });
    const st = r.stocks as { symbol: string; level: string; reasons: string[]; kijun: number; score_now: number; score_at_last_close: number }[];
    expect(st.map((x) => [x.symbol, x.level])).toEqual([['BETA', 'EXIT'], ['BEAR', 'EXIT'], ['DELTA', 'OK']]);
    expect(st[0]!.reasons[0]).toMatch(/stop/);
    expect(st[1]!.reasons.join(' ')).toMatch(/bearish trend confirmed/);
    expect(st[2]!.kijun).toBeCloseTo(100 / 1.02, 2);
    expect(st[2]!.score_now).toBe(5);
    expect(r.not_found).toEqual(['zzz']);
  });

  it('portfolio_review: holdings and transactions, P&L, health, next step, trailing stop, action first', async () => {
    const r = await call('portfolio_review', {
      holdings: [
        { symbol: 'BETA', qty: 5, avg_price: 95 },
        { symbol: 'ALPHA', qty: 10, avg_price: 90, stop: 101 },
        { symbol: 'DELTA', qty: 2, avg_price: 100 },
        { symbol: 'ZZZ', qty: 1, avg_price: 10 },
      ],
      transactions: [
        { date: '2026-01-05', symbol: 'BEAR', side: 'buy', qty: 10, price: 120 },
        { date: '2026-03-01', symbol: 'BEAR', side: 'sell', qty: 4, price: 110 },
        { date: '2026-03-01', symbol: 'BEAR', side: 'hold', qty: 1, price: 1 },
      ],
    });
    const pos = r.positions as { symbol: string; action_kind: string; next_step: string; pnl: number; pnl_pct: number; weight_pct: number; qty: number; avg_price: number; suggested_stop: number | null; stop_kijun_trail: number | null; health: { level: string } | null }[];
    expect(pos.map((p) => [p.symbol, p.action_kind])).toEqual([['ALPHA', 'stop'], ['BEAR', 'exit'], ['DELTA', 'hold'], ['BETA', 'strong'], ['ZZZ', 'unknown']]);
    const alpha = pos[0]!;
    expect(alpha.pnl).toBe(100); // 10 x (100 - 90)
    expect(alpha.pnl_pct).toBeCloseTo(11.11, 2);
    expect(alpha.next_step).toMatch(/Exit as planned/);
    const bear = pos[1]!;
    expect([bear.qty, bear.avg_price, bear.pnl]).toEqual([6, 120, -120]);
    expect(bear.next_step).toMatch(/Exit or cut size/);
    const beta = pos[3]!;
    expect(beta.next_step).toMatch(/^Hold\. Trail the stop up to Kijun/);
    expect(beta.stop_kijun_trail).toBeCloseTo(100 / 1.02, 2);
    expect(beta.suggested_stop).toBeCloseTo(100 / 1.02, 2); // Kijun trail is above the scanner stop
    expect(pos[2]!.next_step).toMatch(/^Hold: the trend is intact/);
    // Weights add up over priced positions: ALPHA 1000, BEAR 600, DELTA 200, BETA 500 of 2300.
    expect(alpha.weight_pct).toBeCloseTo((1000 / 2300) * 100, 1);
    const sum = r.summary as { realized_pnl: number; current_value: number; unpriced_positions: number; needs_action: string[]; exited_positions: number };
    expect(sum.realized_pnl).toBe(-40); // 4 x (110 - 120)
    expect(sum.current_value).toBe(2310); // the unpriced ZZZ counts at cost
    expect(sum.unpriced_positions).toBe(1);
    expect(sum.needs_action).toEqual(['ALPHA: stop', 'BEAR: exit']);
    expect((r.invalid_rows as string[]).length).toBe(1);
    expect((await call('portfolio_review', {})).error).toMatch(/holdings/);
  });
});

describe('signed-in connection (personal key)', () => {
  const acct: Account = {
    name: 'Asha',
    trades: [
      { book: 'real', key: 'NSE_EQ|ALPHA', symbol: 'ALPHA', name: 'ALPHA Ltd', side: 'buy', qty: 10, price: 90, date: '2026-12-01', charges: null, target: null, stop: 80 },
      { book: 'real', key: 'NSE_EQ|BETA', symbol: 'BETA', name: 'BETA Ltd', side: 'sell', qty: 5, price: 100, date: '2026-12-02', charges: null, target: 90, stop: 105 },
      { book: 'paper', key: 'NSE_EQ|DELTA', symbol: 'DELTA', name: 'DELTA Ltd', side: 'buy', qty: 1, price: 50, date: '2026-12-03', charges: null, target: null, stop: null },
    ],
    watchlist: [{ key: 'NSE_EQ|ALPHA', symbol: 'ALPHA', name: 'ALPHA Ltd', added_at: '2026-11-20T00:00:00Z', added_price: 80 }, { key: 'NSE_EQ|BETA', symbol: 'BETA', name: 'BETA Ltd', added_at: '2026-11-21T00:00:00Z', added_price: 95 }],
    prefs: {},
  };
  const signed: DataSource = { ...ds, account: async () => acct };
  const callAs = async (src: DataSource, name: string, args: Record<string, unknown> = {}) => {
    const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, src);
    return (r!.result as { structuredContent: Record<string, unknown> }).structuredContent;
  };

  it('portfolio_review with no arguments reads the saved portfolio, shorts included', async () => {
    const r = await callAs(signed, 'portfolio_review', {});
    expect(r.account).toMatch(/Asha/);
    const stocks = ((r.positions ?? r.holdings) as { symbol: string; qty: number }[]) ?? [];
    expect(stocks.map((x) => x.symbol).sort()).toEqual(['ALPHA', 'BETA']);
    expect(stocks.find((x) => x.symbol === 'BETA')!.qty).toBe(-5);
  });
  it('paper book is separate', async () => {
    const r = await callAs(signed, 'portfolio_review', { book: 'paper' });
    expect(JSON.stringify(r)).toContain('DELTA');
    expect(JSON.stringify(r)).not.toContain('ALPHA');
  });
  it('watchlist and daily P&L need the key; without one they say how to connect', async () => {
    expect((await callAs(signed, 'my_watchlist')).watchlist).toHaveLength(2);
    expect(Array.isArray((await callAs(signed, 'my_daily_pnl')).days)).toBe(true);
    expect((await callAs(ds, 'my_watchlist')).error).toBe('not_linked');
    expect((await callAs(ds, 'portfolio_review', {})).message).toMatch(/personal key/);
  });
});
