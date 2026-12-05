BEGIN;

-- 20261205h cb37_post_results_v.buyer_engagers_14d: judge "fit unknown" inside the same 14-day window it counts.
--
-- Why (cross-review r2, 2026-12-05): 20261205g made buyer_engagers_14d NULL only when ALL lifetime engagers have
-- unknown fit. A post whose only engager in the first 14 days is unknown and whose known engagers came later read
-- 0 buyers in 14 days instead of unknown.
-- Rule now: NULL when the post has engagers and either (a) all lifetime engagers are unknown (20261205g, kept: an
-- engager list collected after day 14 must not read as "0 buyers"), or (b) the 14-day window has an unknown engager
-- and no engager with a known fit. Otherwise unchanged (an empty window with known-fit engagers later still reads 0,
-- as before 20261205g). buyer_engagers (lifetime) and every other column are unchanged.
-- Live 2026-12-05: 0 rows change today (measured against the live view); fixture: unknown d2 + non-buyer d20 = NULL.
-- Rollback: 20261205h_buyer_14d_window_rollback.sql (the view as 20261205g left it).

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
            WHEN ((ea.n IS NOT NULL) AND ((ea.n_unknown = ea.n) OR ((EXISTS ( SELECT 1
               FROM eng e
              WHERE ((e.client_id = u.client_id) AND (e.post_key = u.post_key) AND (e.first_seen <= (u.post_published_at + '14 days'::interval)) AND (e.fit = 'unknown'::text)))) AND (NOT (EXISTS ( SELECT 1
               FROM eng e
              WHERE ((e.client_id = u.client_id) AND (e.post_key = u.post_key) AND (e.first_seen <= (u.post_published_at + '14 days'::interval)) AND (e.fit IS DISTINCT FROM 'unknown'::text)))))))) THEN NULL::integer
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

COMMIT;
