import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { DEFAULT_ALERTS, type AlertPrefs, type WatchMeta } from '@ichimoku/core';

export { DEFAULT_ALERTS, type AlertPrefs, type WatchMeta };

export interface Filters {
  search: string;
  bands: string[]; // empty = bullish bands only
  exchange: 'ALL' | 'NSE' | 'BSE';
  /** Tradable now: confirmed on two closes, score 6+, liquidity not poor, not more than 6% above Kijun. */
  best: boolean;
  watchlistOnly: boolean;
  /** Setup alignment started within the last 5 sessions. */
  fresh: boolean;
  /** 0-2% above Kijun: tight stop possible. */
  nearKijun: boolean;
  sort: 'best' | 'score' | 'upside' | 'rr' | 'win' | 'since' | 'turnover';
}

export const DEFAULT_FILTERS: Filters = { search: '', bands: [], exchange: 'ALL', best: true, watchlistOnly: false, fresh: false, nearKijun: false, sort: 'best' };

export interface Settings {
  capital: number;
  riskPct: number;
  maxPositionPct: number;
  theme: 'dark' | 'light';
  /** User attests they check results/board-meeting dates themselves (no free source lists them). */
  userChecksEvents: boolean;
}
export const DEFAULT_SETTINGS: Settings = { capital: 500_000, riskPct: 0.75, maxPositionPct: 20, theme: 'dark', userChecksEvents: false };

interface UI {
  settings: Settings;
  setSettings: (s: Partial<Settings>) => void;
  watchlist: string[];
  watchMeta: Record<string, WatchMeta>;
  alertPrefs: AlertPrefs;
  setAlertPrefs: (p: Partial<AlertPrefs>) => void;
  /** Last local change of synced state (watchlist, watchMeta, alertPrefs), epoch ms. */
  updatedAt: number;
  /** Random code that names this person's synced state on the server. */
  syncId: string;
  setSyncId: (id: string) => void;
  /** Replace synced state with a newer copy from the server (does not bump updatedAt). */
  adopt: (s: { watchlist: string[]; watchMeta?: Record<string, WatchMeta>; alertPrefs?: Partial<AlertPrefs>; updatedAt: number }) => void;
  /** Verdict per stock when the user last acknowledged alerts. */
  seen: Record<string, string>;
  setSeen: (m: Record<string, string>) => void;
  filters: Filters;
  toggleWatch: (key: string, meta?: { price?: number | null; band?: string; sym?: string; name?: string }) => void;
  setFilters: (f: Partial<Filters>) => void;
  resetFilters: () => void;
}

/** Saved filters from older versions may carry keys or sort values that no longer exist: keep only known ones. */
function cleanFilters(f: Partial<Filters> | undefined): Filters {
  const out = { ...DEFAULT_FILTERS };
  for (const k of Object.keys(DEFAULT_FILTERS) as (keyof Filters)[]) if (f && f[k] !== undefined && typeof f[k] === typeof DEFAULT_FILTERS[k]) (out as Record<string, unknown>)[k] = f[k];
  if (!['best', 'score', 'upside', 'rr', 'win', 'since', 'turnover'].includes(out.sort)) out.sort = 'best';
  return out;
}

export function newSyncId(): string {
  const b = crypto.getRandomValues(new Uint8Array(18));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export const useUI = create<UI>()(
  persist(
    (set) => ({
      settings: DEFAULT_SETTINGS,
      setSettings: (v) => set((s) => ({ settings: { ...s.settings, ...v } })),
      watchlist: [],
      watchMeta: {},
      alertPrefs: DEFAULT_ALERTS,
      setAlertPrefs: (p) => set((s) => ({ alertPrefs: { ...s.alertPrefs, ...p }, updatedAt: Date.now() })),
      updatedAt: 0,
      syncId: '',
      setSyncId: (syncId) => set({ syncId }),
      adopt: (x) =>
        set((s) => ({
          watchlist: [...new Set(x.watchlist)],
          watchMeta: x.watchMeta ?? s.watchMeta,
          alertPrefs: { ...DEFAULT_ALERTS, ...s.alertPrefs, ...(x.alertPrefs ?? {}) },
          updatedAt: x.updatedAt,
        })),
      seen: {},
      setSeen: (seen) => set({ seen }),
      filters: DEFAULT_FILTERS,
      toggleWatch: (key, meta) =>
        set((s) => {
          const on = s.watchlist.includes(key);
          const watchMeta = { ...s.watchMeta };
          if (on) delete watchMeta[key];
          else watchMeta[key] = { at: Date.now(), price: meta?.price ?? null, band: meta?.band, sym: meta?.sym, name: meta?.name };
          return { watchlist: on ? s.watchlist.filter((k) => k !== key) : [...s.watchlist, key], watchMeta, updatedAt: Date.now() };
        }),
      setFilters: (f) => set((s) => ({ filters: { ...s.filters, ...f } })),
      resetFilters: () => set({ filters: DEFAULT_FILTERS }),
    }),
    {
      name: 'ichimoku-ui',
      merge: (p, c) => {
        const x = (p ?? {}) as Partial<UI>;
        return {
          ...c,
          ...x,
          settings: { ...DEFAULT_SETTINGS, ...(x.settings ?? {}) },
          filters: cleanFilters(x.filters),
          alertPrefs: { ...DEFAULT_ALERTS, ...(x.alertPrefs ?? {}) },
          watchMeta: x.watchMeta ?? {},
          syncId: x.syncId || newSyncId(),
          updatedAt: x.updatedAt ?? (x.watchlist?.length ? 1 : 0),
        };
      },
    },
  ),
);
