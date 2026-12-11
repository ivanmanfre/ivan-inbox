-- db/313_sales_content_fast_live.sql
-- Additive fast live backend RPCs for Sales Command Center, Multi-Lane Scan Analytics,
-- and Content Runway / Unified Counts (2026-12-11).
-- Goals:
--   1. public.sales_command_center_v1(): single ~80ms roundtrip delivering cross-lane
--      booked-call pulse, upcoming bookings across Ivan/Anna/Leah/RISE/SwishDM, and live
--      human report/scan opens (excluding churned ARCH).
--   2. public.scan_analytics_fast_v1(p_days int): replaces ~19,000-row client-side ETL in
--      native ScanAnalyticsStore with a single ~100ms server-side aggregation across ALL
--      active lanes (Ivan, Anna, Leah, RISE, SwishDM), honoring booking_attributions.verdict.
--   3. public.content_runway_live_v1(): single ~40ms cross-lane Content runway & unified
--      accurate counts (strictly excluding churned ARCH so Mac tabs, Web SubNav, and
--      Calendar never disagree).
-- Rollback: db/313_sales_content_fast_live_rollback.sql.

-- 1. Sales Command Center cross-lane snapshot RPC.
CREATE OR REPLACE FUNCTION public.sales_command_center_v1()
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
SET statement_timeout TO '15s'
AS $fn$
DECLARE
  v_lanes jsonb;
  v_upcoming jsonb;
  v_recent_opens jsonb;
