import { readFileSync, writeFileSync } from 'node:fs';
const p='trade.tsx';
let s=readFileSync(p,'utf8');
const crlf=s.includes('\r\n'); s=s.replace(/\r\n/g,'\n');
s=s.replace("import { useMemo, useRef, useState } from 'react';","import { useMemo, useRef, useState } from 'react';\nimport { useQuery } from '@tanstack/react-query';");
const a=s.indexOf("  const rows = snap.data?.rows;\n  const hits"), b=s.indexOf("  const choose = (p: Picked)");
const neu=`  const rows = snap.data?.rows;
  const symbols = useSymbols();
  const hits = useMemo(() => {
    const s = q.trim().toUpperCase();
    if (!s) return [] as Hit[];
    const scanned = new Map((rows ?? []).map((r) => [r.key, r]));
    const all: Hit[] = (rows ?? []).map((r) => ({ key: r.key, sym: r.sym, name: r.name, ex: r.ex, close: r.close, turn: r.turnoverCr, code: '' }));
    for (const x of symbols.data ?? []) if (!scanned.has(x.key)) all.push({ ...x, close: null, turn: -1 });
    const rank = (h: Hit) => (h.sym === s || h.code === s ? 0 : h.sym.startsWith(s) || h.code.startsWith(s) ? 1 : h.name.toUpperCase().startsWith(s) ? 2 : h.sym.includes(s) || h.name.toUpperCase().includes(s) ? 3 : 9);
    return all.map((h) => [rank(h), h] as const).filter(([r]) => r < 9)
      .sort((x, y) => x[0] - y[0] || y[1].turn - x[1].turn || (x[1].ex === 'NSE' ? 0 : 1) - (y[1].ex === 'NSE' ? 0 : 1) || x[1].sym.localeCompare(y[1].sym))
      .slice(0, 10).map(([, h]) => h);
  }, [q, rows, symbols.data]);
`;
s=s.slice(0,a)+neu+s.slice(b);
s=s.replace('<span className="num shrink-0 text-xs text-muted">{r.ex} · {rupees(r.close)}</span>','<span className="num shrink-0 text-xs text-muted">{r.ex}{r.code ? ` ${r.code}` : \'\'}{r.close != null && ` · ${rupees(r.close)}`}</span>');
s=s.replace("(not in the scanned list: saved without a live price)","(not found in the NSE or BSE list: saved without a live price)");
s=s.replace('Search symbol or company"','Search NSE or BSE by symbol, company or BSE code"');
s=s.replace("/** Type-ahead over every scanned stock (symbol or name).",`interface Hit { key: string; sym: string; name: string; ex: 'NSE' | 'BSE'; close: number | null; turn: number; code: string }

/** Every NSE and BSE share (public/symbols.json, built by \`npm run symbols -w @ichimoku/pipeline\`). */
function useSymbols() {
  return useQuery({
    queryKey: ['symbols'],
    staleTime: Infinity,
    queryFn: async (): Promise<{ key: string; sym: string; name: string; ex: 'NSE' | 'BSE'; code: string }[]> => {
      const res = await fetch('/symbols.json');
      if (!res.ok) throw new Error('symbols');
      return ((await res.json()) as string[][]).map(([key, sym, name, ex, code]) => ({ key: key!, sym: sym!, name: name!, ex: ex as 'NSE' | 'BSE', code: code ?? '' }));
    },
  });
}

/** Type-ahead over every NSE and BSE stock (symbol, company name or BSE code).`);
if(crlf) s=s.replace(/\n/g,'\r\n');
writeFileSync(p,s);
