-- Comment lines naming people were reworded for the public repo; the SQL is the live definition unchanged.
-- Rollback for 20261212_04: exact live definition of public.inbox_phone_messages_page_r2(integer,integer) from pg_get_functiondef (2026-12-12).
CREATE OR REPLACE FUNCTION public.inbox_phone_messages_page_r2(p_offset integer DEFAULT 0, p_limit integer DEFAULT 1000)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'public', 'pg_temp'
AS $function$
WITH chosen AS MATERIALIZED (
 SELECT m.id,m.prospect_id,m.created_at FROM public.outreach_messages m
 JOIN public.outreach_prospects p ON p.id=m.prospect_id JOIN public.outreach_campaigns c ON c.id=p.campaign_id
 ORDER BY m.created_at DESC,m.id DESC LIMIT least(greatest(p_limit,0),1000) OFFSET greatest(p_offset,0)
), rows AS (SELECT r.* FROM public.inbox_phone_rows_r2(ARRAY(SELECT DISTINCT prospect_id FROM chosen)) r JOIN chosen c USING(id))
SELECT coalesce(jsonb_agg(to_jsonb(rows) ORDER BY created_at DESC,id DESC),'[]'::jsonb) FROM rows;
$function$
;
