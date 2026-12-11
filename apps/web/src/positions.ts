/**
 * Holdings, live values and trend health for the person shown (own data, or an admin's View as). One place, so the
 * Dashboard, Portfolio, Paper trades, Watchlist and the in-tab alerts agree on every number.
 */
import { useMemo } from 'react';
import { actionFor, healthOf, holdingsOf, priceView, stubRow, summarize, toBoardRow, valueHoldings, type BoardRow, type Book, type Health, type MyStock, type PortfolioSummary, type SnapshotRow, type Txn, type ValuedPosition, type WatchMeta } from '@ichimoku/core';
import { useLiveQuotes, useMarket, useSnapshot } from './data';
import { toTxn, todayIst, useTrades, useWatchRows, type TradeRow } from './userdata';
import { lastSessionDate } from './sessionDate';
import { useOwnerId, useReadOnly } from './supabase';
import { useUI } from './store';

/** Live board rows for any keys (snapshot facts + live price), including stocks the snapshot skipped. */
export function useBoardRows(keys: string[], meta?: Record<string, WatchMeta>) {
  const snap = useSnapshot();
  const market = useMarket();
  const live = useLiveQuotes(keys, market.tokenValid && keys.length > 0);
  const byKey = useMemo(() => new Map((snap.data?.rows ?? []).map((r) => [r.key, r])), [snap.data]);
  const map = useMemo(() => {
    const qm = new Map((live.data?.quotes ?? []).map((q) => [q.key, q]));
    const m = new Map<string, BoardRow>();
    for (const k of keys) {
      const row = byKey.get(k) ?? stubRow(k, meta?.[k], qm.get(k));
      m.set(k, toBoardRow(row, qm.get(k), meta?.[k]));
    }
    return m;
  }, [keys, byKey, live.data, meta]);
  return { map, rows: byKey, live, snap };
}

export interface BookView {
  rows: TradeRow[];
  txns: Txn[];
  positions: ValuedPosition[];
  summary: PortfolioSummary;
  /** IST date of the session "today" refers to. */
  session: string;
  board: Map<string, BoardRow>;
  loading: boolean;
  error: unknown;
}

export function useBook(book: Book): BookView {
  const trades = useTrades(book);
  const rows = useMemo(() => trades.data ?? [], [trades.data]);
  const today = todayIst();
  const txns = useMemo(() => rows.map(toTxn), [rows]);
  const keys = useMemo(() => [...new Set(holdingsOf(txns, today).filter((h) => h.status === 'OPEN' && h.key).map((h) => h.key!))].sort(), [txns, today]);
  const { map } = useBoardRows(keys);
  // "Today" means the last trading session the prices belong to (yesterday after the close or before the open), not
  // the calendar day: trades of that session count as bought/sold "today", and the change is against the session before.
  const session = useMemo(() => {
    let d = '';
    for (const b of map.values()) if (b.quote?.session && b.quote.session > d) d = b.quote.session;
    // The provider did not say (older server, or no quotes): the latest session by the clock.
    return d && d <= today ? d : lastSessionDate(Date.now());
  }, [map, today]);
  const base = useMemo(() => holdingsOf(txns, session), [txns, session]);
  const positions = useMemo(() => valueHoldings(base, (h) => {
    const b = h.key ? map.get(h.key) : undefined;
    if (!b || !(b.ltp > 0) || !b.row.date && !b.quote) return null;
    // Same previous close as every other screen: the session the price belongs to against the one before it (never
    // the snapshot's own older pair, which made a stale snapshot report a two-day move as "today").
    return { ltp: b.ltp, prevClose: priceView(b.row, b.quote).prevClose };
  }), [base, map]);
  const summary = useMemo(() => summarize(txns, positions, session), [txns, positions, session]);
  return { rows, txns, positions, summary, session, board: map, loading: trades.isLoading, error: trades.error };
}

export type StepTone = 'bull' | 'bear' | 'warn' | 'muted';
export interface NextStep {
  label: string;
  text: string;
  tone: StepTone;
}

