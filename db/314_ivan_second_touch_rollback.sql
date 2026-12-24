-- Rollback 314: drop only what 314 created, delete only its three config keys.
drop function if exists public.ivan_second_touch_recheck(uuid);
drop function if exists public.ivan_second_touch_retire_stale(timestamptz);
drop function if exists public.ivan_second_touch_mark(uuid, text, text, jsonb, uuid);
drop function if exists public.ivan_second_touch_claim(text, int, text, timestamptz);
drop function if exists public.ivan_second_touch_candidates(timestamptz, text, uuid[], text);
drop function if exists public.ivan_second_touch_cfg();
drop function if exists public.ivan_second_resource_public(text);
drop table if exists public.ivan_second_resources;
drop table if exists public.ivan_second_touch_claims;
delete from public.integration_config where key in ('ivan_scan_reopen_draft', 'ivan_second_resource', 'ivan_second_touch_config');
