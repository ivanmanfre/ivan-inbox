-- 314 ivan second touch: reopen draft + second resource for Ivan's own seat (client_id IS NULL), born dead.
-- Creates ONLY new objects: 3 config rows (never updates an existing value), 3 tables, and functions named ivan_second_*.
-- It alters, replaces and triggers nothing that already exists. Safe to run twice.
-- Nothing here sends, schedules or writes a message by itself. The claim function does nothing until a switch is
-- 'held' (live ledger) or 'dry_run' (dry_run ledger). The candidates function is a pure read (STABLE).
-- Own rows (ai_model, an explicit list, never a pattern):
--   ivan_scan_reopen_followup_v1, ivan_second_resource_followup_v1, ivan_second_resource_link_v1

-- A. switches and numbers. insert ... on conflict do nothing: an existing value is never touched.
insert into public.integration_config (key, value) values
  ('ivan_scan_reopen_draft', 'off'),
  ('ivan_second_resource', 'off'),
  ('ivan_second_touch_config', '{"reopen_min_days":3,"reopen_lookback_hours":24,"reopen_quiet_days":2,"reopen_ladder_window_days":2.5,"resource_min_days":14,"resource_max_days":45,"resource_quiet_days":5,"resource_ladder_window_days":4,"daily_cap_reopen":3,"daily_cap_resource":5,"max_attempts":3,"batch_limit":5,"card_ttl_days_reopen":2,"card_ttl_days_resource":3,"link_mode":"on_yes","icp_floor":7,"discard_pause_days":3650}')
on conflict (key) do nothing;

-- B. one claim per prospect per ledger while not released
create table if not exists public.ivan_second_touch_claims (
  id uuid primary key default gen_random_uuid(),
  prospect_id uuid not null,
  ledger text not null check (ledger in ('live', 'dry_run')),
  kind text not null check (kind in ('scan_reopen', 'second_resource')),
  scan_slug text not null,
  scan_sent_at timestamptz not null,
  trigger_open_id bigint,
  trigger_at timestamptz not null,
  status text not null default 'claimed'
    check (status in ('claimed', 'asset_ready', 'held', 'no_asset', 'judge_no', 'error', 'retired')),
  status_reason text,
  message_id uuid,
  attempts int not null default 1,
  evidence jsonb not null default '{}',
  claimed_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  released_at timestamptz
);
create unique index if not exists ivan_second_touch_claims_one_live
  on public.ivan_second_touch_claims (prospect_id, ledger) where released_at is null;
alter table public.ivan_second_touch_claims enable row level security;
revoke all on public.ivan_second_touch_claims from anon, authenticated;
grant all on public.ivan_second_touch_claims to service_role;

-- C. the asset behind a second resource page
create table if not exists public.ivan_second_resources (
  slug text primary key,
  prospect_id uuid not null,
  claim_id uuid,
  asset jsonb not null,
  status text not null default 'draft' check (status in ('draft', 'published', 'retired')),
  created_at timestamptz not null default now(),
  published_at timestamptz
);
alter table public.ivan_second_resources enable row level security;
revoke all on public.ivan_second_resources from anon, authenticated;
grant all on public.ivan_second_resources to service_role;

