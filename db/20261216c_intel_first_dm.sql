-- First cold LinkedIn DM cohort, excluding replies to a previous inbound.
-- Only event times and counts are needed. Do not fetch message bodies.
create function intel_reporting.first_dm_history()
returns jsonb language plpgsql stable security definer
set search_path = pg_catalog, pg_temp set statement_timeout = '10s'
as $$
begin
  perform public.anna_assert_operator();
  return (
    with messages as materialized (
      select m.id, m.prospect_id, m.direction, m.sent_at, m.message_type,
        c.client_id, coalesce(m.sender_account_id,p.sender_account_id) sender, p.call_booked_at
      from public.outreach_messages m
      join public.outreach_prospects p on p.id=m.prospect_id
      join public.outreach_campaigns c on c.id=p.campaign_id
      where (c.client_id is null or c.client_id in ('ivan','anna','leah'))
        and coalesce(m.channel,'linkedin')='linkedin' and not coalesce(m.is_reaction,false)
        and m.sent_at <= now() and m.send_blocked_at is null
    ), outbound as (
      select distinct on (prospect_id) *
      from messages where direction='outbound' and sent_at<=now()-interval '720 hours'
        and coalesce(message_type,'dm') not in ('inmail','connection_note','connection_request')
      order by prospect_id,sent_at,id
    ), inbound as (
      select prospect_id,min(sent_at) first_reply from messages where direction='inbound' group by prospect_id
    ), cohort as materialized (
      select public.ocp_seat_of(client_id,sender) seat,
        sent_at at time zone 'Europe/Warsaw' sent,
        first_reply<=sent_at+interval '720 hours' replied,
        call_booked_at between sent_at and sent_at+interval '720 hours' booked
      from outbound left join inbound using (prospect_id)
      where (first_reply is null or first_reply>sent_at) and coalesce(message_type,'dm')='dm'
    ), totals as (
      select dimension,label,min(sent)::date first_day,max(sent)::date last_day,
        count(*) sent_n,count(*) filter(where replied) replied_n,count(*) filter(where booked) booked_n
      from cohort cross join lateral (values
        ('Overall','All seats'),('Seat',seat),('Month',to_char(sent,'YYYY-MM')),
        ('Weekday',to_char(sent,'ID Dy')),('Hour',to_char(sent,'HH24:00'))
      ) x(dimension,label)
      where seat in ('ivan','anna','leah') group by dimension,label
    )
    select coalesce(jsonb_agg(to_jsonb(t) order by dimension,label),'[]'::jsonb) from totals t
  );
end;
$$;
revoke all on function intel_reporting.first_dm_history() from public, anon;
grant execute on function intel_reporting.first_dm_history() to authenticated, service_role;
create or replace function public.intel_benchmarks_v1() returns jsonb language sql stable security invoker
set search_path = pg_catalog, pg_temp as $$
  select intel_reporting.read_benchmarks() || jsonb_build_object('dms',intel_reporting.first_dm_history())
$$;
