-- Candidate only; depends on 001_engines, 002_admission and native_chess_match.
begin;
alter table private_community.room_codes drop constraint room_codes_game_check,
  add constraint room_codes_game_check check(game in ('xo','battleship','chess'));
create table private_community.chess_lobbies(
  id uuid primary key references private_community.room_codes on delete cascade,
  control text not null check(control in ('3+2','5+0','10+0')),
  invite_id uuid unique, peer uuid references public.community_profiles(user_id) on delete cascade,
  link uuid references private_community.friend_links(id) on delete set null, declined boolean not null default false,
  check((invite_id is null)=(peer is null))
);
create index chess_invited_peer on private_community.chess_lobbies(peer) where peer is not null;
alter table private_community.chess_lobbies enable row level security;
revoke all on private_community.chess_lobbies from public,anon,authenticated,service_role;

-- Null for hidden, absent or revoked tickets. No game board or unaccepted friend's code is exposed.
create function private_community.chess_ticket(rid uuid) returns jsonb
language sql stable set search_path='' as $$
  select jsonb_strip_nulls(jsonb_build_object('game','chess','roomId',c.id,'via',case when l.invite_id is null then 'code' else 'friend' end,
    'inviteId',l.invite_id,'seat',case when c.host=auth.uid() then 1 else 2 end,'peer',case when c.host=auth.uid() then coalesce(c.guest,l.peer) else c.host end,
    'revision',coalesce(m.revision,case when c.cancelled or l.declined then 2 else 1 end),'control',l.control,
    'expiresAt',c.expires_at,'status',case when m.state->>'status'='done' then 'finished' when m.id is not null then 'playing'
      when l.declined then 'declined' when c.cancelled then 'cancelled' when c.expires_at<=statement_timestamp() then 'expired' else 'waiting' end,
    'code',case when auth.uid()=c.host and l.invite_id is null and c.guest is null and not c.cancelled and c.expires_at>statement_timestamp() then c.code end))
  from private_community.chess_lobbies l join private_community.room_codes c using(id)
  left join private_community.chess_matches m using(id)
  where c.id=rid and auth.uid() in (c.host,c.guest,l.peer) and private_community.friend_card(c.host) is not null
    and (coalesce(c.guest,l.peer) is null or (private_community.friend_card(coalesce(c.guest,l.peer)) is not null and not exists (
      select from private_community.friend_blocks b where ((b.blocker=c.host and b.peer=coalesce(c.guest,l.peer))
        or (b.peer=c.host and b.blocker=coalesce(c.guest,l.peer))) and (b.lifted_at is null or b.blocked_at>=c.created_at))))
    and (l.invite_id is null or m.id is not null or exists(select from private_community.friend_links f where f.id=l.link and f.accepted_at is not null))
$$;
create function private_community.chess_current() returns jsonb language sql stable set search_path='' as $$
  select t from private_community.room_codes c cross join lateral private_community.chess_ticket(c.id) t
  where c.game='chess' and auth.uid() in (c.host,c.guest) and t->>'status' in ('waiting','playing','finished')
  order by (t->>'status'<>'finished') desc,c.created_at desc limit 1
$$;
create function public.chess_room(p_action text,p_game text,p_room uuid default null,p_peer uuid default null,
  p_code jsonb default null,p_request uuid default null,p_control text default null)
returns jsonb language plpgsql security definer set search_path='' as $$
declare u uuid:=auth.uid(); rid uuid:=p_room; ctl text:=coalesce(p_control,'5+0'); linkid uuid; iid uuid;
  digits text:=case when jsonb_typeof(p_code)='string' then p_code#>>'{}' end;
  c private_community.room_codes; l private_community.chess_lobbies; prev private_community.room_receipts; ticket jsonb;
  fp jsonb:=jsonb_build_array(p_action,'chess',p_room,p_peer,case when p_action in ('create','invite') then ctl end);
  unavailable constant jsonb:='{"error":"CODE_UNAVAILABLE"}'; limited constant jsonb:='{"error":"RATE_LIMITED"}';