-- Public reader: published rows only, with the prospect id and the cost removed.
create or replace function public.ivan_second_resource_public(p_slug text)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select (r.asset #- '{prospect,prospect_id}' #- '{read,cost_usd}')
    from public.ivan_second_resources r
   where r.slug = lower(p_slug) and r.status = 'published'
$$;
revoke all on function public.ivan_second_resource_public(text) from public;
grant execute on function public.ivan_second_resource_public(text) to anon, authenticated, service_role;

-- Config with defaults. A missing key, a wrong type or broken JSON never raises: the default is used.
create or replace function public.ivan_second_touch_cfg()
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  d constant jsonb := '{"reopen_min_days":3,"reopen_lookback_hours":24,"reopen_quiet_days":2,"reopen_ladder_window_days":2.5,"resource_min_days":14,"resource_max_days":45,"resource_quiet_days":5,"resource_ladder_window_days":4,"daily_cap_reopen":3,"daily_cap_resource":5,"max_attempts":3,"batch_limit":5,"card_ttl_days_reopen":2,"card_ttl_days_resource":3,"link_mode":"on_yes","icp_floor":7,"discard_pause_days":3650}';
  v jsonb; k text; out jsonb := d;
begin
  begin
    select value::jsonb into v from public.integration_config where key = 'ivan_second_touch_config';
  exception when others then v := null;
  end;
  if v is null or jsonb_typeof(v) <> 'object' then return d; end if;
  for k in select jsonb_object_keys(d) loop
    if jsonb_typeof(v -> k) = jsonb_typeof(d -> k) and (jsonb_typeof(d -> k) <> 'number' or (v ->> k)::numeric >= 0) then
      out := jsonb_set(out, array[k], v -> k);
    end if;
  end loop;
  return out;
end $$;
revoke all on function public.ivan_second_touch_cfg() from public, anon, authenticated;
grant execute on function public.ivan_second_touch_cfg() to service_role;

-- D. candidates. READ ONLY, correct "as of" p_as_of.
-- As-of rule: every message-based predicate uses only rows and timestamps that existed at p_as_of.
-- NO HISTORY (current values are used, so a replay of a past time is approximate on these):
--   outreach_prospects.blacklisted, skip_state, skip_reason, needs_manual_reply, stage, icp_score, reply_count,
--   next_touch_after, and scan_opens.open_class / eligible / near_send (a later relabel is visible).
-- Argument order matches the worker: (p_as_of, p_kind, p_exclude, p_ledger).
create or replace function public.ivan_second_touch_candidates(
  p_as_of timestamptz default now(), p_kind text default null, p_exclude uuid[] default '{}', p_ledger text default 'live')
returns table(kind text, prospect_id uuid, scan_slug text, scan_sent_at timestamptz, trigger_open_id bigint,
              trigger_at timestamptz, days_since_scan numeric, eligible boolean, blocked_by text, detail jsonb)
language plpgsql stable security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  c jsonb := public.ivan_second_touch_cfg();
  v_cb_ids uuid[] := '{}'; v_cb_fail boolean := false;
begin
  if p_kind is not null and p_kind not in ('scan_reopen', 'second_resource') then return; end if;
  if p_as_of > now() - interval '5 minutes' then
    begin
      select coalesce(array_agg(b.prospect_id), '{}') into v_cb_ids from public.came_back_cards() b where b.tenant = 'ivan';
    exception when others then v_cb_fail := true;
    end;
  end if;

  return query
  with link_all as (  -- every sent outbound scan link, any campaign (slug ambiguity needs them all)
    select m.prospect_id as pid, m.id as mid, m.sent_at as sent,
           lower((regexp_match(m.message_text, 'inboundonsteroids\.com/scan/([A-Za-z0-9_-]+)', 'i'))[1]) as slug
      from public.outreach_messages m
     where m.direction = 'outbound' and m.sent_at is not null and m.sent_at <= p_as_of
       and m.message_text ilike '%inboundonsteroids.com/scan/%'),
  slug_n as (select la.slug, count(distinct la.pid) as n from link_all la where la.slug is not null group by la.slug),
  first_link as (
    select distinct on (la.pid) la.pid, la.slug, la.sent
      from link_all la where la.slug is not null order by la.pid, la.sent, la.mid),
  pop as (
    select fl.pid, fl.slug, fl.sent, p.call_booked_at, p.blacklisted, p.skip_state, p.skip_reason, p.needs_manual_reply,
           p.next_touch_after, p.stage, p.icp_score, p.reply_count, p.enrichment_data -> 'followup_review' as fr
      from first_link fl
      join public.outreach_prospects p on p.id = fl.pid
      join public.outreach_campaigns ca on ca.id = p.campaign_id and ca.client_id is null),
  li as (
    select pop.pid,
      max(m.created_at) filter (where m.direction = 'inbound') as last_in,
      max(m.sent_at) filter (where m.direction = 'outbound' and coalesce(m.message_type, '') <> 'connection_note'
                               and not coalesce(m.is_reaction, false)) as last_out
      from pop join public.outreach_messages m on m.prospect_id = pop.pid
     where m.created_at <= p_as_of and (m.sent_at is null or m.sent_at <= p_as_of or m.direction = 'inbound')
     group by pop.pid),
  bursts as (
    select x.pid, count(*) filter (where x.new_burst) as n from (
      select m.prospect_id as pid,
             (lag(m.sent_at) over (partition by m.prospect_id order by m.sent_at) is null
              or m.sent_at - lag(m.sent_at) over (partition by m.prospect_id order by m.sent_at) > interval '30 minutes') as new_burst
        from public.outreach_messages m join li on li.pid = m.prospect_id
       where m.direction = 'outbound' and m.sent_at is not null and m.sent_at <= p_as_of
         and coalesce(m.message_type, '') <> 'connection_note' and not coalesce(m.is_reaction, false)
         and m.sent_at > coalesce(li.last_in, '-infinity')) x group by x.pid),
  kinds as (
    select k.kind,
      case k.kind when 'scan_reopen' then (c ->> 'reopen_quiet_days')::numeric else (c ->> 'resource_quiet_days')::numeric end as quiet,
      case k.kind when 'scan_reopen' then (c ->> 'reopen_ladder_window_days')::numeric else (c ->> 'resource_ladder_window_days')::numeric end as win
      from (values ('scan_reopen'), ('second_resource')) k(kind)),
  opens as (  -- latest qualifying open per prospect
    select distinct on (pop.pid) pop.pid, o.id as oid, o.opened_at
      from pop join public.scan_opens o on lower(o.company_slug) = pop.slug
     where o.open_class = 'human' and o.eligible and not o.is_owner and coalesce(o.near_send, false) = false
       and (o.net_asn is not null or nullif(o.net_org, '') is not null)
       and o.opened_at <= p_as_of
       and o.opened_at > p_as_of - make_interval(hours => (c ->> 'reopen_lookback_hours')::int)
       and o.opened_at >= pop.sent + make_interval(secs => (c ->> 'reopen_min_days')::numeric * 86400)
       and o.opened_at >= public.open_class_cutover()
     order by pop.pid, o.opened_at desc, o.id desc),
  rows as (
    select k.kind, pop.pid, pop.slug, pop.sent, op.oid,
           case k.kind when 'scan_reopen' then op.opened_at
                else pop.sent + make_interval(secs => (c ->> 'resource_min_days')::numeric * 86400) end as trig,
           extract(epoch from p_as_of - pop.sent) / 86400 as days,
           k.quiet, k.win, pop.call_booked_at, pop.blacklisted, pop.skip_state, pop.skip_reason, pop.needs_manual_reply,
           pop.next_touch_after, pop.stage, pop.icp_score, pop.reply_count, pop.fr, li.last_in, li.last_out, b.n as nb
      from pop cross join kinds k
      join li on li.pid = pop.pid
      left join bursts b on b.pid = pop.pid
      left join opens op on op.pid = pop.pid and k.kind = 'scan_reopen'
     where ((k.kind = 'scan_reopen' and op.oid is not null)
         or (k.kind = 'second_resource'
             and extract(epoch from p_as_of - pop.sent) / 86400 between (c ->> 'resource_min_days')::numeric and (c ->> 'resource_max_days')::numeric))),
  fl as (
    select r.*,
      (select s.n from slug_n s where s.slug = r.slug) > 1 as f_amb,
      (r.pid = any(coalesce(p_exclude, '{}'))
       or exists (select 1 from public.ivan_second_touch_claims cl where cl.prospect_id = r.pid and cl.ledger = p_ledger
                   and (cl.released_at is null or cl.attempts >= (c ->> 'max_attempts')::int))) as f_claimed,
      exists (select 1 from public.outreach_messages m where m.prospect_id = r.pid and m.direction = 'inbound'
                 and m.created_at > r.sent and m.created_at <= p_as_of) as f_replied,
      (r.call_booked_at is not null and r.call_booked_at <= p_as_of
       or exists (select 1 from public.booking_attributions ba where ba.prospect_id = r.pid
                    and ba.booked_at > r.sent and ba.booked_at <= p_as_of)) as f_booked,
      (coalesce(r.blacklisted, false) or r.skip_state is not null or r.skip_reason is not null
       or coalesce(r.needs_manual_reply, false) or coalesce(r.next_touch_after > p_as_of, false)
       or coalesce(r.stage, '') not in ('replied', 'connected', 'dm_sent', 'positive_reply')) as f_held,
      -- the live DM Sequence selects on reply_count = 0, so a stale zero counts as scripted even with an inbound row
      (coalesce(r.reply_count, 0) = 0
       or not exists (select 1 from public.outreach_messages m where m.prospect_id = r.pid and m.direction = 'inbound'
                        and not coalesce(m.is_reaction, false) and m.created_at < r.sent)) as f_scripted,
      exists (select 1 from public.outreach_messages m where m.prospect_id = r.pid and m.direction = 'outbound'
                and coalesce(m.message_type, '') <> 'connection_note' and m.created_at <= p_as_of
                and (m.sent_at is null or m.sent_at > p_as_of)
                and (m.send_blocked_at is null or m.send_blocked_at > p_as_of)) as f_pending,
      exists (select 1 from public.outreach_messages m where m.prospect_id = r.pid and m.direction = 'outbound'
                and (m.sent_at is null or m.sent_at > p_as_of)
                and m.send_blocked_reason in ('scheduled_in_inbox', 'redraft_requested')
                and (m.send_blocked_at is null or m.send_blocked_at <= p_as_of)
                and m.created_at <= p_as_of and m.created_at > p_as_of - interval '3 days') as f_sched,
      exists (select 1 from public.outreach_messages m where m.prospect_id = r.pid and m.direction = 'outbound'
                and coalesce(m.message_type, '') <> 'connection_note' and not coalesce(m.is_reaction, false)
                and m.sent_at <= p_as_of and m.sent_at > p_as_of - make_interval(secs => r.quiet * 86400)) as f_recent,
      (r.pid = any(v_cb_ids)) as f_cb,
      -- the live follow-up lane only works people at or above its ICP floor; this lane does not go below it
      (coalesce(r.icp_score, 0) < (c ->> 'icp_floor')::numeric) as f_icp,
      -- Ivan threw away a follow-up on this thread and nothing has moved since. Every live lane stands down on that
      -- until the thread moves, and so does this one: discard_pause_days defaults to 3650, which means "as long as the
      -- discard is open". A smaller number (7 is what the live lane uses for a discarded reply) reopens such threads
      -- to this lane after that many days.
      exists (select 1 from public.outreach_messages d where d.prospect_id = r.pid and d.direction = 'outbound'
                and d.sent_at is null and d.send_blocked_reason = 'discarded_in_inbox'
                and coalesce(d.discard_mode, '') not in ('answered_by_send', 'reply_myself')
                and coalesce(d.message_type, '') <> 'connection_note'
                and d.created_at <= p_as_of and coalesce(d.send_blocked_at, d.created_at) <= p_as_of
                and coalesce(d.send_blocked_at, d.created_at) > p_as_of - make_interval(secs => (c ->> 'discard_pause_days')::numeric * 86400)
                and d.created_at > coalesce(r.last_in, '-infinity')
                and d.created_at > coalesce(r.last_out, '-infinity')) as f_disc,
      -- the same discard at any age: the live lanes hold their ladder on it until the thread moves, so no rung is coming
      exists (select 1 from public.outreach_messages d where d.prospect_id = r.pid and d.direction = 'outbound'
                and d.sent_at is null and d.send_blocked_reason = 'discarded_in_inbox'
                and coalesce(d.discard_mode, '') not in ('answered_by_send', 'reply_myself')
                and coalesce(d.message_type, '') <> 'connection_note'
                and d.created_at <= p_as_of and coalesce(d.send_blocked_at, d.created_at) <= p_as_of
                and d.created_at > coalesce(r.last_in, '-infinity')
                and d.created_at > coalesce(r.last_out, '-infinity')) as f_disc_open,
      -- the big-ticket lane sends its own piece and its own follow-up
      exists (select 1 from public.outreach_messages b where b.prospect_id = r.pid and b.direction = 'outbound'
                and b.ai_model like 'big\_ticket%' and b.created_at <= p_as_of) as f_lane,
      (coalesce(r.reply_count, 0) >= 1
        and r.last_out is not null and r.last_out > coalesce(r.last_in, '-infinity')) as lad_app,
      -- the live lane's own reasoned judge closed this thread after our last message: no rung is coming.
      -- The verdict keeps no history, so a replay of a time before the verdict date does not see it and holds.
      (coalesce(r.fr -> 'verdict' ->> 'follow_up', '') = 'false'
        and case when (r.fr ->> 'at') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}[T ][0-9]{2}:[0-9]{2}'
                 then (r.fr ->> 'at')::timestamptz <= p_as_of and (r.fr ->> 'at')::timestamptz > r.last_out
                 else false end) as f_closed,
      case coalesce(r.nb, 1) - 1 when 0 then 2 when 1 then 5 when 2 then 7 when 3 then 14 when 4 then 21 when 5 then 30 else 90 end as gap,
      not exists (select 1 from public.scans s where lower(s.company_slug) = r.slug and s.status = 'complete'
                    and nullif(s.report_json -> 'content_system' -> 'audience' ->> 'buyer_definition', '') is not null) as f_nobuyer
      from rows r),
  fl2 as (
    select f.*, f.last_out + f.gap * interval '1 day' as due_at from fl f),
  blk as (
    select f.*,
      case
        when f.f_amb then 'ambiguous_slug'
        when f.f_claimed then 'already_claimed'
        when f.f_replied then 'replied_after_scan'
        when f.f_booked then 'booked'
        when f.f_held then 'prospect_held'
        when f.f_icp then 'below_icp_floor'
        when f.f_scripted then 'scripted_ladder_owner'
        when f.f_pending then 'pending_draft'
        when f.f_sched then 'scheduled_or_redraft'
        when f.f_disc then 'discard_pause'
        when f.f_lane then 'other_lane_owner'
        when f.f_recent then 'recent_touch'
        when p_as_of > now() - interval '5 minutes' and v_cb_fail then 'cameback_owner_unknown'
        when f.f_cb then 'cameback_owner'
        when f.lad_app and not f.f_closed and not f.f_disc_open and f.due_at <= p_as_of + f.win * interval '1 day' then 'ladder_due'  -- an overdue rung holds too: the lane fires at its next run
        when f.kind = 'second_resource' and f.f_nobuyer then 'no_buyer_definition'
      end as why
      from fl2 f)
  select b.kind, b.pid, b.slug, b.sent, b.oid, b.trig, round(b.days, 3),
         (case when b.kind = 'second_resource' and b.why is null
                    and exists (select 1 from blk b2 where b2.kind = 'scan_reopen' and b2.pid = b.pid and b2.why is null)
               then 'reopen_first' else b.why end) is null,
         case when b.kind = 'second_resource' and b.why is null
                   and exists (select 1 from blk b2 where b2.kind = 'scan_reopen' and b2.pid = b.pid and b2.why is null)
              then 'reopen_first' else b.why end,
         jsonb_build_object('ladder_applicable', b.lad_app, 'ladder_due_at', case when b.lad_app then b.due_at end,
                            'ladder_bursts', coalesce(b.nb, 1), 'ladder_gap_days', case when b.lad_app then b.gap end,
                            'ladder_closed_by_live_judge', b.f_closed, 'ladder_frozen_by_discard', b.f_disc_open,
                            'quiet_days', b.quiet, 'ladder_window_days', b.win)
    from blk b
   where p_kind is null or p_kind = b.kind  -- both kinds are always computed: reopen_first needs the reopen row
   order by b.trig, b.pid, b.kind;
