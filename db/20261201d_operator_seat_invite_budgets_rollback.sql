-- Rollback of 20261201d: the app falls back to the send monitor's weekly numbers when this read fails.
drop function if exists public.operator_seat_invite_budgets();
