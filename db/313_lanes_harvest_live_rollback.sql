-- db/313_lanes_harvest_live_rollback.sql
-- Reverts db/313_lanes_harvest_live.sql cleanly.
-- Re-apply db/312_lanes_fast_live.sql if you want the pre-313 versions of lanes_live_bundle_v1 and lanes_live_tick_v1.

DROP FUNCTION IF EXISTS public.lanes_harvest_logs_v1(text, integer);
DROP FUNCTION IF EXISTS public.lanes_harvest_status_v1();

NOTIFY pgrst, 'reload schema';
