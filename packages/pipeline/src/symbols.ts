/** Writes apps/web/public/symbols.json: every NSE and BSE cash equity, for the stock search. Run: npm run symbols -w @ichimoku/pipeline */
import { writeFileSync } from 'node:fs';
import { fetchInstrumentMaster } from '@ichimoku/upstox';

const NSE = new Set(['EQ', 'BE', 'BZ', 'SM', 'ST', 'SZ', 'IL']);
// BSE groups that are shares (F = debt, G = government securities are left out)
const BSE = new Set(['A', 'B', 'T', 'X', 'XT', 'Z', 'ZP', 'M', 'MT', 'MS', 'P', 'R', 'TS']);
const out: string[][] = [];
for (const ex of ['NSE', 'BSE'] as const) {
  const seen = new Set<string>();
  for (const r of await fetchInstrumentMaster(ex)) {
    if (r.segment !== `${ex}_EQ` || !r.trading_symbol || r.security_type === 'SUSPENDED') continue;
    if (ex === 'NSE' && !NSE.has(r.instrument_type ?? '')) continue;
    if (ex === 'BSE' && !BSE.has(r.instrument_type ?? '')) continue;
    if (ex === 'BSE' && !(r as { exchange_token?: string }).exchange_token) continue;
    if (seen.has(r.instrument_key)) continue;
    seen.add(r.instrument_key);
    // key, symbol, name, exchange, BSE scrip code
    out.push([r.instrument_key, r.trading_symbol, r.name ?? r.trading_symbol, ex, ex === 'BSE' ? String((r as { exchange_token?: string }).exchange_token) : '']);
  }
}
writeFileSync(new URL('../../../apps/web/public/symbols.json', import.meta.url), JSON.stringify(out));
console.log(`wrote ${out.length} symbols`);