begin
  if u is null or private_community.friend_card(u) is null then raise exception 'PROFILE_REQUIRED'; end if;
  if p_game is distinct from 'chess' or p_action is null or p_action not in ('create','invite','join','get','accept','decline','cancel')
    or (p_action='get')<>(p_request is null) or (p_action='invite')<>(p_peer is not null)
    or (p_action<>'join' and (p_action in ('get','accept','decline','cancel'))<>(rid is not null))
    or (p_action<>'join' and p_code is not null) or (p_action not in ('create','invite') and p_control is not null)
    or ctl not in ('3+2','5+0','10+0') then raise exception 'INVALID_REQUEST'; end if;
  if p_action='get' then
    ticket:=private_community.chess_ticket(rid); if ticket is null then raise exception 'NOT_FOUND'; end if; return ticket;
  end if;
  perform pg_advisory_xact_lock(42401,hashtext(u::text));
  select * into prev from private_community.room_receipts where actor=u and request=p_request;
  if found then
    if prev.args<>fp or (p_action='join' and not exists(select from private_community.room_codes where id=prev.room and guest=u and code=digits))
      then raise exception 'REQUEST_CONFLICT'; end if;
    ticket:=private_community.chess_ticket(prev.room); if ticket is null then raise exception 'NOT_FOUND'; end if;
    return ticket||'{"replayed":true}'::jsonb;
  end if;
  if p_action in ('create','invite') then
    if private_community.chess_current()->>'status' in ('waiting','playing') or
      (select count(*) from private_community.room_receipts where actor=u and args->>0=p_action and created_at>clock_timestamp()-interval '10 minutes')
       >=(case p_action when 'create' then 5 else 10 end) then return limited; end if;
    if p_action='invite' then
      perform private_community.friend_pair_lock(u,p_peer);
      if private_community.friend_card(p_peer) is null then raise exception 'NOT_FOUND'; end if;
      select id into linkid from private_community.friend_links where accepted_at is not null
        and ((sender=u and recipient=p_peer) or (recipient=u and sender=p_peer)) for share;
      if not found then raise exception 'NOT_FOUND'; end if; iid:=gen_random_uuid();
    end if;
    rid:=private_community.allocate_room('chess');
    insert into private_community.chess_lobbies(id,control,invite_id,peer,link) values(rid,ctl,iid,p_peer,linkid);
    if iid is not null then
      insert into private_community.friend_notifications(recipient,actor,source_id,kind) values(p_peer,u,iid,'game_invite');
    end if;
  else
    if p_action='join' then
      delete from private_community.room_attempts where actor=u and attempted_at<=clock_timestamp()-interval '10 minutes';
      if (select count(*) from private_community.room_attempts where actor=u)>=10 then return limited; end if;
      insert into private_community.room_attempts(actor) values(u);
      if digits is null or octet_length(digits)<>6 or digits !~ '^[0-9]{6}$' then return unavailable; end if;
      select r.* into c from private_community.room_codes r join private_community.chess_lobbies x using(id)
        where x.invite_id is null and r.code=digits and r.reserved and (rid is null or rid=r.id)
        and r.host<>u and r.guest is null and not r.cancelled and r.expires_at>clock_timestamp();
      if not found then return unavailable; end if; rid:=c.id;
    else
      select * into c from private_community.room_codes where id=rid and game='chess';
      if not found or private_community.chess_ticket(rid) is null then raise exception 'NOT_FOUND'; end if;
    end if;
    select * into l from private_community.chess_lobbies where id=rid;
    if u<>c.host then perform private_community.friend_pair_lock(u,c.host);
    elsif l.peer is not null then perform private_community.friend_pair_lock(u,l.peer); end if;
    select * into c from private_community.room_codes where id=rid for update;
    if not found or c.cancelled or c.guest is not null or c.expires_at<=clock_timestamp() then
      if p_action='join' then return unavailable; end if; raise exception 'ROUND_CLOSED'; end if;
    if private_community.friend_card(u) is null then raise exception 'PROFILE_REQUIRED'; end if;
    if p_action='join' then
      if private_community.friend_card(c.host) is null then return unavailable; end if;
    elsif private_community.chess_ticket(rid) is null then raise exception 'NOT_FOUND';
    elsif p_action='cancel' and u<>c.host or p_action in ('accept','decline') and u is distinct from l.peer then raise exception 'NOT_FOUND'; end if;
    if p_action in ('accept','join') then
      if private_community.chess_current()->>'status' in ('waiting','playing') then return limited; end if;
      update private_community.room_codes set guest=u where id=rid and expires_at>clock_timestamp();
      if not found then if p_action='join' then return unavailable; end if; raise exception 'ROUND_CLOSED'; end if;
      perform private_community.chess_start(rid,c.host,u,l.control);
      if l.invite_id is not null then
        update private_community.chess_matches set state=state||jsonb_build_object('inviteId',l.invite_id) where id=rid;
      end if;
    else
      update private_community.room_codes set cancelled=true where id=rid;
      if p_action='decline' then update private_community.chess_lobbies set declined=true where id=rid; end if;
    end if;
    if p_action in ('accept','decline') then
      insert into private_community.friend_notifications(recipient,actor,source_id,kind)
        values(c.host,u,l.invite_id,case p_action when 'accept' then 'game_accepted' else 'game_declined' end);
    end if;
  end if;
  if p_action in ('invite','accept','decline') then
    delete from private_community.friend_notifications where id in (select n.id from private_community.friend_notifications n
      where n.recipient=case when p_action='invite' then p_peer else c.host end order by n.created_at desc,n.id desc offset 50);
  end if;
  delete from private_community.room_receipts where actor=u and created_at<clock_timestamp()-interval '24 hours';
  insert into private_community.room_receipts(actor,request,args,room) values(u,p_request,fp,rid);
  return private_community.chess_ticket(rid);
