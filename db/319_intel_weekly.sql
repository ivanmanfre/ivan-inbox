-- Ivan Inbox / Intel / Weekly review. Only the operator can answer.
-- The service may publish a small batch and read decisions. It cannot answer.
create schema intel_weekly;
revoke all on schema intel_weekly from public, anon, authenticated, service_role;
create table intel_weekly.examples (
 id uuid primary key default gen_random_uuid(),
 week_start date not null,
 slot smallint not null check (slot between 1 and 4),
 sample text not null unique check (sample ~ '^[0-9a-f]{64}$'),
 person text not null check (person ~ '^[0-9a-f]{64}$'),
 kind text not null check(kind in ('edit','reply')),
 lane text not null check(lane in ('ivan','risedtc','swishdm')),
 focus text not null,
 before_text text check(length(before_text) between 1 and 1100),
 after_text text check(length(after_text) between 1 and 1100),
 asked_at timestamptz not null default now(),
 required_at timestamptz,
 decision text,
 decided_at timestamptz,
 decided_by uuid,
 unique(week_start, slot), unique(week_start,person),
 check((kind='edit' and lane='ivan' and focus in ('multiple_questions','long_followup'))
    or (kind='reply' and focus in ('price','proof','deliver','overview'))),
 check(decision is null or decision='skip'
    or (kind='edit' and decision in ('preference','one_off','fact','strategy'))
    or (kind='reply' and decision in ('optional','covered','missing'))),
 check((decision is null)=(decided_at is null) and (decision is null)=(decided_by is null))
);
alter table intel_weekly.examples enable row level security;
revoke all on intel_weekly.examples from public,anon,authenticated,service_role;

-- The batch rolls over Sunday at 09:00 Warsaw, including across daylight saving.
create function intel_weekly.week_start() returns date language sql stable
set search_path = pg_catalog as $$
 select (date_trunc('week', (now() at time zone 'Europe/Warsaw') + interval '15 hours')::date - 1)
$$;
revoke all on function intel_weekly.week_start() from public, anon, authenticated, service_role;

create function public.intel_weekly_sync_v1(p_rows jsonb default null)
returns jsonb language plpgsql security definer
set search_path=pg_catalog,pg_temp set statement_timeout='5s' as $$
declare
 w date := intel_weekly.week_start();
begin
 if auth.role() is distinct from 'service_role' then raise insufficient_privilege; end if;
 if p_rows is not null then
   if jsonb_typeof(p_rows)<>'array' or jsonb_array_length(p_rows) not between 1 and 4 then
      raise exception 'invalid batch';
   end if;
   perform pg_advisory_xact_lock(hashtext('intel_weekly_v1'));
   if not exists (select from intel_weekly.examples where week_start=w) then
     if exists (select from jsonb_array_elements(p_rows) r where r->>'week' is distinct from w::text
               or nullif(btrim(r->>'before'),'') is null or nullif(btrim(r->>'after'),'') is null) then
       raise exception 'stale or empty example';
     end if;
     insert into intel_weekly.examples(week_start,slot,sample,person,kind,lane,focus,before_text,after_text)
     select w,n,r->>'sample',r->>'person',r->>'kind',r->>'lane',r->>'focus',r->>'before',r->>'after'
     from jsonb_array_elements(p_rows) with ordinality as x(r,n);
   end if;
 end if;
 -- Retain the answer and fingerprint, drop the excerpts once a new week opens.
 update intel_weekly.examples set before_text=null,after_text=null where week_start<w and before_text is not null;
 return jsonb_build_object('week',w,'items',coalesce((
    select jsonb_agg(jsonb_build_object('id',id,'week',week_start,'sample',sample,'person',person,
      'kind',kind,'lane',lane,'focus',focus,'decision',decision,'decided_at',decided_at) order by week_start,slot)
    from intel_weekly.examples where week_start>=w-98
 ),'[]'::jsonb));
end $$;
revoke all on function public.intel_weekly_sync_v1(jsonb) from public,anon,authenticated;
grant execute on function public.intel_weekly_sync_v1(jsonb) to service_role;

-- The current user must be on the Ivan operator roster, just as on the Intel desk.
-- The buyer's answer remains hidden until the requirement has been recorded.
create function public.intel_weekly_v1(p_id uuid default null,p_choice text default null)
returns jsonb language plpgsql security definer
set search_path=pg_catalog,pg_temp set statement_timeout='5s' as $$
declare
 w date := intel_weekly.week_start();
 item intel_weekly.examples%rowtype;
begin
 if auth.uid() is null or auth.role() is distinct from 'authenticated' then raise insufficient_privilege; end if;
 perform public.anna_assert_operator();
 if (p_id is null) <> (p_choice is null) then raise exception 'incomplete answer'; end if;
 if p_id is not null then
   select * into item from intel_weekly.examples where week_start=w and id=p_id for update;
   if not found then raise exception 'batch changed'; end if;
   if item.decision is not null then
     if item.decision<>p_choice then raise exception 'already answered'; end if;
   elsif p_choice='required' and item.kind='reply' then
     update intel_weekly.examples set required_at=coalesce(required_at,now()) where id=item.id;
   elsif p_choice='skip' or
     (item.kind='edit' and p_choice in ('preference','one_off','fact','strategy')) or
     (item.kind='reply' and item.required_at is null and p_choice='optional') or
     (item.kind='reply' and item.required_at is not null and p_choice in ('covered','missing')) then
     update intel_weekly.examples set decision=p_choice,decided_at=now(),decided_by=auth.uid() where id=item.id;
   else raise exception 'answer unavailable'; end if;
 end if;
 return jsonb_build_object('week',w,'items',coalesce((
   select jsonb_agg(jsonb_strip_nulls(jsonb_build_object(
     'id',id,'kind',kind,'lane',lane,'focus',focus,'decision',decision,
     'before',case when decision is null then before_text end,
     'after',case when decision is null and (kind='edit' or required_at is not null) then after_text end
   )) order by slot) from intel_weekly.examples where week_start=w
 ),'[]'::jsonb));
end $$;
revoke all on function public.intel_weekly_v1(uuid,text) from public,anon,service_role;
grant execute on function public.intel_weekly_v1(uuid,text) to authenticated;
notify pgrst, 'reload schema';
