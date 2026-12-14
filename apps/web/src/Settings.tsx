import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { askPermission, notifySupported } from './Notifications';
import { disablePush, enablePush, pushState, sendTestNotification, type PushState } from './push';
import { api } from './api';
import { UpstoxConnection } from './components';
import { useLive } from './live';
import { ago } from './format';
import { useUI } from './store';
import { sb, useIsAdmin, useSession } from './supabase';
import { initials } from './initials';
import { widgetSupported } from './FloatingPortfolio';
import { Button, Card, Chip, Field, Icons, Notice, PageHeader, SectionTitle, cx, inputCls } from './ui';

interface HealthFull {
  ok: boolean;
  mode: 'live' | 'demo';
  d1: 'ok' | 'error' | 'unbound';
  token: { source: string };
  snapshotAsOf: number | null;
  snapshotDate?: string | null;
  snapshotComplete?: boolean | null;
  snapshotRows?: number | null;
}

function NumberField({ label, hint, value, onChange, step = 1, min = 0, suffix }: { label: string; hint?: string; value: number; onChange: (n: number) => void; step?: number; min?: number; suffix?: string }) {
  return (
    <Field label={label} hint={hint}>
      <div className="flex items-center gap-2">
        <input type="number" inputMode="decimal" min={min} step={step} value={value} onChange={(e) => Number.isFinite(e.target.valueAsNumber) && onChange(e.target.valueAsNumber)} className={cx(inputCls, 'w-40')} />
        {suffix && <span className="text-sm text-muted">{suffix}</span>}
      </div>
    </Field>
  );
}

const NAV = [
  ['account', 'Account'],
  ['alerts', 'Alerts'],
  ['mcp', 'AI assistants (MCP)'],
  ['trading', 'Capital and risk'],
  ['widget', 'Floating widget'],
  ['appearance', 'Appearance'],
  ['data', 'Data and connection'],
] as const;

