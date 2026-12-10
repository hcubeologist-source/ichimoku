/**
 * The MCP must report exactly what the web app shows, from the same functions. The web Scanner/Desk row is
 * toBoardRow(row, quote) + setupMetrics(row, { price, stopPct }) + displayScore; these tests rebuild that row
 * independently and compare it with the MCP output for many synthetic stocks, live and closed market.
 */
import { describe, expect, it } from 'vitest';
import {
  buildSnapshotRow, displayScore, foIdea, healthOf, liveLevels, priceView, rvolOf, setupMetrics, stopOf, toBoardRow,
  type Candle, type Instrument, type Quote, type SnapshotRow,
} from '@ichimoku/core';
import { handleRpc, type DataSource, type Snapshot } from '../src';

function walk(seed: number, n: number, drift = 0.0015): Candle[] {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  let p = 100 + seed;
  const out: Candle[] = [];
  const d0 = Date.parse('2023-01-02T00:00:00Z');
  for (let i = 0, day = 0; i < n; day++) {
    const dt = new Date(d0 + day * 86_400_000);
    if (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) continue;
    const o = p;
    p = Math.max(5, p * (1 + (rnd() - 0.5 + drift * 10) * 0.04));
    const h = Math.max(o, p) * (1 + rnd() * 0.015);
    const l = Math.min(o, p) * (1 - rnd() * 0.015);
    out.push({ date: dt.toISOString().slice(0, 10), open: o, high: h, low: l, close: p, volume: Math.round(2e6 * (0.5 + rnd())) });
    i++;
  }
  return out;
}

const inst = (i: number): Instrument => ({ key: `NSE_EQ|INE${String(i).padStart(9, '0')}`, symbol: `S${i}`, name: `Stock ${i}`, exchange: 'NSE', series: 'EQ', isin: `INE${String(i).padStart(9, '0')}`, tick: 0.05, lot: 1 });

// 50 stocks, each with ~600 sessions; the snapshot is built by the pipeline's own function.
const series = Array.from({ length: 50 }, (_, i) => walk(i + 1, 600, i % 3 === 0 ? 0.004 : i % 3 === 1 ? 0 : -0.003));
const rows: SnapshotRow[] = series.map((c, i) => {
  const r = buildSnapshotRow(inst(i), c)!;
  r.exp = { g: 3 + (i % 5), d: 4, p: 0.2 + (i % 4) * 0.05, n: 10 + i };
  r.lv = liveLevels(c) ?? undefined;
  return r;
});
const lastDate = rows[0]!.date;
const snap: Snapshot = { asof: Date.parse(`${lastDate}T12:30:00Z`), complete: true, rows, plans: [] };

/** A quote in the next session, IST 10:15, with the feed's prevClose MISSING (the INFY case). */
const nextSessionTs = Date.parse(`${lastDate}T04:45:00Z`) + 86_400_000 * (new Date(`${lastDate}T00:00:00Z`).getUTCDay() === 5 ? 3 : 1);
const quoteFor = (r: SnapshotRow, i: number, ts = nextSessionTs, withPrev = false): Quote => {
  const ltp = Math.round(r.close * (1 + ((i % 7) - 3) / 100) * 100) / 100; // -3% .. +3%, includes 0
  return { key: r.key, ltp, prevClose: withPrev ? r.close : null, change: null, changePct: null, open: r.close, high: Math.max(ltp, r.close) * 1.002, low: Math.min(ltp, r.close) * 0.998, volume: 3e5 + i * 1e4, ts, receivedAt: ts };
};

function source(quotes: Map<string, Quote>, opts: { status?: string; stale?: boolean; candles?: boolean } = {}): DataSource {
  return {
    siteUrl: 'https://example.test',
    snapshot: async () => snap,
    quotes: async (keys) => ({ quotes: keys.map((k) => quotes.get(k)).filter((q): q is Quote => !!q), stale: opts.stale }),
    marketStatus: async () => opts.status ?? 'NORMAL_OPEN',
    candles: opts.candles === false ? undefined : async (key) => series[rows.findIndex((r) => r.key === key)]!,
    events: async () => ({ ok: true, checkedAt: 0, events: [], coversResults: false }),
  };
}

