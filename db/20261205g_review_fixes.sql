BEGIN;

-- 20261205g Cross-review round 1 fixes (2026-12-05) to 20261205c/d.
--
-- 1. cb37_engager_fit_v (ARCH):
--    a. match the live rubric stamp exactly: 'arch-icp-engager-scoring@v28' or '...@v28|%' ('@v28%' also matched @v280);
--    b. a v28 exclusion decision (icp_score null with a v28 stamp: own company, own employee, manual chat, skip
--       list, protected client) wins over any numeric score for that person, earlier or later. Live: 26 ARCH people
--       carry a v28 exclusion; 20261205d let a numeric score from another row stand for them. They read "unknown"
--       (no fit), never "not_buyer"/"buyer". ivan and risedtc branches unchanged.
-- 2. cb37_post_results_v: buyer_engagers / buyer_engagers_14d are NULL when the post has engagers but none of them
--    has a fit score (n_unknown = n), the same rule content_post_outcome_d7_v already uses. Before: 24 SwishDM posts
--    (engagers collected by 20261205c, no SwishDM rubric) read 0 buyers and counted as eligible in cb37_refresh.
--    Other lanes: the only posts this changes are 10 Ivan + 3 RISE posts from 2026-06-25..07-23, outside the 120-day
--    cb37 snapshot window and outside every content_outcome window. engagers_total / buyer_unknown unchanged.
-- 3. post_buyer_touches (materialized, refreshed by cron 96): pte_src only reads engagers of the eligible posts
--    (ivan/risedtc/arch, published), so SwishDM identities cannot enter the slug-to-member bridge. Live: the only
--    post_touch_engagers rows this drops are the 173 swishdm rows; the view's 2,423 rows are unchanged. No view
--    depends on it. Rebuilt with the same two indexes and grants.
-- 4. cb22_promote: the weekly brief names the swishdm lane "SwishDM" instead of falling through to "Arch".
--    One CASE arm; nothing else in the function changes.
-- Rollback: 20261205g_review_fixes_rollback.sql restores all four exactly as they were before this file.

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
          WHERE (NOT ((scores.client_id = 'arch'::text) AND (EXISTS ( SELECT 1
                   FROM scores x
                  WHERE ((x.client_id = 'arch'::text) AND (x.person_key = scores.person_key) AND (x.s IS NULL) AND ((x.v = 'arch-icp-engager-scoring@v28'::text) OR (x.v ~~ 'arch-icp-engager-scoring@v28|%'::text))))))) AND ((scores.s IS NOT NULL) AND (scores.person_key IS NOT NULL) AND (((scores.client_id = 'ivan'::text) AND ((scores.v ~~ 'audn-icp-engager-scoring@v18%'::text) OR (scores.v = '17'::text))) OR ((scores.client_id = 'risedtc'::text) AND ((scores.v ~~ 'audn-rise-icp-engager-scoring@v3%'::text) OR (scores.v = 'rise-engager-v2'::text))) OR ((scores.client_id = 'arch'::text) AND ((scores.v ~~ 'audn-arch-icp-engager-scoring@v17%'::text) OR (scores.v = 'arch-engager-v16'::text) OR (scores.v ~~ 'arch-icp-engager-scoring@v26%'::text) OR (scores.v = 'arch-icp-engager-scoring@v28'::text) OR (scores.v ~~ 'arch-icp-engager-scoring@v28|%'::text)))))
        )
 SELECT DISTINCT ON (client_id, person_key) client_id,
    person_key,
    s AS fit_score,
    v AS fit_version,
    at AS fit_scored_at,
    (s >= (7)::numeric) AS is_buyer
   FROM live
  ORDER BY client_id, person_key, at DESC NULLS LAST, s DESC;

