-- Rollback for db/20261212_member_mode.sql. Drops every member_* function and table the migration created, and
-- nothing else (no existing object was changed, so nothing is restored). Member data (questions, suggestions,
-- notes, sessions, audit) is deleted with the tables; take a copy first if it matters. Held drafts already
-- approved through a member suggestion or send stay approved: that write happened in the seat's own RPC.
-- Apply inside ONE transaction (no BEGIN/COMMIT here, so it can be proved inside a rolled-back one).

do $drop$
-- Explicit name list only (the same 45 names the migration creates): an unrelated public.member_* function is
-- never dropped.
declare
  f regprocedure;
  v_names constant text[] := array[
    'member_seat_campaign', 'member_seat_post_key', 'member_draft_hash', 'member_seat_snapshot', 'member_seat_held',
    'member_seat_approve', 'member_try_uuid', 'member_hex64', 'member_projection', 'member_visible_messages',
    'member_learn_rows', 'member_ivan_review_drafts', 'member_context_snapshot',
    'member_create_enrol_code', 'member_enrol_gate', 'member_enrol', 'member_session', 'member_signout',
    'member_audit_write', 'member_rate_reserve',
    'member_threads', 'member_thread', 'member_learn_cases', 'member_learn_case', 'member_seat_posts',
    'member_content_drafts', 'member_today', 'member_questions', 'member_help_context',
    'member_suggest', 'member_send_authorize', 'member_send_commit', 'member_ask', 'member_note', 'member_guess',
    'member_progress', 'member_question_read',
    'member_assert_owner', 'member_owner_overview', 'member_owner_answer', 'member_owner_approve_suggestion',
    'member_owner_dismiss_suggestion', 'member_owner_set_stage', 'member_owner_revoke', 'member_owner_notes_seen'];
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = any (v_names) loop
    execute format('drop function if exists %s', f);
  end loop;
end $drop$;

drop table if exists public.member_audit;
drop table if exists public.member_learn_guesses;
drop table if exists public.member_learn_progress;
drop table if exists public.member_content_notes;
drop table if exists public.member_suggestions;
drop table if exists public.member_questions;
drop table if exists public.member_sessions;
drop table if exists public.member_enrol_codes;
drop table if exists public.member_accounts;
