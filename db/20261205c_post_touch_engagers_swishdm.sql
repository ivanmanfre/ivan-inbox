BEGIN;

-- 20261205c Own-post engagers for SwishDM: allow client_id 'swishdm' in post_touch_engagers.
--
-- Why (live 2026-12-05): SwishDM had 0 engager rows on all 28 tracked posts. Ivan and ARCH own-post engagers are
-- collected by n8n 67ibfU1VFD2rwW6o node "Own Post Engagers (ivan, arch) - CB-20": Apify HarvestAPI actors
-- (no cookie, no seat) on the client's own posts from client_post_metrics, written to post_touch_engagers. The same
-- node now also runs for swishdm (CLIENTS_ALL + 'swishdm'); this check was the only thing that would reject its rows.
--
-- Readers (who-reads 2026-12-05): post_buyer_touches (cron 96) joins client_post_metrics limited to
-- ivan/risedtc/arch, so swishdm rows drop out. cb37_post_engagers_v / cb37_engager_fit_v / cb37_post_results_v /
-- content_booking_identity_v / cb37_booking_name_candidates_v / post_buyer_share_v carry client_id from the post.
-- cb22_inputs / cb22_promote read per client (swishdm already in their lists). The scorer Nw9OIwJtry4qAuN5 loops
-- ivan/arch/risedtc only, so swishdm rows stay unscored (fit 'unknown'); no SwishDM engager rubric exists yet.

alter table public.post_touch_engagers drop constraint post_touch_engagers_client_id_check;
alter table public.post_touch_engagers add constraint post_touch_engagers_client_id_check
  check (client_id = any (array['ivan'::text, 'arch'::text, 'swishdm'::text]));

COMMIT;
