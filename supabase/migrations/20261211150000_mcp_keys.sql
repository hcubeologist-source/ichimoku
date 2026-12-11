-- Personal keys that let an AI assistant (the MCP connector) read one person's portfolio, watchlist and alert settings.
-- Only a hash is stored; the key itself is shown once when it is created. Read-only, revocable (delete the row).
create table if not exists public.mcp_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles(id) on delete cascade,
  label text not null default 'Claude',
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  last_used_at timestamptz
);
alter table public.mcp_tokens enable row level security;
revoke all on table public.mcp_tokens from anon, authenticated;
grant select, delete on table public.mcp_tokens to authenticated;
create policy mcp_tokens_select_own on public.mcp_tokens for select to authenticated using (user_id = (select auth.uid()));
create policy mcp_tokens_delete_own on public.mcp_tokens for delete to authenticated using (user_id = (select auth.uid()));

create or replace function public.create_mcp_token(p_label text default 'Claude')
returns text language plpgsql security definer set search_path = '' as $$
declare t text;
begin
  if (select auth.uid()) is null then raise exception 'not signed in'; end if;
  if (select count(*) from public.mcp_tokens where user_id = (select auth.uid())) >= 5 then
    raise exception 'You already have 5 keys: remove one first';
  end if;
  t := 'ichi_' || encode(extensions.gen_random_bytes(24), 'hex');
  insert into public.mcp_tokens (user_id, label, token_hash)
  values ((select auth.uid()), left(coalesce(nullif(trim(p_label), ''), 'Claude'), 40), encode(extensions.digest(t, 'sha256'), 'hex'));
  return t;
end $$;
revoke execute on function public.create_mcp_token(text) from public, anon;
grant execute on function public.create_mcp_token(text) to authenticated;

-- What the connector reads for a key: one person's data and nothing else. Called by the Worker with the public key.
create or replace function public.mcp_account(p_token text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare k public.mcp_tokens; p public.profiles;
begin
  if p_token is null or length(p_token) < 20 or length(p_token) > 80 then return null; end if;
  select * into k from public.mcp_tokens where token_hash = encode(extensions.digest(p_token, 'sha256'), 'hex');
  if not found then return null; end if;
  select * into p from public.profiles where id = k.user_id and active;
  if not found then return null; end if;
  if k.last_used_at is null or k.last_used_at < now() - interval '1 minute' then
    update public.mcp_tokens set last_used_at = now() where id = k.id;
  end if;
  return jsonb_build_object(
    'name', p.display_name,
    'trades', coalesce((select jsonb_agg(jsonb_build_object('book', t.book, 'key', t.instrument_key, 'symbol', t.symbol, 'name', t.name, 'side', t.side, 'qty', t.qty, 'price', t.price, 'date', t.traded_on, 'charges', t.charges, 'target', t.target, 'stop', t.stop) order by t.traded_on, t.created_at) from public.trades t where t.user_id = k.user_id), '[]'::jsonb),
    'watchlist', coalesce((select jsonb_agg(jsonb_build_object('key', w.instrument_key, 'symbol', w.symbol, 'name', w.name, 'added_at', w.added_at, 'added_price', w.added_price) order by w.added_at) from public.watchlist w where w.user_id = k.user_id), '[]'::jsonb),
    'prefs', coalesce((select a.prefs from public.alert_prefs a where a.user_id = k.user_id), '{}'::jsonb)
  );
end $$;
revoke execute on function public.mcp_account(text) from public;
grant execute on function public.mcp_account(text) to anon, authenticated;
