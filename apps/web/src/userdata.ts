/**
 * Per-person data in Supabase: trades (real investments and paper trades), watchlist, alert preferences and the
 * notification inbox. The zustand UI store keeps the signed-in person's watchlist and alert preferences in memory for
 * the rest of the app (stars, alert engine); this module loads them after sign-in and writes every change back.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DEFAULT_ALERTS, istDate, type AlertPrefs, type Book, type PaperTrade, type Txn, type WatchMeta } from '@ichimoku/core';
import { sb, useOwnerId, useSession } from './supabase';
import { useUI } from './store';

// ---- trades ----------------------------------------------------------------------------------------------------

export interface TradeRow {
  id: string;
  user_id: string;
  book: Book;
  instrument_key: string | null;
  symbol: string;
  name: string | null;
  exchange: string | null;
  side: 'buy' | 'sell';
  qty: number;
  price: number;
  price_source: 'live' | 'manual' | 'import';
  traded_on: string;
  charges: number;
  target: number | null;
  stop: number | null;
  note: string | null;
  created_at: string;
}
export type NewTrade = Omit<TradeRow, 'id' | 'user_id' | 'created_at' | 'charges' | 'note' | 'target' | 'stop' | 'exchange'> & Partial<Pick<TradeRow, 'charges' | 'note' | 'target' | 'stop' | 'exchange'>>;

export const toTxn = (r: TradeRow): Txn => ({
  id: r.id, book: r.book, key: r.instrument_key, symbol: r.symbol, name: r.name, side: r.side, qty: Number(r.qty), price: Number(r.price), date: r.traded_on,
  charges: Number(r.charges) || 0, target: r.target == null ? null : Number(r.target), stop: r.stop == null ? null : Number(r.stop), createdAt: r.created_at,
});

export function useTrades(book: Book | 'all' = 'all') {
  const owner = useOwnerId();
  return useQuery({
    queryKey: ['trades', owner],
    enabled: !!owner,
    staleTime: 30_000,
    queryFn: async () => {
      const { data, error } = await sb.from('trades').select('*').eq('user_id', owner!).order('traded_on').order('created_at');
      if (error) throw error;
      return data as TradeRow[];
    },
    select: (rows) => (book === 'all' ? rows : rows.filter((r) => r.book === book)),
  });
}

export function useTradeMutations() {
  const qc = useQueryClient();
  const owner = useSession((s) => s.session?.user.id);
  const done = () => qc.invalidateQueries({ queryKey: ['trades'] });
  const add = useMutation({
    mutationFn: async (rows: NewTrade[]) => {
      if (!rows.length) return 0;
      for (let i = 0; i < rows.length; i += 500) {
        // One batch shares a timestamp, so stamp each row 1 ms apart: same-day trades keep the order they were entered or imported in.
        const t0 = Date.now() + i;
        const { error } = await sb.from('trades').insert(rows.slice(i, i + 500).map((r, j) => ({ ...r, user_id: owner, created_at: new Date(t0 + j).toISOString() })));
        if (error) throw error;
      }
      return rows.length;
    },
    onSuccess: done,
  });
  const update = useMutation({
    mutationFn: async ({ id, patch }: { id: string; patch: Partial<NewTrade> }) => {
      const { error } = await sb.from('trades').update(patch).eq('id', id);
      if (error) throw error;
    },
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: async (ids: string[]) => {
      const { error } = await sb.from('trades').delete().in('id', ids);
      if (error) throw error;
    },
    onSuccess: done,
  });
  return { add, update, remove };
}

// ---- watchlist -------------------------------------------------------------------------------------------------

interface WatchRow {
  instrument_key: string;
  symbol: string;
  name: string | null;
  added_at: string;
  added_price: number | null;
}

/** Someone else's watchlist (admin View as); one's own lives in the UI store. */
export function useWatchRows(owner: string | null, enabled: boolean) {
  return useQuery({
    queryKey: ['watchlist', owner],
    enabled: enabled && !!owner,
    queryFn: async () => {
      const { data, error } = await sb.from('watchlist').select('instrument_key, symbol, name, added_at, added_price').eq('user_id', owner!).order('added_at');
      if (error) throw error;
      return (data as WatchRow[]).map((w) => ({ key: w.instrument_key, meta: { at: Date.parse(w.added_at), price: w.added_price == null ? null : Number(w.added_price), sym: w.symbol, name: w.name ?? undefined } satisfies WatchMeta }));
    },
  });
}

// ---- alert preferences, notifications -----------------------------------------------------------------------------