end $$;
revoke all on function public.ivan_second_touch_candidates(timestamptz, text, uuid[], text) from public, anon, authenticated;
grant execute on function public.ivan_second_touch_candidates(timestamptz, text, uuid[], text) to service_role;

-- E. claim. Fails closed. Returns only rows it inserted.
create or replace function public.ivan_second_touch_claim(
  p_kind text, p_limit int default 5, p_ledger text default 'live', p_as_of timestamptz default now())
returns table(id uuid, prospect_id uuid, kind text, ledger text, scan_slug text, scan_sent_at timestamptz,
              trigger_open_id bigint, open_id bigint, trigger_at timestamptz, days_since_scan numeric,
              attempts int, status text, claimed_at timestamptz)
language plpgsql security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  c jsonb; v_sw text; v_need text; v_cap int; v_used int; v_n int; v_as_of timestamptz;
begin
  if p_kind is null or p_ledger is null
     or p_kind not in ('scan_reopen', 'second_resource') or p_ledger not in ('live', 'dry_run') then return; end if;
  -- a live claim always judges the thread as it is now; a stale caller clock must not hide a new draft or reply
  v_as_of := case when p_ledger = 'live' then now() else coalesce(p_as_of, now()) end;
  v_need := case p_ledger when 'live' then 'held' else 'dry_run' end;
  select ic.value into v_sw from public.integration_config ic
   where ic.key = case p_kind when 'scan_reopen' then 'ivan_scan_reopen_draft' else 'ivan_second_resource' end;
  if v_sw is distinct from v_need then return; end if;
  perform pg_advisory_xact_lock(hashtextextended('ivan_second_touch', 0));
  c := public.ivan_second_touch_cfg();
  v_cap := (c ->> case p_kind when 'scan_reopen' then 'daily_cap_reopen' else 'daily_cap_resource' end)::int;
  select count(*) into v_used from public.ivan_second_touch_claims cl
   where cl.ledger = p_ledger and cl.kind = p_kind
     and (cl.claimed_at at time zone 'UTC')::date = (now() at time zone 'UTC')::date;
  v_n := least(coalesce(p_limit, 0), (c ->> 'batch_limit')::int, v_cap - v_used);
  if v_n <= 0 then return; end if;
  return query
  with pick as (
    select cd.* from public.ivan_second_touch_candidates(v_as_of, p_kind, '{}', p_ledger) cd
     where cd.eligible order by cd.trigger_at, cd.prospect_id limit v_n),
  ins as (
    insert into public.ivan_second_touch_claims as t
      (prospect_id, ledger, kind, scan_slug, scan_sent_at, trigger_open_id, trigger_at, attempts, evidence)
    select pk.prospect_id, p_ledger, pk.kind, pk.scan_slug, pk.scan_sent_at, pk.trigger_open_id, pk.trigger_at,
           coalesce((select max(o.attempts) from public.ivan_second_touch_claims o
                      where o.prospect_id = pk.prospect_id and o.ledger = p_ledger), 0) + 1,
           jsonb_build_object('days_since_scan', pk.days_since_scan, 'detail', pk.detail, 'as_of', v_as_of)
      from pick pk
    on conflict (prospect_id, ledger) where released_at is null do nothing
    returning t.*)
  select i.id, i.prospect_id, i.kind, i.ledger, i.scan_slug, i.scan_sent_at, i.trigger_open_id, i.trigger_open_id,
         i.trigger_at, (i.evidence ->> 'days_since_scan')::numeric, i.attempts, i.status, i.claimed_at
    from ins i;
