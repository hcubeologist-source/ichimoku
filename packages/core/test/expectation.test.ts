import { describe, expect, it } from 'vitest';
import type { Trade } from '../src/backtest';
import { addSessions, expectOf, expectationAccuracy } from '../src/expectation';

const t = (date: string, mfePct: number, mfeDay: number, netPct = 0): Trade => ({
  signalDate: date, entryDate: date, entry: 100, stop: 95, exit: 100, reason: 'TIME', days: 10, mfePct, mfeDay, maePct: -2, netPct, rMultiple: 0,
  reached: { 5: mfePct >= 5 ? mfeDay : null, 6: null, 7: null },
});

describe('expectation', () => {
  it('shrinks a short record towards the prior', () => {
    const e = expectOf([t('2026-01-01', 20, 4), t('2026-02-01', 20, 4)], { g: 5, d: 6, p: 0.3 }, 20);
    expect(e.g).toBeCloseTo((20 * 2 + 5 * 20) / 22, 1);
    expect(e.n).toBe(2);
  });
  it('grades out of sample: a stock that keeps running gets a higher expectation and runs further', () => {
    const big = Array.from({ length: 60 }, (_, i) => t(`2025-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + i).padStart(2, '0')}`, 12, 5, 2));
    const small = Array.from({ length: 60 }, (_, i) => t(`2025-${String(1 + (i % 12)).padStart(2, '0')}-${String(1 + i).padStart(2, '0')}`, 2, 3, -1));
    const a = expectationAccuracy(new Map([['A', big], ['B', small]]))!;
    expect(a.n).toBe(36);
    expect(a.topThirdGain).toBeGreaterThan(a.bottomThirdGain);
    expect(a.topThirdNet).toBeGreaterThan(a.bottomThirdNet);
  });
  it('counts trading sessions, skipping weekends', () => {
    expect(addSessions('2026-12-09', 3)).toBe('2026-12-14'); // Wed + 3 → Mon
    expect(addSessions('2026-12-11', 1)).toBe('2026-12-14'); // Fri + 1 → Mon
  });
});