/** One-word verdict and the ideal next step for a stock on someone's list. */
export function nextStep(s: MyStock, h: Health): NextStep {
  const pos = s.real ?? s.paper;
  const owned = pos?.status === 'OPEN';
  const short = owned && pos!.qty < 0;
  switch (h.level) {
    case 'EXIT':
      return { label: short ? 'Cover' : owned ? 'Exit' : 'Avoid', text: actionFor('exit', s, h), tone: 'bear' };
    case 'WEAK':
      return { label: owned ? 'Tighten stop' : 'Wait', text: actionFor('weak', s, h), tone: 'warn' };
    case 'STRONG':
      return { label: owned ? 'Hold' : 'Buy zone', text: actionFor('strong', s, h), tone: 'bull' };
    default: {
      if (short) return { label: 'Hold short', text: 'Hold the short; nothing to do today.', tone: 'muted' };
      const k = h.kijun && h.kijun < s.b.ltp ? ` Stop under Kijun at ₹${h.kijun.toFixed(2)}.` : '';
      return owned ? { label: 'Hold', text: `Hold; nothing to do today.${k}`, tone: 'muted' } : { label: 'Watch', text: 'Watch: a buy needs a score of 6+ above the cloud.', tone: 'muted' };
    }
  }
}

export interface MyRow extends MyStock {
  health: Health;
  step: NextStep;
}

/** Everything on a person's list: watchlist, open investments, open paper trades, each with health and next step. */
export function useMyStocks() {
  const owner = useOwnerId();
  const readOnly = useReadOnly();
  const ownList = useUI((s) => s.watchlist);
  const ownMeta = useUI((s) => s.watchMeta);
  const other = useWatchRows(owner, readOnly);
  const watchlist = readOnly ? (other.data ?? []).map((w) => w.key) : ownList;
  const meta = useMemo(() => (readOnly ? Object.fromEntries((other.data ?? []).map((w) => [w.key, w.meta])) : ownMeta), [readOnly, other.data, ownMeta]);
  const real = useBook('real');
  const paper = useBook('paper');
  const keys = useMemo(() => {
    const open = (p: ValuedPosition[]) => p.filter((h) => h.status === 'OPEN' && h.key).map((h) => h.key!);
    return [...new Set([...watchlist, ...open(real.positions), ...open(paper.positions)])].sort();
  }, [watchlist, real.positions, paper.positions]);
  const { map } = useBoardRows(keys, meta);
  const items = useMemo((): MyRow[] => keys.map((k) => {
    const b = map.get(k)!;
    const r = real.positions.find((h) => h.key === k && h.status === 'OPEN');
    const p = paper.positions.find((h) => h.key === k && h.status === 'OPEN');
    const s: MyStock = { b, real: r, paper: p, watched: watchlist.includes(k) };
    const held = r ?? p;
    const health = healthOf(b, { stop: held?.stop, short: !!held && held.qty < 0 });
    return { ...s, health, step: nextStep(s, health) };
  }).filter((x) => !!x.b), [keys, map, real.positions, paper.positions, watchlist]);
  return { items, real, paper, watchlist, meta };
}

export const matchKey = (rows: readonly SnapshotRow[]) => {
  const norm = (s: string) => s.toLowerCase().replace(/\b(limited|ltd|india|of|the|and|co|company|corporation|corp)\b/g, '').replace(/[^a-z0-9]/g, '');
  const bySym = new Map(rows.map((r) => [`${r.ex}:${r.sym.toUpperCase()}`, r]));
  const anySym = new Map(rows.map((r) => [r.sym.toUpperCase(), r]));
  const byName = new Map(rows.map((r) => [norm(r.name), r]));
  return (o: { symbol: string; exchange: 'NSE' | 'BSE' | null; name: string }): SnapshotRow | null => {
    const s = o.symbol.toUpperCase();
    if (s) {
      const hit = (o.exchange && bySym.get(`${o.exchange}:${s}`)) || anySym.get(s);
      if (hit) return hit;
    }
    if (o.name) {
      const n = norm(o.name);
      const exact = byName.get(n);
      if (exact) return exact;
      if (n.length >= 4) {
        const starts = rows.filter((r) => norm(r.name).startsWith(n) || n.startsWith(norm(r.name)) && norm(r.name).length >= 5);
        if (starts.length === 1) return starts[0]!;
      }
    }
    return null;
  };
};
