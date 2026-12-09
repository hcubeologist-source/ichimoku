import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { askPermission, notifySupported } from './Notifications';
import { applyCode, onSync, syncState } from './sync';
import { disablePush, enablePush, pushState, type PushState } from './push';
import { api } from './api';
import { UpstoxConnection } from './components';
import { useLive } from './live';
import { ago } from './format';
import { useUI } from './store';
import { Card, Chip, Icons, SectionTitle } from './ui';

interface HealthFull {
  ok: boolean;
  mode: 'live' | 'demo';
  d1: 'ok' | 'error' | 'unbound';
  token: { source: string };
  snapshotAsOf: number | null;
}

function NumberField({ label, hint, value, onChange, step = 1, min = 0, suffix }: { label: string; hint?: string; value: number; onChange: (n: number) => void; step?: number; min?: number; suffix?: string }) {
  return (
    <label className="block">
      <span className="text-sm font-medium">{label}</span>
      <div className="mt-1 flex items-center gap-2">
        <input type="number" inputMode="decimal" min={min} step={step} value={value} onChange={(e) => Number.isFinite(e.target.valueAsNumber) && onChange(e.target.valueAsNumber)} className="num min-h-11 w-40 rounded-xl border border-line bg-surface2 px-3" />
        {suffix && <span className="text-sm text-muted">{suffix}</span>}
      </div>
      {hint && <span className="mt-1 block text-xs text-muted">{hint}</span>}
    </label>
  );
}

export function Settings() {
  const { settings, setSettings } = useUI();
  const h = useQuery({ queryKey: ['health-full'], queryFn: () => api<HealthFull>('/api/health'), retry: 0 });
  const live = useLive();
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold tracking-tight">Settings</h1>

      <Card>
        <SectionTitle>Capital and risk</SectionTitle>
        <div className="grid gap-5 sm:grid-cols-3">
          <NumberField label="Capital" value={settings.capital} step={10000} suffix="₹" onChange={(capital) => setSettings({ capital })} hint="Used to size every plan." />
          <NumberField label="Risk per trade" value={settings.riskPct} step={0.05} suffix="% of capital" onChange={(riskPct) => setSettings({ riskPct })} hint="Loss if the stop is hit (incl. charges)." />
          <NumberField label="Max per position" value={settings.maxPositionPct} step={1} suffix="% of capital" onChange={(maxPositionPct) => setSettings({ maxPositionPct })} />
        </div>
        <p className="mt-4 text-xs text-muted">Price vs cloud uses the standard Ichimoku cloud (spans displaced 26 sessions, as drawn on every chart); cloud colour uses the future cloud. Gate thresholds (stop cap 3.5%, targets +5% / +7%, extension 6%, minimum R:R 1.5, 30-trade evidence minimum) are fixed in the daily pipeline for now and shown on every plan.</p>
      </Card>

      <AlertSettings />

      <SyncSettings />

      <Card>
        <SectionTitle>Results dates</SectionTitle>
        <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm">
          <input type="checkbox" checked={settings.userChecksEvents} onChange={(e) => setSettings({ userChecksEvents: e.target.checked })} className="mt-1 size-5" />
          <span>I check each company's results and board-meeting dates myself before entering.<span className="mt-1 block text-xs text-muted">No free source lists them, so that gate is otherwise "unverified" and nothing can reach BUY SETUP. Turning this on lets a stock whose every other gate passes show as BUY SETUP, labelled "you verify results date". Ex-dates (dividend, split, bonus) are still checked automatically.</span></span>
        </label>
      </Card>

      <Card>
        <SectionTitle>Appearance</SectionTitle>
        <div className="flex gap-2" role="group" aria-label="Theme">
          {(['dark', 'light'] as const).map((t) => (
            <button key={t} aria-pressed={settings.theme === t} onClick={() => setSettings({ theme: t })} className={`inline-flex min-h-11 items-center gap-2 rounded-xl border px-4 text-sm font-semibold ${settings.theme === t ? 'border-fg bg-fg text-bg' : 'border-line'}`}>
              {t === 'dark' ? Icons.moon : Icons.sun}{t === 'dark' ? 'True black' : 'Light'}
            </button>
          ))}
        </div>
      </Card>

      <Card>
        <SectionTitle>Upstox connection</SectionTitle>
        <UpstoxConnection />
      </Card>

      <Card>
        <SectionTitle>Data health</SectionTitle>
        {h.isLoading ? <p className="text-sm text-muted">Checking…</p> : h.isError || !h.data ? <p className="text-sm text-warn">⚠ Could not reach /api/health.</p> : (
          <ul className="space-y-2 text-sm">
            <li className="flex items-center justify-between"><span>Mode</span>{h.data.mode === 'live' ? <Chip tone="bull">● live</Chip> : <Chip tone="warn">demo</Chip>}</li>
            <li className="flex items-center justify-between"><span>Database</span>{h.data.d1 === 'ok' ? <Chip tone="bull">✔ ok</Chip> : <Chip tone="bear">✖ {h.data.d1}</Chip>}</li>
            <li className="flex items-center justify-between"><span>Market-data token</span><Chip>{h.data.token.source}</Chip></li>
            <li className="flex items-center justify-between"><span>Live price stream (websocket)</span><Chip tone={live.status === 'open' ? 'bull' : live.status === 'unavailable' ? 'bear' : 'muted'}>{live.status === 'open' ? `● streaming ${live.subscribed}` : live.status}{live.lastTick ? ` · tick ${ago(live.lastTick)}` : ''}</Chip></li>
            <li className="flex items-center justify-between"><span>Last snapshot written</span>{h.data.snapshotAsOf ? <Chip tone={Date.now() - h.data.snapshotAsOf > 36 * 3600_000 ? 'warn' : 'bull'}>{ago(h.data.snapshotAsOf)}</Chip> : <Chip tone="warn">never</Chip>}</li>
          </ul>
        )}
      </Card>
    </div>
  );
}

