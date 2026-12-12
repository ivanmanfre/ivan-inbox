-- db/20261212_intel_rpcs.sql
-- Intel desk and library read model, and the one write path for a card pass.
-- Needs db/20261212_intel_schema.sql first.
-- Adds: view intel_cards_v, helper intel_row_json, six RPCs, and the seen-stamp trigger on intel_items.
--   intel_desk_v1()            app read: the desk snapshot
--   intel_library_v1(...)      app read: every card, filtered (the search runs in the app over the loaded rows)
--   intel_card_v1(uuid)        app read: one card with its checks and notes
--   intel_note_body_v1(...)    app read: one note or one linked memory note
--   intel_record_pass_v1(...)  service only: record what a pass found
--   intel_pass_open_v1(bool)   service only: the cards a pass should look at
-- Changes no row when applied. Adds one trigger on intel_items (see intel_seen_needs_pass). Safe to run again (create or replace; it removes nothing).
-- Rollback: db/20261212_intel_rpcs_rollback.sql
begin;
set local lock_timeout = '5s';

-- ---------------------------------------------------------------------------------------------
-- One place that decides a card's status, desk group and age flag. Then the list row and the seen-stamp trigger.
-- ---------------------------------------------------------------------------------------------
create or replace view public.intel_cards_v with (security_invoker = true) as
select
  i.id,
  left(i.id::text, 8)                                   as id8,
  i.verdict,
  i.kind,
  i.source_name,
  i.url,
  i.external_id,
  i.title                                               as source_title,
  coalesce(nullif(btrim(i.headline), ''), i.title)      as title,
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
  i.ivan_seen_at                                        as seen_at,
  i.meta,
  nullif(i.meta ->> 'type', '')                         as type,
  -- The area is shown only when a judge or a pass set it. A value with no source is not shown.
  case when i.label_src is not null then i.bucket end   as bucket,
  i.label_src,
  i.note_paths,
  c.id                                                  as check_id,
  c.pass_id,
  c.status                                              as check_status,
  c.checked_at,
  c.checked_by,
  c.reason,
  c.finding,
  c.owed,
  e.owed_eff                                            as owed_by,
  c.line,
  c.proof,
  c.duplicate_of,
  c.wake_on,
  c.ivan_quote,
  c.confidence,
  e.eff_status,
  g.grp,
  -- stale: an open check over 14 days old, or a not-checked card that was already there at the last pass.
  case
    when e.eff_status in ('do', 'test', 'parked') then c.checked_at < now() - interval '14 days'
    when e.eff_status = 'unchecked' then lp.ran_at is not null and i.created_at <= lp.ran_at
    else false
  end                                                   as stale,
  ( (select count(*) from public.intel_notes n where n.item_id = i.id)
    + coalesce(cardinality(i.note_paths), 0) )::integer as n_notes
from public.intel_items i
left join public.intel_checks c on c.id = i.check_id
-- The newest pass that recorded at least one card. Any source: chat, backfill or rule.
left join lateral (
  select p.id, p.ran_at from public.intel_passes p
  where p.n_cards > 0 order by p.ran_at desc, p.created_at desc limit 1
) lp on true
cross join lateral (
  select
    case
      when i.verdict is distinct from 'keep' then 'dropped'
      when c.id is not null then c.status
      when i.ivan_seen_at is null then 'unchecked'
      else 'seen_only'
    end as eff_status,
    -- An open item is Claude's unless the check says otherwise. Nothing is put on Ivan by default.
    case
      when c.status in ('do', 'test', 'parked') then coalesce(c.owed_by, 'claude')
      else c.owed_by
    end as owed_eff
) e
cross join lateral (
  select case
    when e.eff_status = 'unchecked' then 'new'
    when e.eff_status in ('do', 'test', 'parked') and e.owed_eff = 'ivan' then 'yours'
    when c.pass_id = lp.id and e.eff_status in ('built', 'tested_no', 'do', 'test', 'parked', 'line') then 'last'
    when e.eff_status in ('do', 'test', 'parked') then 'owed'
    when e.eff_status = 'line' then 'lines'
    when e.eff_status in ('built', 'tested_no', 'covered', 'clean', 'repeat', 'ruled', 'off', 'moot', 'noted')
         and c.checked_at >= now() - interval '7 days' then 'closed'
    -- 'proposed' (a proposal nobody adopted) is never on the desk. Library only.
  end as grp
) g;

