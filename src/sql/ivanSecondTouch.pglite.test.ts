import type { PGlite } from '@electric-sql/pglite'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { openDb } from './openTrackingSchema'

// db/314: second touch for the Ivan seat (reopen draft + second resource). All people and brands are invented.
const UP = readFileSync('db/314_ivan_second_touch.sql', 'utf8')
const DOWN = readFileSync('db/314_ivan_second_touch_rollback.sql', 'utf8')

const EXTRA = `
create table public.scans (company_slug text, prospect_token text, report_json jsonb, status text default 'complete');
create table public.swishdm_comparison_pages (token text, prospect_id uuid, brand text, url text, status text);
create table public.profile_view_log (prospect_id uuid, seat text, viewed_at timestamptz, captured_at timestamptz default now());
create table public.post_engagers (prospect_id uuid, first_seen_at timestamptz, last_seen_at timestamptz, engagement_type text, comment_text text, post_social_id text);
create table public.client_post_metrics (title text, post_url text, social_id text, captured_at timestamptz);
create table public.booking_attributions (meeting_id text not null, client_id text not null default 'risedtc', slug text, booked_at timestamptz, prospect_id uuid, verdict text not null default 'attributed');
-- live shapes this migration reads (message id is a uuid live; sent_at defaults to now() live)
alter table public.outreach_messages alter column id drop default;
alter table public.outreach_messages alter column id type uuid using gen_random_uuid();
alter table public.outreach_messages alter column id set default gen_random_uuid();
alter table public.outreach_messages alter column sent_at set default now();
alter table public.outreach_messages add column if not exists send_blocked_reason text, add column if not exists send_blocked_at timestamptz,
  add column if not exists approved_at timestamptz, add column if not exists discard_mode text;
alter table public.outreach_prospects add column if not exists reply_count int default 0, add column if not exists needs_manual_reply boolean default false,
  add column if not exists next_touch_after timestamptz, add column if not exists skip_reason text, add column if not exists skip_state text;
`
const DEFAULT_CFG = '{"reopen_min_days":3,"reopen_lookback_hours":24,"reopen_quiet_days":2,"reopen_ladder_window_days":2.5,"resource_min_days":14,"resource_max_days":45,"resource_quiet_days":5,"resource_ladder_window_days":4,"daily_cap_reopen":3,"daily_cap_resource":5,"max_attempts":3,"batch_limit":5,"card_ttl_days_reopen":2,"card_ttl_days_resource":3,"link_mode":"on_yes","icp_floor":7,"discard_pause_days":3650}'
const C = { ivan: '00000000-0000-0000-0000-00000000c001', risedtc: '00000000-0000-0000-0000-00000000c002', clientA: '00000000-0000-0000-0000-00000000c003', clientB: '00000000-0000-0000-0000-00000000c004' }
const M_REOPEN = 'ivan_scan_reopen_followup_v1'
const M_RES = 'ivan_second_resource_followup_v1'
const M_LINK = 'ivan_second_resource_link_v1'
const D = 86_400_000

let db: PGlite
let NOW = Date.now()
let n = 0
const ago = (days: number) => new Date(NOW - days * D).toISOString()
const uuid = (k: number) => `00000000-0000-0000-0000-${String(k).padStart(12, '0')}`

async function boot(withMigration = true) {
  const d = await openDb(6, EXTRA)
  await d.exec(`insert into outreach_campaigns values ('${C.ivan}', null, 'Ivan'), ('${C.risedtc}', 'risedtc', 'RISE'), ('${C.clientA}', 'client_a', 'A'), ('${C.clientB}', 'client_b', 'B')`)
  await d.exec(`create table public.cb_stub (prospect_id uuid, tenant text);
    drop function public.came_back_cards();
    create function public.came_back_cards() returns table(prospect_id uuid, tenant text) language sql as 'select prospect_id, tenant from public.cb_stub'`)
  if (withMigration) await d.exec(UP)
  return d
}
beforeAll(async () => { db = await boot() }, 120_000)
afterAll(async () => { await db?.close() })
beforeEach(async () => {
  NOW = Date.now()
  await db.exec(`truncate outreach_messages, outreach_prospects, scan_opens, scans, booking_attributions, cb_stub, ivan_second_touch_claims, ivan_second_resources cascade;
    delete from integration_config where key like 'ivan_%' or key = 'open_class_cutover_at';
    insert into integration_config(key, value) values ('ivan_scan_reopen_draft','off'), ('ivan_second_resource','off'), ('ivan_second_touch_config', '${DEFAULT_CFG}'), ('open_class_cutover_at', '2020-01-01T00:00:00Z');
    create or replace function public.came_back_cards() returns table(prospect_id uuid, tenant text) language sql as 'select prospect_id, tenant from public.cb_stub'`)
})

type MO = { dir?: 'in' | 'out'; ago?: number; createdAgo?: number; draft?: boolean; text?: string; model?: string | null; type?: string; reaction?: boolean;
  reason?: string; blockedAgo?: number; approved?: boolean; discard?: string; evidence?: unknown; sentAgo?: number }
async function msg(pid: string, o: MO = {}) {
  const dir = o.dir ?? 'out'
  const a = o.ago ?? 1
  const created = o.createdAgo ?? a
  const sent = dir === 'in' ? created : o.draft ? null : (o.sentAgo ?? a)
  const r = await db.query<{ id: string }>(`insert into outreach_messages(prospect_id, direction, channel, message_type, created_at, sent_at, message_text, ai_model, is_reaction,
      send_blocked_reason, send_blocked_at, approved_at, discard_mode, draft_evidence)
    values ($1, $2, 'linkedin', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) returning id`,
    [pid, dir === 'in' ? 'inbound' : 'outbound', o.type ?? 'dm', ago(created), sent === null ? null : ago(sent), o.text ?? 'hello', o.model ?? null, o.reaction ?? false,
      o.reason ?? null, o.blockedAgo === undefined ? null : ago(o.blockedAgo), o.approved ? ago(0.5) : null, o.discard ?? null, o.evidence ? JSON.stringify(o.evidence) : null])
  return r.rows[0].id
}
type PO = { closed?: boolean; camp?: keyof typeof C; scanAgo?: number; icp?: number; reply?: number; pre?: boolean | 'reaction'; buyer?: boolean; slug?: string; text?: string; stage?: string }
async function mk(o: PO = {}) {
  const id = uuid(++n)
  const slug = o.slug ?? `acme-${n}`
  const scanAgo = o.scanAgo ?? 20
  await db.query(`insert into outreach_prospects(id, campaign_id, name, company, icp_score, reply_count, stage) values ($1, $2, 'Pat Prospect', 'Acme Ltd', $3, $4, $5)`,
    [id, C[o.camp ?? 'ivan'], o.icp ?? 8, o.reply ?? (o.pre === false ? 0 : 1), o.stage ?? 'dm_sent'])
  if (o.pre !== false) await msg(id, { dir: 'in', ago: scanAgo + 10, reaction: o.pre === 'reaction', text: 'hi there' })
  await msg(id, { ago: scanAgo, text: o.text ?? `Made this for you: https://inboundonsteroids.com/scan/${slug}` })
  if (o.buyer !== false) await db.query(`insert into scans(company_slug, status, report_json) values ($1, 'complete', '{"content_system":{"audience":{"buyer_definition":"Buyers of widgets"}}}')`, [slug.toLowerCase()])
  // By default the live judge has closed the thread just after our link, so the scripted ladder owes no rung.
  if (o.closed !== false) await close(id, scanAgo - 0.01)
  return { id, slug: slug.toLowerCase() }
}
const close = (pid: string, atAgo: number, followUp = false) => db.query(`update outreach_prospects set enrichment_data = jsonb_build_object('followup_review', jsonb_build_object('verdict', jsonb_build_object('follow_up', $2::boolean), 'at', $3::text)) where id = $1`, [pid, followUp, ago(atAgo)])
async function open(slug: string, o: { ago?: number; cls?: string; eligible?: boolean; owner?: boolean; near?: boolean | null; asn?: number | null; org?: string | null } = {}) {
  const r = await db.query<{ id: number }>(`insert into scan_opens(company_slug, opened_at, is_owner, device_type, open_class, eligible, near_send, net_asn, net_org, class_reason, classified_at)
    values ($1, $2, $3, 'mobile', $4, $5, $6, $7, $8, 'test', now()) returning id`,
    [slug, ago(o.ago ?? 0.04), o.owner ?? false, o.cls ?? 'human', o.eligible ?? true, o.near ?? null, o.asn === undefined ? 25135 : o.asn, o.org === undefined ? 'Vodafone UK' : o.org])
  return r.rows[0].id
}
type CR = { kind: string; prospect_id: string; scan_slug: string; trigger_open_id: number | null; trigger_at: string; days_since_scan: string; eligible: boolean; blocked_by: string | null; detail: Record<string, unknown> }
async function cand(o: { kind?: string | null; asOfAgo?: number; ledger?: string; exclude?: string[] } = {}) {
  return (await db.query<CR>(`select * from ivan_second_touch_candidates($1::timestamptz, $2, $3::uuid[], $4)`,
    [ago(o.asOfAgo ?? 0), o.kind ?? null, `{${(o.exclude ?? []).join(',')}}`, o.ledger ?? 'live'])).rows
}
async function one(p: { id: string }, kind: string, o: Parameters<typeof cand>[0] = {}) {
  return (await cand({ ...o, kind })).find((r) => r.prospect_id === p.id)
}
const why = async (p: { id: string }, kind = 'second_resource', o: Parameters<typeof cand>[0] = {}) => (await one(p, kind, o))?.blocked_by
const setSw = (reopen: string | null, res: string | null) => db.exec(`delete from integration_config where key in ('ivan_scan_reopen_draft','ivan_second_resource');
  ${reopen ? `insert into integration_config(key, value) values ('ivan_scan_reopen_draft', '${reopen}');` : ''}
  ${res ? `insert into integration_config(key, value) values ('ivan_second_resource', '${res}');` : ''}`)
