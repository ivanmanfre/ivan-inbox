-- Additive rollout. One transaction spans the original operator rules, any
-- associated queue changes and the receipt. No new definer privileges.
create function public.operator_set_schedule_date_checked(
  p_gate text, p_draft_id uuid, p_scheduled_at timestamptz,
  p_expected_client_id text, p_expected_updated_at timestamptz
) returns jsonb language plpgsql security invoker
set search_path = '' set lock_timeout = '3s' as $$
declare
  d public.carousel_drafts%rowtype;
  result jsonb;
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
  return result || jsonb_build_object('id',d.id,'client_id',d.client_id,'updated_at',d.updated_at,'scheduled_at',d.scheduled_at,
    'board_visible',d.board_visible,'status',d.status);
end
$$;

create function public.operator_set_board_visible_checked(
  p_gate text, p_draft_id uuid, p_visible boolean,
  p_expected_client_id text, p_expected_updated_at timestamptz
) returns jsonb language plpgsql security invoker
set search_path = '' set lock_timeout = '3s' as $$
declare
  d public.carousel_drafts%rowtype;
  result jsonb;
begin
  if auth.uid() is null or not public.cb34_p2_operator_lane_allowed(p_expected_client_id)
    then raise exception 'unauthorized' using errcode = '42501'; end if;
  -- Swish has its own board lock, QA checks and compare-and-swap.
  if p_expected_client_id is null or p_expected_client_id not in ('arch','risedtc') or
     p_expected_updated_at is null or p_visible is null then
    return jsonb_build_object('ok',false,'error','version_conflict');
  end if;
  select * into d from public.carousel_drafts where id = p_draft_id for update;
  if not found or d.client_id is distinct from p_expected_client_id or
     d.updated_at is distinct from p_expected_updated_at or d.published_at is not null then
    return jsonb_build_object('ok',false,'error','version_conflict');
  end if;
  result := public.operator_set_board_visible(p_gate,p_draft_id,p_visible);
  if (result->>'ok') is distinct from 'true' then return result; end if;
  select * into strict d from public.carousel_drafts where id = p_draft_id;
  if d.client_id is distinct from p_expected_client_id or d.updated_at is null or d.updated_at = p_expected_updated_at or
     d.board_visible is distinct from p_visible then raise exception 'board change not confirmed'; end if;
  return result || jsonb_build_object('id',d.id,'client_id',d.client_id,'updated_at',d.updated_at,'scheduled_at',d.scheduled_at,
    'board_visible',d.board_visible,'status',d.status);
end
$$;

create function public.operator_edit_draft_body_checked(
  p_gate text, p_draft_id uuid, p_body text,
  p_expected_client_id text, p_expected_updated_at timestamptz
) returns jsonb language plpgsql security invoker
set search_path = '' set lock_timeout = '3s' as $$
declare
  d public.carousel_drafts%rowtype;
  result jsonb;
  tax jsonb;
begin
  if auth.uid() is null or not public.cb34_p2_operator_lane_allowed(
    case when p_expected_client_id = 'swishdm' then 'ivan' else p_expected_client_id end
  ) then raise exception 'unauthorized' using errcode = '42501'; end if;
  if p_expected_client_id is null or p_expected_client_id not in ('arch','risedtc','swishdm')
     or p_expected_updated_at is null then
    return jsonb_build_object('ok',false,'error','version_conflict');
  end if;
  select * into d from public.carousel_drafts where id = p_draft_id for update;
  if not found or d.client_id is distinct from p_expected_client_id or
     d.updated_at is distinct from p_expected_updated_at or d.published_at is not null then
    return jsonb_build_object('ok',false,'error','version_conflict');
  end if;
  result := public.operator_edit_draft_body(p_gate,p_draft_id,p_body);
  if (result->>'ok') is distinct from 'true' then return result; end if;
  -- Stamp only an accepted edit, inside the same transaction. Use the actual
  -- stored metadata, including changes made by existing body triggers.
  select taxonomy into strict tax from public.carousel_drafts where id = p_draft_id;
  if jsonb_typeof(tax) = 'string' then
    if pg_input_is_valid(tax #>> '{}','jsonb') and left(btrim(tax #>> '{}'),1) = '{' then
      tax := (tax #>> '{}')::jsonb;
    else
      tax := jsonb_build_object('structure_used',tax);
    end if;
  end if;
  update public.carousel_drafts
    set taxonomy = (case when jsonb_typeof(tax) = 'object' then tax else '{}'::jsonb end)
      || jsonb_build_object('human_edited',true,'human_edited_at',clock_timestamp())
    where id = p_draft_id and client_id = p_expected_client_id and post_body = p_body
    returning * into strict d;
  if d.updated_at is null or d.updated_at = p_expected_updated_at or d.post_body is distinct from p_body then raise exception 'edit not confirmed'; end if;
  return result || jsonb_build_object('id',d.id,'client_id',d.client_id,'updated_at',d.updated_at);
end
$$;

revoke all on function public.operator_edit_draft_body_checked(text,uuid,text,text,timestamptz),
  public.operator_set_board_visible_checked(text,uuid,boolean,text,timestamptz),
  public.operator_set_schedule_date_checked(text,uuid,timestamptz,text,timestamptz) from public, anon, service_role;
grant execute on function public.operator_edit_draft_body_checked(text,uuid,text,text,timestamptz),
  public.operator_set_board_visible_checked(text,uuid,boolean,text,timestamptz),
  public.operator_set_schedule_date_checked(text,uuid,timestamptz,text,timestamptz) to authenticated;
notify pgrst, 'reload schema';
