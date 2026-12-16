-- Pixel Battle. Event revision is also the commit-order cursor: the event row is
-- locked until all affected cells, moves and counters (or the audit) are committed.
begin;

create table private_community.pixel_events (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(title) between 1 and 60),
  size int not null check (size in (50,100,200)),
  palette text[] not null check (cardinality(palette) between 2 and 64),
  cooldown int not null check (cooldown between 1 and 86400),
  status text not null default 'active' check (status in ('active','paused','finished','archived')),
  revision int not null default 0,
  moves int not null default 0 check (moves between 0 and 250000),
  total int not null default 0 check (total between 0 and moves),
  created_at timestamptz not null default clock_timestamp()
);
create unique index pixel_open_event on private_community.pixel_events ((true))
  where status in ('active','paused');

create table private_community.pixel_cells (
  event_id uuid not null references private_community.pixel_events,
  x smallint not null,
  y smallint not null,
  color smallint not null,
  revision int not null,
  primary key (event_id,x,y)
);
-- A cleared pixel is a -1 tombstone so clients that missed an undo can catch up.
create index pixel_cells_delta on private_community.pixel_cells(event_id,revision);

create table private_community.pixel_players (
  event_id uuid not null references private_community.pixel_events,
  player uuid not null references auth.users on delete cascade,
  score int not null check (score >= 0),
  next_at timestamptz not null,
  primary key (event_id,player)
);
create index pixel_scores on private_community.pixel_players(event_id,score desc,player) where score>0;
create index pixel_account on private_community.pixel_players(player);

create table private_community.pixel_moves (
  event_id uuid not null references private_community.pixel_events,
  revision int not null,
  player uuid references auth.users on delete set null,
  request_id uuid not null,
  x smallint not null,
  y smallint not null,
  color smallint not null,
  placed_at timestamptz not null,
  next_at timestamptz not null,
  undone boolean not null default false,
  primary key (event_id,revision),
  unique (player,event_id,request_id)
);
create index pixel_before on private_community.pixel_moves(event_id,x,y,revision desc) where not undone;

alter table private_community.pixel_events enable row level security;
alter table private_community.pixel_cells enable row level security;
alter table private_community.pixel_players enable row level security;
alter table private_community.pixel_moves enable row level security;
revoke all on private_community.pixel_events, private_community.pixel_cells,
  private_community.pixel_players, private_community.pixel_moves
  from public, anon, authenticated, service_role;

create function public.pixel_board(p_event uuid default null, p_since int default null)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  e private_community.pixel_events;
  me uuid := auth.uid();
  eligible boolean := me is not null and private_community.friend_card(me) is not null;
  snapshot boolean;
  cells jsonb;
begin
  select * into e from private_community.pixel_events
    where case when p_event is null then status <> 'archived' else id=p_event end
    order by (status in ('active','paused')) desc, created_at desc limit 1;
  if not found then return null; end if;
  snapshot := p_event is null or p_since is null or p_since not between 0 and e.revision;
  if not snapshot and p_since=e.revision then
    cells := '[]';
  else
    select jsonb_agg(jsonb_build_array(c.x,c.y,c.color)) into cells
      from private_community.pixel_cells c
      where c.event_id=e.id and case when snapshot then c.color>=0 else c.revision>p_since end;
  end if;
  return jsonb_build_object('eventId',e.id,'title',e.title,'size',e.size,'palette',e.palette,
    'cooldown',e.cooldown,'status',e.status,'revision',e.revision,'serverTime',statement_timestamp(),
    'canPlay',eligible and e.status='active' and e.moves<250000,
    'nextAt',case when eligible then (select next_at from private_community.pixel_players
      where event_id=e.id and player=me) end,
    'full',snapshot,'cells',coalesce(cells,'[]'));
end;
$$;

create function public.pixel_place(p_event uuid,p_x int,p_y int,p_color int,p_request uuid)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  e private_community.pixel_events;
  prior private_community.pixel_moves;
  placed timestamptz;
  ready_at timestamptz;
