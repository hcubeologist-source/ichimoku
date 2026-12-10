import { describe, expect, it } from 'vitest';
import { analyse, liveState } from '../src/ichimoku';
import { completedBars } from '../src/time';
import { liveLevels, liveScore } from '../src/livescore';
import type { Candle } from '../src/types';

function walk(seed: number, n: number): Candle[] {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  let p = 100;
  const out: Candle[] = [];
  for (let i = 0; i < n; i++) {
    const o = p;
    p = Math.max(5, p * (1 + (rnd() - 0.48) * 0.05));
    const h = Math.max(o, p) * (1 + rnd() * 0.02);
    const l = Math.min(o, p) * (1 - rnd() * 0.02);
    out.push({ date: `2026-01-${String(i).padStart(3, '0')}`, open: o, high: h, low: l, close: p, volume: Math.round(1e5 * (0.5 + rnd())) });
  }
  return out;
}

describe('liveScore', () => {
  it('matches liveState computed from full candles', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const all = walk(seed, 140);
      const done = all.slice(0, -1);
      const t = all.at(-1)!;
      const lv = liveLevels(done)!;
      const q = { ltp: t.close, high: t.high, low: t.low, volume: t.volume };
      const full = liveState(done, { date: '2026-12-31', ltp: t.close, high: t.high, low: t.low, open: t.open, volume: t.volume })!;
      // Levels are rounded to paise; allow the same tiny slack the UI shows.
      const fast = liveScore({ ...lv, ca: lv.ca, cb: lv.cb }, q, q.volume / lv.v20);
      expect(fast.score, `seed ${seed}`).toBe(full.score);
    }
  });
  it('at the close equals the full candle analysis of that day (one score everywhere)', () => {
    for (let seed = 1; seed <= 40; seed++) {
      const all = walk(seed, 140);
      const t = all.at(-1)!;
      const lv = liveLevels(all.slice(0, -1))!;
      const live = liveScore(lv, { ltp: t.close, high: t.high, low: t.low }, t.volume / lv.v20);
      expect(live.score, `seed ${seed}`).toBe(analyse(all).last!.score);
    }
  });
  it('a payload fetched mid-session keeps its unfinished bar out, even read after the close', () => {
    const c = walk(5, 10).map((x, i) => ({ ...x, date: `2026-12-${String(i + 1).padStart(2, '0')}` }));
    const afterClose = Date.parse('2026-12-10T12:00:00Z'); // 17:30 IST on the last bar's day
    expect(completedBars({ candles: c, partialLast: true }, afterClose)).toHaveLength(9);
    expect(completedBars({ candles: c, partialLast: false }, afterClose)).toHaveLength(10);
  });
  it('needs enough history', () => {
    expect(liveLevels(walk(3, 60))).toBeNull();
  });
});
