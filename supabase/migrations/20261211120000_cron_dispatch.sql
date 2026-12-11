-- Reliable timers. GitHub's own scheduler skipped most scheduled runs (3 alert runs in two days), so push alerts and
-- the daily snapshot never fired on time. pg_cron fires on time; it only tells GitHub to start the existing workflows.
-- One secret is needed, created by the project owner in the SQL editor (never committed):
--   select vault.create_secret('<GitHub fine-grained token: this repo only, Actions: read and write>', 'github_dispatch_token');
-- Until that secret exists every call is a harmless no-op.

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;

create or replace function app.dispatch_workflow(wf text, inputs jsonb default '{}'::jsonb)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  tok text;
  rid bigint;
begin
  select decrypted_secret into tok from vault.decrypted_secrets where name = 'github_dispatch_token' limit 1;
  if tok is null or tok = '' then
    return null;
  end if;
  select net.http_post(
    url := 'https://api.github.com/repos/hcubeologist-source/ichimoku/actions/workflows/' || wf || '/dispatches',
    headers := jsonb_build_object(
      'Authorization', 'Bearer ' || tok,
      'Accept', 'application/vnd.github+json',
      'X-GitHub-Api-Version', '2022-11-28',
      'User-Agent', 'ichimoku-supabase-cron',
      'Content-Type', 'application/json'
    ),
    body := jsonb_build_object('ref', 'main', 'inputs', inputs)
  ) into rid;
  return rid;
end;
$$;

revoke all on function app.dispatch_workflow(text, jsonb) from public, anon, authenticated;

-- What GitHub answered to the last calls (204 = started). Admins read it from the SQL editor only.
create or replace view app.dispatch_log with (security_invoker = true) as
select r.id, r.created, r.status_code, left(r.content, 200) as answer
from net._http_response r
order by r.id desc
limit 50;
revoke all on app.dispatch_log from public, anon, authenticated;

-- Times are UTC (pg_cron). IST = UTC + 5:30.
select cron.schedule('ichimoku-push-open', '45,55 3 * * 1-5', $$select app.dispatch_workflow('push-alerts.yml')$$);            -- 09:15, 09:25 IST
select cron.schedule('ichimoku-push', '*/10 4-9 * * 1-5', $$select app.dispatch_workflow('push-alerts.yml')$$);                -- 09:30 - 15:20 IST
select cron.schedule('ichimoku-snapshot-1', '35 11 * * 1-5', $$select app.dispatch_workflow('pipeline.yml', '{"if_needed":"true"}')$$); -- 17:05 IST
select cron.schedule('ichimoku-snapshot-2', '30 12 * * 1-5', $$select app.dispatch_workflow('pipeline.yml', '{"if_needed":"true"}')$$); -- 18:00 IST
select cron.schedule('ichimoku-snapshot-3', '0 14 * * 1-5', $$select app.dispatch_workflow('pipeline.yml', '{"if_needed":"true"}')$$);  -- 19:30 IST
select cron.schedule('ichimoku-snapshot-4', '30 16 * * 1-5', $$select app.dispatch_workflow('pipeline.yml', '{"if_needed":"true"}')$$); -- 22:00 IST
select cron.schedule('ichimoku-full-weekly', '30 3 * * 0', $$select app.dispatch_workflow('pipeline.yml', '{"full":"true"}')$$);     -- Sunday 09:00 IST
-- Keep the log small.
select cron.schedule('ichimoku-cron-cleanup', '0 2 * * *', $$delete from cron.job_run_details where end_time < now() - interval '7 days'$$);
