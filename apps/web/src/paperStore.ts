import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { PaperTrade } from '@ichimoku/core';

/**
 * Paper trades live in this browser (localStorage), like the watchlist. There is no server copy: use Export to back up
 * or move them to another device. Nothing here can reach a broker.
 */
interface PaperState {
  trades: PaperTrade[];
  add: (t: PaperTrade) => void;
  update: (t: PaperTrade) => void;
  /** Bulk replace evaluated trades (only when something changed). */
  replaceMany: (ts: PaperTrade[]) => void;
  remove: (id: string) => void;
  setNote: (id: string, note: string) => void;
  importAll: (ts: PaperTrade[]) => number;
}

const valid = (t: unknown): t is PaperTrade => {
  const x = t as PaperTrade;
  return !!x && typeof x.id === 'string' && typeof x.key === 'string' && Number.isFinite(x.trigger) && Number.isFinite(x.stop) && Number.isFinite(x.qty) && Array.isArray(x.legs);
};

export const usePaper = create<PaperState>()(
  persist(
    (set) => ({
      trades: [],
      add: (t) => set((s) => ({ trades: [t, ...s.trades] })),
      update: (t) => set((s) => ({ trades: s.trades.map((x) => (x.id === t.id ? t : x)) })),
      replaceMany: (ts) => set((s) => {
        const m = new Map(ts.map((t) => [t.id, t]));
        return { trades: s.trades.map((x) => m.get(x.id) ?? x) };
      }),
      remove: (id) => set((s) => ({ trades: s.trades.filter((x) => x.id !== id) })),
      setNote: (id, note) => set((s) => ({ trades: s.trades.map((x) => (x.id === id ? { ...x, note: note.slice(0, 2000) } : x)) })),
      importAll: (ts) => {
        const ok = ts.filter(valid);
        set((s) => {
          const have = new Set(s.trades.map((t) => t.id));
          return { trades: [...ok.filter((t) => !have.has(t.id)), ...s.trades] };
        });
        return ok.length;
      },
    }),
    { name: 'ichimoku-paper', version: 1 },
  ),
);
