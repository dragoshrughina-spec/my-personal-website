-- Five server-generated event types, no free-form content or client-chosen addresses.
begin;
create table private_community.friend_notifications (
  id uuid primary key default gen_random_uuid(),
  recipient uuid not null references public.community_profiles(user_id) on delete cascade,
  actor uuid not null references public.community_profiles(user_id) on delete cascade,
  source_id uuid not null,
  kind text not null check (kind in (
    'friend_request','friend_accepted','game_invite','game_accepted','game_declined'
  )),
  created_at timestamptz not null default clock_timestamp(),
  seen boolean not null default false,
  check (recipient <> actor),
  unique (source_id,kind)
);
create index friend_inbox on private_community.friend_notifications(recipient,created_at desc,id desc);
alter table private_community.friend_notifications enable row level security;
revoke all on private_community.friend_notifications from public,anon,authenticated,service_role;

-- Invoked within friends_mvp, so event and source state commit or roll back together.
create function private_community.friend_notify() returns trigger
language plpgsql security invoker set search_path='' as $$
declare
  kind_code text;
  actor_id uuid;
  recipient_id uuid;
  other_player uuid;
begin
  if tg_table_name='friend_links' then
    if tg_op='INSERT' and new.accepted_at is null then
      kind_code:='friend_request';
      actor_id:=new.sender;
      recipient_id:=new.recipient;
    elsif tg_op='UPDATE' and old.accepted_at is null and new.accepted_at is not null then
      kind_code:='friend_accepted';
      actor_id:=new.recipient;
      recipient_id:=new.sender;
    else
      return new;
    end if;
  elsif tg_table_name='friend_games' then
    select case when f.sender=new.sender then f.recipient else f.sender end into strict other_player
    from private_community.friend_links f where f.id=new.link and f.accepted_at is not null
      and new.sender in (f.sender,f.recipient);
    -- A rematch replaces the preceding invitation through ON CONFLICT DO UPDATE.
    if new.status='pending' and (tg_op='INSERT' or old.id<>new.id) then
      kind_code:='game_invite';
      actor_id:=new.sender;
      recipient_id:=other_player;
    elsif tg_op='UPDATE' and new.id=old.id and old.status='pending'
          and new.status in ('accepted','declined') then
      kind_code:=case new.status when 'accepted' then 'game_accepted' else 'game_declined' end;
      actor_id:=other_player;
      recipient_id:=new.sender;
    else
      return new;
    end if;
  else
    raise exception 'INVALID_EVENT';
  end if;

  if auth.uid() is distinct from actor_id then raise exception 'INVALID_ACTOR'; end if;
  -- Serialize concurrent deliveries to the same inbox before trimming it.
  perform pg_advisory_xact_lock(hashtextextended('friends-inbox:'||recipient_id::text,0));
  insert into private_community.friend_notifications(recipient,actor,source_id,kind)
    values (recipient_id,actor_id,new.id,kind_code)
    on conflict (source_id,kind) do nothing;
  delete from private_community.friend_notifications n
    where n.recipient=recipient_id and n.id in (
      select id from private_community.friend_notifications
      where recipient=recipient_id order by created_at desc,id desc offset 50
    );
  return new;
end $$;
revoke all on function private_community.friend_notify() from public,anon,authenticated,service_role;
create trigger friend_link_notice after insert or update of accepted_at on private_community.friend_links
  for each row execute function private_community.friend_notify();
create trigger friend_game_notice after insert or update of id,status on private_community.friend_games
  for each row execute function private_community.friend_notify();

create function public.friend_notifications(p_action text,p_id uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  me uuid := auth.uid();
  inbox jsonb;
begin
  if me is null or private_community.friend_card(me) is null then raise exception 'PROFILE_REQUIRED'; end if;
  if p_action='read' and p_id is not null then
    update private_community.friend_notifications set seen=true where recipient=me and id=p_id;
    if not found then raise exception 'NOT_FOUND'; end if;
  elsif p_action='read_all' and p_id is null then
    update private_community.friend_notifications set seen=true where recipient=me and not seen;
  elsif p_action is distinct from 'list' or p_id is not null then
    raise exception 'INVALID_OPERATION';
  end if;
  select jsonb_build_object(
    'unread', count(*) filter (where not n.seen),
    'items', coalesce(jsonb_agg(jsonb_build_object(
      'id',n.id,'kind',n.kind,'username',private_community.friend_card(n.actor)->>'username',
      'createdAt',n.created_at,'read',n.seen
    ) order by n.created_at desc,n.id desc),'[]'::jsonb)
  ) into inbox from private_community.friend_notifications n where n.recipient=me;
  return inbox;
end $$;
revoke all on function public.friend_notifications(text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.friend_notifications(text,uuid) to authenticated;
commit;
