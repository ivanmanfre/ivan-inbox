-- What happened with each booking card (2026-12-21).
-- A booking card (kind='task', context.action='book_link') is opened when someone agrees to a call. Routine ones have been
-- hidden from Ops since 2026-12-17 (ops_drafts_digest_v), so nobody can mark them. The outreach review job reads the
-- thread and records one outcome here:
--   booked | handed_off | passed | later -> kept on the card, and an open card closes
--   open                                 -> kept on the card, which stays open and can be settled later
-- p_last is the newest message the job read and p_call the call it saw (booking_card_call). If either changed since, nothing is saved and
-- the job reads again.
-- Service only. Never books, never sends, never touches the prospect. Booked (db/216) stays the only path that
-- records a call time.

-- The call this card led to, as text:
--   a UTC time   a live call: the one the card's receipt names, or one this person booked around the card for a later time
--   'gone'       a call was booked, and it was canceled or is no longer on record. An old confirmation in the thread proves nothing.
--   'unreadable' the receipt's time is not a real date and time
--   null         no call was ever recorded
-- RISE receipts always have a row in booking_attributions, so without a live row the call is gone. Ivan and SwishDM cards booked by
-- hand have no row, so there the receipt stands unless that same call was canceled. A SwishDM receipt has the plain number as
-- meeting_id and the row's own id (tidycal:991) as calendar_event_id, so both count as the name.
-- Canceling clears the row's prospect (db/214), so for a row without one the sync log tells whose call it was: the entry's result
-- names the row, whatever event id came in. Unknown cancellations and conflicts prove nothing, and a row that has a person is theirs.
create or replace function public.booking_card_call(d public.ops_drafts) returns text
language sql stable security invoker set search_path = public as $$
  with said as (
    select d.context->>'booked_start_at' raw, d.context->>'booked_start_at' ~ '^\d{4}-\d\d-\d\d[T ]\d\d:\d\d[0-9:.]*(Z|[+-]\d\d(:?\d\d)?)$'
      and pg_input_is_valid(d.context->>'booked_start_at', 'timestamptz') ok
  ), card as (
    select raw, ok, case when ok then raw::timestamptz end at, d.context->>'prospect_id' pid,
      array[d.context#>>'{booked,meeting_id}', d.context#>>'{booked,calendar_event_id}'] ids from said
  ), calls as (
    select b.meeting_id, b.booked_at, b.meeting_start, coalesce(b.meeting_outcome, '') ~* '^cancel' canceled,
      coalesce(b.meeting_id = any(card.ids), false) named
    from booking_attributions b, card
    where b.meeting_id = any(card.ids)
      or ((b.prospect_id::text = card.pid
          or (b.prospect_id is null and exists (select 1 from booking_sync_log l
            where l.prospect_id::text = card.pid and not l.dry_run and l.detail#>>'{result,meeting_id}' = b.meeting_id
              and l.action in ('inserted', 'unchanged', 'rescheduled', 'cancelled', 'cancelled_by_time', 'rescheduled_by_previous',
                'same_meeting_other_source', 'same_as_hand_entered', 'hand_entered_untouched'))))
        and (b.meeting_start = card.at or (b.booked_at >= d.created_at - interval '3 days' and b.meeting_start >= d.created_at)))
  ), live as (
    select coalesce(calls.meeting_start, card.at) at from calls, card where not canceled order by named desc, booked_at, meeting_id limit 1
  )
  select case
    when not ok then 'unreadable'
    when exists (select 1 from live) then (select to_char(live.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') from live)
    when raw is not null and d.context->>'client_id' in ('ivan', 'swishdm')
      and not exists (select 1 from calls where canceled and (named or meeting_start = card.at))
      then to_char(card.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')
    when raw is not null or exists (select 1 from calls) then 'gone'
  end from card
$$;
revoke all on function public.booking_card_call(public.ops_drafts) from public, anon, authenticated;
grant execute on function public.booking_card_call(public.ops_drafts) to service_role;
-- The job reads through the management API's read-only role.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'supabase_read_only_user') then
    grant execute on function public.booking_card_call(public.ops_drafts) to supabase_read_only_user;
  end if;
end $$;

create or replace function public.booking_card_settle(p_id uuid, p_outcome text, p_quote text, p_last uuid, p_call text, p_until date default null)
returns jsonb language plpgsql security invoker set search_path = public as $$
declare d public.ops_drafts; v_out jsonb; v_last uuid; v_call text;
begin
  if p_outcome is null or p_outcome not in ('booked', 'handed_off', 'passed', 'later', 'open') then
    return jsonb_build_object('ok', false, 'error', 'unknown outcome');
  end if;
  if p_until is not null and p_outcome <> 'later' then
    return jsonb_build_object('ok', false, 'error', 'only later takes a day');
  end if;
  select * into d from ops_drafts where id = p_id and kind = 'task' and context->>'action' = 'book_link' for update;
  if not found then return jsonb_build_object('ok', false, 'error', 'not a booking card'); end if;
  if coalesce(d.context#>>'{booking_outcome,kind}', 'open') <> 'open' then
    return jsonb_build_object('ok', false, 'error', 'already settled');
  end if;
  -- An invite in flight, or sent and not recorded yet: the inbox finishes that card itself.
  if inbox_booking_card_inflight(d.context) or (d.sent_at is null and d.context ? 'invite_sent') then
    return jsonb_build_object('ok', false, 'error', 'being booked right now');
  end if;
  select m.id into v_last from outreach_messages m
   where m.prospect_id::text = d.context->>'prospect_id' and not coalesce(m.is_reaction, false)
     and nullif(btrim(m.message_text), '') is not null and (m.direction = 'inbound' or m.sent_at is not null)
     and coalesce(m.sent_at, m.created_at) >= d.created_at - interval '4 days'
   order by coalesce(m.sent_at, m.created_at) desc, m.created_at desc, m.id desc limit 1;
  if v_last is distinct from p_last then return jsonb_build_object('ok', false, 'error', 'thread changed'); end if;
  v_call := booking_card_call(d);
  if v_call = 'unreadable' then return jsonb_build_object('ok', false, 'error', 'unreadable call time'); end if;
  if v_call is distinct from p_call then return jsonb_build_object('ok', false, 'error', 'booking changed'); end if;
  if v_call = 'gone' and p_outcome = 'booked' then return jsonb_build_object('ok', false, 'error', 'that call is gone'); end if;
  v_out := jsonb_strip_nulls(jsonb_build_object('kind', p_outcome, 'at', now(), 'by', 'outreach_review',
    'quote', nullif(left(btrim(p_quote), 300), ''), 'until', p_until));
  update ops_drafts set context = context || jsonb_build_object('booking_outcome', v_out) where id = d.id;
  if p_outcome <> 'open' then
    -- Both stamps, like every other task close, so Booked by hand is refused from here on. Cards already done or removed keep their own state.
    update ops_drafts set approved_at = coalesce(approved_at, now()), sent_at = now()
     where id = d.id and sent_at is null and send_blocked_reason is null;
  end if;
  return jsonb_build_object('ok', true, 'outcome', v_out);
end $$;
revoke all on function public.booking_card_settle(uuid, text, text, uuid, text, date) from public, anon, authenticated;
grant execute on function public.booking_card_settle(uuid, text, text, uuid, text, date) to service_role;

-- Booked by hand (db/216, extended live on 2026-11-02) now locks the card before it checks that the card is still open, so it and
-- the job cannot both close one card. Patched in place, because the live function is newer than the file in this repo.
do $$
declare f text := pg_get_functiondef('public.ops_task_mark_booked(uuid,timestamptz)'::regprocedure);
  a constant text := 'select * into d from ops_drafts where id = p_draft_id and kind = ''task''';
begin
  if position(a || ' for update;' in f) > 0 then return; end if;
  if (length(f) - length(replace(f, a || ';', ''))) / length(a || ';') <> 1 then
    raise exception 'ops_task_mark_booked is not the version this patch was written for';
  end if;
  execute replace(f, a || ';', a || ' for update;');
end $$;