begin
  if me is null or private_community.friend_card(me) is null then raise exception 'PROFILE_REQUIRED'; end if;
  if p_request is null then raise exception 'REQUEST_CONFLICT'; end if;
  select * into e from private_community.pixel_events where id=p_event for update;
  if not found then raise exception 'NOT_FOUND'; end if;
  select * into prior from private_community.pixel_moves
    where player=me and event_id=e.id and request_id=p_request;
  if found then
    if (prior.x,prior.y,prior.color) is distinct from (p_x,p_y,p_color) then
      raise exception 'REQUEST_CONFLICT';
    end if;
    return jsonb_build_object('revision',prior.revision,'nextAt',prior.next_at,'replayed',true);
  end if;
  if e.status='paused' then raise exception 'EVENT_PAUSED'; end if;
  if e.status<>'active' then raise exception 'EVENT_CLOSED'; end if;
  if e.moves>=250000 then raise exception 'EVENT_FULL'; end if;
  if p_x is null or p_y is null or p_x not between 0 and e.size-1 or p_y not between 0 and e.size-1 then
    raise exception 'INVALID_CELL';
  end if;
  if p_color is null or p_color not between 0 and cardinality(e.palette)-1 then
    raise exception 'INVALID_COLOR';
  end if;
  placed := clock_timestamp();
  ready_at := placed+make_interval(secs=>e.cooldown);
  insert into private_community.pixel_players as p(event_id,player,score,next_at)
    values(e.id,me,1,ready_at)
    on conflict(event_id,player) do update set score=p.score+1,next_at=excluded.next_at
    where p.next_at<=placed;
  if not found then raise exception 'COOLDOWN'; end if;
  update private_community.pixel_events set revision=revision+1,moves=moves+1,total=total+1
    where id=e.id returning * into e;
  insert into private_community.pixel_moves(event_id,revision,player,request_id,x,y,color,placed_at,next_at)
    values(e.id,e.revision,me,p_request,p_x,p_y,p_color,placed,ready_at);
  insert into private_community.pixel_cells(event_id,x,y,color,revision) values(e.id,p_x,p_y,p_color,e.revision)
    on conflict(event_id,x,y) do update set color=excluded.color,revision=excluded.revision;
  return jsonb_build_object('revision',e.revision,'nextAt',ready_at,'replayed',false);
end;
$$;

create function public.pixel_stats(p_event uuid,p_limit int default 3)
returns jsonb language plpgsql stable security definer set search_path = '' as $$
declare
  me uuid := auth.uid();
  hits int;
  total_moves int;
  leaders jsonb;
begin
  select total into total_moves from private_community.pixel_events where id=p_event;
  if not found then raise exception 'NOT_FOUND'; end if;
  if p_limit is null or p_limit not between 1 and 100 then raise exception 'INVALID_LIMIT'; end if;
  if me is not null and private_community.friend_card(me) is not null then
    select score into hits from private_community.pixel_players where event_id=p_event and player=me;
  end if;
  -- Match counts include historical contributions. Only visible profiles can be named.
  with top_scores as (
    select player,score,rank() over(order by score desc) as place
      from private_community.pixel_players where event_id=p_event and score>0
      order by score desc,player limit p_limit
  )
  select jsonb_agg(jsonb_build_object('username',profile->>'username','avatar',profile->>'avatar',
    'score',score,'place',place) order by score desc,player) into leaders
    from top_scores cross join lateral (select private_community.friend_card(player) as profile) f;
  return jsonb_build_object('total',total_moves,'players',(select count(*) from private_community.pixel_players
    where event_id=p_event and score>0),'mine',coalesce(hits,0),'place',case when hits>0 then
    1+(select count(*) from private_community.pixel_players where event_id=p_event and score>hits) end,
    'leaders',coalesce(leaders,'[]'));
end;
$$;

