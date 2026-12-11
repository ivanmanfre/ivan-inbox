BEGIN;

-- 20261205a cb37 weekly refresh: allow the swishdm lane in the two tables cb37_refresh() writes from the post views.
--
-- Why (live 2026-12-05): cb37_post_results_v has emitted swishdm rows since Run C (2026-11-18), but
-- cb37_results_snapshots_client_id_check allowed only ivan/risedtc/arch. pg_cron job 211 (Mon 20:15 UTC,
-- cb37_refresh) failed on 11-16, 11-23 and 11-30 with "violates check constraint", the whole run rolled back, and
-- cb37_results_snapshots / cb37_own_pattern_results / cb37_ivan_evidence_rows_v stayed frozen at the 2026-11-09 run.
--
-- What changes
--   1. cb37_results_snapshots_client_id_check: + 'swishdm' (step 1 of cb37_refresh copies every view row).
--   2. cb37_own_pattern_results_client_id_check: + 'swishdm' (step 3 copies rows with a buyer_engagers value; swishdm
--      has none today, so this only stops the same failure coming back once it gets one).
-- Not changed: cb37_account_floors (step 2 loops ivan/risedtc/arch only, so it never writes swishdm) and
-- cb37_decision_dates (not written by the refresh).
--   3. cb37_refresh() is re-created with its four-lane body (identical to the live function on 2026-12-05,
--      pg_get_functiondef md5 7333df169145455332c9b640ad2dc3a1). On first apply this is a no-op; after the rollback
--      (which scopes the writer to ivan/risedtc/arch) it brings swishdm snapshots back. Added after cross-review r2.
-- Readers (who-reads 2026-12-05): cb37_refresh (writer) and cb37_ivan_evidence_rows_v (client_id = 'ivan'); every
-- indirect reader (cb37_ivan_post_review, cb37_ivan_prewrite_evidence, content_plan_timing_ivan, cb52_decision_history,
-- content_autopilot_run/_weekly, n8n 0zD6/9NfR/EirE/PD4h/ULWz/w7fH) goes through that ivan-only view. A swishdm row
-- reaches none of them; they see fresher Ivan rows once the refresh runs again.

alter table public.cb37_results_snapshots drop constraint cb37_results_snapshots_client_id_check;
alter table public.cb37_results_snapshots add constraint cb37_results_snapshots_client_id_check
  check (client_id = any (array['ivan'::text, 'risedtc'::text, 'arch'::text, 'swishdm'::text]));

alter table public.cb37_own_pattern_results drop constraint cb37_own_pattern_results_client_id_check;
alter table public.cb37_own_pattern_results add constraint cb37_own_pattern_results_client_id_check
  check (client_id = any (array['ivan'::text, 'risedtc'::text, 'arch'::text, 'swishdm'::text]));

