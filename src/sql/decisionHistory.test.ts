import { readFileSync } from 'node:fs'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, expect, it } from 'vitest'

const db = new PGlite()
const id = '11111111-2222-4333-8444-555555555555'
const msg = '66666666-7777-4888-8999-000000000000'
const timestamp = '2026-12-16T08:13:52.072Z'
const schema = `
create role anon; create role authenticated; create role service_role;
create function public.anna_assert_operator() returns void language plpgsql as $$
begin if current_setting('fixture.allowed',true) is distinct from 'yes' then raise exception 'operator_denied'; end if; end $$;
create table carousel_drafts (client_id text, created_at timestamptz, id uuid, scheduled_at timestamptz, source_label text, status text, taxonomy jsonb, type text);
create table client_ideas (client_id text, created_at timestamptz, icp_score numeric, id uuid, planned_format text, score_breakdown jsonb, source_label text, status text, taxonomy jsonb);
create table inbound_triage_log (client_id text, created_at timestamptz, decided_at timestamptz, id uuid, message_text text, reason text, surfaced_at timestamptz, surfaced_prospect_id uuid, verdict text);
create table lm_idea_candidates (campaign_id uuid, composite_score numeric, created_at timestamptz, gap_score numeric, icp_fit_score numeric, id uuid, planned_format text, scored_at timestamptz, source text, status text, virality_score numeric, why_score text);
create table ops_drafts (client_id text, context jsonb, created_at timestamptz, id uuid, kind text);
create table outreach_agent_actions (blocked_reason text, created_at timestamptz, due_at timestamptz, expected_revision int8, id uuid, kind text, message_id uuid, payload jsonb, policy_version text, source_snippets jsonb, status text, thread_id uuid);
create table outreach_agent_threads (client_id text, created_at timestamptz, id uuid, prospect_id uuid);
create table outreach_campaigns (client_id text, created_at timestamptz, id uuid);
create table outreach_email_reply_intent (classified_at timestamptz, client_id text, intent text, message_id uuid, model text, reason text);
create table outreach_messages (ai_model text, channel text, created_at timestamptz, direction text, draft_evidence jsonb, id uuid, message_text text, message_type text, prospect_id uuid, qa_decision text, replies_to_message_id uuid, reply_intent text, reply_intent_at timestamptz, reply_intent_model text, sequence_step int4);
create table outreach_prospects (connection_sent_at timestamptz, campaign_id uuid, created_at timestamptz, enrichment_data jsonb, icp_reasoning text, icp_score int4, icp_score_at_send int4, id uuid, score_frozen_at timestamptz, scored_at timestamptz, scored_at_at_send timestamptz, scorer_version text, scorer_version_at_send text, skip_reason text, stage text, trigger_type text);
create table rise_supply_events (anchor text, decision_reason text, event_kind text, evidence_kind text, gate_version text, occurred_at timestamptz, prospect_id uuid);
create table swishdm_lead_candidates (anchor_name text, client_id text, created_at timestamptz, decision text, decision_reason text, engagement text, gate_status text, id uuid, post_url text, prospect_id uuid);
create table swishdm_trend_events (scores jsonb, run_id text, created_at timestamptz, decision text, id uuid, market_validation jsonb, post_by timestamptz, reason text, status text);
create table transcripts (brief jsonb, created_at timestamptz, id uuid, source text);
`
beforeAll(async () => {
  await db.exec(schema)
  await db.exec(`insert into outreach_campaigns(id) values ('${id}');
    insert into outreach_prospects(id,campaign_id,icp_score,icp_reasoning) values ('${id}','${id}',4,'Old assessment');`)
  await db.exec('begin;'+readFileSync('db/314_decision_history.sql','utf8')+'commit;')
  await db.exec('begin;'+readFileSync('db/315_story_decision_history.sql','utf8')+'commit;')
  await db.exec("set fixture.allowed='yes'")
}, 30000)
afterAll(() => db.close())

