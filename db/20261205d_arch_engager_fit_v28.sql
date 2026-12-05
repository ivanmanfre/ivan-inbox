BEGIN;

-- 20261205d ARCH engager fit: count rows scored by the live ARCH rubric (arch-icp-engager-scoring@v28).
--
-- Why (live 2026-12-05): ARCH engager fit was about 70% "unknown" in November (50 of 69 rows). The engagers WERE
-- scored: scorer Nw9OIwJtry4qAuN5 and the ARCH logger stamp the current rubric version, content_prompts
-- arch-icp-engager-scoring v28 (pe: 43 scored rows in November, pte: 91). cb37_engager_fit_v only accepted
-- arch-icp-engager-scoring@v26%, @v17 and arch-engager-v16, so every v28 score was dropped and the person read
-- "unknown" (or kept an older v26 score). Not missing enrichment and not a scorer error: a stale version allow-list.
--
-- What changes: one OR term, (scores.v ~~ 'arch-icp-engager-scoring@v28%'). Same columns; grants kept by CREATE OR
-- REPLACE. ivan and risedtc branches unchanged. A row whose v28 decision is an exclusion (icp_score null, reasoning
-- such as a manual-chat or own-company exclusion) still has no score and stays "unknown", as before.
-- Readers (who-reads 2026-12-05): cb37_post_engagers_v and through it the cb37 booking/journey/results views,
-- content_post_outcome_d7_v / content_outcome_read (cron 358), cb37_refresh (cron 211), cb39_monday_card,
-- content_buyer_evidence, content_plan_timing_ivan / content_autopilot_run, n8n 0zD6/9NfR/EirE/PD4h/ULWz/YAKA/w7fH.
-- All tenant-scoped; ARCH rows move from unknown to scored. Live before/after (fit by first-seen month, ARCH):
-- see the PR body.
-- Previous definition md5(pg_get_viewdef) = 90ac958259da7371edf0f1f4de348d92 (restored by the rollback).

create or replace view public.cb37_engager_fit_v as
WITH cpm AS (
         SELECT m.id,
            m.client_id,
            m.social_id AS post_key
           FROM client_post_metrics m
          WHERE (m.client_id = ANY (ARRAY['ivan'::text, 'risedtc'::text, 'arch'::text, 'swishdm'::text]))
        ), scores AS (
         SELECT o.client_id,
            pe.provider_id AS person_key,
            pe.icp_score AS s,
            pe.scorer_version AS v,
            pe.scored_at AS at
           FROM (post_engagers pe
             JOIN audn_post_owner_resolution_v o ON (((o.post_social_id = pe.post_social_id) AND (o.resolution_status = 'resolved'::text))))
        UNION ALL
         SELECT c.client_id,
            e.profile_id,
            (e.icp_score)::numeric AS icp_score,
            e.icp_scorer_version,
            e.icp_scored_at
           FROM (client_post_engagers e
             JOIN cpm c ON ((c.id = e.post_id)))
        UNION ALL
         SELECT c.client_id,
            e.profile_id,
            (e.icp_score)::numeric AS icp_score,
            e.scorer_version,
            e.scored_at
           FROM (post_touch_engagers e
             JOIN cpm c ON ((c.id = e.post_id)))
        ), live AS (
         SELECT scores.client_id,
            scores.person_key,
            scores.s,
            scores.v,
            scores.at
           FROM scores
          WHERE ((scores.s IS NOT NULL) AND (scores.person_key IS NOT NULL) AND (((scores.client_id = 'ivan'::text) AND ((scores.v ~~ 'audn-icp-engager-scoring@v18%'::text) OR (scores.v = '17'::text))) OR ((scores.client_id = 'risedtc'::text) AND ((scores.v ~~ 'audn-rise-icp-engager-scoring@v3%'::text) OR (scores.v = 'rise-engager-v2'::text))) OR ((scores.client_id = 'arch'::text) AND ((scores.v ~~ 'audn-arch-icp-engager-scoring@v17%'::text) OR (scores.v = 'arch-engager-v16'::text) OR (scores.v ~~ 'arch-icp-engager-scoring@v26%'::text) OR (scores.v ~~ 'arch-icp-engager-scoring@v28%'::text)))))
        )
 SELECT DISTINCT ON (client_id, person_key) client_id,
    person_key,
    s AS fit_score,
    v AS fit_version,
    at AS fit_scored_at,
    (s >= (7)::numeric) AS is_buyer
   FROM live
  ORDER BY client_id, person_key, at DESC NULLS LAST, s DESC;

COMMIT;
