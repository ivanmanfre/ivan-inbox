# Member gateway (`inbox-member`)

A second person (a **member**, e.g. a beginner helper) can use a small part of the inbox through one Supabase
Edge Function, `supabase/functions/inbox-member`, with an opaque credential that is useless everywhere else.
The member never holds a Supabase JWT: the token is 32 random bytes (base64url), only its sha256 hex is stored
(`member_sessions.token_hash`), and only this gateway understands it. PostgREST, RPCs and every other function
answer 401 to it (proved by `g1-token-useless.sh`).

Ships born dead: the migration is not applied and the function is not deployed by this branch.

## Pieces

| Piece | Path |
|---|---|
| Migration (additive: 9 tables, `member_*` functions) | `db/20261212_member_mode.sql` |
| Rollback | `db/20261212_member_mode_rollback.sql` |
| SQL tests | `db/tests/member_mode.sql` |
| Gateway handler (pure, injected `Deps`) | `supabase/functions/inbox-member/handler.ts` |
| Live wiring (service client over `member_*` RPCs only, Railway proxy, owner notification) | `live.ts`, `index.ts` |
| Model prompts (send judge, learn verdict, helper) | `prompts.ts` |
| Tests + gate | `gateway_test.ts`, `fake_data.ts`, `gate.sh` |
| Token-useless check | `g1-token-useless.sh` |
| Playbook bundled with the function | `supabase/functions/inbox-member/playbook.md` (copy of `docs/member/playbook.md`) |

`supabase/config.toml` sets `verify_jwt = false` for `inbox-member` (the bearer is not a JWT; the handler
authenticates every route but `enrol`).

## Boundary

- All member tables: RLS on, **no policy**, no privilege for `anon` / `authenticated`. `member_audit` is append-only.
- Gateway functions (`member_session`, readers, writers): `security definer`, `search_path = public, pg_temp`,
  executable by `service_role` only. Each takes `p_member`, loads the member row and resolves the campaign through
  the seat adapter (`member_seat_campaign`). Nothing outside it is returned; an out-of-scope id reads exactly like
  an id that does not exist.
- Owner functions (`member_owner_*`, `member_assert_owner`): executable by `authenticated`, first statement asserts
  the owner with the same predicate as `anna_assert_operator`.
- Internal helpers: executable by nobody but their owner.
- The gateway's data layer calls only fixed `member_*` functions through `rpc`. No route takes a table, RPC,
  member, campaign, seat or client id. POST only, JSON, body cap 64 KB (`ask`: 4 MB). No CORS headers;
  OPTIONS answers 403 (native clients only). A request writes one `member_audit` row only when the token
  resolved to a member, or for an enrol attempt the rate gate let through; a 401 and a rate-limited enrol write
  nothing (session id only; never a token or a code; the enrol IP is stored as an HMAC-SHA256 keyed by a secret
  derived from the service key). `help` and `learn-guess` (30 per hour) and `ask` (10 per hour) reserve their
  slot in SQL under an advisory lock before the model call or the owner notification.

## Routes

All `POST https://<project>.supabase.co/functions/v1/inbox-member/<route>` with `Authorization: Bearer <token>`
(except `enrol`). Errors are `{"error": "<code>"}`: 401 `unauthorized` (identical for missing, unknown, expired,
revoked and stale tokens), 403 `forbidden_stage` / `send_locked` / `not_simple` / `daily_cap` / `owner_only`,
404 `not_found`, 409 `draft_changed`, 422 `invalid`, 429 `rate_limited`, 503 `helper_unavailable`.

Exact request and response JSON for every route, with examples: [API-SHAPES.md](API-SHAPES.md).

