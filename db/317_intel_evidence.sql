-- Expose coverage in the operator-only card detail. Keep the existing fields, segments and access checks.
create or replace function public.intel_card_v1(p_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'pg_catalog', 'public', 'pg_temp'
set statement_timeout to '15s'
as $fn$
declare
  v_item   jsonb;
  v_checks jsonb;
  v_notes  jsonb;
  v_mem    jsonb;
begin
  perform public.anna_assert_operator();

  select public.intel_row_json(v) || jsonb_build_object(
           -- Kyle cards point at the old web dashboard. The app never links there.
           'url', case when v.kind = 'kyle' then null else v.url end,
           'external_id', v.external_id,
           'source_title', v.source_title,
           'quote', v.quote,
           'duration_sec', v.duration_sec,
           'watch_from_sec', v.watch_from_sec,
           'found_via', v.found_via,
           'review_scope', case when jsonb_typeof(v.meta -> 'review_scope') = 'object' then
             jsonb_strip_nulls(jsonb_build_object(
               'medium', v.meta #> '{review_scope,medium}',
               'available_chars', v.meta #> '{review_scope,available_chars}',
               'read_chars', v.meta #> '{review_scope,read_chars}',
               'notes', v.meta #> '{review_scope,notes}',
               'topics', v.meta #> '{review_scope,topics}',
               'topics_read', v.meta #> '{review_scope,topics_read}',
               'topics_with_notes', v.meta #> '{review_scope,topics_with_notes}',
               'explanation', coalesce(v.meta #> '{review_scope,explanation}',
                 case when v.meta #>> '{decision,origin}' in ('feed','review') then '"linked"'::jsonb end),
               'evidence_index', coalesce(v.meta #> '{decision,evidence_index}', v.meta #> '{review_scope,evidence_index}'),
               'visual_source', v.meta #> '{review_scope,visual_source}',
               'visual_method', v.meta #> '{review_scope,visual_method}',
               'visuals', v.meta #> '{review_scope,visuals}',
               'visual_frames', v.meta #> '{review_scope,visual_frames}',
               'completeness', v.meta #> '{review_scope,completeness}',
               'completeness_notes', v.meta #> '{review_scope,completeness_notes}',
               'limitations', v.meta #> '{review_scope,limitations}'))
           end,
           'segments', case when jsonb_typeof(v.meta -> 'segments') = 'array' then v.meta -> 'segments' else null end)
  into v_item
  from public.intel_cards_v v where v.id = p_id;

  if v_item is null then
    return jsonb_build_object('v', 1, 'item', null, 'checks', '[]'::jsonb, 'notes', '[]'::jsonb, 'memory', '[]'::jsonb);
  end if;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', c.id, 'status', c.status, 'checked_at', c.checked_at, 'checked_by', c.checked_by,
           'confidence', c.confidence, 'reason', c.reason, 'finding', c.finding, 'owed', c.owed,
           'owed_by', c.owed_by, 'line', c.line, 'wake_on', c.wake_on, 'proof', c.proof,
           'duplicate_of', c.duplicate_of, 'ivan_quote', c.ivan_quote,
           'pass', jsonb_build_object('pass_key', p.pass_key, 'source', p.source, 'asked', p.asked,
                                      'ran_at', p.ran_at, 'note_file', p.note_file))
           order by c.checked_at desc, c.created_at desc), '[]'::jsonb)
  into v_checks
  from public.intel_checks c join public.intel_passes p on p.id = c.pass_id
  where c.item_id = p_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', n.id, 'kind', n.kind, 'title', n.title, 'at_label', n.at_label, 'tag', n.tag, 'area', n.area,
           'why', n.why, 'chars', length(n.body),
           'body', case when n.kind = 'insight' then n.body else null end)
           order by (n.kind = 'deep_read') desc, n.at_label nulls last, n.created_at), '[]'::jsonb)
  into v_notes
  from public.intel_notes n where n.item_id = p_id;

  select coalesce(jsonb_agg(jsonb_build_object(
           'path', m.file_path,
           'title', coalesce(nullif(btrim(substring(m.content from '(?n)^#\s+(.+)$')), ''), m.file_path),
           'updated_at', m.updated_at) order by m.updated_at desc), '[]'::jsonb)
  into v_mem
  from public.claude_memory m
  where m.client_id = 'ivan'
    and m.file_path = any (coalesce((select i.note_paths from public.intel_items i where i.id = p_id), '{}'::text[]));

  return jsonb_build_object('v', 1, 'item', v_item, 'checks', v_checks, 'notes', v_notes, 'memory', v_mem);
end;
$fn$;
revoke all on function public.intel_card_v1(uuid) from public, anon;
grant execute on function public.intel_card_v1(uuid) to authenticated, service_role;

-- Background enrichments use the existing service role. A changed assessment,
-- concurrent review or edited source invalidates the entire pending update.
create or replace function public.intel_enrich_v1(
    p_id uuid, p_external_id text, p_before jsonb, p_after jsonb, p_summary text, p_headline text, p_verdict text
) returns boolean language plpgsql security invoker
set search_path to 'pg_catalog', 'public', 'pg_temp'
set statement_timeout to '10s'
as $$
begin
  if jsonb_typeof(p_after -> 'segments') is distinct from 'array' or
     jsonb_typeof(p_before -> 'segments') is distinct from 'array' or
     jsonb_typeof(p_after -> 'review_scope') is distinct from 'object' or
     p_after - array['review_scope','segments','decision'] is distinct from
     p_before - array['review_scope','segments','decision'] or
     (p_before ? 'decision' and p_before->'decision' is distinct from p_after->'decision') or
     exists (select 1 from jsonb_array_elements(p_before->'segments') with ordinality as n(v,i)
             where (n.v - 'repeat_of') is distinct from ((p_after->'segments'->(n.i::int-1)) - 'repeat_of')) then
    return false;
  end if;
  update public.intel_items set meta=p_after
    where id=p_id and external_id=p_external_id and kind <> 'kyle'
      and meta=p_before and verdict=p_verdict and check_status is null
      and what_new is not distinct from p_summary and headline is not distinct from p_headline;
  return found;
end;
$$;
revoke all on function public.intel_enrich_v1(uuid,text,jsonb,jsonb,text,text,text) from public, anon, authenticated;
grant execute on function public.intel_enrich_v1(uuid,text,jsonb,jsonb,text,text,text) to service_role;
