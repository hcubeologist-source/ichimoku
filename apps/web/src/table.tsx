/**
 * Table building blocks shared by every list: click-to-sort headers (first click high to low, second click low to
 * high, and so on) and the ⓘ button that explains each metric from the shared glossary (the same text the MCP
 * returns to AI agents).
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { GLOSSARY, type MetricId } from '@ichimoku/core';
import { cx } from './ui';

export type SortDir = 'desc' | 'asc';
export interface SortState<K extends string> {
  key: K;
  dir: SortDir;
}

/** Sort state persisted per table in localStorage. Clicking a new column sorts it high to low; clicking again flips. */
export function useSort<K extends string>(id: string, initial: SortState<K>, valid: readonly K[]) {
  const storageKey = `sort:${id}`;
  const [s, setS] = useState<SortState<K>>(() => {
    try {
      const v = JSON.parse(localStorage.getItem(storageKey) ?? 'null') as SortState<K> | null;
      if (v && valid.includes(v.key) && (v.dir === 'asc' || v.dir === 'desc')) return v;
    } catch {
      /* ignore */
    }
    return initial;
  });
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(s));
    } catch {
      /* ignore */
    }
  }, [s, storageKey]);
  const toggle = (key: K) => setS((cur) => (cur.key === key ? { key, dir: cur.dir === 'desc' ? 'asc' : 'desc' } : { key, dir: 'desc' }));
  return { sort: s, toggle, set: setS };
}

/**
 * Sort by a numeric (or string) value. Rows without a value always go last, in either direction, so "low to high"
 * never starts with a column of dashes. Ties keep the order given by `tie` (or the input order).
 */
export function sortBy<T>(rows: readonly T[], get: (x: T) => number | string | null | undefined, dir: SortDir, tie?: (a: T, b: T) => number): T[] {
  const m = dir === 'desc' ? -1 : 1;
  return rows
    .map((x, i) => ({ x, v: get(x), i }))
    .sort((a, b) => {
      const an = a.v == null || (typeof a.v === 'number' && !Number.isFinite(a.v));
      const bn = b.v == null || (typeof b.v === 'number' && !Number.isFinite(b.v));
      if (an || bn) return an === bn ? (tie ? tie(a.x, b.x) : a.i - b.i) : an ? 1 : -1;
      const c = typeof a.v === 'string' ? (a.v as string).localeCompare(b.v as string) : (a.v as number) - (b.v as number);
      return c !== 0 ? m * c : tie ? tie(a.x, b.x) : a.i - b.i;
    })
    .map((y) => y.x);
}

/**
 * ⓘ button: opens a small card with what the metric is, how it is calculated and how to use it. The card is rendered
 * into document.body (fixed position, kept inside the viewport), so a table's scroll area or later rows can never clip
 * or cover it.
 */
export function Info({ id, className }: { id: MetricId; className?: string }) {
  const [pos, setPos] = useState<{ top: number; left: number; width: number; above: boolean } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const g = GLOSSARY[id];
  const place = () => {
    const r = btn.current?.getBoundingClientRect();
    if (!r) return;
    const width = Math.min(320, window.innerWidth - 16);
    const left = Math.min(Math.max(8, r.left + r.width / 2 - width / 2), window.innerWidth - width - 8);
    const above = r.bottom + 260 > window.innerHeight && r.top > 260;
    setPos({ top: above ? r.top - 6 : r.bottom + 6, left, width, above });
  };
  const open = !!pos;
  const placeRef = useRef(place);
  placeRef.current = place;
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !card.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node)) setPos(null);
    };
    // Follow the button when the page scrolls or resizes (a phone's address bar does both), rather than closing.
    const follow = () => placeRef.current();
    document.addEventListener('mousedown', close);
    document.addEventListener('keydown', close);
    window.addEventListener('scroll', follow, true);
    window.addEventListener('resize', follow);
    return () => {
      document.removeEventListener('mousedown', close);
      document.removeEventListener('keydown', close);
      window.removeEventListener('scroll', follow, true);
      window.removeEventListener('resize', follow);
    };
  }, [open]);
  return (
    <span className={cx('inline-flex normal-case tracking-normal', className)}>
      <button
        ref={btn}
        type="button"
        aria-label={`What is ${g.label}?`}
        aria-expanded={!!pos}
        onClick={(e) => {
          e.stopPropagation();
          e.preventDefault();
          if (pos) setPos(null);
          else place();
        }}
        className="grid size-5 place-items-center rounded-full border border-line text-[10px] font-bold leading-none text-muted hover:border-fg hover:text-fg"
      >
        i
      </button>
      {pos &&
        createPortal(
          <div
            ref={card}
            role="dialog"
            aria-label={g.label}
            style={{ position: 'fixed', top: pos.top, left: pos.left, width: pos.width, transform: pos.above ? 'translateY(-100%)' : undefined }}
            className="z-[100] max-h-[70vh] overflow-y-auto rounded-xl border border-line bg-surface p-3 text-left text-xs font-normal normal-case leading-relaxed tracking-normal text-fg shadow-2xl"
          >
            <p className="text-sm font-semibold">{g.label}</p>
            <p className="mt-1 text-muted">{g.what}</p>
            <p className="mt-2"><b>How it is calculated.</b> {g.how}</p>
            <p className="mt-2"><b>How to use it.</b> {g.use}</p>
          </div>,
          document.body,
        )}
    </span>
  );
}