revoke all on public.intel_cards_v from public, anon, authenticated;
grant select on public.intel_cards_v to service_role;

-- The list row. No url here on purpose: the saved copy refuses some urls. The url is in intel_card_v1.
-- external_id is here so a video row can draw its thumbnail without a url.
create or replace function public.intel_row_json(r public.intel_cards_v)
returns jsonb
language sql
stable
set search_path to 'pg_catalog', 'public', 'pg_temp'
as $fn$
  select jsonb_build_object(
    'id', r.id,
    'id8', r.id8,
    'verdict', r.verdict,
    'kind', r.kind,
    'source_name', r.source_name,
    'external_id', r.external_id,
    'duration_sec', r.duration_sec,
    'title', r.title,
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
$fn$;
revoke all on function public.intel_row_json(public.intel_cards_v) from public, anon, authenticated;

-- The seen stamp is written by a recorded pass, not by hand. A bare stamp (a service key PATCH, or SQL as
-- postgres) is refused with the command to run. The app (role authenticated) and intel_record_pass_v1 pass.
-- Setting the stamp back to null is always allowed (the feed does that on a re-judge).
-- By hand, inside one transaction: set local intel.pass_write = 'manual';
create or replace function public.intel_seen_needs_pass()
returns trigger
language plpgsql
set search_path to 'pg_catalog', 'public', 'pg_temp'
as $fn$
begin
  if new.ivan_seen_at is not null and old.ivan_seen_at is null
     and coalesce(auth.role(), '') <> 'authenticated'
     and coalesce(current_setting('intel.pass_write', true), '') = '' then
    raise exception 'Seen stamp refused. Record the pass instead: ~/.claude/intel-feed/bin/intel-pass record <verdicts.json> --asked "<what was asked>". A bare stamp loses the verdicts. By hand only: set local intel.pass_write = ''manual''.'
      using errcode = '42501';
  end if;
  return new;
end;
$fn$;
revoke all on function public.intel_seen_needs_pass() from public, anon, authenticated;
create or replace trigger intel_seen_needs_pass before update of ivan_seen_at on public.intel_items
  for each row execute function public.intel_seen_needs_pass();

-- ---------------------------------------------------------------------------------------------
-- intel_desk_v1: the desk snapshot. One call paints the header and every group.
-- ---------------------------------------------------------------------------------------------
create or replace function public.intel_desk_v1()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'pg_catalog', 'public', 'pg_temp'
set statement_timeout to '15s'
as $fn$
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

  -- The newest pass with at least one card. Any source. The same rule as in the view.
  select jsonb_build_object('pass_key', p.pass_key, 'ran_at', p.ran_at, 'source', p.source,
                            'n_cards', p.n_cards, 'counts', p.counts, 'asked', p.asked)
  into v_last
  from public.intel_passes p
  where p.n_cards > 0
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
$fn$;
revoke all on function public.intel_desk_v1() from public, anon;
grant execute on function public.intel_desk_v1() to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- intel_library_v1: every card, filtered, newest first. The search runs in the app over the loaded rows.
-- ---------------------------------------------------------------------------------------------
create or replace function public.intel_library_v1(
  p_scope   text    default 'keeps',   -- 'keeps' | 'drops' | 'all'
  p_status  text    default null,      -- a status from the closed list, or 'open' | 'checked'
  p_bucket  text    default null,      -- 'sales' | 'content' | 'system' | 'none'
  p_kind    text    default null,
  p_notes   boolean default false,     -- true: only cards with a note
  p_limit   integer default 1000,
  p_offset  integer default 0
)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'pg_catalog', 'public', 'pg_temp'
set statement_timeout to '15s'
as $fn$
declare
  v_scope  text := case when p_scope in ('keeps', 'drops', 'all') then p_scope else 'keeps' end;
  v_limit  integer := least(greatest(coalesce(p_limit, 1000), 1), 1000);
  v_offset integer := greatest(coalesce(p_offset, 0), 0);
  v_out    jsonb;
begin
  perform public.anna_assert_operator();

  with matched as (
    select v as r, v.id, v.created_at, v.eff_status, v.bucket, v.check_id
    from public.intel_cards_v v
    where (v_scope = 'all'
           or (v_scope = 'keeps' and v.verdict = 'keep')
           or (v_scope = 'drops' and v.verdict is distinct from 'keep'))
      and (p_kind is null or v.kind = p_kind)
      and (not coalesce(p_notes, false) or v.n_notes > 0)
  ),
  filtered as (
    select m.* from matched m
    where (p_status is null
           or m.eff_status = p_status
           or (p_status = 'open' and m.eff_status in ('do', 'test', 'parked'))
           or (p_status = 'checked' and m.check_id is not null))
      and (p_bucket is null or m.bucket = p_bucket or (p_bucket = 'none' and m.bucket is null))
  ),
  page as (
    select f.* from filtered f order by f.created_at desc, f.id limit v_limit offset v_offset
  )
  select jsonb_build_object(
    'v', 1,
    'scope', v_scope,
    'total', (select count(*) from filtered),
    'facets', jsonb_build_object(
      'status', (select coalesce(jsonb_object_agg(s, n), '{}'::jsonb)
                 from (select eff_status as s, count(*) as n from matched group by 1) a),
      'bucket', (select coalesce(jsonb_object_agg(s, n), '{}'::jsonb)
                 from (select coalesce(bucket, 'none') as s, count(*) as n from matched group by 1) b)),
    'rows', (select coalesce(jsonb_agg(public.intel_row_json(p.r) order by p.created_at desc, p.id), '[]'::jsonb) from page p))
  into v_out;

  return v_out;
end;
$fn$;
revoke all on function public.intel_library_v1(text, text, text, text, boolean, integer, integer) from public, anon;
grant execute on function public.intel_library_v1(text, text, text, text, boolean, integer, integer) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- intel_card_v1: one card, every check on it, and the notes behind it.
-- ---------------------------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------------------------
-- intel_note_body_v1: the full text of one note, or of one memory note a card links to.
-- A memory path is served only when some card lists it in note_paths.
-- ---------------------------------------------------------------------------------------------
create or replace function public.intel_note_body_v1(p_note_id uuid default null, p_memory_path text default null)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'pg_catalog', 'public', 'pg_temp'
set statement_timeout to '15s'
as $fn$
declare
  v_out jsonb;
begin
  perform public.anna_assert_operator();

  if p_note_id is not null then
    select jsonb_build_object('v', 1, 'found', true, 'kind', 'note', 'title', n.title, 'body', n.body,
                              'path', null, 'updated_at', n.created_at)
    into v_out from public.intel_notes n where n.id = p_note_id;
  elsif p_memory_path is not null
        and p_memory_path ~ '^project/[A-Za-z0-9._-]+\.md$'
        and exists (select 1 from public.intel_items i where p_memory_path = any (i.note_paths)) then
    select jsonb_build_object('v', 1, 'found', true, 'kind', 'memory',
                              'title', coalesce(nullif(btrim(substring(m.content from '(?n)^#\s+(.+)$')), ''), m.file_path),
                              'body', m.content, 'path', m.file_path, 'updated_at', m.updated_at)
    into v_out from public.claude_memory m
    where m.client_id = 'ivan' and m.file_path = p_memory_path
    order by m.updated_at desc limit 1;
  end if;

  return coalesce(v_out, jsonb_build_object('v', 1, 'found', false, 'kind', null, 'title', null, 'body', null,
                                            'path', null, 'updated_at', null));
end;
$fn$;
revoke all on function public.intel_note_body_v1(uuid, text) from public, anon;
grant execute on function public.intel_note_body_v1(uuid, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------
-- intel_record_pass_v1: the only write path. Service role only.
-- p_pass   {"pass_key": text (needed), "asked": text, "source": "chat|backfill|rule", "ran_at": ts, "note_file": text}
-- p_checks [{"item_id": uuid (needed), "status": text (needed), "reason": text (needed, 8+ chars),
--            "finding", "owed", "owed_by", "line", "proof", "duplicate_of", "wake_on", "ivan_quote",
--            "confidence" (default live; backfill uses exact|high; rule uses rule),
--            "checked_at" (default the pass ran_at), "checked_by" (default claude; rule for a rule pass),
--            "bucket" (optional: sales | content | system; sets label_src = 'pass')}]
-- Run twice with the same pass_key and it updates the same rows. A bad row is refused; the rest are kept.
-- A chat pass stamps ivan_seen_at when it is empty. Backfill and rule passes never do.
-- It never touches verdict, drop_reason or ivan_verdict.
-- ---------------------------------------------------------------------------------------------
create or replace function public.intel_record_pass_v1(p_pass jsonb, p_checks jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path to 'pg_catalog', 'public', 'pg_temp'
set statement_timeout to '60s'
as $fn$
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
  if v_source not in ('chat', 'backfill', 'rule') then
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
      elsif v_conf = 'live' and v_status = 'do' and v_owed_by is null then
        v_why := 'a do check needs owed_by';
      elsif v_conf = 'live' and v_status = 'built'
            and (v_row -> 'proof' is null or jsonb_typeof(v_row -> 'proof') <> 'object' or v_row -> 'proof' = '{}'::jsonb) then
        v_why := 'a built check needs proof';
      elsif v_conf = 'live' and v_status = 'repeat' and v_dup is null then
        v_why := 'a repeat check needs duplicate_of';
      elsif v_dup is not null and not exists (select 1 from public.intel_items i where i.id = v_dup) then
        v_why := 'duplicate_of is not a card';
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
          wake_on = excluded.wake_on, ivan_quote = excluded.ivan_quote, confidence = excluded.confidence;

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

  -- Point each touched card at its newest check.
  update public.intel_items i
  set check_id = n.id, check_status = n.status, checked_at = n.checked_at,
      ivan_seen_at = case when v_source = 'chat' then coalesce(i.ivan_seen_at, now()) else i.ivan_seen_at end
  from (
    select distinct on (c.item_id) c.item_id, c.id, c.status, c.checked_at
    from public.intel_checks c
    where c.item_id = any (v_touched)
    order by c.item_id, c.checked_at desc, c.created_at desc, c.id
  ) n
  where i.id = n.item_id;

  select coalesce(jsonb_object_agg(s, n), '{}'::jsonb) into v_counts
  from (select c.status as s, count(*) as n from public.intel_checks c where c.pass_id = v_pass group by 1) x;

  update public.intel_passes p
  set n_cards = (select count(*) from public.intel_checks c where c.pass_id = v_pass), counts = v_counts
  where p.id = v_pass;

  return jsonb_build_object('pass_id', v_pass, 'pass_key', v_key, 'recorded', v_ok, 'refused', v_refused, 'counts', v_counts);
end;
$fn$;
revoke all on function public.intel_record_pass_v1(jsonb, jsonb) from public, anon, authenticated;
grant execute on function public.intel_record_pass_v1(jsonb, jsonb) to service_role;

-- ---------------------------------------------------------------------------------------------
-- intel_pass_open_v1: what a pass should look at. Service role only. Full text and the url.
-- p_all false: not-checked cards that came after the last pass, plus open checks from the last 14 days.
-- p_all true: older not-checked cards and older open checks too.
-- ---------------------------------------------------------------------------------------------
create or replace function public.intel_pass_open_v1(p_all boolean default false)
returns jsonb
language plpgsql
stable
security definer
set search_path to 'pg_catalog', 'public', 'pg_temp'
set statement_timeout to '15s'
as $fn$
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
    and (coalesce(p_all, false) or not v.stale);

  return jsonb_build_object('v', 1, 'generated_at', now(), 'rows', v_rows);
end;
$fn$;
revoke all on function public.intel_pass_open_v1(boolean) from public, anon, authenticated;
grant execute on function public.intel_pass_open_v1(boolean) to service_role;

notify pgrst, 'reload schema';
commit;
