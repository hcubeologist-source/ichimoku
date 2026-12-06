import { describe, expect, it } from 'vitest';
import { assessNews, newsPulse, previousClose, withPrevClose, type Quote } from '../src';

const NOW = Date.UTC(2026, 11, 7, 6, 0);
const ctx = { sym: 'DRREDDY', name: "Dr. Reddy's Laboratories Ltd" };
const at = (h: number) => NOW - h * 3_600_000;

describe('assessNews', () => {
  it('reads a strong bearish headline that names the stock as highly relevant', () => {
    const a = assessNews({ title: 'USFDA issues import alert for DRREDDY plant', ts: at(2) }, ctx, NOW);
    expect(a.impact).toBe('BEARISH');
    expect(a.mentioned).toBe(true);
    expect(a.relevanceLabel).toBe('HIGH');
  });
  it('reads an order win as bullish', () => {
    const a = assessNews({ title: "Dr. Reddy's bags large order from European buyer", ts: at(5) }, ctx, NOW);
    expect(a.impact).toBe('BULLISH');
    expect(a.reasons.length).toBeGreaterThan(0);
  });
  it('is neutral with no cue, and a stale market round-up that does not name the stock is low relevance', () => {
    const a = assessNews({ title: 'Stocks to watch: Sensex, Nifty set for flat open', ts: at(150) }, ctx, NOW);
    expect(a.impact).toBe('NEUTRAL');
    expect(a.roundup).toBe(true);
    expect(a.relevanceLabel).toBe('LOW');
  });
});

describe('assessNews false positives', () => {
  const ap = { sym: 'ADANIPORTS', name: 'Adani Ports and Special Economic Zone Ltd' };
  it('reads an NCLT approval of a resolution plan as positive, not insolvency', () => {
    const a = assessNews({ title: 'Adani Ports gets NCLT approval for Rs 682 crore Karanja Terminal resolution plan', ts: at(3) }, ap, NOW);
    expect(a.impact).toBe('BULLISH');
    expect(a.reasons).not.toContain('default / insolvency');
  });
  it('still flags an insolvency admission', () => {
    expect(assessNews({ title: 'NCLT admits insolvency plea against Adani Ports unit', ts: at(3) }, ap, NOW).impact).toBe('BEARISH');
  });
  it('does not call a regulatory approval for derivative contracts an order win', () => {
    const a = assessNews({ title: 'BSE secures SEBI approval to launch derivative contracts', ts: at(3) }, { sym: 'BSE', name: 'BSE Ltd' }, NOW);
    expect(a.reasons).not.toContain('order / contract win');
  });
});

describe('newsPulse', () => {
  it('signs by direction and fades with age', () => {
    const fresh = newsPulse([{ score: 2, relevance: 80, roundup: false, ts: at(1) }], NOW);
    const old = newsPulse([{ score: 2, relevance: 80, roundup: false, ts: at(120) }], NOW);
    expect(fresh).toBeGreaterThan(old);
    expect(old).toBeGreaterThan(0);
    expect(newsPulse([{ score: -2, relevance: 80, roundup: false, ts: at(1) }], NOW)).toBeLessThan(0);
  });
});

describe('previous close', () => {
  const row = { close: 110, prevClose: 100, date: '2026-12-04' };
  const q = (ts: number): Quote => ({ key: 'K', ltp: 121, ts } as unknown as Quote);
  it('uses the last snapshot close once a new session has started', () => {
    expect(previousClose(row, NOW)).toBe(110);
    const x = withPrevClose(q(NOW), row);
    expect(x.change).toBeCloseTo(11);
    expect(x.changePct).toBeCloseTo(10);
  });
  it('uses the snapshot prev close on the snapshot day itself, at the weekend and before the open', () => {
    expect(previousClose(row, Date.UTC(2026, 11, 4, 8))).toBe(100);
    expect(previousClose(row, Date.UTC(2026, 11, 6, 8))).toBe(100); // Sunday
    expect(previousClose(row, Date.UTC(2026, 11, 7, 2))).toBe(100); // Monday 07:30 IST
  });
  it('keeps a feed prev close', () => {
    const live = { ...q(NOW), prevClose: 115, change: 6, changePct: 5.2 } as Quote;
    expect(withPrevClose(live, row)).toBe(live);
  });
});
