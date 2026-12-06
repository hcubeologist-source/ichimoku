import { freshness, type Quote } from '@ichimoku/core';
import { ERROR_TEXT, useAuthStatus, useHealth } from './api';

const STYLE: Record<string, string> = {
  LIVE: 'border-bull text-bull',
  DELAYED: 'border-warn text-warn',
  STALE: 'border-bear text-bear',
  MARKET_CLOSED: 'border-zinc-600 text-zinc-400',
  TOKEN_INVALID: 'border-bear text-bear',
  NO_DATA: 'border-zinc-600 text-zinc-400',
};
const ICON: Record<string, string> = { LIVE: '●', DELAYED: '◐', STALE: '○', MARKET_CLOSED: '■', TOKEN_INVALID: '⚠', NO_DATA: '–' };

/** Never colour alone: icon + text on every badge. */
export function FreshnessBadge({ quote, marketOpen, tokenValid, now = Date.now() }: { quote?: Pick<Quote, 'ts'>; marketOpen: boolean; tokenValid: boolean; now?: number }) {
  const f = freshness(quote, now, { marketOpen, tokenValid });
  return (
    <span className={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-xs font-semibold ${STYLE[f.status]}`}>
      <span aria-hidden>{ICON[f.status]}</span>
      {f.label}
    </span>
  );
}

export function ModeBadge() {
  const { data, isError, refetch } = useHealth();
  if (isError)
    return (
      <button onClick={() => refetch()} className="min-h-11 rounded px-3 text-sm text-warn underline">
        ⚠ Backend unreachable — retry
      </button>
    );
  if (!data) return <span className="text-sm text-zinc-500">Checking…</span>;
  return data.mode === 'demo' ? (
    <span className="rounded border border-warn px-2 py-1 text-xs font-semibold text-warn">DEMO — no live data</span>
  ) : (
    <span className="rounded border border-bull px-2 py-1 text-xs font-semibold text-bull">● LIVE DATA</span>
  );
}

/** Shown whenever the OAuth session lapsed (daily 03:30 IST expiry) — cached prices are never shown as live then. */
export function ReconnectBanner() {
  const { data } = useAuthStatus();
  if (!data?.oauthConfigured || !data.needsReconnect) return null;
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 border-b border-bear bg-bear/10 px-4 py-2 text-sm">
      <span>⚠ {ERROR_TEXT.token_invalid}</span>
      <a href="/api/auth/login" className="flex min-h-11 items-center rounded bg-bear px-4 font-semibold text-black">
        Reconnect Upstox
      </a>
    </div>
  );
}

export function ErrorBlock({ code, onRetry }: { code: string; onRetry: () => void }) {
  return (
    <div role="alert" className="rounded border border-warn/50 p-4 text-sm">
      <p>⚠ {ERROR_TEXT[code] ?? 'Something went wrong.'}</p>
      <button onClick={onRetry} className="mt-2 min-h-11 rounded border border-zinc-600 px-4">
        Retry
      </button>
    </div>
  );
}

export function UpstoxConnection() {
  const { data, isLoading, isError, refetch } = useAuthStatus();
  if (isLoading) return <p className="text-zinc-500">Checking connection…</p>;
  if (isError || !data) return <ErrorBlock code="network" onRetry={() => refetch()} />;
  const expiry = data.expiresAt ? new Date(data.expiresAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) + ' IST' : null;
  return (
    <section aria-labelledby="up" className="space-y-2 rounded border border-zinc-800 p-4">
      <h3 id="up" className="font-semibold">Upstox connection</h3>
      <p className="text-sm text-zinc-400">
        {data.source === 'oauth' && `Connected (daily login). Expires ${expiry}.`}
        {data.source === 'analytics' && 'Using the read-only Analytics Token for market data (no daily login needed). Portfolio and orders need a daily login.'}
        {data.source === 'none' && 'Not connected. The app runs in Demo mode until credentials are added.'}
      </p>
      {data.oauthConfigured && (
        <a href="/api/auth/login" className="inline-flex min-h-11 items-center rounded border border-zinc-600 px-4">
          {data.source === 'oauth' ? 'Reconnect' : 'Log in with Upstox'}
        </a>
      )}
    </section>
  );
}
