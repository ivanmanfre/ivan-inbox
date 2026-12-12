-- 20261212_03: ivan_supply_snapshot() body rewrite (the final anti-join of the loop query only).
-- NOT APPLIED to live by this run.
--
-- Speeds up: inbox_ivan_qualified_interest() (live mean 1,906 ms over 2,585 calls), which spends nearly all its time in
--   ivan_supply_snapshot(). Also every other caller of ivan_supply_snapshot() (lanes_compute_ready_summary_v1,
--   ivan_shared_overflow_plan, ivan_shared_trial_control/_supply, ivan_refresh_shared_source_weights, anna/leah_replenish).
-- Root cause: the loop query drops candidates (about 390) that match any "contacted" person by id, LinkedIn id or URL slug
--   (three CTEs of about 14k rows each). The planner ran the LinkedIn id and slug anti-joins as Nested Loop Anti Joins: a full
--   CTE scan per candidate (loops=390 and 386), about 1 s of the 1.2 s loop query.
-- Fix: the same three exclusions as hashed NOT IN probes. contacted_ids.id is a primary key, contacted_pids and contacted_slugs
--   already filter "IS NOT NULL", so NOT IN has no NULL trap; a NULL candidate key keeps the row exactly as the old LEFT JOIN did.
-- Local result (Postgres 17 copy of live data, machine load average 30-60, noisy; local ms are NOT live ms):
--   ivan_supply_snapshot(): median of 5 warm runs 838 ms -> 189 ms (about 4.4x); loop query EXPLAIN ANALYZE 1,208 -> 231 ms
--   inbox_ivan_qualified_interest(): median of 5, two sessions: 1,796 -> 758 ms and 1,289 -> 210 ms
-- Parity (old and new in ONE transaction): every key of the snapshot except the two id arrays is identical
--   (md5 f75a1411a5b6bf11cc46db76ba1e7947); the id arrays hold the same 170 ids (sorted md5 449f56d98a27b0d2828db9a5897810b5),
--   and inbox_ivan_qualified_interest() returns the same 170 ids. The ORDER of ids inside the arrays differs: the old order
--   was the bucket order of a hash join with no ORDER BY, so it was never defined. All SQL callers and the app (a Set) use the
--   arrays as sets; n8n readers were not checked.
-- Hashed SubPlan needs the set in hash memory (about 14k short keys, ~1-2 MB); live work_mem see the run findings.
--   If it ever does not fit, Postgres falls back to a plain subplan: slower, same result.
-- Same signature, RETURNS jsonb, plpgsql, STABLE, SECURITY DEFINER, SET search_path pg_catalog, public. CREATE OR REPLACE keeps
--   the ACL (live: postgres, service_role EXECUTE).
-- Lock: CREATE OR REPLACE FUNCTION; brief catalog lock only.
-- Rollback: 20261212_03_ivan_supply_snapshot_hashed_antijoin_rollback.sql (exact live pg_get_functiondef, 2026-12-12).
-- Evidence: goal-run evidence db/inbox_ivan_qualified_interest/

CREATE OR REPLACE FUNCTION public.ivan_supply_snapshot()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public'
AS $function$
DECLARE
 v_cap integer := greatest(1,public.ivan_supply_config_number('ivan_connect_daily_cap',40))::int;
 v_daily_target integer := greatest(v_cap,public.ivan_supply_config_number('ivan_supply_daily_target',90))::int;
 v_reserve_days integer := greatest(1,least(5,public.ivan_supply_config_number('ivan_supply_reserve_days',2)))::int;
 v_reserve_target integer := v_daily_target * v_reserve_days;
 v_rubric integer; v_hold integer := public.ivan_supply_config_number('invite_refused_hold_hours',20)::int;
 v_ready integer:=0; v_legacy_ready integer:=0; v_pool integer:=0; v_held integer:=0; v_qualified integer:=0; v_fresh integer:=0; v_unknown integer:=0;
 v_ready_ids uuid[] := '{}'::uuid[];
 v_created integer; v_created7 integer; v_sent integer; v_anna_sent integer := 0; v_leah_sent integer := 0; v_sent_3seat integer;
 r record; refused timestamptz;
