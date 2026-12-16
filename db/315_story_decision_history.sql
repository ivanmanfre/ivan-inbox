-- The radar writes its decision first. A second PATCH can attach this run's
-- market check. A previous run's buyer argument must not explain a new hold.
set local lock_timeout = '2s';
create function decision_history.capture_story() returns trigger
language plpgsql security definer set search_path = pg_catalog, pg_temp as $$
declare
  validation jsonb;
  choice text := 'Story · '||new.decision;
  reason text := nullif(left(btrim(new.reason),600),'');
  facts jsonb;
  prev jsonb;
begin
  if choice is null then return new; end if;
  if tg_op='INSERT' or new.market_validation is distinct from old.market_validation then
    validation:=new.market_validation;
  elsif (new.decision,new.reason,new.post_by,new.scores,new.run_id) is not distinct from
        (old.decision,old.reason,old.post_by,old.scores,old.run_id) then return new;
  end if;
  if reason is null and new.decision='hot' and validation->>'status'='validated' then
    reason:=nullif(left(btrim(validation->>'buyer_reason'),600),'');
  end if;
  facts:=jsonb_strip_nulls(jsonb_build_object(
    'fit',new.scores->'fit','heat',new.scores->'heat','due',new.post_by,
    'check',validation->>'status','signal',validation->>'traction_route',
    'people',validation->'independent_people','threads',validation->'original_threads',
    'source_time',validation->>'validated_at',
    'buyer',case when validation->>'buyer_reason' is distinct from reason
                 then nullif(left(validation->>'buyer_reason',400),'') end));
  if tg_op='UPDATE' then
    select jsonb_build_array(e.decision,e.rationale,e.evidence) into prev
      from decision_history.entries e where e.client_id='swishdm' and e.surface='story' and e.subject=new.id
      order by e.seq desc limit 1;
    if prev=jsonb_build_array(choice,reason,facts) then return new; end if;
  end if;
  insert into decision_history.entries(client_id,surface,subject,decision,rationale,evidence)
    values('swishdm','story',new.id,choice,reason,facts);
  return new;
exception when others then
  raise warning 'story decision capture failed (%)',sqlstate;
  return new;
end $$;
revoke all on function decision_history.capture_story() from public, anon, authenticated;
create or replace trigger capture_decision after insert or update of decision,reason,market_validation,post_by,scores,run_id on public.swishdm_trend_events
  for each row execute function decision_history.capture_story();
