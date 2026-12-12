-- Rollback for db/20261212_member_mode.sql. Drops every member_* function and table the migration created, and
-- nothing else (no existing object was changed, so nothing is restored). Member data (questions, suggestions,
-- notes, sessions, audit) is deleted with the tables; take a copy first if it matters. Held drafts already
-- approved through a member suggestion or send stay approved: that write happened in the seat's own RPC.
-- Apply inside ONE transaction (no BEGIN/COMMIT here, so it can be proved inside a rolled-back one).

do $drop$
declare f regprocedure;
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'member\_%' loop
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
