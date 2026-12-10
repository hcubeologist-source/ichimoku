/** Sign-in: pick your name, type your password. No sign-up: the admin creates every account. */
import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { listPeople, signInByName } from './supabase';
import { Button, Field, Icons, Notice, cx, inputCls } from './ui';

const LAST = 'ichimoku-last-person';

export function Login() {
  const people = useQuery({ queryKey: ['people-directory'], queryFn: listPeople, retry: 1, staleTime: 60_000 });
  const [id, setId] = useState(() => localStorage.getItem(LAST) ?? '');
  const [pw, setPw] = useState('');
  const [show, setShow] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const list = people.data ?? [];
  useEffect(() => {
    if (list.length && !list.some((p) => p.id === id)) setId('');
  }, [list, id]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErr(null);
    if (!id) return setErr('Select who you are.');
    if (!pw) return setErr('Enter your password.');
    setBusy(true);
    const r = await signInByName(id, pw);
    setBusy(false);
    if (r === 'ok') {
      localStorage.setItem(LAST, id);
      return;
    }
    setPw('');
    setErr(r === 'invalid' ? 'That password is not right for this person.' : r === 'busy' ? 'Too many attempts. Wait a minute and try again.' : 'Could not reach the sign-in service. Check your connection and retry.');
  };

  return (
    <div className="grid min-h-screen place-items-center bg-bg px-4 py-10">
      <div className="w-full max-w-sm">
        <div className="mb-8 flex items-center gap-3">
          <img src="/favicon.svg" alt="" className="size-10 rounded-xl" />
          <div>
            <div className="text-lg font-semibold tracking-tight">Ichimoku Desk</div>
            <div className="text-xs text-muted">Swing setups, portfolios and alerts for NSE and BSE</div>
          </div>
        </div>
        <form onSubmit={submit} className="space-y-4 rounded-xl border border-line bg-surface p-6 shadow-sm">
          <div>
            <h1 className="text-base font-semibold">Sign in</h1>
            <p className="mt-0.5 text-xs text-muted">Select your name and enter the password your admin set for you.</p>
          </div>
          <Field label="Who are you?">
            {people.isLoading ? (
              <div className={cx(inputCls, 'flex items-center text-muted')}>Loading people</div>
            ) : people.isError ? (
              <Notice tone="bear">The people list did not load. <button type="button" className="font-semibold underline" onClick={() => people.refetch()}>Retry</button></Notice>
            ) : list.length === 0 ? (
              <Notice tone="warn">No accounts yet. The admin creates the first account in Supabase (see SETUP.md, section Accounts).</Notice>
            ) : (
              <select value={id} onChange={(e) => setId(e.target.value)} className={inputCls} aria-label="Select your name" autoFocus={!id}>
                <option value="">Select your name</option>
                {list.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select>
            )}
          </Field>
          <Field label="Password">
            <div className="relative">
              <input type={show ? 'text' : 'password'} value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="current-password" className={cx(inputCls, 'pr-16')} autoFocus={!!id} />
              <button type="button" onClick={() => setShow((s) => !s)} className="absolute right-2 top-1/2 -translate-y-1/2 text-xs font-semibold text-muted hover:text-fg">{show ? 'Hide' : 'Show'}</button>
            </div>
          </Field>
          {err && <Notice tone="bear">{err}</Notice>}
          <Button type="submit" variant="primary" className="w-full" disabled={busy || !list.length}>{Icons.lock}{busy ? 'Signing in' : 'Sign in'}</Button>
          <p className="text-center text-[11px] text-muted">Forgot your password? Ask the admin to reset it.</p>
        </form>
        <p className="mt-6 text-center text-[11px] text-muted">Decision support only. You confirm every trade. Not investment advice.</p>
      </div>
    </div>
  );
}
