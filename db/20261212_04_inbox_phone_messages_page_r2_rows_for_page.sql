-- 20261212_04: inbox_phone_messages_page_r2() body rewrite: build rows only for the page's own message ids. Identical output.
-- NOT APPLIED to live by this run.
--
-- Speeds up: inbox_phone_messages_page_r2(p_offset, p_limit) (live mean 964 ms over 20,653 calls; still about 1.07 s per call
--   since 09:43 UTC today). It is the app's paged message read (ivan-inbox src/lib/inbox.ts; tools/thread-open.mjs).
-- Root cause: the page picks 1,000 message ids, then calls inbox_phone_rows_r2(<the page's prospect ids>), which builds a full
--   row (prospect + campaign + 2 unipile_chats lookups + enrichment_data->>'lane' detoast + lane_of()) for EVERY message of
--   those prospects (2,452 at offset 0) before the join keeps 1,000. inbox_phone_rows_r2 has a SET search_path clause, so
--   Postgres never inlines it and the id filter cannot be pushed inside.
-- Fix: the same SELECT list and joins as inbox_phone_rows_r2 (copied verbatim from the live definition), written inline with
--   "AND m.id IN (SELECT id FROM chosen)" added; copy routes are still computed for the same prospect-id array.
--   inbox_phone_rows_r2 itself is NOT changed (other callers keep using it).
-- Local result (Postgres 17 copy; local ms are NOT live ms): median of 5 warm runs, as authenticated
--   offset 0: 151 ms -> 81 ms (1.9x); offset 5000: 244 ms -> 110 ms (2.2x).
-- Parity: md5 of the full jsonb text identical old vs new for offsets 0, 1000, 5000, 36000 (last page, 939 rows), 36939 (empty),
--   and for (offset,limit) (0,50) (17,200) (-5,10) (0,0) (0,5000). Hashes in goal-run evidence db/inbox_phone_messages_page_r2/timings.txt.
-- Maintenance risk: the row builder now exists twice (here and in inbox_phone_rows_r2). A later change to
--   inbox_phone_rows_r2 / inbox_messages_v columns must be made here too, or the page and the other readers drift.
-- Same signature and defaults, RETURNS jsonb, LANGUAGE sql, STABLE, SECURITY INVOKER (RLS still applies), search_path
--   'public','pg_temp'. CREATE OR REPLACE keeps the ACL (live: postgres, authenticated, service_role EXECUTE).
-- Lock: CREATE OR REPLACE FUNCTION; brief catalog lock only.
-- Rollback: 20261212_04_inbox_phone_messages_page_r2_rows_for_page_rollback.sql (exact live pg_get_functiondef, 2026-12-12).
-- Evidence: goal-run evidence db/inbox_phone_messages_page_r2/

CREATE OR REPLACE FUNCTION public.inbox_phone_messages_page_r2(p_offset integer DEFAULT 0, p_limit integer DEFAULT 1000)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
WITH chosen AS MATERIALIZED (
 SELECT m.id,m.prospect_id,m.created_at FROM public.outreach_messages m
 JOIN public.outreach_prospects p ON p.id=m.prospect_id JOIN public.outreach_campaigns c ON c.id=p.campaign_id
 ORDER BY m.created_at DESC,m.id DESC LIMIT least(greatest(p_limit,0),1000) OFFSET greatest(p_offset,0)
), pids AS MATERIALIZED (SELECT ARRAY(SELECT DISTINCT prospect_id FROM chosen) AS ids
), rows AS (
SELECT m.id,
    m.prospect_id,
    m.direction,
    m.message_text,
    m.message_type,
    COALESCE(m.channel, 'linkedin'::text) AS channel,
    m.sent_at,
    m.approved_at,
    m.read_at,
    m.created_at,
    m.send_blocked_at,
    m.send_blocked_reason,
    m.unipile_chat_id,
    m.ai_model,
    p.name AS prospect_name,
    p.company AS prospect_company,
    p.headline AS prospect_headline,
    p.stage AS prospect_stage,
    p.email AS prospect_email,
    p.profile_photo_url,
    c.name AS campaign_name,
    COALESCE(c.client_id, 'ivan'::text) AS client_id,
    m.snoozed_until,
    m.snoozed_at,
    p.linkedin_url AS prospect_linkedin_url,
    COALESCE(uc.provider_id, ua.provider_id) AS chat_provider_id,
    p.skip_reason AS prospect_skip_reason,
    m.reply_intent,
    p.blacklisted AS prospect_blacklisted,
    (p.enrichment_data ->> 'lane'::text) AS lane,
    acr.copy_route,
    lane_of(c.name) AS campaign_lane,
    m.discard_mode
   FROM (((((outreach_messages m
     JOIN outreach_prospects p ON ((p.id = m.prospect_id)))
     JOIN outreach_campaigns c ON ((c.id = p.campaign_id)))
     LEFT JOIN unipile_chats uc ON ((uc.chat_id = m.unipile_chat_id)))
     LEFT JOIN LATERAL ( SELECT x.provider_id
           FROM unipile_chats x
          WHERE ((x.attendee_provider_id IS NOT NULL) AND (x.attendee_provider_id = p.linkedin_profile_id))
         LIMIT 1) ua ON (true))
     LEFT JOIN public.inbox_phone_copy_routes_r2((SELECT ids FROM pids)) acr ON ((acr.prospect_id = m.prospect_id)))
 WHERE m.prospect_id = ANY((SELECT ids FROM pids)::uuid[]) AND m.id IN (SELECT id FROM chosen)
)
SELECT coalesce(jsonb_agg(to_jsonb(rows) ORDER BY created_at DESC,id DESC),'[]'::jsonb) FROM rows;
$function$;
