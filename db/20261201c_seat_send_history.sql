-- 2026-12-01 c · Per-seat send history for a client with several LinkedIn seats (SwishDM: Jonathan + Zeke).
-- Lets Jonathan's and Zeke's Lanes pages show their own Send log, Channels and History again.
--
-- The seat of a send is the PROSPECT's stamp, outreach_prospects.sender_account_id (the canonical owner the senders
-- use and the immutability trigger guards; outreach_messages copies it at insert). NULL = the client's default seat
-- (Jonathan). Nothing here reads or returns an account id to the app.
--
-- 1. sender_seat(inbox_messages_v): a PostgREST computed field. The app filters the views it already reads:
--      Jonathan: client_id=eq.swishdm & sender_seat=is.null      Zeke: sender_seat=eq.swishdm_zeke
--    A stamp no registry seat matches returns 'unregistered' (never null, so it is never counted as Jonathan's).
--    inbox_messages_v itself is NOT changed.
-- 2. operator_seat_send_rollups(p_seat_key): the same rows as inbox_sends_v, inbox_sends_daily_v and
--    inbox_day_ledger_v (same SQL), for one seat of a split client. Its cap rows come from that seat's own
--    linkedin_daily_actions counter (registry counter_seat).
-- Readers (who-reads 2026-12-01): none; new names, read only by the seat-groups web branch.

create or replace function public.sender_seat(r public.inbox_messages_v)
returns text
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
  select case
    -- IS NOT TRUE: a NULL role or uid (no claims) is never authorized.
    when (auth.role() = 'service_role' or exists (select 1 from public.outreach_agent_accounts a where a.client_id = 'ivan' and auth.uid() = any(a.operator_ids))) is not true
      then 'unauthorized'
    when p.sender_account_id is null then null::text
    else coalesce((
      select s.seat_key from public.outreach_seat_registry s
      join public.integration_config c on c.key = s.account_key
      where s.active and not s.is_default_seat and s.client_id = r.client_id
        and nullif(btrim(btrim(c.value), '"'), '') = p.sender_account_id
      limit 1), 'unregistered')
  end
  from public.outreach_prospects p where p.id = r.prospect_id
$function$;

revoke all on function public.sender_seat(public.inbox_messages_v) from public, anon;
grant execute on function public.sender_seat(public.inbox_messages_v) to authenticated, service_role;

create or replace function public.operator_seat_send_rollups(p_seat_key text)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_client text; v_default boolean; v_acct text; v_counter text; v_split boolean;
begin
  perform public.anna_assert_operator();
  select r.client_id, r.is_default_seat, nullif(btrim(btrim(coalesce(c.value, '')), '"'), ''), r.counter_seat
    into v_client, v_default, v_acct, v_counter
  from public.outreach_seat_registry r
  left join public.integration_config c on c.key = r.account_key
  where r.active and r.seat_key = p_seat_key;
  if v_client is null then raise exception 'unknown seat %', p_seat_key using errcode = '22023'; end if;
  select count(*) > 1 into v_split from public.outreach_seat_registry where active and client_id = v_client;
  -- Only a split client needs this read, and a non-default seat needs its account to be told apart.
  if not v_split then raise exception 'seat % is its client''s only seat: read the client views', p_seat_key using errcode = '22023'; end if;
  if not v_default and v_acct is null then raise exception 'seat % has no account configured', p_seat_key using errcode = '22023'; end if;

  return (
    with scoped as (
      select m.*, coalesce(c.client_id, 'ivan') as cid, p.connected_at
      from public.outreach_messages m
      join public.outreach_prospects p on p.id = m.prospect_id
      left join public.outreach_campaigns c on c.id = p.campaign_id
      where coalesce(c.client_id, 'ivan') = v_client
        and m.direction = 'outbound'
        and (case when v_default then p.sender_account_id is null else p.sender_account_id = v_acct end)
    ),
    -- inbox_sends_v
    s_dedup as (
      select distinct on (m.prospect_id, m.message_text, m.sent_at) m.cid as client_id, m.message_type,
        coalesce(m.channel, 'linkedin') as channel, m.sent_at, m.send_blocked_at, m.send_blocked_reason
      from scoped m
      where m.message_type = any (array['connection_note', 'dm', 'inmail', 'email'])
        and (m.cid <> 'ivan' or m.sent_at >= '2026-07-11 00:00:00+00' or m.send_blocked_at >= '2026-07-11 00:00:00+00')
      order by m.prospect_id, m.message_text, m.sent_at, m.id
    ),
    sends as (
      select client_id, message_type, channel,
        count(*) filter (where sent_at is not null) as sent_total,
        count(*) filter (where sent_at >= now() - interval '24 hours') as sent_24h,
        count(*) filter (where sent_at >= now() - interval '7 days') as sent_7d,
        count(*) filter (where sent_at >= now() - interval '30 days') as sent_30d,
        count(*) filter (where send_blocked_at is not null and send_blocked_reason <> 'discarded_in_inbox' and not public.is_unreachable_recipient_reason(send_blocked_reason)) as blocked,
        max(sent_at) as last_sent
      from s_dedup group by client_id, message_type, channel
    ),
    -- inbox_sends_daily_v
    d_dedup as (
      select distinct on (m.prospect_id, m.message_text, m.sent_at) m.cid as client_id, m.message_type, m.sent_at
      from scoped m
      where m.sent_at >= now() - interval '90 days'
        and m.message_type = any (array['connection_note', 'dm', 'inmail', 'email'])
        and (m.cid <> 'ivan' or m.sent_at >= '2026-07-11 00:00:00+00')
      order by m.prospect_id, m.message_text, m.sent_at, m.id
    ),
    daily as (
      select client_id, message_type, to_char(date_trunc('day', sent_at at time zone 'UTC'), 'YYYY-MM-DD') as day, count(*) as sent
      from d_dedup group by 1, 2, 3
    ),
    -- inbox_day_ledger_v
    l_sends as (
      select distinct on (m.prospect_id, m.message_text, m.sent_at) m.cid as client_id, m.message_type, m.sent_at, m.connected_at
      from scoped m
      where m.sent_at >= (current_date - 13)::timestamptz
        and m.message_type = any (array['connection_note', 'dm', 'inmail'])
      order by m.prospect_id, m.message_text, m.sent_at, m.id
    ),
    agg as (
      select client_id, (sent_at at time zone 'UTC')::date as day,
        count(*) filter (where message_type = 'connection_note') as invites,
        count(*) filter (where message_type = 'connection_note' and connected_at is not null and connected_at >= sent_at) as accepted,
        count(*) filter (where message_type = 'dm') as dms,
        count(*) filter (where message_type = 'inmail') as inmails
      from l_sends group by 1, 2
    ),
    cap as (
      select v_client as client_id, date as day, count as cap_used, daily_limit as cap_limit
      from public.linkedin_daily_actions
      where action_type = 'connection_request' and date >= current_date - 13 and seat = v_counter
    ),
    ledger as (
      select coalesce(a.client_id, cap.client_id) as client_id, to_char(coalesce(a.day, cap.day)::timestamptz, 'YYYY-MM-DD') as day,
        coalesce(a.invites, 0) as invites, coalesce(a.accepted, 0) as accepted, coalesce(a.dms, 0) as dms, coalesce(a.inmails, 0) as inmails,
        cap.cap_used, cap.cap_limit
      from agg a full join cap on cap.client_id = a.client_id and cap.day = a.day
    )
    select jsonb_build_object('seat_key', p_seat_key, 'client_id', v_client,
      'sends', coalesce((select jsonb_agg(to_jsonb(x)) from sends x), '[]'::jsonb),
      'daily', coalesce((select jsonb_agg(to_jsonb(x)) from daily x), '[]'::jsonb),
      'ledger', coalesce((select jsonb_agg(to_jsonb(x) order by x.day) from ledger x), '[]'::jsonb))
  );
end $function$;

revoke all on function public.operator_seat_send_rollups(text) from public, anon;
grant execute on function public.operator_seat_send_rollups(text) to authenticated, service_role;