const setCfg = (patch: Record<string, unknown>) => db.query(`update integration_config set value = $1 where key = 'ivan_second_touch_config'`, [JSON.stringify({ ...JSON.parse(DEFAULT_CFG), ...patch })])
type Claim = { id: string; prospect_id: string; kind: string; scan_slug: string; open_id: number | null; days_since_scan: string; attempts: number }
const claim = async (kind: string, limit = 5, ledger = 'live') => (await db.query<Claim>(`select * from ivan_second_touch_claim($1, $2, $3, $4::timestamptz)`, [kind, limit, ledger, ago(0)])).rows
const reopenReady = (o: PO = {}) => mk({ scanAgo: 10, ...o }).then(async (p) => { await open(p.slug); return p })

describe('population and scope', () => {
  it('client campaigns never appear (RISE and two other clients)', async () => {
    const a = await mk({ camp: 'risedtc' }), b = await mk({ camp: 'clientA' }), c = await mk({ camp: 'clientB' }), d = await mk()
    const ids = (await cand()).map((r) => r.prospect_id)
    expect(ids).toContain(d.id)
    for (const x of [a, b, c]) expect(ids).not.toContain(x.id)
  })
  it('a prospect without an inboundonsteroids scan link is not in the population', async () => {
    const p = await mk({ text: 'no link here, see https://example.com/scan/zzz' })
    expect(await one(p, 'second_resource')).toBeUndefined()
  })
  it('the link is matched case-insensitively and the slug is lower-cased', async () => {
    const p = await mk({ slug: 'Acme-Mixed', text: 'HTTPS://InboundOnSteroids.com/scan/Acme-Mixed ok' })
    const r = await one(p, 'second_resource')
    expect(r).toMatchObject({ scan_slug: 'acme-mixed', eligible: true, blocked_by: null })
  })
  it('a link sent after p_as_of does not exist yet', async () => {
    const p = await mk({ scanAgo: 20 })
    expect(await one(p, 'second_resource', { asOfAgo: 21 })).toBeUndefined()
  })
  it('an unknown kind returns nothing', async () => {
    await mk()
    expect(await cand({ kind: 'nope' })).toEqual([])
  })
})

describe('blocked_by, one reason at a time', () => {
  it('eligible baseline', async () => {
    const p = await mk()
    expect(await one(p, 'second_resource')).toMatchObject({ eligible: true, blocked_by: null })
  })
  it('1 ambiguous_slug: the slug went to two prospects, any campaign', async () => {
    const a = await mk({ slug: 'shared-slug' }); await mk({ slug: 'shared-slug', camp: 'risedtc' })
    expect(await why(a)).toBe('ambiguous_slug')
  })
  it('2 already_claimed: unreleased claim, p_exclude, or a released claim at max_attempts', async () => {
    const a = await mk(), b = await mk(), c = await mk(), d = await mk()
    await db.query(`insert into ivan_second_touch_claims(prospect_id, ledger, kind, scan_slug, scan_sent_at, trigger_at) values ($1, 'live', 'second_resource', 's', now(), now())`, [a.id])
    expect(await why(a)).toBe('already_claimed')
    expect(await why(b, 'second_resource', { exclude: [b.id] })).toBe('already_claimed')
    await db.query(`insert into ivan_second_touch_claims(prospect_id, ledger, kind, scan_slug, scan_sent_at, trigger_at, attempts, released_at, status) values ($1, 'live', 'second_resource', 's', now(), now(), 3, now(), 'error')`, [c.id])
    expect(await why(c)).toBe('already_claimed')
    await db.query(`insert into ivan_second_touch_claims(prospect_id, ledger, kind, scan_slug, scan_sent_at, trigger_at, attempts, released_at, status) values ($1, 'live', 'second_resource', 's', now(), now(), 2, now(), 'error')`, [d.id])
    expect(await why(d)).toBeNull()
  })
  it('3 replied_after_scan: any inbound after the link, a reaction too', async () => {
    const a = await mk(), b = await mk(), c = await mk()
    await msg(a.id, { dir: 'in', ago: 5 })
    await msg(b.id, { dir: 'in', ago: 5, reaction: true })
    await msg(c.id, { dir: 'in', ago: 25 }) // before the link: fine
    expect(await why(a)).toBe('replied_after_scan')
    expect(await why(b)).toBe('replied_after_scan')
    expect(await why(c)).toBeNull()
  })
  it('4 booked: call_booked_at, or a booking_attributions row after the link', async () => {
    const a = await mk(), b = await mk(), c = await mk()
    await db.query(`update outreach_prospects set call_booked_at = $2 where id = $1`, [a.id, ago(2)])
    await db.query(`insert into booking_attributions(meeting_id, prospect_id, booked_at) values ('m1', $1, $2), ('m2', $3, $4)`, [b.id, ago(3), c.id, ago(40)])
    expect(await why(a)).toBe('booked')
    expect(await why(b)).toBe('booked')
    expect(await why(c)).toBeNull() // a booking before the scan link is not a booking after it
  })
  it('5 prospect_held: each hold', async () => {
    const sets = ['blacklisted = true', `skip_state = 'manual_skip'`, `skip_reason = 'x'`, 'needs_manual_reply = true', `next_touch_after = now() + interval '1 day'`, `stage = 'identified'`]
    for (const s of sets) {
      const p = await mk()
      await db.query(`update outreach_prospects set ${s} where id = $1`, [p.id])
      expect(await why(p), s).toBe('prospect_held')
    }
    const ok = await mk()
    await db.query(`update outreach_prospects set next_touch_after = now() - interval '1 day' where id = $1`, [ok.id])
    expect(await why(ok)).toBeNull()
  })
  it('6 scripted_ladder_owner: no written inbound before the link (a reaction does not count)', async () => {
    const a = await mk({ pre: false }), b = await mk({ pre: 'reaction' })
    expect(await why(a)).toBe('scripted_ladder_owner')
    expect(await why(b)).toBe('scripted_ladder_owner')
  })
  it('7 pending_draft: unsent unblocked draft of any lane; a connection note or a blocked draft does not count', async () => {
    const a = await mk(), b = await mk(), c = await mk(), d = await mk()
    await msg(a.id, { draft: true, ago: 1, model: 'stall_bump_v1' })
    await msg(b.id, { draft: true, ago: 1, type: 'connection_note' })
    await msg(c.id, { draft: true, ago: 9, reason: 'discarded_in_inbox', blockedAgo: 8 })
    await msg(d.id, { draft: true, ago: 9, reason: 'superseded_by_newer_inbound', blockedAgo: 8 })
    expect(await why(a)).toBe('pending_draft')
    expect(await why(b)).toBeNull()
    expect(await why(c)).toBe('discard_pause') // not pending, but a discarded follow-up holds the lane by default
    expect(await why(d)).toBeNull()
  })
  it('8 scheduled_or_redraft: a scheduled or redraft-requested unsent row created in the last 3 days', async () => {
    const a = await mk(), b = await mk(), c = await mk()
    await msg(a.id, { draft: true, ago: 1, reason: 'scheduled_in_inbox', blockedAgo: 1 })
    await msg(b.id, { draft: true, ago: 2, reason: 'redraft_requested', blockedAgo: 2 })
    await msg(c.id, { draft: true, ago: 4, reason: 'scheduled_in_inbox', blockedAgo: 4 })
    expect(await why(a)).toBe('scheduled_or_redraft')
    expect(await why(b)).toBe('scheduled_or_redraft')
    expect(await why(c)).toBeNull()
  })
  it('9 recent_touch: a sent outbound inside the quiet window; reactions and connection notes do not count', async () => {
    const a = await mk(), b = await mk(), c = await mk(), d = await mk()
    await msg(a.id, { ago: 3 })
    await msg(b.id, { ago: 3, reaction: true })
    await msg(c.id, { ago: 3, type: 'connection_note' })
    await msg(d.id, { ago: 6 }); await close(d.id, 5.9)
    expect(await why(a)).toBe('recent_touch')
    expect(await why(b)).toBeNull()
    expect(await why(c)).toBeNull()
    expect(await why(d)).toBeNull()
  })
  it('9 recent_touch window is per kind (reopen 2 days, resource 5 days)', async () => {
    const p = await mk({ scanAgo: 10 }); await open(p.slug)
    await msg(p.id, { ago: 3 }); await close(p.id, 2.9)
    expect(await why(p, 'scan_reopen')).toBeNull()
    await msg(p.id, { ago: 1 })
    expect(await why(p, 'scan_reopen')).toBe('recent_touch')
  })
  it('10 cameback_owner: a live call blocks a prospect the came-back arm owns; a past p_as_of does not ask', async () => {
    const a = await mk(), b = await mk()
    await db.query(`insert into cb_stub values ($1, 'ivan'), ($2, 'rise')`, [a.id, b.id])
    expect(await why(a)).toBe('cameback_owner')
    expect(await why(b)).toBeNull() // another tenant
    expect(await why(a, 'second_resource', { asOfAgo: 1 })).not.toBe('cameback_owner')
  })
  it('10 cameback_owner_unknown: a failing came_back_cards fails closed', async () => {
    const a = await mk()
    await db.exec(`create or replace function public.came_back_cards() returns table(prospect_id uuid, tenant text) language plpgsql as $$ begin raise exception 'boom'; end $$`)
    expect(await why(a)).toBe('cameback_owner_unknown')
    expect((await one(a, 'second_resource'))?.eligible).toBe(false)
    expect(await why(a, 'second_resource', { asOfAgo: 1 })).toBeNull() // a past time never calls it
  })
  it('12 no_buyer_definition: no complete scan with a buyer definition', async () => {
    const a = await mk({ buyer: false }), b = await mk()
    await db.query(`update scans set status = 'preview' where company_slug = $1`, [b.slug])
    expect(await why(a)).toBe('no_buyer_definition')
    expect(await why(b)).toBe('no_buyer_definition')
    const c = await mk()
    await db.query(`update scans set report_json = '{"content_system":{"audience":{"buyer_definition":""}}}' where company_slug = $1`, [c.slug])
    expect(await why(c)).toBe('no_buyer_definition')
  })
  it('12 reopen_first: the same prospect has an eligible reopen row, so the second resource waits', async () => {
    const p = await mk({ scanAgo: 20 }); await open(p.slug)
    expect(await one(p, 'scan_reopen')).toMatchObject({ eligible: true })
    expect(await one(p, 'second_resource')).toMatchObject({ eligible: false, blocked_by: 'reopen_first' })
    await msg(p.id, { draft: true, ago: 0.5 })
    expect(await why(p, 'second_resource')).toBe('pending_draft') // an earlier reason wins over reopen_first
  })
})

