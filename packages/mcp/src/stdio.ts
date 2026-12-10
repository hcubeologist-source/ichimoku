/**
 * Local MCP server over stdio, for Claude Desktop / Claude Code / Cursor / any MCP client that launches a command.
 * Reads the public API of the deployed site (no secrets needed). Build once with `npm run build:mcp`, then point the
 * client at `node <repo>/packages/mcp/dist/ichimoku-mcp.mjs`. Set ICHIMOKU_URL to use another deployment.
 *
 * stdout carries only protocol messages; logs go to stderr.
 */
import { completedBars, type Candle, type EventCheck, type NewsItem, type OptionChain, type Quote } from '@ichimoku/core';
import { handleBody } from './protocol';
import type { DataSource, Snapshot } from './tools';

const BASE = (process.env.ICHIMOKU_URL ?? 'https://ichimoku.hcubist.com').replace(/\/+$/, '');
const log = (s: string) => process.stderr.write(`[ichimoku-mcp] ${s}\n`);

let snap: { at: number; data: Snapshot } | null = null;
let all: { at: number; map: Map<string, Quote>; stale: boolean } | null = null;
async function getJson<T>(path: string): Promise<T> {
  const r = await fetch(`${BASE}${path}`, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`${path} returned HTTP ${r.status}`);
  return (await r.json()) as T;
}

const ds: DataSource = {
  siteUrl: BASE,
  async snapshot() {
    if (snap && Date.now() - snap.at < 60_000) return snap.data;
    const data = await getJson<Snapshot>('/api/scanner/snapshot');
    snap = { at: Date.now(), data };
    return data;
  },
  sourceName: `Upstox via ${BASE} public API (local MCP server)`,
  // One shared all-quotes read (cached 8 s here, 10 s at the edge); a direct call only for keys outside the scan.
  async quotes(keys) {
    if (!keys.length) return [];
    if (!all || Date.now() - all.at > 8_000) {
      const a = await getJson<{ asof: number; keys: string[]; q: (number | null)[][]; stale?: boolean }>('/api/market/quotes/all');
      const m = new Map<string, Quote>();
      a.keys.forEach((key, i) => {
        const [ltp, pc, o, h, l, v] = a.q[i]!;
        m.set(key, { key, ltp: ltp!, prevClose: pc ?? null, change: pc ? ltp! - pc : null, changePct: pc ? ((ltp! - pc) / pc) * 100 : null, open: o ?? null, high: h ?? null, low: l ?? null, volume: v ?? null, ts: a.asof, receivedAt: a.asof });
      });
      all = { at: Date.now(), map: m, stale: !!a.stale };
    }
    const out = keys.map((k) => all!.map.get(k)).filter((q): q is Quote => !!q);
    const missing = keys.filter((k) => !all!.map.has(k)).slice(0, 100);
    if (missing.length) out.push(...((await getJson<{ quotes?: Quote[] }>(`/api/market/quotes?keys=${encodeURIComponent(missing.join(','))}`).catch(() => ({ quotes: [] }))).quotes ?? []));
    return { quotes: out, stale: all.stale };
  },
  async optionChain(key, expiry) {
    return getJson<OptionChain>(`/api/market/chain/${encodeURIComponent(key)}?expiry=${expiry}`);
  },
  async candles(key, days) {
    // Completed bars only, judged when the candles were fetched (see completedBars).
    return completedBars({ candles: [], ...(await getJson<{ candles?: Candle[]; partialLast?: boolean }>(`/api/market/candles/${encodeURIComponent(key)}?days=${days}`)) }, Date.now());
  },
  async events(key) {
    return getJson<EventCheck>(`/api/market/events/${encodeURIComponent(key)}`);
  },
  async news(key) {
    return (await getJson<{ news?: Record<string, NewsItem[]> }>(`/api/market/news?keys=${encodeURIComponent(key)}`)).news?.[key] ?? [];
  },
  async marketStatus() {
    return (await getJson<{ status?: string }>('/api/market/status').catch(() => null))?.status ?? null;
  },
};

let buf = '';
let pending = 0;
let ended = false;
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => {
  buf += chunk;
  let i: number;
  while ((i = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, i).trim();
    buf = buf.slice(i + 1);
    if (!line) continue;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
      continue;
    }
    pending++;
    handleBody(msg, ds)
      .then((res) => { if (res) process.stdout.write(JSON.stringify(res) + '\n'); })
      .catch((e) => log(String(e)))
      .finally(() => { pending--; if (ended && pending === 0) process.exit(0); });
  }
});
process.stdin.on('end', () => { ended = true; if (pending === 0) process.exit(0); });
log(`ready, reading ${BASE}`);
