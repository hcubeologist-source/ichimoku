/**
 * Adding trades: a stock picker over the scanned universe, the buy/sell form (live or manual price) and the CSV import
 * in the "Transactions" sheet format (Date, Stock Name, Symbol, Action, Quantity, Price, Trade Value).
 */
import { useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { parseTxnCsv, type Book, type CsvTxn, type ValuedPosition } from '@ichimoku/core';
import { useLiveQuotes, useMarket, useSnapshot } from './data';
import { rupees } from './format';
import { matchKey } from './positions';
import { Button, Chip, Field, Icons, Modal, Notice, cx, inputCls } from './ui';
import { todayIst, useTradeMutations, type NewTrade } from './userdata';

export interface Picked {
  key: string | null;
  sym: string;
  name: string;
  ex: 'NSE' | 'BSE';
}

interface Hit { key: string; sym: string; name: string; ex: 'NSE' | 'BSE'; close: number | null; turn: number; code: string }

/** Every NSE and BSE share (public/symbols.json, built by `npm run symbols -w @ichimoku/pipeline`). */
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

/** Type-ahead over every NSE and BSE stock (symbol, company name or BSE code). An unlisted symbol can still be used (no live price). */
export function StockPicker({ value, onPick, autoFocus }: { value: Picked | null; onPick: (p: Picked | null) => void; autoFocus?: boolean }) {
  const snap = useSnapshot();
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const [hi, setHi] = useState(0);
  const rows = snap.data?.rows;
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
  const choose = (p: Picked) => {
    onPick(p);
    setQ('');
    setOpen(false);
  };
  if (value)
    return (
      <div className="flex min-h-10 items-center justify-between gap-2 rounded-lg border border-line bg-surface2 px-3">
        <span className="min-w-0 truncate text-sm"><b>{value.sym}</b> <span className="text-muted">{value.name} · {value.ex}{!value.key && ' · not in scan, no live price'}</span></span>
        <button type="button" className="text-xs font-semibold text-accent" onClick={() => onPick(null)}>Change</button>
      </div>
    );
  const custom = q.trim().toUpperCase().replace(/\s+/g, '');
  const options = hits.length + (custom.length >= 2 ? 1 : 0);
  return (
    <div className="relative">
      <input
        autoFocus={autoFocus}
        value={q}
        placeholder="Search NSE or BSE by symbol, company or BSE code"
        onChange={(e) => { setQ(e.target.value); setOpen(true); setHi(0); }}
        onFocus={() => setOpen(true)}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') { e.preventDefault(); setHi((h) => Math.min(options - 1, h + 1)); }
          else if (e.key === 'ArrowUp') { e.preventDefault(); setHi((h) => Math.max(0, h - 1)); }
          else if (e.key === 'Enter' && options) {
            e.preventDefault();
            const r = hits[hi];
            choose(r ? { key: r.key, sym: r.sym, name: r.name, ex: r.ex } : { key: null, sym: custom, name: custom, ex: /^\d{6}$/.test(custom) ? 'BSE' : 'NSE' });
          }
        }}
        className={inputCls}
        aria-label="Stock"
      />
      {open && options > 0 && (
        <ul className="absolute z-10 mt-1 max-h-72 w-full overflow-y-auto rounded-lg border border-line bg-surface shadow-xl">
          {hits.map((r, i) => (
            <li key={r.key}>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => choose({ key: r.key, sym: r.sym, name: r.name, ex: r.ex })}
                className={cx('flex w-full items-center justify-between gap-3 px-3 py-2 text-left text-sm', i === hi ? 'bg-surface2' : 'hover:bg-surface2')}>
                <span className="min-w-0 truncate"><b>{r.sym}</b> <span className="text-muted">{r.name}</span></span>
                <span className="num shrink-0 text-xs text-muted">{r.ex}{r.code ? ` ${r.code}` : ''}{r.close != null && ` · ${rupees(r.close)}`}</span>
              </button>
            </li>
          ))}
          {custom.length >= 2 && (
            <li>
              <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => choose({ key: null, sym: custom, name: custom, ex: /^\d{6}$/.test(custom) ? 'BSE' : 'NSE' })}
                className={cx('w-full border-t border-line px-3 py-2 text-left text-xs text-muted', hi === hits.length ? 'bg-surface2' : 'hover:bg-surface2')}>
                Use "{custom}" as entered (not found in the NSE or BSE list: saved without a live price)
              </button>
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

/** A price level typed either as a price or as a percent from the entry price. */
function LevelInput({ value, onChange, mode, onMode }: { value: string; onChange: (v: string) => void; mode: 'abs' | 'pct'; onMode: (m: 'abs' | 'pct') => void }) {
  return (
    <div className="flex gap-2">
      <input inputMode="decimal" value={value} onChange={(e) => onChange(e.target.value.replace(/[^\d.-]/g, '').replace(/(?!^)-/g, ''))} className={cx(inputCls, 'min-w-0')} placeholder="—" />
      <div className="grid shrink-0 grid-cols-2 gap-0.5 rounded-lg border border-line bg-surface2 p-0.5">
        {([['abs', '₹'], ['pct', '%']] as const).map(([m, t]) => (
          <button key={m} type="button" aria-label={m === 'abs' ? 'Enter as a price' : 'Enter as a percent'} aria-pressed={mode === m} onClick={() => onMode(m)} className={cx('min-h-8 min-w-8 rounded-md px-2 text-xs font-semibold', mode === m ? 'bg-surface text-fg shadow-sm' : 'text-muted')}>{t}</button>
        ))}
      </div>
    </div>
  );
}

/** Buy or sell form. `book` picks Portfolio (real) or Paper trades. */
export function TradeDialog({ book, onClose, initial, held }: { book: Book; onClose: () => void; initial?: { stock?: Picked; side?: 'buy' | 'sell'; qty?: number; target?: number | null; stop?: number | null }; held?: (key: string | null, sym: string) => ValuedPosition | undefined }) {
  const market = useMarket();
  const { add } = useTradeMutations();
  const [stock, setStock] = useState<Picked | null>(initial?.stock ?? null);
  const [side, setSide] = useState<'buy' | 'sell'>(initial?.side ?? 'buy');
  const [qty, setQty] = useState(initial?.qty ? String(initial.qty) : '');
  const [priceMode, setPriceMode] = useState<'live' | 'manual'>('live');
  const [manual, setManual] = useState('');
  const [date, setDate] = useState(todayIst());
  const [target, setTarget] = useState(initial?.target ? String(initial.target) : '');
  const [stop, setStop] = useState(initial?.stop ? String(initial.stop) : '');
  const [targetMode, setTargetMode] = useState<'abs' | 'pct'>('abs');
  const [stopMode, setStopMode] = useState<'abs' | 'pct'>('abs');
  const [note, setNote] = useState('');
  const [short, setShort] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const live = useLiveQuotes(stock?.key ? [stock.key] : [], market.tokenValid && !!stock?.key);
  const ltp = live.data?.quotes.find((x) => x.key === stock?.key)?.ltp ?? null;
  const usesLive = priceMode === 'live' && ltp != null;
  const price = usesLive ? ltp : Number(manual);
  const q = Number(qty);
  const pos = stock && held ? held(stock.key, stock.sym) : undefined;
  const openQty = pos?.status === 'OPEN' && pos.qty > 0 ? pos.qty : 0;
  const shortQty = pos?.status === 'OPEN' && pos.qty < 0 ? -pos.qty : 0;
  /** This sell opens (or adds to) a short: more shares sold than held, and the person said so (or is already short). */
  const opensShort = side === 'sell' && q > openQty + 1e-9 && (short || shortQty > 0);
  /** Targets and stops make sense on a new buy and on a short sale, not when closing something. */
  const coversShort = side === 'buy' && shortQty > 0;
  const wantsLevels = (side === 'buy' && !coversShort) || opensShort;
  const value = q > 0 && price > 0 ? q * price : null;
  /** Entered target / stop as a price: either typed as one, or a percent from the entry price (+ for target, - for stop). */
  const level = (raw: string, mode: 'abs' | 'pct', sign: 1 | -1): number | null => {
    const n = Math.abs(Number(raw));
    if (!(n > 0)) return null;
    if (mode === 'abs') return n;
    return price > 0 ? Math.round(price * (1 + (sign * n) / 100) * 100) / 100 : null;
  };
  // A long profits above the entry and is stopped below it; a short is the mirror image (a minus sign typed is accepted and means the same).
  const dir = opensShort ? -1 : 1;
  const targetPx = level(target, targetMode, dir);
  const stopPx = level(stop, stopMode, (-dir) as 1 | -1);

  const submit = async () => {
    setErr(null);
    if (!stock) return setErr('Pick a stock.');
    if (!(q > 0)) return setErr('Enter a quantity above 0.');
    if (!(price > 0)) return setErr(priceMode === 'live' ? 'No live price right now: switch to a manual price.' : 'Enter a price above 0.');
    if (side === 'sell' && q > openQty + 1e-9 && !short && !shortQty) return setErr(openQty ? `You hold ${openQty} ${stock.sym}: you cannot sell ${q}. For an intraday short sell, tick the box below.` : `You hold no ${stock.sym} in ${book === 'real' ? 'your portfolio' : 'paper trades'}. For an intraday short sell, tick the box below.`);
    if (date > todayIst()) return setErr('The date cannot be in the future.');
    if (wantsLevels && !opensShort && targetPx != null && targetPx <= price) return setErr('The target must be above your buy price.');
    if (wantsLevels && !opensShort && stopPx != null && stopPx >= price) return setErr('The stop loss must be below your buy price.');
    if (opensShort && targetPx != null && targetPx >= price) return setErr('For a short sell the target (your profit level) must be below the sell price.');
    if (opensShort && stopPx != null && stopPx <= price) return setErr('For a short sell the stop loss must be above the sell price.');
    const t: NewTrade = {
      book, instrument_key: stock.key, symbol: stock.sym, name: stock.name, exchange: stock.ex, side, qty: q, price: Math.round(price * 100) / 100,
      price_source: usesLive ? 'live' : 'manual', traded_on: date,
      target: wantsLevels ? targetPx : null, stop: wantsLevels ? stopPx : null, note: note.trim() || null,
    };
    try {
      await add.mutateAsync([t]);
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not save.');
    }
  };

  return (
    <Modal title={`${side === 'buy' ? (coversShort ? 'Buy back' : 'Buy') : opensShort ? 'Short sell' : 'Sell'}${stock ? ` ${stock.sym}` : ''} · ${book === 'real' ? 'Portfolio' : 'Paper trade'}`} sub={book === 'paper' ? 'Simulated: nothing is sent to a broker.' : 'Record a trade you made with your broker.'} onClose={onClose}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant={side === 'buy' ? 'primary' : 'danger'} onClick={() => void submit()} disabled={add.isPending}>{add.isPending ? 'Saving' : side === 'buy' ? (coversShort ? 'Save buy back' : 'Save buy') : opensShort ? 'Save short sell' : 'Save sell'}</Button></>}>
      <div className="space-y-4">
        <div className="grid grid-cols-2 gap-1 rounded-lg border border-line bg-surface2 p-1">
          {(['buy', 'sell'] as const).map((s) => (
            <button key={s} type="button" onClick={() => setSide(s)} className={cx('min-h-9 rounded-md text-sm font-semibold capitalize', side === s ? (s === 'buy' ? 'bg-bull text-white' : 'bg-bear text-white') : 'text-muted hover:text-fg')}>{s}</button>
          ))}
        </div>
        <Field label="Stock"><StockPicker value={stock} onPick={setStock} autoFocus={!stock} /></Field>
        {stock && openQty > 0 && <p className="-mt-2 text-xs text-muted">You hold <b className="text-fg">{openQty}</b> at an average of {rupees(pos!.avg)}.{side === 'sell' && <button type="button" className="ml-2 font-semibold text-accent" onClick={() => setQty(String(openQty))}>Sell all</button>}</p>}
        {stock && shortQty > 0 && <p className="-mt-2 text-xs text-muted">You are <b className="text-bear">short {shortQty}</b> at an average sell price of {rupees(pos!.avg)}: you gain when the price falls below it and lose when it rises.{side === 'buy' && <button type="button" className="ml-2 font-semibold text-accent" onClick={() => setQty(String(shortQty))}>Buy back all</button>}</p>}
        {side === 'sell' && stock && q > openQty + 1e-9 && !shortQty && (
          <label className="-mt-2 flex items-start gap-2 text-xs text-muted">
            <input type="checkbox" checked={short} onChange={(e) => setShort(e.target.checked)} className="mt-0.5 size-4 accent-[var(--accent)]" />
            <span><b className="text-fg">Short sell.</b> You sell first and buy back later (usually the same day). It shows in your holdings as a negative quantity: a fall in price is a profit, a rise is a loss. Bought back the same day, it counts as profit or loss only, never as capital invested.</span>
          </label>
        )}
        <div className="grid grid-cols-2 gap-3">
          <Field label="Quantity"><input inputMode="decimal" value={qty} onChange={(e) => setQty(e.target.value.replace(/[^\d.]/g, ''))} className={inputCls} placeholder="0" /></Field>
          <Field label="Date"><input type="date" value={date} max={todayIst()} onChange={(e) => setDate(e.target.value)} className={inputCls} /></Field>
        </div>
        <Field label="Price" hint={priceMode === 'live' ? (ltp != null ? `Live price ${rupees(ltp)}${market.open ? '' : ' (last traded, market closed)'}` : stock?.key ? 'Fetching the live price' : stock ? 'No live price for this symbol: enter it manually.' : 'Pick a stock to fetch its price.') : 'The price you traded at.'}>
          <div className="flex gap-2">
            <div className="grid shrink-0 grid-cols-2 gap-1 rounded-lg border border-line bg-surface2 p-1">
              {(['live', 'manual'] as const).map((m) => (
                <button key={m} type="button" onClick={() => setPriceMode(m)} className={cx('min-h-8 rounded-md px-2.5 text-xs font-semibold capitalize', priceMode === m ? 'bg-surface text-fg shadow-sm' : 'text-muted')}>{m}</button>
              ))}
            </div>
            {priceMode === 'manual' ? (
              <input inputMode="decimal" value={manual} onChange={(e) => setManual(e.target.value.replace(/[^\d.]/g, ''))} className={inputCls} placeholder="0.00" />
            ) : (
              <div className="num flex min-h-10 flex-1 items-center rounded-lg border border-line bg-surface2 px-3 text-sm">{ltp != null ? rupees(ltp) : '—'}</div>
            )}
          </div>
        </Field>
        {wantsLevels && (
          <div className="grid grid-cols-2 gap-3">
            <Field label="Target (optional)" hint={targetMode === 'pct' ? (targetPx ? `Alert at ${rupees(targetPx)}` : opensShort ? 'Percent below your sell price (−1 and 1 mean the same).' : 'Percent above your buy price.') : opensShort ? 'Alert when the price falls to this.' : 'Alert when reached.'}>
              <LevelInput value={target} onChange={setTarget} mode={targetMode} onMode={setTargetMode} />
            </Field>
            <Field label="Stop loss (optional)" hint={stopMode === 'pct' ? (stopPx ? `Alert at ${rupees(stopPx)}` : opensShort ? 'Percent above your sell price.' : 'Percent below your buy price.') : opensShort ? 'Alert when the price rises to this.' : 'Alert when hit.'}>
              <LevelInput value={stop} onChange={setStop} mode={stopMode} onMode={setStopMode} />
            </Field>
          </div>
        )}
        <Field label="Note (optional)"><input value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} className={inputCls} placeholder="Why this trade" /></Field>
        <div className="flex items-center justify-between rounded-lg border border-line bg-surface2 px-3 py-2 text-sm">
          <span className="text-muted">Trade value</span>
          <span className="num font-semibold">{value != null ? rupees(value) : '—'}</span>
        </div>
        {err && <Notice tone="bear">{err}</Notice>}
      </div>
    </Modal>
  );
}

const TEMPLATE = 'Date,Stock Name,Symbol,Action,Quantity,Price (₹),Trade Value (₹)\n21-Sep-2026,National Stock Exchange of India,BOM:544937,Buy,8,1785.00,14280.00\n08-Dec-2026,Infosys,NSE:INFY,Buy,5,1212.90,6064.50\n09-Dec-2026,Infosys,NSE:INFY,Sell,5,1228.10,6140.50\n';

export function downloadText(name: string, text: string, type = 'text/csv') {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

interface Staged extends CsvTxn {
  pick: Picked | null;
  skip: boolean;
}

/** CSV import: parse, match each row to a scanned stock, let the person fix or skip rows, then save in one go. */
export function ImportDialog({ book, onClose }: { book: Book; onClose: () => void }) {
  const snap = useSnapshot();
  const { add } = useTradeMutations();
  const [rows, setRows] = useState<Staged[] | null>(null);
  const [missing, setMissing] = useState<string[]>([]);
  const [err, setErr] = useState<string | null>(null);
  const [fixing, setFixing] = useState<number | null>(null);
  const file = useRef<HTMLInputElement>(null);
  const match = useMemo(() => matchKey(snap.data?.rows ?? []), [snap.data]);

  const load = (text: string) => {
    setErr(null);
    const p = parseTxnCsv(text);
    setMissing(p.missing);
    if (p.missing.length) return setRows(null);
    setRows(p.rows.map((r) => {
      const hit = match({ symbol: r.symbol, exchange: r.exchange, name: r.name });
      const pick: Picked | null = hit ? { key: hit.key, sym: hit.sym, name: hit.name, ex: hit.ex } : r.symbol ? { key: null, sym: r.symbol, name: r.name || r.symbol, ex: r.exchange ?? 'NSE' } : null;
      return { ...r, pick, skip: r.errors.length > 0 };
    }));
  };
  const ok = rows?.filter((r) => !r.skip && !r.errors.length && r.pick) ?? [];
  const unmatched = rows?.filter((r) => !r.skip && r.pick && !r.pick.key).length ?? 0;
  const needPick = rows?.filter((r) => !r.skip && !r.errors.length && !r.pick).length ?? 0;

  const save = async () => {
    try {
      await add.mutateAsync(ok.map((r) => ({ book, instrument_key: r.pick!.key, symbol: r.pick!.sym, name: r.name || r.pick!.name, exchange: r.pick!.ex, side: r.side!, qty: r.qty!, price: r.price!, price_source: 'import', traded_on: r.date! })));
      onClose();
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Import failed.');
    }
  };

  return (
    <Modal wide title={`Import transactions · ${book === 'real' ? 'Portfolio' : 'Paper trades'}`} sub="CSV with the columns Date, Stock Name, Symbol, Action, Quantity, Price (Trade Value optional). Export the Transactions tab of your sheet as CSV and add the Symbol column next to the name." onClose={onClose}
      footer={<>
        <Button variant="quiet" onClick={() => downloadText('transactions-template.csv', TEMPLATE)}>{Icons.download} Template</Button>
        <span className="flex-1" />
        <Button onClick={onClose}>Cancel</Button>
        <Button variant="primary" disabled={!ok.length || add.isPending} onClick={() => void save()}>{add.isPending ? 'Importing' : `Import ${ok.length} row${ok.length === 1 ? '' : 's'}`}</Button>
      </>}>
      <div className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <input ref={file} type="file" accept=".csv,text/csv,text/plain" className="hidden" onChange={async (e) => { const f = e.target.files?.[0]; if (f) load(await f.text()); e.target.value = ''; }} />
          <Button onClick={() => file.current?.click()}>{Icons.upload} Choose CSV file</Button>
          <span className="text-xs text-muted">or paste the rows below (with the header row)</span>
        </div>
        {!rows && <textarea rows={6} onChange={(e) => e.target.value.trim() && load(e.target.value)} placeholder={TEMPLATE} className={cx(inputCls, 'min-h-32 py-2 font-mono text-xs')} />}
        {missing.length > 0 && <Notice tone="bear">Missing column{missing.length > 1 ? 's' : ''}: {missing.join(', ')}. The first row must be the header.</Notice>}
        {rows && (
          <>
            <div className="flex flex-wrap gap-2 text-xs">
              <Chip tone="bull">{ok.length} ready</Chip>
              {unmatched > 0 && <Chip tone="warn">{unmatched} not in the scanned list (no live price)</Chip>}
              {needPick > 0 && <Chip tone="warn">{needPick} need a stock</Chip>}
              {rows.some((r) => r.errors.length) && <Chip tone="bear">{rows.filter((r) => r.errors.length).length} with errors (skipped)</Chip>}
              <button type="button" className="ml-auto font-semibold text-accent" onClick={() => setRows(null)}>Start over</button>
            </div>
            <div className="overflow-x-auto rounded-lg border border-line">
              <table className="data-table num w-full min-w-[720px] text-sm">
                <thead><tr className="text-left"><th>Line</th><th>Date</th><th>As written</th><th>Matched stock</th><th>Action</th><th className="text-right">Qty</th><th className="text-right">Price</th><th className="text-right">Value</th><th></th></tr></thead>
                <tbody>
                  {rows.map((r, i) => (
                    <tr key={r.line} className={cx(r.skip && 'opacity-50')}>
                      <td className="text-muted">{r.line}</td>
                      <td>{r.date ?? '—'}</td>
                      <td className="max-w-48 truncate" title={`${r.name} ${r.symbol}`}>{r.name || r.symbol}{r.symbol && r.name ? <span className="text-muted"> · {r.symbol}</span> : null}</td>
                      <td>
                        {r.errors.length ? <span className="text-xs text-bear">{r.errors.join('; ')}</span> : fixing === i ? (
                          <div className="w-64"><StockPicker value={null} autoFocus onPick={(p) => { setRows((x) => x!.map((y, j) => (j === i ? { ...y, pick: p } : y))); setFixing(null); }} /></div>
                        ) : (
                          <button type="button" onClick={() => setFixing(i)} className="text-left hover:underline">
                            {r.pick ? <><b>{r.pick.sym}</b>{!r.pick.key && <span className="ml-1 text-xs text-warn">unlisted</span>}</> : <span className="text-xs font-semibold text-warn">Pick a stock</span>}
                          </button>
                        )}
                      </td>
                      <td className={r.side === 'buy' ? 'text-bull' : 'text-bear'}>{r.side ?? '—'}</td>
                      <td className="text-right">{r.qty ?? '—'}</td>
                      <td className="text-right">{r.price != null ? rupees(r.price) : '—'}</td>
                      <td className="text-right">{r.qty && r.price ? rupees(r.qty * r.price) : '—'}</td>
                      <td>{!r.errors.length && <button type="button" className="text-xs text-muted hover:text-fg" onClick={() => setRows((x) => x!.map((y, j) => (j === i ? { ...y, skip: !y.skip } : y)))}>{r.skip ? 'Include' : 'Skip'}</button>}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="text-xs text-muted">Click a matched stock to change it. Rows are saved as entered; sells larger than what you hold at that date are flagged on the Portfolio page and the extra is ignored.</p>
          </>
        )}
        {err && <Notice tone="bear">{err}</Notice>}
      </div>
    </Modal>
  );
}