export interface NotificationRow {
  id: number;
  dedupe_key: string;
  kind: string;
  severity: 'critical' | 'warning' | 'info' | 'positive';
  relevance: number;
  instrument_key: string | null;
  symbol: string | null;
  title: string;
  body: string;
  action: string | null;
  created_at: string;
  read_at: string | null;
}

export function useNotifications() {
  const owner = useOwnerId();
  return useQuery({
    queryKey: ['notifications', owner],
    enabled: !!owner,
    refetchInterval: 60_000,
    queryFn: async () => {
      const { data, error } = await sb.from('notifications').select('*').eq('user_id', owner!).order('created_at', { ascending: false }).limit(300);
      if (error) throw error;
      // Another device may have pressed "Clear all": pick up its time (own account only; View as stays as it is).
      if (owner === useSession.getState().session?.user.id) {
        const p = await sb.from('alert_prefs').select('prefs').eq('user_id', owner!).maybeSingle();
        const at = Number((p.data?.prefs as { clearedAt?: number } | undefined)?.clearedAt) || 0;
        if (at > (useUI.getState().alertPrefs.clearedAt ?? 0)) useUI.setState((s) => ({ alertPrefs: { ...s.alertPrefs, clearedAt: at } }));
      }
      return data as NotificationRow[];
    },
  });
}

export function useNotificationMutations() {
  const qc = useQueryClient();
  const done = () => qc.invalidateQueries({ queryKey: ['notifications'] });
  const markRead = useMutation({
    mutationFn: async (ids: number[] | 'all') => {
      const me = useSession.getState().session?.user.id;
      let q = sb.from('notifications').update({ read_at: new Date().toISOString() }).is('read_at', null).eq('user_id', me!);
      if (ids !== 'all') q = q.in('id', ids);
      const { error } = await q;
      if (error) throw error;
    },
    onSuccess: done,
  });
  const remove = useMutation({
    mutationFn: async (ids: number[]) => {
      const { error } = await sb.from('notifications').delete().in('id', ids);
      if (error) throw error;
    },
    onSuccess: done,
  });
  return { markRead, remove };
}

// ---- sync of the signed-in person's watchlist and alert preferences ----------------------------------------------

const LEGACY_DONE = 'ichimoku-legacy-imported';
let unsub: (() => void) | null = null;
let stopExtra: (() => void) | null = null;
let syncing = false;

/** After sign-in: load the person's watchlist and alert prefs into the UI store and keep the server in step. */
export async function startUserSync(userId: string) {
  stopUserSync();
  syncing = true;
  const local = useUI.getState();
  const [w, p] = await Promise.all([
    sb.from('watchlist').select('instrument_key, symbol, name, added_at, added_price').eq('user_id', userId).order('added_at'),
    sb.from('alert_prefs').select('prefs').eq('user_id', userId).maybeSingle(),
  ]);
  let rows = (w.data ?? []) as WatchRow[];
  // A watchlist kept in this browser before accounts existed moves into the first account that signs in here.
  if (!rows.length && local.watchlist.length && !localStorage.getItem(LEGACY_DONE)) {
    const up = local.watchlist.map((k) => ({ user_id: userId, instrument_key: k, symbol: local.watchMeta[k]?.sym ?? k.split('|')[1] ?? k, name: local.watchMeta[k]?.name ?? null, added_at: new Date(local.watchMeta[k]?.at ?? Date.now()).toISOString(), added_price: local.watchMeta[k]?.price ?? null }));
    await sb.from('watchlist').upsert(up);
    rows = up.map((u) => ({ ...u, name: u.name }));
  }
  localStorage.setItem(LEGACY_DONE, '1');
  apply(rows, p.data?.prefs as Partial<AlertPrefs> | undefined, true);
  syncing = false;

  let prevList = useUI.getState().watchlist;
  let prevPrefs = useUI.getState().alertPrefs;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let inflight = 0;

  /** Server is the source of truth: replace the local lists with what it holds. Skipped while a local change is still on its way. */
  const pull = async () => {
    if (inflight > 0 || timer) return;
    const [w2, p2] = await Promise.all([
      sb.from('watchlist').select('instrument_key, symbol, name, added_at, added_price').eq('user_id', userId).order('added_at'),
      sb.from('alert_prefs').select('prefs').eq('user_id', userId).maybeSingle(),
    ]);
    if (w2.error || inflight > 0 || timer) return; // failed read: keep what is shown rather than wiping it
    syncing = true;
    apply((w2.data ?? []) as WatchRow[], p2.error ? undefined : (p2.data?.prefs as Partial<AlertPrefs> | undefined) ?? {}, false);
    prevList = useUI.getState().watchlist;
    prevPrefs = useUI.getState().alertPrefs;
    syncing = false;
  };

  /** A write that retries, then re-reads the server so every screen shows what was really saved. */
  const write = (fn: () => PromiseLike<{ error: unknown }>) => {
    inflight++;
    void (async () => {
      for (let i = 0; i < 4; i++) {
        try {
          if (!(await fn()).error) break;
        } catch {
          /* network: retry */
        }
        await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
      }
    })().finally(() => {
      inflight--;
      void pull();
    });
  };

  unsub = useUI.subscribe((s) => {
    if (syncing) return;
    if (s.watchlist !== prevList) {
      const added = s.watchlist.filter((k) => !prevList.includes(k));
      const removed = prevList.filter((k) => !s.watchlist.includes(k));
      prevList = s.watchlist;
      if (added.length) write(() => sb.from('watchlist').upsert(added.map((k) => ({ user_id: userId, instrument_key: k, symbol: s.watchMeta[k]?.sym ?? k.split('|')[1] ?? k, name: s.watchMeta[k]?.name ?? null, added_at: new Date(s.watchMeta[k]?.at ?? Date.now()).toISOString(), added_price: s.watchMeta[k]?.price ?? null }))));
      if (removed.length) write(() => sb.from('watchlist').delete().eq('user_id', userId).in('instrument_key', removed));
    }
    if (s.alertPrefs !== prevPrefs) {
      prevPrefs = s.alertPrefs;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        write(() => sb.from('alert_prefs').upsert({ user_id: userId, prefs: s.alertPrefs, updated_at: new Date().toISOString() }));
      }, 800);
    }
  });

  // Other devices: re-read when this one comes back to the foreground, and every minute while open.
  const onShow = () => document.visibilityState === 'visible' && void pull();
  document.addEventListener('visibilitychange', onShow);
  window.addEventListener('focus', onShow);
  const poll = setInterval(onShow, 60_000);
  stopExtra = () => {
    document.removeEventListener('visibilitychange', onShow);
    window.removeEventListener('focus', onShow);
    clearInterval(poll);
    if (timer) clearTimeout(timer);
  };
}

