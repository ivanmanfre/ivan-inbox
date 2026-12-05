BEGIN;
-- Rollback of 20261205a. Refuses if swishdm rows exist (the old check would reject them); delete those first only
-- with an explicit decision, because snapshots are the weekly record.
do $$ begin
  if exists (select 1 from public.cb37_results_snapshots where client_id = 'swishdm')
     or exists (select 1 from public.cb37_own_pattern_results where client_id = 'swishdm') then
    raise exception '20261205a rollback: swishdm rows exist in cb37 snapshot tables; the old check would reject them';
  end if;
end $$;
alter table public.cb37_results_snapshots drop constraint cb37_results_snapshots_client_id_check;
alter table public.cb37_results_snapshots add constraint cb37_results_snapshots_client_id_check
  check (client_id = any (array['ivan'::text, 'risedtc'::text, 'arch'::text]));
alter table public.cb37_own_pattern_results drop constraint cb37_own_pattern_results_client_id_check;
alter table public.cb37_own_pattern_results add constraint cb37_own_pattern_results_client_id_check
  check (client_id = any (array['ivan'::text, 'risedtc'::text, 'arch'::text]));
COMMIT;
