import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { AlertSeverity, NewAlert, PersonalKind } from '@ichimoku/core';

export { dayLevels, priceAlerts, setupAlerts, type AlertKind } from '@ichimoku/core';
export interface Alert extends Omit<NewAlert, 'kind'> {
  kind: NewAlert['kind'] | PersonalKind;
  ts: number;
  read: boolean;
  severity?: AlertSeverity;
  relevance?: number;
  action?: string;
}
export type LocalAlert = Omit<Alert, 'ts' | 'read'>;

interface AlertStore {
  items: Alert[];
  /** Dedupe ids already fired, with when. */
  fired: Record<string, number>;
  /** Verdicts at the last snapshot seen, to detect setup changes. Null until the first snapshot. */
  verdicts: Record<string, string> | null;
  verdictDate: string;
  add: (a: LocalAlert[], now?: number) => Alert[];
  setVerdicts: (v: Record<string, string>, date: string) => void;
  markAllRead: () => void;
  markRead: (id: string) => void;
  clear: () => void;
}

export const useAlerts = create<AlertStore>()(
  persist(
    (set, get) => ({
      items: [],
      fired: {},
      verdicts: null,
      verdictDate: '',
      add: (list, now = Date.now()) => {
        const { fired, items } = get();
        const fresh = list.filter((a) => !fired[a.id]);
        if (!fresh.length) return [];
        const nf = { ...fired };
        for (const a of fresh) nf[a.id] = now;
        // Forget dedupe ids after 10 days so the map stays small.
        for (const [k, t] of Object.entries(nf)) if (t < now - 10 * 86_400_000) delete nf[k];
        const added = fresh.map((a) => ({ ...a, ts: now, read: false }));
        set({ fired: nf, items: [...added, ...items].slice(0, 150) });
        return added;
      },
      setVerdicts: (verdicts, verdictDate) => set({ verdicts, verdictDate }),
      markAllRead: () => set((s) => ({ items: s.items.map((i) => ({ ...i, read: true })) })),
      markRead: (id) => set((s) => ({ items: s.items.map((i) => (i.id === id ? { ...i, read: true } : i)) })),
      clear: () => set({ items: [] }),
    }),
    { name: 'ichimoku-alerts' },
  ),
);
