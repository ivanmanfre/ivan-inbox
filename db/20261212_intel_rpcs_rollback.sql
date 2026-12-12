-- db/20261212_intel_rpcs_rollback.sql
-- Undo db/20261212_intel_rpcs.sql. Drops only what that file added (functions, the view, the seen-stamp trigger).
-- No table and no row is touched.
-- After this the app falls back to the old Intel page by itself (the read fails with "function not found").
begin;
set local lock_timeout = '5s';

drop trigger if exists intel_seen_needs_pass on public.intel_items;
drop function if exists public.intel_seen_needs_pass();
drop function if exists public.intel_desk_v1();
drop function if exists public.intel_library_v1(text, text, text, text, boolean, integer, integer);
drop function if exists public.intel_card_v1(uuid);
drop function if exists public.intel_note_body_v1(uuid, text);
drop function if exists public.intel_record_pass_v1(jsonb, jsonb);
drop function if exists public.intel_pass_open_v1(boolean);
drop function if exists public.intel_row_json(public.intel_cards_v);
drop view if exists public.intel_cards_v;

notify pgrst, 'reload schema';
commit;
