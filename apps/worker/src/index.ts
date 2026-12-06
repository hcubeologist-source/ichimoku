import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';

export interface Env {
  ASSETS: Fetcher;
  DB?: D1Database;
  CACHE?: KVNamespace;
  UPSTOX_API_KEY?: string;
  UPSTOX_API_SECRET?: string;
  UPSTOX_ANALYTICS_TOKEN?: string;
  TOKEN_ENCRYPTION_KEY?: string;
}

const app = new Hono<{ Bindings: Env }>();

app.use(
  '*',
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", 'data:'],
      connectSrc: ["'self'", 'wss://api.upstox.com', 'https://api.upstox.com'],
      frameAncestors: ["'none'"],
    },
  }),
);

// Market data and anything under /api must never be cached by the browser, SW or CDN.
app.use('/api/*', async (c, next) => {
  await next();
  c.header('Cache-Control', 'no-store');
});

app.get('/api/health', async (c) => {
  const upstoxConfigured = !!(c.env.UPSTOX_API_KEY && c.env.UPSTOX_API_SECRET) || !!c.env.UPSTOX_ANALYTICS_TOKEN;
  let d1: 'ok' | 'error' | 'unbound' = 'unbound';
  if (c.env.DB) {
    try {
      await c.env.DB.prepare('select 1').first();
      d1 = 'ok';
    } catch {
      d1 = 'error';
    }
  }
  return c.json({
    ok: d1 !== 'error',
    mode: upstoxConfigured ? 'live' : 'demo',
    d1,
    // Filled in by later phases: token validity, feed authorisation, universe age, last cron success.
    upstox: { configured: upstoxConfigured, tokenValid: null, feedAuthorised: null },
    universeAgeHours: null,
    lastCronSuccess: null,
    time: new Date().toISOString(),
  });
});

app.all('/api/*', (c) => c.json({ error: 'not_found' }, 404));

// Everything else is the SPA, served from static assets (wrangler `assets` with SPA fallback).
app.all('*', (c) => c.env.ASSETS.fetch(c.req.raw));

export default {
  fetch: app.fetch,
  // Cron handlers are added in phase 4 (EOD refresh, calendar, nightly evidence).
  async scheduled(_event: ScheduledController, _env: Env, _ctx: ExecutionContext) {},
} satisfies ExportedHandler<Env>;