create or replace view public.cb37_post_results_v as
WITH base AS MATERIALIZED (
         SELECT cb37_post_base_v.client_id,
            cb37_post_base_v.post_key,
            cb37_post_base_v.activity_digits,
            cb37_post_base_v.post_urn_digits,
            cb37_post_base_v.published_at,
            cb37_post_base_v.format,
            cb37_post_base_v.text_key,
            cb37_post_base_v.ivan_tracked,
            cb37_post_base_v.n_snap_all,
            cb37_post_base_v.n_snap_valued,
            cb37_post_base_v.max_react,
            cb37_post_base_v.max_comments,
            cb37_post_base_v.cc_note,
            cb37_post_base_v.cc_visits,
            cb37_post_base_v.words,
            cb37_post_base_v.own_text_norm,
            cb37_post_base_v.cpm_text_norm,
            cb37_post_base_v.cpm_text_len,
            audn_urn_digits(cb37_post_base_v.post_key) AS post_key_urn_digits
           FROM cb37_post_base_v
        ), lk_d AS MATERIALIZED (
         SELECT d.id AS draft_id,
            COALESCE(d.client_id, 'ivan'::text) AS client_id,
            d.published_at,
            d.source_post_id,
            COALESCE(audn_urn_digits(d.source_post_id),
                CASE
                    WHEN (d.source_post_id ~ '^[0-9]{10,}$'::text) THEN d.source_post_id
                    ELSE NULL::text
                END) AS spid_digits,
            lower(regexp_replace("left"(COALESCE(d.post_body, ''::text), 400), '[^a-zA-Z0-9]+'::text, ''::text, 'g'::text)) AS text_key,
            ( SELECT array_agg(DISTINCT w.w) AS array_agg
                   FROM regexp_split_to_table(lower("left"(COALESCE(d.post_body, ''::text), 600)), '[^a-z0-9]+'::text) w(w)
                  WHERE (length(w.w) >= 3)) AS words
           FROM carousel_drafts d
          WHERE ((d.status = 'published'::text) AND (d.published_at IS NOT NULL) AND ((d.client_id IS NULL) OR (d.client_id = ANY (ARRAY['ivan'::text, 'risedtc'::text, 'arch'::text, 'swishdm'::text]))))
        ), lk_orphan AS MATERIALIZED (
         SELECT r.client_id,
            ('urn:li:activity:'::text || r.raw_urn_digits) AS post_key,
            count(*) AS n_all,
            count(*) FILTER (WHERE ((r.impressions IS NOT NULL) OR (r.reactions IS NOT NULL))) AS n_valued
           FROM audn_identity_resolution_v r
          WHERE ((r.client_id = ANY (ARRAY['ivan'::text, 'risedtc'::text, 'arch'::text, 'swishdm'::text])) AND (r.canonical_post_id IS NULL) AND (r.raw_urn_kind IS NULL) AND (r.raw_urn_digits IS NOT NULL))
          GROUP BY r.client_id, ('urn:li:activity:'::text || r.raw_urn_digits)
        ), lk_own_key AS (
         SELECT x.draft_id,
            min(x.post_key) AS own_key
           FROM ( SELECT d.draft_id,
                    b.post_key
                   FROM (lk_d d
                     JOIN base b ON (((b.client_id = d.client_id) AND (b.activity_digits = d.spid_digits))))
                UNION ALL
                 SELECT d.draft_id,
                    b.post_key
                   FROM (lk_d d
                     JOIN base b ON (((b.client_id = d.client_id) AND (b.post_urn_digits = d.spid_digits))))) x
          GROUP BY x.draft_id
        ), lk_own AS (
         SELECT d.draft_id,
            d.client_id,
            d.published_at,
            d.source_post_id,
            d.spid_digits,
            d.text_key,
            d.words,
            k.own_key
           FROM (lk_d d
             LEFT JOIN lk_own_key k ON ((k.draft_id = d.draft_id)))
        ), lk_own2 AS (
         SELECT o_1.draft_id,
            o_1.client_id,
            o_1.published_at,
            o_1.source_post_id,
            o_1.spid_digits,
            o_1.text_key,
            o_1.words,
            o_1.own_key,
            COALESCE(o_1.own_key,
                CASE
                    WHEN (o_1.spid_digits IS NOT NULL) THEN ('urn:li:activity:'::text || o_1.spid_digits)
                    ELSE NULL::text
                END) AS own_post_key,
            ob.cc_note,
            ob.ivan_tracked,
            COALESCE(ob.n_snap_valued, orp.n_valued, (0)::bigint) AS own_valued,
            COALESCE(ob.n_snap_all, orp.n_all, (0)::bigint) AS own_all
           FROM ((lk_own o_1
             LEFT JOIN base ob ON (((ob.client_id = o_1.client_id) AND (ob.post_key = o_1.own_key))))
             LEFT JOIN lk_orphan orp ON (((orp.client_id = o_1.client_id) AND (orp.post_key = ('urn:li:activity:'::text || o_1.spid_digits)) AND (o_1.own_key IS NULL))))
        ), lk_own3 AS MATERIALIZED (
         SELECT o_1.draft_id,
            o_1.client_id,
            o_1.published_at,
            o_1.source_post_id,
            o_1.spid_digits,
            o_1.text_key,
            o_1.words,
            o_1.own_key,
            o_1.own_post_key,
            o_1.cc_note,
            o_1.ivan_tracked,
            o_1.own_valued,
            o_1.own_all,
                CASE
                    WHEN (o_1.spid_digits IS NULL) THEN NULL::text
                    WHEN (o_1.cc_note = 'unipile_read_failed'::text) THEN 'not_on_account'::text
                    WHEN (o_1.own_valued > 0) THEN 'live'::text
                    WHEN ((now() - o_1.published_at) < '2 days'::interval) THEN 'pending'::text
                    WHEN ((o_1.client_id = 'ivan'::text) AND (COALESCE(o_1.ivan_tracked, false) = false)) THEN 'not_on_account'::text
                    WHEN ((o_1.own_all > 0) AND (o_1.own_valued = 0)) THEN 'not_on_account'::text
                    ELSE 'unknown'::text
                END AS own_state,
            concat_ws('; '::text,
                CASE
                    WHEN (o_1.cc_note IS NOT NULL) THEN ('engager logger: '::text || o_1.cc_note)
                    ELSE NULL::text
                END,
                CASE
                    WHEN ((o_1.client_id = 'ivan'::text) AND (o_1.own_key IS NOT NULL) AND (COALESCE(o_1.ivan_tracked, false) = false)) THEN 'absent from Ivan tracker account listing'::text
                    ELSE NULL::text
                END,
                CASE
                    WHEN ((o_1.own_all > 0) AND (o_1.own_valued = 0)) THEN (o_1.own_all || ' snapshots, all values null'::text)
                    ELSE NULL::text
                END,
                CASE
                    WHEN ((o_1.own_valued = 0) AND (o_1.own_all = 0) AND (o_1.spid_digits IS NOT NULL)) THEN '0 snapshots'::text
                    ELSE NULL::text
                END) AS own_evidence
           FROM lk_own2 o_1
        ), lk_cand AS (
         SELECT y.draft_id,
            y.post_key,
            y.published_at,
            y.prefix_match,
            y.overlap,
            y.rn,
            y.rn_post
           FROM ( SELECT x.draft_id,
                    x.post_key,
                    x.published_at,
                    x.prefix_match,
                    x.overlap,
                    row_number() OVER (PARTITION BY x.draft_id ORDER BY x.prefix_match DESC, x.overlap DESC, (abs(EXTRACT(epoch FROM (x.published_at - x.dpub))))) AS rn,
                    row_number() OVER (PARTITION BY x.post_key ORDER BY x.prefix_match DESC, x.overlap DESC, (abs(EXTRACT(epoch FROM (x.published_at - x.dpub))))) AS rn_post
                   FROM ( SELECT o_1.draft_id,
                            o_1.published_at AS dpub,
                            b.post_key,
                            b.published_at,
                            ((length(o_1.text_key) >= 40) AND ("left"(b.text_key, 40) = "left"(o_1.text_key, 40))) AS prefix_match,
                                CASE
                                    WHEN ((cardinality(o_1.words) >= 20) AND (cardinality(b.words) >= 20)) THEN COALESCE(((( SELECT count(*) AS count
                                       FROM unnest(o_1.words) w(w)
                                      WHERE (w.w = ANY (b.words))))::numeric / (NULLIF(LEAST(cardinality(o_1.words), cardinality(b.words)), 0))::numeric), (0)::numeric)
                                    ELSE (0)::numeric
                                END AS overlap
                           FROM (lk_own3 o_1
                             JOIN base b ON (((b.client_id = o_1.client_id) AND (b.n_snap_valued > 0) AND (b.post_key IS DISTINCT FROM o_1.own_post_key) AND (NOT (EXISTS ( SELECT 1
                                   FROM lk_own3 o2
                                  WHERE ((o2.client_id = o_1.client_id) AND (o2.own_post_key = b.post_key) AND (o2.own_state <> 'not_on_account'::text))))) AND (((o_1.spid_digits IS NULL) AND (b.published_at >= (o_1.published_at - '02:00:00'::interval)) AND (b.published_at <= (o_1.published_at + '4 days'::interval))) OR ((o_1.own_state = 'not_on_account'::text) AND (b.published_at >= o_1.published_at) AND (b.published_at <= (o_1.published_at + '4 days'::interval)))))))) x
                  WHERE (x.prefix_match OR (x.overlap >= 0.6))) y
          WHERE (y.rn_post = 1)
        ), links AS MATERIALIZED (
         SELECT q.client_id,
            q.draft_id,
            q.draft_published_at,
            q.source_post_id,
            q.post_key,
            q.link_method,
            q.post_state,
            q.state_evidence,
            q.own_post_key,
            audn_urn_digits(q.own_post_key) AS own_post_key_urn_digits
           FROM ( SELECT o_1.client_id,
                    o_1.draft_id,
                    o_1.published_at AS draft_published_at,
                    o_1.source_post_id,
                        CASE
                            WHEN ((o_1.spid_digits IS NOT NULL) AND (o_1.own_state <> 'not_on_account'::text)) THEN o_1.own_post_key
                            WHEN (c.post_key IS NOT NULL) THEN c.post_key
                            WHEN (o_1.own_post_key IS NOT NULL) THEN o_1.own_post_key
                            ELSE ('draft:'::text || o_1.draft_id)
                        END AS post_key,
                        CASE
                            WHEN ((o_1.spid_digits IS NOT NULL) AND (o_1.own_state <> 'not_on_account'::text)) THEN 'source_post_id'::text
                            WHEN ((c.post_key IS NOT NULL) AND (o_1.spid_digits IS NULL)) THEN 'text_time_match'::text
                            WHEN (c.post_key IS NOT NULL) THEN 'repost_text_match'::text
                            WHEN (o_1.own_post_key IS NOT NULL) THEN 'source_post_id'::text
                            ELSE 'unlinked'::text
                        END AS link_method,
                        CASE
                            WHEN ((o_1.spid_digits IS NOT NULL) AND (o_1.own_state <> 'not_on_account'::text)) THEN o_1.own_state
                            WHEN (c.post_key IS NOT NULL) THEN 'live'::text
                            WHEN (o_1.own_post_key IS NOT NULL) THEN o_1.own_state
                            ELSE 'unknown'::text
                        END AS post_state,
                        CASE
                            WHEN ((c.post_key IS NOT NULL) AND (o_1.spid_digits IS NOT NULL)) THEN (((('own post '::text || o_1.own_post_key) || ' not on account ('::text) || o_1.own_evidence) || '); same text reposted'::text)
                            WHEN (c.post_key IS NOT NULL) THEN 'draft had no post id; same text posted within 4 days'::text
                            ELSE NULLIF(o_1.own_evidence, ''::text)
                        END AS state_evidence,
                    o_1.own_post_key
                   FROM (lk_own3 o_1
                     LEFT JOIN lk_cand c ON (((c.draft_id = o_1.draft_id) AND (c.rn = 1))))) q
        ), brain AS (
         SELECT m_1.draft_id,
            max((m_1.brief ->> 'slot'::text)) AS pick_slot,
            max(m_1.run_id) AS brain_run_id,
            max(((((m_1.brief -> 'pattern'::text) ->> 'dimension'::text) || '='::text) || ((m_1.brief -> 'pattern'::text) ->> 'value'::text))) AS brain_pattern,
            (array_agg(((m_1.brief - 'payload'::text) - 'webhook'::text) ORDER BY m_1.created_at DESC))[1] AS brief
           FROM cb34_p2_members m_1
          WHERE (m_1.run_id ~~ 'cb35-%'::text)
          GROUP BY m_1.draft_id
        ), own_labels AS (
         SELECT DISTINCT ON (l.draft_id) l.draft_id,
            jsonb_build_object('topic_class', l.topic_class, 'angle', l.angle, 'proof_type', l.proof_type, 'stakes', l.stakes, 'label_version', l.label_version) AS labels
           FROM cb35_own_post_labels l
          ORDER BY l.draft_id, l.created_at DESC
        ), universe AS MATERIALIZED (
         SELECT l.client_id,
            l.post_key,
            l.draft_id,
            l.link_method,
            l.post_state,
            l.state_evidence,
            l.draft_published_at AS published_at
           FROM links l
        UNION ALL
         SELECT b.client_id,
            b.post_key,
            NULL::uuid AS uuid,
            'no_draft'::text AS text,
                CASE
                    WHEN (b.cc_note = 'unipile_read_failed'::text) THEN 'not_on_account'::text
                    WHEN (b.n_snap_valued > 0) THEN 'live'::text
                    WHEN ((now() - b.published_at) < '2 days'::interval) THEN 'pending'::text
                    WHEN ((b.client_id = 'ivan'::text) AND (COALESCE(b.ivan_tracked, false) = false)) THEN 'not_on_account'::text
                    ELSE 'unknown'::text
                END AS "case",
            NULLIF(concat_ws('; '::text,
                CASE
                    WHEN (b.cc_note IS NOT NULL) THEN ('engager logger: '::text || b.cc_note)
                    ELSE NULL::text
                END,
                CASE
                    WHEN ((b.client_id = 'ivan'::text) AND (COALESCE(b.ivan_tracked, false) = false) AND (b.n_snap_valued = 0)) THEN 'absent from Ivan tracker account listing'::text
                    ELSE NULL::text
                END), ''::text) AS "nullif",
            b.published_at
           FROM base b
          WHERE ((b.published_at IS NOT NULL) AND (NOT (EXISTS ( SELECT 1
                   FROM links l
                  WHERE ((l.client_id = b.client_id) AND ((l.post_key = b.post_key) OR (l.own_post_key = b.post_key)))))) AND (NOT (EXISTS ( SELECT 1
                   FROM links l
                  WHERE ((l.client_id = b.client_id) AND (l.own_post_key_urn_digits IS NOT NULL) AND (b.post_key_urn_digits IS NOT NULL) AND (abs((((l.own_post_key_urn_digits)::numeric / (4194304)::numeric) - ((b.post_key_urn_digits)::numeric / (4194304)::numeric))) <= (60000)::numeric))))))
        ), snaps AS MATERIALIZED (
         SELECT s.client_id,
            s.post_key,
            s.captured_at,
            s.impressions,
            s.reactions,
            s.comments
           FROM cb37_post_snapshots_v s
          WHERE s.valued
        ), snapagg AS MATERIALIZED (
         SELECT s.client_id,
            s.post_key,
            count(*) AS n,
            max(s.reactions) AS max_react,
            max(s.comments) AS max_comments
           FROM snaps s
          GROUP BY s.client_id, s.post_key
        ), u AS (
         SELECT u_1.client_id,
            u_1.post_key,
            u_1.draft_id,
            u_1.link_method,
            u_1.post_state,
            u_1.state_evidence,
            u_1.published_at,
            d.type AS draft_type,
            d.taxonomy,
            d.source_label,
            d.post_body,
            COALESCE(b.published_at, u_1.published_at) AS post_published_at,
            b.format AS base_format,
            b.own_text_norm,
            b.cpm_text_norm,
            b.cpm_text_len,
            ( SELECT sa.max_react
                   FROM snapagg sa
                  WHERE ((sa.client_id = u_1.client_id) AND (sa.post_key = u_1.post_key))) AS max_react,
            ( SELECT sa.max_comments
                   FROM snapagg sa
                  WHERE ((sa.client_id = u_1.client_id) AND (sa.post_key = u_1.post_key))) AS max_comments,
            ( SELECT sa.n
                   FROM snapagg sa
                  WHERE ((sa.client_id = u_1.client_id) AND (sa.post_key = u_1.post_key))) AS n_snaps
           FROM ((universe u_1
             LEFT JOIN carousel_drafts d ON ((d.id = u_1.draft_id)))
             LEFT JOIN base b ON (((b.client_id = u_1.client_id) AND (b.post_key = u_1.post_key))))
        ), ukeys AS MATERIALIZED (
         SELECT DISTINCT u_1.client_id,
            u_1.post_key,
            COALESCE(b.published_at, u_1.published_at) AS pp
           FROM (universe u_1
             LEFT JOIN base b ON (((b.client_id = u_1.client_id) AND (b.post_key = u_1.post_key))))
        ), a1p AS MATERIALIZED (
         SELECT DISTINCT ON (k.client_id, k.post_key, k.pp) k.client_id,
            k.post_key,
            k.pp,
            s.captured_at,
            s.impressions,
            s.reactions,
            s.comments
           FROM (ukeys k
             JOIN snaps s ON (((s.client_id = k.client_id) AND (s.post_key = k.post_key))))
          WHERE (((s.captured_at - k.pp) >= '12:00:00'::interval) AND ((s.captured_at - k.pp) <= '36:00:00'::interval))
          ORDER BY k.client_id, k.post_key, k.pp, (abs((EXTRACT(epoch FROM (s.captured_at - k.pp)) - (86400)::numeric))), s.captured_at
        ), a3p AS MATERIALIZED (
         SELECT DISTINCT ON (k.client_id, k.post_key, k.pp) k.client_id,
            k.post_key,
            k.pp,
            s.captured_at,
            s.impressions,
            s.reactions,
            s.comments
           FROM (ukeys k
             JOIN snaps s ON (((s.client_id = k.client_id) AND (s.post_key = k.post_key))))
          WHERE (((s.captured_at - k.pp) >= '2 days'::interval) AND ((s.captured_at - k.pp) <= '4 days'::interval))
          ORDER BY k.client_id, k.post_key, k.pp, (abs((EXTRACT(epoch FROM (s.captured_at - k.pp)) - (259200)::numeric))), s.captured_at
        ), a7p AS MATERIALIZED (
         SELECT DISTINCT ON (k.client_id, k.post_key, k.pp) k.client_id,
            k.post_key,
            k.pp,
            s.captured_at,
            s.impressions,
            s.reactions,
            s.comments
           FROM (ukeys k
             JOIN snaps s ON (((s.client_id = k.client_id) AND (s.post_key = k.post_key))))
          WHERE (((s.captured_at - k.pp) >= '6 days'::interval) AND ((s.captured_at - k.pp) <= '8 days'::interval))
          ORDER BY k.client_id, k.post_key, k.pp, (abs((EXTRACT(epoch FROM (s.captured_at - k.pp)) - (604800)::numeric))), s.captured_at
        ), alp AS MATERIALIZED (
         SELECT DISTINCT ON (s.client_id, s.post_key) s.client_id,
            s.post_key,
            s.captured_at,
            s.impressions,
            s.reactions,
            s.comments
           FROM snaps s
          ORDER BY s.client_id, s.post_key, s.captured_at DESC
        ), eng AS MATERIALIZED (
         SELECT cb37_post_engagers_v.client_id,
            cb37_post_engagers_v.post_key,
            cb37_post_engagers_v.person_key,
            cb37_post_engagers_v.kinds,
            cb37_post_engagers_v.sources,
            cb37_post_engagers_v.fit_score,
            cb37_post_engagers_v.fit_version,
            cb37_post_engagers_v.fit,
            cb37_post_engagers_v.first_seen
           FROM cb37_post_engagers_v
        ), engagg AS (
         SELECT e.client_id,
            e.post_key,
            count(*) AS n,
            count(*) FILTER (WHERE (e.fit <> 'unknown'::text)) AS n_known,
            count(*) FILTER (WHERE (e.fit = 'buyer'::text)) AS n_buyer,
            count(*) FILTER (WHERE (e.fit = 'unknown'::text)) AS n_unknown,
            min(e.first_seen) AS first_seen_any
           FROM eng e
          GROUP BY e.client_id, e.post_key
        ), rawpost AS MATERIALIZED (
         SELECT DISTINCT x.client_id,
            x.post_key
           FROM ( SELECT o_1.client_id,
                    o_1.canonical_post_id AS post_key
                   FROM (post_engagers pe
                     JOIN audn_post_owner_resolution_v o_1 ON (((o_1.post_social_id = pe.post_social_id) AND (o_1.resolution_status = 'resolved'::text))))
                UNION ALL
                 SELECT m_1.client_id,
                    m_1.social_id
                   FROM (client_post_engagers e
                     JOIN client_post_metrics m_1 ON ((m_1.id = e.post_id)))
                UNION ALL
                 SELECT m_1.client_id,
                    m_1.social_id
                   FROM (post_touch_engagers e
                     JOIN client_post_metrics m_1 ON ((m_1.id = e.post_id)))
                UNION ALL
                 SELECT c.client_id,
                    c.post_social_id
                   FROM audn_post_collection_coverage c
                  WHERE (c.status = 'collected'::text)) x
        ), pros AS MATERIALIZED (
         SELECT COALESCE(c.client_id, 'ivan'::text) AS client_id,
            p.id AS prospect_id,
            p.linkedin_profile_id AS person_key
           FROM (outreach_prospects p
             JOIN outreach_campaigns c ON ((c.id = p.campaign_id)))
          WHERE (p.linkedin_profile_id IN ( SELECT eng.person_key
                   FROM eng))
        ), msgs AS MATERIALIZED (
         SELECT m_1.prospect_id,
            m_1.direction,
            COALESCE(m_1.sent_at, m_1.created_at) AS at
           FROM outreach_messages m_1
          WHERE ((m_1.prospect_id IN ( SELECT pros.prospect_id
                   FROM pros)) AND (((m_1.direction = 'outbound'::text) AND (m_1.unipile_message_id IS NOT NULL)) OR (m_1.direction = 'inbound'::text)))
        ), outc AS MATERIALIZED (
         SELECT o_1.client_id,
            o_1.prospect_id,
            o_1.booked_at
           FROM audn_outcomes_v o_1
          WHERE ((o_1.prospect_id IN ( SELECT pros.prospect_id
                   FROM pros)) AND (o_1.event_type <> 'cancelled'::text) AND (o_1.meeting_kind <> 'recruiting'::text))
        ), jagg AS MATERIALIZED (
         SELECT j.client_id,
            j.post_key,
            count(*) FILTER (WHERE (j.relationship_at_post = 'new'::text)) AS new_people,
            count(*) FILTER (WHERE (j.relationship_at_post = 'existing'::text)) AS existing_people,
            count(*) FILTER (WHERE (j.first_dm_after_engagement IS NOT NULL)) AS dm_after_engagement_people,
            round((percentile_cont((0.5)::double precision) WITHIN GROUP (ORDER BY (((EXTRACT(epoch FROM (j.first_dm_after_engagement - j.first_seen)) / 3600.0))::double precision)) FILTER (WHERE (j.first_dm_after_engagement IS NOT NULL)))::numeric, 1) AS median_hours_engagement_to_dm,
            count(*) FILTER (WHERE j.substantive_reply_after_post) AS substantive_reply_people,
            count(DISTINCT j.company_key) FILTER (WHERE ((j.fit = 'buyer'::text) AND (j.company_key IS NOT NULL))) AS unique_buyer_companies,
            count(*) FILTER (WHERE ((j.fit = 'buyer'::text) AND (j.company_key IS NULL))) AS buyer_company_unknown
           FROM cb37_engager_journey_v j
          GROUP BY j.client_id, j.post_key
        ), bagg AS MATERIALIZED (
         SELECT bl.client_id,
            bl.post_key,
            count(DISTINCT bl.meeting_id) AS bookings_linked
           FROM cb37_booking_post_links_v bl
          GROUP BY bl.client_id, bl.post_key
        )
 SELECT u.client_id,
    u.post_key,
    u.draft_id,
    u.link_method,
    u.post_state,
    u.state_evidence,
        CASE
            WHEN (u.draft_id IS NULL) THEN 'no_draft'::text
            WHEN ((br.draft_id IS NOT NULL) OR ((u.taxonomy ->> 'source'::text) = 'content-brain'::text)) THEN 'brain'::text
            ELSE 'normal'::text
        END AS how_made,
        CASE
            WHEN (u.draft_id IS NULL) THEN NULL::text
            WHEN ((br.draft_id IS NOT NULL) OR ((u.taxonomy ->> 'source'::text) = 'content-brain'::text)) THEN 'content-brain'::text
            ELSE COALESCE((u.taxonomy ->> 'source'::text), u.source_label)
        END AS lane,
    br.pick_slot,
    jsonb_build_object('brain_pattern', COALESCE(br.brain_pattern, (((((u.taxonomy -> 'brain_brief'::text) -> 'pattern'::text) ->> 'dimension'::text) || '='::text) || (((u.taxonomy -> 'brain_brief'::text) -> 'pattern'::text) ->> 'value'::text))), 'own_labels', ol.labels) AS pattern_labels,
    br.brief,
    u.post_published_at AS published_at,
    COALESCE(u.draft_type, u.base_format) AS format,
    round((EXTRACT(epoch FROM (now() - u.post_published_at)) / 86400.0), 2) AS age_days,
    (COALESCE(u.n_snaps, (0)::bigint))::integer AS n_snapshots,
    ( SELECT a1.impressions
           FROM a1p a1
          WHERE ((a1.client_id = u.client_id) AND (a1.post_key = u.post_key) AND (a1.pp = u.post_published_at))) AS imp_24h,
    ( SELECT a1.reactions
           FROM a1p a1
          WHERE ((a1.client_id = u.client_id) AND (a1.post_key = u.post_key) AND (a1.pp = u.post_published_at))) AS react_24h,
    ( SELECT a3.impressions
           FROM a3p a3
          WHERE ((a3.client_id = u.client_id) AND (a3.post_key = u.post_key) AND (a3.pp = u.post_published_at))) AS imp_72h,
    ( SELECT a3.reactions
           FROM a3p a3
          WHERE ((a3.client_id = u.client_id) AND (a3.post_key = u.post_key) AND (a3.pp = u.post_published_at))) AS react_72h,
    ( SELECT a7.impressions
           FROM a7p a7
          WHERE ((a7.client_id = u.client_id) AND (a7.post_key = u.post_key) AND (a7.pp = u.post_published_at))) AS imp_7d,
    ( SELECT a7.reactions
           FROM a7p a7
          WHERE ((a7.client_id = u.client_id) AND (a7.post_key = u.post_key) AND (a7.pp = u.post_published_at))) AS react_7d,
    ( SELECT a7.comments
           FROM a7p a7
          WHERE ((a7.client_id = u.client_id) AND (a7.post_key = u.post_key) AND (a7.pp = u.post_published_at))) AS comments_7d,
    ( SELECT al.impressions
           FROM alp al
          WHERE ((al.client_id = u.client_id) AND (al.post_key = u.post_key))) AS imp_latest,
    ( SELECT al.reactions
           FROM alp al
          WHERE ((al.client_id = u.client_id) AND (al.post_key = u.post_key))) AS react_latest,
    ( SELECT al.comments
           FROM alp al
          WHERE ((al.client_id = u.client_id) AND (al.post_key = u.post_key))) AS comments_latest,
    round((EXTRACT(epoch FROM (( SELECT al.captured_at
           FROM alp al
          WHERE ((al.client_id = u.client_id) AND (al.post_key = u.post_key))) - u.post_published_at)) / 86400.0), 2) AS latest_age_days,
        CASE
            WHEN (COALESCE(u.n_snaps, (0)::bigint) >= 3) THEN 'series'::text
            WHEN (COALESCE(u.n_snaps, (0)::bigint) >= 1) THEN 'partial'::text
            ELSE 'none'::text
        END AS metric_coverage,
    (COALESCE(ea.n, (0)::bigint))::integer AS engagers_total,
    (COALESCE(ea.n_known, (0)::bigint))::integer AS engagers_fit_known,
        CASE
            WHEN ((ea.n IS NOT NULL) AND (ea.n_unknown = ea.n)) THEN NULL::integer
            WHEN (ea.n IS NOT NULL) THEN (ea.n_buyer)::integer
            WHEN rc.collected THEN 0
            WHEN ((COALESCE(u.max_react, '-1'::integer) = 0) AND (COALESCE(u.max_comments, '-1'::integer) = 0)) THEN 0
            ELSE NULL::integer
        END AS buyer_engagers,
        CASE
            WHEN (ea.n IS NOT NULL) THEN (ea.n_unknown)::integer
            WHEN rc.collected THEN 0
            WHEN ((COALESCE(u.max_react, '-1'::integer) = 0) AND (COALESCE(u.max_comments, '-1'::integer) = 0)) THEN 0
            ELSE NULL::integer
        END AS buyer_unknown,
        CASE
            WHEN ((ea.n IS NOT NULL) OR rc.collected) THEN 'collected'::text
            WHEN ((COALESCE(u.max_react, '-1'::integer) = 0) AND (COALESCE(u.max_comments, '-1'::integer) = 0)) THEN 'none_expected'::text
            WHEN ((u.max_react IS NOT NULL) OR (u.max_comments IS NOT NULL)) THEN 'not_collected'::text
            ELSE 'no_data'::text
        END AS engager_coverage,
    (( SELECT count(DISTINCT e.person_key) AS count
           FROM (eng e
             JOIN pros p ON (((p.client_id = e.client_id) AND (p.person_key = e.person_key))))
          WHERE ((e.client_id = u.client_id) AND (e.post_key = u.post_key) AND (EXISTS ( SELECT 1
                   FROM msgs m_1
                  WHERE ((m_1.prospect_id = p.prospect_id) AND (m_1.direction = 'outbound'::text) AND (m_1.at >= u.post_published_at)))))))::integer AS dm_people,
    (( SELECT count(DISTINCT e.person_key) AS count
           FROM (eng e
             JOIN pros p ON (((p.client_id = e.client_id) AND (p.person_key = e.person_key))))
          WHERE ((e.client_id = u.client_id) AND (e.post_key = u.post_key) AND (EXISTS ( SELECT 1
                   FROM msgs m_1
                  WHERE ((m_1.prospect_id = p.prospect_id) AND (m_1.direction = 'inbound'::text) AND (m_1.at >= u.post_published_at)))))))::integer AS reply_people,
    (( SELECT count(DISTINCT e.person_key) AS count
           FROM (eng e
             JOIN pros p ON (((p.client_id = e.client_id) AND (p.person_key = e.person_key))))
          WHERE ((e.client_id = u.client_id) AND (e.post_key = u.post_key) AND (e.fit = 'buyer'::text) AND (EXISTS ( SELECT 1
                   FROM msgs m_1
                  WHERE ((m_1.prospect_id = p.prospect_id) AND (m_1.direction = 'inbound'::text) AND (m_1.at >= u.post_published_at)))))))::integer AS buyer_reply_people,
    (( SELECT count(DISTINCT e.person_key) AS count
           FROM (eng e
             JOIN pros p ON (((p.client_id = e.client_id) AND (p.person_key = e.person_key))))
          WHERE ((e.client_id = u.client_id) AND (e.post_key = u.post_key) AND (EXISTS ( SELECT 1
                   FROM outc o_1
                  WHERE ((o_1.prospect_id = p.prospect_id) AND (o_1.client_id = u.client_id) AND (o_1.booked_at >= u.post_published_at) AND (o_1.booked_at < (u.post_published_at + '30 days'::interval))))))))::integer AS bookings_30d,
        CASE
            WHEN (ea.n IS NULL) THEN 'no_engagers'::text
            WHEN (EXISTS ( SELECT 1
               FROM (eng e
                 JOIN pros p ON (((p.client_id = e.client_id) AND (p.person_key = e.person_key))))
              WHERE ((e.client_id = u.client_id) AND (e.post_key = u.post_key)))) THEN 'matched'::text
            ELSE 'no_prospects'::text
        END AS outcome_coverage,
        CASE
            WHEN ((ea.n IS NULL) AND rc.collected) THEN 0
            WHEN (ea.n IS NULL) THEN NULL::integer
            ELSE (( SELECT count(*) AS count
               FROM eng e
              WHERE ((e.client_id = u.client_id) AND (e.post_key = u.post_key) AND (e.first_seen <= (u.post_published_at + '14 days'::interval)))))::integer
        END AS engagers_14d,
        CASE
            WHEN ((ea.n IS NOT NULL) AND (ea.n_unknown = ea.n)) THEN NULL::integer
            WHEN (ea.n IS NOT NULL) THEN (( SELECT count(*) AS count
               FROM eng e
              WHERE ((e.client_id = u.client_id) AND (e.post_key = u.post_key) AND (e.fit = 'buyer'::text) AND (e.first_seen <= (u.post_published_at + '14 days'::interval)))))::integer
            WHEN rc.collected THEN 0
            WHEN ((COALESCE(u.max_react, '-1'::integer) = 0) AND (COALESCE(u.max_comments, '-1'::integer) = 0)) THEN 0
            ELSE NULL::integer
        END AS buyer_engagers_14d,
    u.base_format AS published_format,
    br.brain_run_id,
    (COALESCE(( SELECT ja.new_people
           FROM jagg ja
          WHERE ((ja.client_id = u.client_id) AND (ja.post_key = u.post_key))), (0)::bigint))::integer AS new_people,
    (COALESCE(( SELECT ja.existing_people
           FROM jagg ja
          WHERE ((ja.client_id = u.client_id) AND (ja.post_key = u.post_key))), (0)::bigint))::integer AS existing_people,
    (COALESCE(( SELECT ja.dm_after_engagement_people
           FROM jagg ja
          WHERE ((ja.client_id = u.client_id) AND (ja.post_key = u.post_key))), (0)::bigint))::integer AS dm_after_engagement_people,
    ( SELECT ja.median_hours_engagement_to_dm
           FROM jagg ja
          WHERE ((ja.client_id = u.client_id) AND (ja.post_key = u.post_key))) AS median_hours_engagement_to_dm,
    (COALESCE(( SELECT ja.substantive_reply_people
           FROM jagg ja
          WHERE ((ja.client_id = u.client_id) AND (ja.post_key = u.post_key))), (0)::bigint))::integer AS substantive_reply_people,
    (COALESCE(( SELECT ja.unique_buyer_companies
           FROM jagg ja
          WHERE ((ja.client_id = u.client_id) AND (ja.post_key = u.post_key))), (0)::bigint))::integer AS unique_buyer_companies,
    (COALESCE(( SELECT ja.buyer_company_unknown
           FROM jagg ja
          WHERE ((ja.client_id = u.client_id) AND (ja.post_key = u.post_key))), (0)::bigint))::integer AS buyer_company_unknown,
    (COALESCE(( SELECT bk.bookings_linked
           FROM bagg bk
          WHERE ((bk.client_id = u.client_id) AND (bk.post_key = u.post_key))), (0)::bigint))::integer AS bookings_linked,
        CASE
            WHEN ((u.draft_id IS NULL) OR (u.post_body IS NULL)) THEN NULL::text
            WHEN (u.own_text_norm IS NOT NULL) THEN 'full'::text
            WHEN (u.cpm_text_norm IS NOT NULL) THEN (('first_'::text || u.cpm_text_len) || '_chars'::text)
            ELSE NULL::text
        END AS edit_compare_scope,
        CASE
            WHEN ((u.draft_id IS NULL) OR (u.post_body IS NULL)) THEN NULL::boolean
            WHEN (u.own_text_norm IS NOT NULL) THEN (u.own_text_norm <> lower(regexp_replace(u.post_body, '[^a-zA-Z0-9]+'::text, ''::text, 'g'::text)))
            WHEN (u.cpm_text_norm IS NOT NULL) THEN ("left"(lower(regexp_replace(u.post_body, '[^a-zA-Z0-9]+'::text, ''::text, 'g'::text)), (length(u.cpm_text_norm) - 1)) <> "left"(u.cpm_text_norm, (length(u.cpm_text_norm) - 1)))
            ELSE NULL::boolean
        END AS published_text_differs,
        CASE
            WHEN ((u.draft_id IS NULL) OR (u.post_body IS NULL) OR (COALESCE(u.own_text_norm, u.cpm_text_norm) IS NULL)) THEN NULL::numeric
            ELSE round(((( SELECT count(*) AS count
               FROM ( SELECT unnest(regexp_split_to_array(lower(u.post_body), '[^a-z0-9]+'::text)) AS unnest
                    INTERSECT
                     SELECT unnest(regexp_split_to_array(lower(COALESCE(o.post_text, (m.meta ->> 'text'::text))), '[^a-z0-9]+'::text)) AS unnest) z))::numeric / (NULLIF(( SELECT count(*) AS count
               FROM ( SELECT unnest(regexp_split_to_array(lower(u.post_body), '[^a-z0-9]+'::text)) AS unnest
                    UNION
                     SELECT unnest(regexp_split_to_array(lower(COALESCE(o.post_text, (m.meta ->> 'text'::text))), '[^a-z0-9]+'::text)) AS unnest) z), 0))::numeric), 3)
        END AS published_word_similarity,
    ((now() - u.post_published_at) >= '8 days'::interval) AS metrics_7d_mature,
    ((now() - u.post_published_at) >= '14 days'::interval) AS engagers_14d_mature,
    ((now() - u.post_published_at) >= '30 days'::interval) AS bookings_30d_mature
   FROM ((((((u
     LEFT JOIN brain br ON ((br.draft_id = u.draft_id)))
     LEFT JOIN LATERAL ( SELECT o_1.post_text
           FROM own_posts o_1
          WHERE ((u.client_id = 'ivan'::text) AND (o_1.social_id = u.post_key) AND (o_1.post_text IS NOT NULL))
         LIMIT 1) o ON (true))
     LEFT JOIN LATERAL ( SELECT m_1.meta
           FROM client_post_metrics m_1
          WHERE ((m_1.client_id = u.client_id) AND (m_1.social_id = u.post_key) AND (o.post_text IS NULL))
         LIMIT 1) m ON (true))
     LEFT JOIN own_labels ol ON ((ol.draft_id = u.draft_id)))
     LEFT JOIN engagg ea ON (((ea.client_id = u.client_id) AND (ea.post_key = u.post_key))))
     LEFT JOIN LATERAL ( SELECT (EXISTS ( SELECT 1
                   FROM rawpost rp
                  WHERE ((rp.client_id = u.client_id) AND (rp.post_key = u.post_key)))) AS collected) rc ON (true));

