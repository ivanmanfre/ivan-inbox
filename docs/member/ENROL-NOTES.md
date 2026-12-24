# Member mode: enrol runbook notes

Steps for the day member mode goes live. Nothing here has been applied; the gateway ships unapplied and undeployed.

## 1. Notification family `member_question`

When a member asks a question, the gateway calls `_shared/notify.ts` `notify()` with
`{family: 'member_question', source: 'inbox-member', severity: 'attention', push: true}`.

- `_shared/alert-kinds.ts` `BASE_KIND` has `member_question: 'needs_you'`, so the bell files the row under
  "Needs you" instead of the name fallback ("digest").
- `_shared/notify.ts` `PUSH_DEFAULT` has `member_question: true`, so the row rings even if a producer leaves out `push`.
- **`integration_config.inbox_family_map` does not need a row.** That map is read only by the wa-relay path. It
  turns an n8n `wa-relay?src=<source>` call into a family, and an unlisted `src` there becomes `ops_other`, which is
  feed-only. The member gateway does not go through wa-relay. It calls `notify()` directly with an explicit family,
  and `notify()` reads no registry: it validates the family against `^[a-z][a-z0-9_]{1,39}$` (the same CHECK as
  `inbox_notifications.family`), inserts the row, and pushes when the family is not muted and
  `push ?? PUSH_DEFAULT[family]` is true. Checked 2026-12-12: no database function body mentions
  `inbox_family_map`, and in this repo the name appears only in comments in `alert-kinds.ts`.
- `member_question` is not in `MUTED_NOTIFICATION_FAMILIES` (`_shared/notification-lifecycle.ts`), so a push is not
  suppressed.
- Cosmetic only, not changed here: the web service worker's `PUSH_ART` (`src/sw.ts`) and the feed label map
  (`src/exp/brain/b/families.ts`) do not list `member_question`. A push still arrives, using the generic inbox card
  and the raw family label in that older feed view. Add entries there in a later web change if it matters.

To prove the ring after deploy: ask one question from the member app, then check that the row exists and was pushed:

```sql
select id, family, severity, pushed_at, created_at
  from inbox_notifications
 where family = 'member_question'
 order by created_at desc limit 1;
-- expect pushed_at not null
```

## 2. Enrol IP header: check on the first real enrolment

The enrol rate gate keys on the client IP. The gateway takes `cf-connecting-ip`, then `x-real-ip`, then the LAST
`x-forwarded-for` hop, and stores only `HMAC-SHA256(secret derived from the service key, ip)`. **Which of these
headers Supabase Edge actually sets, and whether the last x-forwarded-for hop is the real client, is unverified.**
On the first real enrolment, make two attempts from the same phone on the same network and compare their gate rows:

```sql
select at, detail->>'ip' as ip_hash
  from member_audit
 where route = 'enrol' and outcome = 'attempt'
 order by at desc limit 2;
-- the two hashes must be equal. If they differ, the chosen header changes per request (a proxy hop): fix clientIp.
-- Then try once from a different network (mobile data): that hash must differ.
```

## 3. Rate limits (per member per hour, reserved before the work)

`member_rate_reserve` inserts a `reserved` row under an advisory lock before the gateway calls the model or rings
the owner: help 30, learn-guess 30 (only when the model is called), ask 10. Over the limit the route answers 429.

## 4. Apply order

1. Apply `db/20261212_member_mode.sql` in one transaction (it has no BEGIN/COMMIT of its own).
2. Deploy `supabase/functions/inbox-member` (config.toml sets `verify_jwt = false`: the gateway checks its own bearer).
   Set `RAILWAY_CLAUDE_URL`, `RAILWAY_CLAUDE_API_KEY` and, optionally, `INBOX_MEMBER_MODEL` on the function.
3. Create the member and a code (see README "Enrolment"). Hand over the code in person. It expires in 10 minutes.
4. Rollback: `db/20261212_member_mode_rollback.sql` in one transaction, plus deleting the function.
