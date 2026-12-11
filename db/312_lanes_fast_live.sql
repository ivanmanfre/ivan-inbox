-- db/312_lanes_fast_live.sql
-- Additive performance & live-telemetry layer for the Lanes command center (2026-12-11).
-- Goals:
--   1. Eliminate full-table scans on outreach_prospects (90k+ rows) when reading recent sends,
--      acceptance cohorts, and ready supply via non-blocking CONCURRENTLY partial indexes.
--   2. Cache the four slow read-only aggregates (ready_summary, seat_activity, replacement,
--      interest_perf) in public.lanes_heavy_cache_v1 refreshed every 3 minutes by pg_cron so
--      Lanes never hits PostgREST's 8s statement_timeout and never downloads 10,000 rows into
--      the browser.
--   3. Provide two operator-guarded RPCs:
--      - public.lanes_live_bundle_v1(p_fresh boolean DEFAULT false): single-roundtrip snapshot
--        returning LIVE monitor/counters/budgets/pauses/ramps/studio overviews + cached heavy slots.
--      - public.lanes_live_tick_v1(): ultra-light live delta tick (~40ms) for 20-30s heartbeat
--        and Realtime-triggered updates.
-- Rollback: db/312_lanes_fast_live_rollback.sql.
-- Note: CREATE INDEX CONCURRENTLY statements must run outside a transaction block.

-- 1. Partial indexes for fast recent-send, ready-stock, and scored-inflow scans.
CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_outreach_prospects_conn_sent_at
  ON public.outreach_prospects (connection_sent_at DESC)
  WHERE connection_sent_at IS NOT NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_outreach_prospects_ready_scan
  ON public.outreach_prospects (campaign_id, stage)
  WHERE blacklisted = false AND connected_at IS NULL AND connection_sent_at IS NULL;

CREATE INDEX CONCURRENTLY IF NOT EXISTS idx_outreach_prospects_scored_at
  ON public.outreach_prospects (scored_at DESC)
  WHERE scored_at IS NOT NULL AND blacklisted = false;

