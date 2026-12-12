# Contract deltas: gateway builder (feat/member-gateway, 2026-12-12)

Differences between `01-contract.md` sections 1-3 and what this branch builds, with the reason for each.

## SQL (section 1-2)

1. **Extra gateway functions (service_role only)** the contract does not list, needed because the gateway's data
   layer may only call fixed `member_*` functions:
   `member_enrol_gate` (atomic enrol rate limit), `member_signout`, `member_audit_write`, `member_rate_reserve`
   (help / learn-guess / ask rate limit, round 4; replaced `member_help_allowed`), `member_learn_case` (one case with its actual reply, for `learn-guess`),
   `member_help_context` (scoped context + saved answers for `help`), `member_questions` (route `questions`),
   `member_send_commit` (re-runs `member_send_authorize` under a per-member advisory lock, approves through the seat
   approve RPC, writes the counted send row).
2. **Internal helpers, executable by nobody but their owner**: `member_seat_campaign`, `member_seat_post_key`,
   `member_seat_held`, `member_seat_approve` (the seat adapter), `member_draft_hash`, `member_try_uuid`,
   `member_hex64`, `member_projection`, `member_visible_messages`, `member_learn_rows`, `member_ivan_review_drafts`,
   `member_context_snapshot`.
3. **Audit rows**: `member_audit.member_id` is nullable with no foreign key (an unauthenticated 401 or an enrol
   attempt has no member). Besides the one row per request the gateway writes, SQL writes counter rows that the
   limits read atomically: `enrol/attempt` (enrol gate), `enrol/session_opened`, `send/sent_queued`. A successful
   enrol therefore leaves 3 rows and a successful send 2. OPTIONS, non-POST and unknown routes write nothing.
4. `member_suggestions.decision_note` added (the dismiss reason has nowhere else to go).
5. `member_owner_set_stage` also sets `can_send = false`; `member_owner_revoke` also bumps `access_rev`, clears
   `can_send` and expires unused codes.
6. **Daily cap** = rolling 24 hours, counted from `send/sent_queued` audit rows.
7. Owner RPCs **raise** their refusal codes as the error message (`owner_only` with SQLSTATE 42501, `not_found`,
   `invalid`, `draft_changed`, `suggestion_closed`, `stage_not_allowed`); gateway functions **return**
   `{"error": code}`.
