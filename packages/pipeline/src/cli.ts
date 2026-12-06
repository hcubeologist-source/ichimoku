/**
 * Daily pipeline CLI (runs in GitHub Actions, free). Usage:
 *   UPSTOX_ANALYTICS_TOKEN=... INGEST_URL=https://<worker> INGEST_SECRET=... npm run run -w packages/pipeline -- [--full] [--limit 300] [--dry] [--bse]
 * Without INGEST_URL (or with --dry) it only writes .cache/snapshot.json.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { RequestQueue } from '@ichimoku/core';
import { UpstoxClient, fetchInstrumentMaster } from '@ichimoku/upstox';
import { fetchEvents, fetchNews, fetchUpstoxNews } from './intel';
import { runPipeline, type Payload, type Store, type StoredSeries } from './pipeline';

const args = process.argv.slice(2);
const flag = (n: string) => args.includes(`--${n}`);
const val = (n: string) => args[args.indexOf(`--${n}`) + 1];

const token = process.env.UPSTOX_ANALYTICS_TOKEN;
if (!token) {
  console.error('UPSTOX_ANALYTICS_TOKEN is required');
  process.exit(1);
}
const CACHE = '.cache';
const FILE = `${CACHE}/candles.json.gz`;
mkdirSync(CACHE, { recursive: true });
const data: Record<string, StoredSeries> = existsSync(FILE) ? JSON.parse(gunzipSync(readFileSync(FILE)).toString()) : {};
const store: Store = { get: (k) => data[k], set: (k, v) => void (data[k] = v) };

const ingestUrl = flag('dry') ? undefined : process.env.INGEST_URL;
async function publish(p: Payload) {
  writeFileSync(`${CACHE}/snapshot.json`, JSON.stringify(p));
  writeFileSync(FILE, gzipSync(JSON.stringify(data)));
  if (!ingestUrl) return;
  for (let attempt = 1; attempt <= 3; attempt++) {
    const r = await fetch(`${ingestUrl.replace(/\/$/, '')}/api/internal/ingest`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.INGEST_SECRET ?? ''}` },
      body: JSON.stringify(p),
    }).catch(() => null);
    if (r?.ok) return console.log(`published ${p.rows.length} rows (complete=${p.complete})`);
    console.warn(`ingest attempt ${attempt} failed: ${r?.status ?? 'network'}`);
    await new Promise((res) => setTimeout(res, 2000 * attempt));
  }
  throw new Error('ingest failed after 3 attempts');
}

// Headroom: the scanner's live quote calls share the same 2,000/30min budget, so background work uses 80%.
const client = new UpstoxClient({ token, queue: new RequestQueue({ timeoutMs: 20_000, maxRetries: 4, baseBackoffMs: 1000 }) });
await runPipeline({
  client,
  intel: flag('no-intel') ? undefined : { news: (name, now) => fetchNews(name, now), newsMany: (keys, now) => fetchUpstoxNews(client, keys, now), events: (isin, now) => fetchEvents(client, isin, now) },
  loadMaster: async () => [...(await fetchInstrumentMaster('NSE')), ...(flag('bse') ? await fetchInstrumentMaster('BSE') : [])],
  store,
  publish,
  now: Date.now,
  log: (s) => console.log(s),
  opts: { full: flag('full'), limit: val('limit') ? Number(val('limit')) : undefined, includeBse: flag('bse'), minTurnoverCr: val('min-turnover') ? Number(val('min-turnover')) : undefined },
});