BEGIN
 SELECT version INTO v_rubric FROM public.content_prompts WHERE slug='icp-outreach-scoring';
 IF v_rubric IS NULL THEN RAISE EXCEPTION 'ivan_supply_rubric_unreadable'; END IF;
 IF v_hold<=0 THEN v_hold:=20; END IF;
 FOR r IN
  WITH campaigns AS MATERIALIZED (
    SELECT id FROM public.outreach_campaigns WHERE client_id IS NULL AND is_active IS TRUE AND archived IS FALSE
  ), candidate AS MATERIALIZED (
    SELECT p.id,p.linkedin_profile_id,lower(substring(p.linkedin_url from '(?i)linkedin[.]com/in/([^/?# ]+)')) slug,
      p.icp_score,p.scorer_version,p.last_engaged_at,p.enrichment_data#>>'{invite_refused,last_at}' refused_at
    FROM public.outreach_prospects p JOIN campaigns c ON c.id=p.campaign_id
    WHERE p.trigger_type IN ('engaged_post','content_engagement') AND p.trigger_confidence>=3
      AND p.stage='enriched' AND p.blacklisted IS FALSE AND p.country IS NOT NULL
      AND p.connection_sent_at IS NULL AND p.connected_at IS NULL AND p.last_dm_sent_at IS NULL
      AND p.skip_state IS NULL AND p.icp_score>=6
      AND (p.preferred_channel IS NULL OR p.preferred_channel='linkedin')
      AND p.scorer_version IN (SELECT generate_series(7,greatest(7,v_rubric))::text)
      AND (p.enrichment_data->>'lane' IS DISTINCT FROM 'own_post_engager' OR p.enrichment_data->>'signal_note_final' IS NOT NULL)
      AND p.recycled_at IS NULL AND p.last_reply_at IS NULL AND coalesce(p.reply_count,0)=0
      AND coalesce(p.dm_count,0)=0 AND p.call_booked_at IS NULL AND NOT coalesce(p.needs_manual_reply,false)
      AND NOT coalesce(p.hypertarget_reserved,false) AND (p.next_touch_after IS NULL OR p.next_touch_after<=now())
  ), message_ids AS MATERIALIZED (
    SELECT DISTINCT prospect_id FROM public.outreach_messages
  ), contacted AS MATERIALIZED (
    SELECT p.id,nullif(p.linkedin_profile_id,'') pid,
      lower(substring(p.linkedin_url from '(?i)linkedin[.]com/in/([^/?# ]+)')) slug
    FROM public.outreach_prospects p LEFT JOIN message_ids m ON m.prospect_id=p.id
    WHERE p.connection_sent_at IS NOT NULL OR p.connected_at IS NOT NULL OR p.last_dm_sent_at IS NOT NULL
      OR p.last_reply_at IS NOT NULL OR p.recycled_at IS NOT NULL OR coalesce(p.reply_count,0)>0
      OR coalesce(p.dm_count,0)>0 OR p.call_booked_at IS NOT NULL OR m.prospect_id IS NOT NULL
  ), contacted_ids AS MATERIALIZED (SELECT id FROM contacted),
  contacted_pids AS MATERIALIZED (SELECT DISTINCT pid FROM contacted WHERE pid IS NOT NULL),
  contacted_slugs AS MATERIALIZED (SELECT DISTINCT slug FROM contacted WHERE slug IS NOT NULL)
  -- 20261212_03: hashed NOT IN probes instead of LEFT JOIN anti-joins. The planner ran the pid and slug anti-joins as
  -- nested loops over 14k-row CTEs per candidate (~1 s). The sets hold no NULLs, and a NULL key keeps the row as before.
  SELECT c.* FROM candidate c
  WHERE c.id NOT IN (SELECT ids.id FROM contacted_ids ids)
    AND (nullif(c.linkedin_profile_id,'') IS NULL OR nullif(c.linkedin_profile_id,'') NOT IN (SELECT pids.pid FROM contacted_pids pids))
    AND (c.slug IS NULL OR c.slug NOT IN (SELECT slugs.slug FROM contacted_slugs slugs))
 LOOP
  BEGIN refused:=r.refused_at::timestamptz;
  EXCEPTION WHEN invalid_datetime_format OR datetime_field_overflow THEN CONTINUE; END;
  IF refused>=now()-make_interval(hours=>v_hold) THEN CONTINUE; END IF;
  v_pool:=v_pool+1;
  IF public.ivan_outreach_eligibility(r.id) IS NOT TRUE THEN v_held:=v_held+1; CONTINUE; END IF;
  v_legacy_ready:=v_legacy_ready+1;
  IF r.icp_score>=7 AND r.scorer_version=v_rubric::text THEN
    v_ready:=v_ready+1;
    v_qualified:=v_qualified+1;
    v_ready_ids:=array_append(v_ready_ids,r.id);
  END IF;
  IF r.icp_score>=7 AND r.last_engaged_at>=now()-interval '14 days' AND r.last_engaged_at<=now() THEN v_fresh:=v_fresh+1; END IF;
  IF r.last_engaged_at IS NULL THEN v_unknown:=v_unknown+1; END IF;
 END LOOP;
 SELECT count(*) FILTER(WHERE p.created_at>=now()-interval '7 days' AND p.icp_score>=6 AND p.blacklisted IS FALSE),
        count(*) FILTER(WHERE p.created_at>=now()-interval '7 days' AND p.icp_score>=7 AND p.scorer_version=v_rubric::text AND p.blacklisted IS FALSE),
        count(*) FILTER(WHERE p.connection_sent_at>=now()-interval '7 days' AND p.recycled_at IS NULL)
 INTO v_created,v_created7,v_sent
 FROM public.outreach_prospects p JOIN public.outreach_campaigns c ON c.id=p.campaign_id
 WHERE c.client_id IS NULL AND c.is_active IS TRUE AND c.archived IS FALSE
   AND p.trigger_type IN ('engaged_post','content_engagement') AND p.trigger_confidence>=3
   AND (p.created_at>=now()-interval '7 days' OR p.connection_sent_at>=now()-interval '7 days');
 IF to_regclass('public.anna_invites') IS NOT NULL THEN
   SELECT count(*) INTO v_anna_sent FROM public.anna_invites WHERE invited_at >= now() - interval '7 days';
 END IF;
 IF to_regclass('public.leah_invites') IS NOT NULL THEN
   SELECT count(*) INTO v_leah_sent FROM public.leah_invites WHERE invited_at >= now() - interval '7 days';
 END IF;
 v_sent_3seat := coalesce(v_sent,0) + coalesce(v_anna_sent,0) + coalesce(v_leah_sent,0);
 RETURN jsonb_build_object(
  'ready_count',v_ready,
  'legacy_floor_ready_count',v_legacy_ready,
  'pool_before_delivery_checks',v_pool,
  'held_by_delivery_check',v_held,
  'qualified_current_ready',v_qualified,
  'qualified_current_ids',to_jsonb(v_ready_ids),
  'ready_ids',to_jsonb(v_ready_ids),
  'fresh_dated_14d',v_fresh,
  'unknown_engagement_age',v_unknown,
  'sender_floor_created_7d',v_created,
  'qualified_created_7d',v_created7,
  'warm_invites_7d',v_sent,
  'warm_invites_3seat_7d',v_sent_3seat,
  'consumption_basis','ivan_anna_leah_3seat_warm_invites_7d',
  'checked_at',now(),
  'daily_cap',v_cap,
  'daily_target_3seat',v_daily_target,
  'reserve_days',v_reserve_days,
  'reserve_target',v_reserve_target,
  'needs_replenishment',v_ready<v_reserve_target OR v_created7<v_sent_3seat,
  'production_basis','v21_current_rubric_7plus_created_cohort',
  'readiness_basis','untouched_v21_7plus_sender_engage_pool_passing_ivan_outreach_eligibility',
  'rubric_version',v_rubric);
END $function$

;
