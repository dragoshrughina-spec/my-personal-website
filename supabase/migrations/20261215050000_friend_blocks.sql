-- A reversible, directional decision. A block in either direction suspends Friends
-- interaction without deleting a link, extending a room, or changing chat permissions.
begin;
create table private_community.friend_blocks (
  blocker uuid not null references public.community_profiles(user_id) on delete cascade,
  peer uuid not null references public.community_profiles(user_id) on delete cascade,
  blocked_at timestamptz not null default clock_timestamp(),
  lifted_at timestamptz,
  username_at_block text,
  primary key(blocker,peer),
  check (blocker <> peer),
  check (username_at_block is null or username_at_block ~ '^[a-z0-9_]{3,24}$')
);
create index friend_blocks_peer on private_community.friend_blocks(peer,blocker);
alter table private_community.friend_blocks enable row level security;
revoke all on private_community.friend_blocks from public,anon,authenticated,service_role;

create function private_community.friend_blocked(a uuid,b uuid) returns boolean
language sql stable security invoker set search_path='' as $$
  select exists(select from private_community.friend_blocks
    where lifted_at is null and ((blocker=a and peer=b) or (blocker=b and peer=a)))
$$;
-- Serialize a new pair against a simultaneous block even when there is no link row yet.
-- Distinct namespace from 42001 (sender quota) and the bigint inbox lock.
create function private_community.friend_pair_lock(a uuid,b uuid) returns void
language sql volatile security invoker set search_path='' as $$
  select pg_catalog.pg_advisory_xact_lock(42002,
    pg_catalog.hashtext(least(a,b)::text || ':' || greatest(a,b)::text))
$$;
revoke all on function private_community.friend_blocked(uuid,uuid),
  private_community.friend_pair_lock(uuid,uuid) from public,anon,authenticated,service_role;

-- This projection already gates search, both participants of a room, invitations,
-- account activity and head-to-head scores. A hidden peer looks unavailable.
create or replace function private_community.friend_card(who uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('userId',p.user_id,'username',p.username,
    'displayName',p.display_name,'avatar',p.avatar)
  from public.community_profiles p join auth.users u on u.id=p.user_id
  where p.user_id=who and u.email_confirmed_at is not null
    and (u.banned_until is null or u.banned_until<=now())
    and nullif(btrim(p.display_name),'') is not null and nullif(p.username,'') is not null
    and not private_community.friend_blocked((select auth.uid()),who)
    and not exists(select from private_community.account_admin_state a
                   where a.user_id=who and a.blocked_at is not null)
$$;
revoke all on function private_community.friend_card(uuid) from public,anon,authenticated;

create function public.friend_blocks(p_action text, p_peer uuid default null, p_after uuid default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare
  me uuid := auth.uid();
  profile jsonb;
  result jsonb;
  linked boolean;
begin
  if me is null or private_community.friend_card(me) is null then raise exception 'PROFILE_REQUIRED'; end if;
  if p_action='list' and p_peer is null then
    with page as (
      select peer,username_at_block,blocked_at from private_community.friend_blocks
      where blocker=me and lifted_at is null and (p_after is null or peer>p_after)
      order by peer limit 31
    ), shown as (select * from page order by peer limit 30)
    select jsonb_build_object(
      'items',coalesce(jsonb_agg(jsonb_build_object('userId',peer,'username',username_at_block,
        'blockedAt',blocked_at) order by peer),'[]'::jsonb),
      'next',case when (select count(*) from page)>30 then (select peer from shown order by peer desc limit 1) end)
    into result from shown;
    return result;
  end if;
  if p_action is null or p_action not in ('block','unblock') or p_peer is null or p_after is not null then
    raise exception 'INVALID_OPERATION';
  end if;
  if me=p_peer then raise exception 'SELF_REQUEST'; end if;
  perform private_community.friend_pair_lock(me,p_peer);
  -- Match the parent-first row order used by respond, invite, answer and move.
  perform 1 from private_community.friend_links
    where (sender=me and recipient=p_peer) or (sender=p_peer and recipient=me) for update;
  linked:=found;
  if p_action='block' then
    if not exists(select from private_community.friend_blocks where blocker=me and peer=p_peer and lifted_at is null) then
      profile:=private_community.friend_card(p_peer);
      -- A known pair can independently block in both directions. Never reveal the
      -- current handle of an account hidden from the caller.
      if profile is null and not linked then raise exception 'NOT_FOUND'; end if;
      insert into private_community.friend_blocks(blocker,peer,username_at_block)
        values(me,p_peer,profile->>'username')
        on conflict(blocker,peer) do update set blocked_at=excluded.blocked_at,
          username_at_block=excluded.username_at_block,lifted_at=null;
    end if;
    return jsonb_build_object('userId',p_peer,'status','blocked');
  end if;
  update private_community.friend_blocks set lifted_at=clock_timestamp(),username_at_block=null
    where blocker=me and peer=p_peer and lifted_at is null;
  if not found then raise exception 'NOT_FOUND'; end if;
  return jsonb_build_object('userId',p_peer,'status','unblocked');
end $$;
revoke all on function public.friend_blocks(text,uuid,uuid) from public,anon,authenticated,service_role;
grant execute on function public.friend_blocks(text,uuid,uuid) to authenticated;

-- Retain the 20261215000000 quota/cooldown logic. Serialize a send against
-- a block before testing pair existence, and guard removal even with a stored UUID.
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
    -- One sender per lock, never lock the peer. Two integer keys are disjoint
    -- from the bigint inbox lock. At READ COMMITTED the following statements
    -- see the previous writer's commit even if this call had to wait for it.
    perform pg_catalog.pg_advisory_xact_lock(42001, pg_catalog.hashtext(me::text));
    perform private_community.friend_pair_lock(me,peer);
    if private_community.friend_blocked(me,peer) then raise exception 'NOT_FOUND'; end if;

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
    if not found or private_community.friend_blocked(me,target) then raise exception 'NOT_FOUND'; end if;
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

-- Suppress existing events and unread counts in both directions. Hidden rows
-- do not change read state, including when the viewer reads all visible items.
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
    'items', coalesce(jsonb_agg(jsonb_build_object(
      'id',n.id,'kind',n.kind,'username',private_community.friend_card(n.actor)->>'username',
      'createdAt',n.created_at,'read',n.seen
    ) order by n.created_at desc,n.id desc),'[]'::jsonb)
  ) into inbox from private_community.friend_notifications n where n.recipient=me
    and not private_community.friend_blocked(me,n.actor);
  return inbox;
end $$;
revoke all on function public.friend_notifications(text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.friend_notifications(text,uuid) to authenticated;

commit;
