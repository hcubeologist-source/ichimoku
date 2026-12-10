/**
 * Remote MCP endpoint (Streamable HTTP, stateless JSON responses): https://<site>/api/mcp
 * Add it as a custom connector in Claude (claude.ai / Desktop / mobile), ChatGPT, Cursor and other MCP clients.
 * Read-only and serves the same public data as /api/scanner/snapshot, so it needs no login.
 */
import { Hono } from 'hono';
import { handleBody, type DataSource, type Snapshot } from '@ichimoku/mcp';
import { completedBars, type Candle, type EventCheck, type NewsItem, type OptionChain, type Quote } from '@ichimoku/core';
import type { AppEnv } from './env';
import { allQuotes, expandAll, market } from './market';
import { readSnapshot } from './scanner';

/** Parsing the ~1 MB snapshot costs real CPU: keep the parsed copy per isolate until a new one is published. */
let parsed: { updatedAt: number; data: Snapshot } | null = null;

export const mcp = new Hono<AppEnv>();

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'POST, GET, OPTIONS',
  'Access-Control-Allow-Headers': 'content-type, accept, authorization, mcp-session-id, mcp-protocol-version',
  'Access-Control-Expose-Headers': 'mcp-session-id',
};

mcp.options('/', (c) => c.body(null, 204, CORS));
// No server-initiated stream: this server never pushes, so GET (SSE) is not offered.
mcp.get('/', (c) => c.json({ error: 'Use POST with JSON-RPC (MCP Streamable HTTP).', name: 'ichimoku-scanner' }, 405, { ...CORS, Allow: 'POST, OPTIONS' }));

mcp.post('/', async (c) => {
  const db = c.env.DB;
  const origin = new URL(c.req.url).origin;
  const sub = (path: string) => market.fetch(new Request(`${origin}${path}`), c.env, c.executionCtx);
  const ds: DataSource = {
    siteUrl: new URL(c.req.url).origin,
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