drop materialized view public.post_buyer_touches;
create materialized view public.post_buyer_touches as
WITH posts AS (
         SELECT m.id AS post_id,
            m.client_id,
            m.social_id,
            m.published_at,
            m.lead_magnet_slug
           FROM client_post_metrics m
          WHERE ((m.client_id = ANY (ARRAY['ivan'::text, 'risedtc'::text, 'arch'::text])) AND (m.published_at IS NOT NULL))
        ), operators AS (
         SELECT DISTINCT lower(li_member_id(((m.meta -> 'author'::text) ->> 'id'::text))) AS person_key
           FROM client_post_metrics m
          WHERE ((m.client_id = ANY (ARRAY['ivan'::text, 'risedtc'::text, 'arch'::text])) AND (li_member_id(((m.meta -> 'author'::text) ->> 'id'::text)) IS NOT NULL))
        ), pte_src AS (
         SELECT e.id,
            e.post_id,
            e.profile_id,
            e.public_slug,
            e.linkedin_url,
            e.name,
            e.kind,
            e.seen_at,
            (e.icp_score)::numeric AS icp_score
           FROM post_touch_engagers e
          WHERE (EXISTS ( SELECT 1
                   FROM posts p_e
                  WHERE (p_e.post_id = e.post_id)))
        ), cpe_src AS (
         SELECT e.id,
            e.post_id,
            e.profile_id,
            e.public_slug,
            e.linkedin_url,
            e.name,
            e.kind,
            e.seen_at,
            (e.icp_score)::numeric AS icp_score
           FROM client_post_engagers e
        ), pe_src AS (
         SELECT e.id,
            p.post_id,
            e.provider_id,
            e.member_id,
            e.linkedin_url,
            e.name,
            e.engagement_type AS kind,
            e.first_seen_at AS seen_at,
            e.icp_score,
                CASE
                    WHEN ((e.engagement_type = 'comment'::text) AND (COALESCE((e.raw ->> 'date'::text), (e.raw ->> 'createdAt'::text)) ~ '^\d{4}-\d{2}-\d{2}T'::text)) THEN (COALESCE((e.raw ->> 'date'::text), (e.raw ->> 'createdAt'::text)))::timestamp with time zone
                    ELSE NULL::timestamp with time zone
                END AS comment_at
           FROM (post_engagers e
             JOIN posts p ON ((p.social_id = e.post_social_id)))
        ), pvl_src AS (
         SELECT v.id,
            v.seat AS client_id,
            v.viewer_provider_id,
            v.viewer_public_id,
            v.viewer_name,
            v.viewed_at,
            v.icp_pass
           FROM profile_view_log v
          WHERE ((v.seat = ANY (ARRAY['ivan'::text, 'risedtc'::text, 'arch'::text])) AND (v.viewed_at IS NOT NULL))
        ), pros AS (
         SELECT p.id AS prospect_id,
            COALESCE(c.client_id, 'ivan'::text) AS client_id,
            p.name,
            p.linkedin_profile_id,
            p.linkedin_url,
            p.connection_sent_at
           FROM (outreach_prospects p
             JOIN outreach_campaigns c ON ((c.id = p.campaign_id)))
        ), lme_src AS (
         SELECT e.id,
            e.lm_id,
            e.lm_slug,
            e.event_type,
            e.created_at,
            e.linkedin_url,
            e.prospect_id,
            e.session_id
           FROM lm_events e
          WHERE ((e.event_type = ANY (ARRAY['capture'::text, 'complete'::text, 'landing_capture'::text])) AND (NOT COALESCE(e.is_test, false)))
        ), ident_src AS (
         SELECT ('pte:'::text || (pte_src.id)::text) AS ref,
            lower(COALESCE(li_member_id(pte_src.profile_id), li_member_id(pte_src.linkedin_url))) AS mid_raw,
            COALESCE(li_slug(pte_src.public_slug), li_slug(pte_src.linkedin_url)) AS slug
           FROM pte_src
        UNION ALL
         SELECT ('cpe:'::text || (cpe_src.id)::text),
            lower(COALESCE(li_member_id(cpe_src.profile_id), li_member_id(cpe_src.linkedin_url))) AS lower,
            COALESCE(li_slug(cpe_src.public_slug), li_slug(cpe_src.linkedin_url)) AS "coalesce"
           FROM cpe_src
        UNION ALL
         SELECT ('pe:'::text || (pe_src.id)::text),
            lower(COALESCE(li_member_id(pe_src.provider_id), li_member_id(pe_src.member_id), li_member_id(pe_src.linkedin_url))) AS lower,
            li_slug(pe_src.linkedin_url) AS li_slug
           FROM pe_src
        UNION ALL
         SELECT ('pvl:'::text || (pvl_src.id)::text),
            lower(COALESCE(li_member_id(pvl_src.viewer_provider_id), li_member_id(pvl_src.viewer_public_id))) AS lower,
            li_slug(pvl_src.viewer_public_id) AS li_slug
           FROM pvl_src
        UNION ALL
         SELECT ('op:'::text || (pros.prospect_id)::text),
            lower(COALESCE(li_member_id(pros.linkedin_profile_id), li_member_id(pros.linkedin_url))) AS lower,
            li_slug(pros.linkedin_url) AS li_slug
           FROM pros
        UNION ALL
         SELECT ('lme:'::text || (lme_src.id)::text),
            lower(li_member_id(lme_src.linkedin_url)) AS lower,
            li_slug(lme_src.linkedin_url) AS li_slug
           FROM lme_src
        ), bridge AS (
         SELECT ident_src.slug,
            min(ident_src.mid_raw) AS mid
           FROM ident_src
          WHERE ((ident_src.slug IS NOT NULL) AND (ident_src.mid_raw ~~ 'acoa%'::text))
          GROUP BY ident_src.slug
         HAVING (count(DISTINCT ident_src.mid_raw) = 1)
        ), ident AS (
         SELECT s.ref,
                CASE
                    WHEN (s.mid_raw ~~ 'acoa%'::text) THEN s.mid_raw
                    WHEN (b.mid IS NOT NULL) THEN b.mid
                    WHEN (s.mid_raw IS NOT NULL) THEN s.mid_raw
                    ELSE s.slug
                END AS person_key,
                CASE
                    WHEN (s.mid_raw ~~ 'acoa%'::text) THEN 'member_id'::text
                    WHEN (b.mid IS NOT NULL) THEN 'slug_bridged_member_id'::text
                    WHEN (s.mid_raw IS NOT NULL) THEN 'member_id'::text
                    WHEN (s.slug IS NOT NULL) THEN 'slug'::text
                    ELSE NULL::text
                END AS id_basis
           FROM (ident_src s
             LEFT JOIN bridge b ON ((b.slug = s.slug)))
        ), eng_rows AS (
         SELECT p.client_id,
            p.post_id,
            p.social_id,
            p.published_at,
            ('post_touch_engagers:'::text || (x.id)::text) AS ref,
            ('pte:'::text || (x.id)::text) AS iref,
            x.name,
            x.kind,
            x.seen_at AS at,
            false AS at_exact,
            x.icp_score
           FROM (pte_src x
             JOIN posts p ON ((p.post_id = x.post_id)))
        UNION ALL
         SELECT p.client_id,
            p.post_id,
            p.social_id,
            p.published_at,
            ('client_post_engagers:'::text || (x.id)::text),
            ('cpe:'::text || (x.id)::text),
            x.name,
            x.kind,
            x.seen_at,
            false,
            x.icp_score
           FROM (cpe_src x
             JOIN posts p ON ((p.post_id = x.post_id)))
        UNION ALL
         SELECT p.client_id,
            p.post_id,
            p.social_id,
            p.published_at,
            ('post_engagers:'::text || (x.id)::text),
            ('pe:'::text || (x.id)::text),
            x.name,
            x.kind,
            COALESCE(x.comment_at, x.seen_at) AS "coalesce",
            (x.comment_at IS NOT NULL),
            x.icp_score
           FROM (pe_src x
             JOIN posts p ON ((p.post_id = x.post_id)))
        ), eng_k AS (
         SELECT r.client_id,
            r.post_id,
            r.social_id,
            r.published_at,
            r.ref,
            r.iref,
            r.name,
            r.kind,
            r.at,
            r.at_exact,
            r.icp_score,
            i.person_key,
            i.id_basis,
            COALESCE(i.person_key, ('name:'::text || lower(btrim(r.name)))) AS nat_key
           FROM (eng_rows r
             LEFT JOIN ident i ON ((i.ref = r.iref)))
          WHERE ((i.person_key IS NOT NULL) OR (NULLIF(btrim(r.name), ''::text) IS NOT NULL))
        ), eng_touch AS (
         SELECT eng_k.client_id,
            eng_k.post_id,
            eng_k.social_id,
            eng_k.published_at,
            eng_k.nat_key,
            min(eng_k.person_key) AS person_key,
            (array_agg(eng_k.name ORDER BY eng_k.at) FILTER (WHERE (NULLIF(btrim(eng_k.name), ''::text) IS NOT NULL)))[1] AS person_name,
            min(eng_k.at) AS touch_at,
                CASE
                    WHEN (array_agg(eng_k.at_exact ORDER BY eng_k.at, eng_k.at_exact DESC))[1] THEN 'event_time'::text
                    ELSE 'first_observed'::text
                END AS touch_at_basis,
            (array_agg(eng_k.id_basis ORDER BY
                CASE eng_k.id_basis
                    WHEN 'member_id'::text THEN 1
                    WHEN 'slug_bridged_member_id'::text THEN 2
                    WHEN 'slug'::text THEN 3
                    ELSE 4
                END))[1] AS id_basis,
            array_agg(DISTINCT eng_k.ref ORDER BY eng_k.ref) AS source_refs,
            string_agg(DISTINCT eng_k.kind, ','::text ORDER BY eng_k.kind) AS kinds,
            max(eng_k.icp_score) AS icp_score
           FROM eng_k
          GROUP BY eng_k.client_id, eng_k.post_id, eng_k.social_id, eng_k.published_at, eng_k.nat_key
        ), engaged AS (
         SELECT eng_touch.client_id,
            eng_touch.post_id,
            eng_touch.social_id,
            eng_touch.published_at,
            eng_touch.person_key,
            eng_touch.touch_at AS engaged_seen_at,
            eng_touch.touch_at_basis AS engaged_at_basis
           FROM eng_touch
          WHERE (eng_touch.person_key IS NOT NULL)
        ), pv_rows AS (
         SELECT v.client_id,
            ('profile_view_log:'::text || (v.id)::text) AS ref,
            i.person_key,
            i.id_basis,
            v.viewer_name AS name,
            v.viewed_at,
            v.icp_pass,
            COALESCE(i.person_key, ('name:'::text || lower(btrim(v.viewer_name)))) AS nat_key
           FROM (pvl_src v
             LEFT JOIN ident i ON ((i.ref = ('pvl:'::text || (v.id)::text))))
          WHERE ((i.person_key IS NOT NULL) OR (NULLIF(btrim(v.viewer_name), ''::text) IS NOT NULL))
        ), pv_high_rows AS (
         SELECT e.client_id,
            e.post_id,
            e.social_id,
            e.published_at,
            r.person_key,
            r.id_basis,
            r.name,
            r.viewed_at,
            r.ref,
            r.icp_pass,
            e.engaged_seen_at,
            r.nat_key
           FROM (pv_rows r
             JOIN engaged e ON (((e.client_id = r.client_id) AND (e.person_key = r.person_key) AND ((r.viewed_at >= e.published_at) AND (r.viewed_at <= (e.published_at + '14 days'::interval))))))
        ), pv_high AS (
         SELECT pv_high_rows.client_id,
            pv_high_rows.post_id,
            pv_high_rows.social_id,
            pv_high_rows.published_at,
            pv_high_rows.nat_key,
            min(pv_high_rows.person_key) AS person_key,
            min(pv_high_rows.id_basis) AS id_basis,
            (array_agg(pv_high_rows.name ORDER BY pv_high_rows.viewed_at))[1] AS person_name,
            min(pv_high_rows.viewed_at) AS touch_at,
            bool_or(pv_high_rows.icp_pass) AS icp_pass,
            min(pv_high_rows.engaged_seen_at) AS engaged_seen_at,
            array_agg(DISTINCT pv_high_rows.ref ORDER BY pv_high_rows.ref) AS source_refs
           FROM pv_high_rows
          GROUP BY pv_high_rows.client_id, pv_high_rows.post_id, pv_high_rows.social_id, pv_high_rows.published_at, pv_high_rows.nat_key
        ), pv_low_rows AS (
         SELECT np.client_id,
            np.post_id,
            np.social_id,
            np.published_at,
            r.person_key,
            r.id_basis,
            r.name,
            r.viewed_at,
            r.ref,
            r.icp_pass,
            r.nat_key
           FROM (pv_rows r
             JOIN LATERAL ( SELECT p.client_id,
                    p.post_id,
                    p.social_id,
                    p.published_at
                   FROM posts p
                  WHERE ((p.client_id = r.client_id) AND (p.published_at <= r.viewed_at))
                  ORDER BY p.published_at DESC
                 LIMIT 1) np ON (true))
          WHERE ((r.viewed_at <= (np.published_at + '14 days'::interval)) AND (NOT (EXISTS ( SELECT 1
                   FROM pv_high_rows h
                  WHERE (h.ref = r.ref)))))
        ), pv_low AS (
         SELECT pv_low_rows.client_id,
            pv_low_rows.post_id,
            pv_low_rows.social_id,
            pv_low_rows.published_at,
            pv_low_rows.nat_key,
            min(pv_low_rows.person_key) AS person_key,
            (array_agg(pv_low_rows.name ORDER BY pv_low_rows.viewed_at))[1] AS person_name,
            min(pv_low_rows.viewed_at) AS touch_at,
            bool_or(pv_low_rows.icp_pass) AS icp_pass,
            array_agg(DISTINCT pv_low_rows.ref ORDER BY pv_low_rows.ref) AS source_refs
           FROM pv_low_rows
          GROUP BY pv_low_rows.client_id, pv_low_rows.post_id, pv_low_rows.social_id, pv_low_rows.published_at, pv_low_rows.nat_key
        ), pros_k AS (
         SELECT pr.prospect_id,
            pr.client_id,
            pr.name,
            pr.linkedin_profile_id,
            pr.linkedin_url,
            pr.connection_sent_at,
            i.person_key,
            i.id_basis
           FROM (pros pr
             LEFT JOIN ident i ON ((i.ref = ('op:'::text || (pr.prospect_id)::text))))
        ), outb AS (
         SELECT pk.client_id,
            pk.person_key,
            COALESCE(m.sent_at, m.created_at) AS at,
            'outbound_message'::text AS kind
           FROM (outreach_messages m
             JOIN pros_k pk ON ((pk.prospect_id = m.prospect_id)))
          WHERE ((m.direction = 'outbound'::text) AND (pk.person_key IS NOT NULL))
        UNION ALL
         SELECT pros_k.client_id,
            pros_k.person_key,
            pros_k.connection_sent_at,
            'connection_invite'::text
           FROM pros_k
          WHERE ((pros_k.connection_sent_at IS NOT NULL) AND (pros_k.person_key IS NOT NULL))
        ), outb_first AS (
         SELECT outb.client_id,
            outb.person_key,
            min(outb.at) AS first_out_at,
            (array_agg(outb.kind ORDER BY outb.at, outb.kind))[1] AS first_out_kind
           FROM outb
          WHERE (outb.at IS NOT NULL)
          GROUP BY outb.client_id, outb.person_key
        ), inb AS (
         SELECT pk.client_id,
            pk.person_key,
            pk.id_basis,
            pk.name,
            m.id AS message_id,
            COALESCE(m.sent_at, m.created_at) AS at,
            m.message_type,
            COALESCE(m.is_reaction, false) AS is_reaction
           FROM (outreach_messages m
             JOIN pros_k pk ON ((pk.prospect_id = m.prospect_id)))
          WHERE ((m.direction = 'inbound'::text) AND (pk.person_key IS NOT NULL))
        ), dm_rows AS (
         SELECT e.client_id,
            e.post_id,
            e.social_id,
            e.published_at,
            i.person_key,
            i.id_basis,
            i.name,
            i.at,
            i.message_id,
            i.message_type,
            i.is_reaction,
            e.engaged_seen_at
           FROM (inb i
             JOIN engaged e ON (((e.client_id = i.client_id) AND (e.person_key = i.person_key) AND ((i.at >= e.published_at) AND (i.at <= (e.published_at + '14 days'::interval))))))
        ), dm_touch AS (
         SELECT d.client_id,
            d.post_id,
            d.social_id,
            d.published_at,
            d.person_key,
            min(d.id_basis) AS id_basis,
            (array_agg(d.name ORDER BY d.at))[1] AS person_name,
            min(d.at) AS touch_at,
            array_agg(('outreach_messages:'::text || (d.message_id)::text) ORDER BY d.at) AS source_refs,
            (((array_agg((d.message_type ||
                CASE
                    WHEN d.is_reaction THEN ',reaction'::text
                    ELSE ''::text
                END) ORDER BY d.at))[1] || ';inbound_in_window='::text) || (count(*))::text) AS detail,
            min(d.engaged_seen_at) AS engaged_seen_at
           FROM dm_rows d
          GROUP BY d.client_id, d.post_id, d.social_id, d.published_at, d.person_key
        ), dm_final AS (
         SELECT t_1.client_id,
            t_1.post_id,
            t_1.social_id,
            t_1.published_at,
            t_1.person_key,
            t_1.id_basis,
            t_1.person_name,
            t_1.touch_at,
            t_1.source_refs,
            t_1.detail,
            t_1.engaged_seen_at,
                CASE
                    WHEN (o.first_out_at < t_1.touch_at) THEN o.first_out_at
                    ELSE NULL::timestamp with time zone
                END AS first_out_at,
                CASE
                    WHEN (o.first_out_at < t_1.touch_at) THEN o.first_out_kind
                    ELSE NULL::text
                END AS first_out_kind
           FROM (dm_touch t_1
             LEFT JOIN outb_first o ON (((o.client_id = t_1.client_id) AND (o.person_key = t_1.person_key))))
        ), lm_link AS (
         SELECT p.client_id,
            p.post_id,
            p.social_id,
            p.published_at,
            lm.slug AS lm_slug,
            lm.id AS lm_id,
            'lm_post_link_social_id'::text AS basis
           FROM (posts p
             JOIN lead_magnets lm ON ((lm.linkedin_social_id = p.social_id)))
        UNION ALL
         SELECT p.client_id,
            p.post_id,
            p.social_id,
            p.published_at,
            p.lead_magnet_slug,
            NULL::uuid AS uuid,
            'lm_post_link_slug'::text
           FROM posts p
          WHERE (p.lead_magnet_slug IS NOT NULL)
        ), lm_rows AS (
         SELECT l.client_id,
            l.post_id,
            l.social_id,
            l.published_at,
            l.basis,
            e.id AS event_id,
            e.event_type,
            e.created_at AS at,
            COALESCE(il.person_key, ip.person_key) AS person_key,
            COALESCE(il.id_basis, ip.id_basis) AS id_basis,
            pk.name,
            COALESCE(il.person_key, ip.person_key, ('session:'::text || NULLIF(btrim(e.session_id), ''::text)), ('event:'::text || (e.id)::text)) AS nat_key
           FROM ((((lme_src e
             JOIN lm_link l ON ((((e.lm_slug = l.lm_slug) OR ((l.lm_id IS NOT NULL) AND (e.lm_id = l.lm_id))) AND ((e.created_at >= l.published_at) AND (e.created_at <= (l.published_at + '14 days'::interval))))))
             LEFT JOIN ident il ON ((il.ref = ('lme:'::text || (e.id)::text))))
             LEFT JOIN pros_k pk ON ((pk.prospect_id = e.prospect_id)))
             LEFT JOIN ident ip ON ((ip.ref = ('op:'::text || (e.prospect_id)::text))))
        ), lm_touch AS (
         SELECT lm_rows.client_id,
            lm_rows.post_id,
            lm_rows.social_id,
            lm_rows.published_at,
            lm_rows.nat_key,
            min(lm_rows.person_key) AS person_key,
            min(lm_rows.id_basis) AS id_basis,
            (array_agg(lm_rows.name ORDER BY lm_rows.at) FILTER (WHERE (lm_rows.name IS NOT NULL)))[1] AS person_name,
            min(lm_rows.at) AS touch_at,
            min(lm_rows.basis) AS basis,
            array_agg(DISTINCT ('lm_events:'::text || (lm_rows.event_id)::text)) AS source_refs,
            string_agg(DISTINCT lm_rows.event_type, ','::text ORDER BY lm_rows.event_type) AS detail
           FROM lm_rows
          GROUP BY lm_rows.client_id, lm_rows.post_id, lm_rows.social_id, lm_rows.published_at, lm_rows.nat_key
        ), bk AS (
         SELECT b.client_id,
            b.meeting_id,
            b.booked_at,
            b.meeting_outcome,
            pk.person_key,
            pk.id_basis,
            COALESCE(NULLIF(btrim(b.booker_name), ''::text), pk.name) AS name
           FROM (booking_attributions b
             JOIN pros_k pk ON (((pk.prospect_id = b.prospect_id) AND (pk.client_id = b.client_id))))
          WHERE ((b.prospect_id IS NOT NULL) AND (b.booked_at IS NOT NULL) AND (pk.person_key IS NOT NULL))
        ), prior_touch AS (
         SELECT engaged.client_id,
            engaged.post_id,
            engaged.person_key,
            engaged.engaged_seen_at AS at,
            (engaged.engaged_at_basis = 'event_time'::text) AS at_exact
           FROM engaged
        UNION ALL
         SELECT pv_high.client_id,
            pv_high.post_id,
            pv_high.person_key,
            pv_high.touch_at,
            true
           FROM pv_high
          WHERE (pv_high.person_key IS NOT NULL)
        UNION ALL
         SELECT dm_touch.client_id,
            dm_touch.post_id,
            dm_touch.person_key,
            dm_touch.touch_at,
            true
           FROM dm_touch
        ), bk_rows AS (
         SELECT e.client_id,
            e.post_id,
            e.social_id,
            e.published_at,
            k.person_key,
            k.id_basis,
            k.name,
            k.meeting_id,
            k.booked_at,
            k.meeting_outcome,
            bool_or((pt.at < k.booked_at)) AS observed_before,
            bool_or(((NOT pt.at_exact) AND (pt.at >= k.booked_at))) AS order_unknown
           FROM ((bk k
             JOIN engaged e ON (((e.client_id = k.client_id) AND (e.person_key = k.person_key) AND ((k.booked_at >= e.published_at) AND (k.booked_at <= (e.published_at + '14 days'::interval))))))
             JOIN prior_touch pt ON (((pt.client_id = e.client_id) AND (pt.post_id = e.post_id) AND (pt.person_key = k.person_key))))
          GROUP BY e.client_id, e.post_id, e.social_id, e.published_at, k.person_key, k.id_basis, k.name, k.meeting_id, k.booked_at, k.meeting_outcome
        ), bk_final AS (
         SELECT r.client_id,
            r.post_id,
            r.social_id,
            r.published_at,
            r.person_key,
            r.id_basis,
            r.name,
            r.meeting_id,
            r.booked_at,
            r.meeting_outcome,
            r.observed_before,
            r.order_unknown,
                CASE
                    WHEN (o.first_out_at < r.booked_at) THEN o.first_out_at
                    ELSE NULL::timestamp with time zone
                END AS first_out_at,
                CASE
                    WHEN (o.first_out_at < r.booked_at) THEN o.first_out_kind
                    ELSE NULL::text
                END AS first_out_kind
           FROM (bk_rows r
             LEFT JOIN outb_first o ON (((o.client_id = r.client_id) AND (o.person_key = r.person_key))))
          WHERE (r.observed_before OR r.order_unknown)
        ), touches AS (
         SELECT eng_touch.client_id,
            eng_touch.post_id,
            eng_touch.social_id,
            eng_touch.published_at,
            eng_touch.person_key,
            eng_touch.person_name,
            'engager'::text AS touch_type,
            eng_touch.touch_at,
            eng_touch.touch_at_basis,
            'organic'::text AS origin,
            'not_evaluated'::text AS origin_basis,
            COALESCE(eng_touch.id_basis, 'name_only'::text) AS match_basis,
                CASE
                    WHEN (eng_touch.person_key IS NOT NULL) THEN 'exact'::text
                    ELSE 'medium'::text
                END AS match_confidence,
            NULL::text AS order_basis,
                CASE
                    WHEN (eng_touch.person_key IS NULL) THEN 'identity_not_normalizable'::text
                    ELSE NULL::text
                END AS person_unresolved_reason,
            NULL::text AS post_unresolved_reason,
            eng_touch.source_refs,
            eng_touch.kinds AS touch_detail,
            eng_touch.icp_score,
            NULL::boolean AS icp_pass,
            eng_touch.nat_key
           FROM eng_touch
        UNION ALL
         SELECT pv_high.client_id,
            pv_high.post_id,
            pv_high.social_id,
            pv_high.published_at,
            pv_high.person_key,
            pv_high.person_name,
            'profile_view'::text,
            pv_high.touch_at,
            'event_time'::text,
            'organic'::text,
            'not_evaluated'::text,
            pv_high.id_basis,
            'high'::text,
                CASE
                    WHEN (pv_high.engaged_seen_at <= pv_high.touch_at) THEN 'engagement_observed_before'::text
                    ELSE 'engagement_order_unknown'::text
                END AS "case",
            NULL::text,
            NULL::text,
            pv_high.source_refs,
            'engaged_this_post'::text,
            NULL::numeric,
            pv_high.icp_pass,
            pv_high.nat_key
           FROM pv_high
        UNION ALL
         SELECT pv_low.client_id,
            pv_low.post_id,
            pv_low.social_id,
            pv_low.published_at,
            pv_low.person_key,
            pv_low.person_name,
            'profile_view'::text,
            pv_low.touch_at,
            'event_time'::text,
            'organic'::text,
            'not_evaluated'::text,
            'time_window_nearest_post'::text,
            'low'::text,
            NULL::text,
                CASE
                    WHEN (pv_low.person_key IS NULL) THEN 'identity_not_normalizable'::text
                    ELSE NULL::text
                END AS "case",
            'no_direct_post_link_nearest_prior_post'::text,
            pv_low.source_refs,
            'nearest_prior_post'::text,
            NULL::numeric,
            pv_low.icp_pass,
            pv_low.nat_key
           FROM pv_low
        UNION ALL
         SELECT dm_final.client_id,
            dm_final.post_id,
            dm_final.social_id,
            dm_final.published_at,
            dm_final.person_key,
            dm_final.person_name,
            'inbound_dm'::text,
            dm_final.touch_at,
            'event_time'::text,
                CASE
                    WHEN (dm_final.first_out_at IS NOT NULL) THEN 'outbound_reply'::text
                    ELSE 'organic'::text
                END AS "case",
                CASE
                    WHEN (dm_final.first_out_at IS NOT NULL) THEN ('after_'::text || dm_final.first_out_kind)
                    ELSE 'no_outbound_before'::text
                END AS "case",
            dm_final.id_basis,
                CASE
                    WHEN (dm_final.engaged_seen_at <= dm_final.touch_at) THEN 'high'::text
                    ELSE 'medium'::text
                END AS "case",
                CASE
                    WHEN (dm_final.engaged_seen_at <= dm_final.touch_at) THEN 'engagement_observed_before'::text
                    ELSE 'engagement_order_unknown'::text
                END AS "case",
            NULL::text,
            NULL::text,
            dm_final.source_refs,
            dm_final.detail,
            NULL::numeric,
            NULL::boolean,
            dm_final.person_key
           FROM dm_final
        UNION ALL
         SELECT lm_touch.client_id,
            lm_touch.post_id,
            lm_touch.social_id,
            lm_touch.published_at,
            lm_touch.person_key,
            lm_touch.person_name,
            'lm_capture'::text,
            lm_touch.touch_at,
            'event_time'::text,
            'organic'::text,
            'not_evaluated'::text,
            lm_touch.basis,
            'medium'::text,
            NULL::text,
                CASE
                    WHEN (lm_touch.person_key IS NULL) THEN 'lm_event_no_identity'::text
                    ELSE NULL::text
                END AS "case",
            NULL::text,
            lm_touch.source_refs,
            lm_touch.detail,
            NULL::numeric,
            NULL::boolean,
            lm_touch.nat_key
           FROM lm_touch
        UNION ALL
         SELECT bk_final.client_id,
            bk_final.post_id,
            bk_final.social_id,
            bk_final.published_at,
            bk_final.person_key,
            bk_final.name,
            'booking'::text,
            bk_final.booked_at,
            'event_time'::text,
                CASE
                    WHEN (bk_final.first_out_at IS NOT NULL) THEN 'outbound_reply'::text
                    ELSE 'organic'::text
                END AS "case",
                CASE
                    WHEN (bk_final.first_out_at IS NOT NULL) THEN ('after_'::text || bk_final.first_out_kind)
                    ELSE 'no_outbound_before'::text
                END AS "case",
            bk_final.id_basis,
                CASE
                    WHEN bk_final.observed_before THEN 'high'::text
                    ELSE 'low'::text
                END AS "case",
                CASE
                    WHEN bk_final.observed_before THEN 'touch_observed_before'::text
                    ELSE 'engagement_order_unknown'::text
                END AS "case",
            NULL::text,
            NULL::text,
            ARRAY[('booking_attributions:'::text || bk_final.meeting_id)] AS "array",
            COALESCE(bk_final.meeting_outcome, 'no_outcome'::text) AS "coalesce",
            NULL::numeric,
            NULL::boolean,
            ((bk_final.person_key || '|'::text) || bk_final.meeting_id)
           FROM bk_final
        )
 SELECT md5((((((post_id)::text || '|'::text) || touch_type) || '|'::text) || nat_key)) AS touch_id,
    client_id,
    post_id,
    social_id,
    published_at,
    person_key,
    person_name,
    touch_type,
    touch_at,
    touch_at_basis,
    round((EXTRACT(epoch FROM (touch_at - published_at)) / 86400.0), 3) AS days_after,
    origin,
    origin_basis,
    match_basis,
    match_confidence,
    order_basis,
    person_unresolved_reason,
    post_unresolved_reason,
    source_refs,
    touch_detail,
    icp_score,
    icp_pass,
    'engaged_before'::text AS relation,
    now() AS refreshed_at
   FROM touches t
  WHERE ((person_key IS NULL) OR (NOT (person_key IN ( SELECT o.person_key
           FROM operators o))));
