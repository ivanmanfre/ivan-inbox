-- 20261212_01: full (non-partial) expression index on outreach_prospects pv_signal draft_id.
-- NOT APPLIED to live by this run.
--
-- Speeds up: warm_signal_cards() (live mean 5,625 ms over 1,131 calls plus 4,853 ms over 476 calls; max 7,994 ms = the 8 s timeout).
-- Root cause: the function has a branch "pv_signal.draft_id is not null". The live partial index
--   outreach_prospects_pv_signal_draft_idx has the predicate "... IS NOT NULL", so its own statistics show null_frac 0
--   (checked live in pg_stats). The planner then thinks every row matches (86k of 91k), never uses that index, and
--   reads the whole outreach_prospects table (large jsonb per row). This index has no predicate, so its statistics are
--   honest (about 44 non-null rows), and the planner uses it.
-- Local result (Postgres 17 copy of live data, 91,500 prospects; local ms are NOT live ms):
--   before: 5.9 to 11.3 s per call, median of 5 = 6.67 s (EXPLAIN ANALYZE execution 10.2 s)
--   after : 42 to 75 ms per call, median of 5 = 44 ms (EXPLAIN ANALYZE execution 25 ms); ratio about 150x
-- Parity: count(*) = 1 row and md5 of all rows ordered by prospect_id = e3cfdca033422fe5b8c482f7a65310eb, before and after.
--   (Only 1 row locally because the copy's warm set is small; the index does not change results, it only changes the plan.)
-- Size: 640 kB locally. Write cost: the table already has several expression indexes on enrichment_data, so an update
--   to enrichment_data is already non-HOT; this adds one small btree entry per insert or update.
-- Lock: CREATE INDEX CONCURRENTLY takes SHARE UPDATE EXCLUSIVE only (reads and writes continue). It must run outside a
--   transaction block. Then ANALYZE so the new statistics exist at once.
-- How to run: send the two statements below as two separate calls. Sent together as one query they run in one
--   implicit transaction and CREATE INDEX CONCURRENTLY refuses. If a concurrent build is interrupted it leaves an
--   invalid index that IF NOT EXISTS then skips: after the build check
--   select indisvalid from pg_index where indexrelid = 'public.outreach_prospects_pv_draft_id_full_idx'::regclass;
--   and if it is false, drop the index and build it again.
-- Live check: this index name is not present live (checked 2026-12-12).
-- Evidence: goal-run evidence db/warm_signal_cards/

CREATE INDEX CONCURRENTLY IF NOT EXISTS outreach_prospects_pv_draft_id_full_idx
  ON public.outreach_prospects ((enrichment_data -> 'pv_signal' ->> 'draft_id'));

ANALYZE public.outreach_prospects;
