-- Prepared for Preview only; no public player-facing creation or direct state write.
begin;
create table private_community.chess_matches (
  id uuid primary key, white_id uuid not null references public.community_profiles(user_id) on delete cascade,
  black_id uuid not null references public.community_profiles(user_id) on delete cascade,
  started_at timestamptz not null default clock_timestamp(), revision integer not null default 2,
  state jsonb not null, check(white_id<>black_id)
);
create table private_community.chess_scores (
  player uuid primary key references public.community_profiles(user_id) on delete cascade,
  rating integer not null default 1200, games integer not null default 0 check(games>=0)
);
create table private_community.chess_results (
  match_id uuid primary key references private_community.chess_matches(id) on delete cascade,
  result text not null check(result in ('1-0','0-1','1/2-1/2')), white_delta integer not null
);
alter table private_community.chess_matches enable row level security;
alter table private_community.chess_scores enable row level security;
alter table private_community.chess_results enable row level security;
revoke all on private_community.chess_matches,private_community.chess_scores,private_community.chess_results
  from public,anon,authenticated,service_role;

-- Called only by the future *trusted admission transaction* after both seats have accepted.
-- Never offer this SQL helper as a public RPC taking two user ids from a browser.
create function private_community.chess_start(p_id uuid,w uuid,b uuid,p_control text)
returns void language plpgsql set search_path='' as $$
declare
  begun timestamptz:=clock_timestamp(); ms bigint:=floor(extract(epoch from begun)*1000);
  base integer; increment integer; wn text; bn text; pgn text;
begin
  if p_control is null or p_control not in ('3+2','5+0','10+0') or w is null or b is null or w=b then raise exception 'INVALID'; end if;
  perform private_community.friend_pair_lock(w,b);
  if private_community.friend_blocked(w,b) then raise exception 'UNAVAILABLE'; end if;
  wn:=private_community.friend_card(w)->>'username'; bn:=private_community.friend_card(b)->>'username';
  if wn is null or bn is null or wn !~ '^[a-z0-9_]{3,24}$' or bn !~ '^[a-z0-9_]{3,24}$' then raise exception 'UNAVAILABLE'; end if;
  base:=case p_control when '3+2' then 180000 when '5+0' then 300000 else 600000 end;
  increment:=case when p_control='3+2' then 2000 else 0 end;
  pgn:=format(E'[Event "DRAGOSVSEGDA Preview"]\n[White "%s"]\n[Black "%s"]\n[TimeControl "%s+%s"]\n[Result "*"]\n\n*',wn,bn,base/1000,increment/1000);
  insert into private_community.chess_matches(id,white_id,black_id,started_at,state)
    values(p_id,w,b,begun,jsonb_build_object('id',p_id,'w',w,'b',b,'rev',2,'status','playing',
      'control',p_control,'clock',jsonb_build_object('w',base,'b',base),'inc',increment,
      'created',ms,'since',ms,'joined',ms,'result','*','reason',null,'pgn',pgn));
end $$;
create function private_community.chess_access(m private_community.chess_matches,u uuid)
returns boolean language sql stable set search_path='' as $$
  select u in (m.white_id,m.black_id) and private_community.friend_card(m.white_id) is not null
    and private_community.friend_card(m.black_id) is not null
    and not exists(select from private_community.friend_blocks x where
      ((x.blocker=m.white_id and x.peer=m.black_id) or (x.blocker=m.black_id and x.peer=m.white_id))
      and (x.lifted_at is null or x.blocked_at>=m.started_at))
$$;
-- Only Edge can call these RPCs. Its actor is from Auth.getUser, not a client argument.
create function public.chess_server_read(p_match uuid,p_actor uuid) returns jsonb
language plpgsql security definer set search_path='' as $$
declare m private_community.chess_matches;
begin
  select * into m from private_community.chess_matches where id=p_match;
  if not found or not coalesce(private_community.chess_access(m,p_actor),false) then raise exception 'UNAVAILABLE'; end if;
  return jsonb_build_object('state',m.state,'now',floor(extract(epoch from clock_timestamp())*1000),
    'scores',(select coalesce(jsonb_agg(jsonb_build_array(player,rating)),'[]'::jsonb)
      from private_community.chess_scores where player in (m.white_id,m.black_id)));
end $$;
create function public.chess_server_commit(p_match uuid,p_actor uuid,p_revision integer,p_next jsonb)
returns jsonb language plpgsql security definer set search_path='' as $$
declare m private_community.chess_matches; ra integer; rb integer; delta integer; score numeric; result text; next_status text;
begin
  select * into m from private_community.chess_matches where id=p_match;
  if not found or p_actor is null or p_actor not in (m.white_id,m.black_id) then raise exception 'UNAVAILABLE'; end if;
  perform private_community.friend_pair_lock(m.white_id,m.black_id);
  select * into m from private_community.chess_matches where id=p_match for update;
  if not found or not coalesce(private_community.chess_access(m,p_actor),false) then raise exception 'UNAVAILABLE'; end if;
  if m.revision is distinct from p_revision or m.state->>'status' <> 'playing' then raise exception 'STALE'; end if;
  next_status:=p_next->>'status'; result:=p_next->>'result';
  if p_next is null or (p_next->>'rev')::integer is distinct from p_revision+1
    or (p_next->'id') is distinct from m.state->'id' or (p_next->'w') is distinct from m.state->'w'
    or (p_next->'b') is distinct from m.state->'b' or p_next->'control' is distinct from m.state->'control'
    or p_next->>'pgn' is null or next_status is null or next_status not in ('playing','done')
    or result is null or (next_status='playing' and result<>'*')
    or (next_status='done' and result not in ('1-0','0-1','1/2-1/2')) then raise exception 'INVALID'; end if;
  if next_status='done' then
    -- Globally consistent lock order even for simultaneous matches with common players.
    insert into private_community.chess_scores(player) select player from
      (values(m.white_id),(m.black_id)) as players(player) order by player on conflict do nothing;
    perform player from private_community.chess_scores where player in (m.white_id,m.black_id) order by player for update;
    select rating into ra from private_community.chess_scores where player=m.white_id;
    select rating into rb from private_community.chess_scores where player=m.black_id;
    score:=case result when '1-0' then 1 when '0-1' then 0 else 0.5 end;
    delta:=floor(24*(score-1/(1+power(10::numeric,(rb-ra)/400.0)))+0.5);
    insert into private_community.chess_results values(p_match,result,delta);
    update private_community.chess_scores set rating=rating+case when player=m.white_id then delta else -delta end,
      games=games+1 where player in (m.white_id,m.black_id);
  end if;
  update private_community.chess_matches set revision=p_revision+1,state=p_next where id=p_match;
  return public.chess_server_read(p_match,p_actor);
end $$;
revoke all on function private_community.chess_start(uuid,uuid,uuid,text),
  private_community.chess_access(private_community.chess_matches,uuid),public.chess_server_read(uuid,uuid),
  public.chess_server_commit(uuid,uuid,integer,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.chess_server_read(uuid,uuid),public.chess_server_commit(uuid,uuid,integer,jsonb) to service_role;
commit;
