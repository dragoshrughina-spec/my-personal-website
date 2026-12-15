-- Scores start with newly completed private rooms. No backfill from clients.
begin;
create table private_community.friend_match_records (
  player_a uuid references public.community_profiles(user_id) on delete cascade,
  player_b uuid references public.community_profiles(user_id) on delete cascade,
  wins_a bigint not null default 0 check (wins_a >= 0),
  wins_b bigint not null default 0 check (wins_b >= 0),
  draws bigint not null default 0 check (draws >= 0),
  updated_at timestamptz not null default now(),
  primary key (player_a,player_b),
  check (player_a < player_b)
);
create index friend_match_player_b on private_community.friend_match_records(player_b);
alter table private_community.friend_match_records enable row level security;
revoke all on private_community.friend_match_records from public, anon, authenticated, service_role;

-- The parent move locks the friendship, checks the revision and derives the result.
-- Only its first transition to a terminal board counts. A rematch creates a new room_id.
create function private_community.record_friend_match() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
  a uuid;
  b uuid;
  x uuid;
  winner uuid;
begin
  select least(f.sender,f.recipient), greatest(f.sender,f.recipient), g.sender
    into strict a,b,x from private_community.friend_links f
    join private_community.friend_games g on g.link=f.id
    where f.id=new.link and f.accepted_at is not null and g.id=new.invite_id
      and g.status='accepted' and g.game='games/tic-tac-toe-online.js'
      and g.sender in (f.sender,f.recipient);
  winner := case when new.result='draw' then null when new.result='X' then x
                 when a=x then b else a end;
  insert into private_community.friend_match_records as r(player_a,player_b,wins_a,wins_b,draws)
  values (a,b,case when winner=a then 1 else 0 end,
          case when winner=b then 1 else 0 end,case when winner is null then 1 else 0 end)
  on conflict(player_a,player_b) do update set
    wins_a=r.wins_a+excluded.wins_a, wins_b=r.wins_b+excluded.wins_b,
    draws=r.draws+excluded.draws, updated_at=clock_timestamp();
  return new;
end $$;
revoke all on function private_community.record_friend_match() from public,anon,authenticated,service_role;
create trigger score_finished_friend_room after update of result on private_community.friend_rooms
  for each row when (old.result is null and new.result is not null and old.room_id=new.room_id)
  execute function private_community.record_friend_match();

-- A missing peer means lifetime personal totals, never another player's totals.
create function public.friend_match_record(p_peer uuid default null) returns jsonb
language plpgsql stable security definer set search_path='' as $$
declare
  me uuid := auth.uid();
begin
  if me is null or private_community.friend_card(me) is null then raise exception 'PROFILE_REQUIRED'; end if;
  if p_peer is not null and (private_community.friend_card(p_peer) is null or not exists (
    select from private_community.friend_links f where f.accepted_at is not null
    and ((f.sender=me and f.recipient=p_peer) or (f.sender=p_peer and f.recipient=me))
  )) then raise exception 'NOT_FOUND'; end if;
  return (
    select jsonb_build_object(
      'wins',coalesce(sum(case when player_a=me then wins_a else wins_b end),0),
      'losses',coalesce(sum(case when player_a=me then wins_b else wins_a end),0),
      'draws',coalesce(sum(draws),0))
    from private_community.friend_match_records
    where (player_a=me and (p_peer is null or player_b=p_peer))
       or (player_b=me and (p_peer is null or player_a=p_peer))
  );
end $$;
revoke all on function public.friend_match_record(uuid) from public,anon,authenticated,service_role;
grant execute on function public.friend_match_record(uuid) to authenticated;
commit;