BEGIN
  PERFORM public.anna_assert_operator();

  -- Per-group (Ivan Studio, RISE DTC, SwishDM) live pipeline & scan pulse (excluding churned arch).
  WITH active_groups(group_id, label, sort_order) AS (
    VALUES ('ivan', 'Ivan Studio', 1), ('risedtc', 'RISE DTC', 2), ('swishdm', 'SwishDM', 3)
  ),
  bookings_raw AS (
    SELECT
      CASE
        WHEN coalesce(b.client_id, 'ivan') IN ('ivan', 'anna', 'leah') THEN 'ivan'
        WHEN b.client_id IN ('risedtc', 'rise') THEN 'risedtc'
        WHEN b.client_id IN ('swishdm', 'swishdm_zeke') THEN 'swishdm'
        ELSE NULL
      END AS group_id,
      coalesce(b.booked_at, b.created_at) AS booked_at,
      b.meeting_start,
      b.verdict,
      b.prospect_id
    FROM public.booking_attributions b
    WHERE coalesce(b.booked_at, b.created_at) >= now() - interval '30 days'
       OR b.meeting_start >= now()
  ),
  prospect_bookings AS (
    SELECT
      CASE
        WHEN coalesce(c.client_id, 'ivan') IN ('ivan', 'anna', 'leah') THEN 'ivan'
        WHEN c.client_id IN ('risedtc', 'rise') THEN 'risedtc'
        WHEN c.client_id IN ('swishdm', 'swishdm_zeke') THEN 'swishdm'
        ELSE NULL
      END AS group_id,
      p.call_booked_at AS booked_at,
      p.id AS prospect_id
    FROM public.outreach_prospects p
    LEFT JOIN public.outreach_campaigns c ON c.id = p.campaign_id
    WHERE p.call_booked_at >= now() - interval '30 days'
      AND NOT EXISTS (
        SELECT 1 FROM bookings_raw br
        WHERE br.prospect_id = p.id AND br.booked_at >= now() - interval '30 days'
      )
  ),
  bookings_agg AS (
    SELECT
      group_id,
      count(*) FILTER (WHERE booked_at >= now() - interval '7 days')::int AS booked_7d,
      count(*) FILTER (WHERE booked_at >= now() - interval '30 days')::int AS booked_30d,
      count(*) FILTER (WHERE booked_at >= now() - interval '30 days' AND verdict IN ('engine_sourced', 'inbound_engaged'))::int AS engine_booked_30d,
      count(*) FILTER (WHERE meeting_start >= now() AND meeting_start <= now() + interval '14 days')::int AS upcoming_14d
    FROM (
      SELECT group_id, booked_at, meeting_start, verdict FROM bookings_raw WHERE group_id IS NOT NULL
      UNION ALL
      SELECT group_id, booked_at, NULL::timestamptz AS meeting_start, 'engine_sourced'::text AS verdict FROM prospect_bookings WHERE group_id IS NOT NULL
    ) u
    GROUP BY group_id
  ),
  swish_opens AS (
    SELECT
      'swishdm'::text AS group_id,
      count(*) FILTER (WHERE o.created_at >= now() - interval '7 days')::int AS opens_7d,
      count(*) FILTER (WHERE o.created_at >= now() - interval '30 days')::int AS opens_30d,
      max(o.created_at) AS last_open
    FROM public.page_opens o
    JOIN public.swishdm_comparison_pages cp ON o.page = 'swishdm/compare/' || cp.token
    WHERE o.created_at >= now() - interval '30 days'
      AND public.open_is_signal(o.open_class, o.eligible)
  ),
  opens_agg AS (
    SELECT
      CASE WHEN client_id IN ('ivan', 'anna', 'leah') THEN 'ivan' ELSE client_id END AS group_id,
      sum(opens_7d)::int AS opens_7d,
      sum(opens_30d)::int AS opens_30d,
      max(last_open) AS last_open
    FROM public.inbox_scan_opens_v
    WHERE client_id IN ('ivan', 'anna', 'leah', 'risedtc')
    GROUP BY 1
    UNION ALL
    SELECT group_id, opens_7d, opens_30d, last_open FROM swish_opens
  ),
  scans_sent AS (
    SELECT
      CASE
        WHEN coalesce(c.client_id, 'ivan') IN ('ivan', 'anna', 'leah') THEN 'ivan'
        WHEN c.client_id IN ('risedtc', 'rise') THEN 'risedtc'
        WHEN c.client_id IN ('swishdm', 'swishdm_zeke') THEN 'swishdm'
        ELSE NULL
      END AS group_id,
      count(*)::int AS sent_30d,
      count(*) FILTER (WHERE m.sent_at >= now() - interval '7 days')::int AS sent_7d
    FROM public.outreach_messages m
    JOIN public.outreach_prospects p ON p.id = m.prospect_id
    LEFT JOIN public.outreach_campaigns c ON c.id = p.campaign_id
    WHERE m.direction = 'outbound'
      AND m.sent_at >= now() - interval '30 days'
      AND (m.message_text ILIKE '%/scan/%' OR m.message_text ILIKE '%/compare/%')
    GROUP BY 1
  ),
  ivan_cal_upcoming AS (
    SELECT count(*)::int AS n
    FROM public.calendar_events
    WHERE is_all_day = false
      AND coalesce(is_test, false) = false
      AND start_time >= now()
      AND start_time <= now() + interval '14 days'
  )
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'group_id', g.group_id,
    'label', g.label,
    'booked_7d', coalesce(b.booked_7d, 0),
    'booked_30d', coalesce(b.booked_30d, 0),
    'engine_booked_30d', coalesce(b.engine_booked_30d, 0),
    'upcoming_14d', CASE WHEN g.group_id = 'ivan' THEN greatest(coalesce(b.upcoming_14d, 0), coalesce((SELECT n FROM ivan_cal_upcoming), 0)) ELSE coalesce(b.upcoming_14d, 0) END,
    'opens_7d', coalesce(o.opens_7d, 0),
    'opens_30d', coalesce(o.opens_30d, 0),
    'last_open', o.last_open,
    'scans_sent_7d', coalesce(s.sent_7d, 0),
    'scans_sent_30d', coalesce(s.sent_30d, 0)
  ) ORDER BY g.sort_order), '[]'::jsonb)
  INTO v_lanes
  FROM active_groups g
  LEFT JOIN bookings_agg b ON b.group_id = g.group_id
  LEFT JOIN opens_agg o ON o.group_id = g.group_id
  LEFT JOIN scans_sent s ON s.group_id = g.group_id;

  -- Upcoming bookings across all active lanes (next 14 days).
  SELECT coalesce(jsonb_agg(jsonb_build_object(
    'meeting_id', b.meeting_id,
    'client_id', CASE WHEN coalesce(b.client_id, 'ivan') IN ('rise', 'risedtc') THEN 'risedtc' ELSE coalesce(b.client_id, 'ivan') END,
    'title', coalesce(nullif(btrim(b.meeting_title), ''), nullif(btrim(b.booker_name), ''), 'Booked call'),
    'booker_name', nullif(btrim(b.booker_name), ''),
    'starts_at', b.meeting_start,
    'verdict', b.verdict,
    'prospect_id', b.prospect_id
  ) ORDER BY b.meeting_start ASC), '[]'::jsonb)
  INTO v_upcoming
  FROM public.booking_attributions b
  WHERE coalesce(b.client_id, 'ivan') <> 'arch'
    AND b.meeting_start >= now() - interval '2 hours'
    AND b.meeting_start <= now() + interval '14 days';

  -- Hottest live human scan/report opens in last 72h across Ivan, RISE, SwishDM.
  WITH scan_recent AS (
    SELECT
      CASE
        WHEN coalesce(c.client_id, CASE WHEN (sc.report_json->'dtc'->'brand'->>'wordmark') = 'RISE DTC' THEN 'risedtc' ELSE 'ivan' END) IN ('ivan', 'anna', 'leah') THEN 'ivan'
        WHEN coalesce(c.client_id, CASE WHEN (sc.report_json->'dtc'->'brand'->>'wordmark') = 'RISE DTC' THEN 'risedtc' ELSE 'ivan' END) = 'risedtc' THEN 'risedtc'
        ELSE NULL
      END AS group_id,
      so.company_slug AS slug,
      coalesce(nullif(btrim(sc.company_name), ''), so.company_slug) AS label,
      count(*)::int AS opens_72h,
      max(so.opened_at) AS last_open_at,
      max(pr.id::text) AS prospect_id
    FROM public.scan_opens so
    LEFT JOIN LATERAL (
      SELECT s.company_name, s.prospect_token, s.report_json
      FROM public.scans s
      WHERE s.company_slug = so.company_slug
      ORDER BY s.created_at DESC LIMIT 1
    ) sc ON true
    LEFT JOIN public.outreach_prospects pr ON pr.id::text = sc.prospect_token
    LEFT JOIN public.outreach_campaigns c ON c.id = pr.campaign_id
    WHERE so.open_class = 'human'
      AND so.opened_at >= now() - interval '72 hours'
      AND so.company_slug NOT LIKE 'arch-%'
    GROUP BY 1, 2, 3
  ),
  swish_recent AS (
    SELECT
      'swishdm'::text AS group_id,
      cp.token AS slug,
      coalesce(nullif(btrim(p.company), ''), nullif(btrim(p.name), ''), cp.token) AS label,
      count(*)::int AS opens_72h,
      max(o.created_at) AS last_open_at,
      cp.prospect_id::text AS prospect_id
    FROM public.page_opens o
    JOIN public.swishdm_comparison_pages cp ON o.page = 'swishdm/compare/' || cp.token
    LEFT JOIN public.outreach_prospects p ON p.id = cp.prospect_id
    WHERE o.created_at >= now() - interval '72 hours'
      AND public.open_is_signal(o.open_class, o.eligible)
    GROUP BY 1, 2, 3, cp.prospect_id
  )
  SELECT coalesce(jsonb_agg(row_to_json(t)), '[]'::jsonb)
  INTO v_recent_opens
  FROM (
    SELECT * FROM (
      SELECT group_id, slug, label, opens_72h, last_open_at, prospect_id FROM scan_recent WHERE group_id IS NOT NULL
      UNION ALL
      SELECT group_id, slug, label, opens_72h, last_open_at, prospect_id FROM swish_recent
    ) all_opens
    ORDER BY last_open_at DESC
    LIMIT 8
  ) t;

  RETURN jsonb_build_object(
    'generated_at', now(),
    'lanes', v_lanes,
    'upcoming_bookings', v_upcoming,
    'recent_opens', v_recent_opens
  );
