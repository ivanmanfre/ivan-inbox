# inbox-member API shapes

What the native member app sends and decodes. Copied from `supabase/functions/inbox-member/handler.ts` (routes,
validation, status codes) and the `member_*` SQL functions in `db/20261212_member_mode.sql` (response bodies, passed
through unchanged). Every example below was produced by running the real handler over the dev server's invented seed
(`dev_server.ts`), so it is exactly what the handler returns today. All names, ids and texts are invented.

## Every route

- `POST https://<project>.supabase.co/functions/v1/inbox-member/<route>` (dev: `http://127.0.0.1:8787/functions/v1/inbox-member/<route>`).
- Request body: one JSON object (`{}` when a route takes nothing). Max 64 KB (`ask`: 4 MB). Unknown fields are ignored.
- `Authorization: Bearer <token>` on every route except `enrol`. No `apikey` header is needed.
- Response: `Content-Type: application/json; charset=utf-8`, `Cache-Control: no-store`.
- Errors are `{"error": "<code>"}` (only `send` adds `class`). Status per code:

| code | status | meaning for the app |
|---|---|---|
| `unauthorized` | 401 | body is always exactly `{"error":"unauthorized"}`; drop the token and show enrol |
| `forbidden_stage`, `send_locked`, `not_simple`, `daily_cap`, `owner_only` | 403 | the action is not open to her now |
| `forbidden` | 403 | OPTIONS (no CORS: native only) |
| `not_found` | 404 | unknown route, or an id that does not exist or is outside her seat (identical) |
| `method_not_allowed` | 405 | anything but POST |
| `draft_changed` | 409 | the draft or the conversation moved; reload the thread |
| `invalid` | 422 | a field is missing, too long or the wrong type, or the body is not a JSON object |
| `rate_limited` | 429 | enrol attempts, helper or learn-guess model calls, or questions over the limit |
| `internal` | 500 | server fault |
| `helper_unavailable` | 503 | the model did not answer (send: nothing was sent) |

Timestamps are ISO-8601 strings. Ids are lowercase uuids. `base_hash` is 32 lowercase hex.

## `enrol`

Auth: none. Errors: 401 unauthorized (wrong, used or expired code, revoked member: all identical), 422 invalid (body not JSON / bad device_label), 429 rate_limited (5 per 10 min per IP, 20 per hour overall).

Request:

```
{ "code": string,            // the 8-character code, dashes/spaces/case ignored (K7Q2-M9XD = k7q2m9xd)
  "device_label"?: string }   // optional, at most 60 characters
```

Response 200:

```
{ "token": string,            // 43-char base64url bearer; shown once, store it in the Keychain
  "expires_at": string,       // ISO-8601, sliding 30 days (hard cap 90 days)
  "member": { "display_name": string, "stage": "learn"|"prepare"|"send", "locale": string, "seat_label": string } }
```

Example (HTTP 200):

```json
// request
{
  "code": "K7Q2-M9XD",
  "device_label": "iPhone 15"
}
// response
{
  "token": "BSpPdJm-4wgtUnecweYLMFV6n8TpDjNYfaLH7BE2W4A",
  "expires_at": "2027-01-11T13:27:21.999Z",
  "member": {
    "display_name": "Sofia Ejemplo",
    "stage": "prepare",
    "locale": "es",
    "seat_label": "Sofia Ejemplo"
  }
}
```

## `me`

Auth: bearer. Errors: 401.

Request:

```
{}
```

Response 200:

```
{ "member": { "display_name": string, "stage": "learn"|"prepare"|"send", "can_send": boolean,
              "locale": string, "seat_label": string, "access_rev": number } }
```

Example (HTTP 200):

```json
// request
{}
// response
{
  "member": {
    "display_name": "Sofia Ejemplo",
    "stage": "prepare",
    "can_send": false,
    "locale": "es",
    "seat_label": "Sofia Ejemplo",
    "access_rev": 1
  }
}
```

Example (HTTP 401):

```json
// request
{}
// response
{
  "error": "unauthorized"
}
```

## `signout`

Auth: bearer. Errors: 401. After it the token answers 401 everywhere..

Request:

```
{}
```

Response 200:

```
{ "ok": true }
```

Example (HTTP 200):

```json
// request
{}
// response
{
  "ok": true
}
```

## `today`

Auth: bearer. Errors: 401.

