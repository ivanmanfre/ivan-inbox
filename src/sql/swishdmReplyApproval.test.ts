import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { beforeEach, afterEach, describe, expect, it } from 'vitest'

// approve_swishdm_reply_draft: Ivan's approval of ONE held SwishDM reply. Everything the sender needs stays the
// sender's job; this only stamps approved_at, clears this row's hold and writes the receipt.
let db: PGlite
const msg = 'a1111111-1111-4111-8111-111111111111'
const other = 'a2222222-2222-4222-8222-222222222222'
const inbound = 'b1111111-1111-4111-8111-111111111111'
const prospect = 'c1111111-1111-4111-8111-111111111111'
const token = 'abcdefghijklmnopqrst'
const url = `https://madebyswishdm.com/compare/${token}/`
const plain = { lane: 'swishdm_reply', kind: 'writer', client: 'swishdm', replies_to_inbound: inbound }
const paged = { lane: 'swishdm_reply', kind: 'yes_page', client: 'swishdm', replies_to_inbound: inbound, page_token: token, page_url: url }

async function seed(evidence: object, text = 'Draft text') {
  await db.query(`update outreach_messages set draft_evidence=$1::jsonb, message_text=$2 where id=$3`, [JSON.stringify(evidence), text, msg])
}
beforeEach(async () => {
  db = new PGlite()
  await db.exec(`
    create role authenticated; create role service_role; create role anon;
    create schema auth; create function auth.uid() returns uuid language sql as $$ select '99999999-9999-4999-8999-999999999999'::uuid $$;
    create table operator_state (allowed boolean); insert into operator_state values (true);
    create function public.cb34_p2_operator_lane_allowed(c text) returns boolean language sql as $$ select c = 'ivan' and (select allowed from operator_state) $$;
    create table outreach_campaigns (id uuid primary key, client_id text);
    create table outreach_prospects (id uuid primary key, campaign_id uuid, connection_sent_at timestamptz);
    create table integration_config (key text primary key,value text);
    create table outreach_messages (
      id uuid primary key, prospect_id uuid, direction text, message_type text, channel text, ai_model text,
      message_text text, sent_at timestamptz, approved_at timestamptz, unipile_message_id text,
      recipient_email text, email_mirror_text text, send_blocked_reason text, send_blocked_at timestamptz, draft_evidence jsonb, created_at timestamptz default now()
    );
    create table swishdm_comparison_pages (token text primary key, prospect_id uuid, url text, status text);
    insert into outreach_campaigns values ('d1111111-1111-4111-8111-111111111111','swishdm'), ('d2222222-2222-4222-8222-222222222222','arch');
    insert into outreach_prospects(id,campaign_id) values ('${prospect}','d1111111-1111-4111-8111-111111111111');
    insert into outreach_messages (id,prospect_id,direction,message_type,channel,message_text,sent_at)
      values ('${inbound}','${prospect}','inbound','dm','linkedin','sure send them', now());
    insert into outreach_messages (id,prospect_id,direction,message_type,channel,ai_model,message_text,send_blocked_reason,send_blocked_at,draft_evidence)
      values ('${msg}','${prospect}','outbound','dm','linkedin','swishdm_reply_writer_v1','Draft text','awaiting_client_review',now(),'${JSON.stringify(plain)}'::jsonb);
    insert into swishdm_comparison_pages values ('${token}','${prospect}','${url}','held');
  `)
  await db.exec(readFileSync('db/20261017_swishdm_reply_approval.sql', 'utf8'))
  await db.exec(readFileSync('db/20261023_swishdm_email_leg_approval.sql', 'utf8'))
  await db.exec(readFileSync('db/20261023_swishdm_email_save_fix.sql', 'utf8'))
  await db.exec(readFileSync('db/20261025_swishdm_invite_window_review_hold.sql', 'utf8'))
  await db.exec(readFileSync('db/311_swishdm_email_reply_approval.sql', 'utf8'))
})
afterEach(async () => { await db.close() })

