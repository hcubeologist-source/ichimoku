/**
 * Keeps the watchlist (and when each stock was added, plus alert preferences) on the server, so it is not lost when
 * the browser storage is cleared, on another device, or when the Upstox login lands on a different host.
 * Last writer wins, by the local `updatedAt` stamp. A `#sync=<code>` link adopts that code (used by the pages.dev
 * redirect and by "Use on another device" in Settings).
 */
import { refreshPush } from './push';
import { newSyncId, useUI, type WatchMeta, type AlertPrefs } from './store';

export type SyncStatus = 'idle' | 'syncing' | 'ok' | 'offline';
let status: SyncStatus = 'idle';
let lastSavedAt = 0;
/** updatedAt of the last state taken from the server: not echoed back. */
let adoptedAt = -1;
const listeners = new Set<() => void>();
const emit = (s: SyncStatus) => {
  status = s;
  listeners.forEach((l) => l());
};
export const syncState = () => ({ status, lastSavedAt });
export const onSync = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

interface Remote {
  updatedAt: number;
  watchlist: string[];
  watchMeta?: Record<string, WatchMeta>;
  alertPrefs?: Partial<AlertPrefs>;
}

const payload = (): Remote => {
  const s = useUI.getState();
  return { updatedAt: s.updatedAt, watchlist: s.watchlist, watchMeta: s.watchMeta, alertPrefs: s.alertPrefs };
};

async function push(): Promise<boolean> {
  const id = useUI.getState().syncId;
  if (!id) return false;
  emit('syncing');
  try {
    const r = await fetch(`/api/sync/${id}`, { method: 'PUT', headers: { 'content-type': 'application/json', 'x-requested-with': 'ichimoku' }, body: JSON.stringify(payload()) });
    if (!r.ok) throw new Error(String(r.status));
    lastSavedAt = Date.now();
    emit('ok');
    return true;
  } catch {
    emit('offline');
    return false;
  }
}

/** Pull the server copy; adopt it if newer, otherwise push ours. */
export async function pull(): Promise<void> {
  const id = useUI.getState().syncId;
  if (!id) return;
  emit('syncing');
  try {
    const r = await fetch(`/api/sync/${id}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(String(r.status));
    const { state } = (await r.json()) as { state: Remote | null };
    const local = useUI.getState();
    if (state && Array.isArray(state.watchlist) && state.updatedAt > local.updatedAt) {
      adoptedAt = state.updatedAt;
      useUI.getState().adopt(state);
      lastSavedAt = Date.now();
      emit('ok');
    } else if (!state || state.updatedAt < local.updatedAt) await push();
    else emit('ok');
  } catch {
    emit('offline');
  }
}

/** Use a code from another device: its state replaces this one's on the next pull. */
export async function applyCode(code: string): Promise<boolean> {
  const id = code.trim();
  if (!/^[A-Za-z0-9_-]{24,64}$/.test(id)) return false;
  useUI.setState({ syncId: id, updatedAt: 0 });
  await pull();
  await refreshPush();
  return true;
}

const CANONICAL = (import.meta.env.VITE_CANONICAL_HOST as string | undefined) ?? 'ichimoku.hcubist.com';

let timer: ReturnType<typeof setTimeout> | null = null;
export async function startSync() {
  if (!useUI.getState().syncId) useUI.setState({ syncId: newSyncId() });
  // Adopt a code passed in the link, then drop it from the address bar.
  const m = /[#&]sync=([A-Za-z0-9_-]{24,64})/.exec(location.hash);
  if (m) {
    useUI.setState({ syncId: m[1]!, updatedAt: 0 });
    history.replaceState(null, '', location.pathname + location.search);
  }
  // The project's own pages.dev address keeps a separate browser storage from the custom domain: save there, then
  // move to the custom domain carrying the code, so the watchlist follows.
  if (/^[a-z0-9-]+\.pages\.dev$/i.test(location.hostname) && CANONICAL && location.hostname !== CANONICAL) {
    await push();
    location.replace(`https://${CANONICAL}${location.pathname}${location.search}#sync=${useUI.getState().syncId}`);
    return;
  }
  await pull();
  void refreshPush();
  let prev = payload();
  useUI.subscribe((s) => {
    if (s.updatedAt === prev.updatedAt) return;
    prev = payload();
    if (s.updatedAt === adoptedAt) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => void push(), 1200);
  });
  // Another device may have changed it: re-check when the tab comes back.
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) void pull();
  });
}
