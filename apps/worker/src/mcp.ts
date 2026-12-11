/**
 * Remote MCP endpoint (Streamable HTTP, stateless JSON responses): https://<site>/api/mcp
 * Add it as a custom connector in Claude (claude.ai / Desktop / mobile), ChatGPT, Cursor and other MCP clients.
 * Read-only and serves the same public data as /api/scanner/snapshot, so it needs no login.
 */
import { Hono } from 'hono';
import { handleBody, serverInfoFor, type Account, type DataSource, type Snapshot } from '@ichimoku/mcp';
import { completedBars, type Candle, type EventCheck, type NewsItem, type OptionChain, type Quote } from '@ichimoku/core';
import type { AppEnv } from './env';
import { allQuotes, expandAll, market } from './market';
import { readSnapshot } from './scanner';

/** Parsing the ~1 MB snapshot costs real CPU: keep the parsed copy per isolate until a new one is published. */
let parsed: { updatedAt: number; data: Snapshot } | null = null;

export const mcp = new Hono<AppEnv>();

/** Supabase holds the people's data. The key is the public (publishable) one: the lookup below is a function that only answers for a valid personal key. */
const SUPABASE_URL = 'https://rqdpsnheptkbuixddcgx.supabase.co';
const SUPABASE_KEY = 'sb_publishable_A3Prreb6T8PDNCaI7VkVKA_BGcLQUVv';

/** One person's trades, watchlist and alert settings for a personal key (Settings, AI assistants), or null for an unknown or revoked key. */
async function fetchAccount(token: string): Promise<Account | null> {
  if (!/^ichi_[0-9a-f]{48}$/.test(token)) return null;
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/rpc/mcp_account`, {
      method: 'POST',
      headers: { apikey: SUPABASE_KEY, 'content-type': 'application/json' },
      body: JSON.stringify({ p_token: token }),
    });
    if (!r.ok) return null;
    return (await r.json()) as Account | null;
  } catch {
    return null;
  }
}

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, accept, authorization, mcp-session-id, mcp-protocol-version',
  'Access-Control-Expose-Headers': 'mcp-session-id, link',
};

mcp.options('/', (c) => c.body(null, 204, CORS));
mcp.options('/k/:key', (c) => c.body(null, 204, CORS));
/**
 * GET. An MCP client asking for the server-initiated SSE stream (Accept: text/event-stream) gets 405: this server
 * never pushes, and the Streamable HTTP spec allows 405 for exactly that. Anything else (a browser, a connector UI or
 * favicon service looking at the URL) gets a small page or JSON naming the server and its icons, so it shows the
 * Ichimoku logo rather than the parent domain's.
 */
mcp.on('GET', ['/', '/k/:key'], (c) => {
  const origin = new URL(c.req.url).origin;
  const info = serverInfoFor(origin);
  const accept = c.req.header('accept') ?? '';
  const link = info.icons.filter((i) => i.mimeType === 'image/png').map((i) => `<${i.src}>; rel="icon"; type="${i.mimeType}"; sizes="${i.sizes.join(' ')}"`).join(', ');
  const headers = { ...CORS, Allow: 'GET, POST, OPTIONS', Link: link };
  if (accept.includes('text/event-stream')) {
    return c.json({ error: 'No server-initiated stream: use POST with JSON-RPC (MCP Streamable HTTP).', name: info.name }, 405, { ...headers, Allow: 'POST, OPTIONS' });
  }
  if (accept.includes('text/html')) {
    const esc = (x: string) => x.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
    const icons = info.icons.map((i) => `<link rel="icon" href="${esc(i.src)}" type="${i.mimeType}" sizes="${i.sizes.join(' ')}">`).join('');
    const html =
      `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">` +
      `<title>${esc(info.title)} - MCP server</title>${icons}<link rel="shortcut icon" href="${esc(origin)}/favicon.ico">` +
      `<link rel="apple-touch-icon" href="${esc(origin)}/apple-touch-icon.png"><meta property="og:image" content="${esc(origin)}/icon-512.png"></head>` +
      `<body style="font-family:system-ui,sans-serif;max-width:40rem;margin:3rem auto;padding:0 1rem;background:#0b0b0f;color:#e8e8ee">` +
      `<p><img src="${esc(origin)}/icon-192.png" alt="" width="64" height="64"></p><h1>${esc(info.title)}</h1>` +
      `<p>${esc(info.description)}</p><p>This is an MCP endpoint (Streamable HTTP, POST JSON-RPC). Add <code>${esc(origin)}/api/mcp</code> as a custom connector in Claude, ChatGPT or Cursor.</p>` +
      `<p><a style="color:#9ecbff" href="${esc(origin)}">Open the web app</a></p></body></html>`;
    return c.html(html, 200, headers);
  }
  return c.json({ name: info.name, title: info.title, version: info.version, description: info.description, websiteUrl: info.websiteUrl, icons: info.icons, transport: 'streamable-http', usage: 'POST JSON-RPC 2.0 messages to this URL' }, 200, headers);
});