const ev = async (id = msg) => (await db.query<{ draft_evidence: object }>('select draft_evidence from outreach_messages where id=$1', [id])).rows[0].draft_evidence
const approve = async (text = 'Draft text', evidence?: object) => db.query(`select approve_swishdm_reply_draft($1,$2,$3::jsonb)`, [msg, text, JSON.stringify(evidence ?? await ev())])
const row = async () => (await db.query<Record<string, unknown>>('select * from outreach_messages where id=$1', [msg])).rows[0]

describe('approve_swishdm_reply_draft', () => {
  it('approves one row, clears only its hold and writes the inbox receipt', async () => {
    await approve('Edited reply text')
    const r = await row()
    expect(r.approved_at).toBeTruthy()
    expect(r).toMatchObject({ message_text: 'Edited reply text', send_blocked_reason: null, send_blocked_at: null, sent_at: null })
    const d = r.draft_evidence as { original_text: string; operator_copy_approval: { source: string; text: string; approved_at: string } }
    expect(d.original_text).toBe('Draft text')
    expect(d.operator_copy_approval).toMatchObject({ source: 'inbox', text: 'Edited reply text' })
    expect(Date.parse(d.operator_copy_approval.approved_at)).toBe(new Date(r.approved_at as string).getTime())
  })
  it('keeps the draft untouched when the text is unchanged (no original_text noise)', async () => {
    await approve('Draft text')
    expect(((await row()).draft_evidence as Record<string, unknown>).original_text).toBeUndefined()
  })
  it('touches no other row', async () => {
    await db.query(`insert into outreach_messages (id,prospect_id,direction,message_type,channel,ai_model,message_text,send_blocked_reason,send_blocked_at,draft_evidence)
      values ($1,$2,'outbound','dm','linkedin','swishdm_reply_writer_v1','Other','awaiting_client_review',now(),$3::jsonb)`, [other, prospect, JSON.stringify(plain)])
    await approve()
    const o = (await db.query<Record<string, unknown>>('select * from outreach_messages where id=$1', [other])).rows[0]
    expect(o).toMatchObject({ approved_at: null, send_blocked_reason: 'awaiting_client_review' })
  })
  it('refuses a second approval', async () => {
    await approve()
    await expect(approve()).rejects.toThrow(/changed/i)
  })
  it.each([
    ["sent_at=now()"], ["approved_at=now()"], ["unipile_message_id='x'"], ["send_blocked_reason='discarded_in_inbox'"],
    ["send_blocked_reason=null"], ["ai_model='swishdm_first_list_v1'"], ["ai_model='arch_reply_draft_v2'"], ["message_type='connection_note'"],
    ["draft_evidence=draft_evidence||'{\"stopped\":{\"reason\":\"replied_stop\"}}'::jsonb"],
  ])('refuses a row that is not a held SwishDM reply: %s', async change => {
    const evidence = await ev()
    await db.exec(`update outreach_messages set ${change} where id='${msg}'`)
    const keep = change.startsWith('draft_evidence') ? evidence : await ev()
    const before = await row()
    await expect(approve('Draft text', keep)).rejects.toThrow(/changed/i)
    expect(await row()).toEqual(before)      // refused means untouched
  })
  it('refuses a draft from another client campaign', async () => {
    await db.exec(`update outreach_prospects set campaign_id='d2222222-2222-4222-8222-222222222222'`)
    await expect(approve()).rejects.toThrow(/changed/i)
  })
  it('refuses when the evidence moved since the card was read', async () => {
    await expect(approve('Draft text', { ...plain, kind: 'other' })).rejects.toThrow(/changed/i)
  })
  it('refuses a draft that no longer answers their newest message', async () => {
    await db.exec(`insert into outreach_messages (id,prospect_id,direction,message_type,channel,message_text,sent_at)
      values ('b2222222-2222-4222-8222-222222222222','${prospect}','inbound','dm','linkedin','one more thing', now() + interval '1 minute')`)
    await expect(approve()).rejects.toThrow(/wrote again/i)
    expect((await row()).approved_at).toBeNull()
  })
  it('refuses empty and oversize text', async () => {
    await expect(approve('   ')).rejects.toThrow(/between 1 and 1900/)
    await expect(approve('x'.repeat(1901))).rejects.toThrow(/between 1 and 1900/)
  })
  it('refuses anyone who is not the operator', async () => {
    await db.exec('update operator_state set allowed=false')
    await expect(approve()).rejects.toThrow(/unauthorized/)
    expect((await row()).approved_at).toBeNull()
  })
  describe('page-link reply', () => {
    beforeEach(async () => { await seed(paged, `Here you go: ${url}\n\nWould it be a bad idea to look?`) })
    it('approves with the link kept, leaves the page unpublished (publishing is a separate gated step)', async () => {
      await approve(`Here you go: ${url}\n\nWould it be a bad idea to look?`)
      expect((await row()).approved_at).toBeTruthy()
      expect((await db.query('select status from swishdm_comparison_pages')).rows).toEqual([{ status: 'held' }])
    })
    it('refuses an edit that drops the link', async () => {
      await expect(approve('Here you go, no link')).rejects.toThrow(/page link/i)
      expect((await row()).approved_at).toBeNull()
    })
    it('refuses when the page row is gone or withdrawn', async () => {
      await db.exec(`update swishdm_comparison_pages set status='withdrawn'`)
      await expect(approve(`Here: ${url}`)).rejects.toThrow(/page for this reply is missing/i)
    })
  })
})