-- site-posts verifies the Firebase ID token and the owner UID before setting
-- p_actor from the token subject. No client role may invoke this function.
create function public.admin_pixel(p_action text,p_actor text,p_args jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  e private_community.pixel_events;
  colors text[];
  event_title text;
  event_size int;
  delay_seconds int;
  selected int[];
  before_rev int;
  new_status text;
  summary jsonb;
begin
  if nullif(btrim(p_actor),'') is null or length(p_actor)>128 then raise insufficient_privilege; end if;
  if jsonb_typeof(p_args) is distinct from 'object' or length(p_args::text)>4096 then
    raise exception 'INVALID_CONFIG';
  end if;
  if p_action='list' then
    return coalesce((select jsonb_agg(jsonb_build_object('eventId',v.id,'title',v.title,'size',v.size,
      'palette',v.palette,'cooldown',v.cooldown,'status',v.status,'revision',v.revision,
      'createdAt',v.created_at) order by v.created_at desc)
      from private_community.pixel_events v),'[]');
  elsif p_action='create' then
    event_title := btrim(p_args->>'title');
    if jsonb_typeof(p_args->'title') is distinct from 'string' or length(event_title) not between 1 and 60
       or jsonb_typeof(p_args->'palette') is distinct from 'array'
       or jsonb_typeof(p_args->'size') is distinct from 'number'
       or jsonb_typeof(p_args->'cooldown') is distinct from 'number'
       or (p_args->>'size') not in ('50','100','200')
       or (p_args->>'cooldown') !~ '^[1-9][0-9]{0,4}$' then raise exception 'INVALID_CONFIG'; end if;
    event_size := (p_args->>'size')::int;
    delay_seconds := (p_args->>'cooldown')::int;
    colors := array(select upper(value) from jsonb_array_elements_text(p_args->'palette'));
    if delay_seconds>86400 or cardinality(colors) not between 2 and 64
       or exists(select from unnest(colors) as c where c is null or c !~ '^#[A-F0-9]{6}$')
       or cardinality(colors)<>(select count(distinct c) from unnest(colors) as c) then
      raise exception 'INVALID_CONFIG';
    end if;
    insert into private_community.pixel_events(title,size,palette,cooldown)
      values(event_title,event_size,colors,delay_seconds) on conflict do nothing returning * into e;
    if not found then raise exception 'EVENT_EXISTS'; end if;
  elsif p_action='history' then
    before_rev := (p_args->>'before')::int;
    select * into e from private_community.pixel_events where id=(p_args->>'eventId')::uuid;
    if not found then raise exception 'NOT_FOUND'; end if;
    return coalesce((select jsonb_agg(jsonb_build_object('revision',m.revision,'x',m.x,'y',m.y,
      'color',m.color,'username',p.username,'at',m.placed_at,'undone',m.undone) order by m.revision desc)
      from (select * from private_community.pixel_moves
        where event_id=e.id and (before_rev is null or revision<before_rev)
        order by revision desc limit 50) m
      left join public.community_profiles p on p.user_id=m.player),'[]');
  elsif p_action in ('pause','resume','finish','archive','undo') then
    if p_args->'confirm' is distinct from 'true'::jsonb then raise exception 'CONFIRM_REQUIRED'; end if;
    select * into e from private_community.pixel_events where id=(p_args->>'eventId')::uuid for update;
    if not found then raise exception 'NOT_FOUND'; end if;
    if e.status='archived' then raise exception 'INVALID_STATE'; end if;
    if p_action='undo' then
      if jsonb_typeof(p_args->'revisions') is distinct from 'array' then raise exception 'INVALID_UNDO'; end if;
      if jsonb_array_length(p_args->'revisions') not between 1 and 20 or
        exists(select from jsonb_array_elements(p_args->'revisions')
          where jsonb_typeof(value)<>'number' or value::text !~ '^[1-9][0-9]{0,5}$') then
        raise exception 'INVALID_UNDO';
      end if;
      selected := array(select value::int from jsonb_array_elements_text(p_args->'revisions'));
      if cardinality(selected)<>(select count(*) from private_community.pixel_moves
        where event_id=e.id and revision=any(selected) and not undone) then raise exception 'INVALID_UNDO'; end if;

      -- Preserve cooldown and request IDs. A retry cannot revive a moderated move.
      with removed as (
        update private_community.pixel_moves set undone=true
          where event_id=e.id and revision=any(selected) returning player
      )
      update private_community.pixel_players as p set score=p.score-r.n
        from (select player,count(*)::int as n from removed group by player) r
        where p.event_id=e.id and p.player=r.player;
      update private_community.pixel_events set total=total-cardinality(selected),revision=revision+1
        where id=e.id returning * into e;

      -- Rebuild only the affected coordinates, retaining any later valid paint.
      update private_community.pixel_cells c set revision=e.revision,
        color=coalesce((select m.color from private_community.pixel_moves m
          where m.event_id=e.id and m.x=c.x and m.y=c.y and not m.undone
          order by m.revision desc limit 1),-1)
        where c.event_id=e.id and (c.x,c.y) in
          (select x,y from private_community.pixel_moves where event_id=e.id and revision=any(selected));
    else
      new_status := case
        when p_action='pause' and e.status='active' then 'paused'
        when p_action='resume' and e.status='paused' then 'active'
        when p_action='finish' and e.status in ('active','paused') then 'finished'
        when p_action='archive' and e.status='finished' then 'archived' end;
      if new_status is null then raise exception 'INVALID_STATE'; end if;
      update private_community.pixel_events set status=new_status,revision=revision+1
        where id=e.id returning * into e;
    end if;
  else
    raise exception 'INVALID_ACTION';
  end if;
  summary := jsonb_build_object('eventId',e.id,'status',e.status,'revision',e.revision);
  -- Existing audit taxonomy groups event controls under permission.
  insert into private_community.admin_audit_log(actor_id,actor_kind,action_key,target_type,target_id,details)
    values(p_actor,'firebase_owner','pixel.'||p_action,'permission','pixel.'||e.id,
      summary || jsonb_build_object('size',e.size,'cooldown',e.cooldown,'revisions',selected));
  return summary;
end;
$$;

revoke all on function public.pixel_board(uuid,int),public.pixel_place(uuid,int,int,int,uuid),
  public.pixel_stats(uuid,int),public.admin_pixel(text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.pixel_board(uuid,int),public.pixel_stats(uuid,int) to anon,authenticated;
grant execute on function public.pixel_place(uuid,int,int,int,uuid) to authenticated;
grant execute on function public.admin_pixel(text,text,jsonb) to service_role;

insert into private_community.pixel_events(title,size,palette,cooldown) values ('Пиксель Батл',100,array[
  '#FFFFFF','#D4D7D9','#898D90','#000000','#6D001A','#BE0039','#FF4500','#FFA800',
  '#FFD635','#FFF8B8','#00A368','#00CC78','#7EED56','#00756F','#009EAA','#00CCC0',
  '#2450A4','#3690EA','#51E9F4','#493AC1','#6A5CFF','#94B3FF','#811E9F','#B44AC0',
  '#C9B8FF','#DE107F','#FF3881','#FF99AA','#6D482F','#9C6926','#FFB470','#515252'
],60);
commit;
