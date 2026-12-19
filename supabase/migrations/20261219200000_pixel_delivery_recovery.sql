-- An immutable outbox ID survives transport retries. Parking never removes a move.
begin;
alter table private_community.pixel_outbox add column parked_at timestamptz;
create index pixel_pending_lease on private_community.pixel_outbox(available_at)
  where parked_at is null and lease is not null;

-- Only the owner and server-side claim path can change the parking state.
-- The scheduler also uses this before HTTP, so a final timeout needs no remote call.
create function private_community.pixel_delivery_due() returns boolean
language plpgsql security invoker set search_path='' as $$
declare
  tick timestamptz := clock_timestamp();
begin
  if not exists (select from private_community.pixel_outbox
      where parked_at is null and available_at<=tick) then return false; end if;
  update private_community.pixel_outbox set parked_at=tick,lease=null
    where parked_at is null and attempts>=5 and available_at<=tick;
  -- Commit parking before invoking an Edge worker on a separate connection.
  if found then return false; end if;
  -- One publisher at a time. Do not overtake a lease awaiting ACK or backoff.
  return not exists (select from private_community.pixel_outbox
      where parked_at is null and lease is not null and available_at>tick)
    and exists (select from private_community.pixel_outbox
      where parked_at is null and available_at<=tick and attempts<5);
end $$;
revoke all on function private_community.pixel_delivery_due() from public,anon,authenticated,service_role;

create function private_community.pixel_take_batch(capacity integer) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
  batch uuid := gen_random_uuid();
  result jsonb := '[]';
begin
  -- Serialise the short claim transaction, never the network call.
  perform pg_advisory_xact_lock(42879,106);
  if capacity between 1 and 16 and private_community.pixel_delivery_due() then
    -- Isolate a repeatedly failing envelope from new healthy work.
    if exists(select from private_community.pixel_outbox where parked_at is null and attempts>0) then
      capacity:=1;
    end if;
    with ready as (
      select q.id from private_community.pixel_outbox q
        where q.parked_at is null and q.available_at<=clock_timestamp() and q.attempts<5
        order by (q.attempts>0) desc,q.revision,q.event_id limit capacity for update
    ), claimed as (
      update private_community.pixel_outbox q
        set lease=batch, attempts=q.attempts+1,
            available_at=clock_timestamp()+make_interval(secs=>least(300,20*(1<<q.attempts)))
        from ready where q.id=ready.id
        returning q.id,q.event_id,q.revision,q.body
    )
    select coalesce(jsonb_agg(jsonb_build_object('id',id,'body',body)
        order by revision,event_id),'[]') into result from claimed;
  end if;
  return jsonb_build_object('lease',batch,'items',result,'handoff',true);
end $$;
revoke all on function private_community.pixel_take_batch(integer) from public,anon,authenticated,service_role;

create or replace function public.pixel_claim_delivery() returns jsonb
language plpgsql security definer set search_path='' as $$
begin
  return private_community.pixel_take_batch(16);
end $$;

create or replace function public.pixel_ack_delivery(p_lease uuid,p_ids uuid[]) returns integer
language plpgsql security definer set search_path='' as $$
declare acked integer;
begin
  -- Only delete successfully delivered transient envelopes of the CURRENT lease.
  delete from private_community.pixel_outbox
    where lease=p_lease and id=any(p_ids) and parked_at is null and available_at>clock_timestamp();
  get diagnostics acked=row_count;
  return acked;
end $$;

-- A second move may have committed while the first request was in Ably.
-- Hand off under the same lock to avoid a redundant poll in the common case.
create function public.pixel_finish_delivery(p_lease uuid,p_ids uuid[]) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
  n integer;
  follow_up jsonb;
begin
  perform pg_advisory_xact_lock(42879,106);
  n:=public.pixel_ack_delivery(p_lease,p_ids);
  if n>0 and n<16 and n=cardinality(p_ids) then
    follow_up:=private_community.pixel_take_batch(16-n);
  end if;
  return jsonb_build_object('acked',n,'next',follow_up);
end $$;
revoke all on function public.pixel_finish_delivery(uuid,uuid[]) from public,anon,authenticated;
grant execute on function public.pixel_finish_delivery(uuid,uuid[]) to service_role;
commit;
