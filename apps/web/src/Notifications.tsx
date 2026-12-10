import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { effectiveVerdict } from '@ichimoku/core';
import { priceAlerts, setupAlerts, useAlerts, type Alert } from './alerts';
import { useBoard } from './board';
import { ago } from './format';
import { useUI } from './store';
import { cx } from './ui';

export const notifySupported = () => typeof window !== 'undefined' && 'Notification' in window;

export async function askPermission(): Promise<NotificationPermission | 'unsupported'> {
  if (!notifySupported()) return 'unsupported';
  if (Notification.permission === 'granted') return 'granted';
  return Notification.requestPermission();
}

function beep() {
  try {
    const ctx = new AudioContext();
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.frequency.value = 880;
    g.gain.setValueAtTime(0.06, ctx.currentTime);
    g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.35);
    o.connect(g).connect(ctx.destination);
    o.start();
    o.stop(ctx.currentTime + 0.35);
  } catch {
    /* audio blocked until the first user gesture */
  }
}

/** System notification. Desktop browsers take `new Notification`; Android needs the service worker. */
async function systemNotify(a: Alert, open: (key: string) => void) {
  if (!notifySupported() || Notification.permission !== 'granted') return;
  const opts: NotificationOptions = { body: a.text, tag: a.id, icon: '/icon-192.png', badge: '/favicon-32.png', data: { url: `/stock/${encodeURIComponent(a.key)}` } };
  try {
    const n = new Notification(a.title, opts);
    n.onclick = () => {
      window.focus();
      open(a.key);
      n.close();
    };
  } catch {
    const reg = await navigator.serviceWorker?.getRegistration?.();
    await reg?.showNotification(a.title, opts);
  }
}

/** Watches the live board and the snapshot, records alerts, and pushes them to the screen and the system. */
export function AlertEngine() {
  const prefs = useUI((s) => s.alertPrefs);
  const settings = useUI((s) => s.settings);
  const watchlist = useUI((s) => s.watchlist);
  const add = useAlerts((s) => s.add);
  const navigate = useNavigate();
  const { watch, universe, snap } = useBoard({ background: true });
  const [toasts, setToasts] = useState<Alert[]>([]);
  const deliver = (list: Alert[]) => {
    if (!list.length) return;
    setToasts((t) => [...list.slice(0, 3), ...t].slice(0, 4));
    if (prefs.sound) beep();
    if (prefs.browser) for (const a of list.slice(0, 6)) void systemNotify(a, (key) => navigate({ to: '/stock/$key', params: { key } }));
  };
  const deliverRef = useRef(deliver);
  deliverRef.current = deliver;

  // Starred before "since added" existed: start tracking from the first live price seen (said so in the UI).
  useEffect(() => {
    const missing = watch.filter((b) => !b.watch?.price && b.live);
    if (!missing.length) return;
    useUI.setState((s) => {
      const m = { ...s.watchMeta };
      for (const b of missing) m[b.row.key] = { ...m[b.row.key], at: m[b.row.key]?.at ?? Date.now(), price: b.ltp, band: b.row.band, sym: b.row.sym, name: b.row.name, backfilled: true };
      return { watchMeta: m, updatedAt: Date.now() };
    });
  }, [watch]);

  // Live price rules: evaluated whenever quotes change.
  useEffect(() => {
    if (!watch.length && !universe.length) return;
    deliverRef.current(add(priceAlerts(watch, universe, prefs, Date.now())));
  }, [watch, universe, prefs, add]);

  // Snapshot rules: a new snapshot may add or drop buy setups.
  useEffect(() => {
    const d = snap.data;
    if (!d?.plans || !prefs.setups) return;
    const verdicts = Object.fromEntries(d.plans.map((p) => [p.key, effectiveVerdict(p, settings.userChecksEvents)]));
    const date = d.rows[0]?.date ?? '';
    const st = useAlerts.getState();
    if (st.verdictDate === date && st.verdicts) return;
    deliverRef.current(add(setupAlerts(d.plans, verdicts, st.verdicts, watchlist, date)));
    st.setVerdicts(verdicts, date);
  }, [snap.data, settings.userChecksEvents, watchlist, prefs.setups, add]);

  useEffect(() => {
    if (!toasts.length) return;
    const t = setTimeout(() => setToasts((x) => x.slice(0, -1)), 7000);
    return () => clearTimeout(t);
  }, [toasts]);

  if (!toasts.length) return null;
  return (
    <div aria-live="polite" className="pointer-events-none fixed bottom-20 right-3 z-40 flex w-[min(22rem,calc(100vw-1.5rem))] flex-col gap-2 lg:bottom-4">
      {toasts.map((a) => (
        <Link key={a.id} to="/stock/$key" params={{ key: a.key }} onClick={() => setToasts((t) => t.filter((x) => x.id !== a.id))}
          className={cx('pointer-events-auto flex gap-3 rounded-2xl border bg-surface/95 p-3 shadow-2xl backdrop-blur', a.tone === 'bull' ? 'border-bull/50' : a.tone === 'bear' ? 'border-bear/50' : 'border-warn/50')}>
          <AlertIcon a={a} />
          <span className="min-w-0"><span className="block text-sm font-semibold">{a.title}</span><span className="block text-xs text-muted">{a.text}</span></span>
        </Link>
      ))}
    </div>
  );
}