8. `content_drafts` source: `cb34_p2_safe_drafts` (the view the iOS Content tab reads), lane constant
   `client_id IS NULL or 'ivan'`, status `review` or `approved`, unpublished, not a brain draft
   (`cb34_p2_member`), not operator-deleted, not an internal test: the Review "Drafts" set. Rows in error ("Needs a
   fix") are not shown to the member.
9. Seat posts exclude pulled rows; newest 30.
10. `seat_label` = the member's `display_name` (the contract names the field but no source; this avoids writing a
    seat owner's name anywhere).
11. Threads page size 30, cursor `"<last_at>|<prospect_id>"`; `waiting` = the last visible message is inbound.
    Message `kind` is `message`, `reaction` or `invite_note`.
12. `member_session` bumps `last_seen_at` and the sliding expiry at most once a minute.
13. `learn-guess`: a second guess on the same case keeps the first (unique member+case) and returns the stored
    verdict without a second judge call.

## Gateway (section 3)

14. Extra status codes: 500 `internal` (data-layer failure; never a 401, so a DB hiccup does not sign the member
    out), 405 `method_not_allowed`, OPTIONS 403 body `{"error":"forbidden"}`. A body over the cap is 422 `invalid`.
    Unknown routes answer 404 before authentication.
15. `send`: 403 `not_simple` also carries `"class"`. A judge that fails twice answers 503 `helper_unavailable`
    (fail closed). A draft with a scan answers 403 `owner_only`.
16. `ask` with `audio_b64`: accepted and size-capped (4 MB) but **not transcribed**; `question` text is required.
    There is no member transcription path in v1 (inbox-stt is owner-only); the native app can use on-device
    dictation to fill `question`.
17. The enrol IP is stored only as a keyed hash (superseded in round 4, see 33).
18. Helper rate limit: superseded in round 4 by an atomic reservation (see 34).
19. Model: `INBOX_MEMBER_MODEL`, default `claude-sonnet-5-5`, through `RAILWAY_CLAUDE_URL` /
    `RAILWAY_CLAUDE_API_KEY`, header `x-proxy-caller: inbox-member`.
20. **Notification family registered (fix round)**: `member_question: 'needs_you'` in `BASE_KIND` and
    `member_question: true` in `PUSH_DEFAULT`. `integration_config.inbox_family_map` needs no row: it is the
    wa-relay `src` map, and the gateway calls `notify()` with an explicit family, which reads no registry (no DB
    function mentions the map). See docs/member/ENROL-NOTES.md. The web `PUSH_ART` / feed label maps do not list it
    (cosmetic, not changed).
21. The notifier goes through `_shared/notify.ts`, which itself uses `.from('inbox_notifications')` and reads
    `push_subscriptions` / `integration_config`. That is the only table access in the function outside the
    `member_*` RPCs, and it is the contract's own required path.
22. Test files are `*_test.ts` (not `*.test.ts`): the repo's vitest glob includes `supabase/**/*.test.ts` and
    would try to run Deno tests.

## Fix round (2026-12-12)

23. `member_owner_overview()` returns exactly the owner app's shape (MEMBER-OWNER-OVERVIEW-SHAPE.md): `members[]`
    {id, display_name, seat_key, stage, can_send, last_seen_at, counters{6 per-member counts}}, `questions[]` (open)
    with `member_name`, `context_label`, `context_snapshot`, `suggestions[]` (submitted) with `member_name`,
    `prospect_name`, live `draft_text`, `base_hash` (the one she suggested against), `has_scan`, and `notes[]` (unseen)
    with `member_name`. Revoked members and their questions, suggestions and notes are left out. Nullable strings
    are coalesced to "" except `last_seen_at`. The SQL test asserts every key set and type.
24. Thread and draft context snapshots carry `prospect_name` (the owner sheet's title). `context_label`: thread =
    prospect name, draft = "Draft to <name>", seat_post = "Scheduled post", content_draft = title, lesson =
    "Lesson <key>", general = "General".
25. `member_suggestions.base_snapshot` (32 hex, not null) = the seat's live conversation snapshot at suggest time
    (`member_seat_snapshot`, a new internal seat-adapter helper over `anna_conversation_snapshot`).
    `member_owner_approve_suggestion` now requires: status submitted, the same message still held (same
    prospect), and the live snapshot = `base_snapshot`. It no longer compares the draft text, so the owner's Edit
    path (save the edit into the held draft, then approve) works and records `changed`. `suggest` and `send` keep
    the strict text+snapshot `base_hash`.
26. `member_thread.suggestion` = the member's latest suggestion on that conversation (any status, now with
    `message_id`), so she sees approved / changed after the draft is gone.
27. fake_data.ts returns the same JSON as each SQL function (it previously returned subsets), so
    docs/member/API-SHAPES.md holds for the live function and the dev server.
28. Playbook: the learn-content copy, with one heading changed from naming the owner to "tell the user to ask the
    owner". No client, prospect or price was in it (the $20k/month fit floor is a qualification line, not a price).

## Round 3 (2026-12-12)

29. `member_send_commit` refuses first, before any lock or read, unless `p_judge` is exactly `'simple'`. It returns
    `{"error":"not_simple"}`, which the handler maps to 403. The SQL test refuses `complex`, empty, `Simple`,
    `simple `, `price`, `not simple`, `simple.` and null with no approval, no outbound UPDATE and no counted send.
    can_send false still refuses a `simple` commit with `send_locked`. The audit row stores the judge verbatim.
30. The send judge prompt names the outgoing reply ("judge this text"), the person's last message and the thread,
    and says a reply that names a price, proposes a call or time, promises a scan or claims results is not simple
    even after a plain thanks. A parsed non-simple class answers 403 `not_simple`. An unreadable or refused
    answer is retried once and then fails closed as 503 `helper_unavailable`: no verdict, no commit call.
31. The helper prompt asks for plain text (no markdown or fences) with the English draft after a `Borrador:` line.
    `parseHelp` drops every line that is only a code fence (`stripFences`).

## Round 4 (2026-12-12, review of d0dde449)

32. Audit rows are written only for a resolved member, or for an enrol attempt the gate let through (the gate's own
    `attempt` row already counts it). A 401 or a rate-limited enrol writes nothing, so tokenless traffic cannot grow
    `member_audit`.
33. Enrol IP: `cf-connecting-ip`, then `x-real-ip`, then the LAST `x-forwarded-for` hop. Stored as
    HMAC-SHA256 keyed by `"inbox-member-ip-v1|" + SUPABASE_SERVICE_ROLE_KEY` (no new secret), never a bare sha256.
34. `member_rate_reserve(member, kind)` takes a per-member-and-kind advisory lock, counts the last hour's
    `reserved` rows and inserts one before the work: `help` 30, `learn-guess` 30 (only when a model call will
    run), `ask` 10 (before the owner is rung). Over the limit: 429 `rate_limited`. Unknown kind, null or revoked
    member: false.
35. The grant loop in the migration and the drop loop in the rollback iterate explicit name arrays (45 functions);
    an unrelated `public.member_*` function keeps its privileges and survives the rollback (proved with a probe
    function inside the rolled-back transaction, plus a mutation run that revokes the probe and is caught).
36. `member_audit_id_seq`: all privileges revoked from PUBLIC, anon and authenticated.
37. `member_ask` stores a uuid `context_ref` (thread, draft, seat_post, content_draft) lowercase; the handler
    lowercases it too, so an uppercase thread uuid shows on `member_thread`.
38. A stage change bumps `access_rev`, so her open sessions stop working. She cannot re-enrol on her own: the owner
    mints a new code in SQL (`member_create_enrol_code` is service_role only) and hands it to her.

## Not proven (and why)

- The enrol IP header order on Supabase Edge is unverified (see ENROL-NOTES.md section 2): check two attempts from
  one phone on the first real enrolment.

- The function never ran in the Supabase edge runtime (no deploy by rule). `index.ts`/`live.ts` are type-checked
  only (`deno check` passes); `supabase-js` rpc behaviour with these functions is assumed from the SQL proof.
- The proxy check ran the three real prompts once each from this Mac through `liveProxy` (200, answered first try,
  no `system` field). In round 3 the new judge prompt also got two invented cases: plain thanks gave `simple`, and a
  price plus a call tomorrow gave `price`. None of this ran from the edge runtime, and a handful of invented inputs
  is not a calibration.
- No `member_question` notification was raised live, so the bell/push of that family is unproven end to end.
- Positive approve paths now run with every existing `outreach_messages` trigger enabled (replica only around
  fixture inserts/deletes; a revision-row receipt proves the UPDATE triggers fired). Not covered: the deferred
  constraint trigger `zz_outreach_approval_text_stamp_commit` fires only at COMMIT, and the proof never commits.
  Its WHEN clause needs `old.approved_at is not null`, so it does not match these first-time approvals.
- The real owner app's Edit save path was modelled as a plain UPDATE of `message_text`; the app's actual save RPC
  was not run.
- The shared vitest run has 3 failures in `notify.test.ts` (transient workflow claim). They are identical with the
  two new lines removed, so they predate this branch.
