import { Hono } from 'hono';
import { istDate, type Evidence, type NewsItem, type RegimeResult, type SnapshotRow, type TradePlan } from '@ichimoku/core';
import { timingSafeEqual } from './crypto';
import type { AppEnv } from './env';

interface Stored {
  asof: number;
  rows: SnapshotRow[];
  complete: boolean;
  progress: { done: number; total: number };
  stats: Record<string, number>;
  regime?: RegimeResult | null;
  evidence?: { pooled: Evidence } | null;
  plans?: TradePlan[];
  news?: (NewsItem & { key: string; sym: string })[];
}

const MAX_BYTES = 1_900_000; // D1 row limit is 2 MB
const KEY = 'snapshot';

const CREATE = 'CREATE TABLE IF NOT EXISTS blobs (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)';

export async function readSnapshot(db: D1Database): Promise<Stored | null> {
  try {
    const r = await db.prepare('SELECT value FROM blobs WHERE key = ?').bind(KEY).first<{ value: string }>();
    return r ? (JSON.parse(r.value) as Stored) : null;
  } catch (e) {
    if (/no such table/i.test(String(e))) return null; // first run, before any ingest: not an error
    throw e;
  }
}

const validRow = (r: unknown): r is SnapshotRow => {
  const x = r as SnapshotRow;
  return !!x && typeof x.key === 'string' && typeof x.sym === 'string' && Number.isFinite(x.close) && Number.isFinite(x.score) && typeof x.band === 'string';
};

/**
 * Partial publishes overlay onto the existing snapshot so un-refreshed names keep yesterday's row (dated, so the UI
 * can show their age). A complete publish replaces everything (drops delisted names).
 * A partial must never clobber a complete snapshot from the same IST day with fewer rows.
 */
export function mergeSnapshot(existing: Stored | null, incoming: Stored): Stored {
  // Regime/evidence/plans arrive only with the final publish: partial publishes keep the previous ones.
  const extras = { regime: incoming.regime ?? existing?.regime, evidence: incoming.evidence ?? existing?.evidence, plans: incoming.plans ?? existing?.plans, news: incoming.news ?? existing?.news };
  if (incoming.complete || !existing) return { ...incoming, ...extras };
  const byKey = new Map(existing.rows.map((r) => [r.key, r]));
  for (const r of incoming.rows) byKey.set(r.key, r);
  const sameDayComplete = existing.complete && istDate(existing.asof) === istDate(incoming.asof);
  return { ...incoming, ...extras, rows: [...byKey.values()], complete: sameDayComplete ? existing.complete : false };
}

export const scanner = new Hono<AppEnv>();

/**
 * The stored blob is already JSON: it is streamed as-is (no parse + re-serialise of ~0.6 MB, which costs most of the
 * free plan's CPU budget) and kept in the edge cache for 30 s, keyed by its write time so a new publish is never hidden.
 */
scanner.get('/snapshot', async (c) => {
  if (!c.env.DB) return c.json({ error: 'no_snapshot', reason: 'database_not_bound' }, 503);
  const headers = { 'content-type': 'application/json; charset=utf-8', 'Cache-Control': 'public, max-age=30, stale-while-revalidate=300' };
  try {
    const meta = await c.env.DB.prepare('SELECT updated_at FROM blobs WHERE key = ?').bind(KEY).first<{ updated_at: number }>();
    if (!meta) return c.json({ error: 'no_snapshot', reason: 'pipeline_not_run' }, 503);
    const store = (globalThis as { caches?: { default?: Cache } }).caches?.default;
    const cacheKey = new Request(`${new URL(c.req.url).origin}/__snapshot/${meta.updated_at}`);
    const hit = store ? await store.match(cacheKey) : undefined;
    if (hit) return new Response(hit.body, { headers: { ...headers, 'x-snapshot-cache': 'hit' } });
    const r = await c.env.DB.prepare('SELECT value FROM blobs WHERE key = ?').bind(KEY).first<{ value: string }>();
    if (!r) return c.json({ error: 'no_snapshot', reason: 'pipeline_not_run' }, 503);
    if (store) c.executionCtx?.waitUntil?.(store.put(cacheKey, new Response(r.value, { headers: { 'content-type': headers['content-type'], 'cache-control': 'max-age=300' } })));
    return new Response(r.value, { headers: { ...headers, 'x-snapshot-cache': 'miss' } });
  } catch (e) {
    if (/no such table/i.test(String(e))) return c.json({ error: 'no_snapshot', reason: 'pipeline_not_run' }, 503);
    return c.json({ error: 'db_error' }, 500);
  }
});

export const internal = new Hono<AppEnv>();

internal.post('/ingest', async (c) => {
  const secret = c.env.INGEST_SECRET;
  const given = (c.req.header('authorization') ?? '').replace(/^Bearer /, '');
  if (!secret || !timingSafeEqual(given, secret)) return c.json({ error: 'unauthorized' }, 401);
  if (!c.env.DB) return c.json({ error: 'database_not_bound' }, 503);
  const body = (await c.req.json().catch(() => null)) as Stored | null;
  if (!body || !Array.isArray(body.rows) || !Number.isFinite(body.asof)) return c.json({ error: 'bad_payload' }, 400);
  const rows = body.rows.filter(validRow);
  const incoming: Stored = { asof: body.asof, rows, complete: !!body.complete, progress: body.progress, stats: body.stats ?? {},
    regime: body.regime ?? undefined, evidence: body.evidence ?? undefined, plans: Array.isArray(body.plans) ? body.plans : undefined,
    news: Array.isArray(body.news) ? body.news.filter((n) => n && typeof n.title === 'string' && typeof n.key === 'string').slice(0, 300) : undefined };
  await c.env.DB.prepare(CREATE).run(); // self-healing: no manual migration needed
  const merged = mergeSnapshot(await readSnapshot(c.env.DB), incoming);
  const value = JSON.stringify(merged);
  if (value.length > MAX_BYTES) return c.json({ error: 'too_large', bytes: value.length }, 413);
  await c.env.DB.prepare('INSERT INTO blobs (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = ?3')
    .bind(KEY, value, Date.now())
    .run();
  // The shared live-quotes feed reads only this list (cheap), never the ~1 MB snapshot.
  await c.env.DB.prepare('INSERT INTO blobs (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = ?3')
    .bind('keys', JSON.stringify(merged.rows.map((r) => r.key)), Date.now())
    .run();
  return c.json({ ok: true, rows: merged.rows.length, dropped: body.rows.length - rows.length, complete: merged.complete });
});
