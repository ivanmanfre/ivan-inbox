create or replace function public.operator_set_schedule_date_checked(
  p_gate text, p_draft_id uuid, p_scheduled_at timestamptz,
  p_expected_client_id text, p_expected_updated_at timestamptz
) returns jsonb language plpgsql security invoker
set search_path = '' set lock_timeout = '3s' as $$
declare
  d public.carousel_drafts%rowtype;
  result jsonb;
  owner_pull boolean;
begin
  if auth.uid() is null or not public.cb34_p2_operator_lane_allowed(
      case when p_expected_client_id in ('risedtc','arch') then p_expected_client_id else 'ivan' end
  ) then raise exception 'unauthorized' using errcode = '42501'; end if;
  if p_expected_updated_at is null or coalesce(p_expected_client_id,'ivan') not in ('ivan','arch','risedtc','swishdm') then
    return jsonb_build_object('ok',false,'error','version_conflict');
  end if;
  -- Same order as the owner pull and publisher claim, including when a
  -- previously undated draft has just acquired a pending queue entry.
  if coalesce(p_expected_client_id,'ivan') = 'ivan' then
    perform pg_advisory_xact_lock(hashtextextended('content-plan:ivan',0));
  end if;
  perform 1 from public.scheduled_posts where clickup_task_id = p_draft_id::text order by id for update;
  select * into d from public.carousel_drafts where id = p_draft_id for update;
  if not found or d.client_id is distinct from p_expected_client_id or
     d.updated_at is distinct from p_expected_updated_at or d.published_at is not null then
    return jsonb_build_object('ok',false,'error','version_conflict');
  end if;
  -- Check after acquiring the publisher locks. A claimed post cannot be
  -- rescheduled by changing its draft or by moving only pending rows.
  if exists (select from public.scheduled_posts where clickup_task_id = p_draft_id::text
             and (status = 'posted' or posted_at is not null)) then
    return jsonb_build_object('ok',false,'error','already_published');
  end if;
  if exists (select from public.scheduled_posts where clickup_task_id = p_draft_id::text
             and status in ('posting','queued_v2')) then
    return jsonb_build_object('ok',false,'error','posting');
  end if;
  owner_pull := p_scheduled_at is null and d.client_id is null and d.status is not distinct from 'scheduled';
  -- The existing publisher cancels its queue only for the NULL owner.
  -- Never clear the date of an explicit 'ivan' scheduled row while leaving a queued copy.
  if d.client_id = 'ivan' and d.status = 'scheduled' and p_scheduled_at is null then
    return jsonb_build_object('ok',false,'error','bad_status');
  end if;
  result := public.operator_set_schedule_date(p_gate,p_draft_id,p_scheduled_at);
  if (result->>'ok') is distinct from 'true' then return result; end if;
  select * into strict d from public.carousel_drafts where id = p_draft_id;
  if d.client_id is distinct from p_expected_client_id or d.updated_at is null or d.updated_at = p_expected_updated_at or
     (p_scheduled_at is null) <> (d.scheduled_at is null) then
    raise exception 'date write not confirmed';
  end if;
  if owner_pull and ((result->'pulled') is distinct from 'true'::jsonb or d.status is distinct from 'review') then
    raise exception 'cancellation not confirmed';
  end if;
  if exists (select from public.scheduled_posts where clickup_task_id = p_draft_id::text
             and (status in ('posting','posted','queued_v2') or posted_at is not null
               or (status='pending' and (owner_pull or scheduled_at is distinct from d.scheduled_at)))) then
    raise exception 'inconsistent schedule';
  end if;
  return result || jsonb_build_object('pulled',owner_pull,'id',d.id,'client_id',d.client_id,'updated_at',d.updated_at,'scheduled_at',d.scheduled_at,
    'board_visible',d.board_visible,'status',d.status);
end
$$;


-- STABLE keeps the rendered post and its revision in the same read snapshot.
-- Never attach an unrelated lane's version to an unresolvable Plan entry.
create function public.content_plan_week_checked(p_account text)
returns jsonb language plpgsql stable security invoker set search_path = '' as $$
declare
  plan jsonb;
  weeks jsonb;
begin
  if auth.uid() is null or p_account is null or p_account not in ('ivan','arch','risedtc','swishdm') then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  plan := case when p_account='swishdm' then public.content_plan_week_onboarding(p_account)
               else public.content_plan_week(p_account) end;
  if (plan->>'account') is distinct from p_account or jsonb_typeof(plan->'weeks') is distinct from 'array' then
    raise exception 'invalid calendar account or weeks';
  end if;
  select jsonb_agg(w.item || jsonb_build_object('posts',(
    select coalesce(jsonb_agg(case when d.id is null then p.item - 'updated_at'
        else p.item || jsonb_build_object('updated_at',d.updated_at) end order by p.ord),'[]'::jsonb)
    from jsonb_array_elements(w.item->'posts') with ordinality as p(item,ord)
    left join public.carousel_drafts d on d.id=(p.item->>'draft_id')::uuid
      and d.client_id is not distinct from nullif(p_account,'ivan')
  )) order by w.ord) into weeks
  from jsonb_array_elements(plan->'weeks') with ordinality as w(item,ord);
  return jsonb_set(plan,'{weeks}',coalesce(weeks,'[]'::jsonb));
end
$$;

-- Match the existing verdict lock order and preserve its learning effects.
-- The client can only schedule the exact owner revision returned by approval.
create function public.cb39_approve_checked(
  p_draft uuid, p_expected_client_id text, p_expected_updated_at timestamptz,
  p_invocation uuid default null, p_ms_to_verdict integer default null
) returns jsonb language plpgsql security invoker
set search_path = '' set lock_timeout='3s' as $$
declare
  d public.carousel_drafts%rowtype;
  lane text := coalesce(p_expected_client_id,'ivan');
  result jsonb;
begin
  if auth.uid() is null or public.cb39_lane_ok(lane) is not true
     or public.cb34_p2_operator_lane_allowed(lane) is not true then
    raise exception 'unauthorized' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('cb39-verdict:' || p_draft::text,0));
  select * into d from public.carousel_drafts where id=p_draft for update;
  if not found or p_expected_updated_at is null or d.updated_at is distinct from p_expected_updated_at
     or d.client_id is distinct from p_expected_client_id or d.published_at is not null
     or d.status is null or d.status not in ('review','error') then
    return jsonb_build_object('ok',false,'error','version_conflict');
  end if;
  result := public.cb39_verdict_set(p_draft,'keep','{}'::text[],null,p_invocation,p_ms_to_verdict);
  if (result->>'draft_id') is distinct from p_draft::text or (result->>'client_id') is distinct from lane
     or coalesce(result->>'verdict','') not in ('keep','edited') then
    raise exception 'approval not confirmed';
  end if;
  select * into strict d from public.carousel_drafts where id=p_draft;
  if d.client_id is distinct from p_expected_client_id or d.published_at is not null or d.updated_at is null
     or (p_expected_client_id is null and (d.status is distinct from 'approved'
       or d.updated_at=p_expected_updated_at or (result->>'draft_action') is distinct from 'approved')) then
    raise exception 'approval not confirmed';
  end if;
  return result || jsonb_build_object('draft_updated_at',d.updated_at);
end
$$;

revoke all on function public.content_plan_week_checked(text),
  public.cb39_approve_checked(uuid,text,timestamptz,uuid,integer) from public,anon,service_role;
grant execute on function public.content_plan_week_checked(text),
  public.cb39_approve_checked(uuid,text,timestamptz,uuid,integer) to authenticated;
notify pgrst,'reload schema';