| Route | Stage | Request | Response |
|---|---|---|---|
| `enrol` | none | `code`, `device_label` | `token`, `expires_at`, `member {display_name, stage, locale, seat_label}` |
| `me` | any | | `member {display_name, stage, can_send, locale, seat_label, access_rev}` |
| `signout` | any | | `ok`; session revoked |
| `today` | any | | `cards[<=5] {kind, title_ref, ref}` |
| `threads` | any | `filter` (`all`/`waiting`), `cursor` | `rows[]`, `next_cursor` |
| `thread` | any | `prospect_id` | `prospect`, `messages[]`, `draft` or null, `suggestion` or null, `questions[]` |
| `suggest` | prepare+ | `message_id`, `base_hash`, `text`, `note` | `suggestion` |
| `send` | send | `message_id`, `base_hash`, `text` | `sent_queued: true` or a 403 code |
| `posts` | any | | `seat_posts[]`, `content_drafts[]` |
| `post-note` | any | `target_kind`, `target_ref`, `verdict`, `note` | `note` |
| `learn` | any | | `progress[]`, `cases[]` (actual reply withheld) |
| `learn-guess` | any | `case_ref`, `guess` | `actual_reply_text`, `verdict` |
| `learn-progress` | any | `module_key` | `ok` |
| `ask` | any | `context_kind`, `context_ref`, `question` | `question` (snapshot built on the server; one owner notification) |
| `questions` | any | | `questions[]`, `saved_answers[]` |
| `question-read` | any | `question_id` | `ok` |
| `help` | any | `context_kind`, `context_ref`, `message`, `history[<=6]` | `reply` (30 per member per hour) |

## Stages

| Stage | What the member can do | Who sets it |
|---|---|---|
| `learn` | read threads, posts and lessons; guess replies; ask; use the helper. Nothing she touches is sent. | default; owner app (`member_owner_set_stage`) |
| `prepare` | all of `learn`, plus propose a reply on a held draft (`suggest`). The owner approves, edits or dismisses it. | owner app |
| `send` | all of `prepare`, plus `send` when `can_send` is true: authorize (scope, unchanged draft, no scan, daily cap) -> reasoned judge through the proxy (only `simple` passes; failure refuses) -> the seat's own approve RPC. | SQL only (never the app) |

Any stage change bumps `access_rev`, which ends the member's sessions (she enrols again) and clears `can_send`.

## Owner side

The owner app calls the `member_owner_*` functions directly (signed in as an operator; `owner_only` otherwise).
`member_owner_overview()` returns `members[]` (with per-member `counters`), open `questions[]` (with `context_label`
and the server-built `context_snapshot`), submitted `suggestions[]` (with the live `draft_text`, `base_hash`,
`has_scan`, `prospect_name`) and unseen `notes[]`. Revoked members and their rows are left out.

`member_owner_approve_suggestion(p_suggestion, p_text, p_expected_scan)` approves when the suggestion is still
`submitted`, the same message is still a held draft, and the conversation snapshot taken when she suggested still
equals the live one. It does not compare the draft text, because the owner's Edit path saves the edited text into the
held draft before approving. A new visible message in the thread refuses it with `draft_changed`. The member-side
`suggest` and `send` still require the exact text+snapshot `base_hash`.

## Enrolment (owner, SQL)

```sql
-- once: the member row (invented example)
insert into member_accounts (display_name, seat_key) values ('<display name>', '<seat key>') returning id;
-- each time a device is added: a one-time code, valid 10 minutes, shown once
select member_create_enrol_code('<member id>');
```

The member types the code in the app (`enrol`). Codes are single use; `enrol` allows 5 attempts per 10 minutes
per IP and 20 per hour overall, and answers the same 401 for wrong, used and expired codes.

## Tests

```bash
# Gateway: 109 Deno tests, no network, no permissions. Prints "G2 PASS routes=17 negative=68 dev_server_isolated=yes".
supabase/functions/inbox-member/gate.sh

# Or directly:
cd supabase/functions/inbox-member && deno test --no-prompt gateway_test.ts

# Type-check the live wiring (fetches npm types once):
cd supabase/functions/inbox-member && DENO_NO_PACKAGE_JSON=1 deno check --node-modules-dir=none index.ts

# SQL: run inside ONE transaction that is never committed, e.g.
#   begin; \i db/20261212_member_mode.sql  \i db/tests/member_mode.sql  rollback;
# Any failed assertion raises "assertion failed: ...".

# Local dev server for simulator screenshots (fake data, fake model, never deployed; DEMO-CODE enrols):
#   cd supabase/functions/inbox-member && MEMBER_DEV=1 MEMBER_DEV_STAGE=prepare MEMBER_DEV_CAN_SEND=0 \
#     deno run --allow-net --allow-env dev_server.ts      # http://127.0.0.1:8787/functions/v1/inbox-member/<route>

# G1 (live, read-only denied calls): a fresh member-format token gets 401/403 and zero rows on legacy surfaces.
supabase/functions/inbox-member/g1-token-useless.sh
```

The test files are named `*_test.ts` so the repo's vitest glob (`*.test.ts`) does not pick them up.
