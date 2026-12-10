/**
 * Push alert job CLI (GitHub Actions). Usage:
 *   UPSTOX_ANALYTICS_TOKEN=... INGEST_URL=https://<site> SUPABASE_SECRET_KEY=sb_secret_... [SUPABASE_URL=https://<ref>.supabase.co] \
 *   VAPID_PUBLIC_KEY=... VAPID_PRIVATE_KEY=... [VAPID_SUBJECT=https://<site>] npm run alerts -w packages/pipeline -- [--setups-only]
 * People, watchlists, trades, alert settings and push subscriptions are read from Supabase with the secret key
 * (server-side only); the scanner snapshot comes from the public site API.
 */
import { Priority, RequestQueue } from '@ichimoku/core';
import { sendPush } from '@ichimoku/core/webpush';
import { UpstoxClient } from '@ichimoku/upstox';
import { runAlerts, supabaseStore, type Snapshot } from './alerts';
import { DEFAULT_SUPABASE_URL, Supabase } from './supabase';

const env = (k: string) => process.env[k]?.trim() ?? '';
const site = env('INGEST_URL').replace(/\/$/, '');
const vapid = { publicKey: env('VAPID_PUBLIC_KEY'), privateKey: env('VAPID_PRIVATE_KEY'), subject: env('VAPID_SUBJECT') || site };
const missing = ['UPSTOX_ANALYTICS_TOKEN', 'INGEST_URL', 'SUPABASE_SECRET_KEY', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY'].filter((k) => !env(k));
if (missing.length) {
  // Not configured yet: a clean no-op so the scheduled workflow does not fail every few minutes.
  console.log(`push alerts skipped: missing ${missing.join(', ')}`);
  process.exit(0);
}

const db = new Supabase({ url: env('SUPABASE_URL') || DEFAULT_SUPABASE_URL, key: env('SUPABASE_SECRET_KEY') });
const client = new UpstoxClient({ token: env('UPSTOX_ANALYTICS_TOKEN'), queue: new RequestQueue({ timeoutMs: 15_000, maxRetries: 3, baseBackoffMs: 1500 }) });
await runAlerts({
  ...supabaseStore(db),
  snapshot: async () => {
    const r = await fetch(`${site}/api/scanner/snapshot`);
    if (!r.ok) throw new Error(`/api/scanner/snapshot: ${r.status}`);
    return (await r.json()) as Snapshot;
  },
  marketOpen: async () => (await client.marketStatus('NSE', { priority: Priority.LIVE })).status === 'NORMAL_OPEN',
  ohlc: (keys) => client.ohlc(keys),
  send: (sub, msg) => sendPush(sub, msg, vapid),
  now: Date.now,
  log: (s) => console.log(s),
  setupsOnly: process.argv.includes('--setups-only'),
});
