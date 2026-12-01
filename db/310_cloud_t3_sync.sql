-- Cloud jobs follow Ivan Cloud T3 both ways (2026-11-30).
--
-- 1. A thread Ivan starts in T3 on Ivan Cloud (the T3 phone app or the web app) shows up in the
--    inbox's Cloud jobs as an origin 't3' row, and he can answer it from there: cloud_job_reply
--    works on it unchanged (the row is his, finished, and carries the thread).
-- 2. Every Cloud jobs thread keeps a copy of its last messages (t3_sync), so a conversation he
--    continued in T3 reads the same in the inbox.
--
-- The bridge on Ivan Cloud (ivan-cloud-agents t3-host/desk-bridge) is the only writer, through
-- cloud_t3_sync (service_role). A 't3' row is never claimed, launched or reported by the poller
-- (it filters origin 't3' out) and never rings: the phone already hears from T3 itself.
--
-- Readers checked (who-reads desk_t3_jobs, 2026-11-30): content-desk reads origin 'desk' only; the
-- web Cloud page reads 'inbox'/'reply' only; the notify sweep is narrowed below; the cloud poller
-- filters 't3' in the bridge release that first writes such rows.
--
-- ORDER: apply this before the bridge that calls cloud_t3_sync. Rollback: 310_cloud_t3_sync_rollback.sql.

alter table public.desk_t3_jobs add column if not exists t3_sync jsonb;
alter table public.desk_t3_jobs add column if not exists t3_hidden boolean not null default false;
alter table public.desk_t3_jobs add column if not exists t3_active_at timestamptz;

alter table public.desk_t3_jobs drop constraint if exists desk_t3_jobs_origin_check;
alter table public.desk_t3_jobs add constraint desk_t3_jobs_origin_check
  check (origin in ('desk', 'inbox', 'reply', 't3'));

-- one mirror row per thread
create unique index if not exists desk_t3_jobs_t3_thread_uniq
  on public.desk_t3_jobs (t3_thread_id) where origin = 't3';
create index if not exists desk_t3_jobs_thread_idx
  on public.desk_t3_jobs (t3_thread_id) where t3_thread_id is not null;

-- The bridge's sync. p_rows: up to 50 objects
--   {thread_id, title, brief, status: running|done|failed, summary, link, messages: [{role, text, at}],
--    source, created_at, active_at, hidden, launch_marker}
-- For each thread:
--   - a Cloud job root ('inbox') already bound to it gets the message copy (t3_sync, t3_active_at)
--     and nothing else: its status stays the poller's;
--   - a thread bound to a Content Desk job ('desk') is left alone;
--   - a thread carrying a launch marker but no job yet is a launch in flight: left alone;
--   - anything else becomes (or updates) its 't3' row, owned by the cloud operator.
-- Rows are written only when something changed, so a quiet tick sends no realtime event.
create or replace function public.cloud_t3_sync(p_rows jsonb)
returns jsonb language plpgsql security definer set search_path = public, extensions, pg_temp as $f$
declare
  v_uid uuid;
  r jsonb;
  v_thread text;
  v_status text;
  v_msgs jsonb;
  v_sync jsonb;
  v_hidden boolean;
  v_active timestamptz;
  v_created timestamptz;
  v_title text;
  v_link text;
  v_summary text;
  v_brief text;
  j public.desk_t3_jobs%rowtype;
  v_out jsonb := '[]'::jsonb;
  v_n int;
