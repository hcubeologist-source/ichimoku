import { useEffect, useState, useSyncExternalStore } from 'react';
import { enablePush, pushState } from './push';
import { Button, Icons, cx } from './ui';

/** The browser's install offer (Chrome, Edge, Android, desktop). It fires once, early, so it is captured at load. */
interface InstallEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}
let deferred: InstallEvent | null = null;
let installedFlag = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

const standalone = () => window.matchMedia('(display-mode: standalone)').matches || (navigator as { standalone?: boolean }).standalone === true;
installedFlag = standalone();
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  deferred = e as InstallEvent;
  emit();
});
window.addEventListener('appinstalled', () => {
  installedFlag = true;
  deferred = null;
  emit();
});

const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

/** Installed (running as an app), whether the browser can offer a one-tap install, and iOS (which only has Share, Add to Home Screen). */
export function useInstall() {
  useSyncExternalStore((cb) => (listeners.add(cb), () => void listeners.delete(cb)), () => `${installedFlag}${!!deferred}`);
  const ios = isIos();
  return {
    installed: installedFlag,
    canPrompt: !!deferred,
    ios,
    /** Worth showing an install control: the browser offers it, or it is iOS Safari where we can explain the steps. */
    available: !installedFlag && (!!deferred || ios),
    install: async () => {
      if (!deferred) return false;
      await deferred.prompt();
      const r = await deferred.userChoice;
      deferred = null;
      emit();
      return r.outcome === 'accepted';
    },
  };
}

const SNOOZE = 'ichimoku-install-snooze';

function IosSteps() {
  return (
    <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-muted">
      <li>Open this page in <b className="text-fg">Safari</b>.</li>
      <li>Tap the <b className="text-fg">Share</b> button (the square with an arrow).</li>
      <li>Choose <b className="text-fg">Add to Home Screen</b>, then <b className="text-fg">Add</b>.</li>
    </ol>
  );
}

/** Header / menu button, only while the app is not installed. */
export function InstallButton({ className, label = true }: { className?: string; label?: boolean }) {
  const i = useInstall();
  const [help, setHelp] = useState(false);
  if (!i.available) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => (i.canPrompt ? void i.install() : setHelp(true))}
        className={cx('inline-flex min-h-9 items-center gap-1.5 rounded-lg border border-line px-2.5 text-xs font-semibold text-accent hover:bg-surface2', className)}
        aria-label="Install the app"
      >
        {Icons.download}
        {label && 'Install app'}
      </button>
      {help && <IosSheet onClose={() => setHelp(false)} />}
    </>
  );
}

function IosSheet({ onClose }: { onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-[60] flex items-end bg-black/60 sm:items-center sm:justify-center sm:p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-label="Install the app" className="w-full rounded-t-xl border border-line bg-surface p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] sm:max-w-sm sm:rounded-xl">
        <h3 className="text-base font-semibold">Install Ichimoku Desk</h3>
        <IosSteps />
        <Button className="mt-4 w-full" onClick={onClose}>Got it</Button>
      </div>
    </div>
  );
}

/**
 * Once per device (and again after two weeks if ignored): a small sheet at the bottom offering to install. It stays
 * out of the way: dismissable, never blocks the page, and never appears once the app is installed.
 */
export function InstallPrompt({ ready }: { ready: boolean }) {
  const i = useInstall();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!ready || !i.available) return setOpen(false);
    const until = Number(localStorage.getItem(SNOOZE) ?? 0);
    if (Date.now() < until) return;
    const t = setTimeout(() => setOpen(true), 4000);
    return () => clearTimeout(t);
  }, [ready, i.available]);
  if (!open || !i.available) return null;
  const close = (days: number) => {
    localStorage.setItem(SNOOZE, String(Date.now() + days * 86_400_000));
    setOpen(false);
  };
  return (
    <div className="fixed inset-x-0 bottom-0 z-[55] p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:inset-x-auto sm:bottom-4 sm:right-4 sm:w-96 sm:p-0">
      <div role="dialog" aria-label="Install the app" className="rounded-xl border border-line bg-surface p-4 shadow-2xl">
        <div className="flex items-start gap-3">
          <img src="/favicon.svg" alt="" className="size-10 rounded-lg" />
          <div className="min-w-0 flex-1">
            <h3 className="text-[15px] font-semibold">Install Ichimoku Desk</h3>
            <p className="text-sm text-muted">Opens like an app, loads faster and keeps your alerts one tap away. Works on this device; install it on each phone or laptop you use.</p>
            {!i.canPrompt && i.ios && <IosSteps />}
          </div>
        </div>
        <div className="mt-3 flex justify-end gap-2">
          <Button onClick={() => close(14)}>Not now</Button>
          {i.canPrompt ? <Button variant="primary" onClick={async () => { if (await i.install()) setOpen(false); else close(14); }}>Install</Button> : <Button variant="primary" onClick={() => close(60)}>Got it</Button>}
        </div>
      </div>
    </div>
  );
}

const PUSH_SNOOZE = 'ichimoku-push-snooze';

/**
 * Every device a person signs in on can get their alerts: once per device, offer to turn push on (the browser needs a
 * tap to grant permission). Shown only where push works and has not been decided, and not while the install sheet is up.
 */
export function PushPrompt({ ready }: { ready: boolean }) {
  const i = useInstall();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!ready || Date.now() < Number(localStorage.getItem(PUSH_SNOOZE) ?? 0)) return;
    let alive = true;
    const t = setTimeout(async () => {
      if ((await pushState()) === 'off' && alive) setOpen(true);
    }, 12_000);
    return () => {
      alive = false;
      clearTimeout(t);
    };
  }, [ready]);
  if (!open || i.available) return null;
  const close = (days: number) => {
    localStorage.setItem(PUSH_SNOOZE, String(Date.now() + days * 86_400_000));
    setOpen(false);
  };
  return (
    <div className="fixed inset-x-0 bottom-0 z-[55] p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:inset-x-auto sm:bottom-4 sm:right-4 sm:w-96 sm:p-0">
      <div role="dialog" aria-label="Turn on alerts" className="rounded-xl border border-line bg-surface p-4 shadow-2xl">
        <h3 className="text-[15px] font-semibold">Get alerts on this device</h3>
        <p className="mt-0.5 text-sm text-muted">Your watchlist, holdings and market momentum, even when the app is closed. Every device you sign in on can be turned on.</p>
        <div className="mt-3 flex justify-end gap-2">
          <Button onClick={() => close(14)}>Not now</Button>
          <Button variant="primary" disabled={busy} onClick={async () => { setBusy(true); const r = await enablePush(); setBusy(false); close(r === 'on' ? 3650 : 14); }}>{busy ? 'Turning on' : 'Turn on'}</Button>
        </div>
      </div>
    </div>
  );
}
