BEGIN;
-- SUPERSEDED by 20261205f (applied 2026-12-05): writing the draft into meta.text was wrong. Do not re-apply this file.

-- 20261205e client_post_metrics.meta.text: backfill the full post text from the linked draft.
--
-- Why (live 2026-12-05): four trackers cut meta.text to 500 characters before writing it
-- (Ivan wHD5D5tf0QvVaKTK, RISE WdeAmCTQ0ZH65mGs, ARCH RiiDfqrFgNJK0oTW, SwishDM 32GZupzWbWy2fpu8). 155 rows sat at
-- exactly 500 chars, so every reader that counts words or reads the body (cb19_*, cb37_post_base_v,
-- cb37_post_results_v word overlap, audn_writer_context, the 12-05 content read's "82-93 words") saw the first 500
-- chars only. The four trackers were changed on 2026-12-05 to store the text whole; posts still inside their fetch
-- window get the real full text on their next run.
--
-- What this does, for rows still cut at 500 chars that link to a carousel_drafts row through
-- editorial_publication_link_resolved_v (latest link per draft, resolved, platform row = this metrics row):
--   meta.text := carousel_drafts.post_body, meta.text_source := 'carousel_drafts.post_body:<draft_id>'.
-- Only when the stored 500-char text matches the draft body (lowercase, whitespace collapsed, first len-20 chars),
-- so a draft that was edited before posting is left alone. The old cut text is kept in
-- client_post_metrics_text_cut_20261205 for the rollback. client_post_metrics has no triggers.
-- Live preview: 111 linked rows (arch 23, ivan 37, risedtc 30, swishdm 21), 107 match and are written; 4 do not
-- match (ivan 3, risedtc 1) and 44 cut rows have no linked draft: both stay as they are.

create table if not exists public.client_post_metrics_text_cut_20261205 (
  metrics_id uuid primary key, client_id text not null, cut_text text not null, draft_id text not null,
  backfilled_at timestamptz not null default now());
revoke all on public.client_post_metrics_text_cut_20261205 from anon, authenticated;

with l as materialized (
  select distinct v.platform_row_id, v.draft_id from public.editorial_publication_link_resolved_v v
  where v.is_latest_for_draft and v.resolution_status = 'resolved' and v.draft_table = 'carousel_drafts'
    and v.platform_source = 'client_post_metrics'
), j as materialized (
  select m.id, m.client_id, m.meta->>'text' as cut, l.draft_id, d.post_body
  from public.client_post_metrics m
  join l on l.platform_row_id = m.id::text
  join public.carousel_drafts d on d.id::text = l.draft_id
  where length(m.meta->>'text') = 500 and length(d.post_body) > 500
    and left(regexp_replace(lower(d.post_body), '\s+', ' ', 'g'), length(regexp_replace(lower(m.meta->>'text'), '\s+', ' ', 'g')) - 20)
      = left(regexp_replace(lower(m.meta->>'text'), '\s+', ' ', 'g'), length(regexp_replace(lower(m.meta->>'text'), '\s+', ' ', 'g')) - 20)
), one as (
  -- a metrics row linked to two drafts is ambiguous: skip it
  select * from j where id in (select id from j group by id having count(*) = 1)
), saved as (
  insert into public.client_post_metrics_text_cut_20261205 (metrics_id, client_id, cut_text, draft_id)
  select id, client_id, cut, draft_id from one
  on conflict (metrics_id) do nothing
  returning metrics_id
)
update public.client_post_metrics m
   set meta = m.meta || jsonb_build_object('text', o.post_body, 'text_source', 'carousel_drafts.post_body:' || o.draft_id)
  from one o
 where m.id = o.id and m.id in (select metrics_id from saved);

COMMIT;
