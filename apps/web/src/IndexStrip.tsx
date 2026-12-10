/** Thin market-index ticker under the header: level, change and an arrow, green up and red down. */
import { useEffect, useRef, useState } from 'react';
import type { Quote } from '@ichimoku/core';
import { useLiveQuotes, useMarket } from './data';
import { cx } from './ui';

const INDICES = [
  { key: 'NSE_INDEX|Nifty 50', label: 'NIFTY 50' },
  { key: 'NSE_INDEX|Nifty Bank', label: 'BANK NIFTY' },
  { key: 'NSE_INDEX|Nifty 500', label: 'NIFTY 500' },
  { key: 'NSE_INDEX|India VIX', label: 'INDIA VIX', vix: true },
];
const px = (n: number) => n.toLocaleString('en-IN', { maximumFractionDigits: 2, minimumFractionDigits: 2 });

/** Brief background flash whenever the value ticks. */
function useFlash(v: number | undefined) {
  const prev = useRef(v);
  const [cls, setCls] = useState('');
  useEffect(() => {
    if (v == null || prev.current == null || v === prev.current) {
      prev.current = v;
      return;
    }
    setCls(v > prev.current ? 'tick-up' : 'tick-down');
    prev.current = v;
    const t = setTimeout(() => setCls(''), 700);
    return () => clearTimeout(t);
  }, [v]);
  return cls;
}

function Item({ label, x, vix }: { label: string; x?: Quote; vix?: boolean }) {
  const flash = useFlash(x?.ltp);
  const pct = x?.changePct;
  const up = pct != null && pct > 0.005;
  const down = pct != null && pct < -0.005;
  // Rising volatility is bad news, so VIX is coloured the other way round (the arrow still follows the move).
  const good = vix ? down : up;
  const bad = vix ? up : down;
  const tone = good ? 'text-bull' : bad ? 'text-bear' : 'text-muted';
  return (
    <span className="inline-flex shrink-0 items-baseline gap-1.5 whitespace-nowrap">
      <span className="text-[10px] font-semibold uppercase tracking-wider text-muted">{label}</span>
      {x ? (
        <>
          <span className={cx('num rounded px-0.5 text-xs font-semibold transition-colors', flash)}>{px(x.ltp)}</span>
          <span className={cx('num inline-flex items-center gap-0.5 text-[11px] font-semibold', tone)}>
            {(up || down) && <svg viewBox="0 0 10 10" className="size-2 fill-current" aria-hidden><path d={up ? 'M5 1 9 8H1z' : 'M5 9 1 2h8z'} /></svg>}
            {pct == null ? '—' : `${Math.abs(pct).toFixed(2)}%`}
          </span>
        </>
      ) : (
        <span className="text-xs text-muted">—</span>
      )}
    </span>
  );
}

export function IndexStrip() {
  const market = useMarket();
  const q = useLiveQuotes(INDICES.map((i) => i.key), market.tokenValid);
  const m = new Map((q.data?.quotes ?? []).map((x) => [x.key, x]));
  return (
    <div className="flex h-7 items-center gap-5 overflow-x-auto border-b border-line px-3 sm:px-5 [scrollbar-width:none]" aria-label="Market indices">
      {INDICES.map((i) => <Item key={i.key} label={i.label} x={m.get(i.key)} vix={i.vix} />)}
    </div>
  );
}
