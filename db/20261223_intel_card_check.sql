-- Intel cards are checked once a day before Ivan sees them (2026-12-23).
-- The job card_check.py on Ivan Cloud looks each new card up in our own data and records the result as a pass with
-- source 'auto'. What changes here:
--   * A pass from that job is never "the last pass", never marks a card seen and never gives anybody work (owed_by stays empty).
--   * It can only check a card nobody has checked. A pass with Ivan replaces its result, whatever its date.
--   * The desk group 'new' holds the results the job picked for Ivan: at most 3 a day, each for 3 days.
--     All its other results, whatever their status, are in the Library only, so they never push a review off the desk.
--   * A card that still waits for its check is not on the desk. counts.waiting says how many there are.
--   * The card page lists the check that counts first. A review by hand can carry an older date than the automatic result.
--   * Its results do not count as reviews of a channel, and its "repeat" does not make the feed read less from one.
-- The view gets three columns at the end, because intel_row_json takes its row.

alter table public.intel_passes drop constraint intel_passes_source_check;
alter table public.intel_passes add constraint intel_passes_source_check check (source in ('chat', 'backfill', 'rule', 'auto'));
alter table public.intel_checks add column if not exists picked_on date;
alter table public.intel_checks add column if not exists pick_rank smallint;

create or replace view public.intel_cards_v with (security_invoker = true) as
 SELECT i.id,
    "left"(i.id::text, 8) AS id8,
    i.verdict,
    i.kind,
    i.source_name,
    i.url,
    i.external_id,
    i.title AS source_title,
    COALESCE(NULLIF(btrim(i.headline), ''::text), i.title) AS title,
    i.what_new,
    i.applies_to,
    i.try_this,
    i.quote,
    i.drop_reason,
    i.score,
    i.duration_sec,
    i.watch_from_sec,
    i.found_via,
    i.published_at,
    i.created_at,
    i.ivan_seen_at AS seen_at,
    i.meta,
    NULLIF(i.meta ->> 'type'::text, ''::text) AS type,
        CASE
            WHEN i.label_src IS NOT NULL THEN i.bucket
            ELSE NULL::text
        END AS bucket,
    i.label_src,
    i.note_paths,
    c.id AS check_id,
    c.pass_id,
    c.status AS check_status,
    c.checked_at,
    c.checked_by,
    c.reason,
    c.finding,
    c.owed,
    e.owed_eff AS owed_by,
    c.line,
    c.proof,
    c.duplicate_of,
    c.wake_on,
    c.ivan_quote,
    c.confidence,
    e.eff_status,
    g.grp,
        CASE
            WHEN e.eff_status = ANY (ARRAY['do'::text, 'test'::text, 'parked'::text]) THEN c.checked_at < (now() - '14 days'::interval)
            WHEN e.eff_status = 'unchecked'::text THEN lp.ran_at IS NOT NULL AND i.created_at <= lp.ran_at
            ELSE false
        END AS stale,
    ((( SELECT count(*) AS count
           FROM intel_notes n
          WHERE n.item_id = i.id)) + COALESCE(cardinality(i.note_paths), 0))::integer AS n_notes,
    cp.source AS check_source,
    c.picked_on,
    c.pick_rank
   FROM intel_items i
     LEFT JOIN intel_checks c ON c.id = i.check_id
     LEFT JOIN intel_passes cp ON cp.id = c.pass_id
     LEFT JOIN LATERAL ( SELECT p.id,
            p.ran_at
           FROM intel_passes p
          WHERE p.n_cards > 0 AND p.pass_key !~~ 'close:%'::text AND p.source <> ALL (ARRAY['rule'::text, 'auto'::text])
          ORDER BY p.ran_at DESC, p.created_at DESC
         LIMIT 1) lp ON true
     CROSS JOIN LATERAL ( SELECT
                CASE
                    WHEN i.verdict IS DISTINCT FROM 'keep'::text THEN 'dropped'::text
                    WHEN c.id IS NOT NULL THEN c.status
                    WHEN i.ivan_seen_at IS NULL THEN 'unchecked'::text
                    ELSE 'seen_only'::text
                END AS eff_status,
                CASE
                    WHEN cp.source = 'auto'::text THEN NULL::text
                    WHEN c.status = ANY (ARRAY['do'::text, 'test'::text, 'parked'::text]) THEN COALESCE(c.owed_by, 'claude'::text)
                    ELSE c.owed_by
                END AS owed_eff) e
     CROSS JOIN LATERAL ( SELECT
                CASE
                    WHEN e.eff_status = 'unchecked'::text THEN NULL::text
                    WHEN cp.source = 'auto'::text THEN
                        CASE WHEN c.picked_on > ((now() AT TIME ZONE 'Europe/Warsaw'::text)::date - 3) THEN 'new'::text END
                    WHEN (e.eff_status = ANY (ARRAY['do'::text, 'test'::text, 'parked'::text])) AND e.owed_eff = 'ivan'::text THEN 'yours'::text
                    WHEN c.pass_id = lp.id AND (e.eff_status = ANY (ARRAY['built'::text, 'tested_no'::text, 'do'::text, 'test'::text, 'parked'::text, 'line'::text])) THEN 'last'::text
                    WHEN e.eff_status = ANY (ARRAY['do'::text, 'test'::text, 'parked'::text]) THEN 'owed'::text
                    WHEN e.eff_status = 'line'::text THEN 'lines'::text
                    WHEN (e.eff_status = ANY (ARRAY['built'::text, 'tested_no'::text, 'covered'::text, 'clean'::text, 'repeat'::text, 'ruled'::text, 'off'::text, 'moot'::text, 'noted'::text])) AND c.checked_at >= (now() - '7 days'::interval) THEN 'closed'::text
                    ELSE NULL::text
                END AS grp) g;

