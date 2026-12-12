-- db/20261212b_intel_fixes.sql
-- Fixes on top of db/20261212_intel_rpcs.sql. Needs that file and db/20261212_intel_schema.sql first.
-- 1. The last pass is the newest chat or backfill pass with a card. A one-card close (pass_key close:...) and a
--    rule pass no longer count, so one small write cannot mark every not-checked card as older.
-- 2. intel_pass_open_v1() lists every not-checked card by default. The older ones carry stale = true.
-- 3. The seen-stamp refusal names only the command to run.
-- 4. The app role loses direct select on intel_passes, intel_checks and intel_notes. The app reads them only
--    through the four read functions, which check the operator first.
-- No JSON shape changes. No column changes. Changes no row. Safe to run again (create or replace, revoke).
-- Rollback: db/20261212b_intel_fixes_rollback.sql
begin;
set local lock_timeout = '5s';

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
-- The last pass: the newest chat or backfill pass with at least one card. A one-card close (pass_key close:...)
-- and a rule pass are never the last pass, so they cannot turn the cards nobody checked into older ones.
left join lateral (
  select p.id, p.ran_at from public.intel_passes p
  where p.n_cards > 0 and p.pass_key not like 'close:%' and p.source <> 'rule'
  order by p.ran_at desc, p.created_at desc limit 1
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

create or replace function public.intel_seen_needs_pass()
returns trigger
language plpgsql
set search_path to 'pg_catalog', 'public', 'pg_temp'
as $fn$
begin
  if new.ivan_seen_at is not null and old.ivan_seen_at is null
     and coalesce(auth.role(), '') <> 'authenticated'
     and coalesce(current_setting('intel.pass_write', true), '') = '' then
    raise exception 'Seen stamp refused. Record the pass instead: ~/.claude/intel-feed/bin/intel-pass record <verdicts.json> --asked "<what was asked>". A bare stamp loses the verdicts.'
      using errcode = '42501';
  end if;
  return new;
end;
$fn$;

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

  -- The last pass. The same rule as in the view: no one-card close, no rule pass.
  select jsonb_build_object('pass_key', p.pass_key, 'ran_at', p.ran_at, 'source', p.source,
                            'n_cards', p.n_cards, 'counts', p.counts, 'asked', p.asked)
  into v_last
  from public.intel_passes p
  where p.n_cards > 0 and p.pass_key not like 'close:%' and p.source <> 'rule'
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

-- ---------------------------------------------------------------------------------------------
-- intel_pass_open_v1: what a pass should look at. Service role only. Full text and the url.
-- p_all false: every not-checked card (the ones older than the last pass too, stale = true on them),
--              plus open checks from the last 14 days.
-- p_all true: the older open checks too.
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
    and (coalesce(p_all, false) or not v.stale or v.eff_status = 'unchecked');

  return jsonb_build_object('v', 1, 'generated_at', now(), 'rows', v_rows);
end;
$fn$;

revoke select on public.intel_passes, public.intel_checks, public.intel_notes from authenticated;

notify pgrst, 'reload schema';
commit;