Request:

```
{}
```

Response 200:

```
{ "cards": [ { "kind": "welcome"|"answer_new"|"reply_waiting"|"post_to_read"|"lesson_next",
                "title_ref": string,          // display text: first name, question start or post start (<= 60 chars)
                "ref": string|null } ] }      // welcome: null; answer_new: question id; reply_waiting: prospect id;
                                              // post_to_read: seat post id; lesson_next: case_ref. At most 5 cards.
```

Example (HTTP 200):

```json
// request
{}
// response
{
  "cards": [
    {
      "kind": "answer_new",
      "title_ref": "¿Por qué este borrador no menciona el precio?",
      "ref": "00000000-0000-4000-8000-000000003394"
    },
    {
      "kind": "reply_waiting",
      "title_ref": "Marta",
      "ref": "00000000-0000-4000-8000-000000003345"
    },
    {
      "kind": "reply_waiting",
      "title_ref": "Daniel",
      "ref": "00000000-0000-4000-8000-000000003346"
    },
    {
      "kind": "post_to_read",
      "title_ref": "Why we answer every comment within a day, and what it change",
      "ref": "00000000-0000-4000-8000-000000003843"
    },
    {
      "kind": "lesson_next",
      "title_ref": "Elena",
      "ref": "00000000-0000-4000-8000-000000003591"
    }
  ]
}
```

## `threads`

Auth: bearer. Errors: 401, 422 invalid (bad filter or cursor).

Request:

```
{ "filter"?: "all"|"waiting",   // default "all"; waiting = their message is the last one
  "cursor"?: string }            // next_cursor from the previous page
```

Response 200:

```
{ "rows": [ { "prospect_id": string, "name": string, "company": string|null, "headline": string|null,
               "last_at": string, "last_direction": "inbound"|"outbound", "waiting": boolean,
               "suggestion_status": null|"submitted"|"approved"|"changed"|"dismissed"|"superseded" } ],
  "next_cursor": string|null }   // 30 rows per page, newest first
```

Example (HTTP 200):

```json
// request
{
  "filter": "waiting"
}
// response
{
  "rows": [
    {
      "prospect_id": "00000000-0000-4000-8000-000000003347",
      "name": "Kofi Prueba",
      "company": "Ejemplo Growth Partners",
      "headline": "Managing Director, Ejemplo Growth Partners",
      "last_at": "2026-12-12T07:27:21.999Z",
      "last_direction": "inbound",
      "waiting": true,
      "suggestion_status": null
    },
    {
      "prospect_id": "00000000-0000-4000-8000-000000003346",
      "name": "Daniel Ejemplar",
      "company": "Pixel Ficticio",
      "headline": "Co-founder, Pixel Ficticio",
      "last_at": "2026-12-11T17:27:21.999Z",
      "last_direction": "inbound",
      "waiting": true,
      "suggestion_status": null
    },
    {
      "prospect_id": "00000000-0000-4000-8000-000000003345",
      "name": "Marta Inventada",
      "company": "Estudio Ficticio",
      "headline": "Founder, Estudio Ficticio (brand design for SaaS)",
      "last_at": "2026-12-11T10:27:21.999Z",
      "last_direction": "inbound",
      "waiting": true,
      "suggestion_status": "submitted"
    }
  ],
  "next_cursor": null
}
```

## `thread`