/** A sortable column header with its ⓘ. */
export function SortHead<K extends string>({ k, sort, onSort, info, children, className, align = 'left' }: { k: K; sort: SortState<K>; onSort: (k: K) => void; info?: MetricId; children: ReactNode; className?: string; align?: 'left' | 'right' }) {
  const active = sort.key === k;
  return (
    <span className={cx('flex items-center gap-1', align === 'right' && 'justify-end', className)} aria-sort={active ? (sort.dir === 'desc' ? 'descending' : 'ascending') : 'none'} role="columnheader">
      <button type="button" onClick={() => onSort(k)} title={active ? (sort.dir === 'desc' ? 'Sorted high to low: click for low to high' : 'Sorted low to high: click for high to low') : 'Sort high to low'} className={cx('inline-flex items-center gap-0.5 uppercase hover:text-fg', active && 'text-fg')}>
        {children}
        <span aria-hidden className={cx('text-[9px]', !active && 'opacity-0')}>{sort.dir === 'desc' ? '▼' : '▲'}</span>
      </button>
      {info && <Info id={info} />}
    </span>
  );
}

/** Mobile sort control: the same sort state as the headers, as a select plus a direction toggle. */
export function MobileSort<K extends string>({ sort, set, options }: { sort: SortState<K>; set: (s: SortState<K>) => void; options: Record<K, string> }) {
  return (
    <div className="flex items-center gap-1 sm:hidden">
      <select aria-label="Sort by" value={sort.key} onChange={(e) => set({ key: e.target.value as K, dir: 'desc' })} className="min-h-10 rounded-xl border border-line bg-surface2 px-2 text-sm">
        {(Object.keys(options) as K[]).map((k) => <option key={k} value={k}>{options[k]}</option>)}
      </select>
      <button type="button" onClick={() => set({ ...sort, dir: sort.dir === 'desc' ? 'asc' : 'desc' })} aria-label={sort.dir === 'desc' ? 'High to low: switch to low to high' : 'Low to high: switch to high to low'} className="min-h-10 rounded-xl border border-line px-3 text-sm">
        {sort.dir === 'desc' ? '▼' : '▲'}
      </button>
    </div>
  );
}

/** Filter chip (toggle). */
export function Chip({ on, onClick, children, title, count }: { on: boolean; onClick: () => void; children: ReactNode; title?: string; count?: number }) {
  return (
    <button type="button" aria-pressed={on} onClick={onClick} title={title} className={cx('inline-flex min-h-10 items-center gap-1.5 rounded-xl border px-3 text-sm', on ? 'border-fg bg-fg text-bg' : 'border-line text-muted hover:text-fg')}>
      {children}
      {count != null && <span className={cx('num text-xs', on ? 'opacity-70' : 'opacity-60')}>{count}</span>}
    </button>
  );
}

/** Segmented control (one of several). */
export function Segmented<K extends string>({ value, onChange, options, label }: { value: K; onChange: (k: K) => void; options: { k: K; label: ReactNode; tone?: 'bull' | 'bear' }[]; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="inline-flex rounded-xl border border-line p-0.5">
      {options.map((o) => (
        <button key={o.k} type="button" role="radio" aria-checked={value === o.k} onClick={() => onChange(o.k)}
          className={cx('min-h-9 rounded-lg px-3 text-sm font-medium', value === o.k ? (o.tone === 'bull' ? 'bg-bull/15 text-bull' : o.tone === 'bear' ? 'bg-bear/15 text-bear' : 'bg-surface2 text-fg') : 'text-muted hover:text-fg')}>
          {o.label}
        </button>
      ))}
    </div>
  );
}