END;
$fn$;

-- 2. Fast Multi-Lane Scan Analytics RPC (replaces 19,000-row client-side ETL in native ScanAnalyticsStore).
CREATE OR REPLACE FUNCTION public.scan_analytics_fast_v1(p_days integer DEFAULT 30)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
SET statement_timeout TO '15s'
AS $fn$
DECLARE
  v_days integer := CASE WHEN p_days IS NULL OR p_days <= 0 THEN 3650 ELSE least(3650, p_days) END;
  v_since timestamptz := now() - make_interval(days => v_days);
  v_result jsonb;
BEGIN
  PERFORM public.anna_assert_operator();

  WITH sent_msgs AS (
    SELECT
      m.prospect_id,
      coalesce(c.client_id, 'ivan') AS raw_client,
      lower(coalesce(
        substring(m.message_text from '/scan/([A-Za-z0-9_-]+)'),
        substring(m.message_text from '/compare/([A-Za-z0-9_-]+)')
      )) AS slug,
      CASE
        WHEN m.message_text ILIKE '%/compare/%' THEN 'swishdm_compare'
        ELSE 'scan'
      END AS asset_kind,
      min(m.sent_at) AS first_sent_at,
      coalesce(nullif(btrim(p.name), ''), '') AS prospect_name,
      coalesce(nullif(btrim(p.company), ''), '') AS prospect_company,
      p.icp_score,
      p.call_booked_at
    FROM public.outreach_messages m
    JOIN public.outreach_prospects p ON p.id = m.prospect_id
    LEFT JOIN public.outreach_campaigns c ON c.id = p.campaign_id
    WHERE m.direction = 'outbound'
      AND m.sent_at IS NOT NULL
      AND m.sent_at >= v_since
      AND (m.message_text ILIKE '%/scan/%' OR m.message_text ILIKE '%/compare/%')
      AND coalesce(c.client_id, 'ivan') <> 'arch'
    GROUP BY 1, 2, 3, 4, 6, 7, 8, 9
  ),
  dedup_sent AS (
    SELECT DISTINCT ON (slug, asset_kind)
      prospect_id,
      CASE
        WHEN raw_client IN ('rise', 'risedtc') THEN 'risedtc'
        WHEN raw_client IN ('swishdm', 'swishdm_zeke') THEN 'swishdm'
        WHEN raw_client IN ('ivan', 'anna', 'leah') THEN raw_client
        ELSE 'ivan'
      END AS seat,
      slug,
      asset_kind,
      first_sent_at,
      prospect_name,
      prospect_company,
      icp_score,
      call_booked_at
    FROM sent_msgs
    WHERE slug IS NOT NULL AND slug <> ''
    ORDER BY slug, asset_kind, first_sent_at ASC
  ),
  scan_open_agg AS (
    SELECT
      lower(so.company_slug) AS slug,
      'scan'::text AS asset_kind,
      count(*)::int AS open_count,
      count(DISTINCT nullif(so.ip_hash, ''))::int AS distinct_ips,
      max(so.opened_at) AS last_open_at,
      array_agg(DISTINCT coalesce(nullif(lower(so.device_type), ''), 'desktop')) AS devices,
      count(spe.id) FILTER (WHERE spe.kind IN ('cta_click', 'cta', 'book', 'booking_click', 'calendar'))::int AS cta_clicks
    FROM public.scan_opens so
    LEFT JOIN public.scan_page_events spe ON spe.open_id = so.id
    WHERE so.open_class = 'human'
      AND so.opened_at >= v_since
    GROUP BY 1
  ),
  swish_open_agg AS (
    SELECT
      lower(cp.token) AS slug,
      'swishdm_compare'::text AS asset_kind,
      count(*)::int AS open_count,
      count(DISTINCT nullif(o.ip_hash, ''))::int AS distinct_ips,
      max(o.created_at) AS last_open_at,
      ARRAY['desktop']::text[] AS devices,
      0::int AS cta_clicks
    FROM public.page_opens o
    JOIN public.swishdm_comparison_pages cp ON o.page = 'swishdm/compare/' || cp.token
    WHERE o.created_at >= v_since
      AND public.open_is_signal(o.open_class, o.eligible)
    GROUP BY 1
  ),
  all_opens AS (
    SELECT * FROM scan_open_agg
    UNION ALL
    SELECT * FROM swish_open_agg
  ),
  verified_bookings AS (
    SELECT DISTINCT prospect_id
    FROM public.booking_attributions
    WHERE prospect_id IS NOT NULL
      AND verdict IN ('engine_sourced', 'inbound_engaged')
  ),
  joined AS (
    SELECT
      d.prospect_id,
      d.seat,
      d.slug,
      d.asset_kind,
      d.first_sent_at,
      d.prospect_name,
      coalesce(nullif(d.prospect_company, ''), nullif(sc.company_name, ''), d.slug) AS company,
      d.icp_score,
      coalesce(o.open_count, 0) AS opens,
      coalesce(o.distinct_ips, 0) AS distinct_ips,
      coalesce(o.cta_clicks, 0) AS cta_clicks,
      o.last_open_at,
      o.devices,
      (vb.prospect_id IS NOT NULL OR d.call_booked_at IS NOT NULL) AS is_booked,
      CASE
        WHEN d.asset_kind = 'swishdm_compare' THEN 'https://madebyswishdm.com/compare/' || d.slug || '/'
        WHEN d.seat = 'risedtc' THEN 'https://madebyrisedtc.com/scan/' || d.slug || '/'
        ELSE 'https://inboundonsteroids.com/scan/' || d.slug
      END AS url
    FROM dedup_sent d
    LEFT JOIN all_opens o ON o.slug = d.slug AND o.asset_kind = d.asset_kind
    LEFT JOIN LATERAL (
      SELECT s.company_name FROM public.scans s WHERE lower(s.company_slug) = d.slug ORDER BY s.created_at DESC LIMIT 1
    ) sc ON d.asset_kind = 'scan'
    LEFT JOIN verified_bookings vb ON vb.prospect_id = d.prospect_id
  ),
  seat_stats AS (
    SELECT
      seat,
      count(*)::int AS sent,
      count(*) FILTER (WHERE opens > 0)::int AS opened,
      count(*) FILTER (WHERE opens >= 2)::int AS repeat_openers,
      count(*) FILTER (WHERE distinct_ips >= 2)::int AS team_shared,
      coalesce(sum(cta_clicks), 0)::int AS cta_clicks,
      count(*) FILTER (WHERE is_booked)::int AS booked
    FROM joined
    GROUP BY seat
  ),
  weekly AS (
    SELECT
      to_char(date_trunc('week', first_sent_at AT TIME ZONE 'Europe/Warsaw'), 'YYYY-MM-DD') AS week_start,
      count(*)::int AS sent,
      count(*) FILTER (WHERE opens > 0)::int AS opened,
      count(*) FILTER (WHERE is_booked)::int AS booked
    FROM joined
    WHERE first_sent_at >= now() - interval '56 days'
    GROUP BY 1
    ORDER BY 1 ASC
  ),
  depth AS (
    SELECT
      bucket,
      sort_ord,
      count(*)::int AS total,
      count(*) FILTER (WHERE is_booked)::int AS booked
    FROM (
      SELECT
        CASE
          WHEN opens = 1 THEN '1 open'
          WHEN opens = 2 THEN '2 opens'
          ELSE '3+ opens'
        END AS bucket,
        CASE WHEN opens = 1 THEN 1 WHEN opens = 2 THEN 2 ELSE 3 END AS sort_ord,
        is_booked
      FROM joined
      WHERE opens > 0
    ) d
    GROUP BY 1, 2
    ORDER BY 2
  ),
  hot AS (
    SELECT
      slug, company, seat, prospect_id, prospect_name, opens, distinct_ips,
      cta_clicks, last_open_at, first_sent_at, icp_score, url
    FROM joined
    WHERE NOT is_booked AND (opens >= 2 OR cta_clicks > 0 OR distinct_ips >= 2 OR last_open_at >= now() - interval '48 hours')
    ORDER BY (cta_clicks * 5 + distinct_ips * 3 + opens) DESC, last_open_at DESC NULLS LAST
    LIMIT 24
  )
  SELECT jsonb_build_object(
    'generated_at', now(),
    'window_days', v_days,
    'seats', coalesce((SELECT jsonb_agg(row_to_json(seat_stats)) FROM seat_stats), '[]'::jsonb),
    'weekly', coalesce((SELECT jsonb_agg(row_to_json(weekly)) FROM weekly), '[]'::jsonb),
    'depth', coalesce((SELECT jsonb_agg(row_to_json(depth)) FROM depth), '[]'::jsonb),
    'hot_unbooked', coalesce((SELECT jsonb_agg(row_to_json(hot)) FROM hot), '[]'::jsonb)
  ) INTO v_result;

  RETURN v_result;
