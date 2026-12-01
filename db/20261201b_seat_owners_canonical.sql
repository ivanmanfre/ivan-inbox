-- 2026-12-01 b · Seat ownership read, canonical (cross review r1, findings 4 and 11).
-- Replaces operator_seat_owned_prospects() from 20261201_outreach_seat_groups.sql. Return shape is now an object:
--   { ok, reason, as_of, owners: [{prospect_id, seat_key}], unresolved: [prospect_id] }
-- · Ownership is the prospect's own stamp (outreach_prospects.sender_account_id), the one the senders and the
--   immutability trigger use. NULL = the tenant's default seat (Jonathan).
-- · Any other evidence that disagrees with the stamp (a message stamped with another account, a message that rode a
--   chat on a registered seat's account other than the stamped one, or a stamp that matches no registry seat of that
--   tenant) makes the prospect UNRESOLVED: the app lists it apart, never under a seat.
-- · Any seat of a split client (default included) whose account key is missing or blank makes the whole answer ok=false: the app then treats
--   every row of that tenant as unresolved, never as "nobody is Zeke's".
-- · as_of = the read's own time. The app treats a conversation that started after it as unresolved until the next read.
-- Readers (who-reads 2026-12-01): none outside the seat-groups branches (web useSeatGroups.ts, native SeatGroups.swift).
create or replace function public.operator_seat_owned_prospects()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare v_missing text[];
begin
  perform public.anna_assert_operator();
  -- Every active seat of a split client (default seat included) needs its account: without one of them a chat on
  -- that account cannot be told apart, so the answer is not known.
  select array_agg(r.seat_key order by r.seat_key) into v_missing
  from public.outreach_seat_registry r
  left join public.integration_config c on c.key = r.account_key
  where r.active
    and r.client_id in (select client_id from public.outreach_seat_registry where active group by client_id having count(*) > 1)
    and nullif(btrim(btrim(coalesce(c.value, '')), '"'), '') is null;
  if v_missing is not null then
    return jsonb_build_object('ok', false, 'reason', 'account_unavailable', 'seats', to_jsonb(v_missing), 'as_of', now(),
      'owners', '[]'::jsonb, 'unresolved', '[]'::jsonb);
  end if;
  return (
    with seats as (
      select r.seat_key, r.client_id, r.is_default_seat, nullif(btrim(btrim(coalesce(c.value, '')), '"'), '') as acct
      from public.outreach_seat_registry r
      left join public.integration_config c on c.key = r.account_key
      where r.active
    ), split as (
      -- Only tenants with more than one active seat are split.
      select client_id from seats group by client_id having count(*) > 1
    ), stamped as (
      select p.id as prospect_id, cp.client_id, p.sender_account_id as acct
      from public.outreach_prospects p
      join public.outreach_campaigns cp on cp.id = p.campaign_id
      join split sp on sp.client_id = cp.client_id
      where p.sender_account_id is not null
    ), owners as (
      select st.prospect_id, s.seat_key
      from stamped st join seats s on s.client_id = st.client_id and s.acct = st.acct and not s.is_default_seat
    ), evidence as (
      -- Message stamps that disagree with the prospect's stamp.
      select m.prospect_id
      from public.outreach_messages m
      join public.outreach_prospects p on p.id = m.prospect_id
      join public.outreach_campaigns cp on cp.id = p.campaign_id
      join split sp on sp.client_id = cp.client_id
      where m.sender_account_id is not null and m.sender_account_id is distinct from p.sender_account_id
      union
      -- A message on a chat of ANY registered seat of the client (default included) whose seat is not the one the
      -- prospect's stamp names (NULL stamp = the default seat). Chats on accounts no seat registers are not evidence.
      select m.prospect_id
      from seats s
      join public.unipile_chats uc on uc.account_id = s.acct
      join public.outreach_messages m on m.unipile_chat_id = uc.chat_id
      join public.outreach_prospects p on p.id = m.prospect_id
      join public.outreach_campaigns cp on cp.id = p.campaign_id and cp.client_id = s.client_id
      join split sp on sp.client_id = s.client_id
      where s.acct is not null
        and (case when s.is_default_seat then p.sender_account_id is not null else p.sender_account_id is distinct from s.acct end)
      union
      -- A stamp that is no registry seat of its tenant.
      select st.prospect_id from stamped st
      where not exists (select 1 from seats s where s.client_id = st.client_id and s.acct = st.acct and not s.is_default_seat)
    )
    select jsonb_build_object('ok', true, 'as_of', now(),
      'owners', coalesce((select jsonb_agg(jsonb_build_object('prospect_id', o.prospect_id, 'seat_key', o.seat_key) order by o.prospect_id)
                          from owners o where o.prospect_id not in (select prospect_id from evidence)), '[]'::jsonb),
      'unresolved', coalesce((select jsonb_agg(distinct e.prospect_id) from evidence e), '[]'::jsonb))
  );
end $function$;

revoke all on function public.operator_seat_owned_prospects() from public, anon;
grant execute on function public.operator_seat_owned_prospects() to authenticated, service_role;
