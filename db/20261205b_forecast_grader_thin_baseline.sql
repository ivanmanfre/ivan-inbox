BEGIN;

-- 20261205b Forecast grader: no grade without a real own baseline (excluded_reason 'thin_baseline').
--
-- Why (live 2026-12-05): outlier_forecast_grades graded SwishDM with own_trailing_n = 0 and a null median.
-- realised_ratio = reading / greatest(coalesce(median, 0), 1) became the raw impression count, so 11 of 11 SwishDM
-- rows (cron-20261117..cron-20261201) were "outperformed". SwishDM has no own_post impressions in
-- editorial_eligible_outcome_snapshots_v, so its baseline is 0 on every post.
--
-- What changes
--   1. outlier_grade_candidates(p_now): a candidate whose own baseline has fewer than 10 posts (own_n < 10) gets
--      excluded_reason 'thin_baseline' (after 'boosted' and 'no_reading_7_14d'), so outperformed / industry_top_half /
--      top_half_outperformed are null and it is left out of the niche cohort median. The existing
--      detail.thin_own_baseline flag already marked these rows; now it decides. Only that CASE changes.
--      Live check before the change: every non-SwishDM row ever graded (ivan 35, risedtc 41, arch 12) has own_n >= 10,
--      so ivan/risedtc/arch grading is unchanged.
--   2. outlier_forecast_grades_excl_chk: + 'thin_baseline'.
--   3. The 11 existing SwishDM rows with excluded_reason null and own_trailing_n < 10 are UPDATED (not deleted):
--      excluded_reason 'thin_baseline', the three verdict columns set to null, and the old values kept in
--      detail.pre_thin_baseline_20261205b. The table is append-only (trigger outlier_forecast_grades_immutable), so
--      the trigger is disabled for this one statement inside the transaction and re-enabled before COMMIT.
-- Readers (who-reads 2026-12-05): outlier_grade_candidates/_summary/_forecasts/_dry, content_own_forecast_grade,
-- content_own_backtest_backfill (crons 87 and 343). All read verdicts only where excluded_reason is null, so the 11
-- rows drop out of every count. content_own_forecast_grades already holds the 11 SwishDM rows as
-- no_own_forecast_before_publish (excluded); no change there.

