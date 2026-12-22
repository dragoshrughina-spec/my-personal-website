-- Offline Preview only, after Friends + Battleship. One reservation, no board
-- or fleet here. Admission and creation of the playable object commit together.
begin;
create table private_community.room_codes (
  id uuid primary key default gen_random_uuid(),
  game text not null check (game in ('xo','battleship')),
  host uuid not null references public.community_profiles(user_id) on delete cascade,
  guest uuid references public.community_profiles(user_id) on delete cascade,
  code text not null check (code ~ '^[0-9]{6}$'),
  reserved boolean not null default true,
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default clock_timestamp()+interval '10 minutes',
  cancelled boolean not null default false,
  check (guest<>host and (guest is null or not cancelled))
);
create unique index room_digits on private_community.room_codes(code) where reserved;
create index room_hosts on private_community.room_codes(host,created_at desc);
create index room_guests on private_community.room_codes(guest,created_at desc);
alter table private_community.room_codes enable row level security;
revoke all on private_community.room_codes from public,anon,authenticated,service_role;

-- Reserve the exact X/O board UUID before sending the invitation. Preserve
-- existing accepted boards and rotate the reservation on ON CONFLICT rematch.
alter table private_community.friend_games add column room_id uuid not null unique default gen_random_uuid();
update private_community.friend_games g set room_id=r.room_id
  from private_community.friend_rooms r where r.invite_id=g.id;
create function private_community.reserve_board() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  new.room_id:=gen_random_uuid();
  return new;
end $$;
revoke all on function private_community.reserve_board() from public,anon,authenticated,service_role;
create trigger reserve_board before update of id on private_community.friend_games
  for each row when (old.id<>new.id) execute function private_community.reserve_board();

-- A friendship still owns at most one board. A code board has no friendship.
alter table private_community.friend_rooms drop constraint friend_rooms_pkey,
  drop constraint friend_rooms_room_id_key;
alter table private_community.friend_rooms alter column link drop not null,
  add primary key(room_id), add unique(link),
  add column admission uuid references private_community.room_codes(id) on delete cascade,
  add check ((link is not null and admission is null)
    or (link is null and admission is not null and admission=room_id));
drop trigger score_finished_friend_room on private_community.friend_rooms;
create trigger score_finished_friend_room after update of result on private_community.friend_rooms
  for each row when (new.link is not null and old.result is null and new.result is not null and old.room_id=new.room_id)
  execute function private_community.record_friend_match();

create or replace function private_community.friend_room_transition() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if new.id <> old.id then
    if exists (select from private_community.friend_rooms r where r.link=old.link
        and r.result is null and r.expires_at>clock_timestamp()) then
      raise exception 'INVITE_PENDING';
    end if;
  elsif old.status='pending' and new.status='accepted'
      and new.game='games/tic-tac-toe-online.js' then
    if old.expires_at<=clock_timestamp() then raise exception 'EXPIRED'; end if;
    insert into private_community.friend_rooms(link,invite_id,room_id) values(new.link,new.id,new.room_id)
      on conflict(link) do update set invite_id=excluded.invite_id,room_id=excluded.room_id,
        board=excluded.board,revision=excluded.revision,result=excluded.result,expires_at=excluded.expires_at;
  end if;
  return new;