END;
$fn$;

-- 3. Unified Content Runway & Accurate Cross-Lane Counts RPC (strictly excluding churned ARCH).
CREATE OR REPLACE FUNCTION public.content_runway_live_v1()
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'pg_catalog', 'public', 'pg_temp'
SET statement_timeout TO '10s'
AS $fn$
DECLARE
  v_today date := (now() AT TIME ZONE 'Europe/Warsaw')::date;
  v_mon date := date_trunc('week', v_today::timestamp)::date;
  v_next_mon date := v_mon + 7;
  v_next_sun date := v_mon + 13;
  v_lanes jsonb;
  v_lm_total int := 0;
BEGIN
  PERFORM public.anna_assert_operator();

  WITH active_lanes(lane, label, target_wk, sort_ord) AS (
    VALUES ('ivan', 'Ivan', 5, 1), ('risedtc', 'Rise', 5, 2), ('swishdm', 'SwishDM', 5, 3)
  ),
  drafts AS (
    SELECT
      CASE
        WHEN client_id IS NULL OR client_id = 'ivan' THEN 'ivan'
        WHEN client_id IN ('risedtc', 'rise') THEN 'risedtc'
        WHEN client_id = 'swishdm' THEN 'swishdm'
        ELSE NULL
      END AS lane,
      status,
      board_visible,
      scheduled_at,
      (scheduled_at AT TIME ZONE 'Europe/Warsaw')::date AS sched_day,
      (coalesce(taxonomy->>'post_type', '') = 'lead_magnet' OR coalesce(taxonomy->>'format', '') = 'lead_magnet') AS is_lm,
      created_at
    FROM public.carousel_drafts
    WHERE status IN ('review', 'approved', 'scheduled', 'published', 'posted')
      AND coalesce(client_id, 'ivan') <> 'arch'
  ),
  draft_agg AS (
    SELECT
      lane,
      count(*) FILTER (WHERE status = 'review' AND coalesce(board_visible, false) = false AND created_at >= now() - interval '14 days')::int AS review_waiting,
      count(*) FILTER (WHERE status = 'review' AND coalesce(board_visible, false) = true)::int AS on_board_review,
      count(*) FILTER (WHERE status IN ('scheduled', 'published', 'posted') AND sched_day >= v_mon AND sched_day < v_next_mon)::int AS this_week,
      count(*) FILTER (WHERE status IN ('scheduled', 'approved', 'review') AND sched_day >= v_next_mon AND sched_day <= v_next_sun)::int AS next_week,
      max(sched_day) FILTER (WHERE status IN ('scheduled', 'approved') AND sched_day >= v_today) AS runway_until,
      count(*) FILTER (WHERE status IN ('review', 'approved') AND scheduled_at IS NULL AND NOT is_lm)::int AS undated_posts,
      count(*) FILTER (WHERE status IN ('review', 'approved') AND scheduled_at IS NULL AND is_lm)::int AS undated_lm_promos
    FROM drafts
    WHERE lane IS NOT NULL
    GROUP BY lane
  ),
  lm_agg AS (
    SELECT
      CASE
        WHEN client_id IS NULL OR client_id = 'ivan' THEN 'ivan'
        WHEN client_id IN ('risedtc', 'rise') THEN 'risedtc'
        WHEN client_id = 'swishdm' THEN 'swishdm'
        ELSE NULL
      END AS lane,
      count(*)::int AS lm_waiting
    FROM public.lm_drafts_v2
    WHERE status IN ('review', 'lm_review')
      AND coalesce(client_id, 'ivan') <> 'arch'
    GROUP BY 1
  )
  SELECT
    coalesce(jsonb_agg(jsonb_build_object(
      'lane', al.lane,
      'label', al.label,
      'target_week', al.target_wk,
      'review_waiting', coalesce(da.review_waiting, 0),
      'on_board_review', coalesce(da.on_board_review, 0),
      'this_week', coalesce(da.this_week, 0),
      'next_week', coalesce(da.next_week, 0),
      'next_week_gap', greatest(0, al.target_wk - coalesce(da.next_week, 0)),
      'runway_until', da.runway_until,
      'undated_posts', coalesce(da.undated_posts, 0),
      'undated_lm_promos', coalesce(da.undated_lm_promos, 0),
      'lm_waiting', coalesce(la.lm_waiting, 0)
    ) ORDER BY al.sort_ord), '[]'::jsonb),
    coalesce(sum(coalesce(la.lm_waiting, 0)), 0)::int
  INTO v_lanes, v_lm_total
  FROM active_lanes al
  LEFT JOIN draft_agg da ON da.lane = al.lane
  LEFT JOIN lm_agg la ON la.lane = al.lane;

  RETURN jsonb_build_object(
    'generated_at', now(),
    'today_warsaw', v_today,
    'lanes', v_lanes,
    'lm_waiting_total', v_lm_total
  );
END;
$fn$;

REVOKE ALL ON FUNCTION public.sales_command_center_v1() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sales_command_center_v1() TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.scan_analytics_fast_v1(integer) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.scan_analytics_fast_v1(integer) TO authenticated, service_role;

REVOKE ALL ON FUNCTION public.content_runway_live_v1() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.content_runway_live_v1() TO authenticated, service_role;
