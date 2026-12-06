import { useQuery } from '@tanstack/react-query';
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