Auth: bearer. Errors: 401, 404 not_found (unknown id or outside the member's seat: identical), 422 invalid (not a uuid).

Request:

```
{ "prospect_id": string }   // uuid
```

Response 200:

```
{ "prospect": { "id": string, "name": string, "company": string|null, "headline": string|null, "linkedin_url": string|null },
  "messages": [ { "id": string, "direction": "inbound"|"outbound", "text": string, "at": string,
                  "kind": "message"|"reaction"|"invite_note" } ],          // sent/received only, oldest first, max 200
  "draft": null | { "message_id": string, "text": string, "base_hash": string, "has_scan": boolean },
  "suggestion": null | { "id": string, "message_id": string, "status": string, "suggested_text": string,
                         "note": string|null, "final_text": string|null, "created_at": string, "decided_at": string|null },
  "questions": [ { "id": string, "question": string, "status": "open"|"answered", "answer": string|null,
                   "answered_at": string|null, "created_at": string } ] }
```

Example (HTTP 200):

```json
// request
{
  "prospect_id": "00000000-0000-4000-8000-000000003345"
}
// response
{
  "prospect": {
    "id": "00000000-0000-4000-8000-000000003345",
    "name": "Marta Inventada",
    "company": "Estudio Ficticio",
    "headline": "Founder, Estudio Ficticio (brand design for SaaS)",
    "linkedin_url": "https://www.linkedin.com/in/marta-inventada-example"
  },
  "messages": [
    {
      "id": "00000000-0000-4000-8000-000000003584",
      "direction": "outbound",
      "text": "Hi Marta, thanks for connecting. How are you finding new clients for the studio these days?",
      "at": "2026-12-06T13:27:21.999Z",
      "kind": "message"
    },
    {
      "id": "00000000-0000-4000-8000-000000003585",
      "direction": "inbound",
      "text": "Mostly referrals to be honest. LinkedIn is on my list but I never get to it.",
      "at": "2026-12-11T10:27:21.999Z",
      "kind": "message"
    }
  ],
  "draft": {
    "message_id": "00000000-0000-4000-8000-000000003361",
    "text": "Makes sense. Referrals are great until they slow down. What kind of clients do you want more of?",
    "base_hash": "e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1",
    "has_scan": false
  },
  "suggestion": {
    "id": "00000000-0000-4000-8000-000000003377",
    "message_id": "00000000-0000-4000-8000-000000003361",
    "status": "submitted",
    "suggested_text": "Referrals are the best kind haha. Do u get enough of them or would u like another way in?",
    "note": "Más corto y con una pregunta abierta.",
    "final_text": null,
    "created_at": "2026-12-12T12:27:21.999Z",
    "decided_at": null
  },
  "questions": []
}
```

## `suggest`

Auth: bearer. Errors: 401, 403 forbidden_stage (stage learn), 404 not_found, 409 draft_changed (draft text or conversation moved: reload the thread), 422 invalid.

Request:

```
{ "message_id": string,   // draft.message_id from thread
  "base_hash": string,    // draft.base_hash from thread (32 hex)
  "text": string,         // 1..8000 chars
  "note"?: string }       // at most 2000 chars
```

Response 200:

```
{ "suggestion": { "id": string, "message_id": string, "status": "submitted", "suggested_text": string,
                   "note": string|null, "created_at": string } }
```

Example (HTTP 200):

```json
// request
{
  "message_id": "00000000-0000-4000-8000-000000003362",
  "base_hash": "e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2",
  "text": "Good question. It depends on what you need. What would you fix first?",
  "note": "Sin precio, pregunta abierta."
}
// response
{
  "suggestion": {
    "id": "00000000-0000-4000-8000-000000001001",
    "message_id": "00000000-0000-4000-8000-000000003362",
    "status": "submitted",
    "suggested_text": "Good question. It depends on what you need. What would you fix first?",
    "note": "Sin precio, pregunta abierta.",
    "created_at": "2026-12-12T13:27:21.999Z"
  }
}
```

## `send`

Auth: bearer. Errors: 401, 403 forbidden_stage (not stage send), 403 send_locked (can_send false), 403 daily_cap, 403 owner_only (draft carries a scan), 403 not_simple with {"error":"not_simple","class":"price"|"booking"|"complaint"|"referral"|"scan"|"other"} (the judge reads her outgoing text, their last message and the thread; the SQL commit also refuses any verdict but exactly simple), 404 not_found, 409 draft_changed, 422 invalid, 503 helper_unavailable (the judge did not answer: nothing sent).

Request:

```
{ "message_id": string, "base_hash": string, "text": string }   // text 1..8000
```

Response 200:

```
{ "sent_queued": true }   // approved through the seat; the seat's own sender sends it
```

Example (HTTP 200):

```json
// request
{
  "message_id": "00000000-0000-4000-8000-000000003361",
  "base_hash": "e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1e1",
  "text": "Referrals are the best kind haha. Do u get enough of them or would u like another way in?"
}
// response
{
  "sent_queued": true
}
```

Example (HTTP 403):

```json
// request
{
  "message_id": "00000000-0000-4000-8000-000000003362",
  "base_hash": "e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2e2",
  "text": "Good question. What would you fix first?"
}
// response
{
  "error": "not_simple",
  "class": "price"
}
```

## `posts`

Auth: bearer. Errors: 401.

Request:

```
{}
```

Response 200:

```
{ "seat_posts": [ { "id": string, "text": string, "status": string, "scheduled_at": string|null, "posted_at": string|null,
                    "my_note": null | { "id": string, "verdict": "ok"|"typo"|"unclear"|"claim", "note": string|null, "created_at": string } } ],
  "content_drafts": [ { "id": string, "title": string|null, "text": string|null, "format": string|null, "planned_for": string|null,
                        "my_note": null | { ...same as above } } ] }
```

Example (HTTP 200):

```json
// request
{}
// response
{
  "seat_posts": [
    {
      "id": "00000000-0000-4000-8000-000000003844",
      "text": "A short checklist for your LinkedIn profile before you start posting.",
      "status": "scheduled",
      "scheduled_at": "2026-12-15T13:27:21.999Z",
      "posted_at": null,
      "my_note": null
    },
    {
      "id": "00000000-0000-4000-8000-000000003843",
      "text": "Why we answer every comment within a day, and what it changed for our conversations.",
      "status": "scheduled",
      "scheduled_at": "2026-12-13T13:27:21.999Z",
      "posted_at": null,
      "my_note": null
    },
    {
      "id": "00000000-0000-4000-8000-000000003841",
      "text": "Most agency owners I talk to say the same thing. Referrals slow down right when you hire. Here is what we changed.",
      "status": "posted",
      "scheduled_at": "2026-12-09T13:27:21.999Z",
      "posted_at": "2026-12-09T13:27:21.999Z",
      "my_note": null
    },
    {
      "id": "00000000-0000-4000-8000-000000003842",
      "text": "Three things I check before writing a single LinkedIn post for an agency owner.",
      "status": "posted",
      "scheduled_at": "2026-12-06T13:27:21.999Z",
      "posted_at": "2026-12-06T13:27:21.999Z",
      "my_note": null
    }
  ],
  "content_drafts": [
    {
      "id": "00000000-0000-4000-8000-000000003857",
      "title": "Why referrals stall",
      "text": "Referrals feel free until they stop. Most agencies notice only when the pipeline is already empty.",
      "format": "text",
      "planned_for": "2026-12-14T13:27:21.999Z",
      "my_note": null
    },
    {
      "id": "00000000-0000-4000-8000-000000003858",
      "title": "The three-message rule",
      "text": "One idea per message. Three messages at most. Then wait for them.",
      "format": "text",
      "planned_for": "2026-12-16T13:27:21.999Z",
      "my_note": null
    },
    {
      "id": "00000000-0000-4000-8000-000000003859",
      "title": "A good first reply",
      "text": "Thank them, answer what they asked, ask one question about their work. That is the whole job.",
      "format": "carousel",
      "planned_for": null,
      "my_note": null
    }
  ]
}
```

## `post-note`

Auth: bearer. Errors: 401, 404 not_found, 422 invalid.

Request:

```
{ "target_kind": "seat_post"|"content_draft", "target_ref": string,   // uuid from posts
  "verdict": "ok"|"typo"|"unclear"|"claim", "note"?: string }                 // note at most 2000
```

Response 200:

```
{ "note": { "id": string, "target_kind": string, "target_ref": string, "verdict": string, "note": string|null, "created_at": string } }
```

Example (HTTP 200):

```json
// request
{
  "target_kind": "seat_post",
  "target_ref": "00000000-0000-4000-8000-000000003843",
  "verdict": "typo",
  "note": "Falta una coma en la segunda línea."
}
// response
{
  "note": {
    "id": "00000000-0000-4000-8000-000000001002",
    "target_kind": "seat_post",
    "target_ref": "00000000-0000-4000-8000-000000003843",
    "verdict": "typo",
    "note": "Falta una coma en la segunda línea.",
    "created_at": "2026-12-12T13:27:21.999Z"
  }
}
```

## `learn`

Auth: bearer. Errors: 401.

Request:

```
{}
```

Response 200:

```
{ "progress": [ { "module_key": string, "done_at": string } ],
  "cases": [ { "case_ref": string, "prospect_first_name": string, "company": string|null, "inbound_text": string,
               "at": string, "context": [ <message, as in thread> ], "guessed": boolean } ] }   // newest 20; the real reply is NOT here
```

Example (HTTP 200):

```json
// request
{}
// response
{
  "progress": [],
  "cases": [
    {
      "case_ref": "00000000-0000-4000-8000-000000003591",
      "prospect_first_name": "Elena",
      "company": "Muestra Creative",
      "inbound_text": "Yes! Small team of six now. Why do you ask?",
      "at": "2026-12-04T13:27:21.999Z",
      "context": [
        {
          "id": "00000000-0000-4000-8000-000000003590",
          "direction": "outbound",
          "text": "Hi Elena, thanks for connecting. Are you still running the agency from Lisbon?",
          "at": "2026-12-03T13:27:21.999Z",
          "kind": "message"
        }
      ],
      "guessed": false
    },
    {
      "case_ref": "00000000-0000-4000-8000-000000003593",
      "prospect_first_name": "Tom",
      "company": "Ficticio Studio",
      "inbound_text": "Busy but good. We just hired two designers.",
      "at": "2026-12-01T13:27:21.999Z",
      "context": [
        {
          "id": "00000000-0000-4000-8000-000000003592",
          "direction": "outbound",
          "text": "Hi Tom, thanks for connecting. How is the new studio going?",
          "at": "2026-11-30T13:27:21.999Z",
          "kind": "message"
        }
      ],
      "guessed": false
    },
    {
      "case_ref": "00000000-0000-4000-8000-000000003596",
      "prospect_first_name": "Ines",
      "company": "Ejemplo Content Co",
      "inbound_text": "Mostly B2B SaaS. We do content and paid social.",
      "at": "2026-11-28T13:27:21.999Z",
      "context": [
        {
          "id": "00000000-0000-4000-8000-000000003595",
          "direction": "outbound",
          "text": "Hi Ines, thanks for connecting. What kind of agencies do you work with?",
          "at": "2026-11-27T13:27:21.999Z",
          "kind": "message"
        }
      ],
      "guessed": false
    }
  ]
}
```

## `learn-guess`

Auth: bearer. Errors: 401, 404 not_found, 422 invalid, 429 rate_limited (30 model calls per hour, reserved before the call; a failed call gives verdict null, never 503).

Request:

```
{ "case_ref": string, "guess": string }   // guess 1..2000
```

Response 200:

```
{ "actual_reply_text": string|null, "verdict": "same"|"close"|"different"|null }   // null when the judge did not answer;
                                                                                      // a second guess keeps the first one
```

Example (HTTP 200):

```json
// request
{
  "case_ref": "00000000-0000-4000-8000-000000003591",
  "guess": "Thanks Elena! How do you find most of your clients?"
}
// response
{
  "actual_reply_text": "We work with agency owners on LinkedIn. Curious how u get most of your clients today?",
  "verdict": "close"
}
```

## `learn-progress`

Auth: bearer. Errors: 401, 422 invalid.

Request:

```
{ "module_key": string }   // ^[a-z0-9][a-z0-9_.-]{0,63}$
```

Response 200:

```
{ "ok": true }
```

Example (HTTP 200):

```json
// request
{
  "module_key": "m1"
}
// response
{
  "ok": true
}
```

## `ask`

Auth: bearer. Errors: 401, 404 not_found, 422 invalid, 429 rate_limited (10 questions per hour, counted before the owner is rung). A uuid context_ref is stored lowercase.

Request:

```
{ "context_kind": "thread"|"draft"|"seat_post"|"content_draft"|"lesson"|"general",
  "context_ref"?: string,   // the id of what she is looking at (lesson: module key; general: omit)
  "question": string,       // 1..2000
  "audio_b64"?: string }    // accepted (body cap 4 MB) but not stored in this build
```

Response 200:

```
{ "question": { "id": string, "context_kind": string, "context_ref": string|null, "question": string,
                 "status": "open", "created_at": string } }   // the server builds the context snapshot; a client one is ignored
```

Example (HTTP 200):

```json
// request
{
  "context_kind": "thread",
  "context_ref": "00000000-0000-4000-8000-000000003347",
  "question": "¿Le ofrezco el audit o primero le pregunto más?"
}
// response
{
  "question": {
    "id": "00000000-0000-4000-8000-000000001003",
    "context_kind": "thread",
    "context_ref": "00000000-0000-4000-8000-000000003347",
    "question": "¿Le ofrezco el audit o primero le pregunto más?",
    "status": "open",
    "created_at": "2026-12-12T13:27:21.999Z"
  }
}
```

## `questions`

Auth: bearer. Errors: 401.

Request:

```
{}
```

Response 200:

```
{ "questions": [ { "id": string, "context_kind": string, "context_ref": string|null, "question": string,
                  "status": "open"|"answered", "answer": string|null, "answered_at": string|null,
                  "read_at": string|null, "created_at": string } ],                 // hers, newest 50
  "saved_answers": [ { "id": string, "question": string, "answer": string, "answered_at": string } ] }   // the owner's saved ones
```

Example (HTTP 200):

```json
// request
{}
// response
{
  "questions": [
    {
      "id": "00000000-0000-4000-8000-000000001003",
      "context_kind": "thread",
      "context_ref": "00000000-0000-4000-8000-000000003347",
      "question": "¿Le ofrezco el audit o primero le pregunto más?",
      "status": "open",
      "answer": null,
      "answered_at": null,
      "read_at": null,
      "created_at": "2026-12-12T13:27:21.999Z"
    },
    {
      "id": "00000000-0000-4000-8000-000000003393",
      "context_kind": "thread",
      "context_ref": "00000000-0000-4000-8000-000000003347",
      "question": "¿Le pregunto a Kofi qué tipo de clientes quiere o le ofrezco el audit?",
      "status": "open",
      "answer": null,
      "answered_at": null,
      "read_at": null,
      "created_at": "2026-12-12T12:27:21.999Z"
    },
    {
      "id": "00000000-0000-4000-8000-000000003394",
      "context_kind": "draft",
      "context_ref": "00000000-0000-4000-8000-000000003362",
      "question": "¿Por qué este borrador no menciona el precio?",
      "status": "answered",
      "answer": "Porque el precio lo hablamos en la llamada. Si alguien pregunta por precio, pasámelo con Preguntar.",
      "answered_at": "2026-12-12T12:57:21.999Z",
      "read_at": null,
      "created_at": "2026-12-12T08:27:21.999Z"
    },
    {
      "id": "00000000-0000-4000-8000-000000003395",
      "context_kind": "general",
      "context_ref": null,
      "question": "¿Qué hago si alguien responde solo con un emoji?",
      "status": "answered",
      "answer": "Un emoji es una respuesta. Prepará un borrador corto y amable, siempre.",
      "answered_at": "2026-12-10T13:27:21.999Z",
      "read_at": "2026-12-10T13:27:21.999Z",
      "created_at": "2026-12-09T13:27:21.999Z"
    }
  ],
  "saved_answers": [
    {
      "id": "00000000-0000-4000-8000-000000003395",
      "question": "¿Qué hago si alguien responde solo con un emoji?",
      "answer": "Un emoji es una respuesta. Prepará un borrador corto y amable, siempre.",
      "answered_at": "2026-12-10T13:27:21.999Z"
    }
  ]
}
```

## `question-read`

Auth: bearer. Errors: 401, 404 not_found, 422 invalid.

Request:

```
{ "question_id": string }
```

Response 200:

```
{ "ok": true }
```

Example (HTTP 200):

```json
// request
{
  "question_id": "00000000-0000-4000-8000-000000003394"
}
// response
{
  "ok": true
}
```

## `help`

Auth: bearer. Errors: 401, 404 not_found, 422 invalid, 429 rate_limited (30 per hour, reserved before the model call), 503 helper_unavailable.

Request:

```
{ "context_kind": "thread"|"draft"|"seat_post"|"content_draft"|"lesson"|"general",
  "context_ref"?: string,
  "message": string,                                             // 1..4000
  "history"?: [ { "role": "user"|"assistant", "text": string } ] }   // at most 6 turns, each <= 4000
```

Response 200:

```
{ "reply": string }   // plain text in Spanish, no markdown or code fences; a draft message is English, on its own lines after a "Borrador:" line
```

Example (HTTP 200):

```json
// request
{
  "context_kind": "thread",
  "context_ref": "00000000-0000-4000-8000-000000003345",
  "message": "¿Qué le contesto?",
  "history": []
}
// response
{
  "reply": "Buena pregunta. En esta conversación la persona todavía no aceptó ninguna oferta, así que no mandes el audit. Hacele una pregunta simple sobre su trabajo para que siga hablando.\n\nBorrador:\nMakes sense. What kind of clients would you like more of this year?\n\nSi pregunta por precio, una llamada o un informe, usá el botón Preguntar."
}
```
