-- 2026-12-07 (d): the menu and the phone Lanes card show who we invite and whether a change moved acceptance.
-- Posters: invites sent 1 hour to 4 days ago that carry a finished post check (enrichment_data.post_activity, ref 'invite',
-- no err), and how many of them posted on LinkedIn in the 30 days before the invite (own_posts_30d >= 1). A failed check
-- (err) is unknown and left out of both numbers. Anna/Leah invites come from anna_invites/leah_invites; the stamp is on
-- the prospect row.
-- Change: integration_config 'menu_accept_change_at' = {"<seat>": "<ISO time>"} marks when a seat's sending changed
-- (ARCH ranks posters first from 2026-12-07 16:05Z). Since = 72h accepts on invites sent after that time that are at
-- least 72h old (same matured measure as the 7-day column, no 10-day limit). Before = the same on the 30 days of invites
-- before the change. All null when the seat has no change time.
-- Every earlier column keeps its meaning. New output columns, so DROP + CREATE; the app ignores extra columns. Read-only.
-- Rollback = DROP FUNCTION, re-apply db/20261207b_menu_accept_recent.sql; delete integration_config key menu_accept_change_at.
begin;
insert into public.integration_config (key, value, updated_at, is_secret)
values ('menu_accept_change_at', '{"arch":"2026-12-07T16:05:00Z"}', now(), false)
on conflict (key) do nothing;
drop function public.operator_menu_seat_activity();
CREATE FUNCTION public.operator_menu_seat_activity()
 RETURNS TABLE(seat_key text, first_dms integer, follow_ups integer, inmail integer, accepted integer, invited integer, as_of timestamp with time zone, recent_accepted integer, recent_invited integer, usual_accepted integer, usual_invited integer, poster_checked integer, poster_yes integer, change_at timestamp with time zone, since_accepted integer, since_invited integer, before_accepted integer, before_invited integer)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
declare
  midnight timestamptz := (now() at time zone 'Europe/Warsaw')::date::timestamp at time zone 'Europe/Warsaw';
  changes jsonb;
  earliest timestamptz;