-- 2. Dedicated cache table for slow Lanes aggregates.
CREATE TABLE IF NOT EXISTS public.lanes_heavy_cache_v1 (
  slot text PRIMARY KEY CHECK (slot IN ('ready_summary', 'seat_activity', 'replacement', 'interest_perf')),
  payload jsonb NOT NULL,
  generated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.lanes_heavy_cache_v1 ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.lanes_heavy_cache_v1 FROM PUBLIC, anon, authenticated;
GRANT SELECT ON public.lanes_heavy_cache_v1 TO authenticated;
GRANT ALL ON public.lanes_heavy_cache_v1 TO service_role;

DROP POLICY IF EXISTS lanes_heavy_cache_v1_read ON public.lanes_heavy_cache_v1;
CREATE POLICY lanes_heavy_cache_v1_read
  ON public.lanes_heavy_cache_v1
  FOR SELECT TO authenticated
  USING (
    EXISTS (
      SELECT 1 FROM public.outreach_agent_accounts a
      WHERE a.client_id = 'ivan' AND auth.uid() = ANY(a.operator_ids)
    )
  );

-- 3. Server-side ready-stock summary matching src/d/lanes/glance/ready.ts rules exactly,
--    without streaming up to 10,000 prospect rows over HTTP to the browser.
CREATE OR REPLACE FUNCTION public.lanes_compute_ready_summary_v1()
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
SET statement_timeout TO '25s'
AS $fn$
DECLARE
  v_sat_ny boolean := (to_char(now() AT TIME ZONE 'America/New_York', 'Dy') = 'Sat');
  v_pv_on boolean := false;
  v_hold_h integer := 20;
  v_ivan_snap jsonb;
  v_rise_snap jsonb;
  v_swish_snap jsonb;
  v_rubric text;
  v_ivan_ids uuid[];
  v_lanes jsonb := '[]'::jsonb;
  v_rise_count integer := 0;
  v_swish_count integer := 0;
  v_swish_awaiting integer := 0;
  v_rise_camp uuid := '6549db14-3bdf-4462-a7ee-c97d762bb2cb';
  v_swish_camp uuid;
  v_ivan_rows jsonb;
BEGIN
  SELECT coalesce((SELECT trim(both '"' from value) = 'true' FROM public.integration_config WHERE key = 'profile_view_send_enabled'), false),
         greatest(1, coalesce((SELECT nullif(trim(both '"' from value), '')::int FROM public.integration_config WHERE key = 'invite_refused_hold_hours'), 20))
    INTO v_pv_on, v_hold_h;

  v_ivan_snap := public.ivan_supply_snapshot();
  v_rise_snap := public.rise_supply_snapshot();
  v_swish_snap := public.swishdm_supply_snapshot();

  v_rubric := v_ivan_snap->>'rubric_version';
  v_rise_count := greatest(0, coalesce((v_rise_snap->>'ready_count')::int, 0));
  v_swish_count := greatest(0, coalesce((v_swish_snap->>'sendable_invites')::int, 0));
  v_swish_awaiting := greatest(0, coalesce((v_swish_snap->>'awaiting_release')::int, 0));

  SELECT id INTO v_swish_camp
    FROM public.outreach_campaigns
   WHERE client_id = 'swishdm' AND is_active IS TRUE AND coalesce(archived, false) IS FALSE
   ORDER BY created_at ASC LIMIT 1;

  -- Ivan's qualified IDs: warm engagers from ivan_supply_snapshot + content_signal/profile_view passing eligibility.
  WITH base_ids AS (
    SELECT (x)::uuid AS id FROM jsonb_array_elements_text(coalesce(v_ivan_snap->'qualified_current_ids', '[]'::jsonb)) x
    UNION
    SELECT p.id
      FROM public.outreach_prospects p
      JOIN public.outreach_campaigns c ON c.id = p.campaign_id
     WHERE c.client_id IS NULL AND c.is_active IS TRUE AND coalesce(c.archived, false) IS FALSE
       AND p.stage = 'enriched' AND p.trigger_type IN ('content_signal', 'profile_view')
       AND coalesce(p.blacklisted, false) IS FALSE AND p.skip_state IS NULL
       AND p.connection_sent_at IS NULL AND p.connected_at IS NULL AND p.last_dm_sent_at IS NULL
       AND p.icp_score >= 7 AND p.scorer_version = v_rubric
       AND public.ivan_outreach_eligibility(p.id) IS TRUE
  ),
  ivan_grouped AS (
    SELECT
      p.source_lane AS lane,
      count(*)::int AS n,
      (array_agg(p.campaign_id ORDER BY p.campaign_id))[1] AS campaign_id
    FROM public.inbox_interest_prospects_v p
    JOIN base_ids b ON b.id = p.id
    WHERE p.client_id = 'ivan'
      AND p.source_lane IN ('own_post_engager', 'competitor_engager', 'profile_view', 'content_signal')
      AND p.country IS NOT NULL
      AND p.skip_state IS NULL AND p.skip_reason IS NULL
      AND coalesce(p.hypertarget_reserved, false) IS FALSE
      AND p.call_booked_at IS NULL AND coalesce(p.needs_manual_reply, false) IS FALSE
      AND p.last_reply_at IS NULL AND coalesce(p.reply_count, 0) = 0 AND coalesce(p.dm_count, 0) = 0
      AND p.enrichment_data->>'lang_hold' IS NULL AND p.enrichment_data->>'copy_hold' IS NULL
      AND (p.next_touch_after IS NULL OR p.next_touch_after <= now())
    GROUP BY p.source_lane
  )
  SELECT coalesce(jsonb_agg(
    jsonb_build_object(
      'seat', 'ivan',
      'lane', g.lane,
      'label', CASE g.lane
        WHEN 'own_post_engager' THEN 'Warm engagers'
        WHEN 'competitor_engager' THEN 'Competitor / anchor engagers'
        WHEN 'profile_view' THEN 'Profile views'
        WHEN 'content_signal' THEN 'Content interest'
        ELSE g.lane END,
      'n', g.n,
      'capped', false,
      'campaignId', g.campaign_id,
      'off', CASE
        WHEN v_sat_ny AND g.lane <> 'profile_view' THEN 'Saturday: profile views only'
        WHEN g.lane = 'profile_view' AND NOT v_pv_on THEN 'switched off'
        ELSE NULL END,
      'candidate', false
    ) ORDER BY g.n DESC
  ), '[]'::jsonb)
  INTO v_ivan_rows
  FROM ivan_grouped g;

  v_lanes := v_ivan_rows;

  -- RISE canonical verified ready stock (competitor_engager)
  v_lanes := v_lanes || jsonb_build_array(
    jsonb_build_object(
      'seat', 'risedtc',
      'lane', 'competitor_engager',
      'label', 'Competitor / anchor engagers',
      'n', v_rise_count,
      'capped', false,
      'campaignId', v_rise_camp,
      'off', CASE WHEN v_sat_ny THEN 'Saturday: profile views only' ELSE NULL END,
      'candidate', false
    )
  );

  -- SwishDM canonical verified ready stock (approved unsent noted invites)
  v_lanes := v_lanes || jsonb_build_array(
    jsonb_build_object(
      'seat', 'swishdm',
      'lane', 'competitor_engager',
      'label', 'Competitor / anchor engagers',
      'n', v_swish_count,
      'capped', false,
      'campaignId', v_swish_camp,
      'off', NULL,
      'candidate', false
    )
  );

  RETURN jsonb_build_object(
    'saturdayNy', v_sat_ny,
    'lanes', v_lanes,
    'meta', jsonb_build_object(
      'swishdm_awaiting_release', v_swish_awaiting,
      'rise_inflow_48h', v_rise_snap->'inflow_per_day_48h',
      'rise_needs_replenishment', v_rise_snap->'needs_replenishment',
      'ivan_needs_replenishment', v_ivan_snap->'needs_replenishment'
    ),
    'as_of', now()
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.lanes_compute_ready_summary_v1() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lanes_compute_ready_summary_v1() TO service_role;

-- 4. Resilient cache refresher (per-slot exception isolation so one slow slot never breaks others).
CREATE OR REPLACE FUNCTION public.lanes_refresh_heavy_cache_v1(p_slots text[] DEFAULT ARRAY['ready_summary', 'seat_activity', 'replacement', 'interest_perf'])
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
SET statement_timeout TO '30s'
AS $fn$
DECLARE
  v_res jsonb := '{}'::jsonb;
  v_val jsonb;
  v_now timestamptz := statement_timestamp();
BEGIN
  IF 'ready_summary' = ANY(p_slots) THEN
    BEGIN
      v_val := public.lanes_compute_ready_summary_v1();
      INSERT INTO public.lanes_heavy_cache_v1 (slot, payload, generated_at)
      VALUES ('ready_summary', v_val, v_now)
      ON CONFLICT (slot) DO UPDATE SET payload = excluded.payload, generated_at = excluded.generated_at;
      v_res := v_res || jsonb_build_object('ready_summary', 'ok');
    EXCEPTION WHEN OTHERS THEN
      v_res := v_res || jsonb_build_object('ready_summary', SQLERRM);
    END;
  END IF;

  IF 'seat_activity' = ANY(p_slots) THEN
    BEGIN
      PERFORM set_config('request.jwt.claim.role', 'service_role', true);
      PERFORM set_config('request.jwt.claims', '{"role":"service_role"}', true);
      SELECT coalesce(jsonb_agg(to_jsonb(a)), '[]'::jsonb) INTO v_val
        FROM public.operator_menu_seat_activity() a;
      INSERT INTO public.lanes_heavy_cache_v1 (slot, payload, generated_at)
      VALUES ('seat_activity', v_val, v_now)
      ON CONFLICT (slot) DO UPDATE SET payload = excluded.payload, generated_at = excluded.generated_at;
      v_res := v_res || jsonb_build_object('seat_activity', 'ok');
    EXCEPTION WHEN OTHERS THEN
      v_res := v_res || jsonb_build_object('seat_activity', SQLERRM);
    END;
  END IF;

  IF 'replacement' = ANY(p_slots) THEN
    BEGIN
      SELECT coalesce(jsonb_agg(to_jsonb(r)), '[]'::jsonb) INTO v_val
        FROM public.inbox_interest_replacement_v r;
      INSERT INTO public.lanes_heavy_cache_v1 (slot, payload, generated_at)
      VALUES ('replacement', v_val, v_now)
      ON CONFLICT (slot) DO UPDATE SET payload = excluded.payload, generated_at = excluded.generated_at;
      v_res := v_res || jsonb_build_object('replacement', 'ok');
    EXCEPTION WHEN OTHERS THEN
      v_res := v_res || jsonb_build_object('replacement', SQLERRM);
    END;
  END IF;

  IF 'interest_perf' = ANY(p_slots) THEN
    BEGIN
      SELECT coalesce(jsonb_agg(to_jsonb(p)), '[]'::jsonb) INTO v_val
        FROM public.inbox_interest_perf_v p;
      INSERT INTO public.lanes_heavy_cache_v1 (slot, payload, generated_at)
      VALUES ('interest_perf', v_val, v_now)
      ON CONFLICT (slot) DO UPDATE SET payload = excluded.payload, generated_at = excluded.generated_at;
      v_res := v_res || jsonb_build_object('interest_perf', 'ok');
    EXCEPTION WHEN OTHERS THEN
      v_res := v_res || jsonb_build_object('interest_perf', SQLERRM);
    END;
  END IF;

  RETURN jsonb_build_object('generated_at', v_now, 'slots', v_res);
END;
$fn$;

REVOKE ALL ON FUNCTION public.lanes_refresh_heavy_cache_v1(text[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lanes_refresh_heavy_cache_v1(text[]) TO service_role;

-- 5. Single-roundtrip Lanes live bundle RPC (<400ms, trimmed payload).
CREATE OR REPLACE FUNCTION public.lanes_live_bundle_v1(p_fresh boolean DEFAULT false)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $fn$
DECLARE
  v_cc jsonb;
  v_counters jsonb;
  v_budgets jsonb;
  v_pauses jsonb;
  v_ramps jsonb;
  v_gov jsonb;
  v_outcomes jsonb;
  v_outcomes_at timestamptz;
  v_inbound jsonb;
  v_anna_raw jsonb;
  v_leah_raw jsonb;
  v_anna jsonb;
  v_leah jsonb;
  v_heavy jsonb := '{}'::jsonb;
  v_today date := (now() AT TIME ZONE 'UTC')::date;
  v_daily_cut text := to_char((now() AT TIME ZONE 'Europe/Warsaw')::date - 16, 'YYYY-MM-DD');
  v_ramp_keys text[];
  r record;
BEGIN
  PERFORM public.anna_assert_operator();

  -- LIVE: campaign_control operator snapshot, trimmed to what Lanes renders (16d daily + __all__ rows + top recurrence)
  BEGIN
    SELECT payload INTO v_cc FROM public.campaign_control_latest_v WHERE kind = 'operator' LIMIT 1;
    IF v_cc IS NULL THEN
      SELECT payload INTO v_cc FROM public.campaign_control_snapshots WHERE kind = 'operator' ORDER BY generated_at DESC LIMIT 1;
    END IF;
    IF v_cc IS NOT NULL THEN
      IF jsonb_typeof(v_cc#>'{ranges,rows}') = 'array' THEN
        v_cc := jsonb_set(v_cc, '{ranges,rows}', (
          SELECT coalesce(jsonb_agg(x - 'rule_changes'), '[]'::jsonb)
          FROM jsonb_array_elements(v_cc#>'{ranges,rows}') x
          WHERE x->>'source_lane' = '__all__'
        ));
      END IF;
      IF jsonb_typeof(v_cc#>'{ranges,daily}') = 'array' THEN
        v_cc := jsonb_set(v_cc, '{ranges,daily}', (
          SELECT coalesce(jsonb_agg(x), '[]'::jsonb)
          FROM jsonb_array_elements(v_cc#>'{ranges,daily}') x
          WHERE (x->>'day') >= v_daily_cut
        ));
      END IF;
      IF jsonb_typeof(v_cc#>'{recurrence,items}') = 'array' THEN
        v_cc := jsonb_set(v_cc, '{recurrence,items}', (
          SELECT coalesce(jsonb_agg(x), '[]'::jsonb)
          FROM jsonb_array_elements(v_cc#>'{recurrence,items}') x
          WHERE coalesce((x->'rank'->>'daily_pick')::boolean, false) IS TRUE
        ));
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN v_cc := NULL;
  END;

  -- LIVE: today's UTC linkedin_daily_actions
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'seat', seat, 'action_type', action_type, 'count', count, 'daily_limit', daily_limit
  )), '[]'::jsonb)
    INTO v_counters
    FROM public.linkedin_daily_actions
   WHERE date = v_today;

  -- LIVE: weekly invite budgets
  BEGIN
    v_budgets := coalesce(public.operator_seat_invite_budgets()->'seats', '[]'::jsonb);
  EXCEPTION WHEN OTHERS THEN v_budgets := '[]'::jsonb;
  END;

  -- LIVE: pause keys
  SELECT coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
    INTO v_pauses
    FROM public.integration_config
   WHERE key IN (
     'ivan_conn_422_pause_until', 'risedtc_conn_422_pause_until', 'arch_conn_send_pause_until',
     'swishdm_invite_pause_until', 'swishdm_zeke_invite_pause_until', 'conn_send_pause_until',
     'swishdm_dm_pause_until', 'swishdm_inmail_pause_until', 'swishdm_zeke_dm_pause_until'
   ) AND value IS NOT NULL AND value <> '';

  -- LIVE: ramp keys referenced by cc03 clients
  IF v_cc IS NOT NULL AND jsonb_typeof(v_cc->'clients') = 'array' THEN
    SELECT array_agg(DISTINCT (c->'invitation'->'capacity'->'ramp'->>'key'))
      INTO v_ramp_keys
      FROM jsonb_array_elements(v_cc->'clients') c
     WHERE nullif(c->'invitation'->'capacity'->'ramp'->>'key', '') IS NOT NULL;
  END IF;
  IF v_ramp_keys IS NOT NULL AND cardinality(v_ramp_keys) > 0 THEN
    SELECT coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
      INTO v_ramps
      FROM public.integration_config
     WHERE key = ANY(v_ramp_keys);
  ELSE
    v_ramps := '{}'::jsonb;
  END IF;

  -- LIVE: governor
  BEGIN
    SELECT coalesce(jsonb_agg(to_jsonb(g)), '[]'::jsonb) INTO v_gov FROM public.inbox_governor() g;
  EXCEPTION WHEN OTHERS THEN v_gov := '[]'::jsonb;
  END;

  -- LIVE: outcomes (prefer r3 cache if fresh, else live view)
  BEGIN
    SELECT payload, generated_at INTO v_outcomes, v_outcomes_at
      FROM public.inbox_phone_lanes_cache_r3
     WHERE slot = 'outcomes' AND NOT p_fresh AND generated_at >= now() - interval '20 minutes';
    IF v_outcomes IS NULL THEN
      SELECT coalesce(jsonb_agg(to_jsonb(o)), '[]'::jsonb) INTO v_outcomes FROM public.inbox_outcomes_v o;
      v_outcomes_at := now();
    END IF;
  EXCEPTION WHEN OTHERS THEN v_outcomes := NULL;
  END;

  -- LIVE: compact inbound 7d summary
  BEGIN
    SELECT coalesce(jsonb_agg(to_jsonb(i)), '[]'::jsonb) INTO v_inbound FROM public.inbox_inbound_v i;
  EXCEPTION WHEN OTHERS THEN v_inbound := NULL;
  END;

  -- LIVE: studio seats (scalar summary only; full 100-row events read on studio detail)
  BEGIN
    v_anna_raw := public.anna_lane_status();
    v_anna := jsonb_build_object(
      'enabled', v_anna_raw->'enabled', 'pause_reason', v_anna_raw->'pause_reason',
      'daily_cap', v_anna_raw->'daily_cap', 'sent_today', v_anna_raw->'sent_today',
      'pending', v_anna_raw->'pending', 'accepted', v_anna_raw->'accepted',
      'replied', v_anna_raw->'replied', 'queued', v_anna_raw->'queued',
      'last_sync_at', v_anna_raw->'last_sync_at'
    );
  EXCEPTION WHEN OTHERS THEN v_anna := NULL; END;

  BEGIN
    v_leah_raw := public.leah_lane_status();
    v_leah := jsonb_build_object(
      'enabled', v_leah_raw->'enabled', 'pause_reason', v_leah_raw->'pause_reason',
      'daily_cap', v_leah_raw->'daily_cap', 'sent_today', v_leah_raw->'sent_today',
      'pending', v_leah_raw->'pending', 'accepted', v_leah_raw->'accepted',
      'replied', v_leah_raw->'replied', 'queued', v_leah_raw->'queued',
      'last_sync_at', v_leah_raw->'last_sync_at'
    );
  EXCEPTION WHEN OTHERS THEN v_leah := NULL; END;

  -- FAST-CACHED heavy slots (refreshed every 3 min by pg_cron; instant <2ms read)
  FOR r IN SELECT slot, payload, generated_at FROM public.lanes_heavy_cache_v1 LOOP
    v_heavy := v_heavy || jsonb_build_object(
      r.slot, jsonb_build_object('value', r.payload, 'generated_at', r.generated_at, 'from_cache', true)
    );
  END LOOP;

  RETURN jsonb_build_object(
    'server_now', now(),
    'cc', v_cc,
    'counters', v_counters,
    'budgets', v_budgets,
    'pauses', v_pauses,
    'ramps', v_ramps,
    'gov', v_gov,
    'outcomes', jsonb_build_object('value', v_outcomes, 'generated_at', v_outcomes_at),
    'inbound', v_inbound,
    'anna', v_anna,
    'leah', v_leah,
    'heavy', v_heavy
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.lanes_live_bundle_v1(boolean) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lanes_live_bundle_v1(boolean) TO authenticated, service_role;

-- 6. Ultra-fast live delta tick (~150ms, ~3KB when cc unchanged) for 25s heartbeat & Realtime refreshes.
DROP FUNCTION IF EXISTS public.lanes_live_tick_v1();
CREATE OR REPLACE FUNCTION public.lanes_live_tick_v1(p_cc_generated_at text DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $fn$
DECLARE
  v_cc jsonb := NULL;
  v_cc_gen text;
  v_cc_unchanged boolean := false;
  v_counters jsonb;
  v_budgets jsonb;
  v_pauses jsonb;
  v_anna_raw jsonb;
  v_leah_raw jsonb;
  v_anna jsonb;
  v_leah jsonb;
  v_today date := (now() AT TIME ZONE 'UTC')::date;
  v_daily_cut text := to_char((now() AT TIME ZONE 'Europe/Warsaw')::date - 16, 'YYYY-MM-DD');
BEGIN
  PERFORM public.anna_assert_operator();

  BEGIN
    SELECT generated_at::text INTO v_cc_gen FROM public.campaign_control_latest_v WHERE kind = 'operator' LIMIT 1;
    IF p_cc_generated_at IS NOT NULL AND v_cc_gen IS NOT NULL AND v_cc_gen = p_cc_generated_at THEN
      v_cc_unchanged := true;
    ELSE
      SELECT payload INTO v_cc FROM public.campaign_control_latest_v WHERE kind = 'operator' LIMIT 1;
      IF v_cc IS NOT NULL THEN
        IF jsonb_typeof(v_cc#>'{ranges,rows}') = 'array' THEN
          v_cc := jsonb_set(v_cc, '{ranges,rows}', (
            SELECT coalesce(jsonb_agg(x - 'rule_changes'), '[]'::jsonb)
            FROM jsonb_array_elements(v_cc#>'{ranges,rows}') x
            WHERE x->>'source_lane' = '__all__'
          ));
        END IF;
        IF jsonb_typeof(v_cc#>'{ranges,daily}') = 'array' THEN
          v_cc := jsonb_set(v_cc, '{ranges,daily}', (
            SELECT coalesce(jsonb_agg(x), '[]'::jsonb)
            FROM jsonb_array_elements(v_cc#>'{ranges,daily}') x
            WHERE (x->>'day') >= v_daily_cut
          ));
        END IF;
        IF jsonb_typeof(v_cc#>'{recurrence,items}') = 'array' THEN
          v_cc := jsonb_set(v_cc, '{recurrence,items}', (
            SELECT coalesce(jsonb_agg(x), '[]'::jsonb)
            FROM jsonb_array_elements(v_cc#>'{recurrence,items}') x
            WHERE coalesce((x->'rank'->>'daily_pick')::boolean, false) IS TRUE
          ));
        END IF;
      END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN v_cc := NULL;
  END;

  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'seat', seat, 'action_type', action_type, 'count', count, 'daily_limit', daily_limit
  )), '[]'::jsonb)
    INTO v_counters
    FROM public.linkedin_daily_actions
   WHERE date = v_today;

  BEGIN v_budgets := coalesce(public.operator_seat_invite_budgets()->'seats', '[]'::jsonb); EXCEPTION WHEN OTHERS THEN v_budgets := '[]'::jsonb; END;

  SELECT coalesce(jsonb_object_agg(key, value), '{}'::jsonb)
    INTO v_pauses
    FROM public.integration_config
   WHERE key IN (
     'ivan_conn_422_pause_until', 'risedtc_conn_422_pause_until', 'arch_conn_send_pause_until',
     'swishdm_invite_pause_until', 'swishdm_zeke_invite_pause_until', 'conn_send_pause_until',
     'swishdm_dm_pause_until', 'swishdm_inmail_pause_until', 'swishdm_zeke_dm_pause_until'
   ) AND value IS NOT NULL AND value <> '';

  BEGIN
    v_anna_raw := public.anna_lane_status();
    v_anna := jsonb_build_object(
      'enabled', v_anna_raw->'enabled', 'pause_reason', v_anna_raw->'pause_reason',
      'daily_cap', v_anna_raw->'daily_cap', 'sent_today', v_anna_raw->'sent_today',
      'pending', v_anna_raw->'pending', 'accepted', v_anna_raw->'accepted',
      'replied', v_anna_raw->'replied', 'queued', v_anna_raw->'queued',
      'last_sync_at', v_anna_raw->'last_sync_at'
    );
  EXCEPTION WHEN OTHERS THEN v_anna := NULL; END;

  BEGIN
    v_leah_raw := public.leah_lane_status();
    v_leah := jsonb_build_object(
      'enabled', v_leah_raw->'enabled', 'pause_reason', v_leah_raw->'pause_reason',
      'daily_cap', v_leah_raw->'daily_cap', 'sent_today', v_leah_raw->'sent_today',
      'pending', v_leah_raw->'pending', 'accepted', v_leah_raw->'accepted',
      'replied', v_leah_raw->'replied', 'queued', v_leah_raw->'queued',
      'last_sync_at', v_leah_raw->'last_sync_at'
    );
  EXCEPTION WHEN OTHERS THEN v_leah := NULL; END;

  RETURN jsonb_build_object(
    'server_now', now(),
    'cc_generated_at', v_cc_gen,
    'cc_unchanged', v_cc_unchanged,
    'cc', v_cc,
    'counters', v_counters,
    'budgets', v_budgets,
    'pauses', v_pauses,
    'anna', v_anna,
    'leah', v_leah
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.lanes_live_tick_v1(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lanes_live_tick_v1(text) TO authenticated, service_role;

-- 7. Seed the cache immediately and schedule a 3-minute pg_cron refresh.
SELECT public.lanes_refresh_heavy_cache_v1();

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'lanes-heavy-cache-v1';
SELECT cron.schedule('lanes-heavy-cache-v1', '*/3 * * * *', $$SELECT public.lanes_refresh_heavy_cache_v1();$$);

NOTIFY pgrst, 'reload schema';
