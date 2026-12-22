-- Local Preview only. The public surface is one authenticated RPC.
begin;
create table private_community.room_attempts (
  actor uuid not null references public.community_profiles(user_id) on delete cascade,
  attempted_at timestamptz not null default clock_timestamp()
);
create index room_attempt_window on private_community.room_attempts(actor,attempted_at);
create table private_community.room_receipts (
  actor uuid references public.community_profiles(user_id) on delete cascade,
  request uuid,
  args jsonb not null,
  room uuid not null,
  created_at timestamptz not null default clock_timestamp(),
  primary key(actor,request)
);
create index room_receipt_window on private_community.room_receipts(actor,created_at);
alter table private_community.room_attempts enable row level security;
alter table private_community.room_receipts enable row level security;
revoke all on private_community.room_attempts,private_community.room_receipts
  from public,anon,authenticated,service_role;

-- Like Battleship, do not revive a code match after block/unblock.
create function private_community.close_code_board() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  update private_community.friend_rooms r set expires_at=clock_timestamp()
    from private_community.room_codes c where r.admission=c.id and r.result is null
    and r.expires_at>clock_timestamp() and
    ((c.host=new.blocker and c.guest=new.peer) or (c.host=new.peer and c.guest=new.blocker));
  return new;
end $$;
create trigger close_code_board after insert or update of lifted_at on private_community.friend_blocks
  for each row when (new.lifted_at is null) execute function private_community.close_code_board();

-- First 24 random bits of a v4 UUID. Reject the incomplete final bucket.
create function private_community.room_digits() returns text
language plpgsql volatile security invoker set search_path='' as $$
declare
  bytes bytea;
  n int;
begin
  loop
    bytes:=uuid_send(gen_random_uuid());
    n:=get_byte(bytes,0)*65536+get_byte(bytes,1)*256+get_byte(bytes,2);
    exit when n<16000000;
  end loop;
  return lpad((n%1000000)::text,6,'0');
end $$;

-- The unique partial index decides collisions, including concurrent allocations.
-- Never release a number early on cancel/join. A pinned URL also checks the UUID.
create function private_community.allocate_room(kind text) returns uuid
language plpgsql security invoker set search_path='' as $$
declare
  digits text;
  allocated uuid;
begin
  for attempt in 1..16 loop
    digits:=private_community.room_digits();
    update private_community.room_codes set reserved=false
      where code=digits and reserved and expires_at<clock_timestamp()-interval '24 hours';
    insert into private_community.room_codes(host,game,code) values(auth.uid(),kind,digits)
      on conflict (code) where reserved do nothing returning id into allocated;
    if found then return allocated; end if;
  end loop;
  raise exception 'CODE_BUSY';
end $$;

-- No saved JSON responses. Re-authorize every read and every successful replay.
-- No streams, fleets or raw board state in admission or notification payloads.
create function private_community.room_summary(kind text, rid uuid) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare
  me uuid:=auth.uid();
  entry private_community.room_codes%rowtype;
  invitation private_community.friend_games%rowtype;
  board private_community.friend_rooms%rowtype;
  battle private_community.battleship_rooms%rowtype;
  host_id uuid;
  guest_id uuid;
  peer uuid;
  state text;
  deadline timestamptz;
  info jsonb:=jsonb_build_object('game',kind,'roomId',rid);
