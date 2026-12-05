BEGIN;
-- Rollback of 20261205b: restores outlier_grade_candidates as it was before (live md5 59544ff5491e5b892a043f8e4ea68e19),
-- puts the 11 SwishDM verdicts back from detail.pre_thin_baseline_20261205b, and restores the old check.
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
           when g.reading_value is null and g.pub_at <= p_now - interval '15 days' then 'no_reading_7_14d' end as excluded_reason,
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

alter table public.outlier_forecast_grades disable trigger outlier_forecast_grades_immutable;
update public.outlier_forecast_grades g
   set excluded_reason = null,
       outperformed = (g.detail->'pre_thin_baseline_20261205b'->>'outperformed')::boolean,
       industry_top_half = (g.detail->'pre_thin_baseline_20261205b'->>'industry_top_half')::boolean,
       top_half_outperformed = (g.detail->'pre_thin_baseline_20261205b'->>'top_half_outperformed')::boolean,
       detail = g.detail - 'pre_thin_baseline_20261205b'
 where g.excluded_reason = 'thin_baseline' and g.detail ? 'pre_thin_baseline_20261205b';
alter table public.outlier_forecast_grades enable trigger outlier_forecast_grades_immutable;

-- Rows graded thin_baseline AFTER 20261205b have no pre-state. They are converted to what the old grader would have
-- written for the verdict it can rebuild from stored columns (outperformed = realised_ratio > 1; the niche top-half
-- fields need the cohort median of that run and are left null), and marked detail.rolled_back_20261205b.
alter table public.outlier_forecast_grades disable trigger outlier_forecast_grades_immutable;
update public.outlier_forecast_grades g
   set excluded_reason = null,
       outperformed = case when g.realised_ratio is not null then g.realised_ratio > 1 end,
       detail = coalesce(g.detail, '{}'::jsonb) || jsonb_build_object('rolled_back_20261205b',
                  jsonb_build_object('no_pre_state', true, 'at', now(), 'top_half_not_rebuilt', true))
 where g.excluded_reason = 'thin_baseline';
alter table public.outlier_forecast_grades enable trigger outlier_forecast_grades_immutable;
alter table public.outlier_forecast_grades drop constraint outlier_forecast_grades_excl_chk;
alter table public.outlier_forecast_grades add constraint outlier_forecast_grades_excl_chk
  check (excluded_reason is null or excluded_reason = any (array['boosted'::text, 'no_reading_7_14d'::text]));
COMMIT;
