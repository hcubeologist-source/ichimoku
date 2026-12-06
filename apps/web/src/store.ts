import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { Liquidity } from '@ichimoku/core';

export interface Filters {
  search: string;
  bands: string[]; // empty = bullish bands only
  liq: Liquidity[]; // empty = any
  exchange: 'ALL' | 'NSE' | 'BSE';
  confirmedOnly: boolean;
  watchlistOnly: boolean;
  sort: 'rank' | 'score' | 'kijun' | 'rvol' | 'turnover';
}

export const DEFAULT_FILTERS: Filters = { search: '', bands: [], liq: [], exchange: 'ALL', confirmedOnly: false, watchlistOnly: false, sort: 'rank' };

export interface Settings {
  capital: number;
  riskPct: number;
  maxPositionPct: number;
  theme: 'dark' | 'light';
}
export const DEFAULT_SETTINGS: Settings = { capital: 500_000, riskPct: 0.75, maxPositionPct: 20, theme: 'dark' };

interface UI {
  settings: Settings;
  setSettings: (s: Partial<Settings>) => void;
  watchlist: string[];
  filters: Filters;
  toggleWatch: (key: string) => void;
  setFilters: (f: Partial<Filters>) => void;
  resetFilters: () => void;
}

export const useUI = create<UI>()(
  persist(
    (set) => ({
      settings: DEFAULT_SETTINGS,
      setSettings: (v) => set((s) => ({ settings: { ...s.settings, ...v } })),
      watchlist: [],
      filters: DEFAULT_FILTERS,
      toggleWatch: (key) => set((s) => ({ watchlist: s.watchlist.includes(key) ? s.watchlist.filter((k) => k !== key) : [...s.watchlist, key] })),
      setFilters: (f) => set((s) => ({ filters: { ...s.filters, ...f } })),
      resetFilters: () => set({ filters: DEFAULT_FILTERS }),
    }),
    { name: 'ichimoku-ui', merge: (p, c) => ({ ...c, ...(p as object), settings: { ...DEFAULT_SETTINGS, ...((p as { settings?: Settings })?.settings ?? {}) } }) },
  ),
);
