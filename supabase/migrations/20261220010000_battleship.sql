-- A room is one round. Its waiting state is the invitation; the existing
-- Tic-tac-toe invitation, game ID and Firebase rooms are left untouched.
begin;
create table private_community.battleship_rooms (
  id uuid primary key default gen_random_uuid(),
  stream uuid not null unique default gen_random_uuid(),
  link uuid references private_community.friend_links(id) on delete cascade,
  owner_id uuid not null references public.community_profiles(user_id) on delete cascade,
  guest_id uuid references public.community_profiles(user_id) on delete cascade,
  status text not null check (status in ('waiting','placing','playing','finished','cancelled','abandoned')),
  turn int check (turn in (1,2)),
  winner int check (winner in (1,2)),
  revision int not null default 0 check (revision>=0),
  created_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default clock_timestamp() + interval '10 minutes',
  check (owner_id<>guest_id),
  check ((guest_id is null)=(link is null)),
  check ((status='playing')=(turn is not null)),
  check ((status='finished')=(winner is not null))
);
create unique index battleship_active_pair on private_community.battleship_rooms(link)
  where status in ('waiting','placing','playing');
create unique index battleship_active_bot on private_community.battleship_rooms(owner_id)
  where guest_id is null and status in ('placing','playing');
create index battleship_owner on private_community.battleship_rooms(owner_id,created_at desc);
create index battleship_guest on private_community.battleship_rooms(guest_id,created_at desc);
create index battleship_expiry on private_community.battleship_rooms(expires_at)
  where status in ('waiting','placing','playing');

-- Only a completed layout submitted by the owner (or generated for the bot)
-- creates a row. Existence means ready. Layouts never enter a shared stream.
create table private_community.battleship_fleets (
  room uuid references private_community.battleship_rooms(id) on delete cascade,
  seat int check (seat in (1,2)),
  ships jsonb not null,
  primary key (room,seat)
);
create table private_community.battleship_shots (
  room uuid references private_community.battleship_rooms(id) on delete cascade,
  seat int check (seat in (1,2)),
  x int check (x between 0 and 9),
  y int check (y between 0 and 9),
  outcome text not null check (outcome in ('miss','hit','sunk')),
  revision int not null,
  primary key (room,seat,x,y),
  unique (room,revision)
);
create table private_community.battleship_receipts (
  actor uuid references public.community_profiles(user_id) on delete cascade,
  request uuid,
  room uuid not null references private_community.battleship_rooms(id) on delete cascade,
  args jsonb not null,
  primary key (actor,request)
);
create index battleship_receipt_room on private_community.battleship_receipts(room);

-- Results contain no board or peer identity. An unfriend removes the room
-- via cascade, but each player's lifetime record remains their own.
create table private_community.battleship_results (
  actor uuid references public.community_profiles(user_id) on delete cascade,
  round_id uuid,
  result text not null check (result in ('win','loss','abandoned')),
  primary key (actor,round_id)
);
alter table private_community.battleship_rooms enable row level security;
alter table private_community.battleship_fleets enable row level security;
alter table private_community.battleship_shots enable row level security;
alter table private_community.battleship_receipts enable row level security;
alter table private_community.battleship_results enable row level security;
revoke all on private_community.battleship_rooms,private_community.battleship_fleets,
  private_community.battleship_shots,private_community.battleship_receipts,
  private_community.battleship_results from public,anon,authenticated,service_role;

create function private_community.battleship_result() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  insert into private_community.battleship_results(actor,round_id,result)
    select player,new.id,case when new.status='abandoned' then 'abandoned'
      when seat=new.winner then 'win' else 'loss' end
    from (values (1,new.owner_id),(2,new.guest_id)) players(seat,player)
    where player is not null;
  return new;
end $$;
create trigger battleship_result after update of status on private_community.battleship_rooms
  for each row when (old.status='playing' and new.status in ('finished','abandoned'))
  execute function private_community.battleship_result();

