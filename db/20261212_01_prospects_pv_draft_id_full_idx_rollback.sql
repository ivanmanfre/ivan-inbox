-- Comment lines naming people were reworded for the public repo; the SQL is the live definition unchanged.
-- Rollback for 20261212_01. NOT APPLIED to live by this run.
-- Run outside a transaction block. Removing the index returns warm_signal_cards() to its old plan (slow).
DROP INDEX CONCURRENTLY IF EXISTS public.outreach_prospects_pv_draft_id_full_idx;
