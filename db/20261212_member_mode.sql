-- Member mode (2026-12-12). A second person (a "member") uses a small part of the inbox through ONE gateway,
-- supabase/functions/inbox-member, with an opaque bearer that only that gateway understands. This migration adds
-- the member tables and the fixed SQL functions the gateway and the owner app call. Contract: member-mode v1.
--
-- Additive only:
--   * new tables, all RLS-enabled with NO policy, no privilege for anon / authenticated;
--   * new functions, all SECURITY DEFINER with search_path = public, pg_temp;
--   * no trigger, no cron, no foreign key to an existing table, no change to any existing object.
--   Existing objects are only READ (outreach_messages, outreach_prospects, anna_lane_state, ivan_seat_posts,
--   cb34_p2_safe_drafts, outreach_agent_accounts) or CALLED (anna_reply_eligible, anna_ladder_models,
--   anna_approve_reply), exactly as the owner app already does.
--
-- Seat adapter: a member row carries seat_key. v1 knows one adapter, 'anna' (the existing seat whose campaign lives
-- in anna_lane_state.campaign_id and whose drafts are approved by anna_approve_reply). Every scoped function takes
-- p_member, loads the member row, resolves the campaign through the adapter and returns null / not_found for
-- anything outside it. No function takes a campaign, seat, client or table from its caller.
--
-- Grants:
--   gateway functions  -> service_role only (the gateway's service client);
--   owner functions    -> authenticated + service_role, first statement asserts the owner (member_assert_owner);
--   internal helpers   -> nobody (callable only from inside the definer functions above).
--
-- Apply inside ONE transaction (the file holds no BEGIN/COMMIT so it can be proved inside a rolled-back one).
-- Rollback: db/20261212_member_mode_rollback.sql. Tests: db/tests/member_mode.sql.

-- ---------------------------------------------------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------------------------------------------------

create table public.member_accounts (
  id uuid primary key default gen_random_uuid(),
  display_name text not null check (char_length(btrim(display_name)) between 1 and 60),
  seat_key text not null check (seat_key in ('anna')),
  stage text not null default 'learn' check (stage in ('learn', 'prepare', 'send')),
  can_send boolean not null default false,
  daily_send_cap int not null default 5 check (daily_send_cap between 1 and 20),
  locale text not null default 'es' check (locale ~ '^[a-z]{2}(-[A-Z]{2})?$'),
  access_rev int not null default 1,
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
create unique index member_accounts_one_active_per_seat on public.member_accounts (seat_key) where revoked_at is null;

create table public.member_enrol_codes (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.member_accounts (id) on delete cascade,
  code_hash text not null unique check (code_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '10 minutes',
  used_at timestamptz
);

create table public.member_sessions (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.member_accounts (id) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  device_label text check (device_label is null or char_length(device_label) <= 60),
  access_rev int not null,
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 days',
  hard_expires_at timestamptz not null default now() + interval '90 days',
  revoked_at timestamptz
);
create index member_sessions_member on public.member_sessions (member_id);

create table public.member_questions (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.member_accounts (id) on delete cascade,
  context_kind text not null check (context_kind in ('thread', 'draft', 'seat_post', 'content_draft', 'lesson', 'general')),
  context_ref text check (context_ref is null or char_length(context_ref) <= 80),
  context_snapshot jsonb not null default '{}'::jsonb,
  question text not null check (char_length(btrim(question)) between 1 and 2000),
  status text not null default 'open' check (status in ('open', 'answered')),
  answer text check (answer is null or char_length(answer) <= 8000),
  answered_at timestamptz,
  saved boolean not null default false,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index member_questions_member on public.member_questions (member_id, created_at desc);
create index member_questions_open on public.member_questions (created_at) where status = 'open';

create table public.member_suggestions (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.member_accounts (id) on delete cascade,
  message_id uuid not null,
  prospect_id uuid not null,
  base_hash text not null check (base_hash ~ '^[0-9a-f]{32}$'),
  -- The seat's live conversation snapshot when the member suggested. The owner approve compares this, not the draft
  -- text: the owner may edit the held draft before approving, but a new visible message must stop the approve.
  base_snapshot text not null check (base_snapshot ~ '^[0-9a-f]{32}$'),
  suggested_text text not null check (char_length(btrim(suggested_text)) between 1 and 8000),
  note text check (note is null or char_length(note) <= 2000),
  status text not null default 'submitted' check (status in ('submitted', 'approved', 'changed', 'dismissed', 'superseded')),
  final_text text check (final_text is null or char_length(final_text) <= 8000),
  decision_note text check (decision_note is null or char_length(decision_note) <= 2000),
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create unique index member_suggestions_one_submitted on public.member_suggestions (message_id) where status = 'submitted';
create index member_suggestions_member on public.member_suggestions (member_id, created_at desc);

create table public.member_content_notes (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.member_accounts (id) on delete cascade,
  target_kind text not null check (target_kind in ('seat_post', 'content_draft')),
  target_ref text not null check (char_length(target_ref) <= 80),
  verdict text not null check (verdict in ('ok', 'typo', 'unclear', 'claim')),
  note text check (note is null or char_length(note) <= 2000),
  created_at timestamptz not null default now(),
  seen_at timestamptz
);
create index member_content_notes_target on public.member_content_notes (target_kind, target_ref);

create table public.member_learn_progress (
  member_id uuid not null references public.member_accounts (id) on delete cascade,
  module_key text not null check (module_key ~ '^[a-z0-9][a-z0-9_.-]{0,63}$'),
  done_at timestamptz not null default now(),
  primary key (member_id, module_key)
);

create table public.member_learn_guesses (
  id uuid primary key default gen_random_uuid(),
  member_id uuid not null references public.member_accounts (id) on delete cascade,
  case_ref uuid not null,
  guess text not null check (char_length(btrim(guess)) between 1 and 2000),
  verdict text check (verdict is null or verdict in ('same', 'close', 'different')),
  created_at timestamptz not null default now(),
  unique (member_id, case_ref)
);

-- Append only: service_role gets SELECT + INSERT, never UPDATE / DELETE. No foreign key, so an audit row outlives
-- anything it mentions. Never holds a token, a code or an IP in clear (an IP is an HMAC-SHA256 hex keyed by a
-- server-side secret the gateway derives from its service key, so the hash cannot be reversed by trying IPs).
create table public.member_audit (
  id bigint generated always as identity primary key,
  member_id uuid,
  session_id uuid,
  route text not null check (route ~ '^[a-z-]{1,32}$'),
  outcome text not null check (outcome ~ '^[a-z_]{1,40}$'),
  detail jsonb not null default '{}'::jsonb,
  at timestamptz not null default now()
);
create index member_audit_route_at on public.member_audit (route, outcome, at desc);
create index member_audit_member_route_at on public.member_audit (member_id, route, outcome, at desc);

alter table public.member_accounts enable row level security;
alter table public.member_enrol_codes enable row level security;
alter table public.member_sessions enable row level security;
alter table public.member_questions enable row level security;
alter table public.member_suggestions enable row level security;
alter table public.member_content_notes enable row level security;
alter table public.member_learn_progress enable row level security;
alter table public.member_learn_guesses enable row level security;
alter table public.member_audit enable row level security;

revoke all on table public.member_accounts, public.member_enrol_codes, public.member_sessions, public.member_questions,
  public.member_suggestions, public.member_content_notes, public.member_learn_progress, public.member_learn_guesses,
  public.member_audit from public, anon, authenticated;
grant select, insert, update, delete on table public.member_accounts, public.member_enrol_codes, public.member_sessions,
  public.member_questions, public.member_suggestions, public.member_content_notes, public.member_learn_progress,
  public.member_learn_guesses to service_role;
revoke all on table public.member_audit from service_role;
grant select, insert on table public.member_audit to service_role;
revoke all on sequence public.member_audit_id_seq from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- Internal helpers (no grant to anyone)
-- ---------------------------------------------------------------------------------------------------------------

-- Seat adapter: the campaign a seat's member may see. Unknown seat -> null -> every reader returns nothing.
create function public.member_seat_campaign(p_seat text) returns uuid
language sql stable security definer set search_path = public, pg_temp as $$
  select case p_seat when 'anna' then (select s.campaign_id from anna_lane_state s where s.id) end
$$;

-- Seat adapter: the ivan_seat_posts.seat_key a member's seat posts carry.
create function public.member_seat_post_key(p_seat text) returns text
language sql immutable security definer set search_path = public, pg_temp as $$
  select case p_seat when 'anna' then 'anna' end
$$;

-- base_hash of a held draft: md5(message_text || '|' || the seat's stored conversation snapshot).
create function public.member_draft_hash(p_text text, p_evidence jsonb) returns text
language sql immutable security definer set search_path = public, pg_temp as $$
  select md5(coalesce(p_text, '') || '|' || coalesce(p_evidence->>'anna_snapshot', ''))
$$;

-- Seat adapter: the seat's live conversation snapshot of a prospect (visible messages only; a held draft is not in it).
create function public.member_seat_snapshot(p_seat text, p_prospect uuid) returns text
language sql stable security definer set search_path = public, pg_temp as $$
  select case p_seat when 'anna' then anna_conversation_snapshot(p_prospect) end
$$;

-- Seat adapter: is this message a held draft the seat's approve RPC would accept? Same predicate as the live
-- approve RPC: outbound LinkedIn, unsent, unapproved, unblocked, the seat's client id, a reply-writer model, and
-- the prospect still eligible. Also requires the prospect to sit in the seat's campaign.
create function public.member_seat_held(p_seat text, p_message uuid) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select case p_seat when 'anna' then exists (
    select 1
      from outreach_messages m
      join outreach_prospects p on p.id = m.prospect_id
     where m.id = p_message
       and p.campaign_id = member_seat_campaign('anna')
       and m.direction = 'outbound' and m.channel = 'linkedin'
       and m.sent_at is null and m.approved_at is null and m.send_blocked_at is null
       and m.draft_evidence->>'client_id' = 'anna'
       and coalesce(m.ai_model = 'inbox_on_demand_reply' or m.ai_model = any (anna_ladder_models()), false)
       and anna_reply_eligible(m.prospect_id))
  else false end
$$;

-- Seat adapter: approve a held draft with the given text through the seat's own approve RPC.
create function public.member_seat_approve(p_seat text, p_message uuid, p_text text, p_expected_scan jsonb) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_seat = 'anna' then
    perform anna_approve_reply(p_message, p_text, p_expected_scan);
  else
    raise exception 'seat_unsupported';
  end if;
end $$;

create function public.member_try_uuid(p text) returns uuid
language plpgsql immutable security definer set search_path = public, pg_temp as $$
begin
  if p is null or p !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then return null; end if;
  return p::uuid;
end $$;

create function public.member_hex64(p text) returns boolean
language sql immutable security definer set search_path = public, pg_temp as $$
  select coalesce(p ~ '^[0-9a-f]{64}$', false)
$$;

-- The member row as the gateway and the app see it.
create function public.member_projection(a public.member_accounts) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('member_id', a.id, 'display_name', a.display_name, 'seat_key', a.seat_key,
    'seat_label', a.display_name, 'stage', a.stage, 'can_send', a.can_send, 'locale', a.locale,
    'access_rev', a.access_rev, 'daily_send_cap', a.daily_send_cap)
$$;

-- Visible thread messages of one prospect: inbound, or outbound that actually went out. Never drafts.
-- The newest p_limit (before p_before when given), returned oldest first.
create function public.member_visible_messages(p_prospect uuid, p_before timestamptz default null, p_limit int default 200)
returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', x.id, 'direction', x.direction, 'text', x.message_text, 'at', x.at,
           'kind', x.kind) order by x.at, x.id), '[]'::jsonb)
    from (
      select m.id, m.direction, m.message_text, coalesce(m.sent_at, m.created_at) as at,
             case when coalesce(m.is_reaction, false) then 'reaction'
                  when m.message_type = 'connection_note' then 'invite_note' else 'message' end as kind
        from outreach_messages m
       where m.prospect_id = p_prospect
         and (m.direction = 'inbound' or m.sent_at is not null)
         and nullif(btrim(m.message_text), '') is not null
         and (p_before is null or coalesce(m.sent_at, m.created_at) < p_before)
       order by coalesce(m.sent_at, m.created_at) desc, m.id desc
       limit greatest(p_limit, 0)
    ) x
$$;

-- Learn cases of a campaign: an inbound reply whose next visible message is an outbound that went out.
create function public.member_learn_rows(p_campaign uuid)
returns table (case_ref uuid, prospect_id uuid, at timestamptz, inbound_text text, reply_text text)
language sql stable security definer set search_path = public, pg_temp as $$
  with vis as (
    select m.id, m.prospect_id, m.direction, m.message_text, coalesce(m.sent_at, m.created_at) as at,
           coalesce(m.is_reaction, false) as reaction
      from outreach_messages m
      join outreach_prospects p on p.id = m.prospect_id
     where p.campaign_id = p_campaign
       and (m.direction = 'inbound' or m.sent_at is not null)
       and nullif(btrim(m.message_text), '') is not null
  ), seq as (
    select vis.*, lead(vis.direction) over w as next_dir, lead(vis.message_text) over w as next_text
      from vis window w as (partition by vis.prospect_id order by vis.at, vis.id)
  )
  select seq.id, seq.prospect_id, seq.at, seq.message_text, seq.next_text
    from seq
   where seq.direction = 'inbound' and not seq.reaction and seq.next_dir = 'outbound'
$$;

-- The owner's Ivan-lane Content > Review rows (same view, lane and filters the app uses). The lane is a constant.
create function public.member_ivan_review_drafts()
returns table (id uuid, title text, body text, format text, planned_for timestamptz, created_at timestamptz)
language sql stable security definer set search_path = public, pg_temp as $$
  select d.id, d.title, d.post_body, d.type, d.scheduled_at, d.created_at
    from cb34_p2_safe_drafts d
   where coalesce(d.client_id, '') in ('', 'ivan')
     and d.status in ('review', 'approved')
     and d.published_at is null
     and coalesce(d.cb34_p2_member, false) = false
     and lower(coalesce(d.taxonomy->>'deleted_by_operator', '')) not in ('true', '1')
     and coalesce(d.taxonomy->'internal_test', 'null'::jsonb) <> 'true'::jsonb
$$;

-- Server-built context for a question, a note or a helper call. Out of scope -> {"error": "not_found"}.
create function public.member_context_snapshot(p_member uuid, p_kind text, p_ref text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  a member_accounts; v_campaign uuid; v_id uuid; p outreach_prospects; msg outreach_messages; sp ivan_seat_posts;
  v jsonb;
begin
  select * into a from member_accounts where id = p_member and revoked_at is null;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  v_campaign := member_seat_campaign(a.seat_key);
  if p_kind = 'general' then
    if p_ref is not null then return jsonb_build_object('error', 'invalid'); end if;
    return jsonb_build_object('kind', 'general');
  elsif p_kind = 'lesson' then
    if p_ref is null or p_ref !~ '^[a-z0-9][a-z0-9_.-]{0,63}$' then return jsonb_build_object('error', 'invalid'); end if;
    return jsonb_build_object('kind', 'lesson', 'module_key', p_ref);
  elsif p_kind is null or p_kind not in ('thread', 'draft', 'seat_post', 'content_draft') then
    return jsonb_build_object('error', 'invalid');
  end if;
  v_id := member_try_uuid(p_ref);
  if v_id is null then return jsonb_build_object('error', 'invalid'); end if;

  if p_kind = 'thread' then
    select * into p from outreach_prospects where id = v_id and campaign_id = v_campaign;
    if not found then return jsonb_build_object('error', 'not_found'); end if;
    return jsonb_build_object('kind', 'thread', 'prospect_name', p.name, 'first_name', split_part(btrim(p.name), ' ', 1),
      'company', p.company, 'headline', p.headline, 'messages', member_visible_messages(p.id, null, 8));
  elsif p_kind = 'draft' then
    select m.* into msg from outreach_messages m join outreach_prospects pp on pp.id = m.prospect_id
     where m.id = v_id and pp.campaign_id = v_campaign and m.direction = 'outbound';
    if not found then return jsonb_build_object('error', 'not_found'); end if;
    select * into p from outreach_prospects where id = msg.prospect_id;
    return jsonb_build_object('kind', 'draft', 'prospect_name', p.name, 'first_name', split_part(btrim(p.name), ' ', 1),
      'company', p.company, 'draft_text', msg.message_text, 'messages', member_visible_messages(p.id, null, 6));
  elsif p_kind = 'seat_post' then
    select * into sp from ivan_seat_posts where id = v_id and seat_key = member_seat_post_key(a.seat_key) and pulled_at is null;
    if not found then return jsonb_build_object('error', 'not_found'); end if;
    return jsonb_build_object('kind', 'seat_post', 'text', sp.post_text, 'status', sp.status, 'scheduled_at', sp.scheduled_at);
  else
    select jsonb_build_object('kind', 'content_draft', 'title', r.title, 'text', r.body, 'format', r.format)
      into v from member_ivan_review_drafts() r where r.id = v_id;
    if v is null then return jsonb_build_object('error', 'not_found'); end if;
    return v;
  end if;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Gateway functions: sessions and enrolment (service_role only)
-- ---------------------------------------------------------------------------------------------------------------

-- Plaintext code returned once (8 characters in two groups, e.g. K7Q2-M9XD). Only its sha256 hex is stored.
-- 32-letter alphabet without I, O, 0, 1, so one random byte mod 32 is uniform. Older unused codes expire now.
create function public.member_create_enrol_code(p_member uuid) returns text
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  a member_accounts; v_alpha constant text := 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; b bytea; v_code text := ''; i int;
begin
  select * into a from member_accounts where id = p_member and revoked_at is null;
  if not found then raise exception 'not_found'; end if;
  b := extensions.gen_random_bytes(8);
  for i in 0..7 loop
    v_code := v_code || substr(v_alpha, (get_byte(b, i) % 32) + 1, 1);
  end loop;
  update member_enrol_codes set expires_at = now()
   where member_id = a.id and used_at is null and expires_at > now();
  insert into member_enrol_codes (member_id, code_hash)
  values (a.id, encode(sha256(convert_to(v_code, 'UTF8')), 'hex'));
  return substr(v_code, 1, 4) || '-' || substr(v_code, 5, 4);
end $$;

-- Rate gate for enrol: 5 counted attempts per 10 minutes per IP hash (HMAC hex, see member_audit), 20 per hour overall. Atomic (advisory lock):
-- an allowed attempt inserts its counter row before returning, so a burst cannot all pass the same count.
create function public.member_enrol_gate(p_ip_hash text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not member_hex64(p_ip_hash) then return false; end if;
  perform pg_advisory_xact_lock(hashtext('member_enrol_gate'));
  if (select count(*) from member_audit where route = 'enrol' and outcome = 'attempt' and at > now() - interval '1 hour') >= 20
     or (select count(*) from member_audit where route = 'enrol' and outcome = 'attempt' and at > now() - interval '10 minutes'
           and detail->>'ip' = p_ip_hash) >= 5 then
    return false;
  end if;
  insert into member_audit (route, outcome, detail) values ('enrol', 'attempt', jsonb_build_object('ip', p_ip_hash));
  return true;
end $$;

-- Single use, unexpired, member not revoked. Marks the code used and opens the session in one transaction.
-- Any failure returns null: the gateway answers the same 401 for a wrong, used or expired code.
create function public.member_enrol(p_code_hash text, p_token_hash text, p_device text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare c member_enrol_codes; a member_accounts; s member_sessions;
begin
  if not member_hex64(p_code_hash) or not member_hex64(p_token_hash) then return null; end if;
  select ec.* into c
    from member_enrol_codes ec
    join member_accounts ma on ma.id = ec.member_id and ma.revoked_at is null
   where ec.code_hash = p_code_hash and ec.used_at is null and ec.expires_at > now()
   for update of ec;
  if not found then return null; end if;
  update member_enrol_codes set used_at = now() where id = c.id;
  select * into a from member_accounts where id = c.member_id;
  insert into member_sessions (member_id, token_hash, device_label, access_rev)
  values (a.id, p_token_hash, left(nullif(btrim(p_device), ''), 60), a.access_rev)
  returning * into s;
  insert into member_audit (member_id, session_id, route, outcome) values (a.id, s.id, 'enrol', 'session_opened');
  return jsonb_build_object('session_id', s.id, 'expires_at', s.expires_at, 'member', member_projection(a));
end $$;

-- Validates a token hash: not revoked, not expired (sliding 30 d, hard 90 d), member active, same access_rev.
-- Bumps last_seen and the sliding expiry (at most once a minute). Null on any failure.
create function public.member_session(p_token_hash text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare s member_sessions; a member_accounts;
begin
  if not member_hex64(p_token_hash) then return null; end if;
  select ms.* into s
    from member_sessions ms
    join member_accounts ma on ma.id = ms.member_id
   where ms.token_hash = p_token_hash
     and ms.revoked_at is null and ma.revoked_at is null
     and ms.expires_at > now() and ms.hard_expires_at > now()
     and ms.access_rev = ma.access_rev;
  if not found then return null; end if;
  select * into a from member_accounts where id = s.member_id;
  if s.last_seen_at < now() - interval '1 minute' then
    update member_sessions set last_seen_at = now(), expires_at = least(now() + interval '30 days', hard_expires_at)
     where id = s.id;
  end if;
  return member_projection(a) || jsonb_build_object('session_id', s.id);
end $$;

create function public.member_signout(p_session uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update member_sessions set revoked_at = now() where id = p_session and revoked_at is null;
  return jsonb_build_object('ok', true);
end $$;

create function public.member_audit_write(p_member uuid, p_session uuid, p_route text, p_outcome text, p_detail jsonb)
returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into member_audit (member_id, session_id, route, outcome, detail)
  values (p_member, p_session, p_route, p_outcome, coalesce(p_detail, '{}'::jsonb))
$$;

-- Rate reservation for the calls that reach the model or ring the owner, per member per hour: help 30,
-- learn-guess 30, ask 10. Atomic like the enrol gate: under an advisory lock it counts the 'reserved' rows and
-- inserts its own BEFORE the gateway does the work, so parallel calls cannot all pass the same count.
create function public.member_rate_reserve(p_member uuid, p_kind text) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_limit int := case p_kind when 'help' then 30 when 'learn-guess' then 30 when 'ask' then 10 end;
begin
  if v_limit is null or p_member is null
     or not exists (select 1 from member_accounts where id = p_member and revoked_at is null) then
    return false;
  end if;
  perform pg_advisory_xact_lock(hashtext('member_rate:' || p_member::text || ':' || p_kind));
  if (select count(*) from member_audit where member_id = p_member and route = p_kind and outcome = 'reserved'
        and at > now() - interval '1 hour') >= v_limit then
    return false;
  end if;
  insert into member_audit (member_id, route, outcome) values (p_member, p_kind, 'reserved');
  return true;
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Gateway functions: scoped readers (service_role only)
-- ---------------------------------------------------------------------------------------------------------------

create function public.member_threads(p_member uuid, p_filter text default 'all', p_cursor text default null) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare
  a member_accounts; v_campaign uuid; v_at timestamptz; v_id uuid; v_rows jsonb; v_next text; v_limit constant int := 30;
begin
  select * into a from member_accounts where id = p_member and revoked_at is null;
  if not found then return null; end if;
  if coalesce(p_filter, 'all') not in ('all', 'waiting') then return jsonb_build_object('error', 'invalid'); end if;
  if p_cursor is not null then
    begin
      v_at := split_part(p_cursor, '|', 1)::timestamptz;
      v_id := split_part(p_cursor, '|', 2)::uuid;
    exception when others then
      return jsonb_build_object('error', 'invalid');
    end;
  end if;
  v_campaign := member_seat_campaign(a.seat_key);
  with last_msg as (
    select distinct on (m.prospect_id) m.prospect_id, coalesce(m.sent_at, m.created_at) as last_at, m.direction
      from outreach_messages m
      join outreach_prospects p on p.id = m.prospect_id
     where p.campaign_id = v_campaign
       and (m.direction = 'inbound' or m.sent_at is not null)
       and nullif(btrim(m.message_text), '') is not null
     order by m.prospect_id, coalesce(m.sent_at, m.created_at) desc, m.id desc
  ), t as (
    select p.id as prospect_id, p.name, p.company, p.headline, l.last_at, l.direction as last_direction,
           (l.direction = 'inbound') as waiting,
           (select s.status from member_suggestions s where s.member_id = a.id and s.prospect_id = p.id
             order by s.created_at desc limit 1) as suggestion_status
      from last_msg l join outreach_prospects p on p.id = l.prospect_id
  )
  select coalesce(jsonb_agg(to_jsonb(x) order by x.last_at desc, x.prospect_id desc), '[]'::jsonb) into v_rows
    from (select * from t
           where (coalesce(p_filter, 'all') = 'all' or t.waiting)
             and (v_at is null or (t.last_at, t.prospect_id) < (v_at, v_id))
           order by t.last_at desc, t.prospect_id desc
           limit v_limit + 1) x;
  if jsonb_array_length(v_rows) > v_limit then
    v_rows := v_rows - v_limit;
    v_next := (v_rows->(v_limit - 1)->>'last_at') || '|' || (v_rows->(v_limit - 1)->>'prospect_id');
  end if;
  return jsonb_build_object('rows', v_rows, 'next_cursor', v_next);
end $$;

create function public.member_thread(p_member uuid, p_prospect uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare a member_accounts; p outreach_prospects; d outreach_messages; v_draft jsonb; v_sugg jsonb; v_q jsonb;
begin
  select * into a from member_accounts where id = p_member and revoked_at is null;
  if not found then return null; end if;
  select * into p from outreach_prospects where id = p_prospect and campaign_id = member_seat_campaign(a.seat_key);
  if not found then return null; end if;
  select m.* into d from outreach_messages m
   where m.prospect_id = p.id and m.direction = 'outbound' and m.sent_at is null and member_seat_held(a.seat_key, m.id)
   order by m.created_at desc limit 1;
  if d.id is not null then
    v_draft := jsonb_build_object('message_id', d.id, 'text', d.message_text,
      'base_hash', member_draft_hash(d.message_text, d.draft_evidence), 'has_scan', d.draft_evidence->'scan' is not null);
  end if;
  -- The member's latest suggestion on this conversation, open or decided (so she sees "approved" / "changed").
  select jsonb_build_object('id', s.id, 'message_id', s.message_id, 'status', s.status, 'suggested_text', s.suggested_text,
           'note', s.note, 'final_text', s.final_text, 'created_at', s.created_at, 'decided_at', s.decided_at)
    into v_sugg from member_suggestions s where s.member_id = a.id and s.prospect_id = p.id
   order by s.created_at desc limit 1;
  select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'question', q.question, 'status', q.status, 'answer', q.answer,
           'answered_at', q.answered_at, 'created_at', q.created_at) order by q.created_at), '[]'::jsonb)
    into v_q from member_questions q
   where q.member_id = a.id
     and ((q.context_kind = 'thread' and q.context_ref = p.id::text)
       or (q.context_kind = 'draft' and q.context_ref in (select m.id::text from outreach_messages m where m.prospect_id = p.id)));
  return jsonb_build_object(
    'prospect', jsonb_build_object('id', p.id, 'name', p.name, 'company', p.company, 'headline', p.headline,
                                   'linkedin_url', p.linkedin_url),
    'messages', member_visible_messages(p.id, null, 200),
    'draft', v_draft, 'suggestion', v_sugg, 'questions', v_q);
end $$;

create function public.member_learn_cases(p_member uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare a member_accounts; v_cases jsonb; v_progress jsonb;
begin
  select * into a from member_accounts where id = p_member and revoked_at is null;
  if not found then return null; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'case_ref', r.case_ref, 'prospect_first_name', split_part(btrim(p.name), ' ', 1), 'company', p.company,
           'inbound_text', r.inbound_text, 'at', r.at,
           'context', member_visible_messages(r.prospect_id, r.at, 4),
           'guessed', exists (select 1 from member_learn_guesses g where g.member_id = a.id and g.case_ref = r.case_ref))
         order by r.at desc), '[]'::jsonb)
    into v_cases
    from (select * from member_learn_rows(member_seat_campaign(a.seat_key)) lr order by lr.at desc limit 20) r
    join outreach_prospects p on p.id = r.prospect_id;
  select coalesce(jsonb_agg(jsonb_build_object('module_key', lp.module_key, 'done_at', lp.done_at) order by lp.done_at), '[]'::jsonb)
    into v_progress from member_learn_progress lp where lp.member_id = a.id;
  return jsonb_build_object('progress', v_progress, 'cases', v_cases);
end $$;

-- One case with the actual reply, for learn-guess. Null when the case is outside the member's campaign.
create function public.member_learn_case(p_member uuid, p_case uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare a member_accounts; v jsonb;
begin
  select * into a from member_accounts where id = p_member and revoked_at is null;
  if not found then return null; end if;
  select jsonb_build_object('case_ref', r.case_ref, 'inbound_text', r.inbound_text, 'actual_reply_text', r.reply_text,
           'context', member_visible_messages(r.prospect_id, r.at, 4),
           'previous', (select jsonb_build_object('guess', g.guess, 'verdict', g.verdict) from member_learn_guesses g
                         where g.member_id = a.id and g.case_ref = r.case_ref))
    into v
    from member_learn_rows(member_seat_campaign(a.seat_key)) r where r.case_ref = p_case;
  return v;
end $$;

create function public.member_seat_posts(p_member uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare a member_accounts; v jsonb;
begin
  select * into a from member_accounts where id = p_member and revoked_at is null;
  if not found then return null; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', sp.id, 'text', sp.post_text, 'status', sp.status,
           'scheduled_at', sp.scheduled_at, 'posted_at', sp.posted_at,
           'my_note', (select jsonb_build_object('id', n.id, 'verdict', n.verdict, 'note', n.note, 'created_at', n.created_at)
                         from member_content_notes n where n.member_id = a.id and n.target_kind = 'seat_post'
                          and n.target_ref = sp.id::text order by n.created_at desc limit 1))
         order by sp.scheduled_at desc), '[]'::jsonb)
    into v
    from (select * from ivan_seat_posts x where x.seat_key = member_seat_post_key(a.seat_key) and x.pulled_at is null
           order by x.scheduled_at desc limit 30) sp;
  return v;
end $$;

create function public.member_content_drafts(p_member uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare a member_accounts; v jsonb;
begin
  select * into a from member_accounts where id = p_member and revoked_at is null;
  if not found then return null; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', r.id, 'title', r.title, 'text', r.body, 'format', r.format,
           'planned_for', r.planned_for,
           'my_note', (select jsonb_build_object('id', n.id, 'verdict', n.verdict, 'note', n.note, 'created_at', n.created_at)
                         from member_content_notes n where n.member_id = a.id and n.target_kind = 'content_draft'
                          and n.target_ref = r.id::text order by n.created_at desc limit 1))
         order by r.planned_for nulls last, r.created_at desc), '[]'::jsonb)
    into v
    from (select * from member_ivan_review_drafts() x order by x.planned_for nulls last, x.created_at desc limit 30) r;
  return v;
end $$;

-- Up to five cards for the Today screen.
create function public.member_today(p_member uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare a member_accounts; v_campaign uuid; v_cards jsonb := '[]'::jsonb; v jsonb;
begin
  select * into a from member_accounts where id = p_member and revoked_at is null;
  if not found then return null; end if;
  v_campaign := member_seat_campaign(a.seat_key);
  if not exists (select 1 from member_learn_progress where member_id = a.id)
     and not exists (select 1 from member_learn_guesses where member_id = a.id)
     and not exists (select 1 from member_questions where member_id = a.id) then
    v_cards := v_cards || jsonb_build_array(jsonb_build_object('kind', 'welcome', 'title_ref', a.display_name, 'ref', null));
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('kind', 'answer_new', 'title_ref', left(q.question, 60), 'ref', q.id)), '[]'::jsonb)
    into v from (select * from member_questions x where x.member_id = a.id and x.status = 'answered' and x.read_at is null
                  order by x.answered_at desc limit 2) q;
  v_cards := v_cards || v;
  select coalesce(jsonb_agg(jsonb_build_object('kind', 'reply_waiting', 'title_ref', split_part(btrim(h.name), ' ', 1), 'ref', h.id)
           order by h.created_at desc), '[]'::jsonb)
    into v from (
      select * from (
        select distinct on (pp.id) pp.id, pp.name, m.created_at
          from outreach_messages m join outreach_prospects pp on pp.id = m.prospect_id
         where pp.campaign_id = v_campaign and m.direction = 'outbound' and m.sent_at is null and m.approved_at is null
           and member_seat_held(a.seat_key, m.id)
         order by pp.id, m.created_at desc) d
       order by d.created_at desc limit 2) h;
  v_cards := v_cards || v;
  select coalesce(jsonb_agg(jsonb_build_object('kind', 'post_to_read', 'title_ref', left(sp.post_text, 60), 'ref', sp.id)), '[]'::jsonb)
    into v from (select * from ivan_seat_posts s
                  where s.seat_key = member_seat_post_key(a.seat_key) and s.pulled_at is null and s.status = 'scheduled'
                    and not exists (select 1 from member_content_notes n where n.member_id = a.id
                                     and n.target_kind = 'seat_post' and n.target_ref = s.id::text)
                  order by s.scheduled_at limit 1) sp;
  v_cards := v_cards || v;
  select coalesce(jsonb_agg(jsonb_build_object('kind', 'lesson_next', 'title_ref', split_part(btrim(p.name), ' ', 1), 'ref', r.case_ref)), '[]'::jsonb)
    into v from (select * from member_learn_rows(v_campaign) lr
                  where not exists (select 1 from member_learn_guesses g where g.member_id = a.id and g.case_ref = lr.case_ref)
                  order by lr.at desc limit 1) r
    join outreach_prospects p on p.id = r.prospect_id;
  v_cards := v_cards || v;
  select coalesce(jsonb_agg(z.e order by z.n), '[]'::jsonb) into v_cards
    from (select t.e, t.n from jsonb_array_elements(v_cards) with ordinality t(e, n) order by t.n limit 5) z;
  return jsonb_build_object('cards', v_cards);