function Toggle({ on, onChange, label, hint }: { on: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 text-sm">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} className="mt-1 size-5" />
      <span>{label}{hint && <span className="mt-0.5 block text-xs text-muted">{hint}</span>}</span>
    </label>
  );
}

function AlertSettings() {
  const prefs = useUI((s) => s.alertPrefs);
  const set = useUI((s) => s.setAlertPrefs);
  const perm = notifySupported() ? Notification.permission : 'unsupported';
  return (
    <Card>
      <SectionTitle aside={perm === 'granted' ? 'browser permission: allowed' : perm === 'denied' ? 'browser permission: blocked' : undefined}>Alerts and notifications</SectionTitle>
      <PushRow />
      <div className="mt-4 grid gap-x-8 gap-y-2 sm:grid-cols-2">
        <Toggle
          on={prefs.browser && perm === 'granted'}
          onChange={async (v) => set({ browser: v ? (await askPermission()) === 'granted' : false })}
          label="Instant notifications while the app is open"
          hint={perm === 'unsupported' ? 'This browser does not support notifications.' : perm === 'denied' ? 'Blocked: allow notifications for this site in the browser settings.' : 'Checked every few seconds from live prices while a tab is open (it can be in the background).'}
        />
        <Toggle on={prefs.sound} onChange={(sound) => set({ sound })} label="Play a sound" hint="A short beep with each new alert." />
        <Toggle on={prefs.momentumOn} onChange={(momentumOn) => set({ momentumOn })} label="Momentum breakouts" hint="Bullish-setup stocks (top 120 by relevance) up strongly today on 1.5x+ normal volume. At most 5 per check." />
        <Toggle on={prefs.setups} onChange={(setups) => set({ setups })} label="Buy-setup changes" hint="A stock becomes, or stops being, a BUY SETUP in the daily snapshot; high-risk news on starred stocks." />
      </div>
      <div className="mt-4 grid gap-5 sm:grid-cols-3">
        <NumberField label="Watchlist day move" value={prefs.dayMove} step={0.5} min={0.5} suffix="%" onChange={(dayMove) => set({ dayMove })} hint={`Alerts at ${prefs.dayMove}%, ${Math.round((prefs.dayMove * 5) / 3)}% and ${Math.round((prefs.dayMove * 8) / 3)}% either way.`} />
        <NumberField label="Gain since starred" value={prefs.sinceAdded} step={1} min={1} suffix="%" onChange={(sinceAdded) => set({ sinceAdded })} hint={`Alerts at +${prefs.sinceAdded}%, +${prefs.sinceAdded * 2}%, +${prefs.sinceAdded * 4}% and -${prefs.sinceAdded}%.`} />
        <NumberField label="Momentum day move" value={prefs.momentum} step={0.5} min={1} suffix="%" onChange={(momentum) => set({ momentum })} />
      </div>
      <p className="mt-4 text-xs text-muted">The same thresholds apply to both. With the app open, alerts are instant; with it closed, the server checks every 10 minutes during market hours (GitHub's scheduler can run a few minutes late). One event gives one notification either way.</p>
    </Card>
  );
}

function SyncSettings() {
  const syncId = useUI((s) => s.syncId);
  const count = useUI((s) => s.watchlist.length);
  const [st, setSt] = useState(syncState());
  const [code, setCode] = useState('');
  const [msg, setMsg] = useState('');
  useEffect(() => onSync(() => setSt(syncState())), []);
  const link = `${location.origin}/#sync=${syncId}`;
  return (
    <Card>
      <SectionTitle aside={st.status === 'ok' ? `saved${st.lastSavedAt ? ' ' + ago(st.lastSavedAt) : ''}` : st.status === 'offline' ? 'not saved: offline' : st.status}>Watchlist sync</SectionTitle>
      <p className="text-sm text-muted">Your watchlist ({count} stock{count === 1 ? '' : 's'}), when each was added, and alert settings are saved on the server under this private code. Open the link on another device or browser to use the same list. Anyone with the code can see and change the list, so keep it to yourself.</p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <code className="num rounded-lg border border-line bg-surface2 px-3 py-2 text-xs">{syncId}</code>
        <button className="min-h-10 rounded-xl border border-line px-3 text-sm font-semibold hover:bg-surface2" onClick={() => navigator.clipboard?.writeText(link).then(() => setMsg('Link copied.'))}>Copy link</button>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input value={code} onChange={(e) => setCode(e.target.value)} placeholder="Paste a code from another device" aria-label="Sync code" className="min-h-10 w-72 max-w-full rounded-xl border border-line bg-surface2 px-3 text-sm" />
        <button className="min-h-10 rounded-xl border border-line px-3 text-sm font-semibold hover:bg-surface2" onClick={async () => setMsg((await applyCode(code)) ? 'Using that code now.' : 'That does not look like a sync code.')}>Use code</button>
        {msg && <span className="text-xs text-muted">{msg}</span>}
      </div>
    </Card>
  );
}

const PUSH_TEXT: Record<PushState, string> = {
  on: 'On for this browser. Big moves on your watchlist, momentum breakouts and new buy setups reach you even with the browser closed.',
  off: 'Get notified on this phone or computer even when the app and browser are closed.',
  denied: 'Notifications are blocked for this site. Allow them in the browser settings, then come back.',
  unsupported: 'Not available here. Use the deployed site in Chrome, Edge or Firefox; on iPhone, first add the app to the Home Screen (iOS 16.4+).',
  not_configured: 'Not set up on the server yet (VAPID keys missing). See SETUP.md, "Push alerts".',
};

function PushRow() {
  const [st, setSt] = useState<PushState | 'busy' | null>(null);
  useEffect(() => {
    void pushState().then(setSt);
  }, []);
  const state = st === 'busy' || st === null ? null : st;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-accent/40 bg-accent/5 p-3">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-semibold">Alerts when the browser is closed {state === 'on' && <Chip tone="bull">● on</Chip>}</div>
        <div className="mt-0.5 text-xs text-muted">{state ? PUSH_TEXT[state] : 'Checking…'}</div>
      </div>
      {(state === 'on' || state === 'off') && (
        <button
          disabled={st === 'busy'}
          onClick={async () => {
            setSt('busy');
            setSt(state === 'on' ? await disablePush() : await enablePush());
          }}
          className={`min-h-10 rounded-xl px-4 text-sm font-semibold disabled:opacity-50 ${state === 'on' ? 'border border-line hover:bg-surface2' : 'bg-accent text-black'}`}
        >
          {state === 'on' ? 'Turn off' : 'Turn on'}
        </button>
      )}
    </div>
  );
}
