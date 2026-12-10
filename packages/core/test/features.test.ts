import { describe, expect, it } from 'vitest';
import {
  analyse, closePaper, decodeFeed, edgeOf, evaluatePaper, feedRequest, indicatorPanel, latestSignals, mergeNews, newPaperTrade, paperPnl, paperStats, parseUpstoxNews, rankByEdge,
  DEFAULT_ICHIMOKU, type Candle, type Evidence, type PaperOrder,
} from '../src';

// ---- tiny protobuf encoder (test only) ----
const varint = (n: number) => {
  const out: number[] = [];
  while (n >= 128) {
    out.push((n % 128) | 128);
    n = Math.floor(n / 128);
  }
  out.push(n);
  return out;
};
const tag = (f: number, w: number) => varint(f * 8 + w);
const dbl = (f: number, v: number) => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, v, true);
  return [...tag(f, 1), ...b];
};
const vi = (f: number, v: number) => [...tag(f, 0), ...varint(v)];
const len = (f: number, bytes: number[]) => [...tag(f, 2), ...varint(bytes.length), ...bytes];
const str = (f: number, s: string) => len(f, [...new TextEncoder().encode(s)]);

describe('feed decoder', () => {
  it('decodes ltpc ticks, full-feed OHLC and market info', () => {
    const ltpc = (ltp: number, ltt: number, cp: number) => [...dbl(1, ltp), ...vi(2, ltt), ...vi(3, 5), ...dbl(4, cp)];
    const feedA = len(1, ltpc(1383.6, 1765000000123, 1405)); // Feed.ltpc
    const ohlc = [...str(1, '1d'), ...dbl(2, 1400), ...dbl(3, 1410.5), ...dbl(4, 1380), ...dbl(5, 1383.6), ...vi(6, 123456), ...vi(7, 1)];
    const marketFF = [...len(1, ltpc(250.5, 1765000000999, 248)), ...len(4, len(1, ohlc)), ...vi(6, 987654)];
    const feedB = len(2, len(1, marketFF)); // Feed.fullFeed.marketFF
    const entry = (k: string, feed: number[]) => len(2, [...str(1, k), ...len(2, feed)]);
    const mi = len(4, len(1, [...str(1, 'NSE_EQ'), ...vi(2, 2)]));
    const msg = new Uint8Array([...vi(1, 1), ...entry('NSE_EQ|INE089A01031', feedA), ...entry('NSE_EQ|X', feedB), ...vi(3, 1765000001000), ...mi, ...str(9, 'unknown-field')]);
    const d = decodeFeed(msg);
    expect(d.type).toBe('live_feed');
    expect(d.ts).toBe(1765000001000);
    expect(d.segmentStatus.NSE_EQ).toBe('NORMAL_OPEN');
    expect(d.ticks).toHaveLength(2);
    expect(d.ticks[0]).toMatchObject({ key: 'NSE_EQ|INE089A01031', ltp: 1383.6, ltt: 1765000000123, cp: 1405 });
    expect(d.ticks[1]).toMatchObject({ key: 'NSE_EQ|X', ltp: 250.5, cp: 248, open: 1400, high: 1410.5, low: 1380, volume: 987654 });
  });
  it('builds a binary JSON subscription', () => {
    const j = JSON.parse(new TextDecoder().decode(feedRequest('sub', ['NSE_INDEX|Nifty 50'], 'ltpc', 'g1')));
    expect(j).toEqual({ guid: 'g1', method: 'sub', data: { mode: 'ltpc', instrumentKeys: ['NSE_INDEX|Nifty 50'] } });
  });
  it('drops ticks without a valid LTP and throws on truncation', () => {
    const empty = new Uint8Array([...len(2, [...str(1, 'K'), ...len(2, len(1, dbl(4, 10)))])]);
    expect(decodeFeed(empty).ticks).toHaveLength(0);
    expect(() => decodeFeed(new Uint8Array([0x12, 0x05, 0x0a]))).toThrow();
  });
});

