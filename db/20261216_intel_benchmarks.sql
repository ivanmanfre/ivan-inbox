-- Historical evidence has a different lifetime from review cards. Only the importer writes.
create table public.intel_benchmarks (
  id text primary key check (id ~ '^[a-z0-9-]+$'),
  topic text not null,
  title text not null,
  publisher text not null,
  url text not null check (url like 'https://%'),
  period text not null,
  sample text not null,
  caveat text not null,
  headings jsonb not null check (jsonb_typeof(headings)='array' and jsonb_array_length(headings)>=2),
  rows jsonb not null check (jsonb_typeof(rows)='array' and jsonb_array_length(rows)>0),
  position integer not null,
  checked date not null
);
alter table public.intel_benchmarks enable row level security;
revoke all on public.intel_benchmarks from public, anon, authenticated;
grant select,insert,update on public.intel_benchmarks to service_role;

-- The existing operator check and seat registry are private to the database owner.
create schema intel_reporting;
revoke all on schema intel_reporting from public, anon;
grant usage on schema intel_reporting to authenticated, service_role;
create function intel_reporting.read_benchmarks()
returns jsonb language plpgsql stable security definer
set search_path = pg_catalog, pg_temp set statement_timeout = '10s'
as $$
declare history jsonb;
begin
  perform public.anna_assert_operator();
  with invites as materialized (
    select public.ocp_seat_of(c.client_id,p.sender_account_id) seat,
      p.connection_sent_at at time zone 'Europe/Warsaw' sent,
      p.connected_at between p.connection_sent_at and p.connection_sent_at+interval '720 hours' accepted,
      p.call_booked_at between p.connection_sent_at and p.connection_sent_at+interval '720 hours' booked
    from public.outreach_prospects p join public.outreach_campaigns c on c.id=p.campaign_id
    where p.connection_sent_at <= now()-interval '720 hours'
      and (c.client_id is null or c.client_id in ('ivan','anna','leah'))
  ), totals as (
    select dimension,label, min(sent)::date first_day,max(sent)::date last_day,
      count(*) sent_n,count(*) filter(where accepted) accepted_n,count(*) filter(where booked) booked_n
    from invites cross join lateral (values
      ('Overall','All seats'),('Seat',seat),('Month',to_char(sent,'YYYY-MM')),
      ('Weekday',to_char(sent,'ID Dy')),('Hour',to_char(sent,'HH24:00'))
    ) x(dimension,label)
    where seat in ('ivan','anna','leah') group by dimension,label
  )
  select coalesce(jsonb_agg(to_jsonb(t) order by dimension,label),'[]'::jsonb) into history from totals t;
  return jsonb_build_object('history',history,'studies',
    (select coalesce(jsonb_agg(to_jsonb(b) order by position,id),'[]'::jsonb) from public.intel_benchmarks b));
end;
$$;
revoke all on function intel_reporting.read_benchmarks() from public, anon;
grant execute on function intel_reporting.read_benchmarks() to authenticated, service_role;
create function public.intel_benchmarks_v1() returns jsonb language sql stable security invoker
set search_path = pg_catalog, pg_temp as $$ select intel_reporting.read_benchmarks() $$;
revoke all on function public.intel_benchmarks_v1() from public, anon;
grant execute on function public.intel_benchmarks_v1() to authenticated, service_role;
notify pgrst, 'reload schema';