create unique index post_buyer_touches_touch_id_uidx on public.post_buyer_touches using btree (touch_id);
create index post_buyer_touches_post_idx on public.post_buyer_touches using btree (client_id, post_id, touch_type);
revoke all on public.post_buyer_touches from anon, authenticated;
grant all on public.post_buyer_touches to service_role;

CREATE OR REPLACE FUNCTION public.cb22_promote(p_gate text, p_mode text, p_run_key text, p_payload jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare
  -- PREREG-PROMOTION.json (pre-registered; change = new version + new prereg)
  -- CB-27 (PREREG-CB27 promotion): the judge version is per client, public.cb27_judge_version(client); Ivan stays on cb22-fit-v1.
  c_window_days constant int := 21;
  c_strong_floor constant numeric := 5.0;
  c_fit_review constant int := 8;
  c_fit_recommend constant int := 7;         -- CB-30c (2026-09-30): 6 -> 7 for risedtc/arch; the rubric's 5-6 band means "needs a stretch"
  c_fit_check constant int := 6;             -- CB-30c: every post Inputs can show (fit >= 6) gets the why-it-took-off check, all three clients
  c_fit_recommend_ivan constant int := 7;  -- CB-23 PREREG-PROMOTION.amend-2: Ivan's Recommended bar 6 -> 7
  c_cap_review constant int := 3;
  c_cap_recommend constant int := 5;
  c_media_min_chars constant int := 60;
  c_media_min_words constant int := 8;
  c_settle_days constant int := 5;          -- CB-27: a lane post is eligible once >= 5 days old at its likes read
  c_seller_days constant int := 90;         -- CB-27: seller checks are cached 90 days
  -- CB-30 (2026-09-30, Ivan "can't you apply it now"): risedtc/arch only. Before a post is promoted, Opus answers "did the likes come from
  -- the post's own idea, and is the idea about the reader's world?" (cb27_prompts 'cb30-reach-v1', stored per post in cb30_post_checks).
  -- engagement <> 'idea' or topic = 'stretch' => hold. No check yet => hold ('check pending'); never a default.
  -- CB-30c: Ivan's lane gets the same check (engagement + topic only; his personal lane is broad, so audience is not applied to him).
  -- CB-30b (same day, Ivan "yes"): prompt 'cb30-reach-v2' adds audience (reader|adjacent|other; other => hold), and every risedtc/arch post
  -- must beat its author's own median likes by >= 3x: lift for watched/steady rows, cb30_author_baselines (Apify, cached 30 d) for search rows.
  c_min_lift constant numeric := 3.0;
  c_baseline_days constant int := 30;
  c_identity constant text := '(ivan-?manfredi|ivanmanfre|iv[aá]n manfredi|mattan-?danino|mattan danino|risedtc|davorin-?smit|davorin smit|billy-?mackie|billy mackie|david-?dinsmore|david dinsmore)';
  v_week date := (date_trunc('week', now() at time zone 'UTC'))::date;
  v_client text; v_rows jsonb; v_r jsonb; v_c record; v_prompt text; v_brief text; v_policy jsonb; v_tpl text;
  v_out jsonb := '{}'::jsonb; v_list jsonb; v_j jsonb; v_n int; v_bad int; v_ok int;
  v_rev_week int; v_rec_week int; v_rank int; v_ref text; v_id uuid; v_first text; v_lines text[]; v_i int;
  v_name text; v_title text; v_body text; v_top_author text; v_top_lift numeric; v_buyers text; v_promoted int; v_created int;
  v_summary jsonb := '{}'::jsonb;
  v_clients text[];
  v_rec_bar int; v_recommended int;
  v_ver text; v_line numeric; v_staged int; v_note text; v_src text; v_label text; v_pv text;
begin
  if not public.operator_gate_ok(p_gate) then raise exception 'unauthorized'; end if;
  -- An explicit scope is a restriction, never a hint. Validate it before building pools or writing judgments.
  if p_payload ? 'clients' then
    if jsonb_typeof(p_payload->'clients') is distinct from 'array' then raise exception 'invalid client scope'; end if;
    if jsonb_array_length(p_payload->'clients')=0 or exists (
      select 1 from jsonb_array_elements(p_payload->'clients') x
      where jsonb_typeof(x)<>'string' or x#>>'{}' not in ('ivan','risedtc','arch','swishdm')) then
      raise exception 'invalid client scope';
    end if;
  end if;
  if p_mode in ('judgments','sellers','checks','baselines') then
    if jsonb_typeof(coalesce(p_payload->case when p_mode='judgments' then 'judgments' when p_mode='baselines' then 'rows' else 'checks' end,'[]'::jsonb)) is distinct from 'array' then
      raise exception 'invalid scoped rows';
    end if;
    if exists (
      select 1 from jsonb_array_elements(coalesce(p_payload->case when p_mode='judgments' then 'judgments' when p_mode='baselines' then 'rows' else 'checks' end,'[]'::jsonb)) x
      where coalesce(x->>'client','') not in ('ivan','risedtc','arch','swishdm')
        or (p_mode in ('sellers','baselines') and x->>'client' not in ('risedtc','arch'))
        or (p_payload ? 'clients' and not (p_payload->'clients' @> jsonb_build_array(x->>'client')))) then
      raise exception 'row outside client scope';
    end if;
  end if;

  if p_mode not in ('prompt', 'pool', 'judgments', 'dry', 'apply', 'sellers_pool', 'sellers', 'checks_pool', 'checks', 'baselines_pool', 'baselines') then raise exception 'unknown mode'; end if;
  if p_mode in ('dry', 'apply', 'judgments', 'sellers', 'checks', 'baselines') and coalesce(btrim(p_run_key), '') = '' then raise exception 'run_key required'; end if;
  -- CB-22's guard kept for every mode (H2 r1 finding 9): no judge prompt row, no promotion
  if not exists (select 1 from public.cb22_fit_prompt where version = public.cb27_judge_version('ivan')) then raise exception 'judge prompt missing'; end if;

  if p_mode = 'prompt' then
    v_client := p_payload ->> 'client';
    if v_client is null or v_client not in ('ivan', 'risedtc', 'arch', 'swishdm') then raise exception 'unknown seat'; end if;
    v_ver := public.cb27_judge_version(v_client);
    select body into v_tpl from public.cb22_fit_prompt where version = v_ver;
    if v_tpl is null then raise exception 'judge prompt missing'; end if;
    select brief into v_brief from public.cb22_fit_brief_v where client_id = v_client;
    if v_brief is null then raise exception 'no adopted strategy for %', v_client; end if;
    if v_ver = 'cb22-fit-v2' then
      -- fit-v2: the brief minus the pre-registered calendar-capacity lines (exact whole-line match, order kept)
      v_brief := array_to_string(array(select l from unnest(string_to_array(v_brief, E'\n')) with ordinality u(l, i)
                                        where not exists (select 1 from public.cb27_fit_v2_brief_strip s where s.client_id = v_client and s.line = u.l)
                                        order by u.i), E'\n');
    end if;
    v_prompt := replace(replace(replace(replace(v_tpl, '{{BRIEF}}', v_brief), '{{PLATFORM}}', coalesce(p_payload ->> 'platform', 'linkedin')),
                  '{{LANE_LINE}}', case when v_client = 'ivan'
                    then 'Also name the lane: "service" (LinkedIn inbound and outbound for agency founders) or "personal_reach" (Ivan''s own identity and life, Poland as the polemic arm), or "none".'
                    else 'Set lane to "client" when fit is 5 or more, else "none".' end),
                  '{{TEXT}}', left(coalesce(p_payload ->> 'text', ''), 3000));
    return jsonb_build_object('ok', true, 'judge_version', v_ver, 'prompt', v_prompt,
                              'prompt_sha256', encode(extensions.digest(v_prompt, 'sha256'), 'hex'));
  end if;

  -- payload.clients limits a pool/dry/apply call to some clients (one per call keeps each call far under the 8 s
  -- PostgREST statement timeout); absent = all three.
  v_clients := coalesce((select array_agg(x) from jsonb_array_elements_text(p_payload -> 'clients') x where x in ('ivan', 'risedtc', 'arch', 'swishdm')),
                        case when p_payload ? 'clients' then array[]::text[] else array['ivan', 'risedtc', 'arch', 'swishdm'] end);
  if p_mode = 'judgments' then
    v_clients := coalesce((select array_agg(distinct x ->> 'client') from jsonb_array_elements(coalesce(p_payload -> 'judgments', '[]'::jsonb)) x
                            where x ->> 'client' in ('ivan', 'risedtc', 'arch', 'swishdm')), array[]::text[]);
  end if;
  if p_mode in ('sellers', 'checks', 'baselines') then
    v_clients := coalesce((select array_agg(distinct x ->> 'client') from jsonb_array_elements(coalesce(p_payload -> case when p_mode = 'baselines' then 'rows' else 'checks' end, '[]'::jsonb)) x
                            where x ->> 'client' in ('risedtc', 'arch') or (p_mode = 'checks' and x ->> 'client' in ('ivan', 'swishdm'))), array[]::text[]);
  end if;
  -- One candidate table for every other mode, rebuilt per call (no state kept between calls).
  -- CB-27 columns: sources (outlier | steady | search), is_eligible, likes_line, author_info, personal.
  create temp table if not exists cb22_cand (
    client_id text, platform text, post_id text, author text, author_key text, text text, url text,
    published_at timestamptz, lift numeric, likes numeric, has_idea boolean, blocked text, row jsonb,
    strong_threshold numeric, is_strong boolean, prompt text, prompt_sha256 text,
    sources text[], is_eligible boolean, likes_line numeric, author_info text, personal boolean
  ) on commit drop;
  truncate pg_temp.cb22_cand;

  foreach v_client in array v_clients loop
    continue when not public.lane_allowed(v_client);
    v_rows := public.operator_outliers(p_gate, v_client, 'all', null) -> 'rows';
    insert into pg_temp.cb22_cand (client_id, platform, post_id, author, author_key, text, url, published_at, lift, likes, has_idea, row, sources, personal)
    select v_client, r ->> 'platform', r ->> 'post_id', r ->> 'author', r ->> 'author_key', r ->> 'text', r ->> 'url',
           (r ->> 'published_at')::timestamptz, (r ->> 'lift')::numeric, (r ->> 'likes')::numeric,
           (r -> 'idea') is not null and jsonb_typeof(r -> 'idea') = 'object', r, array['outlier'], coalesce((r ->> 'personal')::boolean, false)
      from jsonb_array_elements(coalesce(v_rows, '[]'::jsonb)) r;
    -- strong threshold per client x platform, from the whole current study: max(floor, median lift of its outliers)
    update pg_temp.cb22_cand c set strong_threshold = t.th
      from (select platform, greatest(c_strong_floor, percentile_cont(0.5) within group (order by lift::float8))::numeric as th
              from pg_temp.cb22_cand where client_id = v_client group by platform) t
     where c.client_id = v_client and c.platform = t.platform;
  end loop;

  -- keep the window only (the threshold above was read from the whole study first)
  delete from pg_temp.cb22_cand where published_at is null or published_at < now() - make_interval(days => c_window_days);
  update pg_temp.cb22_cand set is_strong = coalesce(lift >= strong_threshold, false) where true;   -- PostgREST safeupdate needs a WHERE
  update pg_temp.cb22_cand set is_eligible = is_strong where true;

  -- CB-27: risedtc/arch only. Steady-strong (a watched author's LinkedIn post in the current study, likes >= the client's line; CB-28:
  -- 3x outliers included) and lane posts (cb27_posts over the line, >= 5 days old at their likes read). One row per post id; sources merged.
  foreach v_client in array v_clients loop
    continue when v_client not in ('risedtc', 'arch', 'swishdm') or not public.lane_allowed(v_client);
    select percentile_cont(0.5) within group (order by s.likes::float8)::numeric into v_line
      from public.outlier_post_scores s join public.outlier_current_study_v c on c.client_id = s.client_id and c.study_id = s.study_id
     where s.client_id = v_client and s.is_outlier_3x;
    update pg_temp.cb22_cand set likes_line = v_line where client_id = v_client;
    continue when v_line is null;
    -- CB-28 amendment (PREREG-CB28 amendment_steady): the steady clause no longer excludes 3x outliers. A watched 3x outlier already in the
    -- set that is under the strong line but at or over the likes line is steady-strong (same row, source merged).
    update pg_temp.cb22_cand x set sources = x.sources || array['steady'], is_eligible = true
      from public.outlier_post_scores s join public.outlier_current_study_v st on st.client_id = s.client_id and st.study_id = s.study_id
     where x.client_id = v_client and x.platform = 'linkedin' and not x.is_strong and not ('steady' = any(x.sources))
       and s.client_id = v_client and s.post_ref = x.post_id and s.likes >= v_line and s.published_at >= now() - make_interval(days => c_window_days);
    insert into pg_temp.cb22_cand (client_id, platform, post_id, author, author_key, text, url, published_at, lift, likes, has_idea, row,
                                   strong_threshold, is_strong, sources, is_eligible, likes_line, personal)
    select v_client, 'linkedin', s.post_ref, coalesce(nm.n, initcap(replace(regexp_replace(s.author_ref, '-[0-9a-z]*[0-9][0-9a-z]*$', ''), '-', ' '))),
           s.author_ref, cv.post_text, cv.source_url, s.published_at, s.ratio, s.likes, false,
           jsonb_build_object('likes', s.likes, 'reposts', s.reposts, 'comments', s.comments, 'lift', round(s.ratio, 2), 'baseline', round(s.trailing_median, 1),
                              'baseline_n', s.trailing_n),
           null, false, array['steady'], true, v_line, coalesce(lab.personal, false)
      from public.outlier_post_scores s
      join public.outlier_current_study_v st on st.client_id = s.client_id and st.study_id = s.study_id
      left join public.outlier_corpus_v cv on cv.client_id = s.client_id and cv.post_ref = s.post_ref
      left join lateral (select nullif(btrim(a.competitor_name), '') n from public.audn_competitor_posts a
                          where a.client_id = s.client_id and a.linkedin_post_url like '%' || s.post_ref || '%' and nullif(btrim(a.competitor_name), '') is not null
                          limit 1) nm on true
      left join lateral (select (l.angle = 'personal' or l.topic_class = 'founder_life_career') personal from public.outlier_post_labels l
                          where l.client_id = s.client_id and l.subject_kind = 'post' and l.post_ref = s.post_ref and l.labeller = 'A' and l.label_version = 'cb15-rubric-v1'
                          order by l.labelled_at desc, l.label_id desc limit 1) lab on true
     where s.client_id = v_client and s.likes >= v_line
       and s.published_at >= now() - make_interval(days => c_window_days)
       and not exists (select 1 from pg_temp.cb22_cand x where x.client_id = v_client and x.platform = 'linkedin' and x.post_id = s.post_ref);
    -- CB-28 (P3 b): store the steady rows' text so cb22_inputs never reads outlier_corpus_v at request time
    insert into public.cb27_steady_posts as t (client_id, post_id, author, url, text)
    select c.client_id, c.post_id, c.author, c.url, c.text from pg_temp.cb22_cand c
     where c.client_id = v_client and c.platform = 'linkedin' and 'steady' = any(c.sources) and coalesce(btrim(c.text), '') <> ''
    on conflict (client_id, post_id) do update set author = excluded.author, url = excluded.url, text = excluded.text, stored_at = now()
     where (t.author, t.url, t.text) is distinct from (excluded.author, excluded.url, excluded.text);
    update pg_temp.cb22_cand x set sources = x.sources || array['search'], is_eligible = true, author_info = p.author_info
      from public.cb27_posts p
     where x.client_id = v_client and x.platform = 'linkedin' and p.client_id = v_client and p.post_id = x.post_id
       and p.likes >= v_line and p.last_seen_at - p.published_at >= make_interval(days => c_settle_days);
    insert into pg_temp.cb22_cand (client_id, platform, post_id, author, author_key, text, url, published_at, lift, likes, has_idea, row,
                                   strong_threshold, is_strong, sources, is_eligible, likes_line, author_info, personal)
    select v_client, 'linkedin', p.post_id, p.author, p.author_key, p.text, p.url, p.published_at, null, p.likes, false,
           jsonb_build_object('likes', p.likes, 'reposts', p.reposts, 'comments', p.comments),
           null, false, array['search'], true, v_line, p.author_info, false
      from public.cb27_posts p
     where p.client_id = v_client and p.published_at >= now() - make_interval(days => c_window_days)
       and p.likes >= v_line and p.last_seen_at - p.published_at >= make_interval(days => c_settle_days)
       and not exists (select 1 from pg_temp.cb22_cand x where x.client_id = v_client and x.platform = 'linkedin' and x.post_id = p.post_id);
  end loop;

  -- blocked, first reason wins
  update pg_temp.cb22_cand c set blocked = case
      when exists (select 1 from public.audn_excluded_person_v e where lower(btrim(e.person_key)) = lower(coalesce(c.author_key, '')))
        or coalesce(c.author_key, '') ~* c_identity or coalesce(c.author, '') ~* c_identity or (c.client_id = 'swishdm' and (coalesce(c.author_key, '') || ' ' || coalesce(c.author, '')) ~* '(jonathan.?kiekbusch|swishdm)') then 'own_or_excluded_author'
      when coalesce(btrim(c.text), '') = '' then 'no_text'
      when c.platform = 'x' and (
             length(btrim(regexp_replace(regexp_replace(c.text, '(https?://\S+|@\w+|#\w+)', '', 'g'), '\s+', ' ', 'g'))) < c_media_min_chars
          or coalesce(array_length(regexp_split_to_array(btrim(regexp_replace(c.text, '(https?://\S+|@\w+|#\w+)', '', 'g')), '\s+'), 1), 0) < c_media_min_words)
        then 'media_only'
      when c.has_idea or exists (select 1 from public.cb22_promotion_log l where l.client_id = c.client_id and l.platform = c.platform and l.post_id = c.post_id and l.action = 'review')
        or exists (select 1 from public.lm_idea_candidates l where c.client_id = 'ivan' and l.source_ref in ('cb22:' || c.platform || ':' || c.post_id, 'outlier:' || c.platform || ':' || c.post_id))
        or exists (select 1 from public.client_ideas ci where ci.client_id = c.client_id and ci.source_ref in ('cb22:' || c.platform || ':' || c.post_id, 'outlier:' || c.platform || ':' || c.post_id))
        then 'already_an_idea'
      else null end
   where true;   -- PostgREST safeupdate needs a WHERE

  if p_mode = 'pool' then
    for v_c in select * from pg_temp.cb22_cand c
                where c.is_eligible and c.blocked is null
                  and not exists (select 1 from public.cb22_fit_judgments j where j.client_id = c.client_id and j.platform = c.platform
                                     and j.post_id = c.post_id and j.judge_version = public.cb27_judge_version(c.client_id) and j.seat = 'A')
                order by c.client_id, c.lift desc nulls last, case when c.client_id = 'ivan' then 0 else coalesce(c.likes, 0) end desc, c.post_id loop
      v_j := public.cb22_promote(p_gate, 'prompt', null, jsonb_build_object('client', v_c.client_id, 'platform', v_c.platform, 'text', v_c.text));
      v_out := jsonb_set(v_out, array[v_c.client_id], coalesce(v_out -> v_c.client_id, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
        'client', v_c.client_id, 'platform', v_c.platform, 'post_id', v_c.post_id, 'author', v_c.author, 'lift', v_c.lift,
        'prompt', v_j ->> 'prompt', 'prompt_sha256', v_j ->> 'prompt_sha256')
        || case when v_c.client_id = 'ivan' then '{}'::jsonb else jsonb_build_object('judge_version', v_j ->> 'judge_version', 'sources', to_jsonb(v_c.sources), 'likes', v_c.likes) end));
    end loop;
    return jsonb_build_object('ok', true, 'judge_version', public.cb27_judge_version('ivan'), 'pool', v_out,
      'counts', (select jsonb_object_agg(client_id, jsonb_build_object('window', n, 'strong', s, 'blocked', b)
                                            || case when client_id = 'ivan' then '{}'::jsonb else jsonb_build_object('steady', st, 'search', se, 'eligible', el) end) from (
                   select client_id, count(*) n, count(*) filter (where is_strong) s, count(*) filter (where blocked is not null) b,
                          count(*) filter (where 'steady' = any(sources)) st, count(*) filter (where 'search' = any(sources)) se, count(*) filter (where is_eligible) el
                     from pg_temp.cb22_cand group by client_id) z));
  end if;

  if p_mode = 'judgments' then
    v_ok := 0; v_bad := 0;
    for v_j in select * from jsonb_array_elements(coalesce(p_payload -> 'judgments', '[]'::jsonb)) loop
      if not exists (select 1 from pg_temp.cb22_cand c where c.client_id = v_j ->> 'client' and c.platform = v_j ->> 'platform' and c.post_id = v_j ->> 'post_id')
         or coalesce(v_j ->> 'fit', '') !~ '^[0-9]{1,2}$' or (v_j ->> 'fit')::int > 10
         or coalesce(v_j ->> 'purpose', '') not in ('reach', 'consideration', 'buyer', 'none')
         or coalesce(v_j ->> 'seat', '') not in ('A', 'B')
         or coalesce(btrim(v_j ->> 'reason'), '') = '' or coalesce(v_j ->> 'prompt_sha256', '') !~ '^[0-9a-f]{64}$' then
        v_bad := v_bad + 1; continue;
      end if;
      insert into public.cb22_fit_judgments (client_id, platform, post_id, judge_version, seat, fit, purpose, lane, reason, served_model, prompt_sha256, run_key)
      values (v_j ->> 'client', v_j ->> 'platform', v_j ->> 'post_id', public.cb27_judge_version(v_j ->> 'client'), v_j ->> 'seat', (v_j ->> 'fit')::smallint, v_j ->> 'purpose',
              case when v_j ->> 'lane' in ('service', 'personal_reach', 'client', 'none') then v_j ->> 'lane' else null end,
              left(btrim(v_j ->> 'reason'), 400), left(v_j ->> 'served_model', 80), v_j ->> 'prompt_sha256', p_run_key)
      on conflict (client_id, platform, post_id, judge_version, seat) do nothing;
      get diagnostics v_n = row_count; v_ok := v_ok + v_n;
    end loop;
    return jsonb_build_object('ok', true, 'inserted', v_ok, 'refused', v_bad);
  end if;

  -- CB-27 seller check (PREREG seller_check): one prompt per (client, author) among eligible, unblocked candidates at fit >= 6 with no
  -- check in the last 90 days; the post shown is that author's best-fit candidate. The workflow asks Opus and stores via 'sellers'.
  -- CB-28: the answer is a display tag on Inputs only; it never changes eligibility, order, Recommended or Review.
  if p_mode = 'sellers_pool' then
    select body into v_tpl from public.cb27_prompts where version = 'cb27-seller-v1';
    for v_c in select distinct on (c.client_id, lower(c.author_key)) c.*, j.fit
                 from pg_temp.cb22_cand c
                 join public.cb22_fit_judgments j on j.client_id = c.client_id and j.platform = c.platform and j.post_id = c.post_id
                                                 and j.judge_version = public.cb27_judge_version(c.client_id) and j.seat = 'A'
                where c.client_id in ('risedtc', 'arch') and c.is_eligible and c.blocked is null and j.fit >= c_fit_recommend
                  and coalesce(c.author_key, '') <> ''
                  and not exists (select 1 from public.cb27_seller_checks s where s.client_id = c.client_id and s.author_key = lower(c.author_key)
                                     and s.checked_at >= now() - make_interval(days => c_seller_days))
                order by c.client_id, lower(c.author_key), j.fit desc, c.likes desc nulls last, c.post_id loop
      v_prompt := replace(replace(replace(replace(replace(replace(replace(v_tpl,
        '{{READER}}', case v_c.client_id when 'risedtc' then 'Reader — DTC brand OWNER, sells their own products to consumers.'
                                         else 'Reader — game studio + apps people who own UA and creator budgets.' end),
        '{{COMPETITOR_LINE}}', case v_c.client_id when 'risedtc' then 'Not the reader — agencies, marketers, service providers. They are competitors.'
                                   else 'What he sells: Influencer / creator performance marketing. A competitor sells influencer, creator or UA services to game and app studios.' end),
        '{{NAME}}', coalesce(v_c.author, v_c.author_key)),
        '{{INFO}}', coalesce(nullif(btrim(v_c.author_info), ''), 'not available')),
        '{{URL}}', case when v_c.author_key ~ '^[a-z0-9%_-]+$' then 'https://www.linkedin.com/in/' || v_c.author_key else coalesce(v_c.author_key, '') end),
        '{{TEXT}}', left(coalesce(v_c.text, ''), 2500)),
        '{{PLATFORM}}', v_c.platform);
      v_out := jsonb_set(v_out, array[v_c.client_id], coalesce(v_out -> v_c.client_id, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
        'client', v_c.client_id, 'author_key', lower(v_c.author_key), 'author', v_c.author, 'post_id', v_c.post_id, 'platform', v_c.platform,
        'prompt', v_prompt, 'prompt_sha256', encode(extensions.digest(v_prompt, 'sha256'), 'hex'))));
    end loop;
    return jsonb_build_object('ok', true, 'pool', v_out);
  end if;

  if p_mode = 'sellers' then
    v_ok := 0; v_bad := 0;
    for v_j in select * from jsonb_array_elements(coalesce(p_payload -> 'checks', '[]'::jsonb)) loop
      if not exists (select 1 from pg_temp.cb22_cand c where c.client_id = v_j ->> 'client' and lower(c.author_key) = v_j ->> 'author_key' and c.post_id = v_j ->> 'post_id')
         or coalesce(v_j ->> 'seller', '') not in ('true', 'false', 'unclear') or coalesce(btrim(v_j ->> 'reason'), '') = ''
         or coalesce(v_j ->> 'served_model', '') not like '%opus%' or coalesce(v_j ->> 'prompt_sha256', '') !~ '^[0-9a-f]{64}$' then
        v_bad := v_bad + 1; continue;
      end if;
      insert into public.cb27_seller_checks (client_id, author_key, author, info, post_id, seller, sells, reason, served_model, prompt_sha256, run_key)
      select v_j ->> 'client', v_j ->> 'author_key', c.author, c.author_info, c.post_id, v_j ->> 'seller', left(v_j ->> 'sells', 200), left(btrim(v_j ->> 'reason'), 400),
             left(v_j ->> 'served_model', 80), v_j ->> 'prompt_sha256', p_run_key
        from pg_temp.cb22_cand c where c.client_id = v_j ->> 'client' and c.post_id = v_j ->> 'post_id' limit 1;
      v_ok := v_ok + 1;
    end loop;
    return jsonb_build_object('ok', true, 'inserted', v_ok, 'refused', v_bad);
  end if;

  -- CB-30: why-it-took-off check. One prompt per eligible, unblocked risedtc/arch candidate at fit >= 6 with no stored check (cached forever).
  if p_mode = 'checks_pool' then
    select body into v_tpl from public.cb27_prompts where version = 'cb30-reach-v2';
    if v_tpl is null then raise exception 'check prompt missing'; end if;
    for v_c in select c.*, j.fit, j.reason as fit_reason
                 from pg_temp.cb22_cand c
                 join public.cb22_fit_judgments j on j.client_id = c.client_id and j.platform = c.platform and j.post_id = c.post_id
                                                 and j.judge_version = public.cb27_judge_version(c.client_id) and j.seat = 'A'
                where c.client_id in ('ivan', 'risedtc', 'arch', 'swishdm') and (c.is_eligible or c.client_id = 'ivan') and c.blocked is null and j.fit >= c_fit_check
                  and not exists (select 1 from public.cb30_post_checks k where k.client_id = c.client_id and k.platform = c.platform and k.post_id = c.post_id
                                     and k.audience is not null)
                order by c.client_id, j.fit desc, c.likes desc nulls last, c.post_id loop
      v_prompt := replace(replace(replace(replace(replace(replace(replace(replace(v_tpl,
        '{{READER}}', case v_c.client_id when 'risedtc' then 'Owners of DTC brands: founders who sell their own physical products online to consumers and pay for growth (ads, agencies, marketing hires).'
                                         when 'arch' then 'People at mobile game studios and app companies who own user acquisition (UA) and influencer or creator marketing budgets.'
                                         when 'swishdm' then 'US and Canadian ecommerce founders, CEOs and CMOs with room for $5k+ per month on SEO, AI search and digital PR that support customer acquisition.'
                                         else 'Founders of agencies and B2B service businesses who want to win clients through LinkedIn inbound and outbound, plus people who follow Ivan''s own life and choices as a solo founder (his personal-reach lane).' end),
        '{{FIT_REASON}}', coalesce(nullif(btrim(v_c.fit_reason), ''), 'not given')),
        '{{NAME}}', coalesce(v_c.author, v_c.author_key, 'unknown')),
        '{{INFO}}', coalesce(nullif(btrim(v_c.author_info), ''), 'not available')),
        '{{LIKES}}', coalesce(v_c.row ->> 'likes', round(v_c.likes)::text, 'unknown')),
        '{{COMMENTS}}', coalesce(v_c.row ->> 'comments', 'unknown')),
        '{{REPOSTS}}', coalesce(v_c.row ->> 'reposts', 'unknown')),
        '{{TEXT}}', left(coalesce(v_c.text, ''), 3000));
      v_out := jsonb_set(v_out, array[v_c.client_id], coalesce(v_out -> v_c.client_id, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
        'client', v_c.client_id, 'platform', v_c.platform, 'post_id', v_c.post_id, 'author', v_c.author,
        'prompt', v_prompt, 'prompt_sha256', encode(extensions.digest(v_prompt, 'sha256'), 'hex'))));
    end loop;
    return jsonb_build_object('ok', true, 'pool', v_out);
  end if;

  if p_mode = 'checks' then
    v_ok := 0; v_bad := 0;
    for v_j in select * from jsonb_array_elements(coalesce(p_payload -> 'checks', '[]'::jsonb)) loop
      if not exists (select 1 from pg_temp.cb22_cand c where c.client_id = v_j ->> 'client' and c.platform = v_j ->> 'platform' and c.post_id = v_j ->> 'post_id')
         or coalesce(v_j ->> 'engagement', '') not in ('idea', 'job_ad', 'repost', 'borrowed_media', 'paid_promo', 'bait', 'announcement')
         or coalesce(v_j ->> 'topic', '') not in ('direct', 'stretch') or coalesce(v_j ->> 'audience', '') not in ('reader', 'adjacent', 'other')
         or coalesce(btrim(v_j ->> 'reason'), '') = ''
         or (coalesce(v_j ->> 'served_model', '') not like '%opus%' and not (coalesce(v_j ->> 'client','') = 'swishdm' and coalesce(v_j ->> 'served_model','') = 'gpt-6.1-sol')) or coalesce(v_j ->> 'prompt_sha256', '') !~ '^[0-9a-f]{64}$' then
        v_bad := v_bad + 1; continue;
      end if;
      insert into public.cb30_post_checks (client_id, platform, post_id, engagement, topic, audience, reason, served_model, prompt_sha256, run_key, prompt_version)
      values (v_j ->> 'client', v_j ->> 'platform', v_j ->> 'post_id', v_j ->> 'engagement', v_j ->> 'topic', v_j ->> 'audience', left(btrim(v_j ->> 'reason'), 400),
              left(v_j ->> 'served_model', 80), v_j ->> 'prompt_sha256', p_run_key, 'cb30-reach-v2')
      on conflict (client_id, platform, post_id) do update set engagement = excluded.engagement, topic = excluded.topic, audience = excluded.audience,
        reason = excluded.reason, served_model = excluded.served_model, prompt_sha256 = excluded.prompt_sha256, run_key = excluded.run_key,
        prompt_version = excluded.prompt_version, checked_at = now()
       where public.cb30_post_checks.audience is null;
      get diagnostics v_n = row_count; v_ok := v_ok + v_n;
    end loop;
    return jsonb_build_object('ok', true, 'inserted', v_ok, 'refused', v_bad);
  end if;

  -- CB-30b: author baselines for search posts (no own-author lift yet) that passed fit >= 6 and the v2 check. The workflow fetches each
  -- author's recent posts (Apify, research actor, no cookies) and stores the median via 'baselines'. Cached 30 days per author.
  if p_mode = 'baselines_pool' then
    for v_c in select distinct on (c.client_id, lower(c.author_key)) c.client_id, lower(c.author_key) author_key, c.author, p.author_url
                 from pg_temp.cb22_cand c
                 join public.cb22_fit_judgments j on j.client_id = c.client_id and j.platform = c.platform and j.post_id = c.post_id
                                                 and j.judge_version = public.cb27_judge_version(c.client_id) and j.seat = 'A'
                 join public.cb30_post_checks k on k.client_id = c.client_id and k.platform = c.platform and k.post_id = c.post_id
                 join public.cb27_posts p on p.client_id = c.client_id and p.post_id = c.post_id
                where c.client_id in ('risedtc', 'arch') and c.is_eligible and c.blocked is null and j.fit >= c_fit_recommend and c.lift is null
                  and k.engagement = 'idea' and k.topic = 'direct' and k.audience in ('reader', 'adjacent')
                  and coalesce(c.author_key, '') <> '' and coalesce(p.author_url, '') <> ''
                  and not exists (select 1 from public.cb30_author_baselines b where b.client_id = c.client_id and b.author_key = lower(c.author_key)
                                     and b.fetched_at >= now() - make_interval(days => c_baseline_days))
                order by c.client_id, lower(c.author_key), j.fit desc loop
      v_out := jsonb_set(v_out, array[v_c.client_id], coalesce(v_out -> v_c.client_id, '[]'::jsonb) || jsonb_build_array(jsonb_build_object(
        'client', v_c.client_id, 'author_key', v_c.author_key, 'author', v_c.author, 'author_url', v_c.author_url)));
    end loop;
    return jsonb_build_object('ok', true, 'pool', v_out);
  end if;

  if p_mode = 'baselines' then
    v_ok := 0; v_bad := 0;
    for v_j in select * from jsonb_array_elements(coalesce(p_payload -> 'rows', '[]'::jsonb)) loop
      if not exists (select 1 from pg_temp.cb22_cand c where c.client_id = v_j ->> 'client' and lower(c.author_key) = v_j ->> 'author_key')
         or coalesce(v_j ->> 'n_posts', '') !~ '^[0-9]{1,3}$' or (v_j ->> 'n_posts')::int < 3
         or coalesce(v_j ->> 'median_likes', '') !~ '^[0-9]+(\.[0-9]+)?$' then
        v_bad := v_bad + 1; continue;
      end if;
      insert into public.cb30_author_baselines as b (client_id, author_key, author_url, n_posts, median_likes, max_likes, run_key)
      values (v_j ->> 'client', v_j ->> 'author_key', left(v_j ->> 'author_url', 500), (v_j ->> 'n_posts')::int, (v_j ->> 'median_likes')::numeric,
              nullif(v_j ->> 'max_likes', '')::numeric, p_run_key)
      on conflict (client_id, author_key) do update set author_url = excluded.author_url, n_posts = excluded.n_posts, median_likes = excluded.median_likes,
        max_likes = excluded.max_likes, run_key = excluded.run_key, fetched_at = now();
      v_ok := v_ok + 1;
    end loop;
    return jsonb_build_object('ok', true, 'inserted', v_ok, 'refused', v_bad);
  end if;

  -- dry / apply: score every window candidate
  if exists (select 1 from public.cb22_promotion_scores where run_key = p_run_key and client_id = any(v_clients)) then raise exception 'run_key already used'; end if;
  if exists (select 1 from public.cb22_runs where run_key = p_run_key and mode <> p_mode) then raise exception 'run_key used by another mode'; end if;
  insert into public.cb22_runs (run_key, mode) values (p_run_key, p_mode) on conflict (run_key) do nothing;
  foreach v_client in array v_clients loop
    select weekly_policy into v_policy from public.cb22_fit_brief_v where client_id = v_client;
    select count(*) filter (where action = 'review'), count(*) into v_rev_week, v_rec_week
      from public.cb22_promotion_log where client_id = v_client and week_start = v_week;
    v_rank := 0; v_promoted := 0;
    v_rec_bar := case when v_client = 'ivan' then c_fit_recommend_ivan else c_fit_recommend end;
    v_staged := case when v_client = 'ivan' then null else (select count(*) from public.client_ideas where client_id = v_client and status = 'staged') end;
    for v_c in
      select c.*, j.fit, j.purpose, j.lane, j.reason as fit_reason,
             coalesce((v_policy ->> 'status') = 'adopted' and coalesce((v_policy -> 'allocation' -> 'values' ->> j.purpose)::int, 0) > 0, false) as purpose_allowed,
             exists (select 1 from public.cb22_promotion_log l where l.client_id = c.client_id and l.platform = c.platform and l.post_id = c.post_id and l.action = 'recommend') as was_recommended,
             sel.seller, sel.sells, sel.reason as seller_reason,
             chk.engagement as chk_engagement, chk.topic as chk_topic, chk.reason as chk_reason, chk.audience as chk_audience,
             bl.median_likes as bl_median,
             coalesce(c.lift, c.likes / nullif(bl.median_likes, 0)) as eff_lift
        from pg_temp.cb22_cand c
        left join public.cb22_fit_judgments j on j.client_id = c.client_id and j.platform = c.platform and j.post_id = c.post_id
                                             and j.judge_version = public.cb27_judge_version(c.client_id) and j.seat = 'A'
        left join lateral (select s.seller, s.sells, s.reason from public.cb27_seller_checks s
                            where c.client_id <> 'ivan' and s.client_id = c.client_id and s.author_key = lower(c.author_key)
                              and s.checked_at >= now() - make_interval(days => c_seller_days)
                            order by s.checked_at desc, s.id desc limit 1) sel on true
        left join public.cb30_post_checks chk on chk.client_id = c.client_id and chk.platform = c.platform and chk.post_id = c.post_id
        left join public.cb30_author_baselines bl on c.client_id <> 'ivan' and c.lift is null and bl.client_id = c.client_id and bl.author_key = lower(c.author_key)
                                                 and bl.fetched_at >= now() - make_interval(days => c_baseline_days)
       where c.client_id = v_client
       order by coalesce(c.blocked is null and c.is_eligible and j.fit >= v_rec_bar, false) desc, j.fit desc nulls last,
                c.lift desc nulls last, case when v_client = 'ivan' then 0 else coalesce(c.likes, 0) end desc, c.published_at desc, c.post_id
    loop
      declare v_verdict text; v_why text;
      begin
        if v_client = 'ivan' then
          -- unchanged CB-22/CB-23 verdict block
          if v_c.blocked is not null then v_verdict := 'blocked'; v_why := v_c.blocked;
          elsif not v_c.is_strong then v_verdict := 'hold'; v_why := format('lift %s below this client''s strong line %s', round(v_c.lift, 2), round(v_c.strong_threshold, 2));
          elsif v_c.fit is null then v_verdict := 'hold'; v_why := 'not judged yet';
          elsif v_c.fit < v_rec_bar then v_verdict := 'hold'; v_why := format('fit %s below %s', v_c.fit, v_rec_bar);
          elsif v_c.chk_engagement is null then v_verdict := 'hold'; v_why := 'why-it-took-off check pending';
          elsif v_c.chk_engagement <> 'idea' then v_verdict := 'hold';
            v_why := format('likes came from %s, not the idea: %s', replace(v_c.chk_engagement, '_', ' '), v_c.chk_reason);
          elsif v_c.chk_topic = 'stretch' then v_verdict := 'hold'; v_why := format('topic is a stretch: %s', v_c.chk_reason);
          elsif not v_c.purpose_allowed then v_verdict := 'hold'; v_why := format('slot %s not in the adopted weekly plan', v_c.purpose);
          elsif v_c.fit >= c_fit_review and v_rev_week < c_cap_review and v_rec_week < c_cap_recommend then
            v_verdict := 'review'; v_why := format('strong (%sx vs line %s) and fit %s for the %s slot', round(v_c.lift, 2), round(v_c.strong_threshold, 2), v_c.fit, v_c.purpose);
            v_rev_week := v_rev_week + 1; v_rec_week := v_rec_week + 1;
          elsif v_c.was_recommended then v_verdict := 'hold'; v_why := 'already recommended (once ever)';
          elsif v_rec_week < c_cap_recommend then
            v_verdict := 'recommend'; v_why := format('strong (%sx) and fit %s for the %s slot', round(v_c.lift, 2), v_c.fit, v_c.purpose)
                                          || case when v_c.fit >= c_fit_review then ', review cap of 3 reached' else '' end;
            v_rec_week := v_rec_week + 1;
          else v_verdict := 'hold'; v_why := 'weekly cap reached';
          end if;
          v_note := null;
        else
          -- CB-27 (risedtc/arch): eligible = strong 3x OR steady-strong OR lane post; calendar room is a note only (never lowers fit, never
          -- blocks Recommended). CB-28: seller status is a display tag only, never a hold or a demotion. Thresholds and caps unchanged.
          v_src := case when 'outlier' = any(v_c.sources) and v_c.is_strong then format('strong (%sx vs line %s)', round(v_c.lift, 2), round(v_c.strong_threshold, 2))
                        when v_c.lift is null and v_c.bl_median is not null then format('search post (%s likes, %sx its author''s usual %s)', round(v_c.likes), round(v_c.eff_lift, 1), round(v_c.bl_median))
                        when 'steady' = any(v_c.sources) then format('steady-strong (%s likes, line %s)', round(v_c.likes), round(v_c.likes_line))
                        else format('search post (%s likes, line %s)', round(v_c.likes), round(v_c.likes_line)) end;
          v_note := case when v_c.purpose is null or v_c.purpose = 'none' then null
                         else format('Calendar: the %s slot has %s a week in the adopted plan; %s ideas wait in this client''s review backlog.', v_c.purpose,
                                     coalesce(v_policy -> 'allocation' -> 'values' ->> v_c.purpose, '0'), v_staged)
                              || case when v_c.personal then coalesce(' Personal posts, from the strategy: ' ||
                                        (select string_agg(b.line, ' ' order by b.line) from public.cb27_fit_v2_brief_strip b where b.client_id = v_client), '') else '' end end;
          if v_c.blocked is not null then v_verdict := 'blocked'; v_why := v_c.blocked;
          elsif not v_c.is_eligible then v_verdict := 'hold'; v_why := format('lift %s below this client''s strong line %s', round(v_c.lift, 2), round(v_c.strong_threshold, 2));
          elsif v_c.fit is null then v_verdict := 'hold'; v_why := 'not judged yet';
          elsif v_c.fit < v_rec_bar then v_verdict := 'hold'; v_why := format('fit %s below %s', v_c.fit, v_rec_bar);
          elsif v_c.chk_engagement is null or v_c.chk_audience is null then v_verdict := 'hold'; v_why := 'why-it-took-off check pending';
          elsif v_c.chk_engagement <> 'idea' then v_verdict := 'hold';
            v_why := format('likes came from %s, not the idea: %s', replace(v_c.chk_engagement, '_', ' '), v_c.chk_reason);
          elsif v_c.chk_topic = 'stretch' then v_verdict := 'hold'; v_why := format('topic is a stretch for this reader: %s', v_c.chk_reason);
          elsif v_c.chk_audience = 'other' then v_verdict := 'hold'; v_why := format('written to a different audience: %s', v_c.chk_reason);
          elsif v_c.eff_lift is null then v_verdict := 'hold'; v_why := 'author''s normal not measured yet';
          elsif v_c.eff_lift < c_min_lift then v_verdict := 'hold';
            v_why := format('only %sx its author''s normal', round(v_c.eff_lift, 1))
                     || case when v_c.bl_median is not null then format(' (%s likes vs usual %s)', round(v_c.likes), round(v_c.bl_median)) else '' end;
          elsif not v_c.purpose_allowed then v_verdict := 'hold'; v_why := format('slot %s not in the adopted weekly plan', v_c.purpose);
          elsif v_c.fit >= c_fit_review and v_rev_week < c_cap_review and v_rec_week < c_cap_recommend then
            v_verdict := 'review'; v_why := format('%s and fit %s for the %s slot', v_src, v_c.fit, v_c.purpose) || coalesce('. ' || v_note, '');
            v_rev_week := v_rev_week + 1; v_rec_week := v_rec_week + 1;
          elsif v_c.was_recommended then v_verdict := 'hold'; v_why := 'already recommended (once ever)';
          elsif v_rec_week < c_cap_recommend then
            v_verdict := 'recommend'; v_why := format('%s and fit %s for the %s slot', v_src, v_c.fit, v_c.purpose)
                                          || case when v_c.fit >= c_fit_review then ', review cap of 3 reached' else '' end || coalesce('. ' || v_note, '');
            v_rec_week := v_rec_week + 1;
          else v_verdict := 'hold'; v_why := 'weekly cap reached';
          end if;
          if v_c.fit is not null then
            insert into public.cb27_promotion_notes (run_key, client_id, platform, post_id, sources, seller, seller_reason, calendar_note)
            values (p_run_key, v_client, v_c.platform, v_c.post_id, v_c.sources, v_c.seller, v_c.seller_reason, v_note)
            on conflict do nothing;
          end if;
        end if;
        v_rank := v_rank + 1;
        insert into public.cb22_promotion_scores (run_key, mode, client_id, platform, post_id, author, published_at, lift, strong_threshold,
                                                  is_strong, fit, purpose, lane, fit_reason, purpose_allowed, verdict, why, rank)
        values (p_run_key, p_mode, v_client, v_c.platform, v_c.post_id, v_c.author, v_c.published_at, v_c.lift, v_c.strong_threshold,
                v_c.is_strong, v_c.fit, v_c.purpose, v_c.lane, v_c.fit_reason, v_c.purpose_allowed, v_verdict, v_why, v_rank);

        if p_mode = 'apply' and v_verdict in ('review', 'recommend') then
          v_ref := 'outlier:' || v_c.platform || ':' || v_c.post_id;
          v_id := null;
          if v_verdict = 'review' then
            -- the SAME lock key as operator_outlier_use, then re-read: a Use this tap that committed meanwhile wins
            perform pg_advisory_xact_lock(hashtext('operator_outlier_use:' || v_client || ':' || v_ref));
            if (v_client = 'ivan' and exists (select 1 from public.lm_idea_candidates l where l.source_ref in (v_ref, 'cb22:' || v_c.platform || ':' || v_c.post_id)))
               or (v_client <> 'ivan' and exists (select 1 from public.client_ideas ci where ci.client_id = v_client and ci.source_ref in (v_ref, 'cb22:' || v_c.platform || ':' || v_c.post_id))) then
              update public.cb22_promotion_scores set verdict = 'blocked', why = 'already_an_idea (Use this landed during the run)'
               where run_key = p_run_key and client_id = v_client and platform = v_c.platform and post_id = v_c.post_id;
              v_rev_week := v_rev_week - 1; v_rec_week := v_rec_week - 1;
              continue;
            end if;
            v_lines := array(select btrim(l) from unnest(string_to_array(regexp_replace(coalesce(v_c.text, ''), E'\\r', '', 'g'), E'\n')) l where btrim(l) <> '');
            v_first := coalesce(v_lines[1], ''); v_i := 2;
            while length(v_first) < 40 and v_i <= coalesce(array_length(v_lines, 1), 0) loop v_first := v_first || ' ' || v_lines[v_i]; v_i := v_i + 1; end loop;
            v_first := left(v_first, 200);
            if v_client = 'ivan' then
              insert into public.lm_idea_candidates (source, raw_topic, normalized_topic, evidence, status, content_type, source_ref, raw_context)
              values (case when v_c.platform = 'x' then 'x_viral' else 'competitor' end, left(coalesce(v_c.text, v_first), 4000), v_first,
                jsonb_build_array(jsonb_build_object('who', v_c.author, 'tier', 'OBSERVATION', 'author', v_c.author, 'platform', v_c.platform,
                  'excerpt', left(coalesce(v_c.text, ''), 600), 'url', v_c.url, 'likes', v_c.row -> 'likes', 'reposts', v_c.row -> 'reposts',
                  'comments', v_c.row -> 'comments', 'lift', v_c.row -> 'lift', 'baseline', v_c.row -> 'baseline', 'baseline_n', v_c.row -> 'baseline_n',
                  'buyer', v_c.row -> 'buyer', 'traits', v_c.row -> 'traits',
                  'fit', v_c.fit, 'purpose', v_c.purpose, 'lane', v_c.lane, 'fit_reason', v_c.fit_reason,
                  'picked_via', 'content brain: outlier promoted (CB-22)', 'promoted_by', 'cb22')),
                'pending', 'post', v_ref,
                'Content brain · Outlier: ' || v_c.author || ' (' || round(v_c.lift, 2) || 'x its author''s own median), fit ' || v_c.fit || '/10 for the ' || v_c.purpose || ' slot. ' || v_c.fit_reason)
              returning id into v_id;
            else
              -- CB-27: a strong 3x outlier keeps CB-22's label; a steady-strong or search post is labelled "From top posts (LinkedIn)"
              v_label := case when v_c.is_strong and 'outlier' = any(v_c.sources) then (case when v_c.platform = 'x' then 'From outliers (X)' else 'From outliers (LinkedIn)' end)
                              else 'From top posts (LinkedIn)' end;
              v_pv := case when v_c.is_strong and 'outlier' = any(v_c.sources) then 'content brain: outlier promoted (CB-22)'
                           when 'steady' = any(v_c.sources) then 'content brain: steady-strong post promoted (CB-27)'
                           else 'content brain: search post promoted (CB-27)' end;
              insert into public.client_ideas (client_id, hook, title, source_label, source_ref, format, status, idea, score_breakdown, meta)
              values (v_client, v_first, left(case when v_label like 'From outliers%' then 'Outlier from ' else 'Top post from ' end || v_c.author || ': ' || v_first, 140),
                v_label, v_ref, 'post', 'staged',
                jsonb_build_object('id', v_ref, 'kind', 'post', 'hook', v_first, 'status', 'idea', 'source_url', v_c.url,
                                   'source_label', v_label, 'sourced_at', now()),
                jsonb_build_object('source_author', v_c.author, 'lift', v_c.row -> 'lift', 'baseline', v_c.row -> 'baseline', 'baseline_n', v_c.row -> 'baseline_n',
                                   'likes', v_c.row -> 'likes', 'buyer', v_c.row -> 'buyer', 'traits', v_c.row -> 'traits',
                                   'fit', v_c.fit, 'purpose', v_c.purpose, 'fit_reason', v_c.fit_reason, 'promoted_by', 'cb22',
                                   'sources', to_jsonb(v_c.sources), 'likes_line', v_c.likes_line, 'seller', v_c.seller, 'calendar_note', v_note),
                jsonb_build_object('picked_via', v_pv, 'platform', v_c.platform, 'post_id', v_c.post_id,
                                   'lane', case when v_c.is_strong and 'outlier' = any(v_c.sources) then 'outlier' when 'steady' = any(v_c.sources) then 'steady_strong' else 'post_search' end,
                                   'author', v_c.author, 'lift', v_c.lift, 'url', v_c.url, 'calendar_note', v_note))
              returning id into v_id;
            end if;
            v_promoted := v_promoted + 1;
          end if;
          insert into public.cb22_promotion_log (run_key, client_id, platform, post_id, action, week_start, author, lift, fit, purpose, lane, reason,
                                                 source_ref, idea_table, idea_id)
          values (p_run_key, v_client, v_c.platform, v_c.post_id, v_verdict, v_week, v_c.author, v_c.lift, v_c.fit, v_c.purpose, v_c.lane,
                  v_c.fit_reason || case when v_client <> 'ivan' and v_note is not null then ' | ' || v_note else '' end,
                  case when v_verdict = 'review' then v_ref end,
                  case when v_verdict = 'review' then (case when v_client = 'ivan' then 'lm_idea_candidates' else 'client_ideas' end) end, v_id);
        end if;
      end;
    end loop;

    v_summary := v_summary || jsonb_build_object(v_client, (select jsonb_object_agg(verdict, n) from (
        select verdict, count(*) n from public.cb22_promotion_scores where run_key = p_run_key and client_id = v_client group by verdict) z));

    -- Monday brief: one feed-only line per client per week (never pushed), apply mode only
    if p_mode = 'apply' then
      v_name := case v_client when 'ivan' then 'Ivan' when 'risedtc' then 'Rise' when 'swishdm' then 'SwishDM' else 'Arch' end;
      select count(*) into v_created from public.cb22_promotion_log where client_id = v_client and week_start = v_week and action = 'review';
      select l.author, l.lift into v_top_author, v_top_lift from public.cb22_promotion_log l
       where l.client_id = v_client and l.week_start = v_week and l.action = 'review' order by l.fit desc, l.lift desc nulls last limit 1;
      select string_agg(nm, ', ' order by sc desc, nm) into v_buyers from (
        select max(e.name) nm, max(e.icp_score) sc from (
          select client_id, profile_id, public_slug, name, icp_score, seen_at from public.post_touch_engagers
          union all select client_id, profile_id, public_slug, name, icp_score, seen_at from public.client_post_engagers) e
         where e.client_id = v_client and e.seen_at >= now() - interval '7 days' and e.icp_score >= 7
           and not exists (select 1 from public.audn_excluded_person_v x where lower(btrim(x.person_key)) in (lower(coalesce(e.profile_id, '')), lower(coalesce(e.public_slug, ''))))
         group by coalesce(nullif(e.profile_id, ''), 'slug:' || e.public_slug)
         order by 2 desc, 1 limit 4) b;
      select count(*) into v_recommended from public.cb22_promotion_log where client_id = v_client and week_start = v_week and action = 'recommend';
      -- CB-23 PREREG-PROMOTION.amend-2: the title names the Recommended count
      v_title := case when v_created = 0 then format('Content brain, %s: 0 to review, %s recommended', v_name, v_recommended)
                      else format('Content brain, %s: %s outlier%s promoted to review', v_name, v_created, case when v_created = 1 then '' else 's' end)
                           || case when v_recommended > 0 then format(', %s recommended', v_recommended) else '' end end;
      v_body := format('%s outlier%s promoted to review%s. Buyer-fit engagers last week: %s.', v_created, case when v_created = 1 then '' else 's' end,
                       case when v_top_author is not null then format(', top one: %s', v_top_author)
                                 || case when v_top_lift is not null then format(', %sx', round(v_top_lift, 1)) else '' end else '' end,
                       coalesce(v_buyers, 'none'));
      -- one line per client per week; a later apply the same week refreshes its text (never re-pushed: pushed_at stays null)
      update public.inbox_notifications n set title = left(v_title, 200), body = left(v_body, 4000), last_seen_at = now()
       where n.dedupe_key = 'cb22-brief-' || v_client || '-' || v_week and n.pushed_at is null;
      insert into public.inbox_notifications (family, source, dedupe_key, severity, title, body, url, tenant)
      select 'reporting_digest', 'cb22-promotion', 'cb22-brief-' || v_client || '-' || v_week, 'info', left(v_title, 200), left(v_body, 4000),
             '#exp/d/content/inputs' || case when v_client = 'ivan' then '' else '?lane=' || v_client end,
             case v_client when 'risedtc' then 'rise' when 'arch' then 'arch' end
       where not exists (select 1 from public.inbox_notifications n where n.dedupe_key = 'cb22-brief-' || v_client || '-' || v_week);
    end if;
  end loop;

  update public.cb22_runs set finished_at = clock_timestamp(), summary = coalesce(summary, '{}'::jsonb) || v_summary where run_key = p_run_key;
  return jsonb_build_object('ok', true, 'mode', p_mode, 'run_key', p_run_key, 'week_start', v_week, 'summary', v_summary);
end;
$function$;

COMMIT;
