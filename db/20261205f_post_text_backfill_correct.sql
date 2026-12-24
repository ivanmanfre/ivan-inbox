BEGIN;

-- 20261205f Correct 20261205e: the draft body must not stand in for the published text.
--
-- Why (cross-review 2026-12-05): 20261205e wrote carousel_drafts.post_body into client_post_metrics.meta.text. The
-- fallback edit check in cb37_post_results_v compares meta.text with that same draft, so any edit made after
-- character 500 vanished (73 ARCH/RISE/SwishDM rows moved from similarity < 1 to exactly 1). meta.text must stay
-- what the platform returned.
--
-- What this does
--   1. Restore meta.text to the saved 500-unit platform text on every row 20261205e changed that still carries its
--      marker (meta.text_source = 'carousel_drafts.post_body:<draft id>' AND meta.text = what e wrote). A row a
--      tracker has rewritten since is left alone. meta.text_source is removed.
--   2. Keep the recovered draft text in its own keys, never in meta.text:
--        meta.draft_post_body     = carousel_drafts.post_body
--        meta.draft_post_body_ref = 'carousel_drafts:<draft id>'
--      for rows whose meta.text is still cut at 500 UTF-16 code units (the trackers cut with JS String.slice, so a
--      post with emoji was cut below 500 PG characters; 20261205e missed those), that link to exactly ONE draft
--      through editorial_publication_link_resolved_v (all resolved latest links counted before any text test), whose
--      draft body is longer than the cut text and starts with it exactly (starts_with, no character ignored). The
--      UPDATE re-checks meta.text = the cut text it tested and that neither key exists, so a tracker refresh or an
--      existing key between read and write wins. Rows already in the log are skipped; a log conflict aborts.
--      Every write is logged in client_post_metrics_draft_body_20261205 for the rollback.
--   Revised after cross-review r2 (guards tightened). The live apply on 2026-12-05 wrote 130 rows; all 130 are exact
--   prefixes, none had a prior key, so the live result is what this revised file produces.
--   The four trackers now store meta.text whole (n8n changes 2026-12-05); posts inside their fetch window get the
--   real text on the next run, which also drops these extra keys (trackers write meta whole).

-- 1. undo 20261205e on rows it still owns
update public.client_post_metrics m
   set meta = (m.meta - 'text_source') || jsonb_build_object('text', b.cut_text)
  from public.client_post_metrics_text_cut_20261205 b
  join public.carousel_drafts d on d.id::text = b.draft_id
 where m.id = b.metrics_id
   and m.meta->>'text_source' = 'carousel_drafts.post_body:' || b.draft_id
   and m.meta->>'text' = d.post_body;

do $$ begin
  if exists (select 1 from public.client_post_metrics where meta ? 'text_source'
             and meta->>'text_source' like 'carousel_drafts.post_body:%') then
    raise exception '20261205f: rows still carry the 20261205e draft text in meta.text';
  end if;
end $$;

-- 2. draft body in its own keys
create table if not exists public.client_post_metrics_draft_body_20261205 (
  metrics_id uuid primary key, client_id text not null, draft_id text not null, platform_text text not null,
  written_body text not null, written_at timestamptz not null default now());
revoke all on public.client_post_metrics_draft_body_20261205 from anon, authenticated;

with links as materialized (
  select v.platform_row_id, v.draft_id from public.editorial_publication_link_resolved_v v
  where v.is_latest_for_draft and v.resolution_status = 'resolved' and v.draft_table = 'carousel_drafts'
    and v.platform_source = 'client_post_metrics'
), single as (
  select platform_row_id, min(draft_id) as draft_id from links group by platform_row_id having count(distinct draft_id) = 1
), cut as materialized (
  select m.id, m.client_id, m.meta->>'text' as t
  from public.client_post_metrics m
  where not (m.meta ? 'draft_post_body') and not (m.meta ? 'draft_post_body_ref')
    and not exists (select 1 from public.client_post_metrics_draft_body_20261205 l where l.metrics_id = m.id)
    and char_length(m.meta->>'text')
        + char_length(regexp_replace(m.meta->>'text', '[^\U00010000-\U0010FFFF]', '', 'g')) = 500
), pick as materialized (
  select c.id, c.client_id, c.t, s.draft_id, d.post_body
  from cut c
  join single s on s.platform_row_id = c.id::text
  join public.carousel_drafts d on d.id::text = s.draft_id
  where char_length(d.post_body) > char_length(c.t)
    and starts_with(d.post_body, c.t)
), upd as (
  update public.client_post_metrics m
     set meta = m.meta || jsonb_build_object('draft_post_body', p.post_body,
                                            'draft_post_body_ref', 'carousel_drafts:' || p.draft_id)
    from pick p
   where m.id = p.id and m.meta->>'text' = p.t and not (m.meta ? 'draft_post_body') and not (m.meta ? 'draft_post_body_ref')
  returning m.id
)
insert into public.client_post_metrics_draft_body_20261205 (metrics_id, client_id, draft_id, platform_text, written_body)
select p.id, p.client_id, p.draft_id, p.t, p.post_body from pick p where p.id in (select id from upd);
-- no ON CONFLICT: a second log row for the same id aborts the whole file.

COMMIT;