const NOW = Date.parse('2026-12-07T10:00:00Z');
describe('upstox news', () => {
  it('parses the keyed object form, classifies, drops old items', () => {
    const data = {
      'NSE_EQ|A': [
        { heading: 'SEBI orders probe into A promoters', summary: 's', article_link: 'https://upstox.com/news/x', published_time: NOW - 3600_000 },
        { heading: 'A wins order', published_time: NOW - 2 * 86_400_000, article_link: 'https://www.livemint.com/y' },
        { heading: 'Too old', published_time: NOW - 9 * 86_400_000 },
      ],
    };
    const m = parseUpstoxNews(data, NOW);
    const a = m.get('NSE_EQ|A')!;
    expect(a).toHaveLength(2);
    expect(a[0]!.severity).toBe('HIGH');
    expect(a[0]!.source).toBe('Upstox');
    expect(a[1]!.source).toBe('livemint.com');
  });
  it('accepts the array form and merges duplicates', () => {
    const m = parseUpstoxNews([{ 'NSE_EQ|B': [{ heading: 'B rallies 5%', published_time: NOW }] }], NOW);
    expect(m.get('NSE_EQ|B')).toHaveLength(1);
    const merged = mergeNews(m.get('NSE_EQ|B')!, [{ title: 'B Rallies 5%', source: 'g', ts: NOW - 1, url: '', severity: 'INFO', why: null }]);
    expect(merged).toHaveLength(1);
  });
});

const bar = (date: string, o: number, h: number, l: number, c: number): Candle => ({ date, open: o, high: h, low: l, close: c, volume: 1e6 });
const order: PaperOrder = { key: 'K', sym: 'K', planAsOf: '2026-12-01', trigger: 100, ceiling: 101.5, stop: 97, t1: 105, t2: 107, qty: 10, holdSessions: 10 };

describe('paper trading', () => {
  it('fills on trigger, books half at T1, moves stop to cost, exits rest at breakeven', () => {
    const t = newPaperTrade(order, NOW);
    const c = [bar('2026-12-01', 99, 99.5, 98, 99), bar('2026-12-02', 99.5, 100.5, 99, 100.2), bar('2026-12-03', 100.5, 105.5, 100, 105), bar('2026-12-04', 104, 104, 99, 99.5)];
    const e = evaluatePaper(t, c);
    expect(e.fill).toEqual({ date: '2026-12-02', price: 100.1 });
    expect(e.legs.map((l) => [l.reason, l.qty])).toEqual([['T1', 5], ['BREAKEVEN', 5]]);
    expect(e.status).toBe('CLOSED');
    expect(evaluatePaper(e, c)).toEqual(e); // idempotent
  });
  it('cancels on a gap above the ceiling and expires after 3 sessions', () => {
    expect(evaluatePaper(newPaperTrade(order, NOW), [bar('2026-12-02', 103, 104, 102, 103)]).status).toBe('CANCELLED');
    const quiet = ['02', '03', '04'].map((d) => bar(`2026-12-${d}`, 98, 99, 97.5, 98));
    expect(evaluatePaper(newPaperTrade(order, NOW), quiet).status).toBe('CANCELLED');
    expect(evaluatePaper(newPaperTrade(order, NOW), quiet.slice(0, 2)).status).toBe('PENDING');
  });
  it('stop first when stop and target share the fill bar; gap stop at open', () => {
    const e = evaluatePaper(newPaperTrade(order, NOW), [bar('2026-12-02', 99, 106, 96, 100)]);
    expect(e.legs[0]!.reason).toBe('STOP');
    const g = evaluatePaper(newPaperTrade(order, NOW), [bar('2026-12-02', 99.5, 100.5, 99, 100), bar('2026-12-03', 95, 96, 94, 95)]);
    expect(g.legs[0]).toMatchObject({ reason: 'GAP_STOP', price: 94.91 });
  });
  it('time stop only on completed bars; manual close; pnl includes charges', () => {
    const o2 = { ...order, holdSessions: 2 };
    const c = [bar('2026-12-02', 99.5, 100.5, 99, 100), bar('2026-12-03', 100, 101, 99.5, 100.8)];
    expect(evaluatePaper(newPaperTrade(o2, NOW), c, { partialDate: '2026-12-03' }).status).toBe('OPEN');
    const done = evaluatePaper(newPaperTrade(o2, NOW), c);
    expect(done.legs[0]!.reason).toBe('TIME');
    const m = closePaper(newPaperTrade(order, NOW, { price: 100, date: '2026-12-02' }), 104, '2026-12-03');
    const p = paperPnl(m);
    expect(p.realised).toBeGreaterThan(0);
    expect(p.net).toBeLessThan(p.realised);
    expect(evaluatePaper(m, c)).toBe(m);
    expect(paperStats([m, done]).closed).toBe(2);
  });
});

