BEGIN;
-- Rollback of 20261205e: put the 500-char cut text back on rows that still carry the backfilled draft text
-- (a tracker that has since rewritten meta with the real full text is left alone), then drop the backup table.
update public.client_post_metrics m
   set meta = (m.meta - 'text_source') || jsonb_build_object('text', b.cut_text)
  from public.client_post_metrics_text_cut_20261205 b
 where m.id = b.metrics_id and m.meta->>'text_source' = 'carousel_drafts.post_body:' || b.draft_id;
drop table public.client_post_metrics_text_cut_20261205;
COMMIT;
