import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { effectiveVerdict, personalAlerts, type HealthState } from '@ichimoku/core';
import { priceAlerts, setupAlerts, useAlerts, type Alert, type LocalAlert } from './alerts';
import { useBoard } from './board';
import { ago } from './format';
import { useInbox, type InboxItem } from './inbox';
import { useMyStocks } from './positions';
import { useUI } from './store';
import { useReadOnly } from './supabase';
import { Icons, cx } from './ui';
import { useNotificationMutations } from './userdata';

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
  const opts: NotificationOptions = { body: a.action ? `${a.text}\nNext step: ${a.action}` : a.text, tag: a.id, icon: '/icon-192.png', badge: '/favicon-32.png', data: { url: `/stock/${encodeURIComponent(a.key)}` } };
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

const toneOf = (a: Pick<Alert, 'tone' | 'severity'>) => (a.severity === 'critical' ? 'bear' : a.severity === 'warning' ? 'warn' : a.severity === 'positive' ? 'bull' : a.tone);

/**
 * Watches live prices for the signed-in person's stocks and the market: trend-health alerts on what they hold,
 * paper-trade or star (same rules and ids as the server job), momentum and big moves. Shows toasts and system
 * notifications; the inbox merges them with the server's.
 */
export function AlertEngine() {
  const prefs = useUI((s) => s.alertPrefs);
  const settings = useUI((s) => s.settings);
  const watchlist = useUI((s) => s.watchlist);
  const readOnly = useReadOnly();
  const add = useAlerts((s) => s.add);
  const navigate = useNavigate();
  const { watch, universe, snap } = useBoard({ background: true });
  const mine = useMyStocks();
  const states = useRef(new Map<string, HealthState>());
  const [toasts, setToasts] = useState<Alert[]>([]);
  const deliver = (list: Alert[]) => {
    if (!list.length) return;
    setToasts((t) => [...list.slice(0, 3), ...t].slice(0, 4));
    if (prefs.sound) beep();
    if (prefs.browser) for (const a of list.slice(0, 6)) void systemNotify(a, (key) => navigate({ to: '/stock/$key', params: { key } }));
  };
  const deliverRef = useRef(deliver);
  deliverRef.current = deliver;

  // Personal trend health: the first evaluation only records the state (the server job announces changes it saw
  // while the app was closed), later ones announce changes.
  useEffect(() => {
    if (readOnly || !mine.items.length) return;
    const first = states.current.size === 0;
    const r = personalAlerts(mine.items, states.current, Date.now());
    states.current = r.states;
    if (first) return;
    const local: LocalAlert[] = r.alerts.map((a) => ({ id: a.id, key: a.key, sym: a.sym, kind: a.kind, title: a.title, text: a.text, tone: a.severity === 'critical' ? 'bear' : a.severity === 'positive' ? 'bull' : 'warn', severity: a.severity, relevance: a.relevance, action: a.action }));
    deliverRef.current(add(local));
  }, [mine.items, readOnly, add]);

  // Market price rules: big moves on starred stocks, momentum starting.
  useEffect(() => {
    if (readOnly || (!watch.length && !universe.length)) return;
    deliverRef.current(add(priceAlerts(watch, universe, prefs, Date.now())));
  }, [watch, universe, prefs, add, readOnly]);

  // Snapshot rules: a new snapshot may add or drop buy setups.
  useEffect(() => {
    const d = snap.data;
    if (readOnly || !d?.plans || !prefs.setups) return;
    const verdicts = Object.fromEntries(d.plans.map((p) => [p.key, effectiveVerdict(p, settings.userChecksEvents)]));
    const date = d.rows[0]?.date ?? '';
    const st = useAlerts.getState();
    if (st.verdictDate === date && st.verdicts) return;
    deliverRef.current(add(setupAlerts(d.plans, verdicts, st.verdicts, watchlist, date)));
    st.setVerdicts(verdicts, date);
  }, [snap.data, settings.userChecksEvents, watchlist, prefs.setups, add, readOnly]);

  useEffect(() => {
    if (!toasts.length) return;
    const t = setTimeout(() => setToasts((x) => x.slice(0, -1)), 8000);
    return () => clearTimeout(t);
  }, [toasts]);

  if (!toasts.length) return null;
  return (
    <div aria-live="polite" className="pointer-events-none fixed bottom-[4.75rem] right-3 z-40 flex w-[min(24rem,calc(100vw-1.5rem))] flex-col gap-2 lg:bottom-4">
      {toasts.slice(0, 2).map((a) => {
        const t = toneOf(a);
        return (
          <Link key={a.id} to="/stock/$key" params={{ key: a.key }} onClick={() => setToasts((x) => x.filter((y) => y.id !== a.id))}
            className={cx('pointer-events-auto block rounded-lg border-l-4 border border-line bg-surface/95 p-3 shadow-2xl backdrop-blur', t === 'bull' ? 'border-l-bull' : t === 'bear' ? 'border-l-bear' : 'border-l-warn')}>
            <span className="block text-sm font-semibold">{a.title}</span>
            <span className="line-clamp-2 block text-xs text-muted">{a.text}</span>
            {a.action && <span className="mt-1 hidden text-xs sm:block"><b>Next step:</b> {a.action}</span>}
          </Link>
        );
      })}
    </div>
  );
}

