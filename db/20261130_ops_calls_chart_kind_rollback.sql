-- Rollback for 20261130_ops_calls_chart_kind.sql. Fails if a calls_chart row still
-- exists (the check would reject it): discard and delete those rows first.
drop index if exists public.ops_drafts_calls_chart_month_uq;
alter table public.ops_drafts drop constraint ops_drafts_kind_check;
alter table public.ops_drafts add constraint ops_drafts_kind_check
  check (kind = any (array[
    'escalation'::text, 'update'::text, 'newsjack'::text, 'weekly_report'::text,
    'comment_reply'::text, 'comment_outbound'::text, 'booking'::text,
    'precall_email'::text, 'manual_invite'::text, 'task'::text, 'leads_ballot'::text,
    'audn_recommendation'::text, 'conversation_takeover'::text,
    'sales_followup_email'::text, 'sales_call_brief'::text]));
