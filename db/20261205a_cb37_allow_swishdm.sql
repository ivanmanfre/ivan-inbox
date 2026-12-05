BEGIN;

-- 20261205a cb37 weekly refresh: allow the swishdm lane in the two tables cb37_refresh() writes from the post views.
--
-- Why (live 2026-12-05): cb37_post_results_v has emitted swishdm rows since Run C (2026-11-18), but
-- cb37_results_snapshots_client_id_check allowed only ivan/risedtc/arch. pg_cron job 211 (Mon 20:15 UTC,
-- cb37_refresh) failed on 11-16, 11-23 and 11-30 with "violates check constraint", the whole run rolled back, and
-- cb37_results_snapshots / cb37_own_pattern_results / cb37_ivan_evidence_rows_v stayed frozen at the 2026-11-09 run.
--
-- What changes
--   1. cb37_results_snapshots_client_id_check: + 'swishdm' (step 1 of cb37_refresh copies every view row).
--   2. cb37_own_pattern_results_client_id_check: + 'swishdm' (step 3 copies rows with a buyer_engagers value; swishdm
--      has none today, so this only stops the same failure coming back once it gets one).
-- Not changed: cb37_account_floors (step 2 loops ivan/risedtc/arch only, so it never writes swishdm) and
-- cb37_decision_dates (not written by the refresh). cb37_refresh() itself is unchanged.
-- Readers (who-reads 2026-12-05): cb37_refresh (writer) and cb37_ivan_evidence_rows_v (client_id = 'ivan'); every
-- indirect reader (cb37_ivan_post_review, cb37_ivan_prewrite_evidence, content_plan_timing_ivan, cb52_decision_history,
-- content_autopilot_run/_weekly, n8n 0zD6/9NfR/EirE/PD4h/ULWz/w7fH) goes through that ivan-only view. A swishdm row
-- reaches none of them; they see fresher Ivan rows once the refresh runs again.

alter table public.cb37_results_snapshots drop constraint cb37_results_snapshots_client_id_check;
alter table public.cb37_results_snapshots add constraint cb37_results_snapshots_client_id_check
  check (client_id = any (array['ivan'::text, 'risedtc'::text, 'arch'::text, 'swishdm'::text]));

alter table public.cb37_own_pattern_results drop constraint cb37_own_pattern_results_client_id_check;
alter table public.cb37_own_pattern_results add constraint cb37_own_pattern_results_client_id_check
  check (client_id = any (array['ivan'::text, 'risedtc'::text, 'arch'::text, 'swishdm'::text]));

COMMIT;
