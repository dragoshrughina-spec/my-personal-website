-- Keep the owner-only site-posts routes and masked account fields. No opponent IDs.
begin;
create or replace function public.admin_community_user_detail(p_user_id uuid)
returns jsonb language sql stable security definer set search_path = '' as $$
  select to_jsonb(x) from (
    select u.id,u.email,u.created_at,u.last_sign_in_at,
      u.email_confirmed_at is not null as email_confirmed,
      exists(select 1 from private_community.account_phone_verifications v where v.user_id=u.id) as phone_verified,
      (u.banned_until is not null and u.banned_until>now()) as auth_blocked,
      coalesce(p.display_name,left(coalesce(u.raw_user_meta_data->>'display_name',''),80)) as display_name,
      p.username,p.avatar,
      exists(select 1 from private_community.account_manual_approvals a where a.user_id=u.id) as manual_approved,
      exists(select 1 from private_community.account_admin_state s where s.user_id=u.id and s.blocked_at is not null) as blocked,
      (select s.block_reason from private_community.account_admin_state s where s.user_id=u.id and s.blocked_at is not null) as block_reason,
      app.status::text as application,
      private_community.can_chat(u.id) as chat_eligible,
      exists(select 1 from private_community.legend_members lm where lm.user_id=u.id)
        or private_community.has_permission(u.id,'chat.legend.read') as legend_access,
      (select regexp_replace(v.phone_e164, '^(.{0,3}).*(.{2})$', '\1••••\2') from private_community.account_phone_verifications v where v.user_id=u.id) as masked_phone,
      (select jsonb_agg(jsonb_build_object('id',r.role_id,'label',r.label,'color',r.color,'description',r.description,'position',r.position)
        order by r.position,r.label)
       from private_community.community_user_roles ur join private_community.community_roles r using(role_id)
       where ur.user_id=u.id and r.archived_at is null) as roles,
      (select jsonb_agg(distinct rp.permission_id order by rp.permission_id)
       from private_community.community_user_roles ur join private_community.community_role_permissions rp using(role_id)
       join private_community.community_permissions pm using(permission_id)
       join private_community.community_roles r using(role_id)
       where ur.user_id=u.id and (u.banned_until is null or u.banned_until<=now()) and pm.available and r.archived_at is null
        and not exists(select 1 from private_community.account_admin_state s where s.user_id=u.id and s.blocked_at is not null)
        and (rp.permission_id not in ('chat.legend.read','chat.legend.write') or private_community.can_chat(u.id))) as permissions,
      (select count(*) from public.public_chat_messages m where m.author_id=u.id)
        +(select count(*) from private_community.legend_messages m where m.author_id=u.id) as message_count,
      (select jsonb_build_object(
         'clicks',coalesce((select score from private_community.game_totals
           where player=u.id and game='button' and metric='clicks'),0),
         'wins',coalesce(sum(case when player_a=u.id then wins_a else wins_b end),0),
         'losses',coalesce(sum(case when player_a=u.id then wins_b else wins_a end),0),
         'draws',coalesce(sum(draws),0))
       from private_community.friend_match_records where u.id in (player_a,player_b)) as game_stats
    from auth.users u left join public.community_profiles p on p.user_id=u.id
      left join public.chat_applications app on app.user_id=u.id where u.id=p_user_id
  ) x;
$$;

-- Each match contributes one appearance per participant and one to the site count.
create or replace function public.admin_game_stats(page_no integer) returns jsonb
language sql stable security definer set search_path='' as $$
  with activity as (
    select player,score as clicks,0::bigint as played,updated_at
    from private_community.game_totals where game='button' and metric='clicks'
    union all
    select ids.player,0::bigint,r.wins_a+r.wins_b+r.draws,r.updated_at
    from private_community.friend_match_records r
    cross join lateral (values(r.player_a),(r.player_b)) as ids(player)
  ), users as (
    select player,sum(clicks) as score,sum(played) as played,max(updated_at) as updated_at
    from activity group by player
  )
  select jsonb_build_object(
    'players',count(*), 'clicks',coalesce(sum(score),0),
    'matches',coalesce(sum(played)/2,0),
    'hasMore',count(*)>25*(least(greatest(page_no,0),100000)+1),
    'rows',(select coalesce(jsonb_agg(to_jsonb(r) order by r.updated_at desc,r.username),'[]') from (
      select p.username,'button'::text as game,'clicks'::text as metric,s.score,s.played,s.updated_at
      from users s join public.community_profiles p on p.user_id=s.player
      order by s.updated_at desc,p.username limit 25 offset 25*least(greatest(page_no,0),100000)
    ) r)
  ) from users
$$;

revoke all on function public.admin_community_user_detail(uuid),public.admin_game_stats(integer)
  from public,anon,authenticated;
grant execute on function public.admin_community_user_detail(uuid),public.admin_game_stats(integer)
  to service_role;
commit;
