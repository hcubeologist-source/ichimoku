import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { auth, resolveToken } from './auth';
import type { AppEnv, Env } from './env';
import { market } from './market';
import { internal, readMeta, scanner } from './scanner';
import { sync } from './sync';
import { push, pushInternal } from './push';
import { mcp } from './mcp';

export type { Env };

export const app = new Hono<AppEnv>();

app.use(
  '*',
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", 'https://static.cloudflareinsights.com'],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:'],
      // Browser connects straight to Upstox's feed with the single-use URL issued by /api/market/feed-url.
      connectSrc: ["'self'", 'wss://*.upstox.com', 'https://cloudflareinsights.com'],
      frameAncestors: ["'none'"],
    },
  }),
);

// Market data must never be cached by the browser, service worker or CDN.
app.use('/api/*', async (c, next) => {
  await next();
  // Routes may opt in to caching explicitly (the EOD snapshot does); everything else is no-store.
  if (!c.res.headers.has('Cache-Control')) c.header('Cache-Control', 'no-store');
});

app.route('/api/auth', auth);
app.route('/api/market', market);
app.route('/api/scanner', scanner);
app.route('/api/internal', internal);
app.route('/api/sync', sync);
app.route('/api/push', push);
app.route('/api/internal/push', pushInternal);
app.route('/api/mcp', mcp);

async function snapshotAsOf(db?: D1Database): Promise<number | null> {
  if (!db) return null;
  try {
    return (await db.prepare('SELECT updated_at FROM blobs WHERE key = ?').bind('snapshot').first<{ updated_at: number }>())?.updated_at ?? null;
  } catch {
    return null;
  }
}

app.get('/api/health', async (c) => {
  let d1: 'ok' | 'error' | 'unbound' = 'unbound';
  if (c.env.DB) {
    try {
      await c.env.DB.prepare('select 1').first();
      d1 = 'ok';
    } catch {
      d1 = 'error';
    }
  }
  const t = await resolveToken(c);
  const meta = await readMeta(c.env.DB);
  return c.json({
    ok: d1 !== 'error',
    mode: t.source === 'none' ? 'demo' : 'live',
    d1,
    token: { source: t.source, expiresAt: t.expiresAt },
    // Filled in by phase 4: universe age, snapshot age, last cron/pipeline success.
    universeAgeHours: null,
    snapshotAsOf: await snapshotAsOf(c.env.DB),
    // Session the stored scores are from, and whether the last publish was complete (the pipeline's guard reads these).
    snapshotDate: meta?.date ?? null,
    snapshotComplete: meta?.complete ?? null,
    snapshotRows: meta?.rows ?? null,
    time: new Date().toISOString(),
  });
});

app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

// Everything else is the SPA from static assets.
app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw));

export default {
  fetch: app.fetch,
  async scheduled(_event: ScheduledController, _env: Env, _ctx: ExecutionContext) {},
} satisfies ExportedHandler<Env>;