it('requires the exact reviewed email snapshot and records it with approval', async () => {
  await db.query('update outreach_messages set recipient_email=$1,email_mirror_text=$2 where id=$3', ['sue@biatchtequila.com','Reviewed email',msg])
  for (const snapshot of [undefined,{recipient_email:'other@brand.com',email_mirror_text:'Reviewed email'},{recipient_email:'sue@biatchtequila.com',email_mirror_text:'Stale email'}]) {
    await expect(approve('Draft text',{...plain,...(snapshot?{_reviewed_email:snapshot}:{})})).rejects.toThrow(/changed/i)
    expect((await row()).approved_at).toBeNull()
  }
  await approve('Draft text',{...plain,_reviewed_email:{recipient_email:'sue@biatchtequila.com',email_mirror_text:'Reviewed email'}})
  expect((await row()).draft_evidence).toMatchObject({operator_copy_approval:{recipient_email:'sue@biatchtequila.com',email_mirror_text:'Reviewed email'}})
})

it('saves CCs on a held SwishDM reply before autosave and approval', async () => {
  await db.query('select save_inbox_draft_email_cc($1,$2::jsonb,$3::jsonb)', [msg,'[]',JSON.stringify(await ev())])
  expect((await row()).draft_evidence).toMatchObject({email_cc: []})
  expect((await row()).approved_at).toBeNull()
})
it.each(["ai_model='arch_reply_draft_v2'", "approved_at=now()", "sent_at=now()", "send_blocked_reason='discarded_in_inbox'", "draft_evidence=draft_evidence||'{\"stopped\":true}'::jsonb"])(
  'does not broaden CC editing to unrelated holds or sent rows: %s', async change => {
    await db.exec(`update outreach_messages set ${change} where id='${msg}'`)
    await expect(db.query('select save_inbox_draft_email_cc($1,$2::jsonb,$3::jsonb)', [msg,'[]',JSON.stringify(await ev())])).rejects.toThrow(/changed/i)
  })
