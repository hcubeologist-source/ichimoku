/**
 * Alerts with the browser closed: subscribe this browser to Web Push and register the subscription under the
 * sync code. The scheduled job (GitHub Actions) evaluates the watchlist and sends the notifications.
 * Needs a service worker, so it works on the deployed site (not the Vite dev server). On iPhone it needs the app
 * added to the Home Screen first (iOS 16.4+).
 */
import { useUI } from './store';

export type PushState = 'unsupported' | 'not_configured' | 'denied' | 'off' | 'on';

export const pushSupported = () => typeof navigator !== 'undefined' && 'serviceWorker' in navigator && typeof window !== 'undefined' && 'PushManager' in window;

function keyBytes(b64u: string): Uint8Array<ArrayBuffer> {
  const t = b64u.replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(t + '='.repeat((4 - (t.length % 4)) % 4));
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function registration(): Promise<ServiceWorkerRegistration | null> {
  if (!pushSupported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ?? null;
}

async function publicKey(): Promise<string | null> {
  try {
    const r = await fetch('/api/push/key', { cache: 'no-store' });
    return r.ok ? ((await r.json()) as { publicKey: string | null }).publicKey : null;
  } catch {
    return null;
  }
}

const headers = { 'content-type': 'application/json', 'x-requested-with': 'ichimoku' };

async function register(sub: PushSubscription): Promise<boolean> {
  const id = useUI.getState().syncId;
  const r = await fetch(`/api/push/${id}`, { method: 'PUT', headers, body: JSON.stringify({ subscription: sub.toJSON() }) }).catch(() => null);
  return !!r?.ok;
}

export async function pushState(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported';
  if (Notification.permission === 'denied') return 'denied';
  const reg = await registration();
  if (!reg) return 'unsupported';
  const sub = await reg.pushManager.getSubscription();
  if (sub) return 'on';
  return (await publicKey()) ? 'off' : 'not_configured';
}

/** Ask permission, subscribe, register with the server. Returns the resulting state. */
export async function enablePush(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported';
  const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (perm !== 'granted') return perm === 'denied' ? 'denied' : 'off';
  const key = await publicKey();
  if (!key) return 'not_configured';
  const reg = (await registration()) ?? (await navigator.serviceWorker.ready);
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }));
  if (!(await register(sub))) return 'off';
  await reg.showNotification('Alerts are on', { body: 'You will be notified of big moves on your watchlist and momentum breakouts, even with the browser closed.', tag: 'push-on' });
  return 'on';
}

export async function disablePush(): Promise<PushState> {
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  await sub?.unsubscribe();
  await fetch(`/api/push/${useUI.getState().syncId}`, { method: 'DELETE', headers }).catch(() => null);
  return 'off';
}

/** On start (and after a sync code change): re-register an existing subscription, which can rotate. */
export async function refreshPush(): Promise<void> {
  try {
    const sub = await (await registration())?.pushManager.getSubscription();
    if (sub) await register(sub);
  } catch {
    /* best effort */
  }
}
