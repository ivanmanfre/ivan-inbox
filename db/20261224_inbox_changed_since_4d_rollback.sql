-- Rollback for db/20261224_inbox_changed_since_4d.sql: the body that was live on 2026-12-24 (6 hours). Run only to go back.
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
      when p_since < now() - interval '6 hours' then null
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
