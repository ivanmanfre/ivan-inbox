-- db/20261212_intel_schema.sql
-- Intel desk and library (2026-12-12): what each card pass found, closed lane and purpose labels, notes.
-- Additive only: three new tables, six new nullable columns on intel_items, two indexes.
-- The select policies below do not run the operator check that the RPCs run. Fine with one login and
-- sign-up off. If a second login is ever added, tighten the three select policies first.
-- No existing column, row, policy, index or constraint is changed or dropped.
-- Readers: src/d/intel (through the RPCs in db/20261212_intel_rpcs.sql). Writers: the card-pass CLI and the feed.
-- Rollback: db/20261212_intel_schema_rollback.sql (run db/20261212_intel_rpcs_rollback.sql first).
begin;
set local lock_timeout = '5s';

-- 1. One row per card pass (a chat pass, a backfill of an old pass, or a rule).
create table if not exists public.intel_passes (
  id         uuid primary key default gen_random_uuid(),
  pass_key   text not null unique,                 -- 'chat:2026-12-12T14:05Z' | 'backfill:2026-11-25' | 'rule:<name>' | 'close:<id8>:<minute>'
  ran_at     timestamptz not null default now(),
  asked      text,                                 -- the words that started the pass
  source     text not null default 'chat' check (source in ('chat', 'backfill', 'rule')),
  n_cards    integer not null default 0,           -- computed by the RPC
  counts     jsonb not null default '{}'::jsonb,   -- {"clean": 6, "do": 1}; computed by the RPC
  note_file  text,                                 -- claude_memory.file_path of the pass note, if one exists
  created_at timestamptz not null default now()
);

-- 2. One row per card per pass. History is kept; the card points at its newest check.
create table if not exists public.intel_checks (
  id           uuid primary key default gen_random_uuid(),
  item_id      uuid not null references public.intel_items(id),
  pass_id      uuid not null references public.intel_passes(id),
  checked_at   timestamptz not null default now(),
  checked_by   text not null default 'claude' check (checked_by in ('claude', 'ivan', 'rule')),
  status       text not null check (status in
                 ('do', 'test', 'parked', 'line', 'built', 'tested_no', 'covered', 'clean', 'repeat', 'ruled', 'off', 'moot', 'noted', 'proposed')),
  reason       text not null check (length(btrim(reason)) >= 8),   -- what was checked and what was found
  finding      text,                               -- the number or fact, one sentence
  owed         text,                               -- what is still owed
  owed_by      text check (owed_by is null or owed_by in ('ivan', 'claude', 'client')),
  line         text,                               -- for status 'line': the sentence to hand to a writer
  proof        jsonb,                              -- for 'built': {"pr": 1, "repo": "..", "commit": "..", "job": ".."}
  duplicate_of uuid references public.intel_items(id),
  wake_on      text,                               -- for 'parked': the event it waits on
  ivan_quote   text,
  confidence   text not null default 'live' check (confidence in ('live', 'exact', 'high', 'rule')),
  created_at   timestamptz not null default now(),
  unique (item_id, pass_id)
);
create index if not exists intel_checks_item_idx on public.intel_checks (item_id, checked_at desc);
create index if not exists intel_checks_pass_idx on public.intel_checks (pass_id);

-- 3. Notes behind a card: a full write-up of one source, or one extra insight from it.
create table if not exists public.intel_notes (
  id         uuid primary key default gen_random_uuid(),
  item_id    uuid references public.intel_items(id) on delete set null,
  kind       text not null check (kind in ('deep_read', 'insight')),
  title      text not null,
  body       text not null,
  at_label   text,                                 -- '06:05-07:35'
  tag        text check (tag is null or tag in ('NEW', 'BETTER', 'CONFIRMS', 'CONTENT')),
  area       text,
  why        text,
  source_url text,
  source_key text not null unique,                 -- 'deep:<external_id>' | 'wide:<n>' | 'wide-article:<n>'
  created_at timestamptz not null default now()
);
create index if not exists intel_notes_item_idx on public.intel_notes (item_id);

-- 4. New nullable columns on the card. Null passes every check below, so current writers keep working.
alter table public.intel_items
  add column if not exists bucket       text,          -- sales | content | system. Set by a judge or a pass, never by a rule.
  add column if not exists label_src    text,          -- who set bucket: judge | batch | pass
  add column if not exists check_id     uuid,          -- newest intel_checks.id for this card (set by the RPC)
  add column if not exists check_status text,          -- copy of that check's status, for cheap filters
  add column if not exists checked_at   timestamptz,   -- copy of that check's checked_at
  add column if not exists note_paths   text[];        -- claude_memory.file_path values, e.g. 'project/<note>.md'

-- Added only when missing, so the file is safe to run again and removes nothing.
do $do$
begin
  if not exists (select 1 from pg_constraint where conrelid = 'public.intel_items'::regclass and conname = 'intel_items_bucket_chk') then
    alter table public.intel_items add constraint intel_items_bucket_chk
      check (bucket is null or bucket in ('sales', 'content', 'system'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.intel_items'::regclass and conname = 'intel_items_label_src_chk') then
    alter table public.intel_items add constraint intel_items_label_src_chk
      check (label_src is null or label_src in ('judge', 'batch', 'pass'));
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.intel_items'::regclass and conname = 'intel_items_check_status_chk') then
    alter table public.intel_items add constraint intel_items_check_status_chk
      check (check_status is null or check_status in
        ('do', 'test', 'parked', 'line', 'built', 'tested_no', 'covered', 'clean', 'repeat', 'ruled', 'off', 'moot', 'noted', 'proposed'));
  end if;
end
$do$;

create index if not exists intel_items_check_status_idx on public.intel_items (check_status) where check_status is not null;
create index if not exists intel_items_keep_created_idx on public.intel_items (created_at desc) where verdict = 'keep';

-- 5. RLS: authenticated reads, service_role writes. The app never writes these tables.
alter table public.intel_passes enable row level security;
alter table public.intel_checks enable row level security;
alter table public.intel_notes  enable row level security;

-- Created only when missing, so the file is safe to run again and removes nothing.
do $do$
declare
  t text;
begin
  foreach t in array array['intel_passes', 'intel_checks', 'intel_notes'] loop
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_service') then
      execute format('create policy %I on public.%I for all to service_role using (true) with check (true)', t || '_service', t);
    end if;
    if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = t and policyname = t || '_auth_select') then
      execute format('create policy %I on public.%I for select to authenticated using (true)', t || '_auth_select', t);
    end if;
  end loop;
end
$do$;

-- Supabase grants every new table to anon and authenticated by default. Take that back, then give select only.
revoke all on public.intel_passes, public.intel_checks, public.intel_notes from public, anon, authenticated;
grant select on public.intel_passes, public.intel_checks, public.intel_notes to authenticated;
grant all on public.intel_passes, public.intel_checks, public.intel_notes to service_role;

commit;
