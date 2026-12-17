-- Public game deltas only. No network I/O inside the board transaction.
begin;

create table private_community.pixel_outbox (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references private_community.pixel_events,
  revision integer not null,
  body jsonb not null,
  available_at timestamptz not null default clock_timestamp(),
  lease uuid,
  attempts integer not null default 0,
  unique (event_id,revision)
);
alter table private_community.pixel_outbox enable row level security;
revoke all on private_community.pixel_outbox from public,anon,authenticated,service_role;
create index pixel_ready_delivery on private_community.pixel_outbox(available_at,id);

-- The existing RPC locks the event and advances its cursor before updating
-- cells. Accumulate even a multi-cell undo into ONE atomic envelope.
create function private_community.pixel_queue_change() returns trigger
language plpgsql security definer set search_path='' as $$
begin
  if tg_table_name='pixel_events' then
    insert into private_community.pixel_outbox(event_id,revision,body)
      values(new.id,new.revision,jsonb_build_object(
        'eventId',new.id,'revision',new.revision,'status',new.status,
        'cooldown',new.cooldown,'fullBoard',new.moves>=250000,'cells','[]'::jsonb));
  else
    update private_community.pixel_outbox set body=jsonb_set(body,'{cells}',
      (body->'cells') || jsonb_build_array(jsonb_build_array(new.x,new.y,new.color)))
      where event_id=new.event_id and revision=new.revision;
    if not found then raise exception 'MISSING_EVENT_REVISION'; end if;
  end if;
  return null;
end $$;
revoke all on function private_community.pixel_queue_change() from public,anon,authenticated,service_role;
create trigger pixel_stream_event after insert or update of revision on private_community.pixel_events
  for each row execute function private_community.pixel_queue_change();
create trigger pixel_stream_cell after insert or update of revision on private_community.pixel_cells
  for each row execute function private_community.pixel_queue_change();

create function public.pixel_stream_current() returns uuid
language sql stable security definer set search_path='' as $$
  select id from private_community.pixel_events where status<>'archived'
  order by (status in ('active','paused')) desc,created_at desc limit 1
$$;

-- Crash after publish but before ACK: reclaim the same immutable delivery
-- ID. Waiting rows remain durable during an outage. No user-supplied payload.
create function public.pixel_claim_delivery() returns jsonb
language plpgsql security definer set search_path='' as $$
declare batch uuid := gen_random_uuid(); result jsonb;
begin
  with ready as (
    select id from private_community.pixel_outbox where available_at<=statement_timestamp()
    order by available_at,id limit 16 for update skip locked
  ), claimed as (
    update private_community.pixel_outbox q
      set lease=batch, attempts=attempts+1,
          available_at=clock_timestamp()+make_interval(secs=>least(300,20*(1<<least(attempts,4))))
      from ready where q.id=ready.id
      returning q.id,q.revision,q.body
  )
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'body',body) order by revision),'[]')
    into result from claimed;
  return jsonb_build_object('lease',batch,'items',result);
end $$;

create function public.pixel_ack_delivery(p_lease uuid,p_ids uuid[]) returns integer
language plpgsql security definer set search_path='' as $$
declare acked integer;
begin
  -- Only acknowledged envelopes in this lease, never game history.
  delete from private_community.pixel_outbox where lease=p_lease and id=any(p_ids);
  get diagnostics acked=row_count;
  return acked;
end $$;

create function public.admin_pixel_cooldown(p_actor text,p_args jsonb) returns jsonb
language plpgsql security definer set search_path='' as $$
declare e private_community.pixel_events; seconds int; summary jsonb;
begin
  if nullif(btrim(p_actor),'') is null or length(p_actor)>128 then raise insufficient_privilege; end if;
  if jsonb_typeof(p_args) is distinct from 'object' or
     p_args->'confirm' is distinct from 'true'::jsonb or
     jsonb_typeof(p_args->'cooldown') is distinct from 'number' or
     (p_args->>'cooldown') !~ '^[1-9][0-9]{0,4}$' or
     p_args - array['eventId','cooldown','confirm'] <> '{}'::jsonb then
    raise exception 'INVALID_CONFIG';
  end if;
  seconds := (p_args->>'cooldown')::int;
  if seconds>86400 then raise exception 'INVALID_CONFIG'; end if;
  select * into e from private_community.pixel_events where id=(p_args->>'eventId')::uuid for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  if e.status not in ('active','paused') then raise exception 'INVALID_STATE'; end if;
  summary:=jsonb_build_object('eventId',e.id,'revision',e.revision,
    'previous',e.cooldown,'cooldown',seconds,'status',e.status);
  if e.cooldown=seconds then return summary; end if;
  -- next_at = last accepted placement + current interval. Keep historical
  -- move receipts immutable, including undone moves. Indexed by event.
  update private_community.pixel_players
    set next_at=next_at+make_interval(secs=>seconds-e.cooldown) where event_id=e.id;
  update private_community.pixel_events set cooldown=seconds,revision=revision+1 where id=e.id;
  summary:=summary || jsonb_build_object('revision',e.revision+1);
  insert into private_community.admin_audit_log(actor_id,actor_kind,action_key,target_type,target_id,details)
    values(p_actor,'firebase_owner','pixel.cooldown','permission','pixel.'||e.id,summary);
  return summary;
end $$;

revoke all on function public.pixel_stream_current(), public.pixel_claim_delivery(),
  public.pixel_ack_delivery(uuid,uuid[]),public.admin_pixel_cooldown(text,jsonb)
  from public,anon,authenticated,service_role;
grant execute on function public.pixel_stream_current(), public.pixel_claim_delivery(),
  public.pixel_ack_delivery(uuid,uuid[]),public.admin_pixel_cooldown(text,jsonb) to service_role;
commit;
