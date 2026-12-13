/**
 * Stage 1: 5-minute candles -> daily candles (open = first, high = max, low = min, close = last, volume = sum).
 * Days with fewer than 50 five-minute candles are skipped. Run as shards: node prep.mjs k/N
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { DAILY, HIST, OUT, istDate, shardArg, universe } from './common';

type Row = [number, number, number, number, number, number];
const [k, n] = shardArg();
mkdirSync(DAILY, { recursive: true });
const { all } = universe();
const stats = { stocks: 0, days: 0, skippedThinDays: 0, badCandles: 0, jumps35: 0, noData: [] as string[] };

for (let s = k; s < all.length; s += n) {
  const sym = all[s]!;
  const dir = join(HIST, `${sym}_NS`);
  const rows: Row[] = [];
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json.gz')).sort()) {
    rows.push(...(JSON.parse(gunzipSync(readFileSync(join(dir, f))).toString('utf8')) as Row[]));
  }
  rows.sort((a, b) => a[0] - b[0]);
  const byDay = new Map<string, Row[]>();
  let last = -1;
  for (const r of rows) {
    if (r[0] === last) continue; // duplicate timestamp
    last = r[0];
    const [, o, h, l, c, v] = r;
    if (![o, h, l, c].every((x) => Number.isFinite(x) && x > 0) || h < l || !Number.isFinite(v) || v < 0) {
      stats.badCandles++;
      continue;
    }
    const d = istDate(r[0]);
    const a = byDay.get(d);
    if (a) a.push(r);
    else byDay.set(d, [r]);
  }
  const out: [string, number, number, number, number, number][] = [];
  for (const [d, rs] of [...byDay].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    if (rs.length < 50) {
      stats.skippedThinDays++;
      continue;
    }
    const day: [string, number, number, number, number, number] = [d, rs[0]![1], Math.max(...rs.map((r) => r[2])), Math.min(...rs.map((r) => r[3])), rs.at(-1)![4], rs.reduce((a, r) => a + r[5], 0)];
    const prev = out.at(-1);
    if (prev && Math.abs(day[4] / prev[4] - 1) > 0.35) stats.jumps35++;
    out.push(day);
  }
  if (out.length === 0) stats.noData.push(sym);
  stats.stocks++;
  stats.days += out.length;
  writeFileSync(join(DAILY, `${sym}.json`), JSON.stringify(out));
}
writeFileSync(join(OUT, `prep-stats-${k}.json`), JSON.stringify(stats));
console.log(`prep ${k}/${n}: ${stats.stocks} stocks, ${stats.days} daily bars`);
