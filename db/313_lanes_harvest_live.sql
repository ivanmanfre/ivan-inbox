-- db/313_lanes_harvest_live.sql
-- Live harvesting telemetry & collapsible harvest/collected-leads log RPCs for Lanes (2026-12-11).
-- Goals:
--   1. public.lanes_harvest_status_v1(): ultra-fast (<30ms, ~1KB) per-client live harvesting
--      signal (active spinner, burst mode, feeding-live state even when ready=0, 24h qualified).
--   2. public.lanes_harvest_logs_v1(p_client, p_limit): lazy-loaded on panel expand; returns
--      recent harvest runs + recently collected/qualified leads with anchor/source & stage.
--   3. Embed `harvest` inside lanes_live_bundle_v1 and lanes_live_tick_v1 so the live
--      harvesting indicator updates automatically on every tick with zero extra roundtrips.
-- Rollback: db/313_lanes_harvest_live_rollback.sql.

-- 1. Fast per-client live harvesting summary (used inside bundle, tick, and logs RPCs).
CREATE OR REPLACE FUNCTION public.lanes_harvest_status_v1()
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $fn$
DECLARE
  v_now timestamptz := now();

  -- 24h scored / qualified counts per client (uses idx_outreach_prospects_scored_at)
  v_ivan_qual int := 0; v_ivan_scan int := 0; v_ivan_last_lead timestamptz;
  v_swish_qual int := 0; v_swish_scan int := 0; v_swish_last_lead timestamptz;
  v_rise_qual int := 0; v_rise_scan int := 0; v_rise_last_lead timestamptz;

  -- SwishDM
  v_swish_run_started timestamptz;
  v_swish_run_mode text;
  v_swish_last_run timestamptz;
  v_swish_pending int := 0;
  v_swish_burst boolean := false;

  -- RISE
  v_rise_lease_owner text;
  v_rise_lease_until timestamptz;
  v_rise_fb_started timestamptz;
  v_rise_fb_last timestamptz;
  v_rise_direct_last timestamptz;
  v_rise_ev_last timestamptz;
  v_rise_burst boolean := false;
  v_rise_active boolean := false;
  v_rise_started timestamptz;
  v_rise_label text;

  -- Ivan
  v_ivan_topic_started timestamptz;
  v_ivan_topic_last timestamptz;
  v_ivan_actor_started timestamptz;
  v_ivan_actor_purpose text;
  v_ivan_actor_last timestamptz;
  v_ivan_state_at timestamptz;
  v_ivan_active boolean := false;
  v_ivan_started timestamptz;
  v_ivan_label text;
