-- db/20261212_intel_schema_rollback.sql
-- Undo db/20261212_intel_schema.sql. Drops only what that file added.
-- Order: 1. revert the web commit. 2. remove ~/.claude/intel-feed/.labels_on (or every feed insert fails on the
-- missing columns). 3. run db/20261212_intel_rpcs_rollback.sql. 4. run this file.
-- The rows in intel_passes, intel_checks and intel_notes are lost. They can be loaded again from the private
-- backfill script and its input files.
begin;
set local lock_timeout = '5s';

drop index if exists public.intel_items_keep_created_idx;
drop index if exists public.intel_items_check_status_idx;

alter table public.intel_items
  drop constraint if exists intel_items_check_status_chk,
  drop constraint if exists intel_items_label_src_chk,
  drop constraint if exists intel_items_bucket_chk;

alter table public.intel_items
  drop column if exists note_paths,
  drop column if exists checked_at,
  drop column if exists check_status,
  drop column if exists check_id,
  drop column if exists label_src,
  drop column if exists bucket;

drop table if exists public.intel_notes;
drop table if exists public.intel_checks;
drop table if exists public.intel_passes;

commit;
