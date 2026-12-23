-- Only a player's own changing counter is exposed. Never publish board, PGN, code or invites.
begin;
create table public.chess_wakeups(player uuid primary key references public.community_profiles(user_id) on delete cascade, seq bigint not null default 1);
alter table public.chess_wakeups enable row level security;
revoke all on public.chess_wakeups from public,anon,authenticated,service_role;
grant select on public.chess_wakeups to authenticated;
create policy chess_own_signal on public.chess_wakeups for select to authenticated using(player=(select auth.uid()));
create function private_community.chess_signal() returns trigger language plpgsql security definer set search_path='' as $$
declare roster uuid[];
begin
  if tg_table_name='chess_matches' then roster:=array[new.white_id,new.black_id];
  else
    select array[c.host,coalesce(c.guest,l.peer)] into roster from private_community.room_codes c
     join private_community.chess_lobbies l using(id) where c.id=new.id;
  end if;
  insert into public.chess_wakeups(player) select distinct p from unnest(roster) p where p is not null order by p
    on conflict(player) do update set seq=public.chess_wakeups.seq+1;
  return null;
end $$;
revoke all on function private_community.chess_signal() from public,anon,authenticated,service_role;
create trigger chess_match_changed after insert or update of revision on private_community.chess_matches
 for each row execute function private_community.chess_signal();
create trigger chess_invite_changed after insert or update of declined on private_community.chess_lobbies
 for each row execute function private_community.chess_signal();
create trigger chess_lobby_cancelled after update of cancelled on private_community.room_codes
 for each row when (new.game='chess') execute function private_community.chess_signal();
do $$begin
  if exists(select from pg_publication where pubname='supabase_realtime' and not puballtables) then
    alter publication supabase_realtime add table public.chess_wakeups;
  end if;
end $$;
commit;