begin
  perform public.anna_assert_operator();
  -- A malformed config never breaks the menu: it reads as "no change set".
  begin
    select ic.value::jsonb into changes from public.integration_config ic where ic.key = 'menu_accept_change_at';
    if jsonb_typeof(changes) is distinct from 'object' then changes := null; end if;
    select min((e.value #>> '{}')::timestamptz) into earliest
    from jsonb_each(coalesce(changes, '{}'::jsonb)) e
    where jsonb_typeof(e.value) = 'string' and (e.value #>> '{}') ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}';
  exception when others then changes := null; earliest := null;
  end;
  return query
  with snap as (
    select v.generated_at, v.payload->'ranges' as ranges
    from public.campaign_control_latest_v v where v.kind = 'operator' and v.payload is not null limit 1
  ), today_ok as (
    select exists (
      select 1 from snap, jsonb_array_elements(snap.ranges->'intervals') i
      where i->>'name' = 'today' and (i->>'from')::timestamptz = midnight
    ) as ok
  ), rows as (
    select r->>'client_id' as seat, r->>'channel' as channel, r->>'interval' as iv, r
    from snap, jsonb_array_elements(snap.ranges->'rows') r
    where r->>'source_lane' = '__all__' and r->>'interval' in ('today', '7d')
  ), monitor as (
    select x.seat,
      max(case when x.iv = 'today' and x.channel = 'dm' then (x.r->'reply_cohort'->>'first_messaged')::int end) as first_dms,
      max(case when x.iv = 'today' and x.channel = 'dm'
               then greatest(0, (x.r->>'sent')::int - coalesce((x.r->'reply_cohort'->>'first_messaged')::int, 0)) end) as follow_ups,
      max(case when x.iv = 'today' and x.channel = 'inmail' then (x.r->>'sent')::int end) as inmail,
      0 as unused
    from rows x group by x.seat
  ), seat_inv as (
    -- Acceptance on matured invites only: sent 72h to 10 days ago, so each one had its full 72 hours.
    select case when c.client_id is null then 'ivan'
                when c.client_id = 'swishdm' and p.enrichment_data ? 'swishdm_zeke_hello' then 'swishdm_zeke'
                else c.client_id end as seat,
      count(*) filter (where p.connection_sent_at >= now() - interval '10 days' and p.connection_sent_at < now() - interval '72 hours'
                       and p.connected_at <= p.connection_sent_at + interval '72 hours')::int as accepted,
      count(*) filter (where p.connection_sent_at >= now() - interval '10 days' and p.connection_sent_at < now() - interval '72 hours')::int as invited,
      -- Recent: invites sent 24h to 4 days ago (the last 3 days of invites), accepted within 24h.
      count(*) filter (where p.connection_sent_at >= now() - interval '4 days' and p.connection_sent_at < now() - interval '24 hours'
                       and p.connected_at <= p.connection_sent_at + interval '24 hours')::int as recent_accepted,
      count(*) filter (where p.connection_sent_at >= now() - interval '4 days' and p.connection_sent_at < now() - interval '24 hours')::int as recent_invited,
      -- Usual: the same 24h rate on the 30 days of invites before the recent window.
      count(*) filter (where p.connection_sent_at >= now() - interval '34 days' and p.connection_sent_at < now() - interval '4 days'
                       and p.connected_at <= p.connection_sent_at + interval '24 hours')::int as usual_accepted,
      count(*) filter (where p.connection_sent_at >= now() - interval '34 days' and p.connection_sent_at < now() - interval '4 days')::int as usual_invited
    from public.outreach_prospects p
    join public.outreach_campaigns c on c.id = p.campaign_id
    where p.connection_sent_at >= now() - interval '34 days' and p.connection_sent_at < now() - interval '24 hours'
    group by 1
  ), studio_msgs as (
    select c.client_id as seat, m.message_type,
      not exists (select 1 from public.outreach_messages e where e.prospect_id = m.prospect_id and e.direction = 'outbound'
                  and e.message_type = 'dm' and e.sent_at < m.sent_at) as first_dm
    from public.outreach_messages m
    join public.outreach_prospects p on p.id = m.prospect_id
    join public.outreach_campaigns c on c.id = p.campaign_id
    where c.client_id in ('anna', 'leah') and m.direction = 'outbound' and m.sent_at >= midnight
      and m.message_type in ('dm', 'inmail')
  ), studio_inv as (
    select 'anna' as seat, invited_at, accepted_at from public.anna_invites
    where invited_at >= now() - interval '34 days' and invited_at < now() - interval '24 hours'
    union all
    select 'leah', invited_at, accepted_at from public.leah_invites
    where invited_at >= now() - interval '34 days' and invited_at < now() - interval '24 hours'
  ), studio as (
    select s.seat,
      (select count(*) filter (where sm.message_type = 'dm' and sm.first_dm) from studio_msgs sm where sm.seat = s.seat)::int as first_dms,
      (select count(*) filter (where sm.message_type = 'dm' and not sm.first_dm) from studio_msgs sm where sm.seat = s.seat)::int as follow_ups,
      (select count(*) filter (where sm.message_type = 'inmail') from studio_msgs sm where sm.seat = s.seat)::int as inmail,
      (select count(*) filter (where si.invited_at >= now() - interval '10 days' and si.invited_at < now() - interval '72 hours'
                               and si.accepted_at <= si.invited_at + interval '72 hours') from studio_inv si where si.seat = s.seat)::int as accepted,
      (select count(*) filter (where si.invited_at >= now() - interval '10 days' and si.invited_at < now() - interval '72 hours')
         from studio_inv si where si.seat = s.seat)::int as invited,
      (select count(*) filter (where si.invited_at >= now() - interval '4 days' and si.accepted_at <= si.invited_at + interval '24 hours')
         from studio_inv si where si.seat = s.seat)::int as recent_accepted,
      (select count(*) filter (where si.invited_at >= now() - interval '4 days') from studio_inv si where si.seat = s.seat)::int as recent_invited,
      (select count(*) filter (where si.invited_at < now() - interval '4 days' and si.accepted_at <= si.invited_at + interval '24 hours')
         from studio_inv si where si.seat = s.seat)::int as usual_accepted,
      (select count(*) filter (where si.invited_at < now() - interval '4 days') from studio_inv si where si.seat = s.seat)::int as usual_invited
    from (values ('anna'), ('leah')) s(seat)
  ), seat_change as (
    select r.seat_key as seat,
      case when jsonb_typeof(changes->r.seat_key) = 'string' and (changes->>r.seat_key) ~ '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}'
           then (changes->>r.seat_key)::timestamptz end as at
    from public.outreach_seat_registry r where r.active
  ), all_inv as (
    -- Every invite on every seat with its post check, from 34 days back (or 30 days before the earliest change).
    select case when c.client_id is null then 'ivan'
                when c.client_id = 'swishdm' and p.enrichment_data ? 'swishdm_zeke_hello' then 'swishdm_zeke'
                else c.client_id end as seat,
      p.connection_sent_at as sent_at, p.connected_at as acc_at, p.enrichment_data->'post_activity' as pa
    from public.outreach_prospects p
    join public.outreach_campaigns c on c.id = p.campaign_id
    where (c.client_id is null or c.client_id not in ('anna', 'leah'))
      and p.connection_sent_at >= least(now() - interval '34 days', earliest - interval '30 days')
    union all
    select 'anna', a.invited_at, a.accepted_at, p.enrichment_data->'post_activity'
    from public.anna_invites a left join public.outreach_prospects p on p.id = a.prospect_id
    where a.invited_at >= least(now() - interval '34 days', earliest - interval '30 days')
    union all
    select 'leah', l.invited_at, l.accepted_at, p.enrichment_data->'post_activity'
    from public.leah_invites l left join public.outreach_prospects p on p.id = l.prospect_id
    where l.invited_at >= least(now() - interval '34 days', earliest - interval '30 days')
  ), extra as (
    select sc.seat, sc.at,
      count(*) filter (where ai.sent_at >= now() - interval '4 days' and ai.sent_at < now() - interval '1 hour'
                       and ai.pa->>'ref' = 'invite' and not (ai.pa ? 'err') and jsonb_typeof(ai.pa->'own_posts_30d') = 'number')::int as poster_checked,
      count(*) filter (where ai.sent_at >= now() - interval '4 days' and ai.sent_at < now() - interval '1 hour'
                       and ai.pa->>'ref' = 'invite' and not (ai.pa ? 'err') and jsonb_typeof(ai.pa->'own_posts_30d') = 'number'
                       and (ai.pa->>'own_posts_30d')::numeric >= 1)::int as poster_yes,
      count(*) filter (where ai.sent_at >= sc.at and ai.sent_at < now() - interval '72 hours'
                       and ai.acc_at <= ai.sent_at + interval '72 hours')::int as since_accepted,
      count(*) filter (where ai.sent_at >= sc.at and ai.sent_at < now() - interval '72 hours')::int as since_invited,
      count(*) filter (where ai.sent_at >= sc.at - interval '30 days' and ai.sent_at < sc.at and ai.sent_at < now() - interval '72 hours'
                       and ai.acc_at <= ai.sent_at + interval '72 hours')::int as before_accepted,
      count(*) filter (where ai.sent_at >= sc.at - interval '30 days' and ai.sent_at < sc.at and ai.sent_at < now() - interval '72 hours')::int as before_invited
    from seat_change sc
    left join all_inv ai on ai.seat = sc.seat
    group by sc.seat, sc.at
  )
  select r.seat_key,
    case when r.kind = 'sdr' then st.first_dms when t.ok then m.first_dms end,
    case when r.kind = 'sdr' then st.follow_ups when t.ok then m.follow_ups end,
    case when r.kind = 'sdr' then st.inmail when t.ok then m.inmail end,
    case when r.kind = 'sdr' then st.accepted else si.accepted end,
    case when r.kind = 'sdr' then st.invited else si.invited end,
    case when r.kind = 'sdr' then now() else (select generated_at from snap) end,
    case when r.kind = 'sdr' then st.recent_accepted else si.recent_accepted end,
    case when r.kind = 'sdr' then st.recent_invited else si.recent_invited end,
    case when r.kind = 'sdr' then st.usual_accepted else si.usual_accepted end,
    case when r.kind = 'sdr' then st.usual_invited else si.usual_invited end,
    x.poster_checked,
    x.poster_yes,
    x.at,
    case when x.at is not null then x.since_accepted end,
    case when x.at is not null then x.since_invited end,
    case when x.at is not null then x.before_accepted end,
    case when x.at is not null then x.before_invited end
  from public.outreach_seat_registry r
  cross join today_ok t
  left join monitor m on m.seat = r.seat_key
  left join studio st on st.seat = r.seat_key
  left join seat_inv si on si.seat = r.seat_key
  left join extra x on x.seat = r.seat_key
  where r.active order by r.group_sort, r.sort, r.seat_key;
end
$function$;
grant execute on function public.operator_menu_seat_activity() to authenticated, service_role;
revoke execute on function public.operator_menu_seat_activity() from public, anon;
commit;