CREATE OR REPLACE FUNCTION public.intel_row_json(r intel_cards_v)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
AS $function$
  select jsonb_build_object(
    'id', r.id,
    'id8', r.id8,
    'verdict', r.verdict,
    'kind', r.kind,
    'source_name', r.source_name,
    'external_id', r.external_id,
    'duration_sec', r.duration_sec,
    'title', r.title,
    'source_title', r.source_title,
    'source_url', case when r.kind <> 'kyle' then r.url end,
    'source_summary', r.meta->>'source_summary',
    'what_new', r.what_new,
    'try_this', r.try_this,
    'applies_to', r.applies_to,
    'drop_reason', r.drop_reason,
    'type', r.type,
    'score', r.score,
    'bucket', r.bucket,
    'label_src', r.label_src,
    'created_at', r.created_at,
    'published_at', r.published_at,
    'seen_at', r.seen_at,
    'eff_status', r.eff_status,
    'group', r.grp,
    'stale', coalesce(r.stale, false),
    'n_notes', r.n_notes,
    'check', case when r.check_id is null then null else jsonb_build_object(
      'id', r.check_id,
      'status', r.check_status,
      'checked_at', r.checked_at,
      'checked_by', r.checked_by,
      'source', r.check_source,
      'confidence', r.confidence,
      'reason', r.reason,
      'finding', r.finding,
      'owed', r.owed,
      'owed_by', r.owed_by,
      'line', r.line,
      'wake_on', r.wake_on,
      'proof', r.proof
    ) end
  );
$function$;

CREATE OR REPLACE FUNCTION public.intel_desk_v1()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET statement_timeout TO '15s'
AS $function$
declare
  v_counts jsonb;
  v_totals jsonb;
  v_closed jsonb;
  v_last   jsonb;
  v_rows   jsonb;
  v_feed   timestamptz;