end $$;
revoke all on function private_community.friend_room_transition() from public,anon,authenticated,service_role;
create or replace function private_community.friend_room_action(
  invitation uuid, moving boolean, cell integer, expected integer
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  me uuid := auth.uid();
  room private_community.friend_rooms%rowtype;
  entry private_community.room_codes%rowtype;
  pair private_community.friend_links%rowtype;
  inviter uuid;
  mark text;
  line integer[];
begin
  select c.* into entry from private_community.room_codes c
    join private_community.friend_rooms r on r.admission=c.id
    where r.invite_id=invitation and c.game='xo' and me in (c.host,c.guest);
  if found then
    perform private_community.friend_pair_lock(entry.host,entry.guest);
    if private_community.friend_card(entry.host) is null or private_community.friend_card(entry.guest) is null
      then raise exception 'NOT_FOUND'; end if;
    mark:=case when entry.host=me then 'X' else 'O' end;
    select * into room from private_community.friend_rooms r
      where r.admission=entry.id and r.invite_id=invitation for update;
  else
    -- Acquire locks in parent-to-child order on moves, including against removal.
    -- Read-only polls leave the rows unlocked.
    if moving then
      select f.* into pair from private_community.friend_links f
        join private_community.friend_games g on g.link=f.id
        where g.id=invitation and me in (f.sender,f.recipient) for update of f;
    else
      select f.* into pair from private_community.friend_links f
        join private_community.friend_games g on g.link=f.id
        where g.id=invitation and me in (f.sender,f.recipient);
    end if;
    if pair.accepted_at is null or private_community.friend_card(pair.sender) is null
        or private_community.friend_card(pair.recipient) is null then
      raise exception 'NOT_FOUND';
    end if;
    select g.sender into inviter from private_community.friend_games g
      where g.link=pair.id and g.id=invitation and g.status='accepted'
        and g.sender in (pair.sender,pair.recipient) and g.game='games/tic-tac-toe-online.js';
    if not found then raise exception 'NOT_FOUND'; end if;
    mark := case when inviter=me then 'X' else 'O' end;
    select * into room from private_community.friend_rooms r
      where r.link=pair.id and r.invite_id=invitation;
  end if;
  if not found then raise exception 'NOT_FOUND'; end if;
  if room.expires_at<=clock_timestamp() then raise exception 'EXPIRED'; end if;
  if moving then
    if cell is null or cell not between 0 and 8 then raise exception 'INVALID_CELL'; end if;
    if expected is distinct from room.revision then raise exception 'STALE_REVISION'; end if;
    if room.result is not null then raise exception 'GAME_OVER'; end if;
    if (mark='X') <> (room.revision%2=0) then raise exception 'WRONG_TURN'; end if;
    if room.board[cell+1]<>'' then raise exception 'OCCUPIED'; end if;
    room.board[cell+1] := mark;
    room.revision := room.revision+1;
    foreach line slice 1 in array array[
      [1,2,3],[4,5,6],[7,8,9],[1,4,7],[2,5,8],[3,6,9],[1,5,9],[3,5,7]
    ] loop
      if room.board[line[1]]=mark and room.board[line[2]]=mark and room.board[line[3]]=mark then
        room.result := mark;
        exit;
      end if;
    end loop;
    if room.revision=9 and room.result is null then room.result := 'draw'; end if;
    update private_community.friend_rooms set board=room.board,revision=room.revision,result=room.result
      where room_id=room.room_id and invite_id=invitation and revision=expected;
    if not found then raise exception 'STALE_REVISION'; end if;
  end if;
  return jsonb_build_object('roomId',room.room_id,'board',room.board,'revision',room.revision,
    'result',room.result,'expiresAt',room.expires_at,'mark',mark,
    'turn',case when room.revision%2=0 then 'X' else 'O' end);
end $$;
revoke all on function private_community.friend_room_action(uuid,boolean,integer,integer)
  from public,anon,authenticated,service_role;

-- Keep the existing bot, friend and code modes mutually exclusive.
alter table private_community.battleship_rooms drop constraint battleship_rooms_check1,
  add column admission uuid references private_community.room_codes(id) on delete cascade,
  add check ((admission is null and ((guest_id is null)=(link is null)))
    or (admission is not null and admission=id and guest_id is not null and link is null));

-- Same 4.2.3 engine, receipt store, projection, block and result triggers.
-- Only membership, rematch eligibility and list partitioning change.
create or replace function public.battleship(
  p_action text, p_room uuid default null, p_peer uuid default null, p_request uuid default null,
  p_revision int default null, p_fleet jsonb default null, p_x int default null, p_y int default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  me uuid := auth.uid();
  peer uuid;
  pair_id uuid;
  via_code boolean:=false;
  my_seat int;
  r private_community.battleship_rooms%rowtype;
  previous private_community.battleship_receipts%rowtype;
  fingerprint jsonb;
  layout jsonb;
  complete boolean;
  target record;
  reply jsonb;
  notice_kind text;
  writing boolean := p_action not in ('list','stats','snapshot','auto');
begin
  if me is null or private_community.friend_card(me) is null then raise exception 'PROFILE_REQUIRED'; end if;
  if p_action is null or p_action not in ('list','stats','snapshot','auto','create','bot','accept',
      'decline','cancel','ready','shoot','resign','rematch')
    or (p_action='create')<>(p_peer is not null)
    or (p_action in ('list','stats','create','bot'))<>(p_room is null)
    or (p_action<>'shoot' and (p_x is not null or p_y is not null))
    or (p_action<>'ready' and p_fleet is not null)
    or (writing and p_request is null)
  then raise exception 'INVALID_REQUEST'; end if;

  if p_action in ('stats','list') then
    perform private_community.battleship_expire(me,null);
    if p_action='stats' then
      return (select jsonb_build_object(
        'wins',count(*) filter(where result='win'),
        'losses',count(*) filter(where result='loss'),
        'abandoned',count(*) filter(where result='abandoned'))
        from private_community.battleship_results where actor=me);
    end if;
    -- One recent round per friendship plus the latest solo round and distinct code rounds.
    with recent as (
      select distinct on (link,admission) id,link,admission,created_at,status from private_community.battleship_rooms
        where me in (owner_id,guest_id) order by link,admission,created_at desc,id
    ), visible as materialized (
      select private_community.battleship_view(id,false) as item,created_at,
        status in ('waiting','playing','placing') as active
        from recent order by active desc,created_at desc limit 200
    )
    select coalesce(jsonb_agg(item order by active desc,created_at desc),'[]'::jsonb) into reply
      from visible where item is not null;
    return reply;
  end if;

  -- Serialize a sender's new rooms and request IDs. Then use Friends' lock
  -- order (pair, accepted link, room) even when a stored UUID is supplied.
  if writing then perform pg_advisory_xact_lock(42301,hashtext(me::text)); end if;
  if p_room is not null then
    select case when owner_id=me then guest_id else owner_id end,admission is not null into peer,via_code
      from private_community.battleship_rooms where id=p_room and me in (owner_id,guest_id);
    if not found then raise exception 'NOT_FOUND'; end if;
  else
    peer:=p_peer;
  end if;
  if peer is not null then
    perform private_community.friend_pair_lock(me,peer);
    if via_code then
      -- Never let a rematch silently create a targeted non-friend invitation.
      if p_action='rematch' then raise exception 'ROUND_CLOSED'; end if;
    else
      select id into pair_id from private_community.friend_links
        where accepted_at is not null and
        ((sender=me and recipient=peer) or (recipient=me and sender=peer)) for update;
      if not found then raise exception 'NOT_FOUND'; end if;
    end if;
    if private_community.friend_card(peer) is null then raise exception 'NOT_FOUND'; end if;
  end if;

  if writing then
    if p_action='ready' and octet_length(p_fleet::text)>2048 then raise exception 'INVALID_FLEET'; end if;
    -- A ready receipt refers to the immutable private fleet. It never copies
    -- ship locations, even into otherwise private request metadata.
    fingerprint:=jsonb_build_array(p_action,p_room,p_peer,p_revision,p_x,p_y);
    select * into previous from private_community.battleship_receipts where actor=me and request=p_request;
    if found then
      if previous.args<>fingerprint or (p_action='ready' and not exists (
        select from private_community.battleship_fleets f
          join private_community.battleship_rooms b on b.id=f.room
          where f.room=p_room and f.seat=case when b.owner_id=me then 1 else 2 end and f.ships=p_fleet
      )) then raise exception 'REQUEST_CONFLICT'; end if;
      perform private_community.battleship_expire(me,previous.room);
      return private_community.battleship_view(previous.room,true)||jsonb_build_object('replayed',true);
    end if;
  end if;

  if p_room is not null then
    select * into r from private_community.battleship_rooms
      where id=p_room and (admission is not null)=via_code and link is not distinct from pair_id and me in (owner_id,guest_id) for update;
    if not found then raise exception 'NOT_FOUND'; end if;
    my_seat:=case when r.owner_id=me then 1 else 2 end;
    if r.status in ('waiting','placing','playing') and r.expires_at<=clock_timestamp() then
      if p_action='auto' then raise exception 'ROUND_CLOSED'; end if;
      perform private_community.battleship_expire(me,p_room);
      return private_community.battleship_view(p_room,true);
    end if;
    if p_action='snapshot' then return private_community.battleship_view(p_room,true); end if;
    if p_action='auto' then
      if r.status<>'placing' or exists(select from private_community.battleship_fleets
                                      where room=r.id and seat=my_seat)
      then raise exception 'ROUND_CLOSED'; end if;
      layout:=private_community.battleship_layout();
      if not private_community.battleship_valid(layout) then raise exception 'PLACEMENT_FAILED'; end if;
      return layout;
    end if;
    if (r.status in ('finished','abandoned','cancelled') and p_action<>'rematch')
      or (p_action='rematch' and r.status<>'finished') then raise exception 'ROUND_CLOSED'; end if;
    -- The only admissible concurrent edit during setup is the other seat
    -- committing its layout. Neither seat can overwrite a committed fleet.
    if p_revision is null or (p_revision<>r.revision and not (
        p_action='ready' and r.status='placing' and p_revision=r.revision-1 and peer is not null
        and exists(select from private_community.battleship_fleets where room=r.id and seat=3-my_seat)
    )) then raise exception 'STALE_REVISION'; end if;
  end if;

  if p_action in ('create','bot','rematch') then
    perform private_community.battleship_expire(me,null);
    select * into r from private_community.battleship_rooms
      where status in ('waiting','placing','playing') and
        ((pair_id is not null and link=pair_id) or (pair_id is null and owner_id=me and guest_id is null))
      for update;
    if found then
      if p_action<>'bot' then raise exception 'INVITE_PENDING'; end if;
      -- Opening an existing solo game with a fresh request is also a
      -- resumable action. Bound receipts even for repeated no-op requests.
      if (select count(*) from private_community.battleship_receipts
          where room=r.id and args->>0='bot')>=32 then raise exception 'RATE_LIMITED'; end if;
      insert into private_community.battleship_receipts(actor,request,room,args)
        values(me,p_request,r.id,fingerprint);
      return private_community.battleship_view(r.id,true);
    end if;
    if (select count(*) from private_community.battleship_rooms where owner_id=me
          and created_at>clock_timestamp()-interval '1 minute')>=30
      or (peer is not null and (select count(*) from private_community.battleship_rooms
          where owner_id=me and status='waiting')>=20)
    then raise exception 'RATE_LIMITED'; end if;
    insert into private_community.battleship_rooms(link,owner_id,guest_id,status)
      values(pair_id,me,peer,case when peer is null then 'placing' else 'waiting' end)
      returning * into r;
    if peer is null then
      layout:=private_community.battleship_layout();
      if not private_community.battleship_valid(layout) then raise exception 'PLACEMENT_FAILED'; end if;
      insert into private_community.battleship_fleets(room,seat,ships) values(r.id,2,layout);
    end if;
  elsif p_action='accept' and my_seat=2 and r.status='waiting' then
    update private_community.battleship_rooms set status='placing',revision=revision+1,
      expires_at=clock_timestamp()+interval '10 minutes' where id=r.id;
  elsif (r.status='waiting' and ((my_seat=2 and p_action='decline') or (my_seat=1 and p_action='cancel')))
     or (r.status='placing' and p_action='cancel') then
    update private_community.battleship_rooms set status='cancelled',revision=revision+1 where id=r.id;
  elsif p_action='ready' and r.status='placing' then
    if exists(select from private_community.battleship_fleets where room=r.id and seat=my_seat)
    then raise exception 'ROUND_CLOSED'; end if;
    if not private_community.battleship_valid(p_fleet) then raise exception 'INVALID_FLEET'; end if;
    insert into private_community.battleship_fleets(room,seat,ships) values(r.id,my_seat,p_fleet);
    complete:=exists(select from private_community.battleship_fleets where room=r.id and seat=3-my_seat);
    update private_community.battleship_rooms
      set revision=revision+1,status=case when complete then 'playing' else 'placing' end,
          turn=case when complete then 1+(get_byte(uuid_send(gen_random_uuid()),0)%2) end,
          expires_at=case when complete then clock_timestamp()+interval '15 minutes' else expires_at end
      where id=r.id;
  elsif p_action='shoot' and r.status='playing' then
    perform private_community.battleship_fire(r.id,my_seat,p_x,p_y);
  elsif p_action='resign' and r.status='playing' then
    update private_community.battleship_rooms set status='finished',turn=null,winner=3-my_seat,
      revision=revision+1 where id=r.id;
  else
    raise exception 'ROUND_CLOSED';
  end if;

  -- Existing Friends inbox, game mute preference, block filters and ceiling.
  -- The inbox receives no layout, room URL or free-form payload.
  if peer is not null and p_action in ('create','rematch','accept','decline') then
    notice_kind:=case p_action when 'accept' then 'game_accepted' when 'decline' then 'game_declined'
                     else 'game_invite' end;
    perform pg_advisory_xact_lock(hashtextextended('friends-inbox:'||peer::text,0));
    insert into private_community.friend_notifications(recipient,actor,source_id,kind)
      values(peer,me,r.id,notice_kind) on conflict (source_id,kind) do nothing;
    delete from private_community.friend_notifications n
      where n.recipient=peer and n.id in (
        select id from private_community.friend_notifications
        where recipient=peer order by created_at desc,id desc offset 50
      );
  end if;

  if peer is null and p_action in ('ready','shoot') then
    while exists(select from private_community.battleship_rooms where id=r.id and turn=2) loop
      select * into strict target from private_community.battleship_target(r.id);
      perform private_community.battleship_fire(r.id,2,target.x,target.y);
    end loop;
  end if;
  insert into private_community.battleship_receipts(actor,request,room,args)
    values(me,p_request,r.id,fingerprint);
  return private_community.battleship_view(r.id,true);
end $$;

-- Enrich game events only while their exact source still exists.
create or replace function public.friend_notifications(p_action text,p_id uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  me uuid := auth.uid();
  inbox jsonb;
begin
  if me is null or private_community.friend_card(me) is null then raise exception 'PROFILE_REQUIRED'; end if;
  if p_action='read' and p_id is not null then
    update private_community.friend_notifications set seen=true where recipient=me and id=p_id
      and not private_community.friend_blocked(me,actor);
    if not found then raise exception 'NOT_FOUND'; end if;
  elsif p_action='read_all' and p_id is null then
    update private_community.friend_notifications set seen=true where recipient=me and not seen
      and not private_community.friend_blocked(me,actor);
  elsif p_action is distinct from 'list' or p_id is not null then
    raise exception 'INVALID_OPERATION';
  end if;
  select jsonb_build_object(
    'unread', count(*) filter (where not n.seen),
    'items', coalesce(jsonb_agg((jsonb_build_object(
      'id',n.id,'kind',n.kind,'username',private_community.friend_card(n.actor)->>'username',
      'createdAt',n.created_at,'read',n.seen
    ) || case
      when g.id is not null then jsonb_build_object('game','xo','roomId',g.room_id,'inviteId',g.id)
      when b.id is not null then jsonb_build_object('game','battleship','roomId',b.id)
      else '{}'::jsonb end) order by n.created_at desc,n.id desc),'[]'::jsonb)
  ) into inbox from private_community.friend_notifications n
    left join private_community.friend_games g on g.id=n.source_id and n.kind like 'game_%'
      and exists (select from private_community.friend_links f where f.id=g.link
        and me in (f.sender,f.recipient) and n.actor in (f.sender,f.recipient))
    left join private_community.battleship_rooms b on b.id=n.source_id and n.kind like 'game_%'
      and me in (b.owner_id,b.guest_id) and n.actor in (b.owner_id,b.guest_id)
    where n.recipient=me
    and not private_community.friend_blocked(me,n.actor);
  return inbox;
end $$;
revoke all on function public.friend_notifications(text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.friend_notifications(text,uuid) to authenticated;

commit;