function apply(rows: WatchRow[], prefsIn: Partial<AlertPrefs> | undefined, first: boolean) {
  const watchMeta: Record<string, WatchMeta> = {};
  for (const r of rows) watchMeta[r.instrument_key] = { at: Date.parse(r.added_at), price: r.added_price == null ? null : Number(r.added_price), sym: r.symbol, name: r.name ?? undefined };
  const keys = rows.map((r) => r.instrument_key);
  const cur = useUI.getState();
  const same = keys.length === cur.watchlist.length && keys.every((k, i) => k === cur.watchlist[i]);
  const patch: Partial<ReturnType<typeof useUI.getState>> = {};
  if (first || !same) Object.assign(patch, { watchlist: keys, watchMeta });
  if (prefsIn && (first || JSON.stringify({ ...DEFAULT_ALERTS, ...prefsIn }) !== JSON.stringify(cur.alertPrefs))) patch.alertPrefs = { ...DEFAULT_ALERTS, ...prefsIn };
  if (Object.keys(patch).length) useUI.setState(patch);
}

/** Sign-out: forget this person's data in the browser. */
export function stopUserSync(clear = false) {
  unsub?.();
  unsub = null;
  stopExtra?.();
  stopExtra = null;
  if (clear) useUI.setState({ watchlist: [], watchMeta: {}, alertPrefs: DEFAULT_ALERTS });
}

// ---- legacy paper trades (browser storage, before accounts) ------------------------------------------------------

/** Open trades from the old browser-only Paper page, as buys at their fill price (closed ones as buy + sell). */
export function legacyPaperTrades(): NewTrade[] {
  try {
    const raw = JSON.parse(localStorage.getItem('ichimoku-paper') ?? 'null') as { state?: { trades?: PaperTrade[] } } | null;
    const out: NewTrade[] = [];
    for (const t of raw?.state?.trades ?? []) {
      if (!t.fill || !(t.qty > 0)) continue;
      const base = { book: 'paper' as const, instrument_key: t.key, symbol: t.sym, name: t.sym, price_source: 'import' as const };
      out.push({ ...base, side: 'buy', qty: t.qty, price: t.fill.price, traded_on: t.fill.date, target: t.t2 || null, stop: t.stop || null });
      for (const l of t.legs ?? []) if (l.qty > 0) out.push({ ...base, side: 'sell', qty: l.qty, price: l.price, traded_on: l.date });
    }
    return out;
  } catch {
    return [];
  }
}
export const clearLegacyPaper = () => localStorage.removeItem('ichimoku-paper');

export const todayIst = () => istDate(Date.now());