begin
  perform public.anna_assert_operator();

  select jsonb_build_object(
    'yours',       count(*) filter (where grp = 'yours' and not stale),
    'yours_stale', count(*) filter (where grp = 'yours' and stale),
    'new',         count(*) filter (where grp = 'new' and not stale),
    'new_older',   count(*) filter (where grp = 'new' and stale),
    'waiting',     count(*) filter (where eff_status = 'unchecked'),
    'last',        count(*) filter (where grp = 'last'),
    'owed',        count(*) filter (where eff_status in ('do', 'test', 'parked') and owed_by <> 'ivan' and not stale),
    'owed_stale',  count(*) filter (where eff_status in ('do', 'test', 'parked') and owed_by <> 'ivan' and stale),
    'lines',       count(*) filter (where eff_status = 'line'),
    'closed_7d',   count(*) filter (where grp = 'closed'))
  into v_counts
  from public.intel_cards_v where verdict = 'keep';

  select jsonb_build_object(
    'keeps',     count(*) filter (where verdict = 'keep'),
    'drops',     count(*) filter (where verdict is distinct from 'keep'),
    'checked',   count(*) filter (where verdict = 'keep' and check_id is not null),
    'seen_only', count(*) filter (where eff_status = 'seen_only'),
    'built',     count(*) filter (where eff_status = 'built'),
    'proposed',  count(*) filter (where eff_status = 'proposed'),
    'notes',     (select count(*) from public.intel_notes))
  into v_totals
  from public.intel_cards_v;

  select coalesce(jsonb_object_agg(s, n), '{}'::jsonb) into v_closed
  from (select eff_status as s, count(*) as n from public.intel_cards_v where grp = 'closed' group by 1) x;

  select max(created_at) into v_feed from public.intel_items;

  -- The last pass. The same rule as in the view: no one-card close, no rule pass, no daily check.
  select jsonb_build_object('pass_key', p.pass_key, 'ran_at', p.ran_at, 'source', p.source,
                            'n_cards', p.n_cards, 'counts', p.counts, 'asked', p.asked)
  into v_last
  from public.intel_passes p
  where p.n_cards > 0 and p.pass_key not like 'close:%' and p.source not in ('rule', 'auto')
  order by p.ran_at desc, p.created_at desc
  limit 1;

  -- Caps: every yours, new and last row; 150 owed; 40 lines; 60 closed. The counts above are never capped.
  -- Order inside a group: fresh before stale; last: built first; everything else newest first.
  select coalesce(jsonb_agg(public.intel_row_json(t.r) order by t.ord, t.pos), '[]'::jsonb) into v_rows
  from (
    select v as r, v.grp,
      case v.grp when 'yours' then 1 when 'new' then 2 when 'last' then 3 when 'owed' then 4 when 'lines' then 5 else 6 end as ord,
      row_number() over (
        partition by v.grp
        order by v.stale,
                 case when v.grp = 'last' then
                   case v.eff_status when 'built' then 1 when 'tested_no' then 2 when 'do' then 3
                                     when 'test' then 4 when 'parked' then 5 else 6 end end,
                 v.picked_on desc nulls last,
                 v.pick_rank,
                 coalesce(v.checked_at, v.created_at) desc,
                 v.id) as pos
    from public.intel_cards_v v
    where v.verdict = 'keep' and v.grp is not null
  ) t
  where (t.grp in ('yours', 'new', 'last'))
     or (t.grp = 'owed' and t.pos <= 150)
     or (t.grp = 'lines' and t.pos <= 40)
     or (t.grp = 'closed' and t.pos <= 60);

  return jsonb_build_object(
    'v', 1,
    'generated_at', now(),
    'feed_read_at', v_feed,
    'counts', v_counts,
    'totals', v_totals,
    'closed_by_status', v_closed,
    'last_pass', v_last,
    'rows', v_rows);
end;
$function$;

CREATE OR REPLACE FUNCTION public.inbox_intel_desk_v2()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET statement_timeout TO '15s'
AS $function$
declare desk jsonb; history jsonb; recent jsonb;
begin
 perform public.anna_assert_operator();
 desk := public.intel_desk_v1();
 select coalesce(jsonb_agg(public.intel_row_json(v) || jsonb_build_object(
   'group','results','eff_status','built','built_at',i.checked_at)
   order by i.checked_at desc,i.id),'[]'::jsonb) into history
 from public.intel_items i join public.intel_cards_v v using(id)
 where i.check_status='built' and i.ivan_verdict is distinct from 'noise'
   and i.checked_at >= now()-interval '90 days';
 -- Keep checked sources discoverable regardless of their review queue.
 select coalesce(jsonb_agg(public.intel_row_json(v) || jsonb_build_object('group','recent')
   order by v.created_at desc,v.id),'[]'::jsonb) into recent
 from public.intel_cards_v v join public.intel_items i using(id)
 where v.created_at>=now()-interval '7 days' and v.kind<>'kyle' and v.verdict='keep'
   and i.ivan_verdict is distinct from 'noise' and v.url like 'https://%'
   and v.eff_status<>'unchecked' and v.check_source is distinct from 'auto'
   and not exists(select from jsonb_array_elements(desk->'rows') x where x->>'id'=v.id::text);
 desk := jsonb_set(desk,'{rows}',coalesce(desk->'rows','[]'::jsonb)||recent);
 return desk || jsonb_build_object('history',history);