export function Settings() {
  const { settings, setSettings } = useUI();
  const h = useQuery({ queryKey: ['health-full'], queryFn: () => api<HealthFull>('/api/health'), retry: 0 });
  const live = useLive();
  const admin = useIsAdmin();
  const nav = NAV.filter(([id]) => id !== 'data' || admin);
  return (
    <div>
      <PageHeader title="Settings" />
      <div className="grid gap-6 lg:grid-cols-[12rem_minmax(0,1fr)]">
        <nav aria-label="Settings sections" className="hidden lg:block">
          <ul className="sticky top-20 space-y-0.5 text-sm">
            {nav.map(([id, label]) => <li key={id}><a href={`#${id}`} className="block rounded-md px-2.5 py-1.5 text-muted hover:bg-surface2 hover:text-fg">{label}</a></li>)}
          </ul>
        </nav>
        <div className="min-w-0 space-y-5">
          <AccountSettings />
          <AlertSettings />
          <McpSettings />

          <Card id="trading">
            <SectionTitle sub="Used to size trade plans on the Dashboard and stock pages.">Capital and risk</SectionTitle>
            <div className="grid gap-5 sm:grid-cols-3">
              <NumberField label="Capital" value={settings.capital} step={10000} suffix="₹" onChange={(capital) => setSettings({ capital })} />
              <NumberField label="Risk per trade" value={settings.riskPct} step={0.05} suffix="% of capital" onChange={(riskPct) => setSettings({ riskPct })} hint="Loss if the stop is hit, incl. charges." />
              <NumberField label="Max per position" value={settings.maxPositionPct} step={1} suffix="% of capital" onChange={(maxPositionPct) => setSettings({ maxPositionPct })} />
            </div>
            <label className="mt-5 flex cursor-pointer items-start gap-3 text-sm">
              <input type="checkbox" checked={settings.userChecksEvents} onChange={(e) => setSettings({ userChecksEvents: e.target.checked })} className="mt-0.5 size-4" />
              <span>I check results and board-meeting dates myself before entering.<span className="mt-0.5 block text-xs text-muted">No free source lists them, so that gate is otherwise unverified and nothing reaches BUY SETUP. Ex-dates (dividend, split, bonus) are still checked automatically.</span></span>
            </label>
          </Card>

          <Card id="widget">
            <SectionTitle sub="A small always-on-top window with your holdings and P&L, visible over other apps even when this one is minimized.">Floating portfolio widget</SectionTitle>
            {!widgetSupported() ? <Notice tone="warn">Needs desktop Chrome or Edge 116 or newer.</Notice> : <>
              <label className="flex cursor-pointer items-start gap-3 text-sm">
                <input type="checkbox" checked={settings.widget} onChange={(e) => setSettings({ widget: e.target.checked })} className="mt-0.5 size-4" />
                <span>Show the Pop out button in the header<span className="mt-0.5 block text-xs text-muted">The browser only opens it from a click, so press Pop out once per session. Keep this tab open (minimizing is fine).</span></span>
              </label>
              <div className="mt-4 flex gap-2" role="group" aria-label="Widget size">
                {([['full', 'Full list'], ['compact', 'Compact'], ['strip', 'Ticker strip']] as const).map(([id, label]) => (
                  <button key={id} type="button" aria-pressed={settings.widgetSize === id} onClick={() => setSettings({ widgetSize: id })} className={cx('inline-flex min-h-10 items-center rounded-lg border px-4 text-sm font-semibold', settings.widgetSize === id ? 'border-accent bg-accent/10 text-fg' : 'border-line text-muted')}>{label}</button>
                ))}
              </div>
            </>}
          </Card>

          <Card id="appearance">
            <SectionTitle>Appearance</SectionTitle>
            <div className="flex gap-2" role="group" aria-label="Theme">
              {(['dark', 'light'] as const).map((t) => (
                <button key={t} type="button" aria-pressed={settings.theme === t} onClick={() => setSettings({ theme: t })} className={cx('inline-flex min-h-10 items-center gap-2 rounded-lg border px-4 text-sm font-semibold', settings.theme === t ? 'border-accent bg-accent/10 text-fg' : 'border-line text-muted')}>
                  {t === 'dark' ? Icons.moon : Icons.sun}{t === 'dark' ? 'Dark' : 'Light'}
                </button>
              ))}
            </div>
          </Card>

          {admin && <Card id="data">
            <SectionTitle>Data and connection</SectionTitle>
            <UpstoxConnection />
            <div className="mt-5 border-t border-line pt-4">
              {h.isLoading ? <p className="text-sm text-muted">Checking</p> : h.isError || !h.data ? <Notice tone="warn">Could not reach the market-data service.</Notice> : (
                <dl className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
                  <div className="flex items-center justify-between"><dt className="text-muted">Mode</dt><dd>{h.data.mode === 'live' ? <Chip tone="bull">Live</Chip> : <Chip tone="warn">Demo</Chip>}</dd></div>
                  <div className="flex items-center justify-between"><dt className="text-muted">Market database</dt><dd>{h.data.d1 === 'ok' ? <Chip tone="bull">OK</Chip> : <Chip tone="bear">{h.data.d1}</Chip>}</dd></div>
                  <div className="flex items-center justify-between"><dt className="text-muted">Market-data token</dt><dd><Chip>{h.data.token.source}</Chip></dd></div>
                  <div className="flex items-center justify-between"><dt className="text-muted">Live price stream</dt><dd><Chip tone={live.status === 'open' ? 'bull' : live.status === 'unavailable' ? 'bear' : 'muted'}>{live.status === 'open' ? `Streaming ${live.subscribed}` : live.status}{live.lastTick ? ` · ${ago(live.lastTick)}` : ''}</Chip></dd></div>
                  <div className="flex items-center justify-between"><dt className="text-muted">Scores are from</dt><dd><Chip tone={h.data.snapshotComplete === false ? 'warn' : 'bull'}>{h.data.snapshotDate ?? 'unknown'}{h.data.snapshotRows ? ` · ${h.data.snapshotRows} stocks` : ''}{h.data.snapshotComplete === false ? ' · partial' : ''}</Chip></dd></div>
                  <div className="flex items-center justify-between"><dt className="text-muted">Last snapshot</dt><dd>{h.data.snapshotAsOf ? <Chip tone={Date.now() - h.data.snapshotAsOf > 36 * 3600_000 ? 'warn' : 'bull'}>{ago(h.data.snapshotAsOf)}</Chip> : <Chip tone="warn">never</Chip>}</dd></div>
                </dl>
              )}
            </div>
          </Card>}
        </div>
      </div>
    </div>
  );
}

