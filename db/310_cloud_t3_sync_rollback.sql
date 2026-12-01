-- Rollback for db/310_cloud_t3_sync.sql.
-- Stop the bridge's sync first (desk_config t3_sync_enabled = false, or roll the bridge back).
-- 1. Drop cloud_t3_sync: the bridge's calls then fail and it writes nothing.
-- 2. Hide every 't3' row so the apps stop listing them. Rows, replies and columns stay (a 't3' row
--    with replies cannot be deleted: parent_job_id is on delete restrict), so nothing is lost.
-- 3. Restore cloud_job_notify_sweep exactly as it was live before (pg_get_functiondef, 2026-11-30).
-- The origin check keeps 't3' while 't3' rows exist; narrow it by hand only after they are gone.
drop function if exists public.cloud_t3_sync(jsonb);
-- each visibility write moves the copy's rev, so a phone holding an older read takes it (Sol r4 #2)
update public.desk_t3_jobs set t3_hidden = true,
       t3_sync = coalesce(t3_sync, '{}'::jsonb) || jsonb_build_object('rev', coalesce((t3_sync->>'rev')::bigint, 0) + 1)
 where origin = 't3' and not t3_hidden;
-- an inbox root archived in T3 is listed again: the restored cloud_job_reply has no archive guard
update public.desk_t3_jobs set t3_hidden = false,
       t3_sync = coalesce(t3_sync, '{}'::jsonb) || jsonb_build_object('rev', coalesce((t3_sync->>'rev')::bigint, 0) + 1)
 where origin = 'inbox' and t3_hidden;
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

-- 4. Restore cloud_job_reply exactly as it was live before (pg_get_functiondef, 2026-11-30).
CREATE OR REPLACE FUNCTION public.cloud_job_reply(p_parent uuid, p_text text, p_client_key text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
declare
  p public.desk_t3_jobs%rowtype;
  v_text text := left(btrim(coalesce(p_text, '')), 8000);
  v_key text := nullif(left(btrim(coalesce(p_client_key, '')), 80), '');
  v_root uuid;
  v_id uuid;
  v_hit uuid;
begin
  if not public.cloud_job_operator() then
    return jsonb_build_object('ok', false, 'error', 'not_allowed');
  end if;
  if v_text !~ '[^[:space:]]' then
    return jsonb_build_object('ok', false, 'error', 'empty_reply');
  end if;
  select * into p from public.desk_t3_jobs where id = p_parent and user_id = auth.uid() for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'no_such_job');
  end if;
  if p.t3_thread_id is null then
    return jsonb_build_object('ok', false, 'error', 'no_thread_yet');
  end if;
  v_root := public.cloud_job_root(p.id);
  -- One reply at a time per thread, whichever turn of it Ivan answered (Sol r1): the busy check and
  -- the insert run under a lock on the thread, not on the parent row.
  perform pg_advisory_xact_lock(hashtextextended('cloud_job_thread:' || p.t3_thread_id, 0));
  -- A phone retry of the same reply returns the job it already made.
  if v_key is not null then
    select id into v_hit from public.desk_t3_jobs
     where origin = 'reply' and target_thread_id = p.t3_thread_id and context->>'client_key' = v_key
     limit 1;
    if v_hit is not null then
      return jsonb_build_object('ok', true, 'job_id', v_hit, 'root_job_id', v_root, 'repeat', true);
    end if;
  end if;
  if p.status not in ('done', 'failed') then
    return jsonb_build_object('ok', false, 'error', 'still_running');
  end if;
  if exists (
    select 1 from public.desk_t3_jobs r
     where (r.t3_thread_id = p.t3_thread_id or r.target_thread_id = p.t3_thread_id)
       and r.status in ('queued', 'sent', 'stalled', 'launched', 'running')
  ) then
    return jsonb_build_object('ok', false, 'error', 'thread_busy');
  end if;
  insert into public.desk_t3_jobs (user_id, title, brief, status, origin, parent_job_id, target_thread_id,
                                   context, report_token_hash, events)
  values (auth.uid(), left('Reply: ' || p.title, 120), v_text, 'queued', 'reply', p.id, p.t3_thread_id,
          jsonb_strip_nulls(jsonb_build_object('root_job_id', v_root, 'client_key', v_key)),
          encode(extensions.digest(gen_random_bytes(32), 'sha256'), 'hex'),
          jsonb_build_array(jsonb_build_object('at', now(), 'status', 'queued', 'by', 'inbox')))
  returning id into v_id;
  return jsonb_build_object('ok', true, 'job_id', v_id, 'root_job_id', v_root);
end $function$;
revoke all on function public.cloud_job_reply(uuid, text, text) from public, anon;
grant execute on function public.cloud_job_reply(uuid, text, text) to authenticated;
