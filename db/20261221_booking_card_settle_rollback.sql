-- Rolls back db/20261221_booking_card_settle.sql. Outcomes already saved stay on their cards (context.booking_outcome).
drop function if exists public.booking_card_settle(uuid, text, text, uuid, text, date);
drop function if exists public.booking_card_call(public.ops_drafts);
do $$
declare f text := pg_get_functiondef('public.ops_task_mark_booked(uuid,timestamptz)'::regprocedure);
  a constant text := 'select * into d from ops_drafts where id = p_draft_id and kind = ''task''';
begin
  execute replace(f, a || ' for update;', a || ';');
end $$;
