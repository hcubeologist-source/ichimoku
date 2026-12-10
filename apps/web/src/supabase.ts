/**
 * Supabase: per-person data (watchlist, investments, paper trades, alert settings, notifications) behind sign-in.
 * The publishable key is public by design: row-level security decides what each signed-in person can read or write.
 */
import { createClient, type Session } from '@supabase/supabase-js';
import { create } from 'zustand';

export const SUPABASE_URL = (import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? 'https://rqdpsnheptkbuixddcgx.supabase.co';
export const SUPABASE_KEY = (import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined) ?? 'sb_publishable_A3Prreb6T8PDNCaI7VkVKA_BGcLQUVv';

export const sb = createClient(SUPABASE_URL, SUPABASE_KEY, {
  auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, storageKey: 'ichimoku-auth' },
});

export interface Profile {
  id: string;
  display_name: string;
  email: string;
  role: 'admin' | 'member';
  active: boolean;
}

interface SessionState {
  ready: boolean;
  session: Session | null;
  profile: Profile | null;
  /** Admin "View as": whose data the personal pages show (null = own). Read-only for anyone else's. */
  viewAs: { id: string; name: string } | null;
  setViewAs: (v: { id: string; name: string } | null) => void;
}

export const useSession = create<SessionState>()((set) => ({
  ready: false,
  session: null,
  profile: null,
  viewAs: null,
  setViewAs: (viewAs) => set({ viewAs }),
}));

async function loadProfile(s: Session | null) {
  if (!s) {
    useSession.setState({ session: null, profile: null, viewAs: null, ready: true });
    return;
  }
  const { data } = await sb.from('profiles').select('id, display_name, email, role, active').eq('id', s.user.id).maybeSingle();
  useSession.setState({ session: s, profile: (data as Profile | null) ?? null, ready: true });
}

let started = false;
export function startAuth() {
  if (started) return;
  started = true;
  void sb.auth.getSession().then(({ data }) => loadProfile(data.session));
  sb.auth.onAuthStateChange((event, s) => {
    if (event === 'TOKEN_REFRESHED') useSession.setState({ session: s });
    else if (event === 'SIGNED_IN' || event === 'SIGNED_OUT' || event === 'USER_UPDATED') void loadProfile(s);
  });
}

/** The signed-in person's id, or whose data an admin is viewing. */
export const useOwnerId = () => useSession((s) => s.viewAs?.id ?? s.session?.user.id ?? null);
export const useReadOnly = () => useSession((s) => !!s.viewAs && s.viewAs.id !== s.session?.user.id);
export const useIsAdmin = () => useSession((s) => s.profile?.role === 'admin');

const FN = `${SUPABASE_URL}/functions/v1`;

export interface Person {
  id: string;
  name: string;
  admin: boolean;
}

export async function listPeople(): Promise<Person[]> {
  const r = await fetch(`${FN}/login`, { headers: { apikey: SUPABASE_KEY } });
  if (!r.ok) throw new Error('directory_unavailable');
  return ((await r.json()) as { people: Person[] }).people;
}

export async function signInByName(id: string, password: string): Promise<'ok' | 'invalid' | 'busy' | 'error'> {
  try {
    const r = await fetch(`${FN}/login`, { method: 'POST', headers: { apikey: SUPABASE_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ id, password }) });
    if (r.status === 401) return 'invalid';
    if (r.status === 429) return 'busy';
    if (!r.ok) return 'error';
    const s = (await r.json()) as { access_token: string; refresh_token: string };
    const { error } = await sb.auth.setSession({ access_token: s.access_token, refresh_token: s.refresh_token });
    return error ? 'error' : 'ok';
  } catch {
    return 'error';
  }
}

export async function signOut() {
  await sb.auth.signOut();
}

/** Admin-only people management (edge function `admin-users`). */
export async function adminCall<T>(body: Record<string, unknown>): Promise<T> {
  const token = useSession.getState().session?.access_token;
  const r = await fetch(`${FN}/admin-users`, { method: 'POST', headers: { apikey: SUPABASE_KEY, authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string; detail?: string };
  if (!r.ok) throw new Error(j.detail ?? j.error ?? `HTTP ${r.status}`);
  return j;
}
