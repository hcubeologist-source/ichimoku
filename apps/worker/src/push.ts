import { Hono } from 'hono';
import type { Context } from 'hono';
import { timingSafeEqual } from './crypto';
import type { AppEnv } from './env';

/**
 * Push subscriptions for alerts while the browser is closed.
 * The browser registers its push subscription under its sync code (same code as the watchlist sync). The record sits
 * at `p:<sha256(code)>` next to the synced state at `u:<sha256(code)>`, so the scheduled job can pair them without the
 * database ever holding the code. Sending happens in the GitHub Actions alert job (it holds the VAPID private key);
 * this worker only stores subscriptions and hands them to that job behind INGEST_SECRET.
 */
const ID_RE = /^[A-Za-z0-9_-]{24,64}$/;
const CREATE = 'CREATE TABLE IF NOT EXISTS blobs (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)';
const MAX_SUBSCRIBERS = 200;

export interface PushRecord {
  subscription: { endpoint: string; keys: { p256dh: string; auth: string } };
  createdAt: number;
  /** Alert ids already pushed, with when (the job prunes old ones). */
  fired: Record<string, number>;
  /** Plan verdicts at the last snapshot the job saw, to detect buy-setup changes. */
  verdicts: Record<string, string> | null;
  verdictDate: string;
}

async function hash(id: string) {
  const h = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(id)));
  return [...h].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function validSubscription(x: unknown): x is PushRecord['subscription'] {
  const s = x as PushRecord['subscription'];
  return !!s && typeof s.endpoint === 'string' && /^https:\/\//.test(s.endpoint) && s.endpoint.length < 1000 && !!s.keys
    && typeof s.keys.p256dh === 'string' && typeof s.keys.auth === 'string' && s.keys.p256dh.length < 200 && s.keys.auth.length < 100;
}

const csrfOk = (c: Context<AppEnv>) => {
  const origin = c.req.header('origin');
  return !!origin && origin === new URL(c.req.url).origin && c.req.header('x-requested-with') === 'ichimoku';
};
const secretOk = (c: Context<AppEnv>) => {
  const s = c.env.INGEST_SECRET;
  return !!s && timingSafeEqual((c.req.header('authorization') ?? '').replace(/^Bearer /, ''), s);
};

async function readJson<T>(db: D1Database, key: string): Promise<T | null> {
  try {
    const r = await db.prepare('SELECT value FROM blobs WHERE key = ?').bind(key).first<{ value: string }>();
    return r ? (JSON.parse(r.value) as T) : null;
  } catch (e) {
    if (/no such table/i.test(String(e))) return null;
    throw e;
  }
}
const write = (db: D1Database, key: string, value: unknown) =>
  db.prepare('INSERT INTO blobs (key, value, updated_at) VALUES (?1, ?2, ?3) ON CONFLICT(key) DO UPDATE SET value = ?2, updated_at = ?3').bind(key, JSON.stringify(value), Date.now()).run();

export const push = new Hono<AppEnv>();

/** VAPID public key for `pushManager.subscribe`; null when push is not configured on this deployment. */
push.get('/key', (c) => c.json({ publicKey: c.env.VAPID_PUBLIC_KEY?.trim() || null }));

push.get('/:id', async (c) => {
  const id = c.req.param('id');
  if (!ID_RE.test(id)) return c.json({ error: 'bad_id' }, 400);
  if (!c.env.DB) return c.json({ subscribed: false });
  const r = await readJson<PushRecord>(c.env.DB, 'p:' + (await hash(id)));
  return c.json({ subscribed: !!r, endpoint: r?.subscription.endpoint ?? null });
});

