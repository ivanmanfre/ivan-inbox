import { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest'

const migration = readFileSync('db/20261221_booking_card_settle.sql', 'utf8')
const A = '00000000-0000-4000-8000-00000000000a'
const B = '00000000-0000-4000-8000-00000000000b'
type Row = { context: Record<string, any>; approved_at: Date | null; sent_at: Date | null; send_blocked_reason: string | null; body: string }
let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.ops_drafts (id uuid primary key, kind text, body text, context jsonb,
      approved_at timestamptz, sent_at timestamptz, send_blocked_reason text, created_at timestamptz default '2026-11-05T10:00:00Z');
    CREATE TABLE public.outreach_messages (id uuid primary key, prospect_id uuid, direction text, message_text text,
      is_reaction boolean, sent_at timestamptz, created_at timestamptz);
    GRANT SELECT, UPDATE ON public.ops_drafts TO authenticated, service_role;
    CREATE TABLE public.booking_attributions (meeting_id text primary key, prospect_id uuid, booked_at timestamptz,
      meeting_start timestamptz, meeting_outcome text);
    CREATE TABLE public.booking_sync_log (event_id text, prospect_id uuid, dry_run boolean default false, action text, detail jsonb);
    GRANT SELECT ON public.outreach_messages, public.booking_attributions, public.booking_sync_log TO service_role;
    CREATE FUNCTION public.inbox_booking_card_inflight(c jsonb) RETURNS boolean LANGUAGE sql AS $$ SELECT coalesce(c->>'test_inflight','') = 'yes' $$;
    CREATE FUNCTION public.booking_ingest_event(p jsonb) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN
      INSERT INTO booking_attributions VALUES (p->>'event_id', (p->>'prospect_id')::uuid, (p->>'booked_at')::timestamptz, (p->>'start_at')::timestamptz, 'SCHEDULED');
      RETURN jsonb_build_object('ok', true, 'meeting_id', p->>'event_id'); END $$;
  `)
  await db.exec(readFileSync('db/216_ops_task_mark_booked.sql', 'utf8'))
  await db.exec(migration)
  await db.exec(migration)
}, 30_000)
afterAll(() => db.close())
beforeEach(async () => { await db.exec('RESET ROLE; DELETE FROM ops_drafts; DELETE FROM outreach_messages; DELETE FROM booking_attributions; DELETE FROM booking_sync_log; SET ROLE service_role') })

const add = async (context: Record<string, unknown>, blocked: string | null = null, sent: string | null = null) => {
  await db.exec('RESET ROLE')
  await db.query("INSERT INTO ops_drafts VALUES ($1, 'task', 'Book the call', $2, $3, $3, $4)", [A, context, sent, blocked])
  await db.exec('SET ROLE service_role')
}
const run = async (outcome: string | null, until: string | null = null, last: string | null = null, call: string | null = null) =>
  (await db.query<{ r: { ok: boolean; error?: string } }>("SELECT booking_card_settle($1, $2, 'their words', $4, $5, $3) r", [A, outcome, until, last, call])).rows[0].r
const row = async () => (await db.query<Row>('SELECT * FROM ops_drafts WHERE id = $1', [A])).rows[0]

it.each(['booked', 'handed_off', 'passed', 'later'])('%s closes an open card and keeps the rest of it', async kind => {
  await add({ action: 'book_link', prospect_name: 'Ada', dedupe_key: 'book_link:p1' })
  expect(await run(kind, kind === 'later' ? '2027-01-07' : null)).toMatchObject({ ok: true })
  const r = await row()
  expect(r.sent_at).not.toBeNull()
  expect(r.approved_at).toEqual(r.sent_at)
  expect(r.body).toBe('Book the call')
  expect(r.context).toMatchObject({ prospect_name: 'Ada', dedupe_key: 'book_link:p1', booking_outcome: { kind, quote: 'their words' } })
  expect(r.context.booking_outcome.until).toBe(kind === 'later' ? '2027-01-07' : undefined)
  expect(await run('passed')).toEqual({ ok: false, error: 'already settled' })
})

it('open leaves the card open, and it can be settled afterwards', async () => {
  await add({ action: 'book_link' })
  expect((await run('open')).ok).toBe(true)
  expect(await row()).toMatchObject({ sent_at: null, approved_at: null, context: { booking_outcome: { kind: 'open' } } })
  expect((await run('booked')).ok).toBe(true)
  expect((await row()).context.booking_outcome.kind).toBe('booked')
})

it('a card already done or removed gets its outcome and keeps its own state', async () => {
  await add({ action: 'book_link' }, null, '2026-11-09T10:00:00Z')
  expect((await run('passed')).ok).toBe(true)
  expect((await row()).sent_at?.toISOString()).toBe('2026-11-09T10:00:00.000Z')
  await db.exec('RESET ROLE; DELETE FROM ops_drafts')
  await add({ action: 'book_link' }, 'discarded_by_operator')
  expect((await run('booked')).ok).toBe(true)
  expect(await row()).toMatchObject({ sent_at: null, approved_at: null, send_blocked_reason: 'discarded_by_operator' })
})

it('refuses an unknown outcome, a stray day, an ordinary task and a call being booked right now', async () => {
  await add({ action: 'book_link' })
  expect((await run(null)).ok).toBe(false)
  expect((await run('done')).ok).toBe(false)
  expect((await run('passed', '2027-01-07')).ok).toBe(false)
  expect((await row()).context.booking_outcome).toBeUndefined()
  await db.exec('RESET ROLE; DELETE FROM ops_drafts')
  await add({})
  expect((await run('passed')).error).toBe('not a booking card')
  await db.exec('RESET ROLE; DELETE FROM ops_drafts')
  await add({ action: 'book_link', test_inflight: 'yes' })
  expect((await run('passed')).error).toBe('being booked right now')
  expect((await row()).sent_at).toBeNull()
})

it('saves nothing when a newer message arrived after the read', async () => {
  const [seen, newer, draft, react] = ['1', '2', '3', '4'].map(n => `00000000-0000-4000-8000-00000000000${n}`)
  await add({ action: 'book_link', prospect_id: B })
  const say = async (id: string, direction: string, text: string, sent: string | null, created: string, reaction = false) => {
    await db.exec('RESET ROLE')
    await db.query('INSERT INTO outreach_messages VALUES ($1, $2, $3, $4, $5, $6, $7)', [id, B, direction, text, reaction, sent, created])
    await db.exec('SET ROLE service_role')
  }
  await say(seen, 'inbound', 'Not for us', '2026-11-06T10:00:00Z', '2026-11-06T10:00:00Z')
  await say(newer, 'inbound', 'Actually, January works', '2026-11-07T10:00:00Z', '2026-11-07T10:00:00Z')
  expect(await run('passed', null, seen)).toEqual({ ok: false, error: 'thread changed' })
  expect(await run('passed')).toEqual({ ok: false, error: 'thread changed' })
  expect(await row()).toMatchObject({ sent_at: null, context: { prospect_id: B } })
  expect((await row()).context.booking_outcome).toBeUndefined()
  // An unsent draft and a reaction are not a newer message.
  await say(draft, 'outbound', 'Draft', null, '2026-11-08T10:00:00Z')
  await say(react, 'inbound', '👍', '2026-11-08T10:00:00Z', '2026-11-08T10:00:00Z', true)
  expect((await run('later', '2027-01-07', newer)).ok).toBe(true)
})

it('leaves a card alone while its sent invite is not recorded yet, and takes it once that is done', async () => {
  await add({ action: 'book_link', invite_sent: { calendar_event_id: 'x' } })
  for (const kind of ['passed', 'later', 'booked', 'open']) expect((await run(kind)).error).toBe('being booked right now')
  expect(await row()).toMatchObject({ sent_at: null, context: { invite_sent: { calendar_event_id: 'x' } } })
  await db.exec('RESET ROLE; DELETE FROM ops_drafts')
  await add({ action: 'book_link', client_id: 'swishdm', invite_sent: {}, booked_start_at: '2026-11-12T15:00:00Z' }, null, '2026-11-09T10:00:00Z')
  expect((await run('booked', null, null, '2026-11-12T15:00:00Z')).ok).toBe(true)
})

it('saves nothing when a call was booked or canceled after the read', async () => {
  const call = '2026-11-12T15:00:00Z'
  const book = async (id: string, start: string, booked: string, outcome: string | null = 'SCHEDULED') => {
    await db.exec('RESET ROLE')
    await db.query('INSERT INTO booking_attributions VALUES ($1, $2, $3, $4, $5)', [id, B, booked, start, outcome])
    await db.exec('SET ROLE service_role')
  }
  await add({ action: 'book_link', prospect_id: B })
  // An older call and one already canceled are not this card's booking.
  await book('old', '2026-11-04T15:00:00Z', '2026-11-03T15:00:00Z')
  await book('gone', call, '2026-11-06T15:00:00Z', 'CANCELLED')
  expect((await run('booked', null, null, call)).error).toBe('booking changed')
  await book('real', call, '2026-11-07T15:00:00Z')
  expect((await run('passed')).error).toBe('booking changed')
  expect((await row()).context.booking_outcome).toBeUndefined()
  expect((await run('booked', null, null, call)).ok).toBe(true)
})

const CALL = '2026-11-12T15:00:00Z'
const MOVED = '2026-11-19T15:00:00Z'
const meeting = async (id: string, start: string, outcome = 'SCHEDULED', who: string | null = B, booked = '2026-11-06T15:00:00Z') => {
  await db.exec('RESET ROLE')
  await db.query('INSERT INTO booking_attributions VALUES ($1, $2, $3, $4, $5)', [id, who, booked, start, outcome])
  await db.exec('SET ROLE service_role')
}
// As db/214 writes it: the result names the row, except for a cancellation of an event it never saw.
const logged = async (event: string, action = 'cancelled', row: string | null = event, dry = false) => {
  await db.exec('RESET ROLE')
  await db.query('INSERT INTO booking_sync_log VALUES ($1, $2, $3, $4, $5)', [event, B, dry, action, { result: { action, ...(row && { meeting_id: row }) } }])
  await db.exec('SET ROLE service_role')
}
const receipt = (client_id: string, id?: string, at = CALL) =>
  ({ action: 'book_link', client_id, prospect_id: B, booked_start_at: at, booked: { ok: true, ...(id && { meeting_id: id }) } })
const done = '2026-11-06T15:00:00Z'
const call = async () => (await db.query<{ c: string | null }>('SELECT booking_card_call(d) c FROM ops_drafts d WHERE id = $1', [A])).rows[0].c

// Canceling clears the row's prospect, and a RISE receipt can carry the provider's id while the row has another one.
it.each([
  ['a RISE receipt that names the row', 'risedtc', 'm1', null],
  ['a RISE receipt with another id', 'risedtc', 'provider', null],
  ['a SwishDM receipt that names the row', 'swishdm', 'm1', null],
  ['a SwishDM receipt with no id', 'swishdm', undefined, B],
])('a canceled call is gone and cannot be booked again from words, for %s', async (_, client, id, who) => {
  await add(receipt(client, id), null, done)
  await meeting('m1', CALL, 'CANCELLED', who)
  expect(await call()).toBe('gone')
  for (const seen of [CALL, null]) expect((await run('booked', null, null, seen)).error).toBe('booking changed')
  expect((await run('booked', null, null, 'gone')).error).toBe('that call is gone')
  expect((await row()).context.booking_outcome).toBeUndefined()
  expect((await run('open', null, null, 'gone')).ok).toBe(true)
  // A new call after the canceled one is this card's call.
  await meeting('m2', MOVED, 'SCHEDULED', B, '2026-11-08T15:00:00Z')
  expect((await run('booked', null, null, MOVED)).ok).toBe(true)
})

it('a canceled call without a receipt is still found through the sync log', async () => {
  await add({ action: 'book_link', client_id: 'risedtc', prospect_id: B })
  await meeting('m1', CALL, 'CANCELED', null)
  expect(await call()).toBeNull()
  await logged('m1')
  expect(await call()).toBe('gone')
})

it('a cancellation that came in under another id is still this call, and a trial entry is not', async () => {
  await add({ action: 'book_link', client_id: 'risedtc', prospect_id: B })
  await meeting('m1', CALL, 'CANCELED', null)
  await logged('cancel-mail-1', 'cancelled_by_time', 'm1', true)
  expect(await call()).toBeNull()
  await logged('cancel-mail-2', 'cancelled_by_time', 'm1')
  expect(await call()).toBe('gone')
  expect((await run('booked', null, null, null)).error).toBe('booking changed')
  expect((await run('booked', null, null, 'gone')).error).toBe('that call is gone')
})

it('a moved call without a person is found through the entry that names its row', async () => {
  await add(receipt('risedtc', 'provider'), null, done)
  await meeting('m1', MOVED, 'SCHEDULED', null)
  expect(await call()).toBe('gone')
  await logged('provider', 'same_meeting_other_source', 'm1')
  expect(await call()).toBe(MOVED)
})

it('a log entry never credits a call that belongs to someone else, or one it could not place', async () => {
  await add({ action: 'book_link', client_id: 'risedtc', prospect_id: B })
  await meeting('m1', CALL, 'SCHEDULED', '00000000-0000-4000-8000-00000000000c')
  await logged('m1', 'cancel_unknown_event', null)
  await logged('m1', 'inserted')
  expect(await call()).toBeNull()
  await meeting('m2', CALL, 'SCHEDULED', null)
  await logged('m2', 'cancel_unknown_event', null)
  await logged('m2', 'hand_entered_conflict_card')
  expect(await call()).toBeNull()
})

it('a SwishDM call that moved and was then canceled does not fall back to its first time', async () => {
  const swish = receipt('swishdm', '991')
  await add({ ...swish, booked: { ...swish.booked, calendar_event_id: 'tidycal:991' } }, null, done)
  await meeting('tidycal:991', MOVED)
  expect(await call()).toBe(MOVED)
  await db.exec("RESET ROLE; UPDATE booking_attributions SET meeting_outcome = 'CANCELED', prospect_id = null; SET ROLE service_role")
  expect(await call()).toBe('gone')
})

it('a moved call has its new time, whichever id the receipt carries', async () => {
  for (const id of ['m1', 'provider']) {
    await db.exec('RESET ROLE; DELETE FROM ops_drafts; DELETE FROM booking_attributions')
    await add(receipt('risedtc', id), null, done)
    await meeting('m1', MOVED)
    expect((await run('booked', null, null, CALL)).error).toBe('booking changed')
    expect((await run('booked', null, null, MOVED)).ok).toBe(true)
  }
})

it('a receipt with no row stands for Ivan and SwishDM, and another canceled call does not undo it', async () => {
  for (const [client, want] of [['ivan', CALL], ['swishdm', CALL], ['risedtc', 'gone']] as const) {
    await db.exec('RESET ROLE; DELETE FROM ops_drafts')
    await add(receipt(client, undefined, '2026-11-12T16:00:00+01:00'), null, done)
    expect(await call()).toBe(want)
  }
  await db.exec('RESET ROLE; DELETE FROM ops_drafts')
  await add(receipt('ivan'), null, done)
  await meeting('m0', '2026-11-10T15:00:00Z', 'CANCELLED')
  expect(await call()).toBe(CALL)
})

it.each(['', 'soon', '2026-13-40', 'now', 'infinity', '2026-11-12', '2026-11-12T15:00:00'])('an unreadable call time (%j) stops only its own card', async bad => {
  await add({ action: 'book_link', client_id: 'ivan', booked_start_at: bad })
  await db.exec('RESET ROLE')
  await db.query("INSERT INTO ops_drafts VALUES ($1, 'task', 'x', $2)", [B, { action: 'book_link', client_id: 'ivan', booked_start_at: CALL }])
  await db.exec('SET ROLE service_role')
  const all = await db.query<{ c: string | null }>('SELECT booking_card_call(d) c FROM ops_drafts d ORDER BY id')
  expect(all.rows.map(x => x.c)).toEqual(['unreadable', CALL])
  for (const kind of ['booked', 'passed', 'open']) expect((await run(kind, null, null, 'unreadable')).error).toBe('unreadable call time')
  expect((await row()).context.booking_outcome).toBeUndefined()
})

it('Booked by hand locks the card, and only one of the two can close it', async () => {
  const def = async () => (await db.query<{ f: string }>("SELECT pg_get_functiondef('ops_task_mark_booked(uuid,timestamptz)'::regprocedure) f")).rows[0].f
  expect((await def()).match(/for update/g)).toHaveLength(1)
  const start = new Date(Date.now() + 864e5).toISOString()
  const hand = async () => (await db.query<{ r: { ok: boolean; error?: string } }>('SELECT ops_task_mark_booked($1, $2) r', [A, start])).rows[0].r
  await add({ action: 'book_link', prospect_id: B })
  expect((await hand()).ok).toBe(true)
  expect((await run('passed')).error).toBe('booking changed')
  await db.exec('RESET ROLE; DELETE FROM ops_drafts; DELETE FROM booking_attributions')
  await add({ action: 'book_link', prospect_id: B })
  expect((await run('passed')).ok).toBe(true)
  expect((await hand()).error).toBe('This task is already closed.')
  expect((await db.query('SELECT * FROM booking_attributions')).rows).toEqual([])
  // A card that was approved but never closed is closed too, so a late Booked cannot land on it.
  await db.exec('RESET ROLE; DELETE FROM ops_drafts')
  await add({ action: 'book_link', prospect_id: B })
  await db.exec("UPDATE ops_drafts SET approved_at = '2026-11-07T10:00:00Z'")
  expect((await run('passed')).ok).toBe(true)
  expect((await row()).approved_at?.toISOString()).toBe('2026-11-07T10:00:00.000Z')
  expect((await hand()).error).toBe('This task is already closed.')
  await db.exec('RESET ROLE')
  await db.exec(readFileSync('db/20261221_booking_card_settle_rollback.sql', 'utf8'))
  expect(await def()).not.toContain('for update')
  await db.exec(migration)
  await db.exec('SET ROLE service_role')
})

it.each(['anon', 'authenticated'])('%s cannot call it', async role => {
  await add({ action: 'book_link' })
  await db.exec(`SET ROLE ${role}`)
  await expect(run('passed')).rejects.toMatchObject({ code: '42501' })
})
