-- 2026-12-01 · Outreach seat groups (plans/ios-app-outreach-grouping-2026-11-30.md, step 1).
-- Ivan: outreach is grouped by client, seats inside. IVAN = Iván, Anna, Leah. SWISHDM = Jonathan, Zeke.
-- ARCH = Davorin. RISE = Mattan. Each seat keeps its own counters and limits; nothing here sums them.
--
-- Additive only. A new table nobody else reads (outreach_seats is NOT reused: its settings have readers
-- outside this repo), two read RPCs for the operator, one switch. inbox_messages_v is not touched.
--
-- Account ids never live in this table or in app code: `account_key` names the integration_config key
-- that holds the seat's Unipile account, and the id is resolved inside the definer function only.
--
-- Switch: integration_config `inbox_seat_groups_enabled` (absent or anything but false/off/0/no = on).
--   Off brings back the old one-tab-per-tenant layout in the web app and IOS on their next read.

create table if not exists public.outreach_seat_registry (
  seat_key        text primary key,
  group_key       text not null,
  group_label     text not null,
  group_sort      int  not null,
  display_name    text not null,
  short_name      text not null,
  sort            int  not null,
  client_id       text not null,
  -- The tenant's default account: rows with sender_account_id NULL belong to it (Jonathan for swishdm).
  is_default_seat boolean not null default true,
  account_key     text,
  kind            text not null check (kind in ('owner', 'sdr', 'client')),
  counter_seat    text,
  cap_keys        jsonb not null default '{}'::jsonb,
  active          boolean not null default true,
  updated_at      timestamptz not null default now()
);

-- One default seat per tenant, so NULL-owner rows can never belong to two seats.
create unique index if not exists outreach_seat_registry_one_default
  on public.outreach_seat_registry (client_id) where is_default_seat;

alter table public.outreach_seat_registry enable row level security;
revoke all on public.outreach_seat_registry from anon, authenticated;

insert into public.outreach_seat_registry
  (seat_key, group_key, group_label, group_sort, display_name, short_name, sort, client_id, is_default_seat, account_key, kind, counter_seat, cap_keys)
values
  ('ivan',         'ivan',    'Ivan',    1, 'Iván Manfredi',      'Iván',     1, 'ivan',    true,  null, 'owner', 'ivan',
     '{"pause_invite":"ivan_conn_422_pause_until"}'),
  ('anna',         'ivan',    'Ivan',    1, 'Anna Sol Manfredi',  'Anna',     2, 'anna',    true,  null, 'sdr',   null, '{}'),
  ('leah',         'ivan',    'Ivan',    1, 'Leah McMichael',     'Leah',     3, 'leah',    true,  null, 'sdr',   null, '{}'),
  ('swishdm',      'swishdm', 'SwishDM', 2, 'Jonathan Kiekbusch', 'Jonathan', 1, 'swishdm', true,  'swishdm_unipile_account_id', 'client', 'swishdm',
     '{"invite_day":"swishdm_connect_daily_cap","invite_week":"swishdm_invite_week_cap","dm_day":"swishdm_dm_daily_cap","inmail_day":"swishdm_inmail_daily_cap","pause_invite":"swishdm_invite_pause_until","pause_dm":"swishdm_dm_pause_until","pause_inmail":"swishdm_inmail_pause_until"}'),
  ('swishdm_zeke', 'swishdm', 'SwishDM', 2, 'Zeke Daldy',         'Zeke',     2, 'swishdm', false, 'swishdm_zeke_unipile_account_id', 'client', 'swishdm_zeke',
     '{"ramp":"swishdm_zeke_connect_ramp","invite_week":"swishdm_zeke_invite_week_cap","day_override":"swishdm_zeke_send_day_overrides","dm_day":"swishdm_zeke_dm_daily_cap","pause_invite":"swishdm_zeke_invite_pause_until","pause_dm":"swishdm_zeke_dm_pause_until","kill_switch":"swishdm_zeke_enabled"}'),
  ('arch',         'arch',    'ARCH',    3, 'Davorin Smit',       'Davorin',  1, 'arch',    true,  null, 'client', 'arch',
     '{"pause_invite":"arch_conn_send_pause_until"}'),
  ('risedtc',      'risedtc', 'RISE',    4, 'Mattan Danino',      'Mattan',   1, 'risedtc', true,  null, 'client', 'risedtc',
     '{"pause_invite":"risedtc_conn_422_pause_until"}')
