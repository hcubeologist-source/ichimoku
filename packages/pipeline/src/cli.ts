/**
 * Daily pipeline CLI (runs in GitHub Actions, free). Usage:
 *   UPSTOX_ANALYTICS_TOKEN=... INGEST_URL=https://<worker> INGEST_SECRET=... npm run run -w packages/pipeline -- [--full] [--limit 300] [--dry] [--bse]
 * Without INGEST_URL (or with --dry) it only writes .cache/snapshot.json.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { gunzipSync, gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import { RequestQueue, expectedSession } from '@ichimoku/core';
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
// Always the repository's .cache, whatever the working directory: `npm run -w packages/pipeline` runs from the package
// folder, so a relative '.cache' there was never the folder the workflow caches and every run started with no history.
const CACHE = fileURLToPath(new URL('../../../.cache', import.meta.url));
const FILE = `${CACHE}/candles.json.gz`;
mkdirSync(CACHE, { recursive: true });
const data: Record<string, StoredSeries> = existsSync(FILE) ? JSON.parse(gunzipSync(readFileSync(FILE)).toString()) : {};
console.log(`candle cache: ${Object.keys(data).length} stocks loaded from ${FILE}`);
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
/**
 * --if-needed (scheduled runs): do nothing when the published snapshot already holds the latest completed session.
 * The schedule fires several times each evening because GitHub delays or drops single runs; only the first that finds
 * the data missing does the work. A failed check never blocks a run.
 */
if (flag('if-needed') && ingestUrl) {
  try {
    const holidays = new Set<string>();
    for (const h of (await client.holidays().catch(() => [])) ?? []) if (/TRADING/i.test(h.holiday_type) && (h.closed_exchanges ?? []).includes('NSE')) holidays.add(h.date);
    const expected = expectedSession(Date.now(), holidays);
    const h = (await (await fetch(`${ingestUrl.replace(/\/$/, '')}/api/health`)).json()) as { snapshotDate?: string | null; snapshotComplete?: boolean | null };
    if (h.snapshotDate && h.snapshotDate >= expected && h.snapshotComplete) {
      console.log(`snapshot already holds ${h.snapshotDate} (expected ${expected}): nothing to do`);
      summary(`Skipped: the published snapshot already holds ${h.snapshotDate}.`);
      process.exit(0);
    }
    console.log(`snapshot has ${h.snapshotDate ?? 'nothing'}, expected ${expected}: running`);
  } catch (e) {
    console.warn(`could not check the published snapshot (${(e as Error).message}): running anyway`);
  }
}

function summary(md: string) {
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${md}\n`);
}

const result = await runPipeline({
  client,
  intel: flag('no-intel') ? undefined : { news: (name, now) => fetchNews(name, now), newsMany: (keys, now) => fetchUpstoxNews(client, keys, now), events: (isin, now) => fetchEvents(client, isin, now) },
  loadMaster: async () => [...(await fetchInstrumentMaster('NSE')), ...(flag('bse') ? await fetchInstrumentMaster('BSE') : [])],
  store,
  publish,
  now: Date.now,
  log: (s) => console.log(s),
  opts: { full: flag('full'), limit: val('limit') ? Number(val('limit')) : undefined, includeBse: flag('bse'), minTurnoverCr: val('min-turnover') ? Number(val('min-turnover')) : undefined },
});

summary(`### Daily snapshot\n\n${result.rows.length} stocks. Stage times (s): ${Object.entries(result.timings).map(([k, v]) => `${k} ${v}`).join(', ')}.\n\nCounts: ${JSON.stringify(result.stats)}`);