mcp.on('POST', ['/', '/k/:key'], async (c) => {
  const db = c.env.DB;
  // A personal key signs this connection in to one person: in the URL path (for connectors that only take a URL), as a
  // Bearer token, or as ?key=. Without one the connection is the public, anonymous scanner.
  const token = c.req.param('key') ?? /^Bearer (ichi_[0-9a-f]+)$/i.exec(c.req.header('authorization') ?? '')?.[1] ?? c.req.query('key');
  let acct: Promise<Account | null> | undefined;
  const origin = new URL(c.req.url).origin;
  const sub = (path: string) => market.fetch(new Request(`${origin}${path}`), c.env, c.executionCtx);
  const ds: DataSource = {
    siteUrl: new URL(c.req.url).origin,
    account: token ? () => (acct ??= fetchAccount(token)) : undefined,
    async snapshot() {
      if (!db) throw new Error('database not bound');
      const meta = await db.prepare('SELECT updated_at FROM blobs WHERE key = ?').bind('snapshot').first<{ updated_at: number }>();
      if (!meta) throw new Error('no snapshot published yet');
      if (parsed?.updatedAt === meta.updated_at) return parsed.data;
      const data = await readSnapshot(db);
      if (!data) throw new Error('no snapshot published yet');
      parsed = { updatedAt: meta.updated_at, data: data as Snapshot };
      return parsed.data;
    },
    sourceName: 'Upstox (via ichimoku.hcubist.com worker): live quotes, daily candles, corporate actions; daily snapshot from the pipeline',
    // Through the market routes themselves: same edge cache, rate-limit protection and stale fallback as the web app.
    // The shared all-quotes feed (one cached upstream read for everyone); a direct call only for keys outside it.
    async quotes(keys) {
      const a = await allQuotes(c);
      const all = a ? new Map(expandAll(a).map((q) => [q.key, q])) : new Map<string, Quote>();
      const out = keys.map((k) => all.get(k)).filter((q): q is Quote => !!q);
      const missing = keys.filter((k) => !all.has(k)).slice(0, 100);
      if (missing.length) {
        const r = await sub(`/quotes?keys=${encodeURIComponent(missing.join(','))}`);
        if (r.ok) out.push(...(((await r.json()) as { quotes?: Quote[] }).quotes ?? []));
        else if (!out.length) throw new Error(`quotes HTTP ${r.status}`);
      }
      return { quotes: out, stale: !!a?.stale };
    },
    async optionChain(key, expiry) {
      const r = await sub(`/chain/${encodeURIComponent(key)}?expiry=${expiry}`);
      if (!r.ok) throw new Error(`option chain HTTP ${r.status}`);
      return (await r.json()) as OptionChain;
    },
    async candles(key, days) {
      const r = await sub(`/candles/${encodeURIComponent(key)}?days=${days}`);
      if (!r.ok) throw new Error(`candles HTTP ${r.status}`);
      // Completed bars only, judged when the candles were fetched (see completedBars).
      return completedBars({ candles: [], ...((await r.json()) as { candles?: Candle[]; partialLast?: boolean }) }, Date.now());
    },
    async events(key) {
      const r = await sub(`/events/${encodeURIComponent(key)}`);
      if (!r.ok) throw new Error(`events HTTP ${r.status}`);
      return (await r.json()) as EventCheck;
    },
    async news(key) {
      const r = await sub(`/news?keys=${encodeURIComponent(key)}`);
      if (!r.ok) throw new Error(`news HTTP ${r.status}`);
      return ((await r.json()) as { news?: Record<string, NewsItem[]> }).news?.[key] ?? [];
    },
    async marketStatus() {
      const r = await sub('/status');
      return r.ok ? ((await r.json()) as { status?: string }).status ?? null : null;
    },
  };
  const body = await c.req.json().catch(() => undefined);
  if (body === undefined) return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400, CORS);
  const res = await handleBody(body, ds);
  if (res === null) return c.body(null, 202, CORS); // only notifications
  return c.json(res, 200, CORS);
});