-- The existing block RPC already owns the pair lock. Even a quick unblock
-- cannot resume the game or authorize new data on a previously issued channel.
create function private_community.battleship_on_block() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  update private_community.battleship_rooms
    set status=case when status='playing' then 'abandoned'
                    when status in ('waiting','placing') then 'cancelled' else status end,
        turn=null,stream=gen_random_uuid(),revision=revision+1
    where (owner_id=new.blocker and guest_id=new.peer) or (owner_id=new.peer and guest_id=new.blocker);
  return new;
end $$;
create trigger battleship_on_block after insert or update of lifted_at on private_community.friend_blocks
  for each row when (new.lifted_at is null) execute function private_community.battleship_on_block();

-- Each ship is an origin, a length and a direction, so every expanded hull
-- is contiguous and straight. No caller-supplied hit markers or identifiers.
create function private_community.battleship_cells(ships jsonb)
returns table(ship bigint,x int,y int) language sql immutable security invoker set search_path='' as $$
  select n,(s->>'x')::int + case when s->>'axis'='H' then step else 0 end,
           (s->>'y')::int + case when s->>'axis'='V' then step else 0 end
    from jsonb_array_elements(ships) with ordinality as layout(s,n)
    cross join lateral generate_series(0,(s->>'length')::int-1) as step
$$;

create function private_community.battleship_valid(ships jsonb) returns boolean
language plpgsql immutable security invoker set search_path='' as $$
declare
  s jsonb;
begin
  if jsonb_typeof(ships) is distinct from 'array' then return false; end if;
  if jsonb_array_length(ships)<>10 or octet_length(ships::text)>2048 then return false; end if;
  for s in select value from jsonb_array_elements(ships) loop
    if jsonb_typeof(s)<>'object' then return false; end if;
    if s - array['x','y','length','axis'] <> '{}'::jsonb
      or jsonb_typeof(s->'x') is distinct from 'number' or (s->>'x') !~ '^[0-9]$'
      or jsonb_typeof(s->'y') is distinct from 'number' or (s->>'y') !~ '^[0-9]$'
      or jsonb_typeof(s->'length') is distinct from 'number' or (s->>'length') !~ '^[1-4]$'
      or coalesce(s->>'axis','') not in ('H','V')
    then return false; end if;
  end loop;
  if (select array_agg((v->>'length')::int order by (v->>'length')::int)
        from jsonb_array_elements(ships) v) <> array[1,1,1,1,2,2,2,3,3,4]
  then return false; end if;
  return (
    with cells as (select * from private_community.battleship_cells(ships))
    select not exists(select from cells where x>9 or y>9)
      and not exists(select from cells a join cells b
        on a.ship<b.ship and abs(a.x-b.x)<=1 and abs(a.y-b.y)<=1)
  );
end $$;

-- Randomized, bounded backtracking. A one-cell border around the 10x10
-- board gives a 12-wide stride, including the forbidden diagonal neighbours.
create function private_community.battleship_layout(
  sizes int[] default array[4,3,3,2,2,2,1,1,1,1], blocked int[] default '{}'
) returns jsonb language plpgsql volatile security invoker set search_path='' as $$
declare
  len int := sizes[1];
  candidate record;
  cells int[];
  margin int[];
  tail jsonb;
  tried int := 0;
begin
  if len is null then return '[]'::jsonb; end if;
  for candidate in
    select x,y,stride from (values (1),(12)) orientation(stride)
      cross join lateral generate_series(0,case when stride=1 then 10-len else 9 end) x
      cross join lateral generate_series(0,case when stride=12 then 10-len else 9 end) y
    where len>1 or stride=1 order by gen_random_uuid()
  loop
    cells:=array(select candidate.x+candidate.y*12+step*candidate.stride
                  from generate_series(0,len-1) step);
    if cells && blocked then continue; end if;
    margin:=array(select cell+d from unnest(cells) cell
                  cross join unnest(array[-13,-12,-11,-1,0,1,11,12,13]) d);
    tail:=private_community.battleship_layout(sizes[2:],blocked||margin);
    if tail is not null then
      return jsonb_build_array(jsonb_build_object('length',len,'x',candidate.x,'y',candidate.y,
        'axis',case when candidate.stride=1 then 'H' else 'V' end)) || tail;
    end if;
    tried:=tried+1;
    exit when tried=2;
  end loop;
  return null;
