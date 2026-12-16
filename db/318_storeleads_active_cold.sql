-- Reporting only. Preserve the underlying sender and the shared campaign totals.
begin;
set local lock_timeout='3s';
set local statement_timeout='30s';
do $guard$
begin
  if not exists (select from (select md5(definition) v,md5(pg_get_functiondef('public.lanes_compute_ready_summary_v1()'::regprocedure)) r,
md5(pg_get_functiondef('public.outreach_perf_payload(text,integer)'::regprocedure)) f
from pg_views where schemaname='public' and viewname='inbox_interest_prospects_v') h where (h.v,h.r,h.f)=('1c103f34ff9d07e8ceb30f720cb50e8c','9b39b2da6a5c9726c2c60edfb897b146','c3ec8e04f2d6547f931acefcf4cff9ef')) then
    raise exception 'Unexpected reporting definitions. Check for intervening changes.';
  end if;
end $guard$;
create or replace view public.inbox_interest_prospects_v with (security_invoker=on) as
 SELECT p.id,
    p.campaign_id,
    p.linkedin_url,
    p.linkedin_profile_id,
    p.apollo_id,
    p.name,
    p.headline,
    p.company,
    p.location,
    p.industry,
    p.profile_photo_url,
    p.icp_score,
    p.icp_reasoning,
    p.activity_score,
    p.last_post_date,
    p.last_engagement_date,
    p.post_count_30d,
    p.recent_topics,
    p.stage,
    p.profile_viewed_at,
    p.posts_liked,
    p.posts_commented,
    p.last_engaged_at,
    p.connection_sent_at,
    p.connection_note,
    p.connected_at,
    p.last_dm_sent_at,
    p.dm_count,
    p.last_reply_at,
    p.reply_count,
    p.needs_manual_reply,
    p.next_touch_after,
    p.blacklisted,
    p.notes,
    p.skip_reason,
    p.enrichment_data,
    p.created_at,
    p.updated_at,
    p.seniority,
    p.department,
    p.employee_count,
    p.founded_year,
    p.company_domain,
    p.company_linkedin_url,
    p.email_status,
    p.city,
    p.state,
    p.country,
    p.title,
    p.email,
    p.phone,
    p.annual_revenue,
    p.company_description,
    p.company_keywords,
    p.note_variant,
    p.preferred_channel,
    p.trigger_type,
    p.trigger_detail,
    p.trigger_hook,
    p.trigger_ask,
    p.trigger_source_url,
    p.trigger_confidence,
    p.researched_at,
    p.micro_persona,
    p.messaging_pattern,
    p.research_sources,
    p.skip_state,
    p.skip_state_reason,
    p.skip_state_at,
    p.matched_offer,
    p.offer_angle,
    p.ad_signal,
    p.send_priority,
    p.rescore_attempts,
    p.follower_count,
    p.email_icebreaker,
    p.recent_posts,
    p.email_descriptor,
    p.email_verification,
    p.email_verified_at,
    p.hypertarget_reserved,
    p.scorer_version,
    p.scored_at,
    p.audience_density,
    p.email_campaign_id,
    p.email_loaded_at,
    p.operator_note,
    p.operator_note_at,
    p.connections_count,
    p.liveness_checked_at,
    p.call_booked_at,
    p.recycled_at,
    p.attributed_post_id,
    p.attribution,
    p.attributed_at,
    p.attribution_meta,
    p.booking_variant,
    p.slot_ask,
    p.solved_at,
    COALESCE(c.client_id, 'ivan'::text) AS client_id,
    s.source_lane,
    (e.ed ->> 'copy_vertical'::text) AS copy_vertical
   FROM (((outreach_prospects p
     JOIN outreach_campaigns c ON ((c.id = p.campaign_id)))
     CROSS JOIN LATERAL ( SELECT (p.enrichment_data || '{}'::jsonb) AS ed
         OFFSET 0) e)
     CROSS JOIN LATERAL ( SELECT
                CASE
                    WHEN (COALESCE(c.client_id, 'ivan'::text) = 'ivan'::text) THEN
                    CASE
                        WHEN ((p.trigger_type = 'profile_view'::text) OR ((e.ed ->> 'source'::text) = 'profile_view'::text)) THEN 'profile_view'::text
                        WHEN (p.trigger_type = 'content_signal'::text) THEN 'content_signal'::text
                        WHEN (p.trigger_type = ANY (ARRAY['engaged_post'::text, 'content_engagement'::text])) THEN
                        CASE
                            WHEN (((e.ed ->> 'lane'::text) = 'own_post_engager'::text) OR ((e.ed ->> 'source_kind'::text) = 'own_post_engager'::text) OR ((e.ed ->> 'source'::text) = 'own_post_engager'::text)) THEN 'own_post_engager'::text
                            ELSE 'competitor_engager'::text
                        END
                        ELSE NULL::text
                    END
                    WHEN c.client_id IN ('risedtc','swishdm')
                      AND e.ed #>> '{store_signal,fallback}' = 'founder_v1'
                    THEN 'storeleads_active_cold'::text
                    WHEN (c.client_id = 'risedtc'::text) THEN
                    CASE
                        WHEN ((e.ed ->> 'source'::text) = 'profile_view'::text) THEN 'profile_view'::text
                        WHEN (((e.ed ->> 'source'::text) = 'rise_warm_engager'::text) AND ((e.ed ->> 'engagement_kind'::text) = ANY (ARRAY['reaction'::text, 'comment'::text])) AND (NULLIF((e.ed ->> 'post_id'::text), ''::text) IS NOT NULL) AND (NULLIF((e.ed ->> 'anchor'::text), ''::text) IS NOT NULL)) THEN 'competitor_engager'::text
                        WHEN ((e.ed ->> 'source'::text) ~~ 'competitor_engager_%'::text) THEN 'competitor_engager'::text
                        ELSE NULL::text
                    END
                    WHEN (c.client_id = 'arch'::text) THEN
                    CASE
                        WHEN ((e.ed ->> 'source_kind'::text) = 'profile_view_warm'::text) THEN 'profile_view'::text
                        WHEN ((e.ed ->> 'source_kind'::text) = 'own_post_engager'::text) THEN 'own_post_engager'::text
                        WHEN ((e.ed ->> 'source_kind'::text) = ANY (ARRAY['competitor_post_engager'::text, 'pilot_anchor_post_engager'::text])) THEN 'competitor_engager'::text
                        WHEN ((e.ed ->> 'source_kind'::text) = 'hand_raise'::text) THEN 'content_signal'::text
                        ELSE NULL::text
                    END
                    WHEN ((c.client_id = 'swishdm'::text) AND ((e.ed ->> 'source'::text) = 'swishdm_anchor_engager'::text)) THEN 'competitor_engager'::text
                    ELSE NULL::text
                END AS source_lane) s)
  WHERE (s.source_lane IS NOT NULL);