push.put('/:id', async (c) => {
  const id = c.req.param('id');
  if (!ID_RE.test(id)) return c.json({ error: 'bad_id' }, 400);
  if (!csrfOk(c)) return c.json({ error: 'csrf' }, 403);
  if (!c.env.DB) return c.json({ error: 'database_not_bound' }, 503);
  const body = (await c.req.json().catch(() => null)) as { subscription?: unknown } | null;
  if (!body || !validSubscription(body.subscription)) return c.json({ error: 'bad_subscription' }, 400);
  await c.env.DB.prepare(CREATE).run();
  const count = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM blobs WHERE key LIKE 'p:%'").first<{ n: number }>();
  const key = 'p:' + (await hash(id));
  const prev = await readJson<PushRecord>(c.env.DB, key);
  if (!prev && (count?.n ?? 0) >= MAX_SUBSCRIBERS) return c.json({ error: 'too_many_subscribers' }, 429);
  const rec: PushRecord = {
    subscription: body.subscription,
    createdAt: prev?.createdAt ?? Date.now(),
    fired: prev?.fired ?? {},
    verdicts: prev?.verdicts ?? null,
    verdictDate: prev?.verdictDate ?? '',
  };
  await write(c.env.DB, key, rec);
  return c.json({ ok: true });
});

push.delete('/:id', async (c) => {
  const id = c.req.param('id');
  if (!ID_RE.test(id)) return c.json({ error: 'bad_id' }, 400);
  if (!csrfOk(c)) return c.json({ error: 'csrf' }, 403);
  if (!c.env.DB) return c.json({ ok: true });
  await c.env.DB.prepare('DELETE FROM blobs WHERE key = ?').bind('p:' + (await hash(id))).run().catch(() => null);
  return c.json({ ok: true });
});

/** For the alert job: every subscription with its owner's synced watchlist and prefs. */
export const pushInternal = new Hono<AppEnv>();

pushInternal.get('/subscribers', async (c) => {
  if (!secretOk(c)) return c.json({ error: 'unauthorized' }, 401);
  if (!c.env.DB) return c.json({ subscribers: [] });
  try {
    const subs = await c.env.DB.prepare("SELECT key, value FROM blobs WHERE key LIKE 'p:%' LIMIT ?").bind(MAX_SUBSCRIBERS).all<{ key: string; value: string }>();
    const out = [];
    for (const r of subs.results ?? []) {
      const id = r.key.slice(2);
      const state = await readJson<unknown>(c.env.DB, 'u:' + id);
      out.push({ id, ...(JSON.parse(r.value) as PushRecord), state });
    }
    return c.json({ subscribers: out });
  } catch (e) {
    if (/no such table/i.test(String(e))) return c.json({ subscribers: [] });
    return c.json({ error: 'db_error' }, 500);
  }
});

/** The job reports what it sent (dedupe ids, verdicts) and which subscriptions the push service says are gone. */
pushInternal.post('/report', async (c) => {
  if (!secretOk(c)) return c.json({ error: 'unauthorized' }, 401);
  if (!c.env.DB) return c.json({ error: 'database_not_bound' }, 503);
  const body = (await c.req.json().catch(() => null)) as { updates?: { id: string; fired: Record<string, number>; verdicts?: Record<string, string> | null; verdictDate?: string }[]; remove?: string[] } | null;
  if (!body) return c.json({ error: 'bad_payload' }, 400);
  const hex = /^[0-9a-f]{64}$/;
  let updated = 0;
  for (const u of body.updates ?? []) {
    if (!hex.test(u.id) || typeof u.fired !== 'object') continue;
    const key = 'p:' + u.id;
    const prev = await readJson<PushRecord>(c.env.DB, key);
    if (!prev) continue;
    await write(c.env.DB, key, { ...prev, fired: u.fired, verdicts: u.verdicts === undefined ? prev.verdicts : u.verdicts, verdictDate: u.verdictDate ?? prev.verdictDate });
    updated++;
  }
  let removed = 0;
  for (const id of body.remove ?? []) {
    if (!hex.test(id)) continue;
    await c.env.DB.prepare('DELETE FROM blobs WHERE key = ?').bind('p:' + id).run();
    removed++;
  }
  return c.json({ ok: true, updated, removed });
});
