-- One unordered pair, one row. Acceptance changes state in place.
create table private_community.friend_links (
  id uuid primary key default gen_random_uuid(),
  sender uuid not null references public.community_profiles(user_id) on delete cascade,
  recipient uuid not null references public.community_profiles(user_id) on delete cascade,
  created_at timestamptz not null default now(),
  accepted_at timestamptz,
  check (sender <> recipient)
);
create unique index friend_pair on private_community.friend_links
  (least(sender,recipient), greatest(sender,recipient));
create index friend_sent on private_community.friend_links(sender,created_at);
create index friend_received on private_community.friend_links(recipient,created_at);

-- Only one current invitation per friendship. Replacement invalidates old IDs.
create table private_community.friend_games (
  link uuid primary key references private_community.friend_links(id) on delete cascade,
  id uuid not null unique default gen_random_uuid(),
  sender uuid not null references public.community_profiles(user_id) on delete cascade,
  game text not null check (game = 'games/tic-tac-toe-online.js'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '15 minutes',
  status text not null default 'pending' check (status in ('pending','accepted','declined')),
  check (expires_at > created_at)
);
alter table private_community.friend_links enable row level security;
alter table private_community.friend_games enable row level security;
revoke all on private_community.friend_links, private_community.friend_games
  from public, anon, authenticated;

-- Internal projection only. Never return Auth or administration records.
create function private_community.friend_card(who uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('userId',p.user_id,'username',p.username,
    'displayName',p.display_name,'avatar',p.avatar)
  from public.community_profiles p join auth.users u on u.id=p.user_id
  where p.user_id=who and u.email_confirmed_at is not null
    and (u.banned_until is null or u.banned_until<=now())
    and nullif(btrim(p.display_name),'') is not null and nullif(p.username,'') is not null
    and not exists(select from private_community.account_admin_state a
                   where a.user_id=who and a.blocked_at is not null)
$$;
revoke all on function private_community.friend_card(uuid) from public,anon,authenticated;

create function public.friends_mvp(
  operation text, handle text default null, target uuid default null,
  decision text default null, game_id text default null
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  peer uuid;
  card jsonb;
  pair private_community.friend_links%rowtype;
  invitation private_community.friend_games%rowtype;
  result jsonb;
begin
  if me is null or private_community.friend_card(me) is null then
    raise exception 'PROFILE_REQUIRED';
  end if;

  if operation in ('search','send') then
    handle := lower(regexp_replace(btrim(handle),'^@',''));
    if handle is null or handle !~ '^[a-z0-9_]{3,24}$' then raise exception 'INVALID_USERNAME'; end if;
    select user_id into peer from public.community_profiles where username=handle;
    card := private_community.friend_card(peer);
    if operation='search' then
      return case when card is null or peer=me then '[]'::jsonb else jsonb_build_array(card) end;
    end if;
    if peer=me then raise exception 'SELF_REQUEST'; end if;
    if card is null then raise exception 'NOT_FOUND'; end if;
    insert into private_community.friend_links(sender,recipient) values(me,peer)
      on conflict do nothing returning * into pair;
    if not found then raise exception 'PAIR_EXISTS'; end if;
    return jsonb_build_object('id',pair.id,'status','pending');
  end if;

  if operation in ('friends','requests','invites') then
    select coalesce(jsonb_agg(item order by stamp desc),'[]'::jsonb) into result
    from (
      select case when operation='invites' then g.created_at else f.created_at end stamp,
        case operation
        when 'friends' then c.profile
        when 'requests' then jsonb_build_object('id',f.id,'user',c.profile,'createdAt',f.created_at,
          'direction',case when f.sender=me then 'outgoing' else 'incoming' end)
        else jsonb_build_object('id',g.id,'user',c.profile,'createdAt',g.created_at,
          'direction',case when g.sender=me then 'outgoing' else 'incoming' end,
          'gameId',g.game,'expiresAt',g.expires_at,
          'status',case when g.status='pending' and g.expires_at<=now() then 'expired' else g.status end)
        end item
      from private_community.friend_links f
      left join private_community.friend_games g on g.link=f.id and operation='invites'
      cross join lateral (select private_community.friend_card(
        case when f.sender=me then f.recipient else f.sender end) profile) c
      where (f.sender=me or f.recipient=me) and c.profile is not null
        and ((operation='requests' and f.accepted_at is null)
          or (operation='friends' and f.accepted_at is not null)
          or (operation='invites' and f.accepted_at is not null and g.id is not null))
    ) rows_for_user;
    return result;
  end if;

  if operation in ('respond','answer') and (decision is null or decision not in ('accept','decline'))
    then raise exception 'INVALID_DECISION'; end if;
  if operation='respond' then
    select * into pair from private_community.friend_links
      where id=target and recipient=me and accepted_at is null for update;
    if not found or private_community.friend_card(pair.sender) is null then raise exception 'NOT_FOUND'; end if;
    if decision='accept' then
      update private_community.friend_links set accepted_at=now() where id=pair.id;
    else
      delete from private_community.friend_links where id=pair.id;
    end if;
  elsif operation in ('remove','invite') then
    select * into pair from private_community.friend_links where accepted_at is not null
      and ((sender=me and recipient=target) or (sender=target and recipient=me)) for update;
    if not found then raise exception 'NOT_FOUND'; end if;
    if operation='remove' then
      delete from private_community.friend_links where id=pair.id;
      return jsonb_build_object('id',target,'status','removed');
    end if;
    if game_id is distinct from 'games/tic-tac-toe-online.js' then raise exception 'INVALID_GAME'; end if;
    if private_community.friend_card(target) is null then raise exception 'NOT_FOUND'; end if;
    insert into private_community.friend_games as old(link,sender,game) values(pair.id,me,game_id)
      on conflict(link) do update set id=excluded.id,sender=excluded.sender,
        created_at=excluded.created_at,expires_at=excluded.expires_at,status='pending'
      where old.status<>'pending' or old.expires_at<=now()
      returning * into invitation;
    if not found then raise exception 'INVITE_PENDING'; end if;
    return jsonb_build_object('id',invitation.id,'status','pending','expiresAt',invitation.expires_at);
  elsif operation='answer' then
    select g.* into invitation from private_community.friend_links f
      join private_community.friend_games g on g.link=f.id
      where g.id=target and g.status='pending' and f.accepted_at is not null
        and ((f.sender=me and f.recipient=g.sender) or (f.recipient=me and f.sender=g.sender))
      for update of f,g;
    if not found or private_community.friend_card(invitation.sender) is null then raise exception 'NOT_FOUND'; end if;
    if invitation.expires_at<=clock_timestamp() then raise exception 'EXPIRED'; end if;
    update private_community.friend_games set status=case decision when 'accept' then 'accepted' else 'declined' end
      where id=target;
  else
    raise exception 'INVALID_OPERATION';
  end if;
  return jsonb_build_object('id',target,'status',case decision when 'accept' then 'accepted' else 'declined' end);
end $$;
revoke all on function public.friends_mvp(text,text,uuid,text,text) from public,anon,authenticated;
grant execute on function public.friends_mvp(text,text,uuid,text,text) to authenticated;