CREATE OR REPLACE FUNCTION public.outlier_grade_candidates(p_now timestamp with time zone)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
-- plpgsql (late-bound) on purpose: it reads editorial_forecasts.industry_*, which this file adds as its
-- LAST DDL so the ACCESS EXCLUSIVE lock is held for milliseconds.
begin
  return (
  with links as (
    select v.client_id, v.draft_id,
      public.outlier_canonical_post_ref(coalesce(v.platform_social_digits, v.platform_share_digits, v.activity_digits)) as digits,
      coalesce(v.resolved_platform_published_at, v.platform_published_at, v.draft_published_at) as pub_at
    from public.editorial_publication_link_resolved_v v
    where v.is_latest_for_draft and v.resolution_status = 'resolved' and v.draft_table = 'carousel_drafts'
  ), fc as (
    select distinct on (l.draft_id) l.client_id, l.draft_id, l.digits, l.pub_at, f.forecast_id,
      f.recorded_at, f.baseline_median, f.baseline_n, f.industry_idea_score, f.industry_draft_score,
      f.industry_model_version, f.industry_validated
    from links l
    join public.editorial_forecasts f on f.draft_table = 'carousel_drafts' and f.draft_id = l.draft_id
      and f.recorded_at <= l.pub_at
    where l.digits ~ '^[0-9]{16,20}$' and l.pub_at <= p_now - interval '7 days'
      and not exists (select 1 from public.outlier_forecast_grades g where g.draft_id = l.draft_id)  -- a draft is graded once, ever (H2 F1)
    order by l.draft_id, f.forecast_seq desc
  ), elig as (
    select o.client_id, public.outlier_canonical_post_ref(o.publication_id) as digits, o.observed_value as v,
      coalesce(o.window_end, o.captured_at) as cap, o.window_start as pub,
      extract(epoch from (coalesce(o.window_end, o.captured_at) - o.window_start)) / 86400.0 as age
    from public.editorial_eligible_outcome_snapshots_v o
    where o.metric = 'impressions' and o.artifact_role = 'own_post' and o.observed_value is not null
      and coalesce(o.unknown_reason, '') = '' and o.window_start is not null
      and coalesce(o.window_end, o.captured_at) <= p_now
  ), graded as (
    select fc.*,
      rd.v as reading_value, rd.age as reading_age, rd.src as reading_source, rd.cap as reading_cap,
      bl.med as own_median, bl.n as own_n,
      exists (select 1 from public.own_post_boost_current_v b where b.client_id = fc.client_id
              and b.post_ref = fc.digits and b.boosted) as boosted
    from fc
    left join lateral (
      select x.v, x.age, x.src, x.cap from (
        select e.v, e.age, e.cap, 'editorial_eligible_outcome_snapshots_v'::text as src
        from elig e where e.client_id = fc.client_id and e.digits = fc.digits
        union all
        select a.impressions::numeric, extract(epoch from (a.captured_at - fc.pub_at)) / 86400.0, a.captured_at,
          'audn_post_metric_snapshots'
        from public.audn_post_metric_snapshots a
        where a.client_id = fc.client_id and a.impressions is not null and a.captured_at <= p_now
          and public.outlier_canonical_post_ref(a.post_social_id) = fc.digits
      ) x where x.age >= 7 and x.age <= 14
      order by abs(x.age - 7), x.cap, x.src limit 1) rd on true
    left join lateral (
      select (percentile_cont(0.5) within group (order by p.v))::numeric as med, count(*) as n from (
        select distinct on (e.digits) e.digits, e.v from elig e
        where e.client_id = fc.client_id and e.digits <> fc.digits
          and e.pub >= fc.pub_at - interval '90 days' and e.pub < fc.pub_at
          and e.age >= 7 and e.age <= 14
          and not exists (select 1 from public.own_post_boost_current_v b where b.client_id = e.client_id
                          and b.post_ref = e.digits and b.boosted)
        order by e.digits, abs(e.age - 7), e.cap) p) bl on true
  ), cand_rows as (
    select g.*,
      case when g.boosted then 'boosted'
           when g.reading_value is null and g.pub_at <= p_now - interval '15 days' then 'no_reading_7_14d'
           -- 20261205b: a ratio needs a real baseline; under 10 own posts read at 7-14d the median is noise (SwishDM had
           -- own_trailing_n = 0, so realised_ratio was the raw reading and 11 of 11 were "outperformed").
           when coalesce(g.own_n, 0) < 10 then 'thin_baseline' end as excluded_reason,
      case when g.reading_value is not null then round(g.reading_value / greatest(coalesce(g.own_median, 0), 1), 6) end as ratio,
      coalesce(g.industry_draft_score, g.industry_idea_score) as score_used,
      case when g.industry_draft_score is not null then 'draft' when g.industry_idea_score is not null then 'idea' end as score_kind
    from graded g
    where g.boosted or g.reading_value is not null or g.pub_at <= p_now - interval '15 days'
  ), cohort as (
    select client_id, score_used, score_kind from cand_rows
    where excluded_reason is null and score_used is not null
    union all
    select client_id, industry_score_used, industry_score_kind from public.outlier_forecast_grades
    where excluded_reason is null and industry_score_used is not null
  ), med as (
    select client_id, score_kind, percentile_cont(0.5) within group (order by score_used) as m, count(*) as n
    from cohort group by client_id, score_kind
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'client_id', r.client_id, 'forecast_id', r.forecast_id, 'draft_id', r.draft_id,
    'activity_digits', r.digits, 'published_at', r.pub_at, 'forecast_recorded_at', r.recorded_at,
    'reading_value', r.reading_value, 'reading_age_days', round(r.reading_age::numeric, 3),
    'reading_source', r.reading_source, 'reading_captured_at', r.reading_cap,
    'own_trailing_median', r.own_median, 'own_trailing_n', r.own_n, 'realised_ratio', r.ratio,
    'outperformed', case when r.excluded_reason is null then r.ratio > 1 end,
    'forecast_baseline_median', r.baseline_median, 'forecast_baseline_n', r.baseline_n,
    'industry_idea_score', r.industry_idea_score, 'industry_draft_score', r.industry_draft_score,
    'industry_score_used', r.score_used, 'industry_score_kind', r.score_kind,
    'industry_model_version', r.industry_model_version, 'industry_validated', r.industry_validated,
    'industry_top_half', case when r.excluded_reason is null and r.score_used is not null then r.score_used >= m.m end,
    'cohort_n', m.n,
    'top_half_outperformed', case when r.excluded_reason is null and r.score_used is not null
                                  then r.score_used >= m.m and r.ratio > 1 end,
    'boosted', r.boosted, 'excluded_reason', r.excluded_reason,
    'detail', jsonb_build_object('own_baseline_rule', '7-14d reading closest to 7, other own posts published in the prior 90d, boosted excluded',
                                 'thin_own_baseline', coalesce(r.own_n, 0) < 10))
    order by r.client_id, r.pub_at), '[]'::jsonb)
  from cand_rows r left join med m on m.client_id = r.client_id and m.score_kind = r.score_kind
  );
end;
$function$;

alter table public.outlier_forecast_grades drop constraint outlier_forecast_grades_excl_chk;
alter table public.outlier_forecast_grades add constraint outlier_forecast_grades_excl_chk
  check (excluded_reason is null or excluded_reason = any (array['boosted'::text, 'no_reading_7_14d'::text, 'thin_baseline'::text]));

alter table public.outlier_forecast_grades disable trigger outlier_forecast_grades_immutable;
update public.outlier_forecast_grades g
   set excluded_reason = 'thin_baseline',
       outperformed = null, industry_top_half = null, top_half_outperformed = null,
       detail = coalesce(g.detail, '{}'::jsonb) || jsonb_build_object('pre_thin_baseline_20261205b', jsonb_build_object(
         'outperformed', g.outperformed, 'industry_top_half', g.industry_top_half,
         'top_half_outperformed', g.top_half_outperformed, 'marked_at', now()))
 where g.excluded_reason is null and coalesce(g.own_trailing_n, 0) < 10;
alter table public.outlier_forecast_grades enable trigger outlier_forecast_grades_immutable;

do $$ begin
  if exists (select 1 from public.outlier_forecast_grades where excluded_reason is null and coalesce(own_trailing_n, 0) < 10) then
    raise exception '20261205b: thin rows still graded';
  end if;
end $$;

COMMIT;