it('allows a short acknowledgement when the exact reviewed email carries the report URL', async () => {
  await seed(paged)
  const email = `Subject: Report\n\nHere it is: ${url}`
  await db.query('update outreach_messages set recipient_email=$1,email_mirror_text=$2 where id=$3', ['sue@biatchtequila.com',email,msg])
  await approve('Just sent it over :)', {...paged,_reviewed_email:{recipient_email:'sue@biatchtequila.com',email_mirror_text:email}})
  expect((await row()).approved_at).toBeTruthy()
})
it('does not accept a report URL in an email without a recipient', async () => {
  await seed(paged)
  const email = `Subject: Report\n\n${url}`
  await db.query('update outreach_messages set email_mirror_text=$1 where id=$2', [email,msg])
  await expect(approve('Just sent it over :)', {...paged,_reviewed_email:{recipient_email:null,email_mirror_text:email}})).rejects.toThrow(/page link/i)
})

it('does not save nonempty CCs for the SwishDM sender that supports only the requested recipient', async () => {
  await expect(db.query('select save_inbox_draft_email_cc($1,$2::jsonb,$3::jsonb)', [msg,'["other@brand.com"]',JSON.stringify(await ev())])).rejects.toThrow(/changed/i)
})

it('returns a withdrawn approval to review and lets the operator approve it again', async () => {
  await approve()
  await db.exec(`update outreach_messages set approved_at=null where id='${msg}'`)
  expect(await row()).toMatchObject({approved_at:null,send_blocked_reason:'awaiting_client_review'})
  await approve()
  expect((await row()).approved_at).toBeTruthy()
})
it('preserves a specific hold when an approval is withdrawn', async () => {
  await approve()
  await db.exec(`update outreach_messages set approved_at=null,send_blocked_reason='send_failed_422',send_blocked_at=now() where id='${msg}'`)
  expect((await row()).send_blocked_reason).toBe('send_failed_422')
})

it('counts saved sent invitations even when engagement logging failed',async()=>{
  await db.exec(`insert into outreach_prospects(id,campaign_id) select md5('weekly-'||i)::uuid,'d1111111-1111-4111-8111-111111111111' from generate_series(1,200) i;
    insert into outreach_messages(id,prospect_id,direction,message_type,sent_at)
    select md5('message-'||i)::uuid,md5('weekly-'||i)::uuid,'outbound','connection_note',now()-interval '6 days' from generate_series(1,200) i;`)
  const window = async ()=>(await db.query<{w:{sent_count:number;retry_at:string|null}}>('select swishdm_invite_weekly_window() w')).rows[0].w
  const w=await window(); expect(w.sent_count).toBe(200); expect(Date.parse(w.retry_at!)).toBeGreaterThan(Date.now())
  await db.exec(`update outreach_messages set sent_at=now()-interval '8 days' where id=md5('message-1')::uuid`)
  expect(await window()).toMatchObject({sent_count:199,retry_at:null})
  await db.exec(`update outreach_campaigns set client_id='arch'`)
  expect(await window()).toMatchObject({sent_count:0,retry_at:null})
})
it('holds one seat reservation at a time and releases only the matching token',async()=>{
  const reserve=async ()=>(await db.query<{r:{ok:boolean;token:string;reason:string}}>('select swishdm_reserve_invite() r')).rows[0].r
  const first=await reserve(); expect(first.ok).toBe(true)
  expect(await reserve()).toMatchObject({ok:false,reason:'seat_busy'})
  await db.query('select swishdm_release_invite($1)',[other])
  expect(await reserve()).toMatchObject({ok:false,reason:'seat_busy'})
  await db.query('select swishdm_release_invite($1)',[first.token])
  expect((await reserve()).ok).toBe(true)
})