end $$;

create function public.member_questions(p_member uuid) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare a member_accounts; v_q jsonb; v_saved jsonb;
begin
  select * into a from member_accounts where id = p_member and revoked_at is null;
  if not found then return null; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'context_kind', q.context_kind, 'context_ref', q.context_ref,
           'question', q.question, 'status', q.status, 'answer', q.answer, 'answered_at', q.answered_at,
           'read_at', q.read_at, 'created_at', q.created_at) order by q.created_at desc), '[]'::jsonb)
    into v_q from (select * from member_questions x where x.member_id = a.id order by x.created_at desc limit 50) q;
  select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'question', q.question, 'answer', q.answer,
           'answered_at', q.answered_at) order by q.answered_at desc), '[]'::jsonb)
    into v_saved
    from (select qq.* from member_questions qq join member_accounts ma on ma.id = qq.member_id
           where ma.seat_key = a.seat_key and qq.saved and qq.status = 'answered'
           order by qq.answered_at desc limit 50) q;
  return jsonb_build_object('questions', v_q, 'saved_answers', v_saved);
end $$;

-- Context for one helper call: the scoped snapshot plus up to 20 saved answers.
create function public.member_help_context(p_member uuid, p_kind text, p_ref text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare a member_accounts; v jsonb; v_saved jsonb;
begin
  select * into a from member_accounts where id = p_member and revoked_at is null;
  if not found then return null; end if;
  v := member_context_snapshot(a.id, p_kind, p_ref);
  if v ? 'error' then return v; end if;
  select coalesce(jsonb_agg(jsonb_build_object('question', q.question, 'answer', q.answer)), '[]'::jsonb) into v_saved
    from (select qq.* from member_questions qq join member_accounts ma on ma.id = qq.member_id
           where ma.seat_key = a.seat_key and qq.saved and qq.status = 'answered'
           order by qq.answered_at desc limit 20) q;
  return jsonb_build_object('context', v, 'saved_answers', v_saved);
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Gateway functions: writers (service_role only). Each returns {"error": code} or a result object.
-- ---------------------------------------------------------------------------------------------------------------

create function public.member_suggest(p_member uuid, p_message_id uuid, p_base_hash text, p_text text, p_note text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a member_accounts; m outreach_messages; s member_suggestions;
begin
  select * into a from member_accounts where id = p_member and revoked_at is null;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if a.stage not in ('prepare', 'send') then return jsonb_build_object('error', 'forbidden_stage'); end if;
  if char_length(btrim(coalesce(p_text, ''))) not between 1 and 8000 or char_length(coalesce(p_note, '')) > 2000
     or coalesce(p_base_hash, '') !~ '^[0-9a-f]{32}$' then
    return jsonb_build_object('error', 'invalid');
  end if;
  select msg.* into m from outreach_messages msg join outreach_prospects p on p.id = msg.prospect_id
   where msg.id = p_message_id and p.campaign_id = member_seat_campaign(a.seat_key) and msg.direction = 'outbound';
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if not member_seat_held(a.seat_key, m.id) or member_draft_hash(m.message_text, m.draft_evidence) <> p_base_hash then
    return jsonb_build_object('error', 'draft_changed');
  end if;
  update member_suggestions set status = 'superseded', decided_at = now()
   where message_id = m.id and status = 'submitted';
  insert into member_suggestions (member_id, message_id, prospect_id, base_hash, base_snapshot, suggested_text, note)
  values (a.id, m.id, m.prospect_id, p_base_hash, member_seat_snapshot(a.seat_key, m.prospect_id), btrim(p_text),
          nullif(btrim(coalesce(p_note, '')), ''))
  returning * into s;
  return jsonb_build_object('suggestion', jsonb_build_object('id', s.id, 'message_id', s.message_id, 'status', s.status,
    'suggested_text', s.suggested_text, 'note', s.note, 'created_at', s.created_at));
end $$;

-- Checks a member send WITHOUT sending: stage 'send', can_send, under the daily cap (rolling 24 h), in scope,
-- still held, unchanged (base_hash) and without a scan. On ok returns the server-side context the judge reads.
create function public.member_send_authorize(p_member uuid, p_message_id uuid, p_base_hash text) returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare a member_accounts; m outreach_messages;
begin
  select * into a from member_accounts where id = p_member and revoked_at is null;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if a.stage <> 'send' then return jsonb_build_object('error', 'forbidden_stage'); end if;
  if not a.can_send then return jsonb_build_object('error', 'send_locked'); end if;
  if (select count(*) from member_audit where member_id = a.id and route = 'send' and outcome = 'sent_queued'
        and at > now() - interval '24 hours') >= a.daily_send_cap then
    return jsonb_build_object('error', 'daily_cap');
  end if;
  select msg.* into m from outreach_messages msg join outreach_prospects p on p.id = msg.prospect_id
   where msg.id = p_message_id and p.campaign_id = member_seat_campaign(a.seat_key) and msg.direction = 'outbound';
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if not member_seat_held(a.seat_key, m.id) or member_draft_hash(m.message_text, m.draft_evidence) is distinct from p_base_hash then
    return jsonb_build_object('error', 'draft_changed');
  end if;
  if m.draft_evidence->'scan' is not null then return jsonb_build_object('error', 'owner_only'); end if;
  return jsonb_build_object('ok', true, 'draft_text', m.message_text,
    'messages', member_visible_messages(m.prospect_id, null, 8));
end $$;

-- Refuses unless the gateway's judge verdict is exactly 'simple' (the SQL does not trust the caller to have checked).
-- Then re-checks everything under a per-member lock, approves through the seat's approve RPC (the seat's own sender
-- then sends it) and writes the counted 'sent_queued' row the daily cap reads.
create function public.member_send_commit(p_member uuid, p_session uuid, p_message_id uuid, p_base_hash text, p_text text,
  p_judge text)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a member_accounts; r jsonb;
begin
  if p_judge is distinct from 'simple' then return jsonb_build_object('error', 'not_simple'); end if;
  perform pg_advisory_xact_lock(hashtext('member_send:' || coalesce(p_member::text, '')));
  r := member_send_authorize(p_member, p_message_id, p_base_hash);
  if r ? 'error' then return r; end if;
  if char_length(btrim(coalesce(p_text, ''))) not between 1 and 8000 then return jsonb_build_object('error', 'invalid'); end if;
  select * into a from member_accounts where id = p_member;
  begin
    perform member_seat_approve(a.seat_key, p_message_id, p_text, null);
  exception when others then
    return jsonb_build_object('error', 'draft_changed');
  end;
  insert into member_audit (member_id, session_id, route, outcome, detail)
  values (a.id, p_session, 'send', 'sent_queued', jsonb_build_object('message_id', p_message_id, 'judge', p_judge));
  return jsonb_build_object('ok', true, 'sent_queued', true);
end $$;

create function public.member_ask(p_member uuid, p_kind text, p_ref text, p_question text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a member_accounts; v jsonb; q member_questions;
begin
  select * into a from member_accounts where id = p_member and revoked_at is null;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if char_length(btrim(coalesce(p_question, ''))) not between 1 and 2000 then return jsonb_build_object('error', 'invalid'); end if;
  v := member_context_snapshot(a.id, p_kind, p_ref);
  if v ? 'error' then return v; end if;
  -- uuid refs are stored lowercase, so they match p.id::text / m.id::text in member_thread (as member_note does)
  insert into member_questions (member_id, context_kind, context_ref, context_snapshot, question)
  values (a.id, p_kind, case when p_kind in ('thread', 'draft', 'seat_post', 'content_draft') then lower(p_ref) else p_ref end,
          v, btrim(p_question))
  returning * into q;
  return jsonb_build_object('question', jsonb_build_object('id', q.id, 'context_kind', q.context_kind,
    'context_ref', q.context_ref, 'question', q.question, 'status', q.status, 'created_at', q.created_at));
end $$;

create function public.member_note(p_member uuid, p_kind text, p_ref text, p_verdict text, p_note text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a member_accounts; v jsonb; n member_content_notes;
begin
  select * into a from member_accounts where id = p_member and revoked_at is null;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if p_kind is null or p_kind not in ('seat_post', 'content_draft') or p_verdict is null
     or p_verdict not in ('ok', 'typo', 'unclear', 'claim') or char_length(coalesce(p_note, '')) > 2000 then
    return jsonb_build_object('error', 'invalid');
  end if;
  v := member_context_snapshot(a.id, p_kind, p_ref);
  if v ? 'error' then return v; end if;
  insert into member_content_notes (member_id, target_kind, target_ref, verdict, note)
  values (a.id, p_kind, lower(p_ref), p_verdict, nullif(btrim(coalesce(p_note, '')), ''))
  returning * into n;
  return jsonb_build_object('note', jsonb_build_object('id', n.id, 'target_kind', n.target_kind, 'target_ref', n.target_ref,
    'verdict', n.verdict, 'note', n.note, 'created_at', n.created_at));
end $$;

-- Stores a guess once (a second guess on the same case keeps the first) and returns the actual reply.
create function public.member_guess(p_member uuid, p_case uuid, p_guess text, p_verdict text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a member_accounts; r jsonb; g member_learn_guesses;
begin
  select * into a from member_accounts where id = p_member and revoked_at is null;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if char_length(btrim(coalesce(p_guess, ''))) not between 1 and 2000
     or (p_verdict is not null and p_verdict not in ('same', 'close', 'different')) then
    return jsonb_build_object('error', 'invalid');
  end if;
  r := member_learn_case(a.id, p_case);
  if r is null then return jsonb_build_object('error', 'not_found'); end if;
  insert into member_learn_guesses (member_id, case_ref, guess, verdict)
  values (a.id, p_case, btrim(p_guess), p_verdict)
  on conflict (member_id, case_ref) do nothing;
  select * into g from member_learn_guesses where member_id = a.id and case_ref = p_case;
  return jsonb_build_object('actual_reply_text', r->>'actual_reply_text', 'verdict', g.verdict, 'guess', g.guess);
end $$;

create function public.member_progress(p_member uuid, p_module text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a member_accounts;
begin
  select * into a from member_accounts where id = p_member and revoked_at is null;
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  if coalesce(p_module, '') !~ '^[a-z0-9][a-z0-9_.-]{0,63}$' then return jsonb_build_object('error', 'invalid'); end if;
  insert into member_learn_progress (member_id, module_key) values (a.id, p_module) on conflict do nothing;
  return jsonb_build_object('ok', true);
end $$;

create function public.member_question_read(p_member uuid, p_question uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  update member_questions set read_at = coalesce(read_at, now())
   where id = p_question and member_id = p_member
     and exists (select 1 from member_accounts where id = p_member and revoked_at is null);
  if not found then return jsonb_build_object('error', 'not_found'); end if;
  return jsonb_build_object('ok', true);
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Owner functions (authenticated + service_role; first statement asserts the owner)
-- ---------------------------------------------------------------------------------------------------------------

-- Same predicate as anna_assert_operator: service_role, or an operator of the owner's agent account.
create function public.member_assert_owner() returns void
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if auth.role() is distinct from 'service_role'
     and not exists (select 1 from outreach_agent_accounts oa where oa.client_id = 'ivan' and auth.uid() = any (oa.operator_ids)) then
    raise exception 'owner_only' using errcode = '42501';
  end if;
end $$;

-- The shape the owner app decodes (MemberOwnerModels.swift): members[] with per-member counters, open questions[],
-- submitted suggestions[] with the live draft text, unseen notes[]; revoked members and their rows are left out.
-- Strings are never null except last_seen_at.
create function public.member_owner_overview() returns jsonb
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  perform member_assert_owner();
  return jsonb_build_object(
    'members', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'display_name', a.display_name,
                  'seat_key', a.seat_key, 'stage', a.stage, 'can_send', a.can_send,
                  'last_seen_at', (select max(s.last_seen_at) from member_sessions s where s.member_id = a.id and s.revoked_at is null),
                  'counters', jsonb_build_object(
                    'guesses_same', (select count(*) from member_learn_guesses g where g.member_id = a.id and g.verdict = 'same'),
                    'guesses_close', (select count(*) from member_learn_guesses g where g.member_id = a.id and g.verdict = 'close'),
                    'guesses_different', (select count(*) from member_learn_guesses g where g.member_id = a.id and g.verdict = 'different'),
                    'suggestions_approved', (select count(*) from member_suggestions x where x.member_id = a.id and x.status = 'approved'),
                    'suggestions_changed', (select count(*) from member_suggestions x where x.member_id = a.id and x.status = 'changed'),
                    'suggestions_dismissed', (select count(*) from member_suggestions x where x.member_id = a.id and x.status = 'dismissed')))
                  order by a.created_at), '[]'::jsonb)
                  from member_accounts a where a.revoked_at is null),
    'questions', (select coalesce(jsonb_agg(jsonb_build_object('id', q.id, 'member_id', q.member_id,
                  'member_name', a.display_name, 'question', q.question, 'context_kind', q.context_kind,
                  'context_ref', coalesce(q.context_ref, ''),
                  'context_label', case q.context_kind
                      when 'thread' then coalesce(nullif(q.context_snapshot->>'prospect_name', ''), 'Conversation')
                      when 'draft' then 'Draft to ' || coalesce(nullif(q.context_snapshot->>'prospect_name', ''), 'a contact')
                      when 'seat_post' then 'Scheduled post'
                      when 'content_draft' then coalesce(nullif(q.context_snapshot->>'title', ''), 'Content draft')
                      when 'lesson' then 'Lesson ' || coalesce(q.context_ref, '')
                      else 'General' end,
                  'context_snapshot', q.context_snapshot, 'created_at', q.created_at)
                  order by q.created_at), '[]'::jsonb)
                  from member_questions q join member_accounts a on a.id = q.member_id
                 where q.status = 'open' and a.revoked_at is null),
    'suggestions', (select coalesce(jsonb_agg(jsonb_build_object('id', s.id, 'member_id', s.member_id,
                  'member_name', a.display_name, 'message_id', s.message_id, 'prospect_id', s.prospect_id,
                  'prospect_name', coalesce(p.name, ''), 'suggested_text', s.suggested_text, 'note', coalesce(s.note, ''),
                  'draft_text', coalesce(m.message_text, ''), 'base_hash', s.base_hash,
                  'has_scan', coalesce(m.draft_evidence->'scan' is not null, false), 'created_at', s.created_at)
                  order by s.created_at), '[]'::jsonb)
                  from member_suggestions s
                  join member_accounts a on a.id = s.member_id
                  left join outreach_messages m on m.id = s.message_id
                  left join outreach_prospects p on p.id = s.prospect_id
                 where s.status = 'submitted' and a.revoked_at is null),
    'notes', (select coalesce(jsonb_agg(jsonb_build_object('id', n.id, 'member_name', a.display_name,
                  'target_kind', n.target_kind, 'target_ref', n.target_ref, 'verdict', n.verdict, 'note', coalesce(n.note, ''),
                  'created_at', n.created_at) order by n.created_at), '[]'::jsonb)
                  from member_content_notes n join member_accounts a on a.id = n.member_id
                 where n.seen_at is null and a.revoked_at is null));
end $$;

create function public.member_owner_answer(p_question uuid, p_answer text, p_save boolean) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare q member_questions;
begin
  perform member_assert_owner();
  if char_length(btrim(coalesce(p_answer, ''))) not between 1 and 8000 then raise exception 'invalid'; end if;
  update member_questions set status = 'answered', answer = btrim(p_answer), answered_at = now(),
         saved = coalesce(p_save, false), read_at = null
   where id = p_question
  returning * into q;
  if not found then raise exception 'not_found'; end if;
  return jsonb_build_object('id', q.id, 'status', q.status, 'answer', q.answer, 'saved', q.saved, 'answered_at', q.answered_at);
end $$;

-- Locks the suggestion and the draft. Requires: the suggestion still 'submitted'; the same message still a held
-- draft of the seat; and the seat's live conversation snapshot equal to the one the suggestion was written against
-- (base_snapshot). The draft TEXT is not compared: the owner's Edit path saves the edited text into the held draft
-- before approving. Approves through the seat's approve RPC with p_text, then records approved (= the member's
-- text) or changed.
create function public.member_owner_approve_suggestion(p_suggestion uuid, p_text text, p_expected_scan jsonb default null)
returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare s member_suggestions; a member_accounts; m outreach_messages; v_text text := btrim(coalesce(p_text, ''));
begin
  perform member_assert_owner();
  select * into s from member_suggestions where id = p_suggestion for update;
  if not found then raise exception 'not_found'; end if;
  if s.status <> 'submitted' then raise exception 'suggestion_closed'; end if;
  if char_length(v_text) not between 1 and 8000 then raise exception 'invalid'; end if;
  select * into a from member_accounts where id = s.member_id;
  select * into m from outreach_messages where id = s.message_id for update;
  if m.id is null or m.prospect_id is distinct from s.prospect_id or not member_seat_held(a.seat_key, m.id)
     or member_seat_snapshot(a.seat_key, m.prospect_id) is distinct from s.base_snapshot then
    raise exception 'draft_changed';
  end if;
  perform member_seat_approve(a.seat_key, m.id, v_text, p_expected_scan);
  update member_suggestions
     set status = case when v_text = btrim(s.suggested_text) then 'approved' else 'changed' end,
         final_text = v_text, decided_at = now()
   where id = s.id
  returning * into s;
  return jsonb_build_object('id', s.id, 'status', s.status, 'final_text', s.final_text, 'decided_at', s.decided_at);
end $$;

create function public.member_owner_dismiss_suggestion(p_suggestion uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare s member_suggestions;
begin
  perform member_assert_owner();
  update member_suggestions set status = 'dismissed', decided_at = now(),
         decision_note = left(nullif(btrim(coalesce(p_reason, '')), ''), 2000)
   where id = p_suggestion and status = 'submitted'
  returning * into s;
  if not found then raise exception 'not_found'; end if;
  return jsonb_build_object('id', s.id, 'status', s.status, 'decided_at', s.decided_at);
end $$;

-- learn <-> prepare only. 'send' and can_send are SQL-only. Any change clears can_send and bumps access_rev, so the
-- member's open sessions stop working. She cannot re-enrol on her own: the owner must mint a new code in SQL
-- (select member_create_enrol_code('<member id>'), service_role only) and hand it to her.
create function public.member_owner_set_stage(p_member uuid, p_stage text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a member_accounts;
begin
  perform member_assert_owner();
  if p_stage is null or p_stage not in ('learn', 'prepare') then raise exception 'stage_not_allowed'; end if;
  update member_accounts set stage = p_stage, can_send = false, access_rev = access_rev + 1
   where id = p_member and revoked_at is null
  returning * into a;
  if not found then raise exception 'not_found'; end if;
  return jsonb_build_object('id', a.id, 'stage', a.stage, 'can_send', a.can_send, 'access_rev', a.access_rev);
end $$;

create function public.member_owner_revoke(p_member uuid) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare a member_accounts;
begin
  perform member_assert_owner();
  update member_accounts set revoked_at = now(), access_rev = access_rev + 1, can_send = false
   where id = p_member and revoked_at is null
  returning * into a;
  if not found then raise exception 'not_found'; end if;
  update member_sessions set revoked_at = now() where member_id = a.id and revoked_at is null;
  update member_enrol_codes set expires_at = now() where member_id = a.id and used_at is null and expires_at > now();
  return jsonb_build_object('id', a.id, 'revoked_at', a.revoked_at);
end $$;

create function public.member_owner_notes_seen(p_ids uuid[]) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare n int;
begin
  perform member_assert_owner();
  update member_content_notes set seen_at = now() where id = any (coalesce(p_ids, '{}')) and seen_at is null;
  get diagnostics n = row_count;
  return jsonb_build_object('seen', n);
end $$;

-- ---------------------------------------------------------------------------------------------------------------
-- Execute privileges
-- ---------------------------------------------------------------------------------------------------------------

do $grants$
-- Explicit name lists only: a public.member_* function this migration did not create is never touched.
declare
  f regprocedure;
  v_internal constant text[] := array[
    'member_seat_campaign', 'member_seat_post_key', 'member_draft_hash', 'member_seat_snapshot', 'member_seat_held',
    'member_seat_approve', 'member_try_uuid', 'member_hex64', 'member_projection', 'member_visible_messages',
    'member_learn_rows', 'member_ivan_review_drafts', 'member_context_snapshot'];
  v_service constant text[] := array[
    'member_create_enrol_code', 'member_enrol_gate', 'member_enrol', 'member_session', 'member_signout',
    'member_audit_write', 'member_rate_reserve',
    'member_threads', 'member_thread', 'member_learn_cases', 'member_learn_case', 'member_seat_posts',
    'member_content_drafts', 'member_today', 'member_questions', 'member_help_context',
    'member_suggest', 'member_send_authorize', 'member_send_commit', 'member_ask', 'member_note', 'member_guess',
    'member_progress', 'member_question_read'];
  v_owner constant text[] := array[
    'member_assert_owner', 'member_owner_overview', 'member_owner_answer', 'member_owner_approve_suggestion',
    'member_owner_dismiss_suggestion', 'member_owner_set_stage', 'member_owner_revoke', 'member_owner_notes_seen'];
begin
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = any (v_internal || v_service || v_owner) loop
    execute format('revoke all on function %s from public, anon, authenticated, service_role', f);
  end loop;
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = any (v_service) loop
    execute format('grant execute on function %s to service_role', f);
  end loop;
  for f in select p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public' and p.proname = any (v_owner) loop
    execute format('grant execute on function %s to authenticated, service_role', f);
  end loop;
end $grants$;