describe('precedence', () => {
  it('a prospect that is booked and has a pending draft reports booked', async () => {
    const p = await mk()
    await msg(p.id, { draft: true, ago: 1 })
    await db.query(`update outreach_prospects set call_booked_at = $2 where id = $1`, [p.id, ago(2)])
    expect(await why(p)).toBe('booked')
  })
  it('walks the whole order: remove each cause and the next one shows', async () => {
    const p = await mk({ pre: false, icp: 5, reply: 1, buyer: false, closed: false })
    await mk({ slug: p.slug, camp: 'risedtc' }) // 1 ambiguous
    await db.query(`delete from scans where company_slug = $1`, [p.slug]) // the twin's scan row must not give the slug a buyer definition
    const cl = (await db.query<{ id: string }>(`insert into ivan_second_touch_claims(prospect_id, ledger, kind, scan_slug, scan_sent_at, trigger_at) values ($1, 'live', 'second_resource', 's', now(), now()) returning id`, [p.id])).rows[0].id
    const reply = await msg(p.id, { dir: 'in', ago: 15 }) // 3
    await db.query(`update outreach_prospects set call_booked_at = $2, blacklisted = true where id = $1`, [p.id, ago(1)]) // 4, 5 (and icp 5: below_icp_floor)
    const disc = await msg(p.id, { draft: true, ago: 1, reason: 'discarded_in_inbox', blockedAgo: 1 }) // discard_pause
    const lane = await msg(p.id, { draft: true, ago: 40, model: 'big_ticket_piece_v1', reason: 'x', blockedAgo: 39 }) // other_lane_owner
    const sched = await msg(p.id, { draft: true, ago: 1, reason: 'scheduled_in_inbox', blockedAgo: 1 }) // 8
    const draft = await msg(p.id, { draft: true, ago: 1 }) // 7
    await msg(p.id, { ago: 3 }) // 9, and a ladder rung (2 bursts, gap 5 days, due in 2 days)
    await db.query(`insert into cb_stub values ($1, 'ivan')`, [p.id]) // 10
    const steps: Array<[string, () => Promise<unknown>]> = [
      ['ambiguous_slug', () => db.query(`delete from outreach_messages where message_text like '%scan/' || $1 and prospect_id <> $2`, [p.slug, p.id])],
      ['already_claimed', () => db.query(`delete from ivan_second_touch_claims where id = $1`, [cl])],
      ['replied_after_scan', () => db.query(`delete from outreach_messages where id = $1`, [reply])],
      ['booked', () => db.query(`update outreach_prospects set call_booked_at = null where id = $1`, [p.id])],
      ['prospect_held', () => db.query(`update outreach_prospects set blacklisted = false where id = $1`, [p.id])],
      ['below_icp_floor', () => db.query(`update outreach_prospects set icp_score = 8 where id = $1`, [p.id])],
      ['scripted_ladder_owner', () => msg(p.id, { dir: 'in', ago: 30 })],
      ['pending_draft', () => db.query(`delete from outreach_messages where id = $1`, [draft])],
      ['scheduled_or_redraft', () => db.query(`delete from outreach_messages where id = $1`, [sched])],
      ['discard_pause', () => db.query(`delete from outreach_messages where id = $1`, [disc])],
      ['other_lane_owner', () => db.query(`delete from outreach_messages where id = $1`, [lane])],
      ['recent_touch', () => db.query(`update outreach_messages set sent_at = created_at - interval '3 days', created_at = created_at - interval '3 days' where prospect_id = $1 and direction = 'outbound' and created_at > now() - interval '4 days'`, [p.id])],
      ['cameback_owner', () => db.query(`delete from cb_stub`)],
    ]
    for (const [expected, undo] of steps) {
      expect(await why(p), expected).toBe(expected)
      await undo()
    }
    // after the recent touch moved back to 6 days ago: bursts since the last inbound = 2, gap 5, due -1 day: inside the 3 day window
    expect(await why(p)).toBe('ladder_due')
    await close(p.id, 1) // the live judge closes the thread after our last message: no rung is coming
    expect(await why(p)).toBe('no_buyer_definition')
  })
})

describe('as of correctness', () => {
  it('a draft created after p_as_of is invisible; at its creation time it blocks', async () => {
    const p = await mk()
    await msg(p.id, { draft: true, ago: -1 })
    expect(await why(p)).toBeNull()
    expect(await why(p, 'second_resource', { asOfAgo: -2 })).toBe('pending_draft')
  })
  it('a message sent after p_as_of is not a recent touch yet, but it was an unsent draft then', async () => {
    const p = await mk()
    await msg(p.id, { createdAgo: 0.5, sentAgo: -1 })
    expect(await why(p)).toBe('pending_draft')
    expect(await why(p, 'second_resource', { asOfAgo: -2 })).toBe('recent_touch')
  })
  it('a block stamped after p_as_of is invisible', async () => {
    const p = await mk()
    await msg(p.id, { draft: true, ago: 1, reason: 'discarded_in_inbox', blockedAgo: -1 })
    expect(await why(p)).toBe('pending_draft')
    expect(await why(p, 'second_resource', { asOfAgo: -2 })).toBe('discard_pause') // once stamped, a fresh discard pauses the lane
  })
  it('an inbound or a booking after p_as_of is invisible', async () => {
    const p = await mk()
    await msg(p.id, { dir: 'in', ago: -1 })
    await db.query(`update outreach_prospects set call_booked_at = $2 where id = $1`, [p.id, ago(-1)])
    expect(await why(p)).toBeNull()
    expect(await why(p, 'second_resource', { asOfAgo: -2 })).toBe('replied_after_scan')
  })
  it('the same data gives the past answer for a past p_as_of', async () => {
    const p = await mk({ scanAgo: 30 })
    await msg(p.id, { dir: 'in', ago: 5 })
    expect(await why(p)).toBe('replied_after_scan')
    expect(await one(p, 'second_resource', { asOfAgo: 10 })).toMatchObject({ eligible: true })
    expect(Number((await one(p, 'second_resource', { asOfAgo: 10 }))!.days_since_scan)).toBeCloseTo(20, 1)
  })
  it('the candidate function writes nothing and is STABLE', async () => {
    await mk()
    const before = (await db.query<{ n: number }>(`select (select count(*) from ivan_second_touch_claims)::int + (select count(*) from outreach_messages)::int n`)).rows[0].n
    await cand()
    expect((await db.query<{ n: number }>(`select (select count(*) from ivan_second_touch_claims)::int + (select count(*) from outreach_messages)::int n`)).rows[0].n).toBe(before)
    expect((await db.query<{ v: string }>(`select provolatile v from pg_proc where proname = 'ivan_second_touch_candidates'`)).rows[0].v).toBe('s')
  })
})

