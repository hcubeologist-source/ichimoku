-- Accounts, watchlists, transactions (real + paper), alert preferences, push subscriptions, alert state and the
-- notification inbox. Every table is per person and protected by row-level security; the admin may read every row
-- ("View as"). Writes to alert_state and notifications come only from the alerts job (secret key).

create schema if not exists app;
revoke all on schema app from public;
grant usage on schema app to authenticated;

-- Known people: names and roles applied when their login is created (dashboard or the admin-users function).
-- RLS on with no policies: only the secret key (edge functions) reads it.
create table public.roster (
  email text primary key,
  display_name text not null unique,
  role text not null default 'member' check (role in ('admin', 'member'))
);
insert into public.roster (email, display_name, role) values
  ('hiterist13519@gmail.com', 'Hitesh Kumar Bhuwalka', 'admin'),
  ('kkagarwalandassociates@gmail.com', 'Aveek Agarwal', 'member'),
  ('tanaysaraf84@gmail.com', 'Tanay Saraf', 'member');

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null unique,
  email text not null,
  role text not null default 'member' check (role in ('admin', 'member')),
  active boolean not null default true,
  created_at timestamptz not null default now()
);

-- Admin check, private schema (not reachable through the Data API), used by the policies.
create or replace function app.is_admin() returns boolean
language sql stable security definer set search_path = ''
as $$
  select exists (select 1 from public.profiles p where p.id = (select auth.uid()) and p.role = 'admin' and p.active);
$$;
revoke all on function app.is_admin() from public;
grant execute on function app.is_admin() to authenticated;

-- A new login gets its profile. Sign-up is closed: a login comes from the admin-users function (app_metadata, which
-- a public sign-up cannot set) or, for people on the roster, from the dashboard with "auto confirm" ticked.
create or replace function app.on_auth_user_created() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  r public.roster%rowtype;
  by_admin boolean := nullif(new.raw_app_meta_data ->> 'display_name', '') is not null;
