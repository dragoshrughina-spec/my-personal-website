-- Opt out of future deliveries. Neither the source operation nor the existing inbox changes.
begin;
create table private_community.friend_notification_preferences (
  recipient uuid primary key references public.community_profiles(user_id) on delete cascade,
  friends boolean not null default true,
  games boolean not null default true
);
alter table private_community.friend_notification_preferences enable row level security;
revoke all on private_community.friend_notification_preferences from public,anon,authenticated,service_role;

create function public.friend_notification_settings(p_friends boolean default null, p_games boolean default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  me uuid := auth.uid();
  choices jsonb;
begin
  if me is null or private_community.friend_card(me) is null then raise exception 'PROFILE_REQUIRED'; end if;
  if (p_friends is null) <> (p_games is null) then raise exception 'INVALID_OPERATION'; end if;
  if p_friends is not null then
    insert into private_community.friend_notification_preferences as prefs(recipient,friends,games)
      values(me,p_friends,p_games)
      on conflict(recipient) do update set friends=excluded.friends,games=excluded.games
      where (prefs.friends,prefs.games) is distinct from (excluded.friends,excluded.games);
  end if;
  select jsonb_build_object('friends',friends,'games',games) into choices
    from private_community.friend_notification_preferences where recipient=me;
  return coalesce(choices,jsonb_build_object('friends',true,'games',true));
end $$;
revoke all on function public.friend_notification_settings(boolean,boolean) from public,anon,authenticated,service_role;
grant execute on function public.friend_notification_settings(boolean,boolean) to authenticated;

-- friend_notify() runs inside the existing trusted transaction. Keep its deduplication
-- and retention rules. A muted event produces no inbox row and no unread badge.
create function private_community.filter_friend_notification() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
  if exists (
    select 1 from private_community.friend_notification_preferences p where p.recipient=new.recipient and
      ((new.kind in ('friend_request','friend_accepted') and not p.friends)
       or (new.kind in ('game_invite','game_accepted','game_declined') and not p.games))
  ) then return null; end if;
  return new;
end $$;
revoke all on function private_community.filter_friend_notification() from public,anon,authenticated,service_role;
create trigger friend_delivery_preferences before insert on private_community.friend_notifications
  for each row execute function private_community.filter_friend_notification();

commit;