const ev = (n: number, hit5: number, exp: number): Evidence => {
  const s = { n, winRate: 0.5, hit: { 5: hit5, 6: hit5 * 0.8, 7: hit5 * 0.6 }, medianDaysToT1: 4, expectancyPct: exp, profitFactor: 1.3, avgMaePct: -2, avgMfePct: 4 };
  return { all: s, inSample: s, outOfSample: s, sufficient: n >= 30 };
};
describe('edge', () => {
  it('shrinks a small stock sample toward the pooled rate', () => {
    const e = edgeOf({ stockEvidence: { n: 5, hit5: 1, expectancyPct: 4 } }, ev(500, 0.4, 0.5));
    expect(e.pT1).toBeCloseTo((5 + 0.4 * 20) / 25);
    expect(e.basis).toBe('stock+pooled');
    expect(edgeOf({ stockEvidence: null }, ev(500, 0.4, 0.5)).pT1).toBe(0.4);
    expect(edgeOf({ stockEvidence: null }, null).basis).toBe('none');
  });
  it('never ranks a WATCH above a BUY SETUP', () => {
    const plans = [
      { key: 'w', stockEvidence: { n: 30, hit5: 0.9, expectancyPct: 5 }, rank: 90, rrNet: 2, v: 'WATCH' },
      { key: 'b', stockEvidence: { n: 30, hit5: 0.3, expectancyPct: 0.1 }, rank: 50, rrNet: 2, v: 'BUY_SETUP' },
    ];
    expect(rankByEdge(plans, ev(500, 0.4, 0.5), (p) => p.v).map((p) => p.key)).toEqual(['b', 'w']);
  });
});

// Trending series: a long base, a dip, then a strong rally.
const trend: Candle[] = Array.from({ length: 260 }, (_, i) => {
  const base = i < 150 ? 100 + Math.sin(i / 6) * 3 : i < 170 ? 100 - (i - 150) * 0.6 : 88 + (i - 170) * 0.5;
  return { date: new Date(Date.UTC(2026, 0, 1) + i * 86_400_000).toISOString().slice(0, 10), open: base, high: base + 1, low: base - 1, close: base + 0.3, volume: 1e6 + (i % 7) * 1e5 };
});

describe('cloud mode and signals', () => {
  it('displaced and current clouds give different breakout histories; strength is labelled', () => {
    const disp = analyse(trend);
    const cur = analyse(trend, { ...DEFAULT_ICHIMOKU, cloudMode: 'current' });
    const bo = (a: ReturnType<typeof analyse>) => a.events.filter((e) => e.kind === 'PRICE_CLOUD').map((e) => e.date);
    expect(bo(disp)).not.toEqual(bo(cur));
    expect(disp.events.every((e) => (e.kind === 'PRICE_CLOUD' ? e.strength === null : e.strength !== null))).toBe(true);
    const latest = latestSignals(disp.events);
    expect(new Set(latest.map((e) => e.kind)).size).toBe(latest.length);
  });
  it('indicator panel reads a strong uptrend as mostly bullish', () => {
    const p = indicatorPanel(trend);
    expect(p.readings.length).toBeGreaterThanOrEqual(10);
    expect(p.bull).toBeGreaterThan(p.bear);
    expect(indicatorPanel(trend.slice(0, 30)).readings).toHaveLength(0);
  });
});

import { previousClose as prevCloseFor, isNewSession as newSessionFor, priceView as priceViewFor } from '../src';
describe('which session a price belongs to (stale snapshot after the close)', () => {
  // Snapshot's last bar is 9 Dec (close 100, previous 98). The 10 Dec session closed at 90; fetched 11 Dec 00:10 IST.
  const row = { close: 100, prevClose: 98, date: '2026-12-09' };
  const fetched = Date.UTC(2026, 11, 10, 18, 40); // 11 Dec 00:10 IST
  it('uses the provider session: 10 Dec price is measured against the 9 Dec close, not the 8 Dec one', () => {
    expect(prevCloseFor(row, fetched, '2026-12-10')).toBe(100);
    const q = { key: 'k', ltp: 90, prevClose: null, change: null, changePct: null, open: null, high: null, low: null, volume: null, ts: fetched, receivedAt: fetched, session: '2026-12-10' };
    expect(priceViewFor(row, q).todayPct).toBeCloseTo(-10, 5);
    expect(newSessionFor(row, q)).toBe(true);
  });
  it('a price from the snapshot\'s own session keeps the snapshot\'s previous close', () => {
    expect(prevCloseFor(row, fetched, '2026-12-09')).toBe(98);
  });
  it('without a session the old clock rule still applies (before 09:15 IST: previous close of the snapshot)', () => {
    expect(prevCloseFor(row, fetched)).toBe(98);
  });
});
