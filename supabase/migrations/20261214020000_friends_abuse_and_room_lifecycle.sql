-- Post-audit remediation (D-04, D-06):
-- 1. Enforce sender->recipient cooldown after declined friend requests and cap concurrent outgoing pending requests.
-- 2. Bound list queries (friends, requests, invites) with LIMIT 200.
-- 3. Reflect 30-minute private_community.friend_rooms expiry in friends_mvp('invites') status.
begin;

create table private_community.friend_request_cooldowns (
  sender uuid not null references public.community_profiles(user_id) on delete cascade,
  recipient uuid not null references public.community_profiles(user_id) on delete cascade,
  declined_count integer not null default 1 check (declined_count >= 1),
  last_declined_at timestamptz not null default clock_timestamp(),
  cooldown_until timestamptz not null,
  primary key (sender, recipient),
  check (sender <> recipient)
);

create index friend_request_cooldowns_until
  on private_community.friend_request_cooldowns(sender, cooldown_until);

alter table private_community.friend_request_cooldowns enable row level security;
revoke all on private_community.friend_request_cooldowns
  from public, anon, authenticated, service_role;

create or replace function public.friends_mvp(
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
    if exists (
      select from private_community.friend_links f
      where (f.sender=me and f.recipient=peer) or (f.sender=peer and f.recipient=me)
    ) then
      raise exception 'PAIR_EXISTS';
    end if;
    if exists (
      select from private_community.friend_request_cooldowns c
      where c.sender=me and c.recipient=peer and c.cooldown_until>clock_timestamp()
    ) then
      raise exception 'RATE_LIMITED';
    end if;
    if (
      select count(*) from private_community.friend_links f
      where f.sender=me and f.accepted_at is null
    ) >= 20 then
      raise exception 'RATE_LIMITED';
    end if;
    insert into private_community.friend_links(sender,recipient) values(me,peer)
      on conflict do nothing returning * into pair;
    if not found then raise exception 'PAIR_EXISTS'; end if;
    return jsonb_build_object('id',pair.id,'status','pending');
  end if;

  if operation in ('friends','requests','invites') then
    select coalesce(jsonb_agg(item order by stamp desc, sort_id desc),'[]'::jsonb) into result
    from (
      select
        case when operation='invites' then g.created_at else f.created_at end as stamp,
        case when operation='invites' then g.id else f.id end as sort_id,
        case operation
        when 'friends' then c.profile
        when 'requests' then jsonb_build_object('id',f.id,'user',c.profile,'createdAt',f.created_at,
          'direction',case when f.sender=me then 'outgoing' else 'incoming' end)
        else jsonb_build_object('id',g.id,'user',c.profile,'createdAt',g.created_at,
          'direction',case when g.sender=me then 'outgoing' else 'incoming' end,
          'gameId',g.game,
          'expiresAt',case when g.status='accepted' and r.expires_at is not null then r.expires_at else g.expires_at end,
          'status',case
            when g.status='pending' and g.expires_at<=clock_timestamp() then 'expired'
            when g.status='accepted' and (r.room_id is null or r.expires_at<=clock_timestamp()) then 'expired'
            else g.status
          end)
        end as item
      from private_community.friend_links f
      left join private_community.friend_games g on g.link=f.id and operation='invites'
      left join private_community.friend_rooms r on r.link=f.id and r.invite_id=g.id and operation='invites'
      cross join lateral (select private_community.friend_card(
        case when f.sender=me then f.recipient else f.sender end) profile) c
      where (f.sender=me or f.recipient=me) and c.profile is not null
        and ((operation='requests' and f.accepted_at is null)
          or (operation='friends' and f.accepted_at is not null)
          or (operation='invites' and f.accepted_at is not null and g.id is not null))
      order by stamp desc, sort_id desc
      limit 200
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
      delete from private_community.friend_request_cooldowns
        where (sender=pair.sender and recipient=pair.recipient)
           or (sender=pair.recipient and recipient=pair.sender);
    else
      delete from private_community.friend_links where id=pair.id;
      insert into private_community.friend_request_cooldowns as c (
        sender, recipient, declined_count, last_declined_at, cooldown_until
      ) values (
        pair.sender, pair.recipient, 1, clock_timestamp(), clock_timestamp() + interval '15 minutes'
      )
      on conflict (sender, recipient) do update set
        declined_count = case
          when c.last_declined_at > clock_timestamp() - interval '24 hours' then c.declined_count + 1
          else 1
        end,
        last_declined_at = clock_timestamp(),
        cooldown_until = clock_timestamp() + case
          when c.last_declined_at > clock_timestamp() - interval '24 hours' and c.declined_count >= 2 then interval '24 hours'
          when c.last_declined_at > clock_timestamp() - interval '24 hours' and c.declined_count = 1 then interval '1 hour'
          else interval '15 minutes'
        end;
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
      where old.status<>'pending' or old.expires_at<=clock_timestamp()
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

revoke all on function public.friends_mvp(text,text,uuid,text,text) from public,anon,authenticated,service_role;
grant execute on function public.friends_mvp(text,text,uuid,text,text) to authenticated;

commit;