async function call(ds: DataSource, name: string, args: Record<string, unknown>) {
  const r = await handleRpc({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, ds);
  const res = r!.result as { structuredContent?: Record<string, unknown>; content: { text: string }[] };
  if (!res.structuredContent) throw new Error(res.content[0]!.text);
  return res.structuredContent as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
}

const realNow = Date.now;
const at = (ts: number) => { Date.now = () => ts + 30_000; };

describe('MCP matches the web app row, same functions', () => {
  it('today_pct sign equals sign(price - prev_close) for 50 symbols, live and closed, with and without feed prevClose', async () => {
    for (const [status, withPrev] of [['NORMAL_OPEN', false], ['NORMAL_OPEN', true], ['NORMAL_CLOSE', false]] as const) {
      at(nextSessionTs);
      const quotes = new Map(rows.map((r, i) => [r.key, quoteFor(r, i, nextSessionTs, withPrev)]));
      const out = await call(source(quotes, { status }), 'compare_stocks', { symbols: rows.slice(0, 10).map((r) => r.sym) });
      // compare_stocks takes 10 at a time: run all 50.
      const all = [...out.stocks];
      for (let k = 10; k < 50; k += 10) all.push(...(await call(source(quotes, { status }), 'compare_stocks', { symbols: rows.slice(k, k + 10).map((r) => r.sym) })).stocks);
      expect(all).toHaveLength(50);
      for (const s of all) {
        expect(s.prev_close).not.toBeNull();
        expect(Math.sign(s.today_pct)).toBe(Math.sign(Math.round((s.price - s.prev_close) * 100)));
        expect(s.today_pct).toBeCloseTo(((s.price - s.prev_close) / s.prev_close) * 100, 1);
        // The previous close of a new session is the snapshot's close, never the snapshot's own prevClose.
        expect(s.prev_close).toBe(rows.find((r) => r.sym === s.symbol)!.close);
        expect(s.market_status).toBe(status === 'NORMAL_OPEN' ? 'open' : 'holiday');
      }
    }
    Date.now = realNow;
  });

  it('today_pct, score, rvol, upside, risk, R:R and win chance equal the web app row', async () => {
    at(nextSessionTs);
    const quotes = new Map(rows.map((r, i) => [r.key, quoteFor(r, i)]));
    const ds = source(quotes);
    for (let k = 0; k < 50; k += 10) {
      const out = await call(ds, 'compare_stocks', { symbols: rows.slice(k, k + 10).map((r) => r.sym) });
      for (const s of out.stocks) {
        const r = rows.find((x) => x.sym === s.symbol)!;
        const q = quotes.get(r.key)!;
        // What the Scanner row renders:
        const b = toBoardRow(r, q, undefined);
        const m = setupMetrics(r, { price: b.ltp });
        const pv = priceView(r, q);
        expect(s.today_pct).toBe(Math.round(pv.todayPct! * 100) / 100);
        expect(s.today_pct).toBeCloseTo(b.dayPct!, 2);
        expect(s.ichimoku_score).toBe(displayScore(b.score));
        expect(s.score_at_last_close).toBe(displayScore(r.score));
        expect(s.rvol).toBeCloseTo(rvolOf(r, q).rvol!, 2);
        expect(s.upside_pct).toBe(m.upside);
        expect(s.risk_to_stop_pct).toBe(m.risk);
        expect(s.reward_to_risk).toBe(m.rr);
        expect(s.win_chance_pct).toBe(Math.round(m.win! * 100));
      }
    }
    Date.now = realNow;
  });

  it('score is a whole number 0-7 and equals the whole points of its breakdown; relevance text matches top-level values', async () => {
    at(nextSessionTs);
    const quotes = new Map(rows.map((r, i) => [r.key, quoteFor(r, i)]));
    const ds = source(quotes);
    let checked = 0;
    for (const r of rows.slice(0, 24)) {
      const a = await call(ds, 'analyze_stock', { symbol: r.sym });
      expect(Number.isInteger(a.ichimoku_score)).toBe(true);
      expect(Math.abs(a.ichimoku_score)).toBeLessThanOrEqual(7);
      for (const which of ['live', 'last_close'] as const) {
        const bd = a.score_breakdown[which];
        if (!bd.conditions) continue;
        const sum = bd.conditions.reduce((x: number, c: { points: number }) => x + c.points, 0);
        expect(bd.score_points).toBe(sum);
        expect(bd.score).toBe(Math.trunc(sum) + 0);
      }
      if (a.score_is_live) expect(a.score_breakdown.live.score).toBe(a.ichimoku_score);
      expect(a.score_breakdown.last_close.score).toBe(a.score_at_last_close);
      if (a.relevance.parts[0].label === 'Not bullish') { expect(a.score_points).toBeLessThan(2); continue; }
      checked++;
      const why = (label: string) => a.relevance.parts.find((p: { label: string }) => p.label === label).why as string;
      expect(why('Ichimoku score')).toContain(`Score ${a.ichimoku_score} of 7`);
      expect(why('Relative volume')).toBe(`RVOL ${a.rvol.toFixed(2)}x.`);
      if (a.pct_above_kijun >= 0) expect(why('Kijun risk')).toContain(`${a.pct_above_kijun.toFixed(1)}% above Kijun`);
    }
    expect(checked).toBeGreaterThan(3);
    Date.now = realNow;
  });

  it('analyze_stock returns a full trade plan for a stock with no snapshot plan, and all Ichimoku fields', async () => {
    at(nextSessionTs);
    const quotes = new Map(rows.map((r, i) => [r.key, quoteFor(r, i)]));
    const a = await call(source(quotes), 'analyze_stock', { symbol: rows[3]!.sym, include_candles: 5 });
    expect(a.trade_plan.source).toMatch(/computed now/);
    expect(['buy_setup', 'blocked']).toContain(a.trade_plan.status);
    expect(a.trade_plan.gates.length).toBeGreaterThan(8);
    for (const g of a.trade_plan.gates) expect(g).toEqual(expect.objectContaining({ gate: expect.any(String), passed: expect.any(Boolean), why: expect.any(String) }));
    for (const k of ['tenkan', 'kijun', 'senkou_a', 'senkou_b', 'future_senkou_a', 'future_senkou_b', 'cloud_top', 'cloud_bottom', 'cloud_thickness_pct', 'pct_above_kijun', 'kijun_slope'])
      expect(a.ichimoku[k], k).not.toBeNull();
    for (const k of ['price', 'prev_close', 'change_abs', 'today_pct', 'open', 'high', 'low', 'volume', 'avg_volume_20d', 'rvol', 'atr_14', 'atr_pct', 'high_52w', 'low_52w', 'position_in_52w_pct'])
      expect(a.quote[k], k).not.toBeNull();
    expect(a.signal_history.hit_rates).toHaveLength(3);
    expect(a.levels.supports.length + a.levels.resistances.length).toBeGreaterThan(0);
    expect(a.candles).toHaveLength(5);
    expect(a.events.available).toBe(true);
    Date.now = realNow;
  });

  it('check_position fills every field or gives a reason', async () => {
    at(nextSessionTs);
    const quotes = new Map(rows.map((r, i) => [r.key, quoteFor(r, i)]));
    const r = rows[0]!;
    const p = await call(source(quotes), 'check_position', { symbol: r.sym, entry_price: Math.round(r.close * 0.97 * 100) / 100, target_pct: 7, holding_days: 5 });
    const walkNulls = (o: Record<string, unknown>, path = ''): string[] =>
      Object.entries(o).flatMap(([k, v]) => {
        if (v === null) return k.endsWith('reason') || o[`${k}_reason`] != null || o.reason != null ? [] : [`${path}${k}`];
        if (v && typeof v === 'object' && !Array.isArray(v)) return walkNulls(v as Record<string, unknown>, `${path}${k}.`);
        return [];
      });
    expect(walkNulls(p)).toEqual([]);
    expect(p.pnl_pct).toBeCloseTo(((p.price - p.entry_price) / p.entry_price) * 100, 1);
    expect(p.suggested_stops.length).toBeGreaterThanOrEqual(4);
    expect(p.exit_conditions).toHaveLength(5);
    expect(p.summary).toMatch(/not|from your entry/);
    Date.now = realNow;
  });

  it('a stale quote, or a quote older than 5 minutes in market hours, is not live', async () => {
    const r = rows[0]!;
    const q = quoteFor(r, 0);
    at(nextSessionTs);
    const stale = await call(source(new Map([[r.key, q]]), { stale: true }), 'compare_stocks', { symbols: [r.sym] });
    expect(stale.stocks[0].price_is_live).toBe(false);
    expect(stale.stocks[0].stale_reason).toMatch(/refused/);
    Date.now = () => nextSessionTs + 9 * 60_000;
    const old = await call(source(new Map([[r.key, q]])), 'compare_stocks', { symbols: [r.sym] });
    expect(old.stocks[0].price_is_live).toBe(false);
    expect(old.stocks[0].stale_reason).toMatch(/9 min old/);
    at(nextSessionTs);
    const fresh = await call(source(new Map([[r.key, q]])), 'compare_stocks', { symbols: [r.sym] });
    expect(fresh.stocks[0].price_is_live).toBe(true);
    expect(fresh.stocks[0].as_of).toMatch(/\+05:30$/);
    Date.now = realNow;
  });
  it('fno_setups: long and short rows carry the same per-lot numbers as the web F&O tab', async () => {
    for (const r of rows) {
      r.fo = { lot: 250, exp: '2027-12-30', nlot: 300, nexp: '2028-01-27', step: 5 };
      if (r.score <= -2) r.expS = { g: 4, d: 3, p: 0.3, n: 8 };
    }
    at(nextSessionTs);
    const quotes = new Map(rows.map((r, i) => [r.key, quoteFor(r, i)]));
    const ds = source(quotes);
    let seen = 0;
    for (const direction of ['bullish', 'bearish'] as const) {
      const out = await call(ds, 'fno_setups', { play: 'futures', direction, limit: 40 });
      for (const s of out.stocks) {
        seen++;
        const r = rows.find((x) => x.sym === s.symbol)!;
        const f = foIdea(r, 'futures', { price: s.price, score: s.score_points, stage: undefined })!;
        expect(f.dir).toBe(direction === 'bullish' ? 1 : -1);
        expect(s.idea.risk_per_lot_rs).toBe(f.riskPerLot);
        expect(s.idea.contract_value_rs).toBe(f.contractValue);
        expect(s.idea.stop_price).toBe(f.stop);
        if (direction === 'bearish') {
          expect(s.idea.stop_price).toBeGreaterThan(s.price);
          expect(s.idea.expected_move_pct).toBe(r.expS ? -4 : null); // live score can turn bearish on a row without short history
          expect(s.idea.label).toBe('SELL FUT');
        }
        expect(s.idea.margin_rs).toBeNull();
        expect(s.idea.margin_reason).toBeTruthy();
      }
      const opt = await call(ds, 'fno_setups', { play: 'buy_options', direction, limit: 40 });
      for (const s of opt.stocks) expect(s.idea.option_type).toBe(direction === 'bullish' ? 'CE' : 'PE');
    }
    expect(seen).toBeGreaterThan(3);
    const a = await call(ds, 'analyze_stock', { symbol: rows[0]!.sym });
    expect(a.fno.has_fno).toBe(true);
    for (const r of rows) { delete r.fo; delete r.expS; }
    Date.now = realNow;
  });

  it('top_buys and portfolio_review use the web app numbers (setupMetrics, healthOf, valueHoldings) on live quotes', async () => {
    at(nextSessionTs);
    const quotes = new Map(rows.map((r, i) => [r.key, quoteFor(r, i)]));
    const ds = source(quotes);
    const out = await call(ds, 'top_buys', { min_score: 0, min_reward_to_risk: 0, limit: 30 });
    expect(out.buys.length).toBeGreaterThan(0);
    let prev = Infinity;
    for (const b of out.buys) {
      const r = rows.find((x) => x.sym === b.symbol)!;
      const board = toBoardRow(r, quotes.get(r.key), undefined);
      const m = setupMetrics(r, { price: board.ltp });
      expect(r.conf).toBe(1);
      expect(b.price).toBe(board.ltp);
      expect(b.risk_to_stop_pct).toBe(m.risk);
      expect(b.reward_to_risk).toBe(m.rr);
      expect(b.win_chance_pct).toBe(Math.round(m.win! * 100));
      expect(b.stop_price).toBe(stopOf(r, board.ltp)!.stop);
      expect(b.trend_health).toBe(healthOf(board).level);
      expect(b.setup_strength).toBeLessThanOrEqual(prev);
      prev = b.setup_strength;
    }
    const held = rows.slice(0, 8);
    const pr = await call(ds, 'portfolio_review', { holdings: held.map((r) => ({ symbol: r.sym, qty: 10, avg_price: r.close })) });
    expect(pr.positions).toHaveLength(8);
    for (const p of pr.positions) {
      const r = rows.find((x) => x.sym === p.symbol)!;
      const board = toBoardRow(r, quotes.get(r.key), undefined);
      expect(p.price).toBe(board.ltp);
      expect(p.health.level).toBe(healthOf(board).level);
      expect(p.pnl).toBeCloseTo(10 * (board.ltp - r.close), 1);
      if (p.suggested_stop != null) expect(p.suggested_stop).toBeLessThan(board.ltp);
    }
    const order = { stop: 0, exit: 1, weak: 2, target: 3, hold: 4, strong: 5 } as Record<string, number>;
    const kinds = pr.positions.map((p: { action_kind: string }) => order[p.action_kind]!);
    expect(kinds).toEqual([...kinds].sort((x: number, y: number) => x - y));
    Date.now = realNow;
  });
});
