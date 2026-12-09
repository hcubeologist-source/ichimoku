import { describe, expect, it } from 'vitest';
import { edgeOf } from '../src/edge';
import type { Evidence } from '../src/backtest';

const sum = (n: number, mfe: number) => ({ n, winRate: 0.4, hit: { 5: 0.3 }, medianDaysToT1: 5, expectancyPct: -0.5, profitFactor: 0.9, avgMaePct: -3, avgMfePct: mfe, avgMfeDays: 6 });
const pooled: Evidence = { all: sum(1000, 5), inSample: sum(700, 5), outOfSample: sum(300, 5), sufficient: true };

describe('edgeOf gainPct', () => {
  it('blends the stock run-up with the pooled one by trade count', () => {
    const e = edgeOf({ stockEvidence: { n: 20, hit5: 0.5, expectancyPct: 1, mfePct: 11 } }, pooled);
    expect(e.gainPct).toBeCloseTo(8); // (11*20 + 5*20) / 40
  });
  it('gives the gain a timeline blended the same way', () => {
    const e = edgeOf({ stockEvidence: { n: 20, hit5: 0.5, expectancyPct: 1, mfePct: 11, mfeDays: 4 } }, pooled);
    expect(e.gainDays).toBeCloseTo(5); // (4*20 + 6*20) / 40
  });
  it('is null without the stock run-up history', () => {
    expect(edgeOf({ stockEvidence: { n: 20, hit5: 0.5, expectancyPct: 1 } }, pooled).gainPct).toBeNull();
    expect(edgeOf({ stockEvidence: null }, pooled).gainPct).toBeNull();
  });
});