begin
  select * into entry from private_community.room_codes
    where id=rid and game=kind and me in (host,guest);
  if found then
    host_id:=entry.host;
    guest_id:=entry.guest;
    info:=info||jsonb_build_object('via','code');
    if guest_id is null then
      deadline:=entry.expires_at;
      state:=case when entry.cancelled then 'cancelled' when deadline<=clock_timestamp() then 'expired' else 'waiting' end;
      if state='waiting' then info:=info||jsonb_build_object('code',entry.code); end if;
    end if;
  elsif kind='xo' then
    select g.* into invitation from private_community.friend_games g
      join private_community.friend_links f on f.id=g.link
      where g.room_id=rid and f.accepted_at is not null and me in (f.sender,f.recipient);
    if not found then raise exception 'NOT_FOUND'; end if;
    host_id:=invitation.sender;
    select case when sender=host_id then recipient else sender end into guest_id
      from private_community.friend_links where id=invitation.link;
    if not found then raise exception 'NOT_FOUND'; end if;
    info:=info||jsonb_build_object('via','friend','inviteId',invitation.id);
    if invitation.status<>'accepted' then
      deadline:=invitation.expires_at;
      state:=case when invitation.status='declined' then 'declined'
                  when deadline<=clock_timestamp() then 'expired' else 'waiting' end;
    end if;
  end if;
  if state is null and kind='xo' then
    select * into board from private_community.friend_rooms where room_id=rid
      and (admission=entry.id or invite_id=invitation.id);
    if not found then raise exception 'NOT_FOUND'; end if;
    deadline:=board.expires_at;
    state:=case when deadline<=clock_timestamp() then 'expired'
                when board.result is null then 'playing' else 'finished' end;
    info:=info||jsonb_build_object('inviteId',board.invite_id,'revision',board.revision);
  elsif state is null and kind='battleship' then
    select * into battle from private_community.battleship_rooms b
      where b.id=rid and me in (b.owner_id,b.guest_id) and b.guest_id is not null;
    if not found then raise exception 'NOT_FOUND'; end if;
    host_id:=battle.owner_id;
    guest_id:=battle.guest_id;
    deadline:=battle.expires_at;
    state:=case when battle.status in ('waiting','placing','playing') and deadline<=clock_timestamp()
                  then 'expired' else battle.status end;
    info:=info||jsonb_build_object('via',case when battle.link is null then 'code' else 'friend' end,
                                  'revision',battle.revision);
  end if;
  peer:=case when me=host_id then guest_id else host_id end;
  if peer is not null and private_community.friend_card(peer) is null then raise exception 'NOT_FOUND'; end if;
  return info||jsonb_build_object('seat',case when me=host_id then 1 else 2 end,
    'status',state,'expiresAt',deadline,'peer',peer);
end $$;

-- Use the existing filtered inbox as the sole source of visible invitations.
-- Adding the reserved ID here also works with muted notifications and after F5.
create function public.room_invites() returns jsonb
language sql security definer set search_path='' as $$
  select coalesce(jsonb_agg(i.item || jsonb_build_object('roomId',g.room_id) order by i.pos),'[]'::jsonb)
  from jsonb_array_elements(public.friends_mvp('invites')) with ordinality as i(item,pos)
  join private_community.friend_games g on g.id=(i.item->>'id')::uuid
$$;
revoke all on function public.room_invites() from public,anon,authenticated,service_role;
grant execute on function public.room_invites() to authenticated;

