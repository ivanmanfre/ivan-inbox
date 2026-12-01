-- 2026-12-01 d · The invite week budget each sender enforces, readable by the operator app (Lanes cards).
-- Ivan 12-01: Davorin's card read 30/100 while his sender stops at 40 a day and 200 a week.
--
-- Every main seat's invite sender (Ivan + RISE 5ZXtArhobWrDDpfJ, ARCH 9FpJ1cUqoEPTCeP2, SwishDM liq2eF9e3mSC1am7)
-- stops when seat_invite_budget(<seat>).remaining <= 0 (integration_config.<seat>_invite_week_cap, calendar week from
-- Monday 00:00 UTC). seat_invite_budget is service_role only; this wrapper returns the same objects to the operator.
-- The send monitor's weekly cap reads other keys (ivan/risedtc_connect_weekly_cap 280, none for arch/swishdm).
-- Zeke (swishdm_zeke) is not here: his budget is the ramp (rpc swishdm_zeke_invite_budget), which the monitor reads.
-- Read only. Changes no cap and no send. Readers: the Lanes page (src/d/lanes/reads.ts fetchInviteBudgets).

create or replace function public.operator_seat_invite_budgets()
returns jsonb
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $function$
declare
  v_out jsonb := '[]'::jsonb;
  v_seat text;
begin
  perform public.anna_assert_operator();
  foreach v_seat in array array['ivan', 'arch', 'risedtc', 'swishdm'] loop
    begin
      v_out := v_out || jsonb_build_array(public.seat_invite_budget(v_seat));
    exception when others then
      v_out := v_out || jsonb_build_array(jsonb_build_object('seat', v_seat, 'error', sqlerrm));
    end;
  end loop;
  return jsonb_build_object('as_of', now(), 'seats', v_out);
end
$function$;

revoke all on function public.operator_seat_invite_budgets() from public, anon;
grant execute on function public.operator_seat_invite_budgets() to authenticated, service_role;