begin
  begin
    select (value #>> '{}')::uuid into v_uid from public.desk_config
     where key = 'cloud_operator_uid' and jsonb_typeof(value) = 'string';
  exception when others then
    v_uid := null;
  end;
  if v_uid is null then
    return jsonb_build_object('ok', false, 'error', 'no_operator');
  end if;
  if jsonb_typeof(p_rows) is distinct from 'array' or jsonb_array_length(p_rows) > 50 then
    return jsonb_build_object('ok', false, 'error', 'bad_rows');
  end if;

  for r in select value from jsonb_array_elements(p_rows) loop
    if jsonb_typeof(r) <> 'object' then
      continue;
    end if;
    v_thread := nullif(left(btrim(coalesce(r->>'thread_id', '')), 200), '');
    if v_thread is null then
      continue;
    end if;
    v_hidden := coalesce(r->>'hidden', '') = 'true';
    v_status := r->>'status';
    -- a visible row must say how the thread stands: a missing or unknown status is never read as done,
    -- which would offer a reply into a thread that may still be working (Sol r1 #10)
    if not v_hidden and (v_status is null or v_status not in ('running', 'done', 'failed')) then
      v_out := v_out || jsonb_build_object('thread_id', v_thread, 'outcome', 'bad_status');
      continue;
    end if;
    -- the message copy: an array of {role, text, at}, at most 40 entries and 60 kB
    v_msgs := case when jsonb_typeof(r->'messages') = 'array' then r->'messages' else '[]'::jsonb end;
    if jsonb_array_length(v_msgs) > 40 or length(v_msgs::text) > 60000 then
      v_msgs := '[]'::jsonb;
    end if;
    -- running: the thread is working in T3 right now, so the app holds replies (Sol r1 #3)
    v_sync := jsonb_build_object('messages', v_msgs, 'source', left(coalesce(r->>'source', ''), 20),
                                 'running', v_status = 'running');
    begin
      v_active := (r->>'active_at')::timestamptz;
    exception when others then
      v_active := null;
    end;
    begin
      v_created := (r->>'created_at')::timestamptz;
    exception when others then
      v_created := null;
    end;
    v_link := nullif(btrim(coalesce(r->>'link', '')), '');
    if v_link is not null and (length(v_link) > 500 or v_link !~ '^https://[^\s]+$') then
      v_link := null;
    end if;

    -- a root already bound to this thread: inbox gets the copy, desk is left alone
    select * into j from public.desk_t3_jobs
     where t3_thread_id = v_thread and origin in ('inbox', 'desk')
     order by created_at limit 1;
    if found then
      -- only the current operator's rows get copies: after an operator change, a thread's messages never
      -- land on the previous owner's row (Sol r1 #2)
      if j.user_id is distinct from v_uid then
        v_out := v_out || jsonb_build_object('thread_id', v_thread, 'outcome', 'owner_conflict');
        continue;
      end if;
      if j.origin = 'inbox' and v_hidden then
        -- archived in T3: the root keeps that state whether or not it looked busy, so neither the phone's
        -- composer nor cloud_job_reply takes a reply into it (Sol r2/r3 #3/#1). running is cleared too.
        if not j.t3_hidden or coalesce((j.t3_sync->>'running')::boolean, false) then
          update public.desk_t3_jobs
             set t3_hidden = true,
                 t3_sync = coalesce(j.t3_sync, '{}'::jsonb) || jsonb_build_object('running', false, 'rev', coalesce((j.t3_sync->>'rev')::bigint, 0) + 1)
           where id = j.id;
          v_out := v_out || jsonb_build_object('thread_id', v_thread, 'outcome', 'bound_updated');
        else
          v_out := v_out || jsonb_build_object('thread_id', v_thread, 'outcome', 'bound');
        end if;
      elsif j.origin = 'inbox'
         and (j.t3_hidden or (j.t3_sync - 'rev') is distinct from v_sync or j.t3_active_at is distinct from v_active) then
        -- updated_at stays: it is the poller's and the notify sweep's clock. rev orders copies for the app,
        -- since neither updated_at nor active_at moves on every copy change (Sol r2 #4). A thread back from
        -- the archive is visible again (Sol r3 #1).
        update public.desk_t3_jobs
           set t3_sync = v_sync || jsonb_build_object('rev', coalesce((j.t3_sync->>'rev')::bigint, 0) + 1), t3_active_at = v_active,
               t3_hidden = false
         where id = j.id;
        v_out := v_out || jsonb_build_object('thread_id', v_thread, 'outcome', 'bound_updated');
      else
        v_out := v_out || jsonb_build_object('thread_id', v_thread, 'outcome', case when j.origin = 'inbox' then 'bound' else 'desk' end);
      end if;
      continue;
    end if;
    if coalesce(r->>'launch_marker', '') = 'true' then
      v_out := v_out || jsonb_build_object('thread_id', v_thread, 'outcome', 'pending');
      continue;
    end if;

    v_title := left(btrim(regexp_replace(coalesce(r->>'title', ''), '\s+', ' ', 'g')), 120);
    v_brief := left(btrim(coalesce(r->>'brief', '')), 8000);
    v_summary := nullif(left(btrim(coalesce(r->>'summary', '')), 4000), '');
    if v_title !~ '[^[:space:]]' then
      v_title := coalesce(nullif(left(btrim(regexp_replace(v_brief, '\s+', ' ', 'g')), 80), ''), 'T3 thread');
    end if;

    select * into j from public.desk_t3_jobs where t3_thread_id = v_thread and origin = 't3' for update;
    if found and j.user_id is distinct from v_uid then
      v_out := v_out || jsonb_build_object('thread_id', v_thread, 'outcome', 'owner_conflict');
      continue;
    end if;
    if not found then
      if v_hidden then
        v_out := v_out || jsonb_build_object('thread_id', v_thread, 'outcome', 'skipped');
        continue;
      end if;
      insert into public.desk_t3_jobs (user_id, title, brief, status, origin, t3_thread_id, t3_link, result_summary,
                                       t3_sync, t3_hidden, t3_active_at, report_token_hash, events, notify_ok,
                                       created_at, updated_at)
      values (v_uid, v_title, v_brief, v_status, 't3', v_thread, v_link, v_summary,
              v_sync || jsonb_build_object('rev', 1), false, v_active,
              -- a hash nobody holds: desk_t3_report can never act on this row
              encode(extensions.digest(gen_random_bytes(32), 'sha256'), 'hex'),
              jsonb_build_array(jsonb_build_object('at', now(), 'status', v_status, 'by', 't3-sync')),
              false, coalesce(v_created, now()), coalesce(v_active, now()))
      on conflict (t3_thread_id) where origin = 't3' do nothing;
      get diagnostics v_n = row_count;
      v_out := v_out || jsonb_build_object('thread_id', v_thread, 'outcome', case when v_n = 1 then 'created' else 'raced' end);
      continue;
    end if;

    if v_hidden then
      if not j.t3_hidden then
        update public.desk_t3_jobs set t3_hidden = true, updated_at = now(),
               t3_sync = coalesce(t3_sync, '{}'::jsonb) || jsonb_build_object('running', false, 'rev', coalesce((t3_sync->>'rev')::bigint, 0) + 1)
         where id = j.id;
        v_out := v_out || jsonb_build_object('thread_id', v_thread, 'outcome', 'hidden');
      else
        v_out := v_out || jsonb_build_object('thread_id', v_thread, 'outcome', 'unchanged');
      end if;
      continue;
    end if;
    if (j.title, j.brief, j.status, j.result_summary, j.t3_link, j.t3_sync - 'rev', j.t3_hidden, j.t3_active_at)
       is distinct from (v_title, v_brief, v_status, v_summary, coalesce(v_link, j.t3_link), v_sync, false, v_active) then
      update public.desk_t3_jobs set
        title = v_title, brief = v_brief, status = v_status, result_summary = v_summary,
        t3_link = coalesce(v_link, t3_link), t3_sync = v_sync || jsonb_build_object('rev', coalesce((j.t3_sync->>'rev')::bigint, 0) + 1),
        t3_hidden = false, t3_active_at = v_active,
        events = case when status is distinct from v_status
                      then (events || jsonb_build_array(jsonb_build_object('at', now(), 'status', v_status, 'by', 't3-sync')))
                      else events end,
        updated_at = greatest(coalesce(v_active, now()), updated_at)
      where id = j.id;
      v_out := v_out || jsonb_build_object('thread_id', v_thread, 'outcome', 'updated');
    else
      v_out := v_out || jsonb_build_object('thread_id', v_thread, 'outcome', 'unchanged');
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'results', v_out);
end $f$;
revoke all on function public.cloud_t3_sync(jsonb) from public, anon, authenticated;
grant execute on function public.cloud_t3_sync(jsonb) to service_role;

-- The notify sweep rings only for jobs started from the inbox (db/20261126p); a 't3' row is
-- already settled (notify_ok false) and is named out here too.
create or replace function public.cloud_job_notify_sweep() returns int
language plpgsql security definer set search_path = public, pg_temp as $f$
declare
  j record; r record; n int := 0; v_sent boolean; v_nosubs boolean;
begin
  for j in
    select id, notify_request_id, notify_attempts, notify_at from public.desk_t3_jobs
     where origin in ('inbox', 'reply') and status in ('done', 'failed') and notify_ok is null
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
end $f$;
revoke all on function public.cloud_job_notify_sweep() from public, anon, authenticated;

-- cloud_job_reply: identical to the live definition (pg_get_functiondef 2026-11-30) plus one guard, so a
-- stale phone screen cannot queue a reply into a thread archived in T3 (Sol r2 #3).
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
  -- a thread archived or deleted in T3 takes no reply from the phone (db/310, Sol r2 #3)
  if exists (select 1 from public.desk_t3_jobs h where h.id in (p.id, v_root) and h.t3_hidden) then
    return jsonb_build_object('ok', false, 'error', 'thread_archived');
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