CREATE OR REPLACE FUNCTION public.lanes_compute_ready_summary_v1()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET statement_timeout TO '25s'
AS $function$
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
  v_rise_stores integer := 0;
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

  -- Use the same identity keys as rise_supply_snapshot to split the existing count.
  SELECT least(v_rise_count, count(distinct coalesce(
    (SELECT e.identity_key FROM public.rise_supply_events e WHERE e.event_kind='qualified'
      AND (e.profile_id=nullif(trim(p.linkedin_profile_id),'') OR e.profile_url=public.rise_supply_profile_url(p.linkedin_url)) LIMIT 1),
    'url:'||public.rise_supply_profile_url(p.linkedin_url),'id:'||nullif(trim(p.linkedin_profile_id),'')))::int)
    INTO v_rise_stores
    FROM jsonb_array_elements_text(v_rise_snap->'ready_ids') ids(id)
    JOIN public.outreach_prospects p ON p.id=ids.id::uuid
   WHERE p.campaign_id=v_rise_camp AND p.enrichment_data #>> '{store_signal,fallback}'='founder_v1';

  IF v_rise_stores > 0 THEN
    v_lanes := v_lanes || jsonb_build_array(jsonb_build_object(
      'seat','risedtc','lane','storeleads_active_cold','label','StoreLeads active cold',
      'n',v_rise_stores,'capped',false,'campaignId',v_rise_camp,
      'off',CASE WHEN v_sat_ny THEN 'Saturday: profile views only' ELSE NULL END,'candidate',false));
  END IF;
  v_lanes := v_lanes || jsonb_build_array(
    jsonb_build_object(
      'seat', 'risedtc',
      'lane', 'competitor_engager',
      'label', 'Competitor / anchor engagers',
      'n', v_rise_count - v_rise_stores,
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
$function$;

CREATE OR REPLACE FUNCTION public.outreach_perf_payload(p_client_id text, p_days integer DEFAULT 90)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  v_mature timestamptz := now() - interval '7 days';
  v_cur_from timestamptz := now() - interval '21 days';
  v_base_from timestamptz := now() - interval '81 days';
  v_table_from timestamptz := now() - make_interval(days => greatest(p_days, 81));
  v_floor int := 20;
  v_child_floor int := 15;
  v_lanes jsonb;
  v_threaded bigint;
  v_stamp bigint;
begin
  drop table if exists pg_temp.perf_campaigns; drop table if exists pg_temp.perf_sends; drop table if exists pg_temp.perf_scored;
  -- In scope: not archived, and either flagged active or still sending (a matured DM send inside the
  -- current window). Live campaigns flagged inactive kept sending, so the flag alone hid most cold volume.
  -- A campaign that qualifies keeps every row, baseline included.
  create temp table perf_campaigns on commit drop as
  select c.id, c.name
  from outreach_campaigns c
  where not coalesce(c.archived, false)
    and case when p_client_id = 'ivan' then c.client_id is null else c.client_id = p_client_id end
    and (c.is_active or exists (
      select 1 from outreach_messages m join outreach_prospects pr on pr.id = m.prospect_id
      where pr.campaign_id = c.id and m.direction = 'outbound'
        and m.message_type in ('dm', 'inmail') and coalesce(m.ai_model, '') <> 'manual_mirror'
        and m.sent_at >= v_cur_from and m.sent_at <= v_mature));
  create temp table perf_sends on commit drop as
  select m.id, m.prospect_id, m.sent_at, coalesce(m.ai_model, 'unknown') as variant,
         case when m.channel = 'linkedin_inmail' then 'inmail'
              when coalesce(m.sequence_step, 1) <= 1 then 'dm1'
              when m.sequence_step = 2 then 'nudge'
              else 'dm3' end as step,
         case when p_client_id in ('risedtc','swishdm') and pr.enrichment_data #>> '{store_signal,fallback}' = 'founder_v1'
              then 'StoreLeads active cold' else lane_of(c.name) end as lane, c.name as campaign,
         case when p_client_id in ('risedtc','swishdm') and pr.enrichment_data #>> '{store_signal,fallback}' = 'founder_v1'
              then 'StoreLeads active cold' else coalesce(pr.enrichment_data->>'source', pr.enrichment_data->>'source_kind', pr.enrichment_data->>'seed', 'unknown') end as source,
         coalesce(nullif(perf_country_key(pr.country), ''), 'unknown') as country,
         coalesce(pr.enrichment_data->'gate'->>'vertical', pr.enrichment_data->>'vertical', 'unknown') as vertical,
         pr.last_reply_at
  from outreach_messages m
  join outreach_prospects pr on pr.id = m.prospect_id
  join perf_campaigns c on c.id = pr.campaign_id
  where m.direction = 'outbound'
    and m.sent_at is not null and m.sent_at >= v_table_from and m.sent_at <= v_mature
    and m.message_type in ('dm', 'inmail')
    and coalesce(m.ai_model, '') <> 'manual_mirror';

  create temp table perf_scored on commit drop as
  select s.*,
    exists (select 1 from outreach_messages r where r.replies_to_message_id = s.id
              and r.direction = 'inbound' and not coalesce(r.is_reaction, false)) as threaded,
    (s.last_reply_at is not null and s.last_reply_at > s.sent_at
      and not exists (select 1 from outreach_messages s2 where s2.prospect_id = s.prospect_id
                        and s2.direction = 'outbound' and s2.sent_at is not null
                        and s2.sent_at > s.sent_at and s2.sent_at < s.last_reply_at)) as stamp_hit,
    (select r.reply_intent from outreach_messages r where r.replies_to_message_id = s.id
       and r.direction = 'inbound' and not coalesce(r.is_reaction, false)
       order by r.sent_at limit 1) as intent,
    -- 092: the recipient looked at the sending seat's profile within 14 days after this message.
    -- An existence test, so profile_view_log re-capturing the same view on later days cannot inflate it.
    exists (select 1 from profile_view_log l where l.prospect_id = s.prospect_id and l.seat = p_client_id
              and l.viewed_at > s.sent_at and l.viewed_at < s.sent_at + interval '14 days') as viewed_back,
    (s.sent_at >= v_cur_from) as cur,
    (s.sent_at >= v_base_from and s.sent_at < v_cur_from) as base
  from perf_sends s;

  select count(*) filter (where threaded), count(*) filter (where stamp_hit and not threaded)
    into v_threaded, v_stamp from perf_scored;

  with cells as (
    select lane, step,
      count(*) filter (where cur) as n,
      count(*) filter (where cur and (threaded or stamp_hit)) as replies,
      -- 096: the forward-step FAMILY. Ivan's classifier (ivan_reply_intent_v1) splits what RISE files
      -- under one 'positive' into booking, price_ask, info_ask, soft_yes and positive, so counting the
      -- literal label alone read 7 of his 106 forward replies and made his seat look dead beside Mattan's.
      count(*) filter (where cur and intent in ('positive', 'soft_yes', 'booking', 'price_ask', 'info_ask')) as positive_n,
      count(*) filter (where cur and viewed_back) as viewed_n,
      bool_or(cur and intent is not null) as has_intent,
      count(*) filter (where base) as base_n,
      count(*) filter (where base and (threaded or stamp_hit)) as base_replies
    from perf_scored group by lane, step
  ),
  variants as (
    select lane, step, variant,
      count(*) filter (where cur) as n,
      count(*) filter (where cur and (threaded or stamp_hit)) as replies,
      count(*) filter (where cur and viewed_back) as viewed_n
    from perf_scored group by lane, step, variant
  ),
  splits as (
    select lane, step, dim, value, count(*) as n, count(*) filter (where threaded or stamp_hit) as replies
    from perf_scored, lateral (values ('source', source), ('variant', variant), ('country', country), ('vertical', vertical)) d(dim, value)
    where cur group by lane, step, dim, value
  ),
  tbl as (
    select lane, step, variant, source, country, vertical, count(*) as n,
      count(*) filter (where threaded or stamp_hit) as replies
    from perf_scored group by lane, step, variant, source, country, vertical
  ),
  drift as (
    select c.*, round(c.replies::numeric / c.n, 4) as rate, round(c.base_replies::numeric / c.base_n, 4) as base_rate
    from cells c
    where c.n >= v_floor and c.base_n >= v_floor
      and (c.replies::numeric / c.n) < (c.base_replies::numeric / c.base_n)
      and perf_wilson_upper(c.replies, c.n) < (c.base_replies::numeric / c.base_n)
      and (c.base_replies::numeric / c.base_n) - (c.replies::numeric / c.n) >= 0.03
  ),
  attribution as (
    -- missing replies per child = expected at baseline rate minus observed; the worst child per dim,
    -- then the dim whose worst child explains the largest share of the cell's missing replies.
    -- A child needs at least child_floor sends outside it to be a contrast: a child that is the whole
    -- cell, or all but a handful of it, can only restate the cell and explains nothing.
    select d.lane, d.step, s.dim,
      max((d.base_rate * s.n) - s.replies) as worst_missing
    from drift d join splits s on s.lane = d.lane and s.step = d.step
    where s.n >= v_child_floor and (d.n - s.n) >= v_child_floor
    group by d.lane, d.step, s.dim
    -- A dim whose worst child is still AT OR ABOVE baseline explains nothing: the miss sits in the
    -- children the floors excluded. Naming it would hand Ivan a suspect with a negative share.
    having max((d.base_rate * s.n) - s.replies) > 0
  ),
  suspect as (
    select distinct on (lane, step) lane, step, dim, worst_missing
    from attribution order by lane, step, worst_missing desc, dim   -- dim breaks exact ties deterministically
  ),
  sibling as (
    select v.lane, v.step, v.variant, v.n, v.replies, o.n as others_n, o.replies as others_replies
    from variants v
    cross join lateral (select coalesce(sum(n), 0) as n, coalesce(sum(replies), 0) as replies
                        from variants w where w.lane = v.lane and w.step = v.step and w.variant <> v.variant) o
    where v.n >= v_floor and o.n >= v_floor
      and (v.replies::numeric / v.n) < (o.replies::numeric / o.n)
      and perf_wilson_upper(v.replies, v.n) < (o.replies::numeric / o.n)
      and (o.replies::numeric / o.n) - (v.replies::numeric / v.n) >= 0.03
  ),
  lanes as (select distinct lane from perf_scored)
  select coalesce(jsonb_agg(jsonb_build_object(
    'lane', l.lane,
    'campaigns', (select coalesce(jsonb_agg(distinct campaign), '[]'::jsonb) from perf_sends where lane = l.lane),
    'cells', (select coalesce(jsonb_agg(jsonb_build_object(
        'step', c.step, 'n', c.n, 'replies', c.replies,
        'rate', case when c.n = 0 then 0 else round(c.replies::numeric / c.n, 4) end,
        'positive_n', c.positive_n,
        'positive_rate', case when c.has_intent and c.n > 0 then round(c.positive_n::numeric / c.n, 4) else null end,
        'viewed_n', c.viewed_n,
        'viewed_rate', case when c.n > 0 then round(c.viewed_n::numeric / c.n, 4) else null end,
        'base_n', c.base_n, 'base_replies', c.base_replies,
        'base_rate', case when c.base_n = 0 then 0 else round(c.base_replies::numeric / c.base_n, 4) end,
        'status', case when c.n < v_floor or c.base_n < v_floor then 'thin'
                       when exists (select 1 from drift d where d.lane = c.lane and d.step = c.step) then 'drift'
                       else 'ok' end
      ) order by c.step), '[]'::jsonb) from cells c where c.lane = l.lane),
    'variants', (select coalesce(jsonb_agg(jsonb_build_object(
        'step', v.step, 'variant', v.variant, 'n', v.n, 'replies', v.replies,
        'rate', case when v.n = 0 then 0 else round(v.replies::numeric / v.n, 4) end,
        'viewed_n', v.viewed_n,
        'viewed_rate', case when v.n > 0 then round(v.viewed_n::numeric / v.n, 4) else null end,
        'others_n', o.n, 'others_rate', case when o.n = 0 then 0 else round(o.replies::numeric / o.n, 4) end,
        'status', case when v.n < v_floor or o.n < v_floor then 'thin'
                       when exists (select 1 from sibling sb where sb.lane = v.lane and sb.step = v.step and sb.variant = v.variant) then 'sibling'
                       else 'ok' end
      ) order by v.step, v.n desc), '[]'::jsonb)
      from variants v
      cross join lateral (select coalesce(sum(n), 0) as n, coalesce(sum(replies), 0) as replies
                          from variants w where w.lane = v.lane and w.step = v.step and w.variant <> v.variant) o
      where v.lane = l.lane and v.n > 0),
    'splits', (select coalesce(jsonb_agg(jsonb_build_object(
        'step', s.step, 'dim', s.dim, 'value', s.value, 'n', s.n, 'replies', s.replies,
        'rate', round(s.replies::numeric / s.n, 4)) order by s.step, s.dim, s.n desc), '[]'::jsonb)
      from splits s where s.lane = l.lane),
    'alarms', (select coalesce(jsonb_agg(a order by a->>'kind', a->>'step'), '[]'::jsonb) from (
      select jsonb_build_object(
        'kind', 'drift', 'step', d.step, 'variant', null,
        'now_n', d.n, 'now_replies', d.replies, 'now_rate', d.rate,
        'prior_n', d.base_n, 'prior_rate', d.base_rate, 'gap', round(d.base_rate - d.rate, 4),
        'suspect_dim', su.dim,
        'suspect_share', case when su.dim is null or (d.base_rate * d.n - d.replies) <= 0 then null
                              else least(round(su.worst_missing / (d.base_rate * d.n - d.replies), 4), 1) end,
        'split', case when su.dim is null then '[]'::jsonb else
          (select coalesce(jsonb_agg(jsonb_build_object('value', s.value, 'n', s.n, 'replies', s.replies,
                    'rate', round(s.replies::numeric / s.n, 4)) order by s.n desc), '[]'::jsonb)
           from splits s where s.lane = d.lane and s.step = d.step and s.dim = su.dim) end) as a
      from drift d left join suspect su on su.lane = d.lane and su.step = d.step
      where d.lane = l.lane
      union all
      select jsonb_build_object(
        'kind', 'sibling', 'step', sb.step, 'variant', sb.variant,
        'now_n', sb.n, 'now_replies', sb.replies, 'now_rate', round(sb.replies::numeric / sb.n, 4),
        'prior_n', sb.others_n, 'prior_rate', round(sb.others_replies::numeric / sb.others_n, 4),
        'gap', round(sb.others_replies::numeric / sb.others_n - sb.replies::numeric / sb.n, 4),
        'suspect_dim', 'variant', 'suspect_share', null, 'split', '[]'::jsonb)
      from sibling sb where sb.lane = l.lane
    ) x),
    'table', (select coalesce(jsonb_agg(jsonb_build_object(
        'step', t.step, 'variant', t.variant, 'source', t.source, 'country', t.country, 'vertical', t.vertical,
        'n', t.n, 'replies', t.replies, 'rate', round(t.replies::numeric / t.n, 4)) order by t.step, t.n desc), '[]'::jsonb)
      from tbl t where t.lane = l.lane)
  ) order by l.lane), '[]'::jsonb)
  into v_lanes from lanes l;

  return jsonb_build_object(
    'ok', true, 'client_id', p_client_id, 'days', p_days, 'generated_at', now(),
    'mature_before', v_mature, 'cur_from', v_cur_from, 'base_from', v_base_from,
    'floor', v_floor, 'child_floor', v_child_floor,
    'lanes', v_lanes,
    'reply_basis', jsonb_build_object('threaded', v_threaded, 'stamp_only', v_stamp));
end $function$;
commit;