describe('reopen trigger', () => {
  it('an open 3 or more days after the link counts; one at 2.9 days does not', async () => {
    const yes = await mk({ scanAgo: 3.05 }); await open(yes.slug, { ago: 0.04 })
    const no = await mk({ scanAgo: 2.9 + 0.04 }); await open(no.slug, { ago: 0.04 })
    expect(await one(yes, 'scan_reopen')).toMatchObject({ eligible: true })
    expect(await one(no, 'scan_reopen')).toBeUndefined()
  })
  it('suspect, link_scanner, own_tool, owner, near_send, unknown network and ineligible opens do not count', async () => {
    const variants: Array<Parameters<typeof open>[1]> = [{ cls: 'suspect' }, { cls: 'link_scanner' }, { cls: 'own_tool' }, { cls: 'owner' },
      { owner: true }, { near: true }, { asn: null, org: null }, { asn: null, org: '' }, { eligible: false }]
    for (const v of variants) {
      const p = await mk({ scanAgo: 10 }); await open(p.slug, v)
      expect(await one(p, 'scan_reopen'), JSON.stringify(v)).toBeUndefined()
    }
    const ok = await mk({ scanAgo: 10 }); await open(ok.slug, { asn: null, org: 'Some Telecom' })
    expect(await one(ok, 'scan_reopen')).toMatchObject({ eligible: true })
  })
  it('an open older than the lookback does not count; the latest qualifying open is the trigger', async () => {
    const old = await mk({ scanAgo: 10 }); await open(old.slug, { ago: 1.1 })
    expect(await one(old, 'scan_reopen')).toBeUndefined()
    const p = await mk({ scanAgo: 10 })
    await open(p.slug, { ago: 0.5 })
    const latest = await open(p.slug, { ago: 0.1 })
    await open(p.slug, { ago: 0.02, cls: 'suspect' })
    const r = await one(p, 'scan_reopen')
    expect(r?.trigger_open_id).toBe(latest)
    expect(new Date(r!.trigger_at).getTime()).toBe(new Date(ago(0.1)).getTime())
  })
  it('an open before the class cutover does not count', async () => {
    await db.query(`update integration_config set value = $1 where key = 'open_class_cutover_at'`, [ago(0.02)])
    const p = await mk({ scanAgo: 10 }); await open(p.slug, { ago: 0.04 })
    expect(await one(p, 'scan_reopen')).toBeUndefined()
  })
  it('a past p_as_of looks at the opens of that time', async () => {
    const p = await mk({ scanAgo: 10 }); await open(p.slug, { ago: 5 })
    expect(await one(p, 'scan_reopen')).toBeUndefined()
    expect(await one(p, 'scan_reopen', { asOfAgo: 4.99 })).toMatchObject({ eligible: true })
  })
})

describe('second resource window', () => {
  it('days 14 and 45 are in, just outside is out', async () => {
    const e14 = await mk({ scanAgo: 14 }), e45 = await mk({ scanAgo: 45 }), lo = await mk({ scanAgo: 13.9 }), hi = await mk({ scanAgo: 45.1 })
    expect(await one(e14, 'second_resource')).toMatchObject({ eligible: true })
    expect(await one(e45, 'second_resource')).toMatchObject({ eligible: true })
    expect(await one(lo, 'second_resource')).toBeUndefined()
    expect(await one(hi, 'second_resource')).toBeUndefined()
  })
  it('trigger_at is the link plus the minimum days', async () => {
    const p = await mk({ scanAgo: 20 })
    const r = await one(p, 'second_resource')
    expect(new Date(r!.trigger_at).getTime()).toBe(new Date(ago(6)).getTime())
  })
})

describe('11 ladder_due', () => {
  const GAPS = [2, 5, 7, 14, 21, 30, 90]
  // a reopen candidate (window 2.5 days, quiet 2 days) whose Nth delivered burst is the last one, due at as_of + deltaH
  async function rung(bursts: number, deltaH: number) {
    const gap = GAPS[Math.min(bursts, 7) - 1]
    const lastAgo = gap - deltaH / 24
    const p = await mk({ scanAgo: bursts === 1 ? lastAgo : 200, icp: 8, reply: 1, closed: false })
    for (let k = 0; k < bursts - 1; k++) await msg(p.id, { ago: lastAgo + k })
    await open(p.slug)
    return p
  }
  for (let b = 1; b <= 7; b++) {
    it(`rung ${b} (gap ${GAPS[b - 1]} days): holds when due inside the 2.5 day window or overdue at any age, frees when due further ahead`, async () => {
      const inside = await rung(b, -47)
      expect(await one(inside, 'scan_reopen'), 'due 47h ago').toMatchObject({ blocked_by: 'ladder_due' })
      expect((await one(inside, 'scan_reopen'))!.detail).toMatchObject({ ladder_bursts: b, ladder_gap_days: GAPS[b - 1] })
      expect(await one(await rung(b, -49), 'scan_reopen'), 'overdue by 49h').toMatchObject({ blocked_by: 'ladder_due' })
      if (b > 1) {
        expect(await one(await rung(b, 47), 'scan_reopen'), 'due in 47h').toMatchObject({ blocked_by: 'ladder_due' })
        expect(await one(await rung(b, 59), 'scan_reopen'), 'due in 59h').toMatchObject({ blocked_by: 'ladder_due' })
        expect(await one(await rung(b, 0), 'scan_reopen'), 'due now').toMatchObject({ blocked_by: 'ladder_due' })
      }
      if (b > 2) expect(await one(await rung(b, 61), 'scan_reopen'), 'due in 61h').toMatchObject({ eligible: true, blocked_by: null })
    })
  }
  it('an overdue rung holds at any age', async () => {
    expect(await one(await rung(3, -2000), 'scan_reopen')).toMatchObject({ blocked_by: 'ladder_due' })
  })
  it('the live judge closing the thread after our last message frees the ladder; an older, open, future or malformed verdict does not', async () => {
    const mkc = async () => { const p = await mk({ scanAgo: 10, closed: false }); await open(p.slug); return p }
    const a = await mkc(); await close(a.id, 9.5)
    expect(await one(a, 'scan_reopen')).toMatchObject({ eligible: true, detail: { ladder_closed_by_live_judge: true } })
    const b = await mkc(); await close(b.id, 10.5) // before our last message
    const c = await mkc(); await close(c.id, 9.5, true) // follow_up true
    const d = await mkc(); await close(d.id, -1) // stamped after p_as_of
    const e = await mkc(); await db.query(`update outreach_prospects set enrichment_data = '{"followup_review":{"verdict":{"follow_up":false},"at":"soon"}}' where id = $1`, [e.id])
    for (const p of [b, c, d, e]) expect(await why(p, 'scan_reopen')).toBe('ladder_due')
  })
  it('the ladder is held for any icp (the floor is its own hold); below the floor reports below_icp_floor', async () => {
    const lo = await mk({ scanAgo: 10, icp: 6, closed: false }), hi = await mk({ scanAgo: 10, icp: 7, closed: false })
    for (const p of [lo, hi]) await open(p.slug)
    expect(await why(lo, 'scan_reopen')).toBe('below_icp_floor')
    expect(await why(hi, 'scan_reopen')).toBe('ladder_due')
    await setCfg({ icp_floor: 9 })
    expect(await why(hi, 'scan_reopen')).toBe('below_icp_floor')
  })
  it('a thread that moved on (replied after the scan) is replied_after_scan, not ladder', async () => {
    const c = await mk({ scanAgo: 10, closed: false }); await msg(c.id, { ago: 5 }); await open(c.slug)
    await msg(c.id, { dir: 'in', ago: 4 })
    expect(await why(c, 'scan_reopen')).toBe('replied_after_scan')
  })
  describe('discard_pause and the frozen ladder', () => {
    const disc = (pid: string, o: MO = {}) => msg(pid, { draft: true, ago: 2, reason: 'discarded_in_inbox', blockedAgo: 2, ...o })
    it('by default a discarded follow-up holds the lane for as long as the thread does not move, like the live lanes', async () => {
      const a = await mk(); await disc(a.id)
      expect(await why(a)).toBe('discard_pause')
      const old = await mk({ closed: false }); await disc(old.id, { ago: 9, blockedAgo: 8 }) // older than a week, newer than our last send
      expect(await why(old)).toBe('discard_pause')
      expect((await one(old, 'second_resource'))!.detail).toMatchObject({ ladder_frozen_by_discard: true })
    })
    it('with discard_pause_days 7: a discard in the last 7 days pauses the lane; older than that it does not hold but still freezes the ladder', async () => {
      await setCfg({ discard_pause_days: 7 })
      const a = await mk(); await disc(a.id)
      expect(await why(a)).toBe('discard_pause')
      const b = await mk({ closed: false }); await disc(b.id, { ago: 9, blockedAgo: 8 })
      expect(await one(b, 'second_resource')).toMatchObject({ eligible: true, detail: { ladder_frozen_by_discard: true } })
      const c = await mk(); await disc(c.id, { ago: 8, blockedAgo: 6.9 })
      expect(await why(c)).toBe('discard_pause')
    })
    it('answered_by_send, reply_myself, connection notes and discards older than our last send or their last reply do not count', async () => {
      const a = await mk({ closed: false }); await disc(a.id, { discard: 'answered_by_send' })
      const b = await mk({ closed: false }); await disc(b.id, { discard: 'reply_myself' })
      const c = await mk(); await disc(c.id, { type: 'connection_note' })
      const d = await mk(); await disc(d.id, { ago: 4, blockedAgo: 4 }); await msg(d.id, { ago: 3 }); await close(d.id, 2.9)
      const e = await mk(); await disc(e.id, { ago: 4, blockedAgo: 4 }); await msg(e.id, { dir: 'in', ago: 3 })
      expect(await why(a)).toBe('ladder_due'); expect(await why(b)).toBe('ladder_due')
      expect(await why(c)).toBeNull()
      expect(await why(d)).toBe('recent_touch')
      expect(await why(e)).toBe('replied_after_scan')
    })
    it('a discard stamped after p_as_of is invisible', async () => {
      const a = await mk(); await disc(a.id, { ago: 2, blockedAgo: -1 })
      expect(await why(a)).toBe('pending_draft') // blocked only in the future, so it was an open draft
      expect(await why(a, 'second_resource', { asOfAgo: -2 })).toBe('discard_pause')
    })
  })
  it('other_lane_owner: a big_ticket row created by p_as_of holds; one created later or a lookalike name does not', async () => {
    const a = await mk(), b = await mk(), c = await mk()
    await msg(a.id, { draft: true, ago: 40, model: 'big_ticket_piece_v1', reason: 'x', blockedAgo: 39 })
    await msg(b.id, { draft: true, ago: -1, model: 'big_ticket_piece_v1', reason: 'x', blockedAgo: -1 })
    await msg(c.id, { draft: true, ago: 40, model: 'bigticket_v1', reason: 'x', blockedAgo: 39 })
    expect(await why(a)).toBe('other_lane_owner')
    expect(await why(b)).toBeNull()
    expect(await why(c)).toBeNull()
  })
  it('a stale reply_count of 0 with an inbound before the scan stays scripted_ladder_owner', async () => {
    const p = await mk({ scanAgo: 10, reply: 0 }); await open(p.slug)
    expect(await why(p, 'scan_reopen')).toBe('scripted_ladder_owner')
    expect(await why(p, 'second_resource', { asOfAgo: 0 })).not.toBeNull()
    await db.query(`update outreach_prospects set reply_count = 1 where id = $1`, [p.id])
    expect(await one(p, 'scan_reopen')).toMatchObject({ eligible: true })
  })
  it('two sends inside 30 minutes are one burst', async () => {
    const p = await mk({ scanAgo: 200, icp: 8, reply: 1 })
    const t = 5
    await msg(p.id, { ago: t }); await msg(p.id, { ago: t - 0.01 }) // 14 minutes apart
    await open(p.slug)
    const r = await one(p, 'scan_reopen')
    expect(r!.detail).toMatchObject({ ladder_bursts: 2, ladder_gap_days: 5 })
  })
})

