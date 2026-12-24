-- Tests for db/20261212_member_mode.sql. Every assertion raises on failure.
--
-- Run AFTER the migration, inside the same transaction, and never commit:
--   begin; <db/20261212_member_mode.sql> <this file> rollback;
-- The proof used for this branch sends: begin; migration; this file; a final raise 'ALL_PASS_ROLLBACK'.
--
-- Fixtures are invented (names, companies, texts, urls) and created INSIDE the transaction: one prospect set in the
-- seat's real campaign (read from anna_lane_state, never printed) and one in an invented second campaign.
-- session_replication_role = replica is on ONLY while fixture rows are inserted or removed (so their INSERT triggers
-- queue no notification or work). It is switched back to origin before any member or owner function runs, so every
-- UPDATE trigger on outreach_messages fires for the approve and send paths, exactly as it would live.
-- No explicit table lock, and no trigger is disabled.

create or replace function pg_temp.assert_true(p_ok boolean, p_message text)
returns void language plpgsql as $$ begin if p_ok is distinct from true then raise exception 'assertion failed: %', p_message; end if; end $$;

-- Runs p_sql and requires it to raise exactly p_msg.
create or replace function pg_temp.expect_error(p_sql text, p_msg text)
returns void language plpgsql as $$
declare v_got text;
begin
  begin
    execute p_sql;
    v_got := '<no error>';
  exception when others then
    v_got := sqlerrm;
  end;
  if v_got is distinct from p_msg then
    raise exception 'assertion failed: expected error "%" from [%], got "%"', p_msg, left(p_sql, 80), v_got;
  end if;
end $$;

create or replace function pg_temp.as_service() returns void language sql as $$
  select set_config('request.jwt.claim.role', 'service_role', true), set_config('request.jwt.claim.sub', '', true), set_config('request.jwt.claims', '', true);
$$;
-- Sorted key set of a jsonb object.
create or replace function pg_temp.keys(p jsonb) returns text[] language sql as $$
  select coalesce(array_agg(k order by k), '{}') from jsonb_object_keys(p) k
$$;

create or replace function pg_temp.as_user(p_sub uuid) returns void language sql as $$
  select set_config('request.jwt.claim.role', 'authenticated', true), set_config('request.jwt.claim.sub', p_sub::text, true), set_config('request.jwt.claims', '', true);
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- 1. Tables: RLS on, zero policies, no privilege for anon / authenticated, audit append-only for service_role
-- ---------------------------------------------------------------------------------------------------------------
do $$
declare t text;
  v_tables constant text[] := array['member_accounts', 'member_enrol_codes', 'member_sessions', 'member_questions',
    'member_suggestions', 'member_content_notes', 'member_learn_progress', 'member_learn_guesses', 'member_audit'];
