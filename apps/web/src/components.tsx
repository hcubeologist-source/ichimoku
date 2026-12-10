import { freshness, type Quote } from '@ichimoku/core';
import { changeText, tone } from './format';
import { ERROR_TEXT, useAuthStatus, useHealth } from './api';
import { Button, Chip, Icons } from './ui';
import { useUI } from './store';
import { useDataStatus } from './data';
import { useIsAdmin } from './supabase';

const TONE = { LIVE: 'bull', DELAYED: 'warn', STALE: 'bear', MARKET_CLOSED: 'muted', TOKEN_INVALID: 'bear', NO_DATA: 'muted' } as const;
const ICON = { LIVE: '', DELAYED: '', STALE: '', MARKET_CLOSED: '', TOKEN_INVALID: '', NO_DATA: '' } as const;

export function FreshnessBadge({ quote, marketOpen, tokenValid, now = Date.now() }: { quote?: Pick<Quote, 'ts'>; marketOpen: boolean; tokenValid: boolean; now?: number }) {
  const f = freshness(quote, now, { marketOpen, tokenValid });
  return (
    <Chip tone={TONE[f.status]}>
      <span aria-hidden>{ICON[f.status]}</span>
      {f.label}
    </Chip>
  );
}

/**
 * Change vs the previous session's close, amount and percent. Pass a live quote, or the snapshot's last two closes
 * (then the session date is shown so it is never mistaken for a live move).
 */
export function Change({ quote, row, className = '' }: { quote?: Pick<Quote, 'change' | 'changePct'>; row?: { close: number; prevClose: number; date: string }; className?: string }) {
  const amount = quote?.change ?? (row && row.prevClose ? row.close - row.prevClose : null);
  const percent = quote?.changePct ?? (row && row.prevClose ? ((row.close - row.prevClose) / row.prevClose) * 100 : null);
  const live = quote?.change != null;
  return (
    <span className={`num ${tone(amount)} ${className}`} title="Change vs the previous trading session's close">
      {changeText(amount, percent)}
      {!live && row && amount != null && <span className="ml-1 text-xs text-muted">on {row.date.slice(5)}</span>}
    </span>
  );
}

export function ModeBadge() {
  const { data, isError, refetch } = useHealth();
  if (isError)
    return (
      <button onClick={() => refetch()} className="min-h-11 text-xs font-semibold text-warn underline">
        Backend unreachable. Retry
      </button>
    );
  if (!data) return <Chip>Checking…</Chip>;
  return data.mode === 'demo' ? <Chip tone="warn">Demo data</Chip> : <Chip tone="bull">Live data</Chip>;
}

/** Shown whenever the OAuth session lapsed (daily 03:30 IST expiry): cached prices are never shown as live then. */
export function ReconnectBanner() {
  const { data } = useAuthStatus();
  if (!data?.oauthConfigured || !data.needsReconnect) return null;
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 border-b border-bear/50 bg-bear/10 px-4 py-2 text-sm">
      <span>{ERROR_TEXT.token_invalid}</span>
      <a href="/api/auth/login" className="inline-flex min-h-11 items-center rounded-xl bg-bear px-4 font-semibold text-white">
        Reconnect Upstox
      </a>
    </div>
  );
}

export function ErrorBlock({ code, onRetry }: { code: string; onRetry: () => void }) {
  return (
    <div role="alert" className="rounded-2xl border border-warn/40 bg-warn/5 p-4 text-sm">
      <p>{ERROR_TEXT[code] ?? 'Something went wrong.'}</p>
      <div className="mt-2">
        <Button onClick={onRetry}>Retry</Button>
      </div>
    </div>
  );
}

export function UpstoxConnection() {
  const { data, isLoading, isError, refetch } = useAuthStatus();
  if (isLoading) return <p className="text-sm text-muted">Checking connection…</p>;
  if (isError || !data) return <ErrorBlock code="network" onRetry={() => refetch()} />;
  const expiry = data.expiresAt ? new Date(data.expiresAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST' : null;
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">
        {data.source === 'oauth' && `Connected with daily login. Expires ${expiry}.`}
        {data.source === 'analytics' && 'Market data uses the read-only Analytics Token (valid 1 year, no daily login). Portfolio and orders need the daily login.'}
        {data.source === 'none' && 'Not connected: the app runs in Demo mode until credentials are added.'}
      </p>
      {data.oauthConfigured && (
        <a href="/api/auth/login" className="inline-flex min-h-11 items-center rounded-xl border border-line px-4 text-sm font-semibold hover:bg-surface2">
          {data.source === 'oauth' ? 'Reconnect' : 'Log in with Upstox'}
        </a>
      )}
    </div>
  );
}

/** Star / unstar. Records the price and band at the moment of starring: the base for "since added". */
export function Star({ row, price, className = '' }: { row: { key: string; sym: string; name?: string; band?: string; close?: number }; price?: number | null; className?: string }) {
  const on = useUI((s) => s.watchlist.includes(row.key));
  const toggle = useUI((s) => s.toggleWatch);
  return (
    <button
      aria-pressed={on}
      aria-label={on ? `Remove ${row.sym} from watchlist` : `Add ${row.sym} to watchlist`}
      title={on ? 'Remove from watchlist' : 'Add to watchlist'}
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        toggle(row.key, { price: price ?? row.close ?? null, band: row.band, sym: row.sym, name: row.name });
      }}
      className={`grid size-9 shrink-0 place-items-center rounded-lg transition-colors hover:bg-surface2 ${on ? 'text-warn' : 'text-muted'} ${className}`}
    >
      {on ? Icons.starFilled : Icons.star}
    </button>
  );
}

/** Shows its children to the admin only: pipeline, data-provider and connection details are not for everyone. */
export function AdminOnly({ children }: { children: React.ReactNode }) {
  return useIsAdmin() ? <>{children}</> : null;
}

const dayText = (d: string | null) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' }) : 'an earlier day');

/**
 * Everyone: a plain warning when the daily scores are older than they should be. The admin also gets what to check.
 * Prices stay live, so the wording says which part is old.
 */
export function DataBanner() {
  const st = useDataStatus();
  const admin = useIsAdmin();
  if (!st.known || !st.stale) return null;
  return (
    <div role="status" className="shrink-0 border-b border-warn/40 bg-warn/10 px-4 py-2 text-sm">
      <b className="font-semibold">Scores are out of date.</b> They are from {dayText(st.snapshotDate)} and should be from {dayText(st.expected)}. Prices are live, but check stocks again once the daily update arrives.
      {admin && <span className="text-muted"> Admin: open GitHub Actions, workflow &quot;Daily snapshot&quot;, and check the latest run.</span>}
    </div>
  );
}
