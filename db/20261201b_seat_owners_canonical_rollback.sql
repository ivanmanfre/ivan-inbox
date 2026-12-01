-- Rollback for 20261201b: re-run the operator_seat_owned_prospects() block of 20261201_outreach_seat_groups.sql
-- (array shape; the apps from this branch read only the object shape and would then list SwishDM as unassigned),
-- or drop the function: the apps treat SwishDM ownership as unread and list those conversations as unassigned.
drop function if exists public.operator_seat_owned_prospects();