end $function$;

CREATE OR REPLACE FUNCTION public.intel_card_v1(p_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET statement_timeout TO '15s'
AS $function$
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
           order by (c.id::text = v_item #>> '{check,id}') desc, c.checked_at desc, c.created_at desc), '[]'::jsonb)
  into v_checks
  from public.intel_checks c join public.intel_passes p on p.id = c.pass_id
  where c.item_id = p_id and v_item #>> '{check,id}' is not null;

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
$function$;

CREATE OR REPLACE FUNCTION public.intel_pass_open_v1(p_all boolean DEFAULT false)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET statement_timeout TO '15s'
AS $function$
declare
  v_rows jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_only' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(
           public.intel_row_json(v) || jsonb_build_object('url', v.url, 'quote', v.quote, 'source_title', v.source_title)
           order by case when v.grp = 'yours' then 1 when v.eff_status = 'unchecked' then 2 else 3 end,
                    coalesce(v.checked_at, v.created_at) desc, v.id),
         '[]'::jsonb)
  into v_rows
  from public.intel_cards_v v
  where v.verdict = 'keep' and v.eff_status in ('unchecked', 'do', 'test', 'parked')
    and (v.check_source is distinct from 'auto' or v.grp = 'new')
    and (coalesce(p_all, false) or not v.stale or v.eff_status = 'unchecked');

  return jsonb_build_object('v', 1, 'generated_at', now(), 'rows', v_rows);
end;
$function$;

