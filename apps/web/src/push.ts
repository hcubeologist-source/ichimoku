/**
 * Alerts with the browser closed: subscribe this browser to Web Push and save the subscription under the signed-in
 * person in Supabase (push_subs). The scheduled job (GitHub Actions) evaluates everyone's stocks and sends the
 * notifications. Needs a service worker, so it works on the deployed site (not the Vite dev server). On iPhone it
 * needs the app added to the Home Screen first (iOS 16.4+).
 */
import { sb, useSession } from './supabase';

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
  return (await navigator.serviceWorker.getRegistration()) ?? null;
}

/** The server's VAPID public key: from the Worker when it is configured there, else the committed /vapid-public-key.txt. */
async function publicKey(): Promise<string | null> {
  try {
    const r = await fetch('/api/push/key', { cache: 'no-store' });
    const k = r.ok ? ((await r.json()) as { publicKey: string | null }).publicKey : null;
    if (k) return k;
  } catch {
    /* fall through to the static file */
  }
  try {
    const r = await fetch('/vapid-public-key.txt', { cache: 'no-store' });
    const t = r.ok ? (await r.text()).trim() : '';
    return /^[A-Za-z0-9_-]{86,88}$/.test(t) ? t : null;
  } catch {
    return null;
  }
}

/** Show a notification on this device now, to prove delivery works. */
export async function sendTestNotification(): Promise<boolean> {
  const reg = (await registration()) ?? (await navigator.serviceWorker.ready.catch(() => null));
  if (!reg || Notification.permission !== 'granted') return false;
  await reg.showNotification('Test alert', { body: 'Notifications work on this device. Real alerts follow your settings.', tag: 'push-test', icon: '/icon-192.png' });
  return true;
}

async function register(sub: PushSubscription): Promise<boolean> {
  const uid = useSession.getState().session?.user.id;
  const j = sub.toJSON();
  if (!uid || !j.endpoint || !j.keys?.p256dh || !j.keys.auth) return false;
  const { error } = await sb.from('push_subs').upsert({ user_id: uid, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, user_agent: navigator.userAgent.slice(0, 200) }, { onConflict: 'user_id,endpoint' });
  return !error;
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

/** Ask permission, subscribe, save the subscription for this person. Returns the resulting state. */
export async function enablePush(): Promise<PushState> {
  if (!pushSupported()) return 'unsupported';
  const perm = Notification.permission === 'granted' ? 'granted' : await Notification.requestPermission();
  if (perm !== 'granted') return perm === 'denied' ? 'denied' : 'off';
  const key = await publicKey();
  if (!key) return 'not_configured';
  const reg = (await registration()) ?? (await navigator.serviceWorker.ready);
  const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }));
  if (!(await register(sub))) return 'off';
  await reg.showNotification('Alerts are on', { body: 'You will be told when a stock you hold, paper-trade or watch weakens or turns strong, even with the browser closed.', tag: 'push-on', icon: '/icon-192.png' });
  return 'on';
}

export async function disablePush(): Promise<PushState> {
  const reg = await registration();
  const sub = await reg?.pushManager.getSubscription();
  if (sub) await sb.from('push_subs').delete().eq('endpoint', sub.endpoint);
  await sub?.unsubscribe();
  return 'off';
}

/** After sign-in: re-register an existing subscription (it can rotate, or belong to the previous person). */
export async function refreshPush(): Promise<void> {
  try {
    const sub = await (await registration())?.pushManager.getSubscription();
    if (sub) await register(sub);
  } catch {
    /* best effort */
  }
}

/** Before sign-out: this device should stop receiving the person's alerts. */
export async function forgetPush(): Promise<void> {
  try {
    const sub = await (await registration())?.pushManager.getSubscription();
    if (sub) await sb.from('push_subs').delete().eq('endpoint', sub.endpoint);
  } catch {
    /* best effort */
  }
}
