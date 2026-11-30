-- Rollback for db/310_cloud_t3_sync.sql.
-- Stop the bridge's sync first (desk_config t3_sync_enabled = false, or roll the bridge back).
-- 1. Drop cloud_t3_sync: the bridge's calls then fail and it writes nothing.
-- 2. Hide every 't3' row so the apps stop listing them. Rows, replies and columns stay (a 't3' row
--    with replies cannot be deleted: parent_job_id is on delete restrict), so nothing is lost.
-- 3. Restore cloud_job_notify_sweep exactly as it was live before (pg_get_functiondef, 2026-11-30).
-- The origin check keeps 't3' while 't3' rows exist; narrow it by hand only after they are gone.
drop function if exists public.cloud_t3_sync(jsonb);
update public.desk_t3_jobs set t3_hidden = true where origin = 't3' and not t3_hidden;
CREATE OR REPLACE FUNCTION public.cloud_job_notify_sweep()
 RETURNS integer
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  j record; r record; n int := 0; v_sent boolean; v_nosubs boolean;
begin
  for j in
    select id, notify_request_id, notify_attempts, notify_at from public.desk_t3_jobs
     where origin <> 'desk' and status in ('done', 'failed') and notify_ok is null
       and updated_at > now() - interval '1 day'
     order by updated_at
     limit 50
  loop
    v_sent := false; v_nosubs := false;
    select status_code, content into r from net._http_response where id = j.notify_request_id;
    if found and r.status_code between 200 and 299 then
      begin
        v_sent := coalesce((r.content::jsonb -> 'results') ? 'sent', false);
        -- no phone is signed up at all: a repost cannot ring anything, so the feed row is the delivery
        v_nosubs := coalesce((r.content::jsonb ->> 'subs')::int = 0 and (r.content::jsonb ->> 'deduped') = 'false', false);
      exception when others then
        v_sent := false;
      end;
    end if;
    if v_sent then
      update public.desk_t3_jobs set notify_ok = true where id = j.id;
    elsif v_nosubs then
      update public.desk_t3_jobs set notify_ok = false where id = j.id;
    elsif j.notify_at is not null and j.notify_at > now() - interval '10 minutes' then
      null;  -- the last post still has time to land
    elsif j.notify_attempts >= 5 then
      update public.desk_t3_jobs set notify_ok = false where id = j.id;
    else
      perform public.cloud_job_notify(j.id);
      n := n + 1;
    end if;
  end loop;
  return n;
end $function$

;
revoke all on function public.cloud_job_notify_sweep() from public, anon, authenticated;
