import { describe, expect, it } from 'vitest';
import { backtestProfile, buildSnapshotRow, foContracts, foSetup, mirrorCandles, sessionsBetween, shortStopOf, shortTrades, strikeStep, type Candle, type RawInstrument, type SnapshotRow } from '../src';

function series(seed: number, n: number, drift: number): Candle[] {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  let p = 500;
  const out: Candle[] = [];
  const d0 = Date.parse('2023-01-02T00:00:00Z');
  for (let i = 0, day = 0; i < n; day++) {
    const dt = new Date(d0 + day * 86_400_000);
    if (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) continue;
    const o = p;
    p = Math.max(20, p * (1 + (rnd() - 0.5 + drift) * 0.05));
    out.push({ date: dt.toISOString().slice(0, 10), open: o, high: Math.max(o, p) * (1 + rnd() * 0.01), low: Math.min(o, p) * (1 - rnd() * 0.01), close: p, volume: Math.round(1e6 * (0.5 + rnd())) });
    i++;
  }
  return out;
}

const fo = (o: Partial<RawInstrument> & Record<string, unknown>) => ({ segment: 'NSE_FO', instrument_key: `NSE_FO|${Math.random()}`, underlying_key: 'NSE_EQ|INE009A01021', ...o }) as RawInstrument;
const ist = (d: string) => Date.parse(`${d}T18:29:59Z`);

describe('F&O contracts', () => {
  it('reads near and next futures, skips expired, and the near-money strike step ignoring adjusted strikes', () => {
    const strikes = [1114, 1120, 1134, 1140, 1154, 1160, 1180, 1194, 1200, 1214, 1220, 1240, 1260, 1280, 1300];
    const master = [
      fo({ instrument_type: 'FUT', expiry: ist('2026-11-24'), lot_size: 300 }),
      fo({ instrument_type: 'FUT', expiry: ist('2026-12-29'), lot_size: 400 }),
      fo({ instrument_type: 'FUT', expiry: ist('2027-01-25'), lot_size: 500 }),
      ...strikes.map((k) => fo({ instrument_type: 'CE', expiry: ist('2026-12-29'), strike_price: k })),
      fo({ instrument_type: 'FUT', expiry: ist('2026-12-29'), lot_size: 75, underlying_key: 'NSE_INDEX|Nifty 50' }),
    ];
    const m = foContracts(master, '2026-12-10', () => 1228);
    expect(m.size).toBe(1);
    expect(m.get('NSE_EQ|INE009A01021')).toEqual({ lot: 400, exp: '2026-12-29', nlot: 500, nexp: '2027-01-25', step: 20 });
  });

  it('strike step: regular grids and fractional steps', () => {
    expect(strikeStep([90, 92.5, 95, 97.5, 100, 102.5, 105], 98)).toBe(2.5);
    expect(strikeStep([2400, 2450, 2500, 2550, 2600], 2500)).toBe(50);
    expect(strikeStep([100, 137])).toBeNull();
  });
});

describe('short-side history', () => {
  it('mirror swaps high and low and keeps order', () => {
    const c = series(3, 10, 0);
    const m = mirrorCandles(c);
    for (let i = 0; i < c.length; i++) {
      expect(m[i]!.high).toBeGreaterThanOrEqual(m[i]!.low);
      expect(m[i]!.high / m[i]!.low).toBeCloseTo(c[i]!.high / c[i]!.low, 9);
    }
  });

  it('short trades are bearish signals in short terms', () => {
    const c = series(7, 700, -0.04);
    const t = shortTrades(c);
    expect(t.length).toBeGreaterThan(0);
    for (const x of t) {
      expect(x.stop).toBeGreaterThan(x.entry); // stop above entry for a short
      if (x.reached[5] != null) expect(x.mfePct).toBeGreaterThanOrEqual(4.99);
      expect(x.mfePct).toBeLessThan(100);
    }
    // A falling market gives more short than long signals.
    expect(t.length).toBeGreaterThan(backtestProfile(c).length);
  });
});

describe('foSetup', () => {
  const c = series(11, 400, 0.03);
  const row = { ...buildSnapshotRow({ key: 'NSE_EQ|X', symbol: 'X', name: 'X', exchange: 'NSE', series: 'EQ', isin: 'X', tick: 0.05, lot: 1 }, c)! };
  const base: SnapshotRow = { ...row, score: 6, kijunPct: 3, atrPct: 2, close: 1000, date: '2026-12-10', fo: { lot: 400, exp: '2026-12-29', nlot: 500, nexp: '2027-01-25', step: 20 }, exp: { g: 4, d: 3, p: 0.3, n: 20 } };

  it('long: per-lot rupees, ATM call, near month when the move fits before expiry', () => {
    const f = foSetup(base, { price: 1008 })!;
    expect(f.side).toBe('long');
    expect(f.lot).toBe(400);
    expect(f.contractValue).toBe(403_200);
    expect(f.riskPerLot).toBe(Math.round((403_200 * f.risk!) / 100));
    expect(f.rewardPerLot).toBe(Math.round(403_200 * 0.04));
    expect(f.atmStrike).toBe(1000);
    expect(f.optionType).toBe('CE');
    expect(f.expiry).toBe('2026-12-29');
    expect(f.sessionsToExpiry).toBe(sessionsBetween('2026-12-10', '2026-12-29'));
  });

  it('switches to next month (and its lot) when the typical move comes after near expiry', () => {
    const f = foSetup({ ...base, exp: { g: 4, d: 20, p: 0.3, n: 20 } })!;
    expect(f.expiry).toBe('2027-01-25');
    expect(f.lot).toBe(500);
    expect(f.expiryNote).toMatch(/next month/);
  });

  it('short: stop above the price, put, short-side history', () => {
    const s: SnapshotRow = { ...base, score: -6, kijunPct: -3, expS: { g: 5, d: 4, p: 0.35, n: 15 } };
    const f = foSetup(s)!;
    expect(f.side).toBe('short');
    expect(f.stop!).toBeGreaterThan(1000);
    expect(f.optionType).toBe('PE');
    expect(f.upside).toBe(5);
    expect(f.rr).toBeCloseTo(5 / f.risk!, 2);
    expect(shortStopOf(s)!.pct).toBe(f.risk);
  });

  it('no setup without F&O or a direction', () => {
    expect(foSetup({ ...base, fo: undefined })).toBeNull();
    expect(foSetup({ ...base, score: 1 })).toBeNull();
  });
});
