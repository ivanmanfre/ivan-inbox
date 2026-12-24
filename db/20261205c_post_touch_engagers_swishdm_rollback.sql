BEGIN;
-- Rollback of 20261205c. First revert n8n 67ibfU1VFD2rwW6o (CLIENTS_ALL back to ["ivan", "arch"]); backup at
-- ~/.claude/backups/content-brain-pipes-2026-12-05/67ib-before.workflow.ts. Then this removes the swishdm rows
-- (collected copies of public reactions, re-collectable) and restores the old check.
delete from public.post_touch_engagers where client_id = 'swishdm';
alter table public.post_touch_engagers drop constraint post_touch_engagers_client_id_check;
alter table public.post_touch_engagers add constraint post_touch_engagers_client_id_check
  check (client_id = any (array['ivan'::text, 'arch'::text]));
COMMIT;