describe('claim', () => {
  it('returns nothing unless the switch matches the ledger (off, missing, wrong, unknown kind or ledger)', async () => {
    await reopenReady(); await mk()
    for (const [sw, ledger, kind] of [['off', 'live', 'scan_reopen'], [null, 'live', 'scan_reopen'], ['dry_run', 'live', 'scan_reopen'], ['held', 'dry_run', 'scan_reopen'],
      ['auto', 'live', 'scan_reopen'], ['held', 'nope', 'scan_reopen'], ['held', 'live', 'nope']] as const) {
      await setSw(sw, sw)
      expect(await claim(kind, 5, ledger), `${sw}/${ledger}/${kind}`).toEqual([])
    }
    expect((await db.query(`select 1 from ivan_second_touch_claims`)).rows).toHaveLength(0)
  })
  it('held inserts with a real limit (the 42702 trap) and returns the worker contract columns', async () => {
    const p = await reopenReady(); await setSw('held', 'held')
    const rows = await claim('scan_reopen', 5)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ prospect_id: p.id, kind: 'scan_reopen', scan_slug: p.slug, attempts: 1 })
    expect(rows[0].id).toMatch(/^[0-9a-f-]{36}$/)
    expect(rows[0].open_id).not.toBeNull()
    expect(Number(rows[0].days_since_scan)).toBeCloseTo(10, 1)
    expect(await claim('scan_reopen', 5)).toEqual([]) // already claimed
  })
  it('dry_run ledger claims in its own ledger and does not use up the live claim', async () => {
    const p = await mk(); await setSw('dry_run', 'dry_run')
    expect(await claim('second_resource', 5, 'dry_run')).toHaveLength(1)
    expect(await claim('second_resource', 5, 'live')).toEqual([])
    await setSw('held', 'held')
    expect((await claim('second_resource', 5, 'live')).map((r) => r.prospect_id)).toEqual([p.id])
  })
  it('one claim per prospect across both kinds: reopen wins, the second resource then stays out', async () => {
    const p = await mk({ scanAgo: 20 }); await open(p.slug)
    await setSw('held', 'held')
    expect(await claim('second_resource', 5)).toEqual([])
    expect((await claim('scan_reopen', 5)).map((r) => r.prospect_id)).toEqual([p.id])
    expect(await claim('second_resource', 5)).toEqual([])
  })
  it('daily cap per kind and ledger (reopen 3), and batch_limit', async () => {
    for (let i = 0; i < 5; i++) await reopenReady()
    await setSw('held', 'held')
    expect(await claim('scan_reopen', 2)).toHaveLength(2)
    expect(await claim('scan_reopen', 5)).toHaveLength(1)
    expect(await claim('scan_reopen', 5)).toEqual([])
    await setSw('held', 'dry_run')
    expect(await claim('scan_reopen', 10, 'live')).toEqual([]) // still capped
    await setSw('dry_run', 'dry_run')
    expect(await claim('scan_reopen', 10, 'dry_run')).toHaveLength(3) // its own ledger and cap, batch_limit 5 never exceeded
  })
  it('batch_limit caps one call', async () => {
    for (let i = 0; i < 6; i++) await mk()
    await setSw('held', 'held'); await setCfg({ daily_cap_resource: 50, batch_limit: 2 })
    expect(await claim('second_resource', 10)).toHaveLength(2)
  })
  it('a NULL kind or ledger inserts nothing, with a switch held, and with the cap used', async () => {
    for (let i = 0; i < 4; i++) await reopenReady()
    await mk()
    await setSw('off', 'held')
    expect((await db.query(`select * from ivan_second_touch_claim(NULL, 5, 'live', now())`)).rows).toEqual([])
    expect((await db.query(`select * from ivan_second_touch_claim('second_resource', 5, NULL, now())`)).rows).toEqual([])
    expect((await db.query(`select 1 from ivan_second_touch_claims`)).rows).toHaveLength(0)
    await setSw('held', 'held')
    expect(await claim('scan_reopen', 5)).toHaveLength(3) // cap used
    expect((await db.query(`select * from ivan_second_touch_claim(NULL, 5, 'live', now())`)).rows).toEqual([])
    expect((await db.query(`select count(*)::int n from ivan_second_touch_claims`)).rows[0]).toEqual({ n: 3 })
  })
  it('a live claim judges the thread now whatever p_as_of says; dry_run honours p_as_of', async () => {
    const a = await mk(); await msg(a.id, { draft: true, ago: 5 / 1440 })
    await setSw('dry_run', 'held')
    const old = ago(10 / 1440)
    expect((await db.query(`select * from ivan_second_touch_claim('second_resource', 5, 'live', $1::timestamptz)`, [old])).rows).toEqual([])
    await setSw('dry_run', 'dry_run')
    expect((await db.query(`select * from ivan_second_touch_claim('second_resource', 5, 'dry_run', $1::timestamptz)`, [old])).rows).toHaveLength(1)
  })
  it('a released claim can be retried, attempts count up, and it stops at max_attempts', async () => {
    const p = await mk(); await setSw('held', 'held'); await setCfg({ daily_cap_resource: 50 })
    for (const attempt of [1, 2, 3]) {
      const rows = await claim('second_resource', 5)
      expect(rows.map((r) => r.attempts)).toEqual([attempt])
      await db.query(`select ivan_second_touch_mark($1, 'no_asset', 'none')`, [rows[0].id])
    }
    expect(await claim('second_resource', 5)).toEqual([])
    expect(await why(p)).toBe('already_claimed')
  })
  it('broken config JSON falls back to the defaults and never raises', async () => {
    for (let i = 0; i < 5; i++) await reopenReady()
    await setSw('held', 'held')
    await db.query(`update integration_config set value = 'not json {' where key = 'ivan_second_touch_config'`)
    expect(await claim('scan_reopen', 5)).toHaveLength(3) // default cap 3
    expect((await db.query(`select ivan_second_touch_cfg() c`)).rows[0]).toMatchObject({ c: JSON.parse(DEFAULT_CFG) })
    await db.query(`update integration_config set value = '{"daily_cap_reopen":"lots","batch_limit":-1,"reopen_min_days":4}' where key = 'ivan_second_touch_config'`)
    const cfg = (await db.query<{ c: Record<string, unknown> }>(`select ivan_second_touch_cfg() c`)).rows[0].c
    expect(cfg).toMatchObject({ daily_cap_reopen: 3, batch_limit: 5, reopen_min_days: 4, link_mode: 'on_yes' })
  })
})

