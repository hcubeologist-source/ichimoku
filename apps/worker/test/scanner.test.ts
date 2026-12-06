import { describe, expect, it } from 'vitest';
import type { SnapshotRow } from '@ichimoku/core';
import { app } from '../src';
import { mergeSnapshot } from '../src/scanner';

const row = (key: string, close = 100): SnapshotRow => ({
  key, sym: key, name: key, ex: 'NSE', close, date: '2026-12-04', prevClose: 99, score: 6, band: 'STRONG_BULLISH', conf: 1, cloud: 'ABOVE',
  kijunPct: 1, atrPct: 2, rvol: 1.3, turnoverCr: 30, liq: 'GOOD', age: 4, moveSince: 3, pos52: 80, rank: 70,
});
const D1 = () => {
  const store = new Map<string, { value: string; updated_at: number }>();
  const stmt = (sql: string) => ({
    bind: (...a: unknown[]) => ({
      first: async () => (sql.startsWith('SELECT') ? store.get(a[0] as string) ?? null : null),
      run: async () => void store.set(a[0] as string, { value: a[1] as string, updated_at: a[2] as number }),
    }),
    first: async () => ({}),
    run: async () => ({}),
  });
  return { prepare: stmt } as unknown as D1Database;
};
const env = (db?: D1Database) => ({ DB: db, INGEST_SECRET: 's3cret', ASSETS: { fetch: async () => new Response('') } }) as never;
const post = (e: never, body: unknown, token = 's3cret') =>
  app.request('https://x.test/api/internal/ingest', { method: 'POST', headers: { authorization: `Bearer ${token}` }, body: JSON.stringify(body) }, e);
const payload = (rows: SnapshotRow[], complete: boolean, asof = Date.parse('2026-12-07T12:00:00Z')) => ({ asof, rows, complete, progress: { done: rows.length, total: 3 }, stats: {} });

describe('snapshot ingest', () => {
  it('rejects wrong or missing secret, bad payloads', async () => {
    const e = env(D1());
    expect((await post(e, payload([row('A')], true), 'nope')).status).toBe(401);
    expect((await post(e, { nope: 1 })).status).toBe(400);
  });
  it('503 with explicit reason before any snapshot exists', async () => {
    const r = await app.request('https://x.test/api/scanner/snapshot', {}, env(D1()));
    expect(r.status).toBe(503);
    expect(await r.json()).toMatchObject({ error: 'no_snapshot' });
    expect((await app.request('https://x.test/api/scanner/snapshot', {}, env())).status).toBe(503);
  });
  it('stores, serves, edge-cacheable, drops malformed rows', async () => {
    const e = env(D1());
    const bad = { key: 'X' } as unknown as SnapshotRow;
    const r = await (await post(e, payload([row('A'), bad], true))).json();
    expect(r).toMatchObject({ ok: true, rows: 1, dropped: 1 });
    const g = await app.request('https://x.test/api/scanner/snapshot', {}, e);
    expect(g.headers.get('cache-control')).toContain('max-age=30');
    expect((await g.json() as { rows: unknown[] }).rows).toHaveLength(1);
  });
  it('partial publishes overlay on existing rows instead of shrinking the scanner', () => {
    const base = { asof: 1, rows: [row('A', 1), row('B', 1)], complete: true, progress: { done: 2, total: 2 }, stats: {} };
    const m = mergeSnapshot(base, { ...base, asof: 2, rows: [row('A', 2)], complete: false });
    expect(m.rows.map((r) => `${r.key}:${r.close}`).sort()).toEqual(['A:2', 'B:1']);
  });
  it('partial publishes keep the previous regime/evidence/plans', () => {
    const base = { asof: 1, rows: [row('A')], complete: true, progress: { done: 1, total: 1 }, stats: {}, regime: { regime: 'RISK_ON' } as never, plans: [{ sym: 'A' }] as never };
    const m = mergeSnapshot(base, { asof: 2, rows: [row('A', 3)], complete: false, progress: { done: 1, total: 2 }, stats: {} });
    expect(m.regime).toEqual(base.regime);
    expect(m.plans).toHaveLength(1);
  });
  it('a complete publish replaces (drops delisted)', () => {
    const base = { asof: 1, rows: [row('A'), row('B')], complete: true, progress: { done: 2, total: 2 }, stats: {} };
    expect(mergeSnapshot(base, { ...base, asof: 2, rows: [row('A')], complete: true }).rows).toHaveLength(1);
  });
});
