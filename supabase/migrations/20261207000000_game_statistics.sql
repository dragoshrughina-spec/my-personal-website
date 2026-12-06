-- Only verified game operations can write these aggregates.
create table private_community.game_totals (
  player uuid references public.community_profiles(user_id) on delete cascade,
  game text, metric text, score bigint not null default 0 check(score >= 0),
  updated_at timestamptz not null default now(),
  primary key(player,game,metric)
);
create index game_rank on private_community.game_totals(game,metric,score desc,player);
create table private_community.click_batches (
  player uuid references public.community_profiles(user_id) on delete cascade,
  batch text, amount integer not null, received timestamptz not null default now(),
  primary key(player,batch)
);
create index click_window on private_community.click_batches(player,received);
alter table private_community.game_totals enable row level security;
alter table private_community.click_batches enable row level security;
revoke all on private_community.game_totals,private_community.click_batches from public,anon,authenticated,service_role;

create function public.button_stats() returns jsonb language sql stable security definer set search_path='' as $$
 with scores as (
 select t.player,t.score,p.username,p.avatar, row_number() over(order by score desc,player) as place
 from private_community.game_totals t join public.community_profiles p on p.user_id=t.player
 where game='button' and metric='clicks')
 select jsonb_build_object('total',coalesce(sum(score),0),'mine',coalesce(max(score) filter(where player=auth.uid()),0),
 'place',max(place) filter(where player=auth.uid()),'leaders',coalesce(jsonb_agg(jsonb_build_object(
 'username',username,'avatar',avatar,'owner',public.profile_is_site_owner(player),'score',score) order by place)
 filter(where place<=10),'[]'::jsonb)) from scores
$$;

create function public.save_button_batch(batch_id text, clicks integer, expected_player uuid) returns void
language plpgsql security definer set search_path='' as $$
declare who uuid:=auth.uid(); prior integer; recent integer; stamp timestamptz;
begin
 if who is null or who is distinct from expected_player or not exists(select 1 from public.community_profiles p join auth.users u on u.id=p.user_id
   where p.user_id=who and nullif(btrim(p.username),'') is not null and nullif(btrim(p.display_name),'') is not null
   and (u.banned_until is null or u.banned_until<=now()))
   or exists(select 1 from private_community.account_admin_state where user_id=who and blocked_at is not null)
 then raise exception 'profile_required'; end if;
 if clicks is null or clicks not between 1 and 100 or batch_id is null or batch_id !~ '^[0-9]{13}-[a-f0-9-]{36}$'
 then raise exception 'invalid_batch'; end if;
 perform pg_advisory_xact_lock(hashtextextended(who::text,0));
 select amount into prior from private_community.click_batches where player=who and batch=batch_id;
 if found then
   if prior<>clicks then raise exception 'invalid_batch'; end if;
   return;
 end if;
 stamp:=to_timestamp(split_part(batch_id,'-',1)::double precision/1000);
 if stamp not between now()-interval '10 minutes' and now()+interval '15 seconds' then raise exception 'expired_batch'; end if;
 delete from private_community.click_batches where player=who and received<now()-interval '11 minutes';
 select coalesce(sum(amount),0) into recent from private_community.click_batches where player=who and received>now()-interval '10 seconds';
 if recent+clicks>180 then raise exception 'rate_limit'; end if;
 insert into private_community.click_batches(player,batch,amount) values(who,batch_id,clicks);
 insert into private_community.game_totals as t(player,game,metric,score) values(who,'button','clicks',clicks)
 on conflict(player,game,metric) do update set score=t.score+excluded.score,updated_at=now();
end $$;

create function public.admin_game_stats(page_no integer) returns jsonb language sql stable security definer set search_path='' as $$
 select jsonb_build_object('players',count(distinct player),'clicks',coalesce(sum(score) filter(where game='button' and metric='clicks'),0),
 'rows',(select coalesce(jsonb_agg(to_jsonb(r)),'[]') from (select p.username,t.game,t.metric,t.score,t.updated_at
 from private_community.game_totals t join public.community_profiles p on p.user_id=t.player
 order by updated_at desc,player,game,metric limit 25 offset 25*least(greatest(page_no,0),100000)) r))
 from private_community.game_totals
$$;
revoke all on function public.button_stats(),public.save_button_batch(text,integer,uuid),public.admin_game_stats(integer) from public,anon,authenticated,service_role;
grant execute on function public.button_stats() to authenticated,anon;
grant execute on function public.save_button_batch(text,integer,uuid) to authenticated;
grant execute on function public.admin_game_stats(integer) to service_role;