describe('mark', () => {
  type M = { status: string; message_id: string; evidence: Record<string, unknown>; released_at: string | null }
  async function fresh() { const p = await mk(); await setSw('held', 'held'); return (await claim('second_resource', 5))[0].id.length ? { p, id: (await db.query<{ id: string }>(`select id from ivan_second_touch_claims where prospect_id = $1`, [p.id])).rows[0].id } : { p, id: '' } }
  it('sets status, reason, message id, merges evidence; asset_ready, held and judge_no do not release', async () => {
    const { id } = await fresh()
    const mid = uuid(900)
    const r1 = (await db.query<M>(`select * from ivan_second_touch_mark($1, 'asset_ready', 'built', '{"a":1}', null)`, [id])).rows[0]
    expect(r1).toMatchObject({ status: 'asset_ready', released_at: null })
    const r2 = (await db.query<M>(`select * from ivan_second_touch_mark($1, 'held', null, '{"b":2}', $2)`, [id, mid])).rows[0]
    expect(r2).toMatchObject({ status: 'held', message_id: mid, released_at: null })
    expect(r2.evidence).toMatchObject({ a: 1, b: 2 })
    const r3 = (await db.query<M>(`select * from ivan_second_touch_mark($1, 'judge_no')`, [id])).rows[0]
    expect(r3).toMatchObject({ status: 'judge_no', released_at: null, message_id: mid })
  })
  it('no_asset and error release the claim; an unknown status or claim is refused', async () => {
    for (const s of ['no_asset', 'error']) {
      const { id } = await fresh()
      const r = (await db.query<M>(`select * from ivan_second_touch_mark($1, $2)`, [id, s])).rows[0]
      expect(r.released_at).not.toBeNull()
    }
    const { id } = await fresh()
    await expect(db.query(`select ivan_second_touch_mark($1, 'bogus')`, [id])).rejects.toThrow()
    await expect(db.query(`select ivan_second_touch_mark($1, 'held')`, [uuid(999)])).rejects.toThrow()
  })
  it('accepts the worker named-argument call', async () => {
    const { id } = await fresh()
    const r = await db.query(`select * from ivan_second_touch_mark(p_claim_id => $1, p_status => 'held', p_reason => 'x', p_evidence => '{"k":1}'::jsonb, p_message_id => $2)`, [id, uuid(901)])
    expect(r.rows[0]).toMatchObject({ status: 'held' })
  })
})

describe('retire_stale', () => {
  async function own(pid: string, model: string, o: { createdAgo?: number; open?: number | null; extra?: MO } = {}) {
    const claimId = (await db.query<{ id: string }>(`insert into ivan_second_touch_claims(prospect_id, ledger, kind, scan_slug, scan_sent_at, trigger_at, status) values ($1, 'live', 'scan_reopen', 's', now(), now(), 'held')
      on conflict (prospect_id, ledger) where released_at is null do update set status = 'held' returning id`, [pid])).rows[0].id
    const id = await msg(pid, { draft: true, ago: o.createdAgo ?? 1, model, evidence: { second_touch: { claim_id: claimId, open_id: o.open ?? null, kind: 'x' }, ...(o.extra?.evidence as object) }, ...o.extra })
    return { id, claimId }
  }
  const row = async (id: string) => (await db.query<{ send_blocked_reason: string | null; send_blocked_at: string | null }>(`select send_blocked_reason, send_blocked_at from outreach_messages where id = $1`, [id])).rows[0]
  const snap = async (id: string) => (await db.query<{ j: unknown }>(`select to_jsonb(m) j from outreach_messages m where id = $1`, [id])).rows[0].j
  const run = async () => (await db.query<{ message_id: string; action: string }>(`select * from ivan_second_touch_retire_stale()`)).rows

  it('does nothing when both switches are missing or off', async () => {
    const p = await mk(); const m = await own(p.id, M_RES); await msg(p.id, { dir: 'in', ago: 0.5 })
    const before = await snap(m.id)
    await setSw(null, null); expect(await run()).toEqual([])
    await setSw('off', 'off'); expect(await run()).toEqual([])
    expect(await snap(m.id)).toEqual(before)
    await setSw('off', 'dry_run'); expect(await run()).toHaveLength(1)
  })
  it('an inbound after the card retires it and marks the claim retired', async () => {
    await setSw('held', 'off')
    const p = await mk(); const m = await own(p.id, M_REOPEN); await msg(p.id, { dir: 'in', ago: 0.5 })
    expect(await run()).toEqual([{ message_id: m.id, action: 'retired_newer_inbound' }])
    expect(await row(m.id)).toMatchObject({ send_blocked_reason: 'superseded_by_newer_inbound:second_touch' })
    expect((await row(m.id)).send_blocked_at).not.toBeNull()
    expect((await db.query(`select status from ivan_second_touch_claims where id = $1`, [m.claimId])).rows[0]).toEqual({ status: 'retired' })
  })
  it('a reply before the link-reply card does not retire it; one after does', async () => {
    await setSw('off', 'held')
    const p = await mk(); const m = await own(p.id, M_LINK, { createdAgo: 1 }); await msg(p.id, { dir: 'in', ago: 2 })
    expect(await run()).toEqual([])
    await msg(p.id, { dir: 'in', ago: 0.5 })
    expect((await run()).map((r) => r.action)).toEqual(['retired_newer_inbound'])
    expect((await row(m.id)).send_blocked_reason).toBe('superseded_by_newer_inbound:second_touch')
  })
  it('a booking retires it', async () => {
    await setSw('held', 'off')
    const p = await mk(); const m = await own(p.id, M_REOPEN)
    await db.query(`update outreach_prospects set call_booked_at = now() where id = $1`, [p.id])
    expect((await run()).map((r) => r.message_id)).toEqual([m.id])
    expect((await row(m.id)).send_blocked_reason).toBe('superseded_by_newer_inbound:second_touch')
  })
  it('another lane that drafted or sent after the card retires it; an earlier one does not; our own models never retire each other', async () => {
    await setSw('held', 'held')
    const a = await mk(); const ma = await own(a.id, M_RES, { createdAgo: 1 }); await msg(a.id, { draft: true, ago: 0.5, model: 'stall_bump_v1' })
    const b = await mk(); const mb = await own(b.id, M_RES, { createdAgo: 1 }); await msg(b.id, { ago: 3, model: 'stall_bump_v1' })
    const c = await mk(); const mc = await own(c.id, M_RES, { createdAgo: 1 }); await msg(c.id, { draft: true, ago: 0.5, model: M_LINK })
    const out = await run()
    expect(out).toEqual([{ message_id: ma.id, action: 'retired_live_followup' }])
    expect((await row(ma.id)).send_blocked_reason).toBe('superseded_by_live_followup:second_touch')
    expect((await row(mb.id)).send_blocked_reason).toBeNull()
    expect((await row(mc.id)).send_blocked_reason).toBeNull()
  })
  it('a reopen card whose trigger open lost its human class is retired; one still human is not; no open id is not', async () => {
    await setSw('held', 'held')
    const a = await mk({ scanAgo: 10 }); const oa = await open(a.slug); const ma = await own(a.id, M_REOPEN, { open: oa })
    const b = await mk({ scanAgo: 10 }); const ob = await open(b.slug); const mb = await own(b.id, M_REOPEN, { open: ob })
    const c = await mk({ scanAgo: 10 }); const mc = await own(c.id, M_REOPEN, { open: null })
    const d = await mk({ scanAgo: 10 }); const od = await open(d.slug, { cls: 'human' }); const md = await own(d.id, M_RES, { open: od })
    await db.query(`update scan_opens set open_class = 'suspect', eligible = false where id in ($1, $2)`, [oa, od])
    expect(await run()).toEqual([{ message_id: ma.id, action: 'retired_trigger_reclassified' }])
    expect((await row(ma.id)).send_blocked_reason).toBe('superseded_by_reclassified_open:second_touch')
    for (const m of [mb, mc, md]) expect((await row(m.id)).send_blocked_reason).toBeNull()
  })
  it('a plain inbox discard becomes second_touch_declined; a discard with a mode is left alone', async () => {
    await setSw('held', 'held')
    const a = await mk(); const ma = await own(a.id, M_RES, { extra: { reason: 'discarded_in_inbox', blockedAgo: 0.5 } })
    const b = await mk(); const mb = await own(b.id, M_RES, { extra: { reason: 'discarded_in_inbox', blockedAgo: 0.5, discard: 'stop' } })
    const before = await snap(mb.id)
    expect(await run()).toEqual([{ message_id: ma.id, action: 'declined' }])
    expect((await row(ma.id)).send_blocked_reason).toBe('superseded_by_decline:second_touch')
    expect(await snap(mb.id)).toEqual(before)
  })
  it('boundary: only our unsent, unapproved rows ever change', async () => {
    await setSw('held', 'held')
    const p = await mk()
    await msg(p.id, { dir: 'in', ago: 0.2 }) // the thread moved after everything below
    const bump = await msg(p.id, { draft: true, ago: 1, model: 'stall_bump_v1', evidence: { followup: { rung: 2 } } })
    const approved = (await own(p.id, M_RES, { extra: { approved: true } })).id
    const sent = await msg(p.id, { ago: 1, model: M_RES })
    const oldName = await msg(p.id, { draft: true, ago: 1, model: 'ivan_scan_reopen_v1' })
    const looseName = await msg(p.id, { draft: true, ago: 1, model: 'ivan_second_resource_followup_v2' })
    const nullModel = await msg(p.id, { draft: true, ago: 1 })
    const blocked = (await own(p.id, M_RES, { extra: { reason: 'other_reason', blockedAgo: 0.9 } })).id
    const discard = await msg(p.id, { draft: true, ago: 1, model: 'stall_bump_v1', reason: 'discarded_in_inbox', blockedAgo: 0.5 })
    const ids = [bump, approved, sent, oldName, looseName, nullModel, blocked, discard]
    const before = await Promise.all(ids.map(snap))
    expect(await run()).toEqual([])
    expect(await Promise.all(ids.map(snap))).toEqual(before)
  })
  it('a hand-typed follow-up with no ai_model after the card retires it (null model never hides it)', async () => {
    await setSw('held', 'held')
    const p = await mk(); const m = await own(p.id, M_RES, { createdAgo: 1 }); await msg(p.id, { draft: true, ago: 0.5, model: null })
    expect(await run()).toEqual([{ message_id: m.id, action: 'retired_live_followup' }])
  })
  it('card TTL: reopen 2 days, resource and link reply 3 days; expired cards are blocked and the claim is retired, not released', async () => {
    await setSw('held', 'held')
    const a = await mk(); const ma = await own(a.id, M_REOPEN, { createdAgo: 2.1 })
    const b = await mk(); const mb = await own(b.id, M_REOPEN, { createdAgo: 1.9 })
    const c = await mk(); const mc = await own(c.id, M_RES, { createdAgo: 2.5 })
    const d = await mk(); const md = await own(d.id, M_RES, { createdAgo: 3.1 })
    const e = await mk(); const me = await own(e.id, M_LINK, { createdAgo: 3.1 })
    const out = (await run()).sort((x, y) => x.message_id.localeCompare(y.message_id))
    expect(out).toEqual([ma.id, md.id, me.id].sort().map((id) => ({ message_id: id, action: 'retired_expired' })))
    for (const m of [ma, md, me]) expect((await row(m.id)).send_blocked_reason).toBe('stale_draft_expired:second_touch')
    for (const m of [mb, mc]) expect((await row(m.id)).send_blocked_reason).toBeNull()
    expect((await db.query(`select status, released_at from ivan_second_touch_claims where id = $1`, [ma.claimId])).rows[0]).toEqual({ status: 'retired', released_at: null })
    expect(await why(a, 'second_resource')).toBe('already_claimed') // the prospect is not claimed again
  })
  it('order: a newer inbound, a live follow-up and a reclassified open all win over expiry', async () => {
    await setSw('held', 'held')
    const a = await mk(); const ma = await own(a.id, M_RES, { createdAgo: 5 }); await msg(a.id, { dir: 'in', ago: 1 })
    const b = await mk(); const mb = await own(b.id, M_RES, { createdAgo: 5 }); await msg(b.id, { draft: true, ago: 1, model: 'stall_bump_v1' })
    const c = await mk({ scanAgo: 10 }); const oc = await open(c.slug); const mc = await own(c.id, M_REOPEN, { createdAgo: 5, open: oc })
    await db.query(`update scan_opens set open_class = 'suspect', eligible = false where id = $1`, [oc])
    await run()
    expect((await row(ma.id)).send_blocked_reason).toBe('superseded_by_newer_inbound:second_touch')
    expect((await row(mb.id)).send_blocked_reason).toBe('superseded_by_live_followup:second_touch')
    expect((await row(mc.id)).send_blocked_reason).toBe('superseded_by_reclassified_open:second_touch')
  })
  it('an expired card that is approved, sent or already blocked is not touched', async () => {
    await setSw('held', 'held')
    const p = await mk()
    const ap = (await own(p.id, M_RES, { createdAgo: 9, extra: { approved: true } })).id
    const sent = await msg(p.id, { ago: 9, model: M_RES })
    const before = [await snap(ap), await snap(sent)]
    expect(await run()).toEqual([])
    expect([await snap(ap), await snap(sent)]).toEqual(before)
  })
  it('a card whose thread did not move is untouched', async () => {
    await setSw('held', 'held')
    const p = await mk(); const m = await own(p.id, M_RES); const before = await snap(m.id)
    expect(await run()).toEqual([])
    expect(await snap(m.id)).toEqual(before)
  })
})