function AccountSettings() {
  const profile = useSession((s) => s.profile);
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [msg, setMsg] = useState<{ tone: 'bull' | 'bear'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setMsg(null);
    if (pw.length < 8) return setMsg({ tone: 'bear', text: 'Use at least 8 characters.' });
    if (pw !== pw2) return setMsg({ tone: 'bear', text: 'The two passwords do not match.' });
    setBusy(true);
    const { error } = await sb.auth.updateUser({ password: pw });
    setBusy(false);
    setPw('');
    setPw2('');
    setMsg(error ? { tone: 'bear', text: error.message } : { tone: 'bull', text: 'Password changed. Use it next time you sign in.' });
  };
  return (
    <Card id="account">
      <SectionTitle sub="You sign in by picking your name and typing your password.">Account</SectionTitle>
      <div className="flex flex-wrap items-center gap-3">
        <span className="grid size-10 place-items-center rounded-full bg-accent/15 text-sm font-bold text-accent">{initials(profile?.display_name ?? '')}</span>
        <div><div className="font-semibold">{profile?.display_name}</div><div className="text-xs text-muted">{profile?.role === 'admin' ? 'Admin: can add people and view anyone' : 'Member'}</div></div>
      </div>
      <div className="mt-5 grid max-w-xl gap-3 sm:grid-cols-[1fr_1fr_auto] sm:items-end">
        <Field label="New password"><input type="password" value={pw} onChange={(e) => setPw(e.target.value)} className={inputCls} autoComplete="new-password" /></Field>
        <Field label="Repeat"><input type="password" value={pw2} onChange={(e) => setPw2(e.target.value)} className={inputCls} autoComplete="new-password" /></Field>
        <Button onClick={() => void save()} disabled={busy || !pw}>{busy ? 'Saving' : 'Change password'}</Button>
      </div>
      {msg && <Notice tone={msg.tone} className="mt-3 max-w-xl">{msg.text}</Notice>}
    </Card>
  );
}


function Toggle({ on, onChange, label, hint }: { on: boolean; onChange: (v: boolean) => void; label: string; hint?: string }) {
  return (
    <label className="flex cursor-pointer items-start gap-3 py-1 text-sm">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} className="mt-0.5 size-4" />
      <span>{label}{hint && <span className="mt-0.5 block text-xs text-muted">{hint}</span>}</span>
    </label>
  );
}

function AlertSettings() {
  const prefs = useUI((s) => s.alertPrefs);
  const set = useUI((s) => s.setAlertPrefs);
  const perm = notifySupported() ? Notification.permission : 'unsupported';
  return (
    <Card id="alerts">
      <SectionTitle sub="Saved to your account: the same on every device you sign in on.">Alerts and notifications</SectionTitle>
      <PushRow />
      <p className="mt-4 text-sm">Always on for stocks you hold, paper-trade or star: <b>exit signal</b>, <b>weakening</b>, <b>turned strong</b>, <b>stop hit</b> and <b>target reached</b>, each with a relevance score and the next step.</p>
      <div className="mt-3 grid gap-x-8 gap-y-1 sm:grid-cols-2">
        <Toggle on={prefs.browser && perm === 'granted'} onChange={async (v) => set({ browser: v ? (await askPermission()) === 'granted' : false })} label="Instant notifications while the app is open"
          hint={perm === 'unsupported' ? 'This browser does not support notifications.' : perm === 'denied' ? 'Blocked: allow notifications for this site in the browser settings.' : 'From live prices while a tab is open, even in the background.'} />
        <Toggle on={prefs.sound} onChange={(sound) => set({ sound })} label="Play a sound" hint="A short tone with each new alert." />
        <Toggle on={prefs.momentumOn} onChange={(momentumOn) => set({ momentumOn })} label="Momentum starting (market-wide)" hint="Liquid stocks whose trend turns up today on 1.3x+ normal volume, before the move is spent. At most 5 per check." />
        <Toggle on={prefs.setups} onChange={(setups) => set({ setups })} label="Setup and news changes" hint="Buy-setup changes in the daily snapshot and high-risk news on your stocks." />
      </div>
      <div className="mt-4 grid gap-5 sm:grid-cols-2">
        <NumberField label="Day move on your stocks" value={prefs.dayMove} step={0.5} min={0.5} suffix="%" onChange={(dayMove) => set({ dayMove })} hint={`Alerts at ${prefs.dayMove}%, ${Math.round((prefs.dayMove * 5) / 3)}% and ${Math.round((prefs.dayMove * 8) / 3)}% either way.`} />
        <NumberField label="Gain since starred" value={prefs.sinceAdded} step={1} min={1} suffix="%" onChange={(sinceAdded) => set({ sinceAdded })} hint={`Alerts at +${prefs.sinceAdded}%, +${prefs.sinceAdded * 2}%, +${prefs.sinceAdded * 4}% and -${prefs.sinceAdded}%.`} />
      </div>
      <p className="mt-4 text-xs text-muted">With the app open, alerts are instant. With it closed, the server checks every 15 minutes during market hours and once after the close. One event gives one notification.</p>
    </Card>
  );
}

