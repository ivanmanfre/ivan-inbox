-- db/312_lanes_fast_live_rollback.sql
-- Clean rollback for db/312_lanes_fast_live.sql.

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'lanes-heavy-cache-v1';

DROP FUNCTION IF EXISTS public.lanes_live_tick_v1(text);
DROP FUNCTION IF EXISTS public.lanes_live_tick_v1();
DROP FUNCTION IF EXISTS public.lanes_live_bundle_v1(boolean);
DROP FUNCTION IF EXISTS public.lanes_refresh_heavy_cache_v1(text[]);
DROP FUNCTION IF EXISTS public.lanes_compute_ready_summary_v1();
DROP TABLE IF EXISTS public.lanes_heavy_cache_v1;

DROP INDEX CONCURRENTLY IF EXISTS public.idx_outreach_prospects_conn_sent_at;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_outreach_prospects_ready_scan;
DROP INDEX CONCURRENTLY IF EXISTS public.idx_outreach_prospects_scored_at;

NOTIFY pgrst, 'reload schema';
