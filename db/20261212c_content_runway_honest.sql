-- 2026-12-12 c · Content runway: each lane's own weekly cadence, and only that seat's own posts.
-- Ivan 2026-12-12: "we are posting three times a week for SwishDM so I don't know why it appears like
-- there is 5 out of 5."
-- Before: every lane was measured against a fixed 5, and the SwishDM count took in the second seat's
-- posts (taxonomy.seat, never on the client board) as if they were the main seat's.
-- Now: the target is content_plan_config.posts_per_week where the lane has a row, else the lane's own
-- default below. SwishDM has no plan row on purpose (a row would switch the planner on for it), so its
-- 3 lives here. A post of another seat is left out of every count of the lane and reported on its own
-- (other_seat_next_week, other_seat_label). On a client lane, next week counts only posts on the
-- client's board.
-- Undo: db/20261212c_content_runway_honest_rollback.sql

CREATE OR REPLACE FUNCTION public.content_runway_live_v1()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET statement_timeout TO '10s'
AS $function$
DECLARE
  v_today date := (now() AT TIME ZONE 'Europe/Warsaw')::date;
  v_mon date := date_trunc('week', v_today::timestamp)::date;
  v_next_mon date := v_mon + 7;
  v_next_sun date := v_mon + 13;
  v_lanes jsonb;
  v_lm_total int := 0;
BEGIN
  PERFORM public.anna_assert_operator();

  WITH lane_defaults(lane, label, default_wk, sort_ord) AS (
    VALUES ('ivan', 'Ivan', 5, 1), ('risedtc', 'Rise', 5, 2), ('swishdm', 'SwishDM', 3, 3)
  ),
  active_lanes AS (
    SELECT ld.lane, ld.label, ld.sort_ord,
           CASE WHEN cfg.posts_per_week > 0 THEN cfg.posts_per_week ELSE ld.default_wk END AS target_wk
    FROM lane_defaults ld
    LEFT JOIN public.content_plan_config cfg ON cfg.account = ld.lane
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
      nullif(taxonomy->>'seat', '') AS seat,
      created_at
    FROM public.carousel_drafts
    WHERE status IN ('review', 'approved', 'scheduled', 'published', 'posted')
      AND coalesce(client_id, 'ivan') <> 'arch'
  ),
  own AS (
    SELECT * FROM drafts WHERE lane IS NOT NULL AND (seat IS NULL OR seat = lane)
  ),
  draft_agg AS (
    SELECT
      lane,
      count(*) FILTER (WHERE status = 'review' AND coalesce(board_visible, false) = false AND created_at >= now() - interval '14 days')::int AS review_waiting,
      count(*) FILTER (WHERE status = 'review' AND coalesce(board_visible, false) = true)::int AS on_board_review,
      count(*) FILTER (WHERE status IN ('scheduled', 'published', 'posted') AND sched_day >= v_mon AND sched_day < v_next_mon)::int AS this_week,
      count(*) FILTER (WHERE status IN ('scheduled', 'approved', 'review') AND sched_day >= v_next_mon AND sched_day <= v_next_sun
                         AND (lane = 'ivan' OR coalesce(board_visible, false)))::int AS next_week,
      max(sched_day) FILTER (WHERE status IN ('scheduled', 'approved') AND sched_day >= v_today) AS runway_until,
      count(*) FILTER (WHERE status IN ('review', 'approved') AND scheduled_at IS NULL AND NOT is_lm)::int AS undated_posts,
      count(*) FILTER (WHERE status IN ('review', 'approved') AND scheduled_at IS NULL AND is_lm)::int AS undated_lm_promos
    FROM own
    GROUP BY lane
  ),
  other_agg AS (
    SELECT
      lane,
      count(*) FILTER (WHERE status IN ('scheduled', 'approved', 'review') AND sched_day >= v_next_mon AND sched_day <= v_next_sun)::int AS other_next_week,
      min(CASE seat WHEN 'swishdm_zeke' THEN 'Zeke' ELSE initcap(regexp_replace(seat, '^.*_', '')) END) AS other_label
    FROM drafts
    WHERE lane IS NOT NULL AND seat IS NOT NULL AND seat <> lane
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
      'lm_waiting', coalesce(la.lm_waiting, 0),
      'other_seat_next_week', coalesce(oa.other_next_week, 0),
      'other_seat_label', oa.other_label
    ) ORDER BY al.sort_ord), '[]'::jsonb),
    coalesce(sum(coalesce(la.lm_waiting, 0)), 0)::int
  INTO v_lanes, v_lm_total
  FROM active_lanes al
  LEFT JOIN draft_agg da ON da.lane = al.lane
  LEFT JOIN other_agg oa ON oa.lane = al.lane
  LEFT JOIN lm_agg la ON la.lane = al.lane;

  RETURN jsonb_build_object(
    'generated_at', now(),
    'today_warsaw', v_today,
    'lanes', v_lanes,
    'lm_waiting_total', v_lm_total
  );
END;
$function$;