const PUSH_TEXT: Record<PushState, string> = {
  on: 'On for this device. Alerts on your stocks reach you even with the browser closed.',
  off: 'Get notified on this phone or computer even when the app is closed.',
  denied: 'Notifications are blocked for this site. Allow them in the browser settings, then come back.',
  unsupported: 'Not available here. Use the deployed site in Chrome, Edge or Firefox; on iPhone, first add the app to the Home Screen (iOS 16.4+).',
  not_configured: 'The server cannot send yet (VAPID key missing). See SETUP.md, "Push alerts".',
};

function PushRow() {
  const [st, setSt] = useState<PushState | 'busy' | null>(null);
  const [test, setTest] = useState<{ ok: boolean; message: string } | 'busy' | null>(null);
  useEffect(() => {
    void pushState().then(setSt);
  }, []);
  const state = st === 'busy' || st === null ? null : st;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-line bg-surface2 p-3">
      <div className="min-w-0 flex-1">
        <div className="text-sm font-semibold">Alerts when the app is closed {state === 'on' && <Chip tone="bull">On</Chip>}</div>
        <div className="mt-0.5 text-xs text-muted">{state ? PUSH_TEXT[state] : 'Checking'}</div>
        {test && test !== 'busy' && <div role="status" className={cx('mt-1 text-xs font-semibold', test.ok ? 'text-bull' : 'text-bear')}>{test.message}</div>}
      </div>
      {state === 'on' && <Button variant="ghost" disabled={test === 'busy'} onClick={async () => { setTest('busy'); setTest(await sendTestNotification()); }}>{test === 'busy' ? 'Sending' : 'Send test'}</Button>}
      {(state === 'on' || state === 'off') && (
        <Button variant={state === 'on' ? 'ghost' : 'primary'} disabled={st === 'busy'} onClick={async () => { setSt('busy'); setSt(state === 'on' ? await disablePush() : await enablePush()); }}>
          {state === 'on' ? 'Turn off' : 'Turn on'}
        </Button>
      )}
    </div>
  );
}

interface McpKey { id: string; label: string; created_at: string; last_used_at: string | null }

