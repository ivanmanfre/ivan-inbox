-- Only new writes. A later read must never masquerade as an earlier decision.
set local lock_timeout = '2s';
create schema decision_history;
revoke all on schema decision_history from public, anon, authenticated;
create table decision_history.entries (
  seq bigint generated always as identity primary key,
  recorded_at timestamptz not null default clock_timestamp(),
  client_id text not null,
  surface text not null,
  subject uuid not null,
  decision text not null,
  rationale text,
  evidence jsonb not null
);
alter table decision_history.entries enable row level security;
revoke all on decision_history.entries from public, anon, authenticated;
create index decision_history_subject on decision_history.entries (client_id, surface, subject, seq desc);

-- One PATCH binds the short, user-facing explanation to its verdict. Never store
-- a raw model response, prompt, chain of thought or a complete conversation.
alter table public.outreach_messages add column reply_intent_basis jsonb;

create function decision_history.capture() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  tenant text; target uuid; area text; choice text; reason text;
  src jsonb; facts jsonb; prev jsonb; model text; intent text;
begin
  case tg_table_name
  when 'outreach_prospects' then
    if tg_op='UPDATE' and (new.icp_score,new.icp_reasoning,new.scorer_version,new.scored_at,new.score_frozen_at,new.skip_reason,
         new.enrichment_data->'judge_reason',new.enrichment_data->'judge_score') is not distinct from
         (old.icp_score,old.icp_reasoning,old.scorer_version,old.scored_at,old.score_frozen_at,old.skip_reason,
         old.enrichment_data->'judge_reason',old.enrichment_data->'judge_score') then return new; end if;
    if new.icp_score is null and new.trigger_type is distinct from 'inbound_request'
       and new.skip_reason is null then return new; end if;
    select coalesce(c.client_id,'ivan') into tenant from public.outreach_campaigns c where c.id=new.campaign_id;
    target:=new.id; area:='prospect'; src:=new.enrichment_data;
    if new.trigger_type='inbound_request' then
      choice:=case when new.stage='skipped' then 'Invitation skipped' else 'Invitation passed screening' end;
      reason:=src->>'judge_reason';
      facts:=jsonb_build_object('score',src->'judge_score','profile_available',src->'enriched');
    else
      choice:=case when new.skip_reason is not null and new.stage='skipped' then 'Skipped'
        when new.icp_score is null then 'Screened' else 'Fit scored' end;
      reason:=new.icp_reasoning;
      facts:=jsonb_build_object('score',new.icp_score,'version',new.scorer_version,
        'source_time',new.scored_at,'screen',left(new.skip_reason,200));
      if new.score_frozen_at is not null and (tg_op='INSERT' or new.score_frozen_at is distinct from old.score_frozen_at) then
        choice:='Fit at send time';
        facts:=facts || jsonb_build_object('score',new.icp_score_at_send,'version',new.scorer_version_at_send,'source_time',new.score_frozen_at);
        if new.icp_score_at_send is distinct from new.icp_score or new.scorer_version_at_send is distinct from new.scorer_version
           or new.scored_at_at_send is distinct from new.scored_at then reason:=null; end if;
      elsif tg_op='UPDATE' and new.icp_score is distinct from old.icp_score and new.icp_reasoning is not distinct from old.icp_reasoning then
        reason:=null;
      end if;
    end if;
    facts:=facts || jsonb_build_object('signal',new.trigger_type,'interaction',src->>'engagement_type',
      'post',left(src->>'post_url',600),'author',left(src->>'topic_author_name',120),
      'query',left(src->>'topic_query',160),'selection',left(src->>'topic_reason',400));
  when 'outreach_messages' then
    if new.direction='inbound' then
      if new.reply_intent is null or (tg_op='UPDATE' and
        (new.reply_intent,new.reply_intent_at,new.reply_intent_model,new.reply_intent_basis) is not distinct from
        (old.reply_intent,old.reply_intent_at,old.reply_intent_model,old.reply_intent_basis)) then return new; end if;
      area:='intent'; intent:=new.reply_intent; model:=new.reply_intent_model;
      choice:='Reply classified · '||intent;
      src:=new.reply_intent_basis;
      if src->>'label'=intent and src->>'model'=model and src->>'at'=to_char(new.reply_intent_at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
         and jsonb_typeof(src->'reason')='string' then
        reason:=left(src->>'reason',320);
      end if;
      facts:=jsonb_build_object('version',model,'source_time',new.reply_intent_at,'channel',new.channel);
    else
      src:=new.draft_evidence;
      if new.ai_model is null and src is null then return new; end if;
      -- A queue receipt or operator edit is not a new generation.
      if tg_op='UPDATE' and (new.ai_model,new.qa_decision,src->'brief',src->'followup',src->'move_reason',src->'generated_text',
         src->'replies_to_inbound',src->'input_message_ids',src->'seen_inbound_at',src->'reason') is not distinct from
        (old.ai_model,old.qa_decision,old.draft_evidence->'brief',old.draft_evidence->'followup',old.draft_evidence->'move_reason',
         old.draft_evidence->'generated_text',old.draft_evidence->'replies_to_inbound',old.draft_evidence->'input_message_ids',
         old.draft_evidence->'seen_inbound_at',old.draft_evidence->'reason') then return new; end if;
      area:='draft';
      choice:=case when tg_op='UPDATE' and new.qa_decision is distinct from old.qa_decision then 'Draft quality check'
        when new.message_type='connection_note' then 'Invitation prepared'
        when src ? 'followup' then 'Follow-up prepared' else 'Outbound message prepared' end;
      reason:=coalesce(nullif(src#>>'{brief,the_move}',''),nullif(src->>'move_reason',''),
        case when src#>>'{followup,judgement,follow_up}'='true' then src#>>'{followup,judgement,reason}' end,
        case when src->>'v'='inbox_on_demand_reply_v1' then src->>'reason' end);
      facts:=jsonb_build_object('version',left(new.ai_model,150),'step',new.sequence_step,'channel',new.channel,
        'input',left(src#>>'{brief,they_mean}',420),'limit',left(src#>>'{brief,limits_to_name}',320),
        'timing',left(src#>>'{followup,judgement,reason}',320),
        'due',coalesce(src#>>'{followup,due_at}',src->>'due_at'),'angle',left(src#>>'{followup,judgement,angle}',300),
        'check',new.qa_decision,'route',left(src->>'lane',110),
        'input_id',coalesce(src->>'replies_to_inbound',new.replies_to_message_id::text,src#>>'{input_message_ids,-1}',src#>>'{followup,anchor_message_id}'),
        'input_time',src->>'seen_inbound_at','source_time',new.created_at,
        'body_hash',md5(coalesce(src->>'generated_text',src->>'original_text',new.message_text,'')));
    end if;
    target:=new.id;
    select coalesce(c.client_id,'ivan') into tenant from public.outreach_prospects p
      join public.outreach_campaigns c on c.id=p.campaign_id where p.id=new.prospect_id;
  when 'outreach_email_reply_intent' then
    tenant:=new.client_id; target:=new.message_id; area:='intent'; choice:='Email classified · '||new.intent;
    reason:=new.reason; facts:=jsonb_build_object('version',new.model,'source_time',new.classified_at,'channel','email');
  when 'rise_supply_events' then
    if new.prospect_id is null or new.decision_reason is null then return new; end if;
    tenant:='risedtc'; target:=new.prospect_id; area:='prospect'; choice:='Supply check · '||new.event_kind;
    reason:=new.decision_reason; facts:=jsonb_build_object('signal',new.evidence_kind,'source_time',new.occurred_at,
      'author',left(new.anchor,120),'version',new.gate_version);
  when 'swishdm_lead_candidates' then
    if new.prospect_id is null or new.decision is null then return new; end if;
    tenant:=new.client_id; target:=new.prospect_id; area:='prospect'; choice:='Candidate · '||new.decision;
    reason:=new.decision_reason; facts:=jsonb_build_object('author',left(new.anchor_name,120),'post',left(new.post_url,600),
      'signal',new.engagement,'check',new.gate_status);
  when 'inbound_triage_log' then
    tenant:=new.client_id; target:=new.id; area:='triage';
    choice:=case when new.surfaced_prospect_id is not null then 'Restored manually' else 'Screened · '||new.verdict end;
    if new.surfaced_prospect_id is null then reason:=new.reason; end if;
    facts:=jsonb_build_object('original_verdict',new.verdict,'source_time',coalesce(new.surfaced_at,new.decided_at));
  when 'outreach_agent_actions' then
    select t.client_id into tenant from public.outreach_agent_threads t where t.id=new.thread_id;
    target:=new.id; area:='action'; choice:=new.kind||' · '||new.status;
    reason:=case when new.blocked_reason is not null then new.blocked_reason
      when new.kind='wait' then new.payload->>'reason' end;
    facts:=jsonb_build_object('version',new.policy_version,'revision',new.expected_revision,'due',new.due_at,
      'sources',case when jsonb_typeof(new.source_snippets)='array' then jsonb_array_length(new.source_snippets) end);
  when 'ops_drafts' then
    if new.kind not in ('comment_outbound','comment_reply','audn_recommendation') then return new; end if;
    tenant:=new.client_id; target:=new.id; area:='review'; src:=new.context;
    choice:=case new.kind when 'comment_outbound' then 'Comment suggested' when 'comment_reply' then
      coalesce(src->>'arch_outcome','Comment reply prepared') else 'Audience recommendation' end;
    reason:=coalesce(src->>'why_this_post',src->>'arch_reason',src->>'decision_reason');
    facts:=jsonb_build_object('buyer',left(src->>'buyer_relevance',400),'post',left(src->>'post_url',600),
      'source_time',src->>'posted_at','limit',left(src->>'arch_caution',240));
  when 'lm_idea_candidates' then
    if new.composite_score is null and new.why_score is null then return new; end if;
    tenant:='ivan'; target:=new.id; area:='idea'; choice:='Idea scored'; reason:=new.why_score;
    facts:=jsonb_build_object('score',new.composite_score,'fit',new.icp_fit_score,'gap',new.gap_score,
      'reach',new.virality_score,'source_time',new.scored_at,'signal',new.source);
  when 'client_ideas' then
    tenant:=new.client_id; target:=new.id; area:='idea'; choice:='Client idea assessed';
    src:=new.score_breakdown; reason:=src->>'fit_reason';
    facts:=jsonb_build_object('score',new.icp_score,'fit',src->'fit','purpose',src->>'purpose',
      'signal',left(new.source_label,180),'format',new.planned_format);
  when 'carousel_drafts' then
    tenant:=coalesce(new.client_id,'ivan'); target:=new.id; area:='post'; src:=new.taxonomy->'brain_brief';
    if src is null and new.scheduled_at is null then return new; end if;
    choice:=case when new.scheduled_at is null then 'Post selected' else 'Post scheduled' end;
    reason:=src->>'why_this_post';
    facts:=jsonb_build_object('author',left(src->>'source_author',120),'post',left(src->>'source_url',600),
      'format',new.type,'due',new.scheduled_at,'signal',left(src->>'slot',90));
  when 'transcripts' then
    if new.brief is null or new.brief='null'::jsonb then return new; end if;
    tenant:='ivan'; target:=new.id; area:='call'; choice:='Sales call assessed'; src:=new.brief;
    reason:=src->>'fit_reason';
    facts:=jsonb_build_object('score',src->'fit_score','limit',left(src->>'fit_limit',300),'need',left(src#>>'{pain,0}',240),
      'signal',left(src#>>'{triggers,0}',220),'objection',left(src#>>'{objections,0}',220),
      'next',left(src->>'next_step',240),'timing',left(src->>'timeline',140));
  when 'swishdm_trend_events' then
    tenant:='swishdm'; target:=new.id; area:='story'; choice:='Story · '||new.decision;
    src:=new.market_validation; reason:=coalesce(src->>'buyer_reason',new.reason);
    facts:=jsonb_build_object('signal',src->>'traction_route','people',src->'independent_people',
      'threads',src->'original_threads','due',new.post_by,'source_time',src->>'validated_at');
  else return new;
  end case;
  if tenant is null or target is null or choice is null then return new; end if;
  reason:=nullif(left(btrim(reason),600),'');
  facts:=jsonb_strip_nulls(facts);
  -- Ignore retries and unrelated changes (approval flags, queue state, etc.).
  -- Only compare with the latest event so A → B → A remains visible.
  if tg_op='UPDATE' then
    select jsonb_build_array(e.decision,e.rationale,e.evidence) into prev
      from decision_history.entries e where e.client_id=tenant and e.surface=area and e.subject=target
      order by e.seq desc limit 1;
    if prev=jsonb_build_array(choice,reason,facts) then return new; end if;
  end if;
  insert into decision_history.entries(client_id,surface,subject,decision,rationale,evidence)
    values(tenant,area,target,choice,reason,facts);
  return new;
exception when others then
  -- Never block delivery because of telemetry. No customer data in diagnostics.
  raise warning 'decision capture failed for % (%)',tg_table_name,sqlstate;
  return new;
end $$;
revoke all on function decision_history.capture() from public, anon, authenticated;

create function public.inbox_decision_history(p_client text,p_surface text,p_subject uuid)
returns jsonb language plpgsql stable security definer set search_path = pg_catalog, pg_temp as $$
begin
  perform public.anna_assert_operator();
  return coalesce((select jsonb_agg(jsonb_build_object(
    'at',x.recorded_at,'decision',x.decision,'reason',x.rationale,
    'evidence',x.evidence - 'body_hash' - 'input_id') order by x.seq desc)
    from (select * from decision_history.entries where client_id=p_client and surface=p_surface and subject=p_subject
          order by seq desc limit 10) x),'[]'::jsonb);
end $$;
revoke all on function public.inbox_decision_history(text,text,uuid) from public, anon, authenticated;
grant execute on function public.inbox_decision_history(text,text,uuid) to authenticated, service_role;

-- AFTER triggers see the actual accepted write and roll back with it.
create trigger capture_decision after insert or update of icp_score,icp_reasoning,scorer_version,scored_at,connection_sent_at,score_frozen_at,skip_reason on public.outreach_prospects
  for each row execute function decision_history.capture();
create trigger capture_inbound_judgement after update of enrichment_data on public.outreach_prospects
  for each row when (new.trigger_type='inbound_request' and (old.enrichment_data->'judge_reason',old.enrichment_data->'judge_score') is distinct from
    (new.enrichment_data->'judge_reason',new.enrichment_data->'judge_score')) execute function decision_history.capture();
create trigger capture_decision after insert or update of reply_intent,reply_intent_model,reply_intent_at,reply_intent_basis,draft_evidence,ai_model,qa_decision on public.outreach_messages
  for each row execute function decision_history.capture();
create trigger capture_decision after insert or update of intent,reason,classified_at on public.outreach_email_reply_intent
  for each row execute function decision_history.capture();
create trigger capture_decision after insert on public.rise_supply_events
  for each row when (new.prospect_id is not null and new.decision_reason is not null) execute function decision_history.capture();
create trigger capture_decision after insert or update of prospect_id,decision,decision_reason,gate_status on public.swishdm_lead_candidates
  for each row when (new.prospect_id is not null) execute function decision_history.capture();
create trigger capture_decision after insert or update of verdict,reason,surfaced_prospect_id on public.inbound_triage_log
  for each row execute function decision_history.capture();
create trigger capture_decision after insert or update of status,blocked_reason,policy_version,expected_revision on public.outreach_agent_actions
  for each row execute function decision_history.capture();
create trigger capture_decision after insert or update of context on public.ops_drafts
  for each row execute function decision_history.capture();
create trigger capture_decision after insert or update of composite_score,why_score,scored_at,icp_fit_score,gap_score,virality_score on public.lm_idea_candidates
  for each row execute function decision_history.capture();
create trigger capture_decision after insert or update of icp_score,score_breakdown,planned_format on public.client_ideas
  for each row execute function decision_history.capture();
create trigger capture_decision after insert or update of scheduled_at,taxonomy on public.carousel_drafts
  for each row execute function decision_history.capture();
create trigger capture_decision after insert or update of brief on public.transcripts
  for each row execute function decision_history.capture();
create trigger capture_decision after insert or update of decision,reason,market_validation,post_by on public.swishdm_trend_events
  for each row execute function decision_history.capture();
notify pgrst,'reload schema';
