BEGIN;
-- Rollback of 20261205f: remove the draft keys it wrote, only where they are still exactly what it wrote (a tracker
-- rewrite or a later edit is left alone), then drop its log. It does NOT put the draft text back into meta.text
-- (that was the 20261205e defect). 20261205e's own rollback is a no-op after this (its markers are gone).
update public.client_post_metrics m
   set meta = m.meta - 'draft_post_body' - 'draft_post_body_ref'
  from public.client_post_metrics_draft_body_20261205 l
 where m.id = l.metrics_id
   and m.meta->>'draft_post_body' = l.written_body
   and m.meta->>'draft_post_body_ref' = 'carousel_drafts:' || l.draft_id;
drop table public.client_post_metrics_draft_body_20261205;
COMMIT;
