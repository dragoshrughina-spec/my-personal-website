-- A private game uses only Supabase identities. No Firebase room code or token.
begin;
create table private_community.friend_rooms (
  link uuid primary key references private_community.friend_links(id) on delete cascade,
  invite_id uuid unique not null,
  room_id uuid not null unique default gen_random_uuid(),
  board text[] not null default array_fill(''::text, array[9])
    check (array_dims(board) = '[1:9]' and board <@ array['','X','O']),
  revision smallint not null default 0 check (revision between 0 and 9),
  result text check (result in ('X','O','draw')),
  expires_at timestamptz not null default clock_timestamp() + interval '30 minutes'
);
alter table private_community.friend_rooms enable row level security;
revoke all on private_community.friend_rooms from public, anon, authenticated, service_role;

-- The parent RPC locks the friendship and invite before this trigger runs.
-- Keep at most one board per friendship. Never replace an unfinished live game.
create function private_community.friend_room_transition() returns trigger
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
    insert into private_community.friend_rooms(link,invite_id) values(new.link,new.id)
      on conflict(link) do update set invite_id=excluded.invite_id,room_id=excluded.room_id,
        board=excluded.board,revision=excluded.revision,result=excluded.result,expires_at=excluded.expires_at;
  end if;
  return new;
end $$;
revoke all on function private_community.friend_room_transition() from public,anon,authenticated,service_role;
create trigger friend_room_transition after update on private_community.friend_games
  for each row execute function private_community.friend_room_transition();

create function private_community.friend_room_action(
  invitation uuid, moving boolean, cell integer, expected integer
) returns jsonb language plpgsql security invoker set search_path='' as $$
declare
  me uuid := auth.uid();
  room private_community.friend_rooms%rowtype;
  pair private_community.friend_links%rowtype;
  inviter uuid;
  mark text;
  line integer[];
begin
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
      where link=pair.id and invite_id=invitation and revision=expected;
    if not found then raise exception 'STALE_REVISION'; end if;
  end if;
  return jsonb_build_object('roomId',room.room_id,'board',room.board,'revision',room.revision,
    'result',room.result,'expiresAt',room.expires_at,'mark',mark,
    'turn',case when room.revision%2=0 then 'X' else 'O' end);
end $$;
revoke all on function private_community.friend_room_action(uuid,boolean,integer,integer)
  from public,anon,authenticated,service_role;

create function public.friend_room(p_invite_id uuid) returns jsonb
language sql security definer set search_path='' as $$
  select private_community.friend_room_action(p_invite_id,false,null,null)
$$;
create function public.play_friend_move(p_invite_id uuid,p_cell integer,p_revision integer)
returns jsonb language sql security definer set search_path='' as $$
  select private_community.friend_room_action(p_invite_id,true,p_cell,p_revision)
$$;
revoke all on function public.friend_room(uuid), public.play_friend_move(uuid,integer,integer)
  from public,anon,authenticated,service_role;
grant execute on function public.friend_room(uuid), public.play_friend_move(uuid,integer,integer)
  to authenticated;
commit;