end $$;

-- Only disclosed shots are inputs to target selection. Prefer neighbours of
-- hits. Unfired diagonal neighbours of a hit cannot contain another ship.
create function private_community.battleship_target(p_room uuid)
returns table(x int,y int) language sql volatile security invoker set search_path='' as $$
  with seen as (
    select s.x,s.y,s.outcome from private_community.battleship_shots s
    where s.room=p_room and s.seat=2
  )
  select i,j from generate_series(0,9) i cross join generate_series(0,9) j
    where not exists(select from seen where x=i and y=j)
      and not exists(select from seen where outcome<>'miss' and abs(x-i)=1 and abs(y-j)=1)
    order by exists(select from seen where outcome='hit' and abs(x-i)+abs(y-j)=1) desc,
      gen_random_uuid()
    limit 1
$$;

-- Both seats, including the bot, pass through the same locked transition.
create function private_community.battleship_fire(p_room uuid,p_seat int,px int,py int)
returns void language plpgsql security invoker set search_path='' as $$
declare
  r private_community.battleship_rooms%rowtype;
  remaining int;
  outcome text;
  won boolean;
begin
  select * into strict r from private_community.battleship_rooms where id=p_room for update;
  if r.status<>'playing' then raise exception 'ROUND_CLOSED'; end if;
  if r.turn<>p_seat then raise exception 'NOT_YOUR_TURN'; end if;
  if px is null or py is null or px not between 0 and 9 or py not between 0 and 9 then
    raise exception 'INVALID_CELL';
  end if;
  if exists(select from private_community.battleship_shots
            where room=p_room and seat=p_seat and x=px and y=py)
  then raise exception 'ALREADY_SHOT'; end if;

  with cells as (
    select c.* from private_community.battleship_fleets f
      cross join lateral private_community.battleship_cells(f.ships) c
      where f.room=p_room and f.seat=3-p_seat
  )
  select count(*) into remaining from cells c
    where c.ship=(select ship from cells where x=px and y=py)
      and not exists (select from private_community.battleship_shots s
                       where s.room=p_room and s.seat=p_seat and s.x=c.x and s.y=c.y);
  outcome:=case remaining when 0 then 'miss' when 1 then 'sunk' else 'hit' end;
  insert into private_community.battleship_shots(room,seat,x,y,outcome,revision)
    values(p_room,p_seat,px,py,outcome,r.revision+1);
  won:=outcome='sunk' and
    (select count(*) from private_community.battleship_shots s where s.room=p_room
           and s.seat=p_seat and s.outcome<>'miss')=20;
  update private_community.battleship_rooms
    set status=case when won then 'finished' else 'playing' end,
        winner=case when won then p_seat end,
        turn=case when won then null when outcome='miss' then 3-p_seat else p_seat end,
        revision=revision+1,expires_at=clock_timestamp()+interval '15 minutes'
    where id=p_room;
end $$;

-- On-demand expiry requires no cron. Consistent lock order for overlapping
-- lists. A timeout during play closes without awarding a win to either seat.
create function private_community.battleship_expire(actor uuid,p_room uuid) returns void
language sql volatile security invoker set search_path='' as $$
  with expired as (
    select id from private_community.battleship_rooms
    where actor in (owner_id,guest_id) and (p_room is null or id=p_room)
      and status in ('waiting','placing','playing') and expires_at<=clock_timestamp()
    order by id for update
  )
  update private_community.battleship_rooms r
    set status=case when r.status='playing' then 'abandoned' else 'cancelled' end,
        turn=null,revision=r.revision+1
    from expired e where e.id=r.id
