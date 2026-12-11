/**
 * Push alerts as a Supabase Edge Function (Deno), started by pg_cron every 5 minutes during market hours.
 * Same logic as the GitHub job (`runAlerts`), different host: it reads people, watchlists, trades, preferences and push
 * subscriptions straight from the database, takes prices and the scanner snapshot from the public site API, and sends a
 * Web Push to EVERY subscribed device of each person. Built into supabase/functions/push-alerts/index.ts by
 * `npm run build:edge` (esbuild), so it needs no Upstox token.
 *
 * Secrets live in Supabase Vault and are read through public.push_secrets() (service role only):
 * vapid_private_key (or the function secret VAPID_PRIVATE_KEY, which wins), vapid_public_key, vapid_subject, cron_secret (checked on every call).
 */
import { sendPush } from '@ichimoku/core/webpush';
import { runAlerts, supabaseStore, type RawQuote, type Snapshot } from './alerts';
import { Supabase, authHeaders } from './supabase';

declare const Deno: { env: { get(k: string): string | undefined }; serve(h: (r: Request) => Response | Promise<Response>): void };

const SITE = 'https://ichimoku.hcubist.com';

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type, x-client-info, apikey', 'access-control-allow-methods': 'POST, OPTIONS' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...CORS } });
const get = async <T>(path: string): Promise<T> => {
  const r = await fetch(`${SITE}${path}`, { headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return (await r.json()) as T;
};

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  const url = Deno.env.get('SUPABASE_URL') ?? '';
  const key = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
  if (!url || !key) return json({ error: 'no_service_key' }, 500);

  let secrets: Record<string, string> = {};
  try {
    const r = await fetch(`${url}/rest/v1/rpc/push_secrets`, { method: 'POST', headers: { ...authHeaders(key), 'content-type': 'application/json' }, body: '{}' });
    if (r.ok) secrets = (await r.json()) as Record<string, string>;
  } catch {
    /* handled below */
  }
  const privateKey = Deno.env.get('VAPID_PRIVATE_KEY') ?? secrets.vapid_private_key ?? '';
  const publicKey = Deno.env.get('VAPID_PUBLIC_KEY') ?? secrets.vapid_public_key ?? '';
  const subject = Deno.env.get('VAPID_SUBJECT') ?? secrets.vapid_subject ?? SITE;

  // A signed-in person asks for a test push to their own devices (Settings, Alerts, Send test).
  const bearer = /^Bearer (.+)$/i.exec(req.headers.get('authorization') ?? '')?.[1];
  if (bearer && bearer !== key && !req.headers.get('x-cron-secret')) {
    const me = await fetch(`${url}/auth/v1/user`, { headers: { apikey: key, authorization: `Bearer ${bearer}` } });
    const uid = me.ok ? ((await me.json()) as { id?: string }).id : undefined;
    if (!uid) return json({ error: 'unauthorized' }, 401);
    if (!privateKey || !publicKey) return json({ error: 'vapid_missing' }, 412);
    const db = new Supabase({ url, key });
    const subs = (await db.selectAll<{ id: string; endpoint: string; p256dh: string; auth: string; user_agent: string | null }>('push_subs', 'id,endpoint,p256dh,auth,user_agent', 'id', { user_id: `eq.${uid}` }));
    let sent = 0;
    const gone: string[] = [];
    const results: { device: string; ok: boolean; status?: number; error?: string }[] = [];
    for (const sub of subs) {
      const ua = sub.user_agent ?? '';
      const device = /Android/i.test(ua) ? 'Android' : /iPhone|iPad/i.test(ua) ? 'iPhone' : /Windows/i.test(ua) ? 'Windows' : /Mac/i.test(ua) ? 'Mac' : /Linux/i.test(ua) ? 'Linux' : 'Device';
      try {
        const r = await sendPush({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, { title: 'Test alert', body: 'Push works on this device. Real alerts follow your settings.', tag: 'push-test', url: '/' }, { publicKey, privateKey, subject });
        if (r.ok) sent++;
        else if (r.gone) gone.push(sub.id);
        results.push({ device, ok: r.ok, status: r.ok ? undefined : r.status });
      } catch (e) {
        results.push({ device, ok: false, error: (e as Error).message.slice(0, 80) });
      }
    }
    if (gone.length) await db.remove('push_subs', { id: `in.(${gone.map((g) => `"${g}"`).join(',')})` });
    return json({ ok: true, devices: subs.length, sent, removed: gone.length, results });
  }

  if (!secrets.cron_secret || req.headers.get('x-cron-secret') !== secrets.cron_secret) return json({ error: 'unauthorized' }, 401);
  const body = (await req.json().catch(() => ({}))) as { setupsOnly?: boolean; dry?: boolean };
  // Without the sending key an alert would be recorded as "told" and never pushed, so do nothing at all (a dry run
  // writes and sends nothing, so it may run before the key is added).
  if (!body.dry && (!privateKey || !publicKey)) return json({ error: 'vapid_missing' }, 412);
  const vapid = { publicKey, privateKey, subject };
  const db = new Supabase({ url, key });
  const store = supabaseStore(db);
  const logs: string[] = [];

  let all: Map<string, RawQuote> | null = null;
  const loadAll = async () => {
    const a = await get<{ keys: string[]; q: (number | null)[][] }>('/api/market/quotes/all');
    const m = new Map<string, RawQuote>();
    a.keys.forEach((k, i) => {
      const [ltp, pc, o, h, l, v] = a.q[i]!;
      if (ltp && ltp > 0) m.set(k, { key: k, ltp, prevClose: pc ?? null, live: { open: o ?? 0, high: h ?? 0, low: l ?? 0, volume: v ?? 0 } });
    });
    return m;
  };

  try {
    const result = await runAlerts({
      ...store,
      // A dry run reads and plans but writes nothing and sends nothing.
      ...(body.dry ? { notify: async () => [], saveStates: async () => {}, subsOk: async () => {}, removeSubs: async () => {} } : {}),
      snapshot: () => get<Snapshot>('/api/scanner/snapshot'),
      marketOpen: async () => (await get<{ open: boolean }>('/api/market/status')).open === true,
      ohlc: async (keys) => {
        all ??= await loadAll();
        const out: RawQuote[] = [];
        const miss: string[] = [];
        for (const k of keys) {
          const q = all.get(k);
          if (q) out.push(q);
          else miss.push(k);
        }
        // Stocks outside the scan universe (a held ETF or BSE share): the per-key endpoint.
        for (let i = 0; i < miss.length; i += 100) {
          try {
            const r = await get<{ quotes: { key: string; ltp: number; prevClose: number | null; open: number | null; high: number | null; low: number | null; volume: number | null }[] }>(`/api/market/quotes?keys=${miss.slice(i, i + 100).map(encodeURIComponent).join(',')}`);
            for (const q of r.quotes) if (q.ltp > 0) out.push({ key: q.key, ltp: q.ltp, prevClose: q.prevClose, live: { open: q.open ?? 0, high: q.high ?? 0, low: q.low ?? 0, volume: q.volume ?? 0 } });
          } catch (e) {
            logs.push(`extra quotes failed: ${(e as Error).message}`);
          }
        }
        return out;
      },
      send: (sub, msg) => sendPush(sub, msg, vapid),
      now: Date.now,
      log: (s) => logs.push(s),
      setupsOnly: !!body.setupsOnly,
    });
    return json({ ok: true, dry: !!body.dry, ...result, logs });
  } catch (e) {
    return json({ ok: false, error: (e as Error).message, logs }, 500);
  }
});
