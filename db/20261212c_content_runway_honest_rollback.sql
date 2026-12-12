-- Undo of db/20261212c_content_runway_honest.sql: the function as db/313 shipped it (fixed target of 5, every seat counted).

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