begin
  perform pg_temp.assert_true((select count(*) = 9 from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relname like 'member\_%'), 'exactly the 9 member tables exist');
  foreach t in array v_tables loop
    perform pg_temp.assert_true((select c.relrowsecurity from pg_class c where c.oid = ('public.' || t)::regclass), t || ': RLS enabled');
    perform pg_temp.assert_true((select count(*) = 0 from pg_policies where schemaname = 'public' and tablename = t), t || ': zero policies');
    perform pg_temp.assert_true(not has_table_privilege('anon', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'), t || ': anon has no privilege');
    perform pg_temp.assert_true(not has_table_privilege('authenticated', 'public.' || t, 'SELECT,INSERT,UPDATE,DELETE,TRUNCATE,REFERENCES,TRIGGER'), t || ': authenticated has no privilege');
    perform pg_temp.assert_true(not exists (select 1 from pg_class c, aclexplode(c.relacl) x where c.oid = ('public.' || t)::regclass and x.grantee = 0), t || ': PUBLIC has no privilege');
  end loop;
  perform pg_temp.assert_true(has_table_privilege('service_role', 'public.member_audit', 'SELECT,INSERT'), 'service_role reads and appends audit');
  perform pg_temp.assert_true(not has_table_privilege('service_role', 'public.member_audit', 'UPDATE') and not has_table_privilege('service_role', 'public.member_audit', 'DELETE')
    and not has_table_privilege('service_role', 'public.member_audit', 'TRUNCATE'), 'audit is append-only for service_role');
  perform pg_temp.assert_true(not exists (select 1 from pg_trigger tg join pg_class c on c.oid = tg.tgrelid where c.relname like 'member\_%' and not tg.tgisinternal), 'no trigger on member tables');
  perform pg_temp.assert_true(not exists (select 1 from pg_constraint k where k.contype = 'f' and k.conrelid::regclass::text like 'member\_%'
    and k.confrelid::regclass::text not like 'member\_%'), 'no foreign key to an existing table');
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Functions: security definer, fixed search_path, execute privileges exactly as specified
-- ---------------------------------------------------------------------------------------------------------------
do $$
declare r record;
  v_service constant text[] := array[
    'member_create_enrol_code', 'member_enrol_gate', 'member_enrol', 'member_session', 'member_signout',
    'member_audit_write', 'member_rate_reserve', 'member_threads', 'member_thread', 'member_learn_cases',
    'member_learn_case', 'member_seat_posts', 'member_content_drafts', 'member_today', 'member_questions',
    'member_help_context', 'member_suggest', 'member_send_authorize', 'member_send_commit', 'member_ask',
    'member_note', 'member_guess', 'member_progress', 'member_question_read'];
  v_owner constant text[] := array[
    'member_assert_owner', 'member_owner_overview', 'member_owner_answer', 'member_owner_approve_suggestion',
    'member_owner_dismiss_suggestion', 'member_owner_set_stage', 'member_owner_revoke', 'member_owner_notes_seen'];
  v_internal constant text[] := array[
    'member_seat_campaign', 'member_seat_post_key', 'member_draft_hash', 'member_seat_snapshot', 'member_seat_held',
    'member_seat_approve', 'member_try_uuid', 'member_hex64', 'member_projection', 'member_visible_messages',
    'member_learn_rows', 'member_ivan_review_drafts', 'member_context_snapshot'];
  v_anon boolean; v_auth boolean; v_svc boolean; v_public boolean;
begin
  for r in select p.oid, p.proname, p.prosecdef, p.proconfig, p.proacl from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname like 'member\_%' and p.proname <> 'member_zz_unrelated_probe' loop
    perform pg_temp.assert_true(r.proname = any (v_service || v_owner || v_internal), r.proname || ': in the migration''s explicit name lists');
    perform pg_temp.assert_true(r.prosecdef, r.proname || ': security definer');
    perform pg_temp.assert_true(r.proconfig @> array['search_path=public, pg_temp'], r.proname || ': search_path = public, pg_temp');
    perform pg_temp.assert_true(r.proacl is not null, r.proname || ': default PUBLIC execute removed');
    v_public := exists (select 1 from aclexplode(r.proacl) x where x.grantee = 0);
    v_anon := has_function_privilege('anon', r.oid, 'EXECUTE');
    v_auth := has_function_privilege('authenticated', r.oid, 'EXECUTE');
    v_svc := has_function_privilege('service_role', r.oid, 'EXECUTE');
    perform pg_temp.assert_true(not v_public and not v_anon, r.proname || ': no execute for PUBLIC or anon');
    if r.proname = any (v_owner) then
      perform pg_temp.assert_true(v_auth and v_svc, r.proname || ': owner function executable by authenticated and service_role');
    elsif r.proname = any (v_service) then
      perform pg_temp.assert_true(not v_auth and v_svc, r.proname || ': gateway function executable by service_role only');
    else
      perform pg_temp.assert_true(not v_auth and not v_svc, r.proname || ': internal helper executable by nobody but its owner');
    end if;
  end loop;
  perform pg_temp.assert_true((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = any (v_service || v_owner || v_internal))
    = cardinality(v_service) + cardinality(v_owner) + cardinality(v_internal), 'every listed function exists once');
  -- F5: the grant loop uses explicit names. The proof creates an unrelated public.member_zz_unrelated_probe() BEFORE
  -- the migration and records its ACL in member_t_probe_acl; it must come out untouched.
  if to_regprocedure('public.member_zz_unrelated_probe()') is not null then
    perform pg_temp.assert_true((select p.proacl is not distinct from t.acl from pg_proc p, member_t_probe_acl t
      where p.oid = 'public.member_zz_unrelated_probe()'::regprocedure), 'an unrelated member_* function keeps its privileges');
  else
    raise notice 'F5 probe absent (run through the proof wrapper to check it)';
  end if;
  -- F6: the audit identity sequence is closed to anon and authenticated
  perform pg_temp.assert_true(not has_sequence_privilege('anon', 'public.member_audit_id_seq', 'USAGE,SELECT,UPDATE')
    and not has_sequence_privilege('authenticated', 'public.member_audit_id_seq', 'USAGE,SELECT,UPDATE'), 'audit sequence closed to anon and authenticated');
  perform pg_temp.assert_true(not exists (select 1 from pg_class c, aclexplode(c.relacl) x
    where c.oid = 'public.member_audit_id_seq'::regclass and x.grantee = 0), 'audit sequence: PUBLIC has no privilege');
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Owner functions refuse a non-owner (a signed-in user who is not an operator)
-- ---------------------------------------------------------------------------------------------------------------
select pg_temp.as_user('7e570000-0000-4000-8000-0000000000ff');
do $$
begin
  perform pg_temp.expect_error('select member_assert_owner()', 'owner_only');
  perform pg_temp.expect_error('select member_owner_overview()', 'owner_only');
  perform pg_temp.expect_error($q$select member_owner_answer('7e570000-0000-4000-8000-000000000001', 'x', false)$q$, 'owner_only');
  perform pg_temp.expect_error($q$select member_owner_approve_suggestion('7e570000-0000-4000-8000-000000000001', 'x')$q$, 'owner_only');
  perform pg_temp.expect_error($q$select member_owner_dismiss_suggestion('7e570000-0000-4000-8000-000000000001', 'x')$q$, 'owner_only');
  perform pg_temp.expect_error($q$select member_owner_set_stage('7e570000-0000-4000-8000-000000000001', 'learn')$q$, 'owner_only');
  perform pg_temp.expect_error($q$select member_owner_revoke('7e570000-0000-4000-8000-000000000001')$q$, 'owner_only');
  perform pg_temp.expect_error($q$select member_owner_notes_seen(array['7e570000-0000-4000-8000-000000000001'::uuid])$q$, 'owner_only');
end $$;

-- An operator of the owner's agent account passes (same predicate as anna_assert_operator).
do $$
declare v_op uuid;
begin
  select o into v_op from outreach_agent_accounts a, unnest(a.operator_ids) o where a.client_id = 'ivan' limit 1;
  if v_op is not null then
    perform pg_temp.as_user(v_op);
    perform pg_temp.assert_true(member_owner_overview() ? 'members', 'the owner reads the overview');
  end if;
end $$;

select pg_temp.as_service();

-- ---------------------------------------------------------------------------------------------------------------
-- 4. Fixtures (invented): campaign A = the seat's campaign, campaign B = an invented second campaign
-- ---------------------------------------------------------------------------------------------------------------
create temp table member_t_ids on commit drop as
select (select s.campaign_id from anna_lane_state s where s.id) as camp_a,
       '7e570000-0000-4000-8000-00000000c00b'::uuid as camp_b,
       '7e570000-0000-4000-8000-0000000000a1'::uuid as pa,
       '7e570000-0000-4000-8000-0000000000a2'::uuid as pa2,
       '7e570000-0000-4000-8000-0000000000b1'::uuid as pb,
       '7e570000-0000-4000-8000-0000000001a2'::uuid as a_case,
       '7e570000-0000-4000-8000-0000000001b2'::uuid as b_case,
       '7e570000-0000-4000-8000-000000000da1'::uuid as d1,
       '7e570000-0000-4000-8000-000000000da2'::uuid as d2,
       '7e570000-0000-4000-8000-000000000db1'::uuid as db,
       '7e570000-0000-4000-8000-0000000005a1'::uuid as sp_a,
       '7e570000-0000-4000-8000-0000000005b1'::uuid as sp_x,
       '7e570000-0000-4000-8000-0000000006a1'::uuid as cd_ivan,
       '7e570000-0000-4000-8000-0000000006b1'::uuid as cd_client,
       '7e570000-0000-4000-8000-0000000000e1'::uuid as m1,
       '7e570000-0000-4000-8000-0000000000e2'::uuid as m2;

do $$ begin perform pg_temp.assert_true((select camp_a is not null from member_t_ids), 'the seat has a campaign'); end $$;

set local session_replication_role = replica;

insert into outreach_campaigns (id, name, client_id) select camp_b, 'Member mode test campaign B', 'member_test' from member_t_ids;

insert into outreach_prospects (id, campaign_id, linkedin_url, name, company, headline)
select pa, camp_a, 'https://www.linkedin.com/in/member-mode-test-alba-7e57', 'Alba Ficticia', 'Inventada SL', 'Head of Growth' from member_t_ids
union all select pa2, camp_a, 'https://www.linkedin.com/in/member-mode-test-bruno-7e57', 'Bruno Ficticio', 'Otra Inventada', 'Founder' from member_t_ids
union all select pb, camp_b, 'https://www.linkedin.com/in/member-mode-test-beta-7e57', 'Beta Prospecto', 'Beta Secreta SA', 'CEO' from member_t_ids;

insert into anna_invites (prospect_id, original_campaign_id, status)
select pa, camp_a, 'accepted' from member_t_ids
union all select pa2, camp_a, 'accepted' from member_t_ids
union all select pb, camp_b, 'accepted' from member_t_ids;

insert into outreach_messages (id, prospect_id, direction, message_text, message_type, channel, sent_at, created_at)
select gen_random_uuid(), pa, 'outbound', 'Hi Alba, thanks for connecting.', 'dm', 'linkedin', now() - interval '5 days', now() - interval '5 days' from member_t_ids
union all select a_case, pa, 'inbound', 'Thanks! What do you do exactly?', 'reply', 'linkedin', now() - interval '4 days', now() - interval '4 days' from member_t_ids
union all select gen_random_uuid(), pa, 'outbound', 'We help teams post consistently. How do you handle it today?', 'manual_reply', 'linkedin', now() - interval '3 days', now() - interval '3 days' from member_t_ids
union all select gen_random_uuid(), pa, 'inbound', 'Mostly ad hoc, to be honest.', 'reply', 'linkedin', now() - interval '2 days', now() - interval '2 days' from member_t_ids
union all select gen_random_uuid(), pa2, 'inbound', 'Sounds interesting, tell me more.', 'reply', 'linkedin', now() - interval '2 days', now() - interval '2 days' from member_t_ids
union all select gen_random_uuid(), pb, 'outbound', 'Beta secret opener', 'dm', 'linkedin', now() - interval '5 days', now() - interval '5 days' from member_t_ids
union all select b_case, pb, 'inbound', 'Beta secret inbound', 'reply', 'linkedin', now() - interval '4 days', now() - interval '4 days' from member_t_ids
union all select gen_random_uuid(), pb, 'outbound', 'Beta secret reply', 'manual_reply', 'linkedin', now() - interval '3 days', now() - interval '3 days' from member_t_ids
union all select gen_random_uuid(), pb, 'inbound', 'Beta secret second inbound', 'reply', 'linkedin', now() - interval '2 days', now() - interval '2 days' from member_t_ids;

-- Held drafts carry the seat's stamp exactly as the drafter writes it (client id + conversation snapshot).
insert into outreach_messages (id, prospect_id, direction, message_text, message_type, channel, ai_model, sent_at, created_at, draft_evidence)
select d1, pa, 'outbound', 'Makes sense. What would good look like for you?', 'dm', 'linkedin', 'inbox_on_demand_reply', null::timestamptz, now() - interval '1 day',
       jsonb_build_object('client_id', 'anna', 'anna_snapshot', anna_conversation_snapshot(pa)) from member_t_ids
union all select d2, pa2, 'outbound', 'Happy to. What are you working on right now?', 'dm', 'linkedin', 'inbox_on_demand_reply', null::timestamptz, now() - interval '1 day',
       jsonb_build_object('client_id', 'anna', 'anna_snapshot', anna_conversation_snapshot(pa2)) from member_t_ids
union all select db, pb, 'outbound', 'Beta secret draft', 'dm', 'linkedin', 'inbox_on_demand_reply', null::timestamptz, now() - interval '1 day',
       jsonb_build_object('client_id', 'anna', 'anna_snapshot', anna_conversation_snapshot(pb)) from member_t_ids;

insert into ivan_seat_posts (id, seat_key, post_text, scheduled_at, status)
select sp_a, 'anna', 'Member mode test post for the seat.', now() + interval '400 days', 'scheduled' from member_t_ids
union all select sp_x, k.other_seat, 'Beta secret post of another seat.', now() + interval '400 days', 'scheduled'
  from member_t_ids,
       -- another seat key the table accepts, read from its own CHECK constraint (never named in this file)
       lateral (select x[1] as other_seat
                  from pg_constraint c, regexp_matches(pg_get_constraintdef(c.oid), '''([a-z_]+)''::text', 'g') x
                 where c.conrelid = 'public.ivan_seat_posts'::regclass and c.conname = 'ivan_seat_posts_seat_key_check' and x[1] <> 'anna'
                 limit 1) k;

insert into carousel_drafts (id, client_id, status, type, title, post_body)
select cd_ivan, null, 'review', 'text', 'Member mode test draft', 'Invented body for the owner lane.' from member_t_ids
union all select cd_client, 'member_test_client', 'review', 'text', 'Beta secret client draft', 'Beta secret client lane body.' from member_t_ids;

insert into member_accounts (id, display_name, seat_key) select m1, 'Lucia Prueba', 'anna' from member_t_ids;
insert into member_accounts (id, display_name, seat_key, revoked_at) select m2, 'Tomas Ejemplo', 'anna', now() from member_t_ids;
insert into member_questions (id, member_id, context_kind, question)
select '7e570000-0000-4000-8000-0000000009b2', m2, 'general', 'Beta secret question' from member_t_ids;

-- Fixtures are in: every trigger runs from here on.
set local session_replication_role = origin;
do $$ begin perform pg_temp.assert_true(current_setting('session_replication_role') = 'origin', 'triggers enabled for the functions under test'); end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 5. Scoped readers return nothing across campaigns
-- ---------------------------------------------------------------------------------------------------------------
do $$
declare x member_t_ids; v jsonb; v_cursor text; v_seen_a boolean := false; v_pages int := 0; v_all text := ''; i int;
begin
  select * into x from member_t_ids;

  -- threads: walk every page; every row is a campaign-A prospect, A's fixture appears, B's never.
  loop
    v := member_threads(x.m1, 'all', v_cursor);
    perform pg_temp.assert_true(v ? 'rows' and not v ? 'error', 'member_threads answers');
    perform pg_temp.assert_true(not exists (select 1 from jsonb_array_elements(v->'rows') r
      join outreach_prospects p on p.id = (r->>'prospect_id')::uuid where p.campaign_id is distinct from x.camp_a)
      and not exists (select 1 from jsonb_array_elements(v->'rows') r where not exists (select 1 from outreach_prospects p where p.id = (r->>'prospect_id')::uuid)),
      'member_threads: every row is in the seat campaign');
    v_seen_a := v_seen_a or exists (select 1 from jsonb_array_elements(v->'rows') r where (r->>'prospect_id')::uuid = x.pa);
    v_all := v_all || (v->'rows')::text;
    v_cursor := v->>'next_cursor';
    v_pages := v_pages + 1;
    exit when v_cursor is null or v_pages > 200;
  end loop;
  perform pg_temp.assert_true(v_seen_a, 'member_threads: campaign A fixture listed');
  perform pg_temp.assert_true(position(x.pb::text in v_all) = 0 and position('Beta secret' in v_all) = 0, 'member_threads: nothing of campaign B');
  v := member_threads(x.m1, 'waiting', null);
  perform pg_temp.assert_true(not exists (select 1 from jsonb_array_elements(v->'rows') r where (r->>'waiting')::boolean is not true), 'waiting filter');
  perform pg_temp.assert_true(member_threads(x.m1, 'everything', null) = '{"error": "invalid"}'::jsonb, 'bad filter');
  perform pg_temp.assert_true(member_threads(x.m1, 'all', 'garbage') = '{"error": "invalid"}'::jsonb, 'bad cursor');

  -- thread
  perform pg_temp.assert_true(member_thread(x.m1, x.pb) is null, 'member_thread: campaign B prospect is null');
  perform pg_temp.assert_true(member_thread(x.m1, gen_random_uuid()) is null, 'member_thread: unknown id is null');
  v := member_thread(x.m1, x.pa);
  perform pg_temp.assert_true(v is not null and v->'prospect'->>'name' = 'Alba Ficticia', 'member_thread: campaign A prospect');
  perform pg_temp.assert_true(jsonb_array_length(v->'messages') = 4, 'member_thread: visible messages only (no draft)');
  perform pg_temp.assert_true(position(x.d1::text in (v->'messages')::text) = 0, 'member_thread: the draft is not a message');
  perform pg_temp.assert_true(position('draft_evidence' in v::text) = 0 and position('ai_model' in v::text) = 0 and position('anna_snapshot' in v::text) = 0
    and position('qa_' in v::text) = 0, 'member_thread: no evidence, model or QA fields');
  perform pg_temp.assert_true((v->'draft'->>'message_id')::uuid = x.d1, 'member_thread: held draft found');
  perform pg_temp.assert_true(v->'draft'->>'base_hash' = (select md5(m.message_text || '|' || coalesce(m.draft_evidence->>'anna_snapshot', '')) from outreach_messages m where m.id = x.d1),
    'member_thread: base_hash = md5(text|snapshot)');

  -- learn
  v := member_learn_cases(x.m1);
  perform pg_temp.assert_true(not exists (select 1 from jsonb_array_elements(v->'cases') c
      join outreach_messages m on m.id = (c->>'case_ref')::uuid join outreach_prospects p on p.id = m.prospect_id
     where p.campaign_id is distinct from x.camp_a), 'member_learn_cases: every case in the seat campaign');
  perform pg_temp.assert_true(position('Beta secret' in v::text) = 0, 'member_learn_cases: nothing of campaign B');
  perform pg_temp.assert_true(position('actual_reply' in v::text) = 0 and position('We help teams post consistently' in v::text) = 0, 'member_learn_cases: actual reply withheld');
  perform pg_temp.assert_true(member_learn_case(x.m1, x.b_case) is null, 'member_learn_case: campaign B case is null');
  perform pg_temp.assert_true(member_learn_case(x.m1, x.a_case)->>'actual_reply_text' = 'We help teams post consistently. How do you handle it today?', 'member_learn_case: A case with its reply');

  -- seat posts, content drafts
  v := to_jsonb(member_seat_posts(x.m1));
  perform pg_temp.assert_true(position(x.sp_a::text in v::text) > 0, 'member_seat_posts: own seat post listed');
  perform pg_temp.assert_true(position(x.sp_x::text in v::text) = 0, 'member_seat_posts: another seat never');
  v := to_jsonb(member_content_drafts(x.m1));
  perform pg_temp.assert_true(position(x.cd_ivan::text in v::text) > 0, 'member_content_drafts: owner-lane review draft listed');
  perform pg_temp.assert_true(position(x.cd_client::text in v::text) = 0 and position('Beta secret' in v::text) = 0, 'member_content_drafts: client lane never');

  -- today, help context
  v := member_today(x.m1);
  perform pg_temp.assert_true(jsonb_array_length(v->'cards') <= 5, 'member_today: at most five cards');
  perform pg_temp.assert_true(position(x.pb::text in v::text) = 0 and position('Beta secret' in v::text) = 0, 'member_today: nothing of campaign B');
  perform pg_temp.assert_true(member_help_context(x.m1, 'thread', x.pb::text) = '{"error": "not_found"}'::jsonb, 'help context: B thread');
  perform pg_temp.assert_true(member_help_context(x.m1, 'draft', x.db::text) = '{"error": "not_found"}'::jsonb, 'help context: B draft');
  perform pg_temp.assert_true(member_help_context(x.m1, 'seat_post', x.sp_x::text) = '{"error": "not_found"}'::jsonb, 'help context: other seat post');
  perform pg_temp.assert_true(member_help_context(x.m1, 'content_draft', x.cd_client::text) = '{"error": "not_found"}'::jsonb, 'help context: client draft');
  perform pg_temp.assert_true(member_help_context(x.m1, 'thread', x.pa::text)->'context'->>'first_name' = 'Alba', 'help context: A thread');

  -- writers refuse ids of campaign B and write nothing
  perform pg_temp.assert_true(member_ask(x.m1, 'thread', x.pb::text, 'q?') = '{"error": "not_found"}'::jsonb, 'member_ask: B thread');
  perform pg_temp.assert_true(member_ask(x.m1, 'draft', x.db::text, 'q?') = '{"error": "not_found"}'::jsonb, 'member_ask: B draft');
  perform pg_temp.assert_true(member_note(x.m1, 'seat_post', x.sp_x::text, 'typo', null) = '{"error": "not_found"}'::jsonb, 'member_note: other seat');
  perform pg_temp.assert_true(member_note(x.m1, 'content_draft', x.cd_client::text, 'typo', null) = '{"error": "not_found"}'::jsonb, 'member_note: client draft');
  perform pg_temp.assert_true(member_guess(x.m1, x.b_case, 'a guess', null) = '{"error": "not_found"}'::jsonb, 'member_guess: B case');
  perform pg_temp.assert_true(member_question_read(x.m1, '7e570000-0000-4000-8000-0000000009b2') = '{"error": "not_found"}'::jsonb, 'member_question_read: another member');
  perform pg_temp.assert_true((select count(*) from member_questions where member_id = x.m1) = 0 and (select count(*) from member_content_notes) = 0
    and (select count(*) from member_learn_guesses) = 0, 'refused writers wrote nothing');

  -- ask builds the snapshot on the server
  v := member_ask(x.m1, 'thread', x.pa::text, '¿Qué le respondo?');
  perform pg_temp.assert_true(v ? 'question', 'member_ask: A thread');
  perform pg_temp.assert_true((select q.context_snapshot->>'first_name' = 'Alba' and position('Mostly ad hoc' in q.context_snapshot::text) > 0
    from member_questions q where q.member_id = x.m1), 'member_ask: snapshot built server side');

  -- F7: an uppercase uuid ref is stored lowercase and the question shows on the thread
  v := member_ask(x.m1, 'thread', upper(x.pa::text), '¿Y si no contesta?');
  perform pg_temp.assert_true(v->'question'->>'context_ref' = x.pa::text, 'member_ask: uppercase ref stored lowercase');
  perform pg_temp.assert_true(exists (select 1 from jsonb_array_elements(member_thread(x.m1, x.pa)->'questions') q
    where q->>'question' = '¿Y si no contesta?'), 'member_thread lists the question asked with an uppercase ref');

  -- F3/F4: reservations are counted and inserted atomically before the work: help 30, learn-guess 30, ask 10
  for i in 1..10 loop perform pg_temp.assert_true(member_rate_reserve(x.m1, 'ask'), 'ask reservation ' || i); end loop;
  perform pg_temp.assert_true(not member_rate_reserve(x.m1, 'ask'), '11th ask in the hour refused');
  for i in 1..30 loop perform pg_temp.assert_true(member_rate_reserve(x.m1, 'help'), 'help reservation ' || i); end loop;
  perform pg_temp.assert_true(not member_rate_reserve(x.m1, 'help'), '31st help in the hour refused');
  for i in 1..30 loop perform pg_temp.assert_true(member_rate_reserve(x.m1, 'learn-guess'), 'learn-guess reservation ' || i); end loop;
  perform pg_temp.assert_true(not member_rate_reserve(x.m1, 'learn-guess'), '31st learn-guess in the hour refused');
  perform pg_temp.assert_true((select count(*) = 70 from member_audit where member_id = x.m1 and outcome = 'reserved'), 'one row per granted reservation');
  perform pg_temp.assert_true(not member_rate_reserve(x.m1, 'send') and not member_rate_reserve(x.m1, null)
    and not member_rate_reserve(null, 'help') and not member_rate_reserve(x.m2, 'help'), 'unknown kind, null or revoked member refused');

  -- a revoked member reads nothing
  perform pg_temp.assert_true(member_threads(x.m2, 'all', null) is null and member_thread(x.m2, x.pa) is null and member_today(x.m2) is null
    and member_questions(x.m2) is null and member_ask(x.m2, 'general', null, 'q') = '{"error": "not_found"}'::jsonb, 'revoked member reads and writes nothing');
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 6. Stage gating, owner overview shape, owner approve (snapshot check, Edit path), send authorization and commit
-- ---------------------------------------------------------------------------------------------------------------
do $$
declare x member_t_ids; h1 text; h2 text; v jsonb; e jsonb; s uuid; v_judge text;
  v_inbound constant uuid := '7e570000-0000-4000-8000-0000000000f1';
  v_edited constant text := 'Makes sense. What would good look like for you this quarter, roughly?';
begin
  select * into x from member_t_ids;
  select md5(message_text || '|' || coalesce(draft_evidence->>'anna_snapshot', '')) into h1 from outreach_messages where id = x.d1;
  select md5(message_text || '|' || coalesce(draft_evidence->>'anna_snapshot', '')) into h2 from outreach_messages where id = x.d2;

  perform pg_temp.assert_true(member_suggest(x.m1, x.d1, h1, 'Better text', null) = '{"error": "forbidden_stage"}'::jsonb, 'suggest refused in learn');
  perform pg_temp.expect_error(format('select member_owner_set_stage(%L, %L)', x.m1, 'send'), 'stage_not_allowed');
  perform pg_temp.assert_true(member_owner_set_stage(x.m1, 'prepare')->>'stage' = 'prepare', 'owner moves learn -> prepare');
  perform pg_temp.assert_true(member_suggest(x.m1, x.db, md5('x'), 'Better text', null) = '{"error": "not_found"}'::jsonb, 'suggest: B draft');
  perform pg_temp.assert_true(member_suggest(x.m1, x.d1, md5('stale'), 'Better text', null) = '{"error": "draft_changed"}'::jsonb, 'suggest: stale base_hash');
  v := member_suggest(x.m1, x.d1, h1, 'Makes sense. What would good look like for you this quarter?', 'more specific');
  perform pg_temp.assert_true(v->'suggestion'->>'status' = 'submitted', 'suggest in prepare');
  s := (v->'suggestion'->>'id')::uuid;
  perform pg_temp.assert_true((select base_snapshot = anna_conversation_snapshot(x.pa) and base_hash = h1 from member_suggestions where id = s),
    'suggest stores the text+snapshot base_hash and the live conversation snapshot');
  perform pg_temp.assert_true(member_note(x.m1, 'seat_post', x.sp_a::text, 'typo', 'Falta una coma.') ? 'note', 'member note on own seat post');

  -- owner overview: exactly the keys and types MemberOwnerModels.swift decodes
  v := member_owner_overview();
  perform pg_temp.assert_true(pg_temp.keys(v) = array['members', 'notes', 'questions', 'suggestions'], 'overview top-level keys');
  select m into e from jsonb_array_elements(v->'members') m where m->>'id' = x.m1::text;
  perform pg_temp.assert_true(e is not null and pg_temp.keys(e) = array['can_send', 'counters', 'display_name', 'id', 'last_seen_at', 'seat_key', 'stage'],
    'overview members[] keys');
  perform pg_temp.assert_true(e->>'display_name' = 'Lucia Prueba' and e->>'seat_key' = 'anna' and e->>'stage' = 'prepare'
    and jsonb_typeof(e->'can_send') = 'boolean' and jsonb_typeof(e->'last_seen_at') in ('null', 'string'), 'overview member values and types');
  perform pg_temp.assert_true(pg_temp.keys(e->'counters') = array['guesses_close', 'guesses_different', 'guesses_same',
    'suggestions_approved', 'suggestions_changed', 'suggestions_dismissed'], 'overview members[].counters keys');
  perform pg_temp.assert_true(not exists (select 1 from jsonb_each(e->'counters') c where jsonb_typeof(c.value) <> 'number'), 'counters are numbers');
  perform pg_temp.assert_true(not exists (select 1 from jsonb_array_elements(v->'members') m where m->>'id' = x.m2::text), 'revoked member not listed');
  select q into e from jsonb_array_elements(v->'questions') q where q->>'member_id' = x.m1::text;
  perform pg_temp.assert_true(e is not null and pg_temp.keys(e) = array['context_kind', 'context_label', 'context_ref', 'context_snapshot',
    'created_at', 'id', 'member_id', 'member_name', 'question'], 'overview questions[] keys');
  perform pg_temp.assert_true(e->>'member_name' = 'Lucia Prueba' and e->>'context_kind' = 'thread' and e->>'context_label' = 'Alba Ficticia'
    and jsonb_typeof(e->'context_snapshot') = 'object' and e->'context_snapshot'->>'prospect_name' = 'Alba Ficticia'
    and jsonb_typeof(e->'context_snapshot'->'messages') = 'array', 'overview question label and snapshot');
  select q into e from jsonb_array_elements(v->'suggestions') q where q->>'id' = s::text;
  perform pg_temp.assert_true(e is not null and pg_temp.keys(e) = array['base_hash', 'created_at', 'draft_text', 'has_scan', 'id', 'member_id',
    'member_name', 'message_id', 'note', 'prospect_id', 'prospect_name', 'suggested_text'], 'overview suggestions[] keys');
  perform pg_temp.assert_true(e->>'message_id' = x.d1::text and e->>'prospect_name' = 'Alba Ficticia' and e->>'member_name' = 'Lucia Prueba'
    and e->>'draft_text' = 'Makes sense. What would good look like for you?' and e->>'base_hash' = h1
    and jsonb_typeof(e->'has_scan') = 'boolean' and not (e->>'has_scan')::boolean and e->>'note' = 'more specific', 'overview suggestion values');
  select q into e from jsonb_array_elements(v->'notes') q where q->>'target_ref' = x.sp_a::text;
  perform pg_temp.assert_true(e is not null and pg_temp.keys(e) = array['created_at', 'id', 'member_name', 'note', 'target_kind', 'target_ref', 'verdict'],
    'overview notes[] keys');
  perform pg_temp.assert_true(e->>'target_kind' = 'seat_post' and e->>'verdict' = 'typo' and e->>'member_name' = 'Lucia Prueba', 'overview note values');
  perform pg_temp.assert_true(position('Beta secret' in v::text) = 0, 'overview carries nothing of campaign B');

  -- send authorization refuses below stage send, while can_send is false, out of scope, changed
  perform pg_temp.assert_true(member_send_authorize(x.m1, x.d2, h2) = '{"error": "forbidden_stage"}'::jsonb, 'authorize refused in prepare');
  update member_accounts set stage = 'send', can_send = false where id = x.m1;
  perform pg_temp.assert_true(member_send_authorize(x.m1, x.d2, h2) = '{"error": "send_locked"}'::jsonb, 'authorize refused while can_send is false');
  perform pg_temp.assert_true(member_send_commit(x.m1, null, x.d2, h2, 'Hi', 'simple') = '{"error": "send_locked"}'::jsonb, 'commit refused while can_send is false');
  perform pg_temp.assert_true((select approved_at is null from outreach_messages where id = x.d2), 'nothing approved while locked');
  update member_accounts set can_send = true, daily_send_cap = 1 where id = x.m1;
  perform pg_temp.assert_true(member_send_authorize(x.m1, x.db, h2) = '{"error": "not_found"}'::jsonb, 'authorize: B draft');
  perform pg_temp.assert_true(member_send_authorize(x.m1, x.d2, md5('stale')) = '{"error": "draft_changed"}'::jsonb, 'authorize: stale base_hash');
  v := member_send_authorize(x.m1, x.d2, h2);
  perform pg_temp.assert_true((v->>'ok')::boolean and position('Sounds interesting' in (v->'messages')::text) > 0, 'authorize ok returns the server-side conversation');

  -- owner approve refuses when the conversation moved on (a new visible inbound since the suggestion)
  execute 'set local session_replication_role = replica';
  insert into outreach_messages (id, prospect_id, direction, message_text, message_type, channel, sent_at, created_at)
  values (v_inbound, x.pa, 'inbound', 'Actually, one more question first.', 'reply', 'linkedin', now(), now());
  execute 'set local session_replication_role = origin';
  perform pg_temp.assert_true(anna_conversation_snapshot(x.pa) <> (select base_snapshot from member_suggestions where id = s), 'snapshot moved');
  perform pg_temp.expect_error(format('select member_owner_approve_suggestion(%L, %L)', s, 'Makes sense. What would good look like for you this quarter?'), 'draft_changed');
  perform pg_temp.assert_true((select status = 'submitted' from member_suggestions where id = s), 'suggestion still submitted after a refused approve');
  perform pg_temp.assert_true((select approved_at is null from outreach_messages where id = x.d1), 'refused approve approved nothing');
  execute 'set local session_replication_role = replica';
  delete from outreach_messages where id = v_inbound;
  execute 'set local session_replication_role = origin';

  -- owner Edit path: the edited text is saved into the held draft first (text hash now stale), then approved
  update outreach_messages set message_text = v_edited where id = x.d1;
  perform pg_temp.assert_true((select md5(message_text || '|' || coalesce(draft_evidence->>'anna_snapshot', '')) <> h1 from outreach_messages where id = x.d1),
    'the text-based base_hash is stale after the owner edit');
  perform pg_temp.assert_true(member_seat_held('anna', x.d1), 'the edited draft is still held');
  v := member_owner_approve_suggestion(s, v_edited);
  perform pg_temp.assert_true(v->>'status' = 'changed' and v->>'final_text' = v_edited, 'approve after an owner edit records changed');
  perform pg_temp.assert_true((select approved_at is not null and message_text = v_edited and message_type = 'manual_reply' from outreach_messages where id = x.d1),
    'seat approve RPC approved the draft with the owner text (UPDATE triggers ran)');
  perform pg_temp.expect_error(format('select member_owner_approve_suggestion(%L, %L)', s, 'again'), 'suggestion_closed');
  -- receipt that the existing UPDATE triggers fired: the revision trigger wrote a row for the edit and for the approve
  perform pg_temp.assert_true((select count(*) >= 2 from outreach_message_revisions where message_id = x.d1 and op = 'UPDATE'),
    'existing UPDATE triggers ran on the edit and the approve');
  v := member_owner_overview();
  perform pg_temp.assert_true(not exists (select 1 from jsonb_array_elements(v->'suggestions') q where q->>'id' = s::text), 'decided suggestion leaves the overview');
  perform pg_temp.assert_true((select (m->'counters'->>'suggestions_changed')::int = 1 and (m->'counters'->>'suggestions_approved')::int = 0
    from jsonb_array_elements(v->'members') m where m->>'id' = x.m1::text), 'per-member counters count the changed suggestion');
  perform pg_temp.assert_true(member_thread(x.m1, x.pa)->'suggestion'->>'status' = 'changed', 'member_thread shows the decided suggestion');

  -- member send commit refuses any judge verdict but exactly 'simple', and then changes nothing
  foreach v_judge in array array['complex', '', 'Simple', 'simple ', 'price', 'not simple', 'simple.'] loop
    perform pg_temp.assert_true(member_send_commit(x.m1, null, x.d2, h2, 'Happy to. What are you working on right now?', v_judge)
      = '{"error": "not_simple"}'::jsonb, format('commit refused for judge %L', v_judge));
  end loop;
  perform pg_temp.assert_true(member_send_commit(x.m1, null, x.d2, h2, 'Happy to. What are you working on right now?', null)
    = '{"error": "not_simple"}'::jsonb, 'commit refused for judge null');
  perform pg_temp.assert_true((select approved_at is null and message_text = 'Happy to. What are you working on right now?'
    and message_type = 'dm' from outreach_messages where id = x.d2), 'refused commits approved and changed nothing');
  perform pg_temp.assert_true((select count(*) = 0 from outreach_message_revisions where message_id = x.d2), 'refused commits wrote no outbound update');
  perform pg_temp.assert_true((select count(*) = 0 from member_audit where member_id = x.m1 and route = 'send'), 'refused commits counted no send');
  -- can_send false refuses even with judge 'simple'
  update member_accounts set can_send = false where id = x.m1;
  perform pg_temp.assert_true(member_send_commit(x.m1, null, x.d2, h2, 'Happy to. What are you working on right now?', 'simple')
    = '{"error": "send_locked"}'::jsonb, 'can_send false refuses a simple commit');
  perform pg_temp.assert_true((select approved_at is null from outreach_messages where id = x.d2), 'locked commit approved nothing');
  update member_accounts set can_send = true where id = x.m1;

  -- member send commit (judge 'simple', can_send true) goes through the same seat approve RPC and counts toward the cap
  v := member_send_commit(x.m1, null, x.d2, h2, 'Happy to. What are you working on right now?', 'simple');
  perform pg_temp.assert_true(v = '{"ok": true, "sent_queued": true}'::jsonb, 'commit queues the send');
  perform pg_temp.assert_true((select approved_at is not null from outreach_messages where id = x.d2), 'commit approved the draft');
  perform pg_temp.assert_true((select count(*) >= 1 from outreach_message_revisions where message_id = x.d2 and op = 'UPDATE'),
    'existing UPDATE triggers ran on the member send commit');
  perform pg_temp.assert_true((select count(*) = 1 from member_audit where member_id = x.m1 and route = 'send' and outcome = 'sent_queued'), 'counted send row');
  perform pg_temp.assert_true(member_send_authorize(x.m1, x.d1, h1) = '{"error": "daily_cap"}'::jsonb, 'daily cap reached');
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 7. Enrol codes are single use and expire; sessions end on stage change and revoke
-- ---------------------------------------------------------------------------------------------------------------
do $$
declare x member_t_ids; v_code text; v_hash text; v_tok1 text := repeat('1', 64); v_tok2 text := repeat('2', 64); v jsonb; v_rev int;
begin
  select * into x from member_t_ids;
  v_code := member_create_enrol_code(x.m1);
  perform pg_temp.assert_true(v_code ~ '^[A-HJ-NP-Z2-9]{4}-[A-HJ-NP-Z2-9]{4}$', 'code shape');
  perform pg_temp.assert_true(not exists (select 1 from member_enrol_codes where code_hash = v_code or code_hash = replace(v_code, '-', '')), 'plaintext code is never stored');
  v_hash := encode(sha256(convert_to(replace(v_code, '-', ''), 'UTF8')), 'hex');
  v := member_enrol(v_hash, v_tok1, 'Test phone');
  perform pg_temp.assert_true(v is not null and v->'member'->>'display_name' = 'Lucia Prueba', 'first use opens a session');
  perform pg_temp.assert_true(member_enrol(v_hash, v_tok2, 'Test phone') is null, 'second use of the same code is refused');
  perform pg_temp.assert_true(member_session(v_tok1) ->> 'stage' = 'send', 'session valid');
  perform pg_temp.assert_true(member_session(repeat('9', 64)) is null and member_session('not-a-hash') is null, 'unknown token');

  v_code := member_create_enrol_code(x.m1);
  v_hash := encode(sha256(convert_to(replace(v_code, '-', ''), 'UTF8')), 'hex');
  update member_enrol_codes set expires_at = now() - interval '1 second' where code_hash = v_hash;
  perform pg_temp.assert_true(member_enrol(v_hash, v_tok2, null) is null, 'expired code is refused');
  perform member_create_enrol_code(x.m1);
  perform pg_temp.assert_true((select count(*) from member_enrol_codes where member_id = x.m1 and used_at is null and expires_at > now()) = 1,
    'a new code retires older unused codes');

  update member_sessions set expires_at = now() - interval '1 second' where token_hash = v_tok1;
  perform pg_temp.assert_true(member_session(v_tok1) is null, 'expired session');
  update member_sessions set expires_at = now() + interval '1 day' where token_hash = v_tok1;
  perform pg_temp.assert_true(member_session(v_tok1) is not null, 'session back');

  select access_rev into v_rev from member_accounts where id = x.m1;
  perform member_owner_set_stage(x.m1, 'learn');
  perform pg_temp.assert_true((select access_rev = v_rev + 1 and not can_send and stage = 'learn' from member_accounts where id = x.m1), 'stage change bumps access_rev and clears can_send');
  perform pg_temp.assert_true(member_session(v_tok1) is null, 'stale access_rev ends the session');

  v_code := member_create_enrol_code(x.m1);
  v := member_enrol(encode(sha256(convert_to(replace(v_code, '-', ''), 'UTF8')), 'hex'), v_tok2, null);
  perform pg_temp.assert_true(member_session(v_tok2) is not null, 'fresh session after re-enrol');
  perform member_signout((v->>'session_id')::uuid);
  perform pg_temp.assert_true(member_session(v_tok2) is null, 'signout ends the session');

  v_code := member_create_enrol_code(x.m1);
  perform member_owner_revoke(x.m1);
  perform pg_temp.assert_true(member_enrol(encode(sha256(convert_to(replace(v_code, '-', ''), 'UTF8')), 'hex'), repeat('3', 64), null) is null, 'revoked member cannot enrol');
  perform pg_temp.assert_true(not exists (select 1 from member_sessions where member_id = x.m1 and revoked_at is null), 'revoke ends every session');

  -- enrol rate gate: 5 per IP per 10 minutes
  for i in 1..5 loop perform pg_temp.assert_true(member_enrol_gate(repeat('a', 64)), 'gate attempt ' || i); end loop;
  perform pg_temp.assert_true(not member_enrol_gate(repeat('a', 64)), 'sixth attempt from one IP refused');
  perform pg_temp.assert_true(member_enrol_gate(repeat('b', 64)), 'another IP still allowed');
  perform pg_temp.assert_true(not member_enrol_gate('not-a-hash'), 'malformed IP hash refused');
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- 8. Owner overview and remaining owner writes
-- ---------------------------------------------------------------------------------------------------------------
do $$
declare x member_t_ids; v jsonb; q uuid;
begin
  select * into x from member_t_ids;
  v := member_owner_overview();
  perform pg_temp.assert_true(pg_temp.keys(v) = array['members', 'notes', 'questions', 'suggestions'], 'overview top-level keys after revoke');
  perform pg_temp.assert_true(not exists (select 1 from jsonb_array_elements(v->'members') m where m->>'id' in (x.m1::text, x.m2::text)),
    'revoked members leave members[]');
  select id into q from member_questions where member_id = x.m1 limit 1;
  perform pg_temp.assert_true(member_owner_answer(q, 'Pregúntale cómo lo hace hoy.', true)->>'status' = 'answered', 'owner answers');
  perform pg_temp.expect_error(format('select member_owner_answer(%L, %L, false)', gen_random_uuid(), 'x'), 'not_found');
  perform pg_temp.expect_error(format('select member_owner_dismiss_suggestion(%L, %L)', gen_random_uuid(), 'x'), 'not_found');
  perform pg_temp.assert_true(member_owner_notes_seen(array[gen_random_uuid()])->>'seen' = '0', 'notes_seen with unknown ids');
  insert into member_audit (route, outcome) values ('me', 'ok');
  perform pg_temp.assert_true((select count(*) > 0 from member_audit), 'audit append works');
end $$;

do $$ begin raise notice 'member_mode tests: all assertions passed'; end $$;