CREATE OR REPLACE FUNCTION public.cb37_refresh(p_trigger text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  rid text := 'cb37-' || to_char(now() at time zone 'UTC', 'YYYYMMDD"T"HH24MISS');
  asof timestamptz := now();
  c text;
  wk_start timestamptz := date_trunc('week', now() at time zone 'UTC') at time zone 'UTC' - interval '7 days';
  wk_end timestamptz := date_trunc('week', now() at time zone 'UTC') at time zone 'UTC';
  key text;
  lines text[] := '{}';
  summary text[] := '{}';
  brain_any int := 0; brain_elig int := 0;
  r record; f record; b record;
  n_snap int; n_floor int := 0; n_pat int; emitted boolean := false;
begin
  perform public.cb33_require_write_health();
  set local statement_timeout = '120s';
  insert into public.cb37_refresh_runs(refresh_id, trigger) values (rid, coalesce(p_trigger, 'unknown'));

  -- 1. weekly frozen copy of every post row published in the last 120 days
  create temp table cb37_tmp_results on commit drop as
    select * from public.cb37_post_results_v where published_at >= asof - interval '120 days';
  insert into public.cb37_results_snapshots(refresh_id, as_of, client_id, post_key, row_data)
    select rid, asof, t.client_id, t.post_key, to_jsonb(t) from cb37_tmp_results t;
  get diagnostics n_snap = row_count;

  -- 2. account floors: normal + no-draft posts published 7 to 67 days before as_of (each has had 7 days)
  foreach c in array array['ivan','risedtc','arch'] loop
    insert into public.cb37_account_floors(refresh_id, as_of, client_id, window_start, window_end, basis,
        buyer_n, buyer_median, buyer_p75, buyer_mean, imp7_n, imp7_median, imp7_p75, post_keys)
    select rid, asof, c, asof - interval '67 days', asof - interval '7 days',
      'normal+no_draft posts; buyer = CONTRACT §4 over engager_coverage collected/none_expected; impressions = imp_7d',
      count(*) filter (where t.buyer_engagers is not null),
      percentile_cont(0.5) within group (order by t.buyer_engagers) filter (where t.buyer_engagers is not null),
      percentile_cont(0.75) within group (order by t.buyer_engagers) filter (where t.buyer_engagers is not null),
      round(avg(t.buyer_engagers) filter (where t.buyer_engagers is not null), 4),
      count(*) filter (where t.imp_7d is not null),
      percentile_cont(0.5) within group (order by t.imp_7d) filter (where t.imp_7d is not null),
      percentile_cont(0.75) within group (order by t.imp_7d) filter (where t.imp_7d is not null),
      coalesce(array_agg(t.post_key order by t.post_key), '{}')
    from cb37_tmp_results t
    where t.client_id = c and t.how_made in ('normal','no_draft')
      and t.published_at >= asof - interval '67 days' and t.published_at < asof - interval '7 days';
    n_floor := n_floor + 1;
  end loop;

  -- 3. own pattern results (P5, exploratory): one row per client x labelled cell
  insert into public.cb37_own_pattern_results(refresh_id, as_of, client_id, dimension, value, label_source, posts_n,
      buyer_engagers_sum, buyer_per_post, niche_rate, niche_n, niche_study_id)
  select rid, asof, x.client_id, x.dimension, x.value, x.label_source, count(*), sum(x.buyer_engagers),
         round(avg(x.buyer_engagers), 4), pr.rate, pr.n, pr.study_id
  from (
    select t.client_id, kv.key dimension, kv.value #>> '{}' as value, 'cb35_own_post_labels' label_source, t.buyer_engagers
    from cb37_tmp_results t
    cross join lateral jsonb_each(case when jsonb_typeof(t.pattern_labels->'own_labels') = 'object' then t.pattern_labels->'own_labels' else '{}'::jsonb end - 'label_version') kv
    where t.buyer_engagers is not null and kv.value is not null and kv.value <> 'null'::jsonb
    union all
    select t.client_id, split_part(t.pattern_labels->>'brain_pattern', '=', 1), split_part(t.pattern_labels->>'brain_pattern', '=', 2),
           'brain_brief', t.buyer_engagers
    from cb37_tmp_results t
    where t.buyer_engagers is not null and t.pattern_labels->>'brain_pattern' like '%=%'
  ) x
  left join lateral (
    select p.rate, p.n, p.study_id from public.cb33_pattern_rates p
    where p.client_id = x.client_id and p.dimension = x.dimension and p.value = x.value and p.active
    order by p.computed_at desc limit 1) pr on true
  group by x.client_id, x.dimension, x.value, x.label_source, pr.rate, pr.n, pr.study_id;
  get diagnostics n_pat = row_count;

  -- 4. (amendment 2026-10-03) no inbox line of our own: run 39 owns the single Monday card and reads cb37_results() / cb37_weekly()
  key := null; emitted := false;

  update public.cb37_refresh_runs set finished_at = now(),
    result = jsonb_build_object('snapshot_rows', n_snap, 'floor_rows', n_floor, 'own_pattern_rows', n_pat, 'inbox_line', emitted, 'dedupe_key', key)
  where refresh_id = rid;
  return jsonb_build_object('refresh_id', rid, 'snapshot_rows', n_snap, 'floor_rows', n_floor, 'own_pattern_rows', n_pat, 'inbox_line', emitted);
end $function$;

COMMIT;