BEGIN
  -- 24h scored / qualified summary across all 3 clients in ONE index scan.
  SELECT
    coalesce(count(*) FILTER (WHERE cid = 'ivan' AND icp >= 7), 0),
    coalesce(count(*) FILTER (WHERE cid = 'ivan'), 0),
    max(scored_at) FILTER (WHERE cid = 'ivan' AND icp >= 7),
    coalesce(count(*) FILTER (WHERE cid = 'swishdm' AND icp >= 7), 0),
    coalesce(count(*) FILTER (WHERE cid = 'swishdm'), 0),
    max(scored_at) FILTER (WHERE cid = 'swishdm' AND icp >= 7),
    coalesce(count(*) FILTER (WHERE cid = 'risedtc' AND icp >= 7), 0),
    coalesce(count(*) FILTER (WHERE cid = 'risedtc'), 0),
    max(scored_at) FILTER (WHERE cid = 'risedtc' AND icp >= 7)
  INTO
    v_ivan_qual, v_ivan_scan, v_ivan_last_lead,
    v_swish_qual, v_swish_scan, v_swish_last_lead,
    v_rise_qual, v_rise_scan, v_rise_last_lead
  FROM (
    SELECT coalesce(c.client_id, 'ivan') AS cid, coalesce(p.icp_score, 0) AS icp, p.scored_at
    FROM public.outreach_prospects p
    JOIN public.outreach_campaigns c ON c.id = p.campaign_id
    WHERE p.scored_at >= v_now - interval '24 hours'
      AND coalesce(p.blacklisted, false) IS FALSE
      AND coalesce(c.client_id, 'ivan') IN ('ivan', 'swishdm', 'risedtc')
  ) q;

  -- SwishDM live signals
  BEGIN
    SELECT started_at, mode
      INTO v_swish_run_started, v_swish_run_mode
      FROM public.swishdm_harvest_runs
     WHERE finished_at IS NULL AND started_at >= v_now - interval '2 hours'
     ORDER BY started_at DESC LIMIT 1;

    SELECT max(coalesce(finished_at, started_at))
      INTO v_swish_last_run
      FROM public.swishdm_harvest_runs
     WHERE started_at >= v_now - interval '7 days';

    SELECT count(*)::int INTO v_swish_pending FROM public.swishdm_harvest_pending;

    SELECT coalesce(nullif(trim(both '"' from value), '')::int, 0) >= 80
      INTO v_swish_burst
      FROM public.integration_config
     WHERE key = 'swishdm_harvest_anchors_per_run';
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  -- RISE live signals
  BEGIN
    SELECT lease_owner, lease_until
      INTO v_rise_lease_owner, v_rise_lease_until
      FROM public.rise_supply_state
     LIMIT 1;

    SELECT started_at
      INTO v_rise_fb_started
      FROM public.rise_size_fallback_runs
     WHERE finished_at IS NULL AND started_at >= v_now - interval '2 hours'
     ORDER BY started_at DESC LIMIT 1;

    SELECT max(coalesce(finished_at, started_at))
      INTO v_rise_fb_last
      FROM public.rise_size_fallback_runs
     WHERE started_at >= v_now - interval '7 days';

    SELECT max(created_at)
      INTO v_rise_direct_last
      FROM public.rise_supply_direct_attempts
     WHERE created_at >= v_now - interval '24 hours';

    SELECT max(occurred_at)
      INTO v_rise_ev_last
      FROM public.rise_supply_events
     WHERE occurred_at >= v_now - interval '24 hours'
       AND event_kind IN ('qualified', 'fresh_sent');

    SELECT bool_or(
      (key = 'rise_engager_anchors_per_run' AND coalesce(nullif(trim(both '"' from value), '')::int, 0) >= 80)
      OR (key = 'rise_engager_fc_render_day_max' AND coalesce(nullif(trim(both '"' from value), '')::int, 0) >= 300)
    )
      INTO v_rise_burst
      FROM public.integration_config
     WHERE key IN ('rise_engager_anchors_per_run', 'rise_engager_fc_render_day_max');

    IF v_rise_lease_owner IS NOT NULL AND v_rise_lease_until > v_now THEN
      v_rise_active := true;
      v_rise_started := v_rise_direct_last;
      v_rise_label := 'Harvesting RISE engagers';
    ELSIF v_rise_fb_started IS NOT NULL THEN
      v_rise_active := true;
      v_rise_started := v_rise_fb_started;
      v_rise_label := 'Sizing RISE fallback leads';
    ELSIF v_rise_direct_last IS NOT NULL AND v_rise_direct_last >= v_now - interval '8 minutes' THEN
      v_rise_active := true;
      v_rise_started := v_rise_direct_last;
      v_rise_label := 'Scraping RISE anchors';
    END IF;
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  -- Ivan live signals
  BEGIN
    SELECT started_at
      INTO v_ivan_topic_started
      FROM public.ivan_topic_lane_runs
     WHERE finished_at IS NULL AND started_at >= v_now - interval '2 hours'
     ORDER BY started_at DESC LIMIT 1;

    SELECT max(coalesce(finished_at, started_at))
      INTO v_ivan_topic_last
      FROM public.ivan_topic_lane_runs
     WHERE started_at >= v_now - interval '7 days';

    SELECT created_at, purpose
      INTO v_ivan_actor_started, v_ivan_actor_purpose
      FROM public.ivan_supply_actor_starts
     WHERE settled_at IS NULL AND created_at >= v_now - interval '90 minutes'
     ORDER BY created_at DESC LIMIT 1;

    SELECT max(coalesce(settled_at, created_at))
      INTO v_ivan_actor_last
      FROM public.ivan_supply_actor_starts
     WHERE created_at >= v_now - interval '7 days';

    SELECT updated_at
      INTO v_ivan_state_at
      FROM public.integration_config
     WHERE key = 'ivan_harvest_state_v2';

    IF v_ivan_topic_started IS NOT NULL THEN
      v_ivan_active := true;
      v_ivan_started := v_ivan_topic_started;
      v_ivan_label := 'Harvesting topic engagers';
    ELSIF v_ivan_state_at IS NOT NULL AND v_ivan_state_at >= v_now - interval '12 minutes' THEN
      v_ivan_active := true;
      v_ivan_started := v_ivan_state_at;
      v_ivan_label := 'Harvesting anchor engagers';
    ELSIF v_ivan_actor_started IS NOT NULL THEN
      v_ivan_active := true;
      v_ivan_started := v_ivan_actor_started;
      v_ivan_label := 'Running Apify ' || coalesce(v_ivan_actor_purpose, 'harvest');
    END IF;
  EXCEPTION WHEN OTHERS THEN NULL;
  END;

  RETURN jsonb_build_object(
    'ivan', jsonb_build_object(
      'active', coalesce(v_ivan_active, false),
      'burst', false,
      'feeding', (v_ivan_last_lead IS NOT NULL AND v_ivan_last_lead >= v_now - interval '3 hours'),
      'active_label', v_ivan_label,
      'started_at', v_ivan_started,
      'last_run_at', greatest(v_ivan_topic_last, v_ivan_actor_last, v_ivan_state_at),
      'last_lead_at', v_ivan_last_lead,
      'qualified_24h', v_ivan_qual,
      'scanned_24h', v_ivan_scan,
      'pending_queue', NULL
    ),
    'swishdm', jsonb_build_object(
      'active', (v_swish_run_started IS NOT NULL),
      'burst', coalesce(v_swish_burst, false),
      'feeding', (v_swish_last_lead IS NOT NULL AND v_swish_last_lead >= v_now - interval '3 hours') OR coalesce(v_swish_pending, 0) > 0,
      'active_label', CASE WHEN v_swish_run_started IS NOT NULL
        THEN 'Harvesting SwishDM (' || replace(coalesce(v_swish_run_mode, 'run'), '_', ' ') || ')'
        ELSE NULL END,
      'started_at', v_swish_run_started,
      'last_run_at', v_swish_last_run,
      'last_lead_at', v_swish_last_lead,
      'qualified_24h', v_swish_qual,
      'scanned_24h', v_swish_scan,
      'pending_queue', v_swish_pending
    ),
    'risedtc', jsonb_build_object(
      'active', coalesce(v_rise_active, false),
      'burst', coalesce(v_rise_burst, false),
      'feeding', (
        (v_rise_last_lead IS NOT NULL AND v_rise_last_lead >= v_now - interval '3 hours')
        OR (v_rise_ev_last IS NOT NULL AND v_rise_ev_last >= v_now - interval '3 hours')
        OR (v_rise_direct_last IS NOT NULL AND v_rise_direct_last >= v_now - interval '90 minutes')
      ),
      'active_label', v_rise_label,
      'started_at', v_rise_started,
      'last_run_at', greatest(v_rise_fb_last, v_rise_direct_last, v_rise_ev_last),
      'last_lead_at', greatest(v_rise_last_lead, v_rise_ev_last),
      'qualified_24h', v_rise_qual,
      'scanned_24h', v_rise_scan,
      'pending_queue', NULL
    )
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.lanes_harvest_status_v1() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lanes_harvest_status_v1() TO service_role;

-- 2. Collapsible Harvest Runs + Recently Collected Leads RPC (lazy-loaded on expand).
CREATE OR REPLACE FUNCTION public.lanes_harvest_logs_v1(p_client text, p_limit integer DEFAULT 12)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $fn$
DECLARE
  v_client text := CASE
    WHEN p_client IN ('ivan', 'anna', 'leah') THEN 'ivan'
    WHEN p_client IN ('swishdm', 'swishdm_zeke') THEN 'swishdm'
    WHEN p_client = 'risedtc' THEN 'risedtc'
    ELSE NULL
  END;
  v_lim int := greatest(1, least(coalesce(p_limit, 12), 30));
  v_status jsonb;
  v_runs jsonb := '[]'::jsonb;
  v_leads jsonb := '[]'::jsonb;
BEGIN
  PERFORM public.anna_assert_operator();
  IF v_client IS NULL THEN
    RETURN jsonb_build_object('client', p_client, 'status', NULL, 'runs', '[]'::jsonb, 'leads', '[]'::jsonb);
  END IF;

  v_status := public.lanes_harvest_status_v1()->v_client;

  -- Recent harvest runs per client
  IF v_client = 'swishdm' THEN
    SELECT coalesce(jsonb_agg(r ORDER BY r->>'started_at' DESC), '[]'::jsonb)
      INTO v_runs
      FROM (
        SELECT jsonb_build_object(
          'id', run_id,
          'kind', replace(coalesce(mode, 'harvest'), '_', ' '),
          'started_at', started_at,
          'finished_at', finished_at,
          'running', (finished_at IS NULL AND started_at >= now() - interval '2 hours'),
          'ok', ok,
          'usd', round(coalesce(apify_usd, 0)::numeric, 3),
          'scanned', coalesce((stats->'icp'->>'judged')::int, (stats->'topic'->>'judged')::int, 0),
          'qualified', coalesce((stats->'icp'->>'yes')::int, 0),
          'staged', coalesce((stats->'need'->>'awaiting_release')::int, NULL),
          'detail', concat_ws(' · ',
            CASE WHEN (stats->'topic'->>'new_posts') IS NOT NULL THEN (stats->'topic'->>'new_posts') || ' new posts' END,
            CASE WHEN (stats->'need'->>'sendable') IS NOT NULL THEN (stats->'need'->>'sendable') || ' sendable' END,
            CASE WHEN (stats->'need'->>'awaiting_release') IS NOT NULL THEN (stats->'need'->>'awaiting_release') || ' awaiting release' END
          ),
          'error', error
        ) AS r
        FROM public.swishdm_harvest_runs
        ORDER BY started_at DESC
        LIMIT 10
      ) t;

  ELSIF v_client = 'risedtc' THEN
    WITH direct_buckets AS (
      SELECT
        'direct-' || to_char(date_trunc('hour', created_at), 'YYYYMMDDHH24') || '-' || coalesce(lane, 'engagers') AS id,
        'Anchor scrape (' || coalesce(lane, 'engagers') || ')' AS kind,
        min(created_at) AS started_at,
        CASE WHEN max(created_at) >= now() - interval '8 minutes' THEN NULL ELSE max(created_at) END AS finished_at,
        (max(created_at) >= now() - interval '8 minutes') AS running,
        true AS ok,
        round(coalesce(sum(cost_usd), 0)::numeric, 3) AS usd,
        count(*)::int AS scanned,
        NULL::int AS qualified,
        NULL::int AS staged,
        count(*)::text || ' API calls' AS detail,
        NULL::text AS error
      FROM public.rise_supply_direct_attempts
      WHERE created_at >= now() - interval '48 hours'
      GROUP BY date_trunc('hour', created_at), coalesce(lane, 'engagers')
      ORDER BY min(created_at) DESC
      LIMIT 6
    ),
    fb_runs AS (
      SELECT
        run_id AS id,
        'Size fallback (' || coalesce(mode, 'on') || ')' AS kind,
        started_at,
        finished_at,
        (finished_at IS NULL AND started_at >= now() - interval '2 hours') AS running,
        (finished_at IS NOT NULL) AS ok,
        round(coalesce(usd, 0)::numeric, 3) AS usd,
        coalesce((stats->>'candidates')::int, 0) AS scanned,
        coalesce((stats->>'release')::int, 0) AS qualified,
        coalesce((stats->>'sized')::int, 0) AS staged,
        concat_ws(' · ',
          coalesce((stats->>'sized')::text, '0') || ' sized',
          CASE WHEN coalesce((stats->>'release')::int, 0) > 0 THEN (stats->>'release') || ' released' END,
          CASE WHEN coalesce((stats->>'under_floor')::int, 0) > 0 THEN (stats->>'under_floor') || ' under floor' END
        ) AS detail,
        NULL::text AS error
      FROM public.rise_size_fallback_runs
      ORDER BY started_at DESC
      LIMIT 6
    ),
    combined AS (
      SELECT * FROM direct_buckets
      UNION ALL
      SELECT * FROM fb_runs
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'kind', kind, 'started_at', started_at, 'finished_at', finished_at,
      'running', running, 'ok', ok, 'usd', usd, 'scanned', scanned,
      'qualified', qualified, 'staged', staged, 'detail', detail, 'error', error
    ) ORDER BY running DESC, started_at DESC), '[]'::jsonb)
      INTO v_runs
      FROM (SELECT * FROM combined ORDER BY running DESC, started_at DESC LIMIT 10) c;

  ELSIF v_client = 'ivan' THEN
    WITH topic_runs AS (
      SELECT
        run_id AS id,
        'Topic harvest (' || coalesce(mode, 'cron') || CASE WHEN dry THEN ' · dry' ELSE '' END || ')' AS kind,
        started_at,
        finished_at,
        (finished_at IS NULL AND started_at >= now() - interval '2 hours') AS running,
        ok,
        round(coalesce(usd, 0)::numeric, 3) AS usd,
        coalesce((
          SELECT sum(coalesce((el->>'reactors')::int, 0))::int
          FROM jsonb_array_elements(coalesce(stats->'posts', '[]'::jsonb)) el
        ), 0) AS scanned,
        coalesce((
          SELECT sum(coalesce((el->>'qualified')::int, 0))::int
          FROM jsonb_array_elements(coalesce(stats->'posts', '[]'::jsonb)) el
        ), 0) AS qualified,
        coalesce((
          SELECT sum(coalesce((el->>'inserted')::int, 0))::int
          FROM jsonb_array_elements(coalesce(stats->'posts', '[]'::jsonb)) el
        ), 0) AS staged,
        (
          SELECT string_agg(el->>'author', ', ')
          FROM (
            SELECT el FROM jsonb_array_elements(coalesce(stats->'posts', '[]'::jsonb)) el
            WHERE coalesce((el->>'qualified')::int, 0) > 0
            LIMIT 3
          ) top_a
        ) AS detail,
        error
      FROM public.ivan_topic_lane_runs
      ORDER BY started_at DESC
      LIMIT 6
    ),
    actor_runs AS (
      SELECT
        id,
        'Anchor actor (' || coalesce(purpose, lane, 'harvest') || ')' AS kind,
        created_at AS started_at,
        settled_at AS finished_at,
        (settled_at IS NULL AND created_at >= now() - interval '90 minutes') AS running,
        (settled_at IS NOT NULL) AS ok,
        round(coalesce(actual_usd, 0)::numeric, 3) AS usd,
        NULL::int AS scanned,
        NULL::int AS qualified,
        NULL::int AS staged,
        'Cap $' || round(coalesce(max_usd, 0)::numeric, 2)::text AS detail,
        NULL::text AS error
      FROM public.ivan_supply_actor_starts
      ORDER BY created_at DESC
      LIMIT 4
    ),
    combined AS (
      SELECT * FROM topic_runs
      UNION ALL
      SELECT * FROM actor_runs
    )
    SELECT coalesce(jsonb_agg(jsonb_build_object(
      'id', id, 'kind', kind, 'started_at', started_at, 'finished_at', finished_at,
      'running', running, 'ok', ok, 'usd', usd, 'scanned', scanned,
      'qualified', qualified, 'staged', staged, 'detail', detail, 'error', error
    ) ORDER BY running DESC, started_at DESC), '[]'::jsonb)
      INTO v_runs
      FROM (SELECT * FROM combined ORDER BY running DESC, started_at DESC LIMIT 10) c;
  END IF;

  -- Recently collected & qualified leads for this client (uses idx_outreach_prospects_scored_at).
  SELECT coalesce(jsonb_agg(lead_obj ORDER BY at_ts DESC), '[]'::jsonb)
    INTO v_leads
    FROM (
      SELECT
        p.scored_at AS at_ts,
        jsonb_build_object(
          'id', p.id,
          'name', coalesce(nullif(p.name, ''), 'Unknown lead'),
          'company', p.company,
          'title', coalesce(nullif(p.title, ''), nullif(p.headline, '')),
          'icp_score', p.icp_score,
          'stage', p.stage,
          'source', coalesce(nullif(p.trigger_type, ''), p.enrichment_data->>'source'),
          'anchor', coalesce(
            nullif(p.enrichment_data->>'anchor_name', ''),
            nullif(p.enrichment_data->>'anchor', ''),
            nullif(p.enrichment_data->>'post_author', ''),
            (SELECT ev.anchor FROM public.rise_supply_events ev WHERE v_client = 'risedtc' AND ev.prospect_id = p.id AND ev.anchor IS NOT NULL ORDER BY ev.occurred_at DESC NULLS LAST LIMIT 1)
          ),
          'at', p.scored_at,
          'connection_sent_at', p.connection_sent_at,
          'linkedin_url', p.linkedin_url
        ) AS lead_obj
      FROM public.outreach_prospects p
      JOIN public.outreach_campaigns c ON c.id = p.campaign_id
      WHERE p.scored_at >= now() - interval '72 hours'
        AND coalesce(p.blacklisted, false) IS FALSE
        AND coalesce(c.client_id, 'ivan') = v_client
        AND p.stage NOT IN ('archived', 'disqualified')
        AND coalesce(p.icp_score, 0) >= 7
      ORDER BY p.scored_at DESC
      LIMIT v_lim
    ) l;

  RETURN jsonb_build_object(
    'client', v_client,
    'as_of', now(),
    'status', v_status,
    'runs', v_runs,
    'leads', v_leads
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.lanes_harvest_logs_v1(text, integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.lanes_harvest_logs_v1(text, integer) TO authenticated, service_role;

-- 3. Update lanes_live_bundle_v1 to include live `harvest` status per client.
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
  v_harvest jsonb;
  v_heavy jsonb := '{}'::jsonb;
  v_today date := (now() AT TIME ZONE 'UTC')::date;
  v_daily_cut text := to_char((now() AT TIME ZONE 'Europe/Warsaw')::date - 16, 'YYYY-MM-DD');
  v_ramp_keys text[];
  r record;
BEGIN
  PERFORM public.anna_assert_operator();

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

  BEGIN SELECT coalesce(jsonb_agg(to_jsonb(g)), '[]'::jsonb) INTO v_gov FROM public.inbox_governor() g; EXCEPTION WHEN OTHERS THEN v_gov := '[]'::jsonb; END;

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

  BEGIN SELECT coalesce(jsonb_agg(to_jsonb(i)), '[]'::jsonb) INTO v_inbound FROM public.inbox_inbound_v i; EXCEPTION WHEN OTHERS THEN v_inbound := NULL; END;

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

  BEGIN v_harvest := public.lanes_harvest_status_v1(); EXCEPTION WHEN OTHERS THEN v_harvest := NULL; END;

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
    'harvest', v_harvest,
    'heavy', v_heavy
  );
END;
$fn$;

-- 4. Update lanes_live_tick_v1 to also return live `harvest` status (~1KB).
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
  v_harvest jsonb;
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

  BEGIN v_harvest := public.lanes_harvest_status_v1(); EXCEPTION WHEN OTHERS THEN v_harvest := NULL; END;

  RETURN jsonb_build_object(
    'server_now', now(),
    'cc_generated_at', v_cc_gen,
    'cc_unchanged', v_cc_unchanged,
    'cc', v_cc,
    'counters', v_counters,
    'budgets', v_budgets,
    'pauses', v_pauses,
    'anna', v_anna,
    'leah', v_leah,
    'harvest', v_harvest
  );
END;
$fn$;

NOTIFY pgrst, 'reload schema';
