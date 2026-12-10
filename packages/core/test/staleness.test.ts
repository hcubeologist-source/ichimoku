import { describe, expect, it } from 'vitest';
import { expectedSession, snapshotStaleness } from '../src';

const ist = (y: number, m: number, d: number, h: number, min = 0) => Date.UTC(y, m - 1, d, h - 5, min - 30);

describe('which session the snapshot should hold', () => {
  it('weekday evening after 17:45 IST: today', () => expect(expectedSession(ist(2026, 12, 10, 18))).toBe('2026-12-10'));
  it('weekday before the run is due: the previous trading day', () => expect(expectedSession(ist(2026, 12, 10, 12))).toBe('2026-12-09'));
  it('Monday morning: Friday', () => expect(expectedSession(ist(2026, 12, 14, 9))).toBe('2026-12-11'));
  it('Saturday: Friday', () => expect(expectedSession(ist(2026, 12, 12, 11))).toBe('2026-12-11'));
  it('skips an exchange holiday', () => expect(expectedSession(ist(2026, 12, 11, 20), new Set(['2026-12-11']))).toBe('2026-12-10'));
});

describe('snapshot staleness', () => {
  it('the 9 Dec snapshot at 00:10 IST on 11 Dec is stale (10 Dec is missing)', () => {
    expect(snapshotStaleness('2026-12-09', ist(2026, 12, 11, 0, 10)).stale).toBe(true);
  });
  it('is fresh once it holds the expected session', () => {
    expect(snapshotStaleness('2026-12-10', ist(2026, 12, 11, 0, 10)).stale).toBe(false);
  });
  it('is not stale in the evening before the run is due', () => {
    expect(snapshotStaleness('2026-12-09', ist(2026, 12, 10, 17, 0)).stale).toBe(false);
  });
  it('an unknown holiday is covered by the provider session', () => {
    expect(snapshotStaleness('2026-12-10', ist(2026, 12, 12, 11), { quoteSession: '2026-12-10' }).stale).toBe(false);
  });
  it('no snapshot at all is stale', () => expect(snapshotStaleness(null, ist(2026, 12, 11, 12)).stale).toBe(true));
});