// 311: a held reply on the EMAIL channel (the person's newest message came by email) is approved like a DM reply.
describe('email-channel reply (311)', () => {
  const to = 'casey@example-brand.test'
  const emailText = 'Subject: Re: Jonathan x Casey Example Brand\n\nThanks Casey, talk soon.'
  const emailEv = { ...plain, reply_channel: 'email', email_cc: [], email_headers: { 'In-Reply-To': '<m1@mail.example.test>', References: '<m0@mail.example.test> <m1@mail.example.test>' } }
  const reviewed = { recipient_email: to, email_mirror_text: null }
  beforeEach(async () => {
    await db.query(`update outreach_messages set message_type='email', channel='email', recipient_email=$1, message_text=$2, draft_evidence=$3::jsonb where id=$4`,
      [to, emailText, JSON.stringify(emailEv), msg])
  })
  const approveEmail = async (text = emailText, evidence?: object) => approve(text, evidence ?? { ...(await ev()), _reviewed_email: reviewed })
  it('approves it, clears its hold, keeps it on the email channel and records the recipient', async () => {
    await approveEmail()
    const r = await row()
    expect(r).toMatchObject({ message_type: 'email', channel: 'email', recipient_email: to, message_text: emailText, send_blocked_reason: null, sent_at: null })
    expect(r.approved_at).toBeTruthy()
    expect(r.draft_evidence).toMatchObject({ email_headers: emailEv.email_headers, operator_copy_approval: { source: 'inbox', lane: 'swishdm_reply', text: emailText, recipient_email: to, email_mirror_text: null } })
  })
  it('still refuses it once they wrote again', async () => {
    await db.exec(`insert into outreach_messages (id,prospect_id,direction,message_type,channel,message_text,sent_at)
      values ('b3333333-3333-4333-8333-333333333333','${prospect}','inbound','email','email','one more thing', now() + interval '1 minute')`)
    await expect(approveEmail()).rejects.toThrow(/wrote again/i)
    expect((await row()).approved_at).toBeNull()
  })
  it('refuses a body with no subject line or nothing under it', async () => {
    await expect(approveEmail('Thanks Casey, talk soon.')).rejects.toThrow(/Subject line/)
    await expect(approveEmail('Subject: Re: hello\n\n  ')).rejects.toThrow(/Subject line/)
    await expect(approveEmail('Subject:   \n\nThanks')).rejects.toThrow(/Subject line/)
    expect((await row()).approved_at).toBeNull()
  })
  it('refuses a changed recipient snapshot', async () => {
    await expect(approve(emailText, { ...(await ev()), _reviewed_email: { recipient_email: 'other@example.test', email_mirror_text: null } })).rejects.toThrow(/changed/i)
  })
  it.each([
    ["draft_evidence=draft_evidence-'reply_channel'"],
    ["draft_evidence=draft_evidence||'{\"lane\":\"swishdm_followup\"}'::jsonb"],
    ["recipient_email=null"], ["recipient_email='  '"],
    ["email_mirror_text='Subject: x\n\ny'"],
    ["channel='linkedin'"], ["message_type='dm'"],
    ["send_blocked_reason='discarded_in_inbox'"], ["approved_at=now()"], ["sent_at=now()"],
    ["draft_evidence=draft_evidence||'{\"stopped\":{\"reason\":\"replied_stop\"}}'::jsonb"],
  ])('refuses an email row that is not a held email-channel SwishDM reply: %s', async change => {
    await db.exec(`update outreach_messages set ${change} where id='${msg}'`)
    const r0 = await row()
    await expect(approve(emailText, { ...(await ev()), _reviewed_email: { recipient_email: r0.recipient_email, email_mirror_text: r0.email_mirror_text } })).rejects.toThrow(/changed/i)
    expect(await row()).toEqual(r0)
  })
  it('saves the thread Cc on it before approval (up to 10), and still only an empty Cc on a DM reply', async () => {
    await db.query('select save_inbox_draft_email_cc($1,$2::jsonb,$3::jsonb)', [msg, '["sam@example-brand.test"]', JSON.stringify(await ev())])
    expect((await row()).draft_evidence).toMatchObject({ email_cc: ['sam@example-brand.test'] })
    const eleven = JSON.stringify(Array.from({ length: 11 }, (_, i) => `p${i}@example.test`))
    await expect(db.query('select save_inbox_draft_email_cc($1,$2::jsonb,$3::jsonb)', [msg, eleven, JSON.stringify(await ev())])).rejects.toThrow(/changed/i)
    await approveEmail()
    expect((await row()).approved_at).toBeTruthy()
  })
})