on conflict (seat_key) do nothing;

insert into public.integration_config (key, value)
values ('inbox_seat_groups_enabled', 'true')
on conflict (key) do nothing;

-- The groups and their seats, for the operator only. No account ids, no secrets.
create or replace function public.operator_outreach_seats()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare v_flag text;
begin
  perform public.anna_assert_operator();
  select lower(btrim(btrim(value), '"')) into v_flag from public.integration_config where key = 'inbox_seat_groups_enabled';
  return jsonb_build_object(
    'enabled', coalesce(v_flag, '') not in ('false', 'off', '0', 'no'),
    'seats', coalesce((
      select jsonb_agg(jsonb_build_object(
          'seat_key', r.seat_key, 'group_key', r.group_key, 'group_label', r.group_label, 'group_sort', r.group_sort,
          'display_name', r.display_name, 'short_name', r.short_name, 'sort', r.sort, 'client_id', r.client_id,
          'is_default_seat', r.is_default_seat, 'kind', r.kind, 'counter_seat', r.counter_seat, 'cap_keys', r.cap_keys,
          'connected', r.account_key is null or nullif(btrim(btrim(c.value), '"'), '') is not null)
        order by r.group_sort, r.sort, r.seat_key)
      from public.outreach_seat_registry r
      left join public.integration_config c on c.key = r.account_key
      where r.active), '[]'::jsonb));
end $function$;

-- Which conversations belong to a tenant's non-default seat (Zeke). Everything else on that tenant is
-- the default seat's (Jonathan's): NULL sender_account_id = default seat, per the Zeke wiring.
-- Evidence, any one is enough: the prospect's owner stamp, a message's sender stamp, or a message that
-- rode a chat on that seat's own account. A chat matched only by attendee is NOT used (a person can
-- know Zeke privately and still be Jonathan's prospect).
create or replace function public.operator_seat_owned_prospects()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
begin
  perform public.anna_assert_operator();
  return coalesce((
    with s as (
      select r.seat_key, r.client_id, nullif(btrim(btrim(c.value), '"'), '') as acct
      from public.outreach_seat_registry r
      join public.integration_config c on c.key = r.account_key
      where r.active and not r.is_default_seat
    ), hits as (
      select p.id as prospect_id, s.seat_key, s.client_id
      from s join public.outreach_prospects p on p.sender_account_id = s.acct
      where s.acct is not null
      union
      select m.prospect_id, s.seat_key, s.client_id
      from s join public.outreach_messages m on m.sender_account_id = s.acct
      where s.acct is not null
      union
      select m.prospect_id, s.seat_key, s.client_id
      from s
      join public.unipile_chats uc on uc.account_id = s.acct
      join public.outreach_messages m on m.unipile_chat_id = uc.chat_id
      where s.acct is not null
    )
    select jsonb_agg(jsonb_build_object('prospect_id', h.prospect_id, 'seat_key', h.seat_key) order by h.prospect_id, h.seat_key)
    from hits h
    join public.outreach_prospects p on p.id = h.prospect_id
    join public.outreach_campaigns cp on cp.id = p.campaign_id
    -- Never across tenants: a hit only counts on the seat's own client.
    where cp.client_id = h.client_id
  ), '[]'::jsonb);
end $function$;

revoke all on function public.operator_outreach_seats() from public, anon;
revoke all on function public.operator_seat_owned_prospects() from public, anon;
grant execute on function public.operator_outreach_seats() to authenticated, service_role;
grant execute on function public.operator_seat_owned_prospects() to authenticated, service_role;