/** Personal keys: sign an AI assistant in to this account so it can read the portfolio, watchlist and booked P&L (read only). */
function PersonalKeys({ site }: { site: string }) {
  const qc = useQueryClient();
  const keys = useQuery({ queryKey: ['mcp-keys'], queryFn: async () => { const { data, error } = await sb.from('mcp_tokens').select('id,label,created_at,last_used_at').order('created_at'); if (error) throw error; return data as McpKey[]; } });
  const [fresh, setFresh] = useState<{ url: string; label: string } | null>(null);
  const [label, setLabel] = useState('Claude');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const create = async () => {
    setBusy(true);
    setErr(null);
    const { data, error } = await sb.rpc('create_mcp_token', { p_label: label });
    setBusy(false);
    if (error) return setErr(error.message);
    setFresh({ url: `${site}/api/mcp/k/${data as string}`, label });
    void qc.invalidateQueries({ queryKey: ['mcp-keys'] });
  };
  const remove = async (id: string) => {
    await sb.from('mcp_tokens').delete().eq('id', id);
    setFresh(null);
    void qc.invalidateQueries({ queryKey: ['mcp-keys'] });
  };
  return (
    <div className="mt-6 border-t border-line pt-5">
      <div className="text-sm font-semibold">Sign the assistant in to your account</div>
      <p className="mt-1 text-xs text-muted">Create a personal key and add the connector with the private URL it gives you. The assistant can then read your portfolio, paper trades, watchlist and booked P&L (read only, it never trades) and guide you from them. Anyone with that URL can read your data: keep it private and delete the key if it leaks.</p>
      {fresh && (
        <div className="mt-3 rounded-lg border border-accent/40 bg-accent/5 p-3">
          <div className="text-xs font-semibold">Your private URL for "{fresh.label}" (shown once, copy it now)</div>
          <div className="mt-2 flex gap-2">
            <input readOnly value={fresh.url} onFocus={(e) => e.target.select()} className={cx(inputCls, 'font-mono text-xs')} aria-label="Private MCP URL" />
            <Button onClick={() => navigator.clipboard?.writeText(fresh.url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>{copied ? Icons.check : Icons.copy}{copied ? 'Copied' : 'Copy'}</Button>
          </div>
        </div>
      )}
      <ul className="mt-3 divide-y divide-line/70 text-sm">
        {(keys.data ?? []).map((k) => (
          <li key={k.id} className="flex items-center gap-3 py-2">
            <span className="font-semibold">{k.label}</span>
            <span className="text-xs text-muted">created {k.created_at.slice(0, 10)}{k.last_used_at ? `, last used ${ago(Date.parse(k.last_used_at))}` : ', never used'}</span>
            <Button variant="ghost" className="ml-auto" onClick={() => void remove(k.id)}>Delete</Button>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <Field label="Name"><input value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} className={cx(inputCls, 'w-44')} /></Field>
        <Button variant="primary" disabled={busy} onClick={() => void create()}>{busy ? 'Creating' : 'Create key'}</Button>
      </div>
      {err && <p role="alert" className="mt-2 text-xs font-semibold text-bear">{err}</p>}
    </div>
  );
}

function McpSettings() {
  const site = location.origin.includes('localhost') ? 'https://ichimoku.hcubist.com' : location.origin;
  const url = `${site}/api/mcp`;
  const signedIn = !!useSession((s) => s.session);
  const [copied, setCopied] = useState(false);
  return (
    <Card id="mcp">
      <SectionTitle sub="Ask Claude, ChatGPT, Cursor or any MCP client about setups, a stock or your holdings, using the same numbers as this app. Read only: it never places orders.">AI assistants (MCP)</SectionTitle>
      <Field label="Public server URL (market data only, no sign-in)">
        <div className="flex gap-2">
          <input readOnly value={url} onFocus={(e) => e.target.select()} className={cx(inputCls, 'font-mono text-xs')} aria-label="MCP server URL" />
          <Button onClick={() => navigator.clipboard?.writeText(url).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); })}>{copied ? Icons.check : Icons.copy}{copied ? 'Copied' : 'Copy'}</Button>
        </div>
      </Field>
      <ol className="mt-4 list-decimal space-y-1 pl-5 text-sm text-muted">
        <li><b className="text-fg">Claude</b>: Settings, Connectors, Add custom connector, paste the URL.</li>
        <li><b className="text-fg">ChatGPT</b>: Settings, Connectors (developer mode), Create, paste the URL.</li>
        <li><b className="text-fg">Cursor / others</b>: add an MCP server of type "http" with this URL.</li>
      </ol>
      {signedIn && <PersonalKeys site={site} />}
      <p className="mt-3 text-xs text-muted">Useful tools: top_buys (what to buy now, ranked by odds), portfolio_review (your saved portfolio once signed in, or paste holdings), my_watchlist, my_daily_pnl, analyze_stock, check_position, fno_setups, market_overview. If the connector shows an old icon, remove and add it again.</p>
    </Card>
  );
}
