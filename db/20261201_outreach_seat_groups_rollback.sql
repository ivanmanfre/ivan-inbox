-- Rollback for 20261201_outreach_seat_groups.sql. The apps fall back to their built-in seat list.
-- To only switch the grouping off (keep the data): update integration_config set value='false' where key='inbox_seat_groups_enabled';
drop function if exists public.operator_seat_owned_prospects();
drop function if exists public.operator_outreach_seats();
drop table if exists public.outreach_seat_registry;
delete from public.integration_config where key = 'inbox_seat_groups_enabled';
