import { describe, expect, it } from 'vitest';
import type { SnapshotRow, TradePlan } from '@ichimoku/core';
import { handleBody, handleRpc, type DataSource, type Snapshot } from '../src';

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
    expect(await handleRpc({ jsonrpc: '2.0', method: 'notifications/initialized' }, ds)).toBeNull();
    const tools = await handleRpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, ds);
    expect((tools!.result as { tools: { name: string }[] }).tools.map((t) => t.name)).toEqual(['market_overview', 'find_setups', 'momentum_scan', 'explain_metrics', 'analyze_stock', 'check_position', 'fno_setups', 'compare_stocks', 'search_stocks', 'market_news']);
    const batch = await handleBody([{ jsonrpc: '2.0', id: 3, method: 'ping' }, { jsonrpc: '2.0', method: 'notifications/cancelled' }], ds);
    expect(batch).toEqual([{ jsonrpc: '2.0', id: 3, result: {} }]);
    const prompt = await handleRpc({ jsonrpc: '2.0', id: 4, method: 'prompts/get', params: { name: 'discuss_opportunities', arguments: { focus: 'banks' } } }, ds);
    expect(JSON.stringify(prompt)).toContain('Focus: banks');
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
});