const SEV_DOT: Record<InboxItem['severity'], string> = { critical: 'bg-bear', warning: 'bg-warn', positive: 'bg-bull', info: 'bg-muted' };

/** Bell with unread count; opens the latest alerts. */
export function Bell() {
  const items = useInbox();
  const readOnly = useReadOnly();
  const { markRead } = useNotificationMutations();
  const markLocal = useAlerts((s) => s.markAllRead);
  const markOne = useAlerts((s) => s.markRead);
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
  return (
    <div ref={ref} className="relative">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-label={`Alerts, ${unread} unread`} aria-expanded={open} className="relative grid size-9 place-items-center rounded-lg text-muted hover:bg-surface2 hover:text-fg">
        {Icons.alerts}
        {unread > 0 && <span className="num absolute right-0.5 top-0.5 grid min-w-4 place-items-center rounded-full bg-bear px-1 text-[10px] font-bold leading-4 text-white">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="absolute right-0 z-50 mt-2 w-[min(25rem,calc(100vw-1.5rem))] overflow-hidden rounded-lg border border-line bg-surface shadow-2xl">
          <div className="flex items-center justify-between border-b border-line px-4 py-3">
            <span className="font-semibold">Alerts</span>
            {unread > 0 && !readOnly && <button type="button" className="text-xs text-muted hover:text-fg" onClick={() => { markRead.mutate('all'); markLocal(); }}>Mark all read</button>}
          </div>
          <ul className="max-h-[60vh] overflow-y-auto">
            {items.length === 0 && <li className="px-4 py-8 text-center text-sm text-muted">No alerts yet.</li>}
            {items.slice(0, 12).map((a) => (
              <li key={a.id}>
                <Link to={a.key ? '/stock/$key' : '/alerts'} params={a.key ? { key: a.key } : undefined} onClick={() => { if (a.dbId && !readOnly) markRead.mutate([a.dbId]); markOne(a.id); setOpen(false); }}
                  className={cx('flex gap-3 border-b border-line/60 px-4 py-3 hover:bg-surface2', !a.read && 'bg-accent/[0.05]')}>
                  <span aria-hidden className={cx('mt-1.5 size-2 shrink-0 rounded-full', SEV_DOT[a.severity])} />
                  <span className="min-w-0 flex-1">
                    <span className="flex items-baseline justify-between gap-2"><span className="truncate text-sm font-semibold">{a.title}</span><span className="shrink-0 text-[11px] text-muted">{ago(a.at)}</span></span>
                    <span className="line-clamp-2 block text-xs text-muted">{a.action ?? a.body}</span>
                  </span>
                </Link>
              </li>
            ))}
          </ul>
          <Link to="/alerts" onClick={() => setOpen(false)} className="block border-t border-line px-4 py-2.5 text-center text-xs font-semibold text-accent hover:bg-surface2">Open all alerts</Link>
        </div>
      )}
    </div>
  );
}
