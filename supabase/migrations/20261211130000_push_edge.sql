-- Push alerts run as a Supabase Edge Function (supabase/functions/push-alerts), started by pg_cron every 5 minutes
-- during market hours. Secrets stay in Vault. The owner adds the one that only they hold:
--   select vault.create_secret('<VAPID private key>', 'vapid_private_key');

-- Public key (also shipped to browsers) and the contact the push services see.
select vault.create_secret('BNflBJ3J1YjY1wraRgQd0WL-5qjGWeQ3MNIPPpMqY5Dp3Rg4Z-C1mszpMjIMYVhYgrSomyHvSuzdicm-QYph8sA', 'vapid_public_key')
where not exists (select 1 from vault.secrets where name = 'vapid_public_key');
select vault.create_secret('https://ichimoku.hcubist.com', 'vapid_subject')
where not exists (select 1 from vault.secrets where name = 'vapid_subject');
-- Shared secret between the timer and the function (never leaves the database except to the function).
select vault.create_secret(encode(extensions.gen_random_bytes(24), 'hex'), 'cron_secret')
where not exists (select 1 from vault.secrets where name = 'cron_secret');

-- The function reads its secrets through this; only the service role can call it.
create or replace function public.push_secrets()
returns jsonb
language sql
security definer
set search_path = ''
as $$
  select coalesce(jsonb_object_agg(name, decrypted_secret), '{}'::jsonb)
  from vault.decrypted_secrets
  where name in ('vapid_private_key', 'vapid_public_key', 'vapid_subject', 'cron_secret');
$$;
revoke all on function public.push_secrets() from public, anon, authenticated;
grant execute on function public.push_secrets() to service_role;

create or replace function app.call_push_function(body jsonb default '{}'::jsonb)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  sec text;
  rid bigint;
begin
  select decrypted_secret into sec from vault.decrypted_secrets where name = 'cron_secret' limit 1;
  if sec is null then
    return null;
  end if;
  select net.http_post(
    url := 'https://rqdpsnheptkbuixddcgx.supabase.co/functions/v1/push-alerts',
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-cron-secret', sec),
    body := body,
    timeout_milliseconds := 55000
  ) into rid;
  return rid;
end;
$$;
revoke all on function app.call_push_function(jsonb) from public, anon, authenticated;

-- The GitHub-dispatch timers for push are replaced by the function.
select cron.unschedule(jobname) from cron.job where jobname in ('ichimoku-push-open', 'ichimoku-push');
-- 08:30 - 16:25 IST on weekdays; the function itself does nothing unless the exchange is open.
select cron.schedule('ichimoku-push-edge', '*/5 3-10 * * 1-5', $$select app.call_push_function()$$);
-- After the daily snapshot: trend-health alerts on the new closes (and news on held stocks).
select cron.schedule('ichimoku-push-closes-1', '45 12 * * 1-5', $$select app.call_push_function('{"setupsOnly":true}')$$); -- 18:15 IST
select cron.schedule('ichimoku-push-closes-2', '0 15 * * 1-5', $$select app.call_push_function('{"setupsOnly":true}')$$);  -- 20:30 IST
