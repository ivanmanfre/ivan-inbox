-- 20261130: ops_drafts kind 'calls_chart' (monthly booked-calls image)
--
-- On the 1st of each month at 07:00 Warsaw an n8n job renders one booked-calls
-- image per client and stages it here with approved_at NULL. Nothing posts until
-- Ivan approves the card; the Ops Drafts -> Slack dispatcher then posts the body
-- with the image (context.image_url) to the card's own slack_channel.
-- Every existing kind is kept. calls_chart always names its channel, so it does NOT
-- join the kinds that may carry a null slack_channel.

alter table public.ops_drafts drop constraint ops_drafts_kind_check;
alter table public.ops_drafts add constraint ops_drafts_kind_check
  check (kind = any (array[
    'escalation'::text, 'update'::text, 'newsjack'::text, 'weekly_report'::text,
    'comment_reply'::text, 'comment_outbound'::text, 'booking'::text,
    'precall_email'::text, 'manual_invite'::text, 'task'::text, 'leads_ballot'::text,
    'audn_recommendation'::text, 'conversation_takeover'::text,
    'sales_followup_email'::text, 'sales_call_brief'::text, 'calls_chart'::text]));

-- One card per client per month, whatever happened to it (pending, sent or
-- discarded). The job checks first; this is the backstop for a double run.
create unique index if not exists ops_drafts_calls_chart_month_uq
  on public.ops_drafts (client_id, (context->>'month'))
  where kind = 'calls_chart';
