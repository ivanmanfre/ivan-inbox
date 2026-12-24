-- NOT APPLIED. Written for review with the app change in the same pull request; nobody has run it on the live database.
-- Rollback: db/20261224_inbox_changed_since_4d_rollback.sql
--
-- inbox_changed_since answers "which conversations moved since X", but only for X under 6 hours old. Past that it
-- answers null and the app reads the whole message view again (42 pages, about 9.3 MB gzip). So every first open
-- of the day is a full read. This lets it answer for 4 days; nothing else in the body changes.
--
-- Why 4 days is safe to answer from:
--   * outreach_message_revisions (every message update and delete) has kept its rows since 2026-08-26;
--   * all three arms are index reads (created_at, changed_at, the updated_at BRIN). The same query over 72 hours
--     took 108 ms on 2026-12-24 (EXPLAIN ANALYZE, select only) and named 1,003 conversations.
-- The app asks for at most 3 days, so it always stays inside this window.
CREATE OR REPLACE FUNCTION public.inbox_changed_since(p_since timestamp with time zone)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'now', now(),
    'ids', case
      when p_since is null then '[]'::jsonb
      when p_since < now() - interval '4 days' then null
      else coalesce((
        select jsonb_agg(x.pid order by x.pid)
        from (
          select m.prospect_id as pid from public.outreach_messages m where m.created_at > p_since
          union
          select r.prospect_id from public.outreach_message_revisions r where r.changed_at > p_since and r.prospect_id is not null
          union
          select p.id from public.outreach_prospects p
          where p.updated_at > p_since and exists (select 1 from public.outreach_messages m2 where m2.prospect_id = p.id)
        ) x
      ), '[]'::jsonb)
    end);
$function$;
