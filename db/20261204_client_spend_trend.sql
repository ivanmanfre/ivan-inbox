-- Client spend trend (2026-12-04): the Spend card in the phone app (Lanes > Cost).
--
-- A read-only fold over public.lane_spend_report (it is NOT touched here, so every attribution fix
-- made inside it flows straight through). Per lane (ivan, risedtc, arch, swishdm, unassigned, plus
-- any lane the report adds later) and an 'all' total, on UTC calendar days:
--   today (so far, partial), yesterday, the last 7 complete days, last 7 vs the 7 before,
--   month-to-date vs the same days last month, last 30 vs the 30 before.
-- Comparisons use COMPLETE days only (today is partial and would always read as a drop). On the 1st
-- of a month there is no complete day yet: mtd_days = 0 and the month-over-month figure is null.
-- A null pct means the earlier period was 0 (no base to divide by).
-- lane_spend_report takes at most 62 days, so the read is chunked at 62; the deepest window needed
-- (start of last month .. today) is at most 62 days, so in practice it is one call.
--
-- Grant: lane_spend_report is service_role only; the app's cost RPC (client_provider_costs) is
-- SECURITY DEFINER, authenticated + service_role, nothing for anon/public. Same here.
-- Rollback: 20261204_client_spend_trend_rollback.sql.

create or replace function public.client_spend_trend(p_as_of date default null)
returns jsonb
language plpgsql
stable
security definer
set search_path = pg_catalog, public, pg_temp
set statement_timeout = '120s'
set "TimeZone" = 'UTC'
as $fn$
declare
  t date := coalesce(p_as_of, (now() at time zone 'UTC')::date);
  ms date; pms date; lo date; s date; e date;
  n int;
  rows_all jsonb := '[]'::jsonb;
  rep jsonb;
  v_out jsonb;
begin
  ms := date_trunc('month', t)::date;
  pms := (date_trunc('month', t) - interval '1 month')::date;
  n := t - ms;                       -- complete days so far this month
  lo := least(t - 60, pms);
  s := lo;
  while s < t + 1 loop
    e := least(s + 62, t + 1);
    rep := public.lane_spend_report(s, e);
    rows_all := rows_all || coalesce(rep -> 'rows', '[]'::jsonb);
    s := e;
  end loop;

  with d as (
    select (r ->> 'day')::date as day, r ->> 'lane' as lane, coalesce((r ->> 'total_usd')::numeric, 0) as usd
      from jsonb_array_elements(rows_all) r
  ), lanes as (
    select l.lane, l.ord from (values ('ivan', 1), ('risedtc', 2), ('arch', 3), ('swishdm', 4), ('unassigned', 5)) l(lane, ord)
    union all
    select x.lane, 10 from (select distinct lane from d where lane is not null
      and lane not in ('ivan', 'risedtc', 'arch', 'swishdm', 'unassigned')) x
    union all select 'all', 99
  ), g as (
    select ln.lane, ln.ord, gs.day::date as day,
           case when ln.lane = 'all' then coalesce((select sum(d.usd) from d where d.day = gs.day::date), 0)
                else coalesce((select sum(d.usd) from d where d.day = gs.day::date and d.lane = ln.lane), 0) end as usd
      from lanes ln cross join generate_series(lo::timestamp, t::timestamp, interval '1 day') gs(day)
  ), a as (
    select lane, ord,
      coalesce(sum(usd) filter (where day = t), 0) as today,
      coalesce(sum(usd) filter (where day = t - 1), 0) as yesterday,
      coalesce(sum(usd) filter (where day between t - 7 and t - 1), 0) as last7,
      coalesce(sum(usd) filter (where day between t - 14 and t - 8), 0) as prev7,
      coalesce(sum(usd) filter (where day >= ms and day < t), 0) as mtd,
      coalesce(sum(usd) filter (where day >= pms and day < least(pms + n, ms)), 0) as mtd_prev,
      coalesce(sum(usd) filter (where day between t - 30 and t - 1), 0) as last30,
      coalesce(sum(usd) filter (where day between t - 60 and t - 31), 0) as prev30,
      jsonb_agg(jsonb_build_object('day', day, 'usd', round(usd, 4)) order by day) filter (where day between t - 7 and t - 1) as days
      from g group by lane, ord
  )
  select jsonb_build_object(
    'schema_version', 1,
    'generated_at', now(),
    'timezone', 'UTC',
    'as_of', t,
    'today_partial', true,
    'mtd_days', n,
    'lanes', jsonb_agg(jsonb_build_object(
      'lane', lane,
      'today', round(today, 4),
      'yesterday', round(yesterday, 4),
      'days', days,
      'last7', round(last7, 4), 'prev7', round(prev7, 4),
      'last7_delta', round(last7 - prev7, 4),
      'last7_pct', case when prev7 > 0 then round((last7 - prev7) / prev7 * 100, 1) end,
      'mtd', round(mtd, 4), 'mtd_prev', round(mtd_prev, 4),
      'mtd_delta', round(mtd - mtd_prev, 4),
      'mtd_pct', case when mtd_prev > 0 then round((mtd - mtd_prev) / mtd_prev * 100, 1) end,
      'last30', round(last30, 4), 'prev30', round(prev30, 4),
      'last30_delta', round(last30 - prev30, 4),
      'last30_pct', case when prev30 > 0 then round((last30 - prev30) / prev30 * 100, 1) end
    ) order by ord)
  ) into v_out from a;
  return v_out;
end
$fn$;

revoke all on function public.client_spend_trend(date) from public, anon;
grant execute on function public.client_spend_trend(date) to authenticated, service_role;