end $$;
create function public.chess_invitations() returns jsonb language sql stable security definer set search_path='' as $$
  select coalesce(jsonb_agg(jsonb_build_object('roomId',c.id,'inviteId',l.invite_id,'outgoing',c.host=auth.uid(),
    'username',private_community.friend_card(case when c.host=auth.uid() then l.peer else c.host end)->>'username') order by c.created_at desc),'[]')
  from private_community.chess_lobbies l join private_community.room_codes c using(id)
  where l.peer is not null and auth.uid() in (c.host,l.peer) and c.guest is null and not c.cancelled
    and c.expires_at>statement_timestamp() and private_community.chess_ticket(c.id)->>'status'='waiting'
$$;
-- Decorate only events already authorized by the existing inbox.
create function public.chess_friend_notifications(p_action text,p_id uuid default null) returns jsonb
language plpgsql security definer set search_path='' as $$
declare inbox jsonb;
begin
  inbox:=public.friend_notifications(p_action,p_id);
  return jsonb_set(inbox,'{items}',coalesce((select jsonb_agg(
    case when l.id is not null and private_community.chess_ticket(l.id) is not null then i.item||
      jsonb_build_object('game','chess','roomId',l.id,'inviteId',l.invite_id) else i.item end order by i.ord)
    from jsonb_array_elements(inbox->'items') with ordinality i(item,ord)
    left join private_community.friend_notifications n on n.id=(i.item->>'id')::uuid and n.recipient=auth.uid()
    left join private_community.chess_lobbies l on l.invite_id=n.source_id and n.kind in ('game_invite','game_accepted','game_declined')),'[]'::jsonb));
end $$;
revoke all on function public.chess_friend_notifications(text,uuid) from public,anon,authenticated,service_role;
grant execute on function public.chess_friend_notifications(text,uuid) to authenticated;
create function public.native_chess_rating() returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('rating',(select rating from private_community.chess_scores where player=auth.uid() and private_community.friend_card(auth.uid()) is not null))
$$;
create function public.chess_home() returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('room',private_community.chess_current(),'rating',public.native_chess_rating()->'rating')
$$;
revoke all on function private_community.chess_ticket(uuid),private_community.chess_current(),
 public.chess_room(text,text,uuid,uuid,jsonb,uuid,text),public.chess_invitations(),public.native_chess_rating(),public.chess_home() from public,anon,authenticated,service_role;
grant execute on function public.chess_room(text,text,uuid,uuid,jsonb,uuid,text),public.chess_invitations(),public.native_chess_rating(),public.chess_home() to authenticated;
commit;