describe('retire_stale retires the page with its offer card', () => {
  const page = (claimId: string, slug: string) => db.query(`insert into ivan_second_resources(slug, prospect_id, claim_id, asset, status) values ($1, $2, $3, '{}', 'published')`, [slug, uuid(1), claimId])
  const pageStatus = async (slug: string) => (await db.query<{ status: string }>(`select status from ivan_second_resources where slug = $1`, [slug])).rows[0].status
  async function card(model: string, o: { createdAgo?: number; extra?: MO } = {}) {
    const p = await mk()
    const claimId = (await db.query<{ id: string }>(`insert into ivan_second_touch_claims(prospect_id, ledger, kind, scan_slug, scan_sent_at, trigger_at, status) values ($1, 'live', 'second_resource', 's', now(), now(), 'held') returning id`, [p.id])).rows[0].id
    const id = await msg(p.id, { draft: true, ago: o.createdAgo ?? 1, model, evidence: { second_touch: { claim_id: claimId } }, ...o.extra })
    return { p, id, claimId }
  }
  const run = () => db.query(`select * from ivan_second_touch_retire_stale()`)
  it('an offer card retired by a newer inbound retires its published page', async () => {
    await setSw('off', 'held')
    const c = await card(M_RES); await page(c.claimId, 'pg-1'); await msg(c.p.id, { dir: 'in', ago: 0.5 })
    await run()
    expect(await pageStatus('pg-1')).toBe('retired')
  })
  it('an offer card expired or declined retires its page', async () => {
    await setSw('off', 'held')
    const a = await card(M_RES, { createdAgo: 5 }); await page(a.claimId, 'pg-2')
    const b = await card(M_RES, { extra: { reason: 'discarded_in_inbox', blockedAgo: 0.5 } }); await page(b.claimId, 'pg-3')
    await run()
    expect(await pageStatus('pg-2')).toBe('retired')
    expect(await pageStatus('pg-3')).toBe('retired')
  })
  it('a link reply card retired leaves the page published; so does a reopen card', async () => {
    await setSw('held', 'held')
    const a = await card(M_LINK, { createdAgo: 5 }); await page(a.claimId, 'pg-4')
    const b = await card(M_REOPEN, { createdAgo: 5 }); await page(b.claimId, 'pg-5')
    expect((await run()).rows).toHaveLength(2)
    expect(await pageStatus('pg-4')).toBe('published')
    expect(await pageStatus('pg-5')).toBe('published')
  })
})