CREATE OR REPLACE FUNCTION public.intel_record_pass_v1(p_pass jsonb, p_checks jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET statement_timeout TO '60s'
AS $function$
declare
  v_key     text := nullif(btrim(coalesce(p_pass ->> 'pass_key', '')), '');
  v_source  text := coalesce(nullif(p_pass ->> 'source', ''), 'chat');
  v_ran     timestamptz;
  v_pass    uuid;
  v_row     jsonb;
  v_item    uuid;
  v_status  text;
  v_reason  text;
  v_conf    text;
  v_by      text;
  v_owed_by text;
  v_bucket  text;
  v_dup     uuid;
  v_at      timestamptz;
  v_why     text;
  v_ok      integer := 0;
  v_refused jsonb := '[]'::jsonb;
  v_touched uuid[] := '{}';
  v_counts  jsonb;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_only' using errcode = '42501';
  end if;
  -- Lets this transaction pass the seen-stamp trigger.
  perform set_config('intel.pass_write', 'record', true);
  if v_key is null then
    raise exception 'pass_key_needed' using errcode = '22023';
  end if;
  if v_source not in ('chat', 'backfill', 'rule', 'auto') then
    raise exception 'bad_source' using errcode = '22023';
  end if;
  if p_checks is null or jsonb_typeof(p_checks) <> 'array' then
    raise exception 'checks_must_be_a_list' using errcode = '22023';
  end if;
  if jsonb_array_length(p_checks) > 500 then
    raise exception 'too_many_checks' using errcode = '22023';
  end if;
  v_ran := coalesce(nullif(p_pass ->> 'ran_at', '')::timestamptz, now());

  insert into public.intel_passes (pass_key, ran_at, asked, source, note_file)
  values (v_key, v_ran, nullif(p_pass ->> 'asked', ''), v_source, nullif(p_pass ->> 'note_file', ''))
  on conflict (pass_key) do update
    set asked     = coalesce(excluded.asked, public.intel_passes.asked),
        note_file = coalesce(excluded.note_file, public.intel_passes.note_file)
  returning id, ran_at into v_pass, v_ran;
  if exists (select 1 from public.intel_passes p where p.id = v_pass and (p.source = 'auto') <> (v_source = 'auto')) then
    raise exception 'pass_key_belongs_to_another_source' using errcode = '22023';
  end if;

  for v_row in select value from jsonb_array_elements(p_checks) loop
    v_why := null;
    begin
      v_item    := nullif(v_row ->> 'item_id', '')::uuid;
      v_status  := v_row ->> 'status';
      v_reason  := btrim(coalesce(v_row ->> 'reason', ''));
      v_conf    := coalesce(nullif(v_row ->> 'confidence', ''), case when v_source = 'rule' then 'rule' else 'live' end);
      v_by      := coalesce(nullif(v_row ->> 'checked_by', ''), case when v_source = 'rule' then 'rule' else 'claude' end);
      v_owed_by := nullif(v_row ->> 'owed_by', '');
      v_bucket  := nullif(v_row ->> 'bucket', '');
      v_dup     := nullif(v_row ->> 'duplicate_of', '')::uuid;
      v_at      := coalesce(nullif(v_row ->> 'checked_at', '')::timestamptz, v_ran);

      if v_source = 'auto' then   -- wait for a review by hand that is being saved right now
        perform 1 from public.intel_items i where i.id = v_item for update;
      end if;
      if v_item is null or not exists (select 1 from public.intel_items i where i.id = v_item) then
        v_why := 'no such card';
      elsif v_status is null or v_status not in
            ('do', 'test', 'parked', 'line', 'built', 'tested_no', 'covered', 'clean', 'repeat', 'ruled', 'off', 'moot', 'noted', 'proposed') then
        v_why := 'status is not on the list';
      elsif length(v_reason) < 8 then
        v_why := 'reason is too short';
      elsif v_conf not in ('live', 'exact', 'high', 'rule') then
        v_why := 'confidence is not on the list';
      elsif v_by not in ('claude', 'ivan', 'rule') then
        v_why := 'checked_by is not on the list';
      elsif v_owed_by is not null and v_owed_by not in ('ivan', 'claude', 'client') then
        v_why := 'owed_by is not on the list';
      elsif v_bucket is not null and v_bucket not in ('sales', 'content', 'system') then
        v_why := 'bucket is not on the list';
      elsif v_status = 'line' and nullif(btrim(coalesce(v_row ->> 'line', '')), '') is null then
        v_why := 'a line check needs the line';
      elsif v_conf = 'live' and v_status in ('do', 'test', 'parked')
            and nullif(btrim(coalesce(v_row ->> 'owed', '')), '') is null then
        v_why := 'an open check needs what is owed';
      elsif v_conf = 'live' and v_status = 'do' and v_owed_by is null and v_source <> 'auto' then
        v_why := 'a do check needs owed_by';
      elsif v_conf = 'live' and v_status = 'built'
            and (v_row -> 'proof' is null or jsonb_typeof(v_row -> 'proof') <> 'object' or v_row -> 'proof' = '{}'::jsonb) then
        v_why := 'a built check needs proof';
      elsif v_conf = 'live' and v_status = 'repeat' and v_dup is null then
        v_why := 'a repeat check needs duplicate_of';
      elsif v_dup is not null and not exists (select 1 from public.intel_items i where i.id = v_dup) then
        v_why := 'duplicate_of is not a card';
      elsif v_source = 'auto' and v_status not in ('do', 'test', 'covered', 'clean', 'repeat', 'tested_no', 'ruled', 'moot', 'noted') then
        v_why := 'the daily check cannot give this status';
      elsif v_source = 'auto' and v_owed_by is not null then
        v_why := 'the daily check gives nobody work';
      elsif v_source = 'auto' and exists (select 1 from public.intel_items i where i.id = v_item and i.check_id is not null) then
        v_why := 'already checked';
      end if;

      if v_why is null then
        insert into public.intel_checks
          (item_id, pass_id, checked_at, checked_by, status, reason, finding, owed, owed_by, line, proof,
           duplicate_of, wake_on, ivan_quote, confidence)
        values
          (v_item, v_pass, v_at, v_by, v_status, v_reason,
           nullif(v_row ->> 'finding', ''), nullif(v_row ->> 'owed', ''), v_owed_by, nullif(v_row ->> 'line', ''),
           case when jsonb_typeof(v_row -> 'proof') = 'object' then v_row -> 'proof' else null end,
           v_dup, nullif(v_row ->> 'wake_on', ''), nullif(v_row ->> 'ivan_quote', ''), v_conf)
        on conflict (item_id, pass_id) do update set
          checked_at = excluded.checked_at, checked_by = excluded.checked_by, status = excluded.status,
          reason = excluded.reason, finding = excluded.finding, owed = excluded.owed, owed_by = excluded.owed_by,
          line = excluded.line, proof = excluded.proof, duplicate_of = excluded.duplicate_of,
          wake_on = excluded.wake_on, ivan_quote = excluded.ivan_quote, confidence = excluded.confidence,
          picked_on = null, pick_rank = null;   -- the pick was for the old result

        if v_bucket is not null then
          update public.intel_items i set bucket = v_bucket, label_src = 'pass' where i.id = v_item;
        end if;

        v_ok := v_ok + 1;
        v_touched := v_touched || v_item;
      end if;
    exception when others then
      v_why := left(sqlerrm, 160);
    end;

    if v_why is not null then
      v_refused := v_refused || jsonb_build_object('item_id', v_row ->> 'item_id', 'why', v_why);
    end if;
  end loop;

  -- Point each touched card at its newest check. One from a review always comes before one from the daily check.
  update public.intel_items i
  set check_id = n.id, check_status = n.status, checked_at = n.checked_at,
      ivan_seen_at = case when v_source = 'chat' then coalesce(i.ivan_seen_at, now()) else i.ivan_seen_at end
  from (
    select distinct on (c.item_id) c.item_id, c.id, c.status, c.checked_at
    from public.intel_checks c join public.intel_passes p on p.id = c.pass_id
    where c.item_id = any (v_touched)
    order by c.item_id, (p.source = 'auto'), c.checked_at desc, c.created_at desc, c.id
  ) n
  where i.id = n.item_id;

  select coalesce(jsonb_object_agg(s, n), '{}'::jsonb) into v_counts
  from (select c.status as s, count(*) as n from public.intel_checks c where c.pass_id = v_pass group by 1) x;

  update public.intel_passes p
  set n_cards = (select count(*) from public.intel_checks c where c.pass_id = v_pass), counts = v_counts
  where p.id = v_pass;

  return jsonb_build_object('pass_id', v_pass, 'pass_key', v_key, 'recorded', v_ok, 'refused', v_refused, 'counts', v_counts);
end;
$function$;

CREATE OR REPLACE FUNCTION public.inbox_channel_results_v1()
 RETURNS TABLE(source_id text, built integer, useful integer, repeats integer, reviewed integer, last_result text)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'public', 'pg_temp'
 SET statement_timeout TO '5s'
AS $function$
begin
 perform public.anna_assert_operator();
 return query
 select i.source_id::text,count(*) filter(where i.check_status='built' and i.ivan_verdict is distinct from 'noise')::int,
   count(*) filter(where i.ivan_verdict='useful' and i.check_status is distinct from 'built')::int,
   count(*) filter(where (i.check_status='repeat' and p.source is distinct from 'auto') or i.ivan_verdict='noise')::int,
   count(*) filter(where (i.check_status is not null and p.source is distinct from 'auto') or i.ivan_verdict is not null)::int,
   (array_agg(left(coalesce(nullif(c.finding,''),i.headline,i.title),160) order by i.checked_at desc nulls last)
     filter(where i.check_status='built' and i.ivan_verdict is distinct from 'noise'))[1]::text
 from public.intel_items i left join public.intel_checks c on c.id=i.check_id
 left join public.intel_passes p on p.id=c.pass_id
 where i.kind='youtube' and i.source_id is not null and i.created_at>=now()-interval '90 days'
   and (i.ivan_verdict is null or i.ivan_verdict in ('useful','noise')) group by i.source_id;
end $function$;

-- Puts results of the daily check on the desk, best first. At most 3 per Warsaw day, whoever calls it and however often.
create or replace function public.intel_pick_v1(p_items uuid[]) returns integer
language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp' as $function$
declare
  v_day date := (now() at time zone 'Europe/Warsaw')::date;
  v_had integer;
  v_n   integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_only' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('intel_pick_v1'));
  select count(*) into v_had from public.intel_checks where picked_on = v_day;
  update public.intel_checks c set picked_on = v_day, pick_rank = v_had + t.n
  from unnest(p_items) with ordinality t(item, n)
  join public.intel_items i on i.id = t.item
  where c.id = i.check_id and c.picked_on is null and c.status in ('do', 'test') and v_had + t.n <= 3
    and exists (select 1 from public.intel_passes p where p.id = c.pass_id and p.source = 'auto');
  get diagnostics v_n = row_count;
  return v_n;
end;
$function$;
revoke all on function public.intel_pick_v1(uuid[]) from public, anon, authenticated;
grant execute on function public.intel_pick_v1(uuid[]) to service_role;