$$;

-- Explicit wire projection for every reply, even replay and terminal states.
-- The list omits fleets, shots and streams. Only a participant can see a room.
create function private_community.battleship_view(p_room uuid,full_view boolean) returns jsonb
language plpgsql stable security invoker set search_path='' as $$
declare
  actor uuid := auth.uid();
  r private_community.battleship_rooms%rowtype;
  my_seat int;
  peer uuid;
  handle text;
  info jsonb;
begin
  select * into r from private_community.battleship_rooms where id=p_room and actor in (owner_id,guest_id);
  if not found then return null; end if;
  my_seat:=case when r.owner_id=actor then 1 else 2 end;
  peer:=case when my_seat=1 then r.guest_id else r.owner_id end;
  handle:=case when peer is null then 'Bot' else private_community.friend_card(peer)->>'username' end;
  if handle is null then return null; end if;
  info:=jsonb_build_object('id',r.id,'status',r.status,'seat',my_seat,'peer',peer,
    'username',handle,'revision',r.revision,'turn',r.turn,'winner',r.winner,'expiresAt',r.expires_at);
  if not full_view then return info; end if;
  return info||jsonb_build_object('stream',r.stream,
    'ready',jsonb_build_array(
      exists(select from private_community.battleship_fleets where room=p_room and seat=1),
      exists(select from private_community.battleship_fleets where room=p_room and seat=2)),
    'fleet',coalesce((select ships from private_community.battleship_fleets
                      where room=p_room and seat=my_seat),'[]'::jsonb),
    'shots',coalesce((select jsonb_agg(jsonb_build_object('x',x,'y',y,'seat',seat,'outcome',outcome)
                        order by revision) from private_community.battleship_shots where room=p_room),'[]'::jsonb));
end $$;

create function public.battleship(
  p_action text, p_room uuid default null, p_peer uuid default null, p_request uuid default null,
  p_revision int default null, p_fleet jsonb default null, p_x int default null, p_y int default null
) returns jsonb language plpgsql security definer set search_path='' as $$
declare
  me uuid := auth.uid();
  peer uuid;
  pair_id uuid;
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
    -- One recent round per friendship plus the latest solo round.
    with recent as (
      select distinct on (link) id,link,created_at,status from private_community.battleship_rooms
        where me in (owner_id,guest_id) order by link,created_at desc,id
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
    select case when owner_id=me then guest_id else owner_id end into peer
      from private_community.battleship_rooms where id=p_room and me in (owner_id,guest_id);
    if not found then raise exception 'NOT_FOUND'; end if;
  else
    peer:=p_peer;
  end if;
  if peer is not null then
    perform private_community.friend_pair_lock(me,peer);
    select id into pair_id from private_community.friend_links
      where accepted_at is not null and
      ((sender=me and recipient=peer) or (recipient=me and sender=peer)) for update;
    if not found or private_community.friend_card(peer) is null then raise exception 'NOT_FOUND'; end if;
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
      where id=p_room and link is not distinct from pair_id and me in (owner_id,guest_id) for update;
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

revoke all on function private_community.battleship_result(),
  private_community.battleship_on_block(),private_community.battleship_cells(jsonb),
  private_community.battleship_valid(jsonb),private_community.battleship_layout(int[],int[]),
  private_community.battleship_target(uuid),private_community.battleship_fire(uuid,int,int,int),
  private_community.battleship_expire(uuid,uuid),private_community.battleship_view(uuid,boolean),
  public.battleship(text,uuid,uuid,uuid,int,jsonb,int,int)
  from public,anon,authenticated,service_role;
grant execute on function public.battleship(text,uuid,uuid,uuid,int,jsonb,int,int) to authenticated;
commit;