begin
  select * into r from public.roster where lower(email) = lower(new.email);
  -- Roster logins (dashboard "Add user") get a profile, i.e. access, only once the email is confirmed; the
  -- dashboard confirms right after the insert, so on_auth_user_confirmed below creates the profile then.
  if not by_admin and r.email is null then
    raise exception 'Sign-up is closed. Ask the admin for access.';
  end if;
  if not by_admin and new.email_confirmed_at is null then
    return new;
  end if;
  insert into public.profiles (id, display_name, email, role)
  values (
    new.id,
    coalesce(case when by_admin then new.raw_app_meta_data ->> 'display_name' end, r.display_name, split_part(new.email, '@', 1)),
    new.email,
    coalesce(case when by_admin then (case when new.raw_app_meta_data ->> 'role' = 'admin' then 'admin' else 'member' end) end, r.role, 'member')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;
revoke all on function app.on_auth_user_created() from public;
create trigger on_auth_user_created after insert on auth.users for each row execute function app.on_auth_user_created();
create trigger on_auth_user_confirmed after update of email_confirmed_at on auth.users for each row
  when (old.email_confirmed_at is null and new.email_confirmed_at is not null)
  execute function app.on_auth_user_created();

create table public.watchlist (
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  instrument_key text not null,
  symbol text not null,
  name text,
  added_at timestamptz not null default now(),
  added_price numeric,
  note text,
  primary key (user_id, instrument_key)
);

-- Real investments and paper trades: dated buys and sells. Holdings, average cost and realized P&L are computed
-- from these rows (packages/core/src/holdings.ts).
create table public.trades (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  book text not null check (book in ('real', 'paper')),
  instrument_key text,
  symbol text not null,
  name text,
  exchange text,
  side text not null check (side in ('buy', 'sell')),
  qty numeric not null check (qty > 0),
  price numeric not null check (price > 0),
  price_source text not null default 'manual' check (price_source in ('live', 'manual', 'import')),
  traded_on date not null default current_date,
  charges numeric not null default 0 check (charges >= 0),
  target numeric check (target is null or target > 0),
  stop numeric check (stop is null or stop > 0),
  note text check (note is null or length(note) <= 2000),
  created_at timestamptz not null default now()
);
create index trades_user_book_idx on public.trades (user_id, book, traded_on);

create table public.alert_prefs (
  user_id uuid primary key default auth.uid() references public.profiles (id) on delete cascade,
  prefs jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table public.push_subs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references public.profiles (id) on delete cascade,
  endpoint text not null,
  p256dh text not null,
  auth text not null,
  user_agent text,
  created_at timestamptz not null default now(),
  last_ok_at timestamptz,
  unique (user_id, endpoint)
);

-- Trend health per person and stock, kept by the alerts job: alerts fire on changes of level, never twice.
create table public.alert_state (
  user_id uuid not null references public.profiles (id) on delete cascade,
  instrument_key text not null,
  level text not null,
  peak_score numeric,
  last_score numeric,
  updated_at timestamptz not null default now(),
  primary key (user_id, instrument_key)
);

create table public.notifications (
  id bigint generated always as identity primary key,
  user_id uuid not null references public.profiles (id) on delete cascade,
  dedupe_key text not null,
  kind text not null,
  severity text not null default 'info' check (severity in ('critical', 'warning', 'info', 'positive')),
  relevance integer not null default 50 check (relevance between 0 and 100),
  instrument_key text,
  symbol text,
  title text not null,
  body text not null,
  action text,
  created_at timestamptz not null default now(),
  read_at timestamptz,
  unique (user_id, dedupe_key)
);
create index notifications_user_created_idx on public.notifications (user_id, created_at desc);

-- Row-level security ---------------------------------------------------------------------------------------------
alter table public.roster enable row level security;
alter table public.profiles enable row level security;
alter table public.watchlist enable row level security;
alter table public.trades enable row level security;
alter table public.alert_prefs enable row level security;
alter table public.push_subs enable row level security;
alter table public.alert_state enable row level security;
alter table public.notifications enable row level security;

create policy profiles_read on public.profiles for select to authenticated
  using (id = (select auth.uid()) or (select app.is_admin()));

-- Own rows: full access. Admin: read everyone's.
create policy watchlist_read on public.watchlist for select to authenticated using (user_id = (select auth.uid()) or (select app.is_admin()));
create policy watchlist_insert on public.watchlist for insert to authenticated with check (user_id = (select auth.uid()));
create policy watchlist_update on public.watchlist for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy watchlist_delete on public.watchlist for delete to authenticated using (user_id = (select auth.uid()));

create policy trades_read on public.trades for select to authenticated using (user_id = (select auth.uid()) or (select app.is_admin()));
create policy trades_insert on public.trades for insert to authenticated with check (user_id = (select auth.uid()));
create policy trades_update on public.trades for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy trades_delete on public.trades for delete to authenticated using (user_id = (select auth.uid()));

create policy alert_prefs_read on public.alert_prefs for select to authenticated using (user_id = (select auth.uid()) or (select app.is_admin()));
create policy alert_prefs_insert on public.alert_prefs for insert to authenticated with check (user_id = (select auth.uid()));
create policy alert_prefs_update on public.alert_prefs for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

create policy push_subs_read on public.push_subs for select to authenticated using (user_id = (select auth.uid()));
create policy push_subs_insert on public.push_subs for insert to authenticated with check (user_id = (select auth.uid()));
create policy push_subs_update on public.push_subs for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy push_subs_delete on public.push_subs for delete to authenticated using (user_id = (select auth.uid()));

create policy alert_state_read on public.alert_state for select to authenticated using (user_id = (select auth.uid()) or (select app.is_admin()));

create policy notifications_read on public.notifications for select to authenticated using (user_id = (select auth.uid()) or (select app.is_admin()));
create policy notifications_update on public.notifications for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy notifications_delete on public.notifications for delete to authenticated using (user_id = (select auth.uid()));

-- Data API grants: nothing for anon; signed-in people get exactly what the policies allow.
revoke all on public.profiles, public.watchlist, public.trades, public.alert_prefs, public.push_subs, public.alert_state, public.notifications from anon, authenticated;
grant select on public.profiles to authenticated;
grant select, insert, update, delete on public.watchlist, public.trades, public.push_subs to authenticated;
grant select, insert, update on public.alert_prefs to authenticated;
grant select on public.alert_state to authenticated;
grant select, delete on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;
grant all on public.profiles, public.watchlist, public.trades, public.alert_prefs, public.push_subs, public.alert_state, public.notifications to service_role;
grant usage on schema app to service_role;
revoke all on public.roster from anon, authenticated;
grant all on public.roster to service_role;
