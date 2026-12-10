import { fetchInstrumentMaster } from '@ichimoku/upstox';
const c:Record<string,number>={};
for (const r of await fetchInstrumentMaster('BSE')) if (r.segment==='BSE_EQ') c[r.instrument_type??'']=(c[r.instrument_type??'']||0)+1;
console.log(c);
