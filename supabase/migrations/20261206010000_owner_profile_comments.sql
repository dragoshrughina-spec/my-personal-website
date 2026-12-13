begin;

create table private_community.owner_profile_link (
  singleton boolean primary key default true check (singleton),
  user_id uuid unique not null references public.community_profiles(user_id) on delete cascade
);
alter table private_community.owner_profile_link enable row level security;
revoke all on private_community.owner_profile_link from public, anon, authenticated, service_role;

create function public.profile_is_site_owner(profile_id uuid) returns boolean
language sql stable security definer set search_path='' as $$
  select exists(select 1 from private_community.owner_profile_link where user_id=profile_id)
$$;
revoke all on function public.profile_is_site_owner(uuid) from public;
grant execute on function public.profile_is_site_owner(uuid) to authenticated,service_role;

create function public.change_owner_profile(actor text, profile_id uuid, linking boolean)
returns boolean language plpgsql security definer set search_path='' as $$
declare target uuid;
begin
  if linking then
    if not exists(select 1 from auth.users u where u.id=profile_id and (u.banned_until is null or u.banned_until<=now())) then return false; end if;
    insert into private_community.owner_profile_link(user_id) values(profile_id)
      on conflict do nothing returning user_id into target;
    if target is null then return public.profile_is_site_owner(profile_id); end if;
  else
    delete from private_community.owner_profile_link where singleton returning user_id into target;
    if target is null then return true; end if;
  end if;
  insert into private_community.admin_audit_log(actor_id,actor_kind,action_key,target_type,target_id)
  values(actor,'firebase_owner',case when linking then 'owner_profile.linked' else 'owner_profile.unlinked' end,'user',target::text);
  return true;
end $$;
revoke all on function public.change_owner_profile(text,uuid,boolean) from public,anon,authenticated;
grant execute on function public.change_owner_profile(text,uuid,boolean) to service_role;

alter table public.post_comments add column profile_id uuid references auth.users(id) on delete set null,
  add column profile_username text, add column profile_avatar text;
grant select(profile_username,profile_avatar) on public.post_comments to anon,authenticated;

create function public.owner_badged_entries(source text, ids uuid[]) returns setof uuid
language sql stable security definer set search_path='' as $$
  select c.id from public.post_comments c join private_community.owner_profile_link l on l.user_id=c.profile_id
    where source='comments' and c.id=any(ids)
  union all
  select m.id from public.public_chat_messages m join private_community.owner_profile_link l on m.owner_message or l.user_id=m.author_id
    where source='public' and m.id=any(ids)
  union all
  select m.id from private_community.legend_messages m join private_community.owner_profile_link l on m.owner_message or l.user_id=m.author_id
    where source='legend' and m.id=any(ids)
$$;
revoke all on function public.owner_badged_entries(text,uuid[]) from public, anon, authenticated;
grant execute on function public.owner_badged_entries(text,uuid[]) to service_role;


CREATE OR REPLACE FUNCTION public.submit_profile_comment(target_post uuid, account_id uuid, expected_name text, comment_body text, queued boolean)
 RETURNS text
 LANGUAGE plpgsql SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare profile public.community_profiles%rowtype;
begin
  if not exists(select 1 from auth.users u where u.id=account_id and (u.banned_until is null or u.banned_until<=now())) then return 'profile_required'; end if;
  select * into profile from public.community_profiles where user_id=account_id for share;
  if not found or profile.username is null or profile.display_name is distinct from expected_name
    then return 'profile_required'; end if;
  perform 1 from public.posts where id = target_post and published_at <= now() and archived_at is null for share;
  if not found then return 'not_found'; end if;
  perform pg_advisory_xact_lock(hashtextextended('site-post-comments', 0));
  if (select count(*) from public.post_comments where created_at >= now() - interval '1 minute') >= 90
     or (select count(*) from public.post_comments where post_id = target_post and created_at >= now() - interval '1 minute') >= 25
  then return 'rate_limited'; end if;
  insert into public.post_comments(post_id, display_name, profile_id, profile_username, profile_avatar, body, status)
    values (target_post, profile.display_name, account_id, profile.username, profile.avatar, btrim(comment_body),
      case when queued is false then 'approved'::public.post_comment_status else 'pending'::public.post_comment_status end);
  return case when queued is false then 'approved' else 'pending' end;
end;
$function$
;
revoke all on function submit_profile_comment(uuid,uuid,text,text,boolean) from public,anon,authenticated;
grant execute on function submit_profile_comment(uuid,uuid,text,text,boolean) to service_role;
commit;
