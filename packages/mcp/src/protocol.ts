/**
 * Minimal Model Context Protocol server (JSON-RPC 2.0), transport-agnostic and dependency-free so it runs both in the
 * Cloudflare Worker (Streamable HTTP, stateless) and in Node over stdio. Implements: initialize, ping, tools/list,
 * tools/call, prompts/list, prompts/get, resources/list (empty). Everything is read-only.
 */
import { PROMPTS, TOOLS, type DataSource } from './tools';

export const SERVER_INFO = { name: 'ichimoku-scanner', title: 'Ichimoku Scanner (NSE/BSE swing setups)', version: '2.1.0' };
/** Newest first. 2025-11-25 added `icons` to serverInfo; older clients ignore the extra fields. */
const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const DEFAULT_SITE = 'https://ichimoku.hcubist.com';

export interface Icon {
  src: string;
  mimeType: string;
  sizes: string[];
}

const siteBase = (siteUrl: string | undefined) => (/^https?:\/\//.test(siteUrl ?? '') ? siteUrl! : DEFAULT_SITE).replace(/\/+$/, '');

/** The app logo, as absolute URLs on the site that serves this MCP (connector UIs show it instead of the parent domain's icon). */
export function iconsFor(siteUrl: string | undefined): Icon[] {
  const base = siteBase(siteUrl);
  return [
    { src: `${base}/icon-512.png`, mimeType: 'image/png', sizes: ['512x512'] },
    { src: `${base}/icon-192.png`, mimeType: 'image/png', sizes: ['192x192'] },
    { src: `${base}/favicon-32.png`, mimeType: 'image/png', sizes: ['32x32'] },
    { src: `${base}/favicon.svg`, mimeType: 'image/svg+xml', sizes: ['any'] },
  ];
}

/** serverInfo (MCP Implementation) with icons and website for this deployment. */
export function serverInfoFor(siteUrl: string | undefined) {
  const base = siteBase(siteUrl);
  return {
    ...SERVER_INFO,
    description: 'Read-only Ichimoku swing-trading scanner for Indian equities (NSE/BSE): setups, trade plans, trend health and portfolio review.',
    websiteUrl: base,
    icons: iconsFor(base),
  };
}

const INSTRUCTIONS =
  'Read-only data from an Ichimoku swing-trading scanner for Indian equities (NSE/BSE), computed by the same functions as the web app ichimoku.hcubist.com. ' +
  'Tools: market_overview (status, regime, breadth), top_buys (the clean "what to buy now" list: confirmed bullish, liquid, ranked by win chance x reward:risk, with entry zone, stop, target and a reason), portfolio_review (the owner\'s holdings or transactions; call it with NO arguments when this connection is signed in to the person\'s account and it reads their saved portfolio, shorts included; my_watchlist and my_daily_pnl do the same for their watchlist and booked P&L by date; live P&L, weight, trend health STRONG/OK/WEAK/EXIT, the next step for each and a Kijun trailing stop, what needs action first), trend_health (health level and reasons for a list of symbols), find_setups (ranked setups), analyze_stock (full Ichimoku lines and cloud, score breakdown, trade plan with gates for any symbol, levels, events, history, news), fno_setups (F&O stocks, long and short, per-lot rupees), check_position (P&L, distance to target/stop, historical odds of target before stop, suggested stops, exit conditions), compare_stocks, search_stocks, market_news. ' +
  'today_pct is signed; negative means down from previous close (prev_close). ichimoku_score is whole points 0-7; score_points keeps a half point for moderate volume. Check as_of, market_status and price_is_live before quoting a price; null values come with a reason. ' +
  'For "what should I buy" start with market_overview then top_buys; for "how are my stocks" use portfolio_review. Quote the numbers the tools return; never invent prices. Historical averages are not promises; the user makes every decision. Read-only: no orders.';

export interface RpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}
export interface RpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

const ok = (id: RpcRequest['id'], result: unknown): RpcResponse => ({ jsonrpc: '2.0', id: id ?? null, result });
const fail = (id: RpcRequest['id'], code: number, message: string): RpcResponse => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

/** Handle one message. Returns null for notifications (no id), which get no response. */
export async function handleRpc(msg: unknown, ds: DataSource): Promise<RpcResponse | null> {
  const m = msg as RpcRequest;
  if (!m || typeof m !== 'object' || m.jsonrpc !== '2.0' || typeof m.method !== 'string') return fail(null, -32600, 'Invalid Request');
  const isNotification = m.id === undefined;
  if (isNotification) return null; // notifications/initialized, notifications/cancelled, ...
  const p = m.params ?? {};
  try {
    switch (m.method) {
      case 'initialize': {
        const asked = typeof p.protocolVersion === 'string' ? p.protocolVersion : VERSIONS[0]!;
        return ok(m.id, {
          protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
          capabilities: { tools: { listChanged: false }, prompts: { listChanged: false }, resources: {} },
          serverInfo: serverInfoFor(ds.siteUrl),
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping':
        return ok(m.id, {});
      case 'tools/list':
        return ok(m.id, {
          tools: TOOLS.map((t) => ({ name: t.name, title: t.title, description: t.description, inputSchema: t.inputSchema, annotations: { readOnlyHint: true, openWorldHint: false } })),
        });
      case 'tools/call': {
        const t = TOOLS.find((x) => x.name === p.name);
        if (!t) return fail(m.id, -32602, `Unknown tool: ${String(p.name)}`);
        try {
          const out = await t.run(ds, (p.arguments as Record<string, unknown>) ?? {});
          const isError = !!out && typeof out === 'object' && 'error' in out;
          return ok(m.id, { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out, isError });
        } catch (e) {
          // Tool failures are results the model can read and react to, not protocol errors.
          return ok(m.id, { content: [{ type: 'text', text: `Could not read scanner data: ${e instanceof Error ? e.message : String(e)}` }], isError: true });
        }
      }
      case 'prompts/list':
        return ok(m.id, { prompts: PROMPTS.map(({ name, title, description, arguments: args }) => ({ name, title, description, arguments: args })) });
      case 'prompts/get': {
        const pr = PROMPTS.find((x) => x.name === p.name);
        if (!pr) return fail(m.id, -32602, `Unknown prompt: ${String(p.name)}`);
        const args = (p.arguments as Record<string, string>) ?? {};
        return ok(m.id, { description: pr.description, messages: [{ role: 'user', content: { type: 'text', text: pr.text(args.focus) } }] });
      }
      case 'resources/list':
        return ok(m.id, { resources: [] });
      case 'resources/templates/list':
        return ok(m.id, { resourceTemplates: [] });
      default:
        return fail(m.id, -32601, `Method not found: ${m.method}`);
    }
  } catch (e) {
    return fail(m.id, -32603, e instanceof Error ? e.message : 'Internal error');
  }
}

/** A JSON-RPC body may be a single message or a batch. */
export async function handleBody(body: unknown, ds: DataSource): Promise<RpcResponse | RpcResponse[] | null> {
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((b) => handleRpc(b, ds)))).filter((x): x is RpcResponse => x !== null);
    return out.length ? out : null;
  }
  return handleRpc(body, ds);
}
