import { useQuery } from '@tanstack/react-query';

export class ApiError extends Error {
  constructor(
    public code: string,
    public status: number,
    public detail?: Record<string, unknown>,
  ) {
    super(code);
  }
}

/** Every request has a hard deadline so no screen can spin forever. */
export async function api<T>(path: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  const { timeoutMs = 8000, ...rest } = init;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(path, { cache: 'no-store', ...rest, signal: ctl.signal });
    const body = (await r.json().catch(() => ({}))) as Record<string, unknown>;
    if (!r.ok) throw new ApiError(String(body.error ?? `http_${r.status}`), r.status, body);
    return body as T;
  } catch (e) {
    if (e instanceof ApiError) throw e;
    if ((e as Error).name === 'AbortError') throw new ApiError('timeout', 0);
    throw new ApiError('network', 0);
  } finally {
    clearTimeout(timer);
  }
}

export interface Health {
  ok: boolean;
  mode: 'live' | 'demo';
  token: { source: 'oauth' | 'analytics' | 'none'; expiresAt: number | null };
}
export interface AuthStatus {
  connected: boolean;
  source: 'oauth' | 'analytics' | 'none';
  expiresAt: number | null;
  oauthConfigured: boolean;
  needsReconnect: boolean;
}

export const useHealth = () => useQuery({ queryKey: ['health'], queryFn: () => api<Health>('/api/health'), refetchInterval: 60_000 });
export const useAuthStatus = () => useQuery({ queryKey: ['auth'], queryFn: () => api<AuthStatus>('/api/auth/status'), refetchInterval: 60_000 });

export const ERROR_TEXT: Record<string, string> = {
  token_invalid: 'Upstox session expired. Reconnect to see live prices.',
  no_credentials: 'No Upstox credentials yet — running in Demo mode.',
  rate_limited: 'Upstox rate limit reached. Retrying shortly.',
  upstream_timeout: 'Upstox did not answer in time.',
  timeout: 'Request timed out.',
  network: 'Network problem.',
};
