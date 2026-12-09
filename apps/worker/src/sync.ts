import { Hono } from 'hono';
import type { AppEnv } from './env';

/**
 * Personal state sync (watchlist, when each stock was added, alert preferences) so it survives a new browser,
 * another device, cleared storage, or landing on a different host after the Upstox login.
 * There are no user accounts: the browser makes a random 144-bit sync code and keeps it. The server stores the
 * state under SHA-256 of that code, so the database never holds the code itself. Anyone with the code can read and
 * replace that one state blob, nothing else. Writes are size-capped and need the same-origin CSRF header.
 */
const ID_RE = /^[A-Za-z0-9_-]{24,64}$/;
const MAX_BYTES = 48_000;
const CREATE = 'CREATE TABLE IF NOT EXISTS blobs (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)';

async function keyOf(id: string) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id)));
  return 'u:' + [...h].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const hits = new Map<string, number[]>();
function limited(ip: string, now: number, max = 30, windowMs = 60_000) {
  const arr = (hits.get(ip) ?? []).filter((t) => t > now - windowMs);
  arr.push(now);
  hits.set(ip, arr);
  if (hits.size > 5000) hits.clear();
  return arr.length > max;
}

export const sync = new Hono<AppEnv>();

sync.get('/:id', async (c) => {
  const id = c.req.param('id');
  if (!ID_RE.test(id)) return c.json({ error: 'bad_id' }, 400);
  if (!c.env.DB) return c.json({ error: 'database_not_bound' }, 503);
  try {
    const r = await c.env.DB.prepare('SELECT value, updated_at FROM blobs WHERE key = ?').bind(await keyOf(id)).first<{ value: string; updated_at: number }>();
    if (!r) return c.json({ state: null });
    return c.json({ state: JSON.parse(r.value) as unknown, savedAt: r.updated_at });
  } catch (e) {
    if (/no such table/i.test(String(e))) return c.json({ state: null });
    return c.json({ error: 'db_error' }, 500);
  }
});

sync.put('/:id', async (c) => {
  const id = c.req.param('id');
  if (!ID_RE.test(id)) return c.json({ error: 'bad_id' }, 400);
  const origin = c.req.header('origin');
  if (!origin || origin !== new URL(c.req.url).origin || c.req.header('x-requested-with') !== 'ichimoku') return c.json({ error: 'csrf' }, 403);
  if (limited(c.req.header('cf-connecting-ip') ?? 'local', Date.now())) return c.json({ error: 'rate_limited', retryAfterSec: 30 }, 429);
  if (!c.env.DB) return c.json({ error: 'database_not_bound' }, 503);
  const text = await c.req.text();
  if (text.length > MAX_BYTES) return c.json({ error: 'too_large' }, 413);
  let body: { updatedAt?: unknown; watchlist?: unknown };
  try {
    body = JSON.parse(text) as typeof body;
  } catch {
    return c.json({ error: 'bad_payload' }, 400);
  }
  if (!body || !Number.isFinite(body.updatedAt) || !Array.isArray(body.watchlist) || !body.watchlist.every((k) => typeof k === 'string' && k.length < 60))
    return c.json({ error: 'bad_payload' }, 400);
  await c.env.DB.prepare(CREATE).run();
  const now = Date.now();
  await c.env.DB.prepare('INSERT INTO blobs (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = ?3')
    .bind(await keyOf(id), text, now)
    .run();
  return c.json({ ok: true, savedAt: now });
});