describe('recheck', () => {
  const recheck = async (id: string) => (await db.query<{ r: string | null }>(`select ivan_second_touch_recheck($1) r`, [id])).rows[0].r
  async function open1() {
    const p = await mk(); await setSw('held', 'held')
    const c = (await claim('second_resource', 5))[0]
    return { p, id: c.id }
  }
  it('is null when nothing moved', async () => { const { id } = await open1(); expect(await recheck(id)).toBeNull() })
  it('claim_missing and claim_not_open', async () => {
    expect(await recheck(uuid(777))).toBe('claim_missing')
    const { id } = await open1()
    await db.query(`select * from ivan_second_touch_mark($1, 'no_asset')`, [id])
    expect(await recheck(id)).toBe('claim_not_open')
    const b = await open1()
    await db.query(`select * from ivan_second_touch_mark($1, 'held')`, [b.id])
    expect(await recheck(b.id)).toBe('claim_not_open')
  })
  it('switch_off', async () => {
    const { id } = await open1(); await setSw('held', 'off')
    expect(await recheck(id)).toBe('switch_off')
    await setSw('held', null)
    expect(await recheck(id)).toBe('switch_off')
  })
  it('prospect_held and prospect_missing', async () => {
    await setCfg({ daily_cap_resource: 50 })
    for (const s of ['blacklisted = true', `skip_state = 'manual_skip'`, `skip_reason = 'x'`, 'needs_manual_reply = true', 'call_booked_at = now()', `next_touch_after = now() + interval '1 day'`]) {
      const { p, id } = await open1()
      await db.query(`update outreach_prospects set ${s} where id = $1`, [p.id])
      expect(await recheck(id), s).toBe('prospect_held')
    }
    const { p, id } = await open1()
    await db.query(`delete from outreach_prospects where id = $1`, [p.id])
    expect(await recheck(id)).toBe('prospect_missing')
  })
  it('replied_after_scan', async () => {
    const { p, id } = await open1(); await msg(p.id, { dir: 'in', ago: 1 })
    expect(await recheck(id)).toBe('replied_after_scan')
  })
  it('other_lane_wrote: a later other-model row, or any unsent unblocked other-model draft; our own models and connection notes do not count', async () => {
    const a = await open1(); await msg(a.p.id, { ago: -0.01, model: 'stall_bump_v1' })
    expect(await recheck(a.id)).toBe('other_lane_wrote')
    const b = await open1(); await msg(b.p.id, { draft: true, ago: 3, model: 'stall_bump_v1' })
    expect(await recheck(b.id)).toBe('other_lane_wrote')
    const c = await open1(); await msg(c.p.id, { draft: true, ago: -0.01, model: M_RES }); await msg(c.p.id, { ago: -0.01, type: 'connection_note', model: 'x' })
    expect(await recheck(c.id)).toBeNull()
    const d = await open1(); await msg(d.p.id, { ago: 3, model: 'stall_bump_v1' }) // sent before the claim
    expect(await recheck(d.id)).toBeNull()
  })
  it('cameback_owner and cameback_owner_unknown', async () => {
    const a = await open1(); await db.query(`insert into cb_stub values ($1, 'ivan')`, [a.p.id])
    expect(await recheck(a.id)).toBe('cameback_owner')
    const b = await open1()
    await db.exec(`create or replace function public.came_back_cards() returns table(prospect_id uuid, tenant text) language plpgsql as $$ begin raise exception 'boom'; end $$`)
    expect(await recheck(b.id)).toBe('cameback_owner_unknown')
  })
})

describe('public reader', () => {
  const asset = { prospect: { prospect_id: 'secret', name: 'Pat Prospect' }, read: { cost_usd: 1.5, headline: 'ok' }, title: 'Acme Ltd since your scan' }
  beforeEach(async () => {
    for (const [slug, status] of [['pub-one', 'published'], ['draft-one', 'draft'], ['old-one', 'retired']])
      await db.query(`insert into ivan_second_resources(slug, prospect_id, asset, status) values ($1, $2, $3, $4)`, [slug, uuid(1), JSON.stringify(asset), status])
  })
  it('returns a published asset without the prospect id and the cost, case-insensitively', async () => {
    const r = (await db.query<{ a: Record<string, Record<string, unknown>> }>(`select ivan_second_resource_public('PUB-One') a`)).rows[0].a
    expect(r.prospect).toEqual({ name: 'Pat Prospect' })
    expect(r.read).toEqual({ headline: 'ok' })
    expect(r.title).toBe('Acme Ltd since your scan')
  })
  it('never returns a draft, a retired row or an unknown slug', async () => {
    for (const s of ['draft-one', 'old-one', 'nope']) expect((await db.query<{ a: unknown }>(`select ivan_second_resource_public($1) a`, [s])).rows[0].a).toBeNull()
  })
})

describe('privileges and file hygiene', () => {
  const fn = (name: string, role: string) => db.query<{ ok: boolean }>(`select has_function_privilege($1, p.oid, 'execute') ok from pg_proc p where p.proname = $2`, [role, name]).then((r) => r.rows.map((x) => x.ok))
  it('only service_role can run the worker functions; anon and authenticated can read the public one', async () => {
    for (const f of ['ivan_second_touch_candidates', 'ivan_second_touch_claim', 'ivan_second_touch_mark', 'ivan_second_touch_retire_stale', 'ivan_second_touch_cfg', 'ivan_second_touch_recheck']) {
      expect(await fn(f, 'service_role'), f).toEqual([true])
      expect(await fn(f, 'anon'), f).toEqual([false])
      expect(await fn(f, 'authenticated'), f).toEqual([false])
    }
    expect(await fn('ivan_second_resource_public', 'anon')).toEqual([true])
    expect(await fn('ivan_second_resource_public', 'authenticated')).toEqual([true])
  })
  it('the tables are closed to anon and authenticated, with RLS on', async () => {
    for (const t of ['ivan_second_touch_claims', 'ivan_second_resources']) {
      for (const role of ['anon', 'authenticated']) expect((await db.query<{ ok: boolean }>(`select has_table_privilege($1, $2, 'select') ok`, [role, t])).rows[0].ok).toBe(false)
      expect((await db.query<{ ok: boolean }>(`select has_table_privilege('service_role', $1, 'select') ok`, [t])).rows[0].ok).toBe(true)
      expect((await db.query<{ r: boolean }>(`select relrowsecurity r from pg_class where relname = $1`, [t])).rows[0].r).toBe(true)
    }
  })
  it('the migration touches only new objects and has no em dash', () => {
    for (const f of [UP, DOWN]) expect(f).not.toContain(String.fromCharCode(0x2014))
    expect(UP).not.toMatch(/create\s+trigger|drop\s+/i)
    for (const m of UP.matchAll(/alter\s+table\s+(?:if exists\s+)?(?:only\s+)?(\S+)/gi)) expect(m[1]).toMatch(/^public\.ivan_second_/)
    const fns = [...UP.matchAll(/create or replace function public\.(\w+)/g)].map((m) => m[1])
    expect(fns.length).toBeGreaterThan(5)
    for (const f of fns) expect(f).toMatch(/^ivan_second_/)
    expect(UP).toMatch(/on conflict \(key\) do nothing/)
    expect(UP).not.toMatch(/update\s+public\.integration_config/i)
  })
})

describe('migration lifecycle', () => {
  it('runs twice without error and keeps an existing switch value', async () => {
    const d = await boot()
    await d.exec(`update integration_config set value = 'held' where key = 'ivan_second_resource'`)
    await d.exec(UP)
    expect((await d.query(`select value from integration_config where key = 'ivan_second_resource'`)).rows[0]).toEqual({ value: 'held' })
    expect((await d.query(`select count(*)::int n from integration_config where key like 'ivan_%'`)).rows[0]).toEqual({ n: 3 })
    await d.close()
  }, 60_000)
  it('seeds the three keys off with the default numbers', async () => {
    const d = await boot()
    const rows = (await d.query<{ key: string; value: string }>(`select key, value from integration_config where key like 'ivan_%' order by key`)).rows
    expect(rows.map((r) => r.key)).toEqual(['ivan_scan_reopen_draft', 'ivan_second_resource', 'ivan_second_touch_config'])
    expect(rows[0].value).toBe('off'); expect(rows[1].value).toBe('off')
    expect(JSON.parse(rows[2].value)).toEqual(JSON.parse(DEFAULT_CFG))
    await d.close()
  }, 60_000)
  it('migration, rollback, migration again works; rollback leaves everything else alone', async () => {
    const d = await boot(false)
    await d.exec(`insert into integration_config(key, value) values ('ivan_keep_me', 'x')`)
    const before = (await d.query<{ n: number }>(`select (select count(*) from integration_config)::int + (select count(*) from outreach_messages)::int + (select count(*) from scan_opens)::int n`)).rows[0].n
    await d.exec(UP)
    await d.exec(DOWN)
    expect((await d.query(`select count(*)::int n from pg_proc where proname like 'ivan_second_%'`)).rows[0]).toEqual({ n: 0 })
    expect((await d.query(`select count(*)::int n from pg_class where relname like 'ivan_second_%'`)).rows[0]).toEqual({ n: 0 })
    expect((await d.query(`select value from integration_config where key = 'ivan_keep_me'`)).rows).toHaveLength(1)
    expect((await d.query(`select count(*)::int n from integration_config where key in ('ivan_scan_reopen_draft','ivan_second_resource','ivan_second_touch_config')`)).rows[0]).toEqual({ n: 0 })
    expect((await d.query<{ n: number }>(`select (select count(*) from integration_config)::int + (select count(*) from outreach_messages)::int + (select count(*) from scan_opens)::int n`)).rows[0].n).toBe(before)
    expect((await d.query<{ n: number }>(`select count(*)::int n from pg_proc where proname in ('open_class_cutover','came_back_cards','scan_open_finalize')`)).rows[0].n).toBeGreaterThanOrEqual(3)
    await d.exec(DOWN) // a second rollback is harmless
    await d.exec(UP)
    expect((await d.query<{ n: number }>(`select count(*)::int n from pg_proc where proname like 'ivan_second_%'`)).rows[0].n).toBe(7)
    await d.close()
  }, 60_000)
})
