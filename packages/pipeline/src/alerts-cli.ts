/**
 * Push alert job CLI (GitHub Actions). Usage:
 *   UPSTOX_ANALYTICS_TOKEN=... INGEST_URL=https://<site> INGEST_SECRET=... \
 *   VAPID_PUBLIC_KEY=... VAPID_PRIVATE_KEY=... [VAPID_SUBJECT=https://<site>] npm run alerts -w packages/pipeline -- [--setups-only]
 */
import { Priority, RequestQueue } from '@ichimoku/core';
import { sendPush } from '@ichimoku/core/webpush';
import { UpstoxClient } from '@ichimoku/upstox';
import { runAlerts, type Snapshot, type Subscriber } from './alerts';

const env = (k: string) => process.env[k]?.trim() ?? '';
const site = env('INGEST_URL').replace(/\/$/, '');
const secret = env('INGEST_SECRET');
const vapid = { publicKey: env('VAPID_PUBLIC_KEY'), privateKey: env('VAPID_PRIVATE_KEY'), subject: env('VAPID_SUBJECT') || site };
const missing = ['UPSTOX_ANALYTICS_TOKEN', 'INGEST_URL', 'INGEST_SECRET', 'VAPID_PUBLIC_KEY', 'VAPID_PRIVATE_KEY'].filter((k) => !env(k));
if (missing.length) {
  // Not configured yet: a clean no-op so the scheduled workflow does not fail every few minutes.
  console.log(`push alerts skipped: missing ${missing.join(', ')}`);
  process.exit(0);
}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch(site + path, { ...init, headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json', ...(init?.headers ?? {}) } });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return (await r.json()) as T;
}

const client = new UpstoxClient({ token: env('UPSTOX_ANALYTICS_TOKEN'), queue: new RequestQueue({ timeoutMs: 15_000, maxRetries: 3, baseBackoffMs: 1500 }) });
await runAlerts({
  subscribers: async () => (await json<{ subscribers: Subscriber[] }>('/api/internal/push/subscribers')).subscribers,
  snapshot: () => json<Snapshot>('/api/scanner/snapshot'),
  marketOpen: async () => (await client.marketStatus('NSE', { priority: Priority.LIVE })).status === 'NORMAL_OPEN',
  ohlc: (keys) => client.ohlc(keys),
  send: (sub, msg) => sendPush(sub, msg, vapid),
  report: async (r) => void (await json('/api/internal/push/report', { method: 'POST', body: JSON.stringify(r) })),
  now: Date.now,
  log: (s) => console.log(s),
  setupsOnly: process.argv.includes('--setups-only'),
});