create function public.game_room(
  p_action text, p_game text, p_room uuid default null, p_peer uuid default null,
  p_code text default null, p_request uuid default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  me uuid:=auth.uid();
  rid uuid:=p_room;
  fingerprint jsonb:=jsonb_build_array(p_action,p_game,p_room,p_peer);
  previous private_community.room_receipts%rowtype;
  entry private_community.room_codes%rowtype;
  response jsonb;
  unavailable constant jsonb:='{"error":"CODE_UNAVAILABLE"}';
  limited constant jsonb:='{"error":"RATE_LIMITED"}';
begin
  if me is null or private_community.friend_card(me) is null then raise exception 'PROFILE_REQUIRED'; end if;
  if p_game is null or p_game not in ('xo','battleship')
    or p_action is null or p_action not in ('create','join','invite','accept','decline','cancel','get')
    or (p_action='get')<>(p_request is null)
    or (p_action='invite')<>(p_peer is not null)
    or (p_action<>'join' and p_code is not null)
    or (p_action<>'join' and (p_action in ('accept','decline','cancel','get'))<>(p_room is not null))
  then raise exception 'INVALID_REQUEST'; end if;
  if p_action='get' then return private_community.room_summary(p_game,rid); end if;

  -- Actor quota and idempotency, then the existing pair lock, then game rows.
  perform pg_advisory_xact_lock(42401,hashtext(me::text));
  select * into previous from private_community.room_receipts where actor=me and request=p_request;
  if found then
    if previous.args<>fingerprint or (p_action='join' and not exists (
        select from private_community.room_codes where id=previous.room and guest=me and code=p_code))
    then raise exception 'REQUEST_CONFLICT'; end if;
    return private_community.room_summary(p_game,previous.room)||jsonb_build_object('replayed',true);
  end if;

  if p_action='create' then
    -- A guest deletion cascades to the game and reservation, but must
    -- not refund the host's creation quota. Successful receipts belong to the host.
    if (select count(*) from private_community.room_receipts
        where actor=me and args->>0='create' and created_at>clock_timestamp()-interval '10 minutes')>=5
      or exists(select from private_community.room_codes where host=me and game=p_game
        and guest is null and not cancelled and expires_at>clock_timestamp())
    then return limited; end if;
    rid:=private_community.allocate_room(p_game);
  elsif p_action='join' then
    -- Return values, NOT exceptions: otherwise failed guesses roll back the counter.
    delete from private_community.room_attempts where actor=me
      and attempted_at<=clock_timestamp()-interval '10 minutes';
    if (select count(*) from private_community.room_attempts where actor=me)>=10 then return limited; end if;
    insert into private_community.room_attempts(actor) values(me);
    if p_code is null or octet_length(p_code)<>6 or p_code !~ '^[0-9]{6}$' then return unavailable; end if;
    select * into entry from private_community.room_codes
      where code=p_code and reserved and game=p_game and (p_room is null or id=p_room)
        and host<>me and guest is null and not cancelled and expires_at>clock_timestamp();
    if not found then return unavailable; end if;
    rid:=entry.id;
    perform private_community.friend_pair_lock(me,entry.host);
    -- Both profiles may have changed during the pair or reservation lock wait.
    -- Re-read them in fresh statements at READ COMMITTED before claiming a seat.
    select * into entry from private_community.room_codes where id=rid for update;
    if not found or entry.guest is not null or entry.cancelled or entry.expires_at<=clock_timestamp()
      then return unavailable; end if;
    if private_community.friend_card(me) is null then raise exception 'PROFILE_REQUIRED'; end if;
    if private_community.friend_card(entry.host) is null then return unavailable; end if;
    update private_community.room_codes set guest=me where id=rid and expires_at>clock_timestamp();
    if not found then return unavailable; end if;
    if p_game='xo' then
      insert into private_community.friend_rooms(admission,room_id,invite_id)
        values(rid,rid,gen_random_uuid());
    else
      insert into private_community.battleship_rooms(id,admission,owner_id,guest_id,status)
        values(rid,rid,entry.host,me,'placing');
    end if;
  elsif p_action='invite' then
    if (select count(*) from private_community.room_receipts where actor=me and args->>0='invite'
        and created_at>clock_timestamp()-interval '10 minutes')>=10 then return limited; end if;
    if p_game='xo' then
      response:=public.friends_mvp('invite',target=>p_peer,game_id=>'games/tic-tac-toe-online.js');
      select room_id into strict rid from private_community.friend_games where id=(response->>'id')::uuid;
    else
      response:=public.battleship('create',p_peer=>p_peer,p_request=>p_request);
      rid:=(response->>'id')::uuid;
    end if;
  else
    response:=private_community.room_summary(p_game,rid);
    if response->>'status'<>'waiting' then raise exception 'ROUND_CLOSED'; end if;
    if response->>'via'='code' then
      if p_action<>'cancel' then raise exception 'INVALID_REQUEST'; end if;
      update private_community.room_codes set cancelled=true
        where id=rid and host=me and guest is null and not cancelled and expires_at>clock_timestamp();
      if not found then raise exception 'ROUND_CLOSED'; end if;
    elsif p_game='battleship' then
      perform public.battleship(p_action,rid,p_request=>p_request,p_revision=>(response->>'revision')::int);
    elsif p_action='cancel' then
      -- Do not forge a decline event from the recipient. Legacy invites see expiry.
      perform 1 from private_community.friend_links f join private_community.friend_games g on g.link=f.id
        where g.room_id=rid and g.sender=me for update of f;
      if not found then raise exception 'NOT_FOUND'; end if;
      update private_community.friend_games set expires_at=clock_timestamp()
        where room_id=rid and sender=me and status='pending' and expires_at>clock_timestamp();
      if not found then raise exception 'ROUND_CLOSED'; end if;
    else
      perform public.friends_mvp('answer',target=>(response->>'inviteId')::uuid,decision=>p_action);
    end if;
  end if;
  delete from private_community.room_receipts where actor=me and created_at<clock_timestamp()-interval '24 hours';
  insert into private_community.room_receipts(actor,request,args,room) values(me,p_request,fingerprint,rid);
  return private_community.room_summary(p_game,rid);
end $$;

revoke all on function private_community.close_code_board(),private_community.room_digits(),
  private_community.allocate_room(text),private_community.room_summary(text,uuid),
  public.game_room(text,text,uuid,uuid,text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.game_room(text,text,uuid,uuid,text,uuid) to authenticated;
commit;