end $$;
revoke all on function public.ivan_second_touch_claim(text, int, text, timestamptz) from public, anon, authenticated;
grant execute on function public.ivan_second_touch_claim(text, int, text, timestamptz) to service_role;

-- F. mark. Argument order matches the worker: (claim, status, reason, evidence, message_id).
create or replace function public.ivan_second_touch_mark(
  p_claim_id uuid, p_status text, p_reason text default null, p_evidence jsonb default null, p_message_id uuid default null)
returns public.ivan_second_touch_claims
language plpgsql security definer set search_path = public, pg_temp as $$
declare r public.ivan_second_touch_claims;
begin
  update public.ivan_second_touch_claims cl
     set status = p_status, status_reason = p_reason,
         message_id = coalesce(p_message_id, cl.message_id),
         evidence = cl.evidence || coalesce(p_evidence, '{}'::jsonb),
         updated_at = now(),
         released_at = case when p_status in ('no_asset', 'error') then now() else cl.released_at end
   where cl.id = p_claim_id returning cl.* into r;
  if not found then raise exception 'ivan_second_touch_mark: claim % not found', p_claim_id; end if;
  return r;
end $$;
revoke all on function public.ivan_second_touch_mark(uuid, text, text, jsonb, uuid) from public, anon, authenticated;
grant execute on function public.ivan_second_touch_mark(uuid, text, text, jsonb, uuid) to service_role;

