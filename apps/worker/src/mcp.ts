/**
 * Remote MCP endpoint (Streamable HTTP, stateless JSON responses): https://<site>/api/mcp
 * Add it as a custom connector in Claude (claude.ai / Desktop / mobile), ChatGPT, Cursor and other MCP clients.
 * Read-only and serves the same public data as /api/scanner/snapshot, so it needs no login.
 */
import { Hono } from 'hono';
import { handleBody, type DataSource, type Snapshot } from '@ichimoku/mcp';
import type { Quote } from '@ichimoku/core';
import type { AppEnv } from './env';
import { market } from './market';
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
    async quotes(keys) {
      // Through the market route itself: same edge cache, rate-limit protection and stale fallback as the web app.
      const url = `${new URL(c.req.url).origin}/quotes?keys=${encodeURIComponent(keys.join(','))}`;
      const r = await market.fetch(new Request(url), c.env, c.executionCtx);
      if (!r.ok) return [];
      return ((await r.json()) as { quotes?: Quote[] }).quotes ?? [];
    },
  };
  const body = await c.req.json().catch(() => undefined);
  if (body === undefined) return c.json({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }, 400, CORS);
  const res = await handleBody(body, ds);
  if (res === null) return c.body(null, 202, CORS); // only notifications
  return c.json(res, 200, CORS);
});