function AlertIcon({ a }: { a: Pick<Alert, 'tone' | 'kind'> }) {
  const glyph = a.kind === 'momentum' ? '⚡' : a.kind === 'setup' ? '◎' : a.kind === 'news' ? '!' : a.tone === 'bull' ? '▲' : '▼';
  return (
    <span aria-hidden className={cx('grid size-8 shrink-0 place-items-center rounded-full text-sm font-bold', a.tone === 'bull' ? 'bg-bull/15 text-bull' : a.tone === 'bear' ? 'bg-bear/15 text-bear' : 'bg-warn/15 text-warn')}>{glyph}</span>
  );
}

const BellSvg = (
  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9" /><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" /></svg>
);

/** Bell with unread count; opens the alert feed. */
export function Bell({ align = 'right' }: { align?: 'right' | 'left' }) {
  const items = useAlerts((s) => s.items);
  const markAllRead = useAlerts((s) => s.markAllRead);
  const markRead = useAlerts((s) => s.markRead);
  const clear = useAlerts((s) => s.clear);
  const prefs = useUI((s) => s.alertPrefs);
  const setPrefs = useUI((s) => s.setAlertPrefs);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const unread = items.filter((i) => !i.read).length;
  useEffect(() => {
    if (!open) return;
    const h = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', h);
    document.addEventListener('keydown', k);
    return () => {
      document.removeEventListener('mousedown', h);
      document.removeEventListener('keydown', k);
    };
  }, [open]);
  const perm = notifySupported() ? Notification.permission : 'unsupported';
  return (
    <div ref={ref} className="relative">
      <button onClick={() => setOpen((o) => !o)} aria-label={`Alerts, ${unread} unread`} aria-expanded={open} className="relative grid size-10 place-items-center rounded-xl text-muted hover:bg-surface2 hover:text-fg">
        {BellSvg}
        {unread > 0 && <span className="num absolute right-1 top-1 grid min-w-4 place-items-center rounded-full bg-bear px-1 text-[10px] font-bold leading-4 text-white">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className={cx('absolute z-50 mt-2 w-[min(24rem,calc(100vw-1.5rem))] overflow-hidden rounded-2xl border border-line bg-surface shadow-2xl', align === 'right' ? 'right-0' : 'left-0')}>
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <span className="font-semibold">Alerts</span>
            <div className="flex gap-3 text-xs text-muted">
              {unread > 0 && <button className="hover:text-fg" onClick={markAllRead}>Mark all read</button>}
              {items.length > 0 && <button className="hover:text-fg" onClick={clear}>Clear</button>}
            </div>
          </div>
          {!prefs.browser && perm !== 'unsupported' && (
            <button
              className="flex w-full items-center gap-2 border-b border-line bg-accent/10 px-4 py-2 text-left text-xs text-accent"
              onClick={async () => setPrefs({ browser: (await askPermission()) === 'granted' })}
            >
              {BellSvg}<span>{perm === 'denied' ? 'Notifications are blocked for this site in the browser settings.' : 'Turn on desktop/phone notifications'}</span>
            </button>
          )}
          <ul className="max-h-[60vh] overflow-y-auto">
            {items.length === 0 && <li className="px-4 py-8 text-center text-sm text-muted">No alerts yet. You will be told when a starred stock moves sharply, a bullish setup breaks out on volume, or a buy setup appears.</li>}
            {items.map((a) => (
              <li key={a.id + a.ts}>
                <Link to="/stock/$key" params={{ key: a.key }} onClick={() => { markRead(a.id); setOpen(false); }} className={cx('flex gap-3 border-b border-line/60 px-4 py-3 hover:bg-surface2', !a.read && 'bg-surface2/50')}>
                  <AlertIcon a={a} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2"><span className="truncate text-sm font-semibold">{a.title}</span><span className="shrink-0 text-[11px] text-muted">{ago(a.ts)}</span></span>
                    <span className="block text-xs text-muted">{a.text}</span>
                  </span>
                  {!a.read && <span aria-label="unread" className="mt-1.5 size-2 shrink-0 rounded-full bg-accent" />}
                </Link>
              </li>
            ))}
          </ul>
          <Link to="/settings" onClick={() => setOpen(false)} className="block border-t border-line px-4 py-2.5 text-center text-xs text-muted hover:text-fg">Alert settings</Link>
        </div>
      )}
    </div>
  );
}