-- G. retire stale. Touches ONLY unsent, unapproved rows whose ai_model is one of our three names.
create or replace function public.ivan_second_touch_retire_stale(p_as_of timestamptz default now())
returns table(message_id uuid, action text)
language plpgsql security definer set search_path = public, pg_temp as $$
#variable_conflict use_column
declare
  r record; v_cid uuid; c jsonb := public.ivan_second_touch_cfg();
  own constant text[] := array['ivan_scan_reopen_followup_v1', 'ivan_second_resource_followup_v1', 'ivan_second_resource_link_v1'];
begin
  if coalesce((select value from public.integration_config where key = 'ivan_scan_reopen_draft'), 'off') = 'off'
     and coalesce((select value from public.integration_config where key = 'ivan_second_resource'), 'off') = 'off' then
    return;
  end if;

  -- (1) thread moved under an unblocked card
  for r in
    select m.id as mid, m.ai_model as model, m.created_at as made, m.prospect_id as pid, m.draft_evidence as ev,
      case
        when exists (select 1 from public.outreach_messages i where i.prospect_id = m.prospect_id and i.direction = 'inbound'
                       and i.created_at > m.created_at and i.created_at <= p_as_of)
          or exists (select 1 from public.outreach_prospects p where p.id = m.prospect_id and p.call_booked_at is not null)
          then 'superseded_by_newer_inbound:second_touch'
        when exists (select 1 from public.outreach_messages o where o.prospect_id = m.prospect_id and o.direction = 'outbound'
                       and o.id <> m.id and coalesce(o.ai_model, '') is distinct from coalesce(m.ai_model, '') and coalesce(o.ai_model, '') <> all (own)
                       and (o.created_at > m.created_at or o.sent_at > m.created_at) and o.created_at <= p_as_of)
          then 'superseded_by_live_followup:second_touch'
        when m.ai_model = 'ivan_scan_reopen_followup_v1'
             and (m.draft_evidence -> 'second_touch' ->> 'open_id') ~ '^[0-9]+$'
             and not exists (select 1 from public.scan_opens so
                              where so.id = (m.draft_evidence -> 'second_touch' ->> 'open_id')::bigint
                                and so.open_class = 'human' and so.eligible)
          then 'superseded_by_reclassified_open:second_touch'
        -- a card must never sit long enough to hold the live ladder back (it stands down while any unsent draft exists)
        when m.created_at < p_as_of - make_interval(secs => (case when m.ai_model = 'ivan_scan_reopen_followup_v1'
                                                                  then (c ->> 'card_ttl_days_reopen')::numeric
                                                                  else (c ->> 'card_ttl_days_resource')::numeric end) * 86400)
          then 'stale_draft_expired:second_touch'
      end as why
      from public.outreach_messages m
     where m.ai_model = any (own) and m.direction = 'outbound' and m.sent_at is null and m.approved_at is null
       and m.send_blocked_at is null and m.send_blocked_reason is null
  loop
    continue when r.why is null;
    update public.outreach_messages u set send_blocked_reason = r.why, send_blocked_at = now()
     where u.id = r.mid and u.ai_model = any (own) and u.sent_at is null and u.approved_at is null
       and u.send_blocked_at is null and u.send_blocked_reason is null;
    if found then
      v_cid := case when (r.ev -> 'second_touch' ->> 'claim_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    then (r.ev -> 'second_touch' ->> 'claim_id')::uuid end;
      if v_cid is not null then
        update public.ivan_second_touch_claims cl set status = 'retired', status_reason = r.why, updated_at = now()
         where cl.id = v_cid;
        -- the page goes with its offer card; a page whose link reply is waiting or sent stays
        if r.model = 'ivan_second_resource_followup_v1' then
          update public.ivan_second_resources sr set status = 'retired' where sr.claim_id = v_cid and sr.status = 'published';
        end if;
      end if;
      message_id := r.mid;
      action := case r.why when 'superseded_by_newer_inbound:second_touch' then 'retired_newer_inbound'
                           when 'superseded_by_live_followup:second_touch' then 'retired_live_followup'
                           when 'stale_draft_expired:second_touch' then 'retired_expired'
                           else 'retired_trigger_reclassified' end;
      return next;
    end if;
  end loop;

  -- (2) a plain inbox discard of our card must not freeze the live ladder; a discard with a mode is left alone
  for r in
    select m.id as mid, m.ai_model as model, m.draft_evidence as ev from public.outreach_messages m
     where m.ai_model = any (own) and m.sent_at is null and m.approved_at is null
       and m.send_blocked_reason = 'discarded_in_inbox' and m.discard_mode is null
  loop
    update public.outreach_messages u set send_blocked_reason = 'superseded_by_decline:second_touch'
     where u.id = r.mid and u.ai_model = any (own) and u.sent_at is null and u.approved_at is null
       and u.send_blocked_reason = 'discarded_in_inbox' and u.discard_mode is null;
    if found then
      if r.model = 'ivan_second_resource_followup_v1'
         and (r.ev -> 'second_touch' ->> 'claim_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
        update public.ivan_second_resources sr set status = 'retired'
         where sr.claim_id = (r.ev -> 'second_touch' ->> 'claim_id')::uuid and sr.status = 'published';
      end if;
      message_id := r.mid; action := 'declined'; return next;
    end if;
  end loop;
end $$;
revoke all on function public.ivan_second_touch_retire_stale(timestamptz) from public, anon, authenticated;
grant execute on function public.ivan_second_touch_retire_stale(timestamptz) to service_role;

-- H. recheck. Called by the worker right before it inserts a card: writing a draft takes minutes and the thread can move.
-- Returns null when nothing moved since the claim, else the reason. Reads only. Any error in the caller means no insert.
create or replace function public.ivan_second_touch_recheck(p_claim_id uuid)
returns text language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  cl public.ivan_second_touch_claims; p public.outreach_prospects; v_sw text;
  own constant text[] := array['ivan_scan_reopen_followup_v1', 'ivan_second_resource_followup_v1', 'ivan_second_resource_link_v1'];
begin
  select * into cl from public.ivan_second_touch_claims where id = p_claim_id;
  if not found then return 'claim_missing'; end if;
  if cl.released_at is not null or cl.status not in ('claimed', 'asset_ready') then return 'claim_not_open'; end if;
  select ic.value into v_sw from public.integration_config ic
   where ic.key = case cl.kind when 'scan_reopen' then 'ivan_scan_reopen_draft' else 'ivan_second_resource' end;
  if v_sw is distinct from (case cl.ledger when 'live' then 'held' else 'dry_run' end) then return 'switch_off'; end if;
  select * into p from public.outreach_prospects where id = cl.prospect_id;
  if not found then return 'prospect_missing'; end if;
  if coalesce(p.blacklisted, false) or p.skip_state is not null or p.skip_reason is not null
     or coalesce(p.needs_manual_reply, false) or p.call_booked_at is not null
     or coalesce(p.next_touch_after > now(), false) then return 'prospect_held'; end if;
  if exists (select 1 from public.outreach_messages m where m.prospect_id = cl.prospect_id and m.direction = 'inbound'
               and m.created_at > cl.scan_sent_at) then return 'replied_after_scan'; end if;
  if exists (select 1 from public.outreach_messages m where m.prospect_id = cl.prospect_id and m.direction = 'outbound'
               and coalesce(m.ai_model, '') <> all (own) and coalesce(m.message_type, '') <> 'connection_note'
               and (m.created_at > cl.claimed_at or m.sent_at > cl.claimed_at
                    or (m.sent_at is null and m.send_blocked_at is null))) then return 'other_lane_wrote'; end if;
  begin
    if exists (select 1 from public.came_back_cards() b where b.tenant = 'ivan' and b.prospect_id = cl.prospect_id) then
      return 'cameback_owner';
    end if;
  exception when others then return 'cameback_owner_unknown';
  end;
  return null;
end $$;
revoke all on function public.ivan_second_touch_recheck(uuid) from public, anon, authenticated;
grant execute on function public.ivan_second_touch_recheck(uuid) to service_role;
