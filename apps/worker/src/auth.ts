import { Hono } from 'hono';
import type { Context } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { nextTokenExpiry } from '@ichimoku/upstox';
import { randomState, seal, timingSafeEqual, unseal } from './crypto';
import type { AppEnv, Env } from './env';

const SESSION = 'ich_s';
const STATE = 'ich_state';
const AUTHORIZE = 'https://api.upstox.com/v2/login/authorization/dialog';
const TOKEN_URL = 'https://api.upstox.com/v2/login/authorization/token';

interface Session {
  t: string; // OAuth access token. Never sent to client JS, never logged.
  exp: number; // epoch ms (03:30 IST rule)
}

export type TokenSource = 'oauth' | 'analytics' | 'none';
export interface ResolvedToken {
  token: string | null;
  source: TokenSource;
  expiresAt: number | null;
}

/** Prefer the user's daily OAuth token (needed for portfolio/orders); fall back to the 1-year read-only Analytics Token. */
export async function resolveToken(c: Context<AppEnv>, now = Date.now()): Promise<ResolvedToken> {
  const env = c.env;
  const sealed = getCookie(c, SESSION);
  if (sealed && env.TOKEN_ENCRYPTION_KEY) {
    const s = await unseal<Session>(env.TOKEN_ENCRYPTION_KEY, sealed);
    if (s && s.exp > now) return { token: s.t, source: 'oauth', expiresAt: s.exp };
  }
  if (env.UPSTOX_ANALYTICS_TOKEN) return { token: env.UPSTOX_ANALYTICS_TOKEN, source: 'analytics', expiresAt: null };
  return { token: null, source: 'none', expiresAt: null };
}

// Pasted secrets often carry stray spaces/newlines, which Upstox reports as UDAPI100068; always trim.
const clean = (v?: string) => v?.trim() || undefined;
const redirectUri = (c: Context<AppEnv>) => clean(c.env.UPSTOX_REDIRECT_URI) ?? `${new URL(c.req.url).origin}/api/auth/callback`;
const secure = (c: Context<AppEnv>) => new URL(c.req.url).protocol === 'https:';

// Best-effort per-isolate limiter for auth routes (free plan has no Rate Limiting binding guarantees).
const hits = new Map<string, number[]>();
function limited(ip: string, now: number, max = 10, windowMs = 60_000) {
  const arr = (hits.get(ip) ?? []).filter((t) => t > now - windowMs);
  arr.push(now);
  hits.set(ip, arr);
  return arr.length > max;
}

/** CSRF for mutating routes: same-origin Origin header plus a custom header a cross-site form cannot send. */
export function csrfOk(c: Context<AppEnv>): boolean {
  const origin = c.req.header('origin');
  return !!origin && origin === new URL(c.req.url).origin && c.req.header('x-requested-with') === 'ichimoku';
}

export const auth = new Hono<AppEnv>();

// Only the routes that start or finish a login are brute-force targets. /status is a cheap read the UI polls
// (twice per page, plus on every navigation), and limiting it returned 429 to normal browsing.
const limitedPaths = ['/login', '/callback', '/logout'];
auth.use('*', async (c, next) => {
  if (!limitedPaths.some((p) => c.req.path.endsWith(p))) return next();
  const ip = c.req.header('cf-connecting-ip') ?? 'local';
  if (limited(ip, Date.now())) return c.json({ error: 'rate_limited' }, 429);
  await next();
});

auth.get('/login', (c) => {
  const env: Env = c.env;
  const apiKey = clean(env.UPSTOX_API_KEY);
  if (!apiKey || !clean(env.UPSTOX_API_SECRET)) return c.json({ error: 'not_configured' }, 503);
  const state = randomState();
  setCookie(c, STATE, state, { httpOnly: true, secure: secure(c), sameSite: 'Lax', path: '/api/auth', maxAge: 600 });
  const u = new URL(AUTHORIZE);
  u.searchParams.set('client_id', apiKey);
  u.searchParams.set('redirect_uri', redirectUri(c));
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('state', state);
  return c.redirect(u.toString(), 302);
});

auth.get('/callback', async (c) => {
  const env: Env = c.env;
  const code = c.req.query('code');
  const state = c.req.query('state');
  const expected = getCookie(c, STATE);
  deleteCookie(c, STATE, { path: '/api/auth' });
  if (!code || !state || !expected || !timingSafeEqual(state, expected)) return c.json({ error: 'invalid_state' }, 400);
  if (!env.UPSTOX_API_KEY || !env.UPSTOX_API_SECRET || !env.TOKEN_ENCRYPTION_KEY) return c.json({ error: 'not_configured' }, 503);

  const res = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: new URLSearchParams({
      code,
      client_id: clean(env.UPSTOX_API_KEY)!,
      client_secret: clean(env.UPSTOX_API_SECRET)!,
      redirect_uri: redirectUri(c),
      grant_type: 'authorization_code',
    }),
    signal: AbortSignal.timeout(8000),
  }).catch(() => null);
  if (!res || !res.ok) return c.json({ error: 'token_exchange_failed', status: res?.status ?? 0 }, 502);
  const body = (await res.json()) as { access_token?: string };
  if (!body.access_token) return c.json({ error: 'token_exchange_failed' }, 502);

  const exp = nextTokenExpiry(Date.now());
  const sealed = await seal(env.TOKEN_ENCRYPTION_KEY, { t: body.access_token, exp } satisfies Session);
  setCookie(c, SESSION, sealed, {
    httpOnly: true,
    secure: secure(c),
    sameSite: 'Lax',
    path: '/',
    maxAge: Math.max(60, Math.floor((exp - Date.now()) / 1000)),
  });
  return c.redirect('/', 302);
});

auth.get('/status', async (c) => {
  const r = await resolveToken(c);
  return c.json({
    connected: r.source !== 'none',
    source: r.source,
    expiresAt: r.expiresAt,
    // Non-secret: lets you compare exactly what is sent with what the Upstox app has registered (UDAPI100068).
    redirectUri: redirectUri(c),
    clientIdHint: clean(c.env.UPSTOX_API_KEY) ? `${clean(c.env.UPSTOX_API_KEY)!.slice(0, 4)}… (${clean(c.env.UPSTOX_API_KEY)!.length} chars)` : null,
    oauthConfigured: !!(c.env.UPSTOX_API_KEY && c.env.UPSTOX_API_SECRET && c.env.TOKEN_ENCRYPTION_KEY),
    // When an OAuth login has lapsed we say so, instead of silently looking connected.
    needsReconnect: r.source !== 'oauth' && !!getCookie(c, SESSION),
  });
});

auth.post('/logout', (c) => {
  if (!csrfOk(c)) return c.json({ error: 'csrf' }, 403);
  deleteCookie(c, SESSION, { path: '/' });
  return c.json({ ok: true });
});