async function read(surface: string, subject = id, client = 'ivan') {
  const res = await db.query<{ rows: { decision: string; reason: string|null; evidence: Record<string,unknown> }[] }>(
    'select public.inbox_decision_history($1,$2,$3) rows',[client,surface,subject])
  return res.rows[0].rows
}
it('has no synthetic history, distinguishes rescoring and keeps the original evidence', async () => {
  expect(await read('prospect')).toEqual([])
  await db.exec(`update outreach_prospects set icp_score=8, icp_reasoning='Owner',enrichment_data='{"topic_reason":"Peer discussion","private":"secret"}';
    update outreach_prospects set icp_score=8;
    update outreach_prospects set icp_score=3, icp_reasoning='Role changed',enrichment_data='{}';
    update outreach_prospects set icp_score=0;`)
  const rows=await read('prospect')
  expect(rows.map(r => r.reason)).toEqual([null,'Role changed','Owner'])
  expect(rows[2].evidence.selection).toBe('Peer discussion')
  expect(JSON.stringify(rows)).not.toContain('secret')
  expect(await read('prospect',id,'arch')).toEqual([])
  await db.exec(`begin; update outreach_prospects set icp_score=5,icp_reasoning='Cancelled'; rollback;`)
  expect(await read('prospect')).toEqual(rows)
})
it('matches a reason to a single classifier write, survives reclassification and excludes private text', async () => {
  await db.exec(`insert into outreach_messages(id,prospect_id,direction,message_text) values ('${msg}','${id}','inbound','PRIVATE');
    update outreach_messages set reply_intent='booking',reply_intent_model='model',reply_intent_at='${timestamp}',
    reply_intent_basis='{"reason":"Asks for a time","label":"booking","model":"model","at":"${timestamp}","prompt":"PRIVATE"}';
    update outreach_messages set reply_intent='negative',reply_intent_at=now();`)
  const rows=await read('intent',msg)
  expect(rows.map(r=>r.reason)).toEqual([null,'Asks for a time'])
  expect(JSON.stringify(rows)).not.toContain('PRIVATE')
  await db.exec(`insert into outreach_messages(id,prospect_id,direction,ai_model,message_text,draft_evidence)
    values ('${id}','${id}','outbound','writer','PRIVATE','{"brief":{"the_move":"Offer a time","they_mean":"Asked to meet"},"operator_note":"PRIVATE"}');
    update outreach_messages set message_text='Edited',draft_evidence=draft_evidence||'{"approval":true}' where id='${id}';`)
  const drafts=await read('draft')
  expect(drafts).toHaveLength(1)
  expect(drafts[0].reason).toBe('Offer a time')
  expect(JSON.stringify(drafts)).not.toMatch(/PRIVATE|body_hash|input_id/)
})
it('records each source projection and keeps superseding manual decisions separate', async () => {
  await db.exec(`
   insert into inbound_triage_log(id,client_id,verdict,reason) values ('${id}','ivan','vendor','Selling to us');
   update inbound_triage_log set surfaced_prospect_id='${id}';
   insert into outreach_agent_threads(id,client_id) values ('${id}','ivan');
   insert into outreach_agent_actions(id,thread_id,kind,status,source_snippets) values ('${id}','${id}','reply','draft','[{"text":"PRIVATE"}]');
   insert into ops_drafts(id,client_id,kind,context) values ('${id}','ivan','comment_outbound','{"why_this_post":"Requested a comparison"}');
   insert into lm_idea_candidates(id,composite_score,why_score) values ('${id}',6,'Direct quote');
   insert into client_ideas(id,client_id,score_breakdown) values ('${id}','arch','{"fit_reason":"Practical case study"}');
   insert into carousel_drafts(id,taxonomy) values ('${id}','{"brain_brief":{"why_this_post":"Buyer asked"}}');
   insert into transcripts(id,brief) values ('${id}','{"fit_score":6,"pain":["slow onboarding"]}');
   insert into swishdm_trend_events(id,decision,market_validation) values ('${id}','hot','{"status":"validated","buyer_reason":"Three buyers asked"}');
   insert into outreach_email_reply_intent(message_id,client_id,intent,reason) values ('${id}','ivan','question','They need detail');
   insert into rise_supply_events(prospect_id,event_kind,decision_reason) values ('${id}','eligible','Size confirmed');
   insert into swishdm_lead_candidates(prospect_id,client_id,decision,decision_reason) values ('${id}','swishdm','keep','Brand owner');`)
  expect((await read('triage')).map(r=>r.reason)).toEqual([null,'Selling to us'])
  expect((await read('action'))[0].evidence.sources).toBe(1)
  expect((await read('review'))[0].reason).toBe('Requested a comparison')
  expect((await read('idea'))[0].reason).toBe('Direct quote')
  expect((await read('idea',id,'arch'))[0].reason).toBe('Practical case study')
  expect((await read('post'))[0].reason).toBe('Buyer asked')
  expect((await read('call'))[0].evidence.need).toBe('slow onboarding')
  expect((await read('story',id,'swishdm'))[0].reason).toBe('Three buyers asked')
  expect((await read('intent'))[0].reason).toBe('They need detail')
  expect((await read('prospect',id,'risedtc'))[0].reason).toBe('Size confirmed')
  expect((await read('prospect',id,'swishdm'))[0].reason).toBe('Brand owner')
})
it('requires operator access and cannot be queried directly by an app role', async () => {
  await db.exec("set role authenticated; set fixture.allowed='no'")
  await expect(read('intent',msg)).rejects.toThrow('operator_denied')
  await expect(db.query('select * from decision_history.entries')).rejects.toThrow(/permission denied/)
  await db.exec("reset role; set role anon")
  await expect(read('intent',msg)).rejects.toThrow(/permission denied/)
  await db.exec("reset role; set fixture.allowed='yes'")
})

it('keeps the reason for watching a story separate from earlier buyer interest', async () => {
  await db.exec(`insert into swishdm_trend_events(id,decision,run_id,scores,market_validation)
    values ('${msg}','hot','a','{"fit":9}','{"status":"validated","buyer_reason":"Three buyers asked"}');
    update swishdm_trend_events set decision='watch',reason='Both checks used',run_id='b',scores='{"fit":8,"heat":0}' where id='${msg}';
    update swishdm_trend_events set market_validation='{"status":"watch","buyer_reason":"Still relevant","independent_people":1}' where id='${msg}';
    update swishdm_trend_events set reason=reason where id='${msg}';`)
  const rows=await read('story',msg,'swishdm')
  expect(rows.map(r=>r.reason)).toEqual(['Both checks used','Both checks used','Three buyers asked'])
  expect(rows[1].evidence).toEqual({fit:8,heat:0})
  expect(rows[0].evidence).toMatchObject({buyer:'Still relevant',people:1,check:'watch'})
})
